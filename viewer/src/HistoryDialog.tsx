import {readStorage, type HerdrTerminal} from './api'
import {emptyInbox, type InboxLog} from './inboxModel'
import {useMemo, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Modal} from './Search'
import {Icon} from './Icon'
import {tr} from './i18n'
import {useDesk} from './desk'
import {errorText, native, type GitStatus, type HerdrInfo} from './api'
import {terminalLabels, groupTerminals, terminalOrder} from './agentLabels'
import {archivedGroups, archiveLimit, groupLabel, type Group} from './groupState'
import {listHistory} from './noteHistory'
import {encodeSnapshots, readSnapshots, readVisits, snapshotGroup, snapshotsKey, terminalLayout, visitsKey, type Snapshot} from './workspaceHistory'
import type {GlobalNode} from './globalTypes'
import type {Walk} from './useWalk'
import type {CanvasTerminalsController} from './useCanvasTerminals'

import type {usePortableWorkspace} from './usePortableWorkspace'

type Portable = ReturnType<typeof usePortableWorkspace>
type Props = {walk: Walk; terminals: CanvasTerminalsController; cards: Map<string, GlobalNode>; close: () => void; portable: Portable; live: HerdrInfo | null; git?: GitStatus}
export type HistoryTab = 'opened' | 'edited' | 'closed' | 'snapshots' | 'portable' | 'tasks' | 'archives'

function captureGroup(walk: Walk, terminals: CanvasTerminalsController, group: Group, name: string, backup = false): Snapshot {
  const current = walk.camera.current
  const camera = current?.id === group.id ? current.cam :
    JSON.parse((native ? localStorage : sessionStorage).getItem('wuwei.camera.v1.' + walk.root) || '{}')[group.id]?.cam
  const items = terminals.groups[group.id]
  return {name, time: Date.now(), group, backup, camera, notesOnly: !items,
    terminals: terminalLayout(items || []), active: items?.find(c => c.id === terminals.activeId)?.terminal}
}

function writeSnapshots(key: string, next: Snapshot[]) {
  localStorage.setItem(key, encodeSnapshots(next))
  window.dispatchEvent(new Event('wuwei:layout-changed'))
}

export function quickSnapshot(walk: Walk, terminals: CanvasTerminalsController, group: Group) {
  const key = snapshotsKey(walk.root, group.id)
  const previous = readSnapshots(walk.root, group.id, localStorage.getItem(key))
  if (previous.filter(s => !s.backup).length >= 12) throw Error(tr('每组可保留 12 个快照，请先删除旧快照。'))
  if (terminals.groups[group.id]?.some(t => t.status === 'connecting')) throw Error(tr('请等待终端连接完成'))
  const name = groupLabel(group) + ' · ' + new Date().toLocaleString()
  writeSnapshots(key, [captureGroup(walk, terminals, group, name), ...previous])
}

export function groupSummary(group: Group, cards: Map<string, GlobalNode>, live: HerdrTerminal[] = []) {
  const log = readStorage<InboxLog>('wuwei.inbox.v1.' + group.walk.root, emptyInbox())
  const notes = group.walk.items.filter(n => cards.has(n.path) && !/(^|\/)\.local\/|\.local\.md$/i.test(n.path))
  const labels = {...terminalLabels(), done: tr('已完成'), finished: tr('已退出')}
  const sessions = new Set<string>()
  for (const t of live) if (t.group_id === group.id) sessions.add([t.agent || t.program, t.title || t.name].filter(Boolean).join(' · '))
  for (const e of log.events.filter(e => e.group === group.id).slice(0, 8)) sessions.add(labels[e.status] + ' · ' + e.title)
  const section = (title: string, lines: string[]) => lines.length ? '## ' + title + '\n\n' + lines.map(s => '- ' + s).join('\n') : ''
  const body = ['# ' + groupLabel(group), group.plan?.goal,
    section(tr('工作组任务'), group.plan?.tasks.map(t => '[' + (t.done ? 'x' : ' ') + '] ' + t.text) || []),
    section(tr('笔记'), notes.map(n => '[[/' + n.path + ']]')),
    section(tr('会话'), [...sessions].filter(Boolean).map(s => s.replace(/[\r\n]/g, ' ').replace(/[<>[\]]/g, ''))),
  ].filter(Boolean).join('\n\n')
  return {body, summaryGroup: group.id, title: tr('预览工作组总结'), suggestedPath: tr('工作组总结') + '-' + new Date().toISOString().slice(0, 10) + '.md'}
}

