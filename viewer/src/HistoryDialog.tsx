import {useMemo, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Modal} from './Search'
import {Icon} from './Icon'
import {tr} from './i18n'
import {useDesk} from './desk'
import {errorText} from './api'
import {groupLabel} from './groupState'
import {listHistory} from './noteHistory'
import {encodeSnapshots, readSnapshots, readVisits, snapshotGroup, snapshotsKey, terminalLayout, visitsKey, type Snapshot} from './workspaceHistory'
import type {GlobalNode} from './globalTypes'
import type {Walk} from './useWalk'
import type {CanvasTerminalsController} from './useCanvasTerminals'

type Props = {walk: Walk; terminals: CanvasTerminalsController; cards: Map<string, GlobalNode>; close: () => void}
type Tab = 'opened' | 'edited' | 'closed' | 'snapshots'

export function WorkspaceHistory({walk, terminals, cards, close}: Props) {
  const desk = useDesk()
  const {root, group} = walk
  const tabs = {opened: tr('最近访问'), edited: tr('最近编辑'), closed: tr('最近关闭'), snapshots: tr('工作区快照')}
  const [tab, setTab] = useState<Tab>('opened')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [removed, setRemoved] = useState<Snapshot>()
  const [version, setVersion] = useState(0)
  const key = snapshotsKey(root, group.id)
  const history = useMemo(() => {
    try {
      return {visits: readVisits(localStorage.getItem(visitsKey(root))), snapshots: readSnapshots(root, group.id, localStorage.getItem(key))}
    } catch (e) { return {error: errorText(e)} }
  }, [key, root, group.id, version])
  const edits = useQuery({queryKey: ['workspace-edits', root], queryFn: () => listHistory(root), enabled: tab === 'edited', gcTime: 0, retry: false})
  const snapshots = history.snapshots || []
  const entries = (tab === 'edited' ? edits.data : tab === 'snapshots' ? [] : history.visits?.[tab]) || []
  const seen = new Set<string>()
  const matches = entries.filter(({path}) => {
    if (seen.has(path) || !cards.has(path)) return false
    seen.add(path)
    return (path + ' ' + cards.get(path)?.title).toLowerCase().includes(query.trim().toLowerCase())
  })
  const busy = !terminals.groups[group.id] || terminals.items.some(t => t.status === 'connecting')

  function capture(backup = false): Snapshot {
    const camera = walk.camera.current
    return {name: backup ? '' : name.trim(), time: Date.now(), group, backup,
      terminals: terminalLayout(terminals.items), active: terminals.items.find(c => c.id === terminals.activeId)?.terminal,
      camera: camera?.id === group.id ? camera.cam : undefined}
  }
  function save(next: Snapshot[]) {
    try {
      localStorage.setItem(key, encodeSnapshots(next))
      setError('')
      setVersion(v => v + 1)
      return true
    } catch (e) { setError(tr('快照保存失败 · {0}', errorText(e))); return false }
  }
  function restore(entry: Snapshot, missing: Set<string>) {
    if (!desk.clean()) { close(); return }
    if (!save([capture(true), ...snapshots.filter(s => !s.backup)])) return
    const next = snapshotGroup(group, entry.group, missing)
    const stacks = new Set(next.walk.items.map(c => c.tabGroup))
    terminals.restoreLayout(entry.terminals.map(t => t.tabGroup && !stacks.has(t.tabGroup) ? {...t, tabGroup: undefined} : t), entry.active)
    walk.restoreSnapshot(next, entry.camera)
    close()
  }
  const heading = tr('工作区历史')
  const full = snapshots.filter(s => !s.backup).length >= 12
  return <Modal className="workspace-history" title={heading} close={close}>
    <div className="modal-head">
      <h2>{heading}</h2><span>{groupLabel(group)}</span>
      <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </div>
    <div className="history-tabs" role="group" aria-label={heading}>
      {(Object.keys(tabs) as Tab[]).map(id => <button key={id} type="button" aria-pressed={id === tab}
        onClick={() => { setTab(id); setQuery(''); setError('') }}>{tabs[id]}</button>)}
    </div>
    {(history.error || error) && <p role="alert">{history.error || error}</p>}
    {tab === 'snapshots' ? <>
      <form className="history-save" onSubmit={e => {
        e.preventDefault()
        if (!full && !busy && !history.error && save([capture(), ...snapshots])) setName('')
      }}>
        <input value={name} maxLength={48} onChange={e => setName(e.target.value)} placeholder={tr('快照名称（可选）')} aria-label={tr('快照名称（可选）')} />
        <button type="submit" className="primary-button" disabled={busy || full || !!history.error}>{tr('保存快照')}</button>
      </form>
      <p>{tr('仅保存当前组的画布、视角、终端布局和启动目录。恢复前自动备份当前布局，不回滚笔记正文。')}</p>
      {busy && <p role="status">{tr('请等待终端连接完成')}</p>}
      {full && <p role="status">{tr('每组可保留 12 个快照，请先删除旧快照。')}</p>}
      {removed && <button className="text-button" disabled={full && !removed.backup} onClick={() => {
        if (save([removed, ...snapshots.filter(s => !removed.backup || !s.backup)])) setRemoved(undefined)
      }}>{tr('撤销删除')}</button>}
      <div className="history-items">
        {!snapshots.length && <p>{tr('暂无快照')}</p>}
        {snapshots.map((entry, i) => {
          const missing = new Set(entry.group.walk.items.filter(c => !cards.has(c.path)).map(c => c.path))
          const title = entry.backup ? tr('恢复前的布局') : entry.name || groupLabel(entry.group)
          const launch = entry.group.launch
          return <section key={entry.time + '-' + i}>
            <div className="history-info">
              <strong>{title}</strong>
              <small>{new Date(entry.time).toLocaleString()} · {tr('{0} 篇笔记 · {1} 个终端', entry.group.walk.items.length, entry.terminals.length)}</small>
              {launch && <code>{launch.machine || tr('本机')} · {launch.cwd || launch.command}</code>}
              {!!missing.size && <small className="history-missing">{tr('将跳过 {0} 篇未找到的笔记', missing.size)}</small>}
            </div>
            <button type="button" className="plain-button" disabled={busy || (missing.size > 0 && missing.size === entry.group.walk.items.length && !entry.terminals.length)}
              onClick={() => restore(entry, missing)}>{tr('恢复布局')}</button>
            <button type="button" className="icon-button" aria-label={tr('删除快照 {0}', title)}
              onClick={() => { if (save(snapshots.filter(s => s !== entry))) setRemoved(entry) }}><Icon name="trash" /></button>
          </section>
        })}
      </div>
    </> : <>
      <input autoFocus type="search" placeholder={tr('搜索笔记路径')} aria-label={tr('搜索笔记路径')}
        value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) {
            e.preventDefault(); close(); desk.canvasOpen(matches[0].path)
          }
        }} />
      <div className="history-items">
        {tab === 'edited' && edits.error ? <p role="alert">{errorText(edits.error)}</p>
          : tab === 'edited' && edits.isPending ? <p>{tr('读取中…')}</p> : !matches.length && <p>{tr('暂无记录')}</p>}
        {matches.map(({path, time}) => <button key={path} type="button" title={path} onClick={() => { close(); desk.canvasOpen(path) }}>
          <span className="history-info"><strong>{cards.get(path)?.title || path}</strong><code>{path}</code></span>
          <time>{new Date(time).toLocaleString()}</time>
        </button>)}
      </div>
    </>}
  </Modal>
}
