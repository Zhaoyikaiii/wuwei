import {useEffectEvent, useId, useLayoutEffect, useState} from 'react'
import {tilingArea} from './boardViewport'
import {planTiles, sheetTabGroupId} from './walkState'
import {formatCombo, resolveShortcut, toAriaKeyShortcuts} from './commands'
import {tr} from './i18n'
import {Icon} from './Icon'
import {useView} from './store'
import {useToolbarBubble} from './useToolbarBubble'
import type {Walk} from './useWalk'
import type {Board} from './WalkLayer'
import type {CanvasTerminalsController} from './useCanvasTerminals'

export function independentTerminals(walk: Walk, terminals?: CanvasTerminalsController) {
  const hosts = new Set(walk.visible.map(c => sheetTabGroupId(walk.items, c)))
  return terminals?.visible.filter(t => !t.tabGroup || !hosts.has(t.tabGroup)) ?? []
}

export function tileCanvas(plot: Element, walk: Walk, terminals?: CanvasTerminalsController, kanban?: Board['kanban']) {
  const {width, height} = tilingArea(plot)
  if (width <= 0 || height <= 0) return
  const free = independentTerminals(walk, terminals)
  const peers = kanban?.rect ? [...free, kanban.rect] : free
  const active = kanban?.rect && plot.querySelector('.kanban-sheet[data-active=true]') ? free.length : free.findIndex(t => t.id === terminals?.activeId)
  const plan = planTiles(walk, width, height, peers, walk.group.tiling, active)
  walk.tile(width, height, plan)
  if (kanban?.rect) kanban.tile(plan.peers[free.length])
  if (free.length) terminals!.applyTiles(new Map(free.map((t, i) => [t.id, plan.peers[i]])))
}

export function TileControls({walk, terminals, kanban}: Pick<Board, 'walk' | 'terminals' | 'kanban'>) {
  const [open, setOpen] = useState(false)
  const {anchor, bubble} = useToolbarBubble(open)
  const id = useId()
  const mode = walk.group.tiling
  const free = independentTerminals(walk, terminals)
  const board = kanban?.rect ? kanban.name : undefined
  const count = walk.visible.length + free.length + Number(!!board)
  const combo = resolveShortcut('canvas.tile', useView(s => s.keybindings))
  const leader = useView(s => s.leaderKey)
  const keys = formatCombo(combo, leader)
  const title = keys ? tr('平铺 {0} 张卡片 ({1})', count, keys) : tr('平铺卡片')

  // 切换标签、终端输出和阅读进度都不改变分区。只在卡片增减或分割尺寸变化时重新布局。
  const expanded = walk.visible.some(c => c.originalSize) || free.some(c => c.originalRect)
  const layout = mode && !expanded && JSON.stringify([
    ...walk.sheets.filter(s => !s.card.minimized),
    ...free.map(card => ({key: card.id, card})),
  ].map(({key, card}) => [key, card.lockedSize ? [card.w, card.h] : null]))
  const arrange = useEffectEvent((plot: Element) => tileCanvas(plot, walk, terminals, kanban))
  useLayoutEffect(() => {
    if (!layout || !count) return
    const plot = anchor.current!.closest('.global-plot')!
    const observer = new ResizeObserver(() => arrange(plot))
    observer.observe(plot)
    return () => observer.disconnect()
  }, [mode, count, layout, anchor, board])

  const choices = [[undefined, tr('自由布局')], ['columns', tr('左右分栏')], ['rows', tr('上下分栏')], ['grid', tr('网格')]] as const
  return <>
    <button className="icon-button tile-all" disabled={!count} data-active={!!mode} aria-label={tr('平铺卡片')}
      aria-keyshortcuts={toAriaKeyShortcuts(combo, leader)} title={title} aria-description={title}
      onClick={e => tileCanvas(e.currentTarget.closest('.global-plot')!, walk, terminals, kanban)}>
      <Icon name="layoutGrid" />
    </button>
    <button className="icon-button tile-options" ref={anchor} popoverTarget={id} data-active={!!mode}
      aria-label={tr('自动平铺')} title={tr('自动平铺')} aria-expanded={open} aria-haspopup="dialog">
      <Icon name="down" />
    </button>
    <div ref={bubble} id={id} popover="auto" role="dialog" aria-label={tr('自动平铺')} className="toolbar-bubble tile-menu"
      onToggle={e => setOpen(e.newState === 'open')} onKeyDown={e => e.stopPropagation()}>
      <strong>{tr('自动平铺')}</strong>
      {choices.map(([value, label]) => <button key={label} aria-pressed={mode === value} onClick={() => {
        if (mode !== value) walk.setTiling(value)
        bubble.current!.hidePopover()
      }}>
        {label}{mode === value && <Icon name="check" />}
      </button>)}
      <small>{tr('仅对当前工作组生效。打开或关闭卡片时自动调整布局。')}</small>
    </div>
  </>
}