function TaskPanel({walk, live, git, cards, close}: Pick<Props, 'walk' | 'live' | 'git' | 'cards' | 'close'>) {
  const desk = useDesk()
  const [text, setText] = useState('')
  const {group, setPlan} = walk
  const plan = group.plan || {goal: '', tasks: [], archived: false}
  const {tasks, archived} = plan
  const done = tasks.filter(t => t.done).length
  const running = groupTerminals(live?.terminals || [], [])
  const notes = walk.items.filter(c => cards.get(c.path)?.node_type === 'task')
  function summarize() {
    close()
    desk.saveAINote(groupSummary(group, cards, live?.terminals))
  }
  return <section className="portable-panel task-panel">
    <div><strong>{groupLabel(group)} · {done}/{tasks.length}</strong>
      <button className="text-button" onClick={() => setPlan({...plan, archived: !archived})}>{archived ? tr('解锁清单') : tr('锁定清单')}</button>
      <button className="text-button" onClick={summarize}>{tr('预览工作组总结')}</button>
    </div>
    <p>{[group.launch?.machine || tr('本机'), group.launch?.cwd, git?.branch && git.branch + ' ↑' + git.ahead + ' ↓' + git.behind,
      tr('知识库变更 · {0}', git?.files?.length || 0)].filter(Boolean).join(' · ')}</p>
    {group.launch?.repository && <p>Git · {group.launch.repository}</p>}
    {terminalOrder.map(s => running[s].length ? <p key={s}>{terminalLabels()[s]} · {running[s].map(t => t.title || t.program || t.address).join('、')}</p> : null)}
    <input aria-label={tr('工作目标')} placeholder={tr('工作目标')} disabled={archived} maxLength={240} value={plan.goal}
      onChange={e => setPlan({...plan, goal: e.currentTarget.value})} />
    {tasks.map((task, i) => <div key={i}>
      <label className="vault-close-sync"><input type="checkbox" checked={task.done} disabled={archived}
        onChange={() => setPlan({...plan, tasks: tasks.map((t, j) => j === i ? {...t, done: !task.done} : t)})} />
        <span>{task.text}</span></label>
      {!archived && <button className="icon-button" aria-label={tr('移除任务')} onClick={() => setPlan({...plan, tasks: tasks.filter((_, j) => i !== j)})}><Icon name="close" /></button>}
    </div>)}
    {!archived && <form className="history-save" onSubmit={e => {
      e.preventDefault()
      if (!text.trim() || tasks.length >= 100) return
      setPlan({...plan, tasks: [...tasks, {text: text.trim(), done: false}]}); setText('')
    }}>
      <input value={text} onChange={e => setText(e.target.value)} maxLength={240} placeholder={tr('添加下一步')} aria-label={tr('添加下一步')} />
      <button type="submit" className="primary-button" disabled={!text.trim() || tasks.length >= 100}>{tr('添加任务')}</button>
    </form>}
    {notes.map(n => <button className="text-button" key={n.path} onClick={() => { walk.locate(n.path); close() }}>
      {cards.get(n.path)?.title} · {cards.get(n.path)?.status || tr('任务笔记')}</button>)}
    <p>{tr('工作目标和清单随布局同步。锁定清单后，工作组仍可使用。')}</p>
  </section>
}

