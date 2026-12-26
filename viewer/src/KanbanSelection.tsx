import {useMemo, useState} from 'react'
import {moveBoardCards} from './api'
import type {useDesk} from './desk'
import {tr} from './i18n'
import {canMove} from './kanban'
import type {BoardItem, BoardMove, BoardMoveRequest} from './mygo'
import {propertyRuleFor} from './queryBuilder'
import type {Schema} from './vault'

type Targets = Map<BoardItem, {value: string}[]>
type Selection = {field: string; cards: Map<string, BoardItem>; to: string}

function canReverse(schema: Schema, field: string, move: BoardMove) {
  const rule = propertyRuleFor(schema, field, move.entity, move.path)
  return !!move.entity && canMove(rule, move.to, move.from)
}

// Never replace the selected version with a newly fetched one. A refresh
// can remove a card from a filter, change its column or replace the file.
export function useBoardSelection(schema: Schema, field: string, visible: BoardItem[], targets: Targets) {
  const [selection, set] = useState<Selection>()
  const eligible = useMemo(() => new Map(visible.filter(item =>
    item.content_hash && item.entity && item.value && targets.get(item)?.length &&
    propertyRuleFor(schema, field, item.entity, item.path)?.values?.includes(item.value)
  ).map(item => [item.path, item])), [schema, field, visible, targets])
  const cards = selection?.cards
  const selected = [...cards?.values() ?? []]
  const stale = !!selection && (field !== selection.field || selected.some(item => {
    const now = eligible.get(item.path)
    return !now || now.content_hash !== item.content_hash || now.value !== item.value || now.entity !== item.entity
  }))
  const choices = stale ? [] : selected.map(item => targets.get(eligible.get(item.path)!)!)
  const common = choices[0]?.filter(c => choices.every(group => group.some(target => target.value === c.value))) ?? []
  const to = common.find(c => c.value === selection?.to)?.value ?? ''
  const moves = to ? selected.map(({path, entity, value, content_hash}) =>
    ({path, entity, from: value, to, expected_hash: content_hash!})) : []

  function toggle(items: BoardItem[]) {
    const next = new Map(cards)
    const remove = items.every(item => next.has(item.path))
    for (const item of items) {
      if (remove) next.delete(item.path)
      else if (!next.has(item.path) && eligible.has(item.path)) next.set(item.path, item)
    }
    set({field, cards: next, to: ''})
  }
  return {
    start: () => set({field, cards: new Map(), to: ''}), cancel: () => set(undefined),
    choose: (to: string) => selection && set({...selection, to}),
    toggle, eligible, stale, cards, common, to, request: {field, moves},
  }
}

type Mode = ReturnType<typeof useBoardSelection>

export function SelectLane({mode, title, rows, disabled}: {mode: Mode; title: string; rows: BoardItem[]; disabled: boolean}) {
  const eligible = rows.filter(item => mode.eligible.has(item.path))
  if (!eligible.length) return null
  const count = eligible.filter(item => mode.cards?.has(item.path)).length
  const label = tr('全选「{0}」中的可移动卡片', title)
  return <label className="kb-select-lane" title={label}>
    <input type="checkbox" aria-label={label} checked={count === eligible.length} disabled={disabled}
      ref={el => { if (el) el.indeterminate = count > 0 && count < eligible.length }}
      onChange={() => mode.toggle(eligible)} />
  </label>
}

export function SelectionBar({mode, disabled, busy, cancel, submit, label, schema}: {
  mode: Mode; disabled: boolean; busy: boolean; cancel: () => void; submit: () => void; label: (value: string) => string; schema: Schema
}) {
  const {cards, common, stale, to, request} = mode
  const message = stale ? tr('所选卡片已变化，请重新选择') :
    cards?.size && !common.length ? tr('所选卡片没有共同可移入的列') :
    request.moves.some(move => !canReverse(schema, request.field, move)) ? tr('有卡片不能移回原列，此次移动无法整批撤销') : ''
  return <>
    <div className="kb-controls kb-selection">
      <button type="button" aria-label={tr('取消多选')} disabled={busy} onClick={cancel}>{tr('取消')}</button>
      <span aria-live="polite">{tr('已选 {0} 项', cards?.size ?? 0)}</span>
      <select aria-label={tr('批量移至')} disabled={!common.length || disabled} value={to} onChange={e => mode.choose(e.target.value)}>
        <option disabled value="">{tr('移至…')}</option>
        {common.map(c => <option key={c.value} value={c.value}>{label(c.value)}</option>)}
      </select>
      <button className="kb-submit" type="button" disabled={!to || disabled} onClick={submit}>{tr('确认移动')}</button>
    </div>
    {message && <div className="kb-notice" role="status">{message}</div>}
  </>
}

// Forward and reverse batches both go through one guarded write. Reload
// clean editors only, leaving any draft started during the request intact.
export async function writeBoardMoves(desk: ReturnType<typeof useDesk>, request: BoardMoveRequest) {
  const {results} = await moveBoardCards(desk.root, request)
  await Promise.all(results.map(({path}) => !desk.drafts.hasPending(path) && desk.drafts.reloadOpen(path)))
  desk.refresh()
  return new Map(results.filter(r => r.updated).map(r => [r.path, r.content_hash]))
}

export function reverseMoves(schema: Schema, {field, moves}: BoardMoveRequest, hashes: Map<string, string>): BoardMoveRequest | undefined {
  if (!moves.every(m => hashes.get(m.path) && canReverse(schema, field, m))) return
  return {field, moves: moves.map(m => ({...m, from: m.to, to: m.from, expected_hash: hashes.get(m.path)!}))}
}