function PortablePanel({portable: p, changed}: {portable: Portable; changed: () => void}) {
  const [include, setInclude] = useState<boolean>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const busy = p.saving || p.pull.isFetching || p.file.isFetching
  const prefs = include ?? !!p.saved?.preferences
  const differences = p.changes()
  async function run(action: () => unknown, success: string) {
    setError(''); setMessage('')
    try { await action(); setMessage(success); changed() } catch (e) { setError(errorText(e)) }
  }
  const problem = p.pull.error || p.file.error
  return <section className="portable-panel">
    <strong>{tr('跨设备工作区')}</strong>
    <p>{tr('将所有工作组的笔记布局和命名快照写入 .wuwei/workspace.json，按 Git 同步范围提交。终端、启动配置、草稿和访问历史留在本机。')}</p>
    <label className="vault-close-sync"><input type="checkbox" checked={p.auto} disabled={busy || (!p.auto && (!p.file.data || !!problem))}
      onChange={() => void run(() => p.toggleAuto(!p.auto, prefs), '')} />
      {tr('本机自动写入 · 静置 5 秒或关闭时')}</label>
    <p>{tr('启用时立即写入，包含当前工作组、阅读位置和画布视角。')}</p>
    <label className="vault-close-sync"><input type="checkbox" checked={p.keepGroup} onChange={p.toggleKeepGroup} />
      {tr('导入时保留本机上次打开的工作组')}</label>
    {p.changedElsewhere && <p role="alert">{tr('工作区版本已变化，请先导入或手动写入')}</p>}
    <label className="vault-close-sync"><input type="checkbox" checked={prefs} disabled={busy} onChange={e => setInclude(e.currentTarget.checked)} />
      {tr('包含主题、阅读偏好和快捷键')}</label>
    <div>
      <button className="primary-button" disabled={busy || !p.file.data || !!problem} onClick={() => void run(() => p.save(prefs), tr('已写入知识库，等待 Git 同步'))}>{tr('写入知识库')}</button>
      <button className="plain-button" disabled={busy} onClick={() => void run(() => p.pull.refetch(), '')}>{tr('拉取并刷新')}</button>
    </div>
    <p>{busy ? tr('处理中…') : p.pull.data}</p>
    {p.saved && <>
      <strong>{tr('库中工作组 · {0}', p.saved.groups.length)}</strong>
      {differences.length ? <details open={p.changedElsewhere}>
        <summary>{tr('布局差异 · 本机 → 知识库（{0}）', differences.length)}</summary>
        {differences.map(({id, left, right, conflict, localOnly}) => {
          const describe = (side: typeof left) => side ? [side.name, side.archived && tr('已归档'), tr('{0} 张卡片', side.paths.length)].filter(Boolean).join(' · ') : tr('无')
          return <p key={id}>
            <strong>{conflict ? tr('双方已修改') : localOnly ? tr('本机修改') : tr('库中修改')}</strong> · {describe(left)} → {describe(right)}
            {left?.paths.filter(path => !right?.paths.includes(path)).map(path => <span key={path}> − {path}</span>)}
            {right?.paths.filter(path => !left?.paths.includes(path)).map(path => <span key={path}> + {path}</span>)}
          </p>
        })}
      </details> : <p>{p.saved.groups.map(g => g.group.name).join(' · ')}</p>}
      {p.changedElsewhere && <div>
        {(['local','remote'] as const).map(side => <button key={side} className="plain-button" disabled={busy || !!problem}
          onClick={() => void run(() => p.restore(false, side), tr('已导入布局'))}>
          {side === 'local' ? tr('合并，冲突保留本机') : tr('合并，冲突保留库中')}</button>)}
      </div>}
      <p>{tr('打开知识库时自动导入更新的布局。保留本机启动配置，覆盖前备份同组的非空卡片布局。')}</p>
      <div>
        <button className="plain-button" disabled={busy || !!problem} onClick={() => void run(p.restore, tr('已导入布局'))}>{tr('导入布局')}</button>
        {p.saved.preferences && <button className="plain-button" disabled={busy || !!problem} onClick={() => void run(p.applyPreferences, tr('已应用偏好'))}>{tr('应用偏好')}</button>}
      </div>
    </>}
    {message && <p role="status">{message}</p>}
    {(problem || error) && <p role="alert">{problem ? errorText(problem) : error}</p>}
  </section>
}

export function WorkspaceHistory({walk, terminals, cards, close, portable, live, git, initialTab, remove}: Props & {
  initialTab: HistoryTab; remove: (id: string) => void
}) {
  const desk = useDesk()
  const {root, group} = walk
  const tabs = {opened: tr('最近访问'), edited: tr('最近编辑'), closed: tr('最近关闭'), tasks: tr('工作组任务'), snapshots: tr('工作区快照'), archives: tr('已归档'), portable: tr('跨设备')}
  const [tab, setTab] = useState<HistoryTab>(initialTab)
  const archived = archivedGroups(walk.allGroups)
  const deleted = tab === 'archives' ? walk.lastDeleted() : null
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
  const entries = (tab === 'edited' ? edits.data : tab === 'opened' || tab === 'closed' ? history.visits?.[tab] : []) || []
  const seen = new Set<string>()
  const matches = entries.filter(({path}) => {
    if (seen.has(path) || !cards.has(path)) return false
    seen.add(path)
    return (path + ' ' + cards.get(path)?.title).toLowerCase().includes(query.trim().toLowerCase())
  })
  const busy = !terminals.groups[group.id] || terminals.items.some(t => t.status === 'connecting')

  function capture(backup = false): Snapshot {
    return captureGroup(walk, terminals, group, backup ? '' : name.trim(), backup)
  }
  function save(next: Snapshot[]) {
    try {
      writeSnapshots(key, next)
      setError('')
      setVersion(v => v + 1)
      return true
    } catch (e) { setError(tr('快照保存失败 · {0}', errorText(e))); return false }
  }
  function restore(entry: Snapshot, missing: Set<string>) {
    if (!desk.clean()) { close(); return }
    if (!save([capture(true), ...snapshots.filter(s => !s.backup)])) return
    const next: typeof group = snapshotGroup(group, entry.group, missing)
    const stacks = new Set(next.walk.items.map(c => c.tabGroup))
    if (entry.notesOnly) { next.launch = group.launch; next.scope = group.scope; next.dockCollapsed = group.dockCollapsed }
    else terminals.restoreLayout(entry.terminals.map(t => t.tabGroup && !stacks.has(t.tabGroup) ? {...t, tabGroup: undefined} : t), entry.active)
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
      {(Object.keys(tabs) as HistoryTab[]).map(id => <button key={id} type="button" aria-pressed={id === tab}
        onClick={() => { setTab(id); setQuery(''); setError('') }}>{tabs[id]}</button>)}
    </div>
    {(history.error || error) && <p role="alert">{history.error || error}</p>}
    {tab === 'tasks' ? <TaskPanel walk={walk} live={live} git={git} cards={cards} close={close} />
      : tab === 'archives' ? <>
        {deleted && <button className="text-button" disabled={walk.allGroups.some(g => g.id === deleted.id || g.name === deleted.name)}
          onClick={() => { try { walk.undoDeletion(deleted); close() } catch (e) { setError(errorText(e)) } }}>
          {tr('撤销本机删除 · {0}', groupLabel(deleted))}
        </button>}
        {error && <p role="alert">{error}</p>}
        <p>{tr('保留最近 {0} 个归档工作组。移出记录会保留笔记文件。', archiveLimit)}</p>
        <div className="history-items">
          {!archived.length && <p>{tr('暂无记录')}</p>}
          {archived.map(g => <section key={g.id}>
            <div className="history-info">
              <strong>{groupLabel(g)}</strong>
              <small>{new Date(g.archivedAt!).toLocaleString()} · {tr('{0} 张卡片', g.walk.items.length)}</small>
              <small>{g.walk.items.map(c => cards.get(c.path)?.title || c.path).join(' · ')}</small>
            </div>
            <button type="button" className="plain-button" onClick={() => { walk.restoreArchivedGroup(g.id); close() }}>{tr('恢复工作组')}</button>
            <button type="button" className="icon-button" aria-label={tr('永久删除工作组') + ' · ' + groupLabel(g)}
              onClick={() => { close(); remove(g.id) }}><Icon name="trash" /></button>
          </section>)}
        </div>
      </>
      : tab === 'portable' ? <PortablePanel portable={portable} changed={() => setVersion(v => v + 1)} /> : tab === 'snapshots' ? <>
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
