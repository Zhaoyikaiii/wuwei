import {Activity, useEffect, useMemo, useState, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {post, type HerdrTerminal, type PersonalChatAgent} from './api'
import {isLiveTerminal} from './agentLabels'
import {Desk, readNote, useDesk} from './desk'
import {groupLabel, type Group} from './groupState'
import {executionStep} from './HerdrActivity'
import {machineLabel} from './HerdrHub'
import {Icon} from './Icon'
import {tr, type Message} from './i18n'
import type {useHerdrInbox} from './Inbox'
import {inboxKey, inboxMachine, markInboxRead, type InboxRow, type InboxStatus} from './inboxModel'
import {ReadOnlyActivity} from './KanbanReview'
import {useMobileNotifications} from './mobileNotifications'
import type {HerdrInboxItem, QueryResult} from './mygo'
import {useExecution} from './PersonalExecution'
import {matchesSession, sessionState} from './PersonalSessions'
import {localTime} from './ProjectControls'
import {ProjectHub} from './ProjectHub'
import {Reading} from './Reading'
import {Modal} from './Search'
import type {AgentController} from './useAgentCards'
import type {MCPTunnelsController} from './useMCPTunnels'
import {readVisits, recordVisits, visitsKey} from './workspaceHistory'

const canvasKey = 'wuwei.mobile.canvas'
export function useMobileView(root: string) {
  const media = useMemo(() => matchMedia('(max-width: 640px)'), [])
  const [narrow, setNarrow] = useState(media.matches)
  useEffect(() => {
    const resize = () => setNarrow(media.matches)
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [media])
  const [desktop, setDesktop] = useState(() => {
    try { return sessionStorage.getItem(canvasKey) === '1' } catch { return false }
  })
  const view = new URLSearchParams(location.search).get('view')
  const available = !!root && (narrow || view === 'mobile' || view === 'herdr' || view === 'inbox')
  function switchView() {
    setDesktop(!desktop)
    try {
      if (desktop) sessionStorage.removeItem(canvasKey)
      else sessionStorage.setItem(canvasKey, '1')
    } catch { /* Keep the choice until reload. */ }
  }
  return {mobile: available && !desktop, canvas: available && desktop, switchView, view}
}

// Feed explicit host permission states into the same transition log as blocked turns.
export function mobileStatus({terminal, exit_code}: HerdrInboxItem): InboxStatus | undefined {
  if (exit_code != null) return exit_code || terminal.status === 'error' ? 'error' : 'finished'
  if (isLiveTerminal(terminal) && sessionState(terminal.status || '').tone === 'blocked') return 'blocked'
  return undefined
}

type Inbox = ReturnType<typeof useHerdrInbox>
type Props = {
  view: string | null
  vault: string
  groups: Group[]
  agents: AgentController
  inbox: Inbox
  mcp: MCPTunnelsController
  issue?: string
  retryPull?: () => void
  onCanvas: () => void
}
const tabs = [['会话', 'terminal'], ['任务', 'list'], ['笔记', 'file']] as const
type Tab = typeof tabs[number][0]
const filters = [['attention','待处理'], ['working','运行中'], ['done','已完成'], ['all','全部']] as const
type Filter = typeof filters[number][0]
const labels: Record<InboxStatus, Message> = {
  blocked:'待处理', error:'待处理', working:'运行中', done:'已完成', finished:'已完成', idle:'空闲', unknown:'状态未知',
}
const nameOf = (t: HerdrTerminal) => t.title || t.name || t.program || t.agent || t.address
const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
const matchFilter = (row: InboxRow, id: Filter) => id === 'all' || row.filter === id || (id === 'done' && row.status === 'finished')

function Badge({count}: {count: number}) {
  return count > 0 ? <b className="mobile-badge">{count > 99 ? '99+' : count}</b> : null
}
function Refresh({refresh, busy}: {refresh: () => void; busy: boolean}) {
  return <button type="button" className="icon-button" disabled={busy} aria-label={tr('刷新')} onClick={refresh}><Icon name="refresh" /></button>
}
function Detail({title, back, refresh, busy, children}: {
  title: string; back: () => void; refresh: () => void; busy: boolean; children: ReactNode
}) {
  return <Modal title={title} close={back} className="mobile-detail">
    <header className="mobile-header">
      <button type="button" className="mobile-back" onClick={back}><Icon name="left" />{tr('返回')}</button>
      <strong>{title}</strong>
      <Refresh refresh={refresh} busy={busy} />
    </header>
    <div className="mobile-scroll">{children}</div>
  </Modal>
}

function State({status}: {status: InboxStatus}) {
  return <span className="mobile-state" data-status={status}><i />{tr(labels[status])}</span>
}

function attentionLabel(status?: string) {
  const state = sessionState(status || '')
  return tr(state.tone === 'blocked' && status !== 'blocked' ? state.label : '等待确认')
}

function SessionDetail({selected, row, machine, group, inbox, refresh, close, target}: {
  selected: InboxRow; row?: InboxRow; machine: string; group?: string; inbox: Inbox; refresh: () => void; close: () => void
  target?: PersonalChatAgent
}) {
  const {terminal: t, status, message, exit_code, current_vault} = row ?? selected
  const {root} = useDesk()
  const other = !current_vault && !!t.vault
  const live = row && !other && !inbox.query.isError && isLiveTerminal(t) && exit_code == null
  // The activity API is read-only. Never attach an xterm, resize the remote
  // terminal, or show a later occupant of a reused address.
  const query = useExecution(live ? t.address : '')
  const data = query.data
  const valid = live && data && data.agent.herdr && (!t.machine || data.agent.machine === t.machine) &&
    (!data.agent.group_id || t.group_id === data.agent.group_id) && (!t.turn || !data.turn || t.turn === data.turn) &&
    (!target?.created_ms || matchesSession(data, target.id, target.machine, target.created_ms))
  const preview = valid && !query.isError ? data : undefined
  const detail = (preview && executionStep(preview)) || message
  return <Detail title={tr('会话详情')} back={close} busy={inbox.query.isFetching || query.isFetching}
    refresh={() => { refresh(); if (live) void query.refetch() }}>
    <div className="mobile-info">
      <h2>{nameOf(t)}</h2>
      <div className="mobile-meta">
        <State status={status} />
        {status === 'blocked' && attentionLabel(preview?.agent.state || t.status)}
        {status === 'error' && tr(exit_code ? '异常退出' : '异常')}
        {exit_code != null && <code>{tr('退出码 {0}', exit_code)}</code>}
        {t.turn != null && <code>{tr('第 {0} 轮', t.turn)}</code>}
      </div>
      <dl>
        <dt>{tr('目标机器')}</dt><dd><code>{machine}</code></dd>
        <dt>{tr('终端地址')}</dt><dd><code>{t.address}</code></dd>
        <dt>{tr('工作目录')}</dt><dd><code>{t.cwd || '—'}</code></dd>
        <dt>{tr('知识库')}</dt><dd><code>{t.vault || (current_vault ? root : tr('未关联'))}</code></dd>
        <dt>{tr('工作组')}</dt><dd>{(current_vault && group) || <code>{t.group_id || tr('未关联')}</code>}</dd>
      </dl>
      <h3>{tr('实时预览')}</h3>
      {detail && <p>{detail}</p>}
      {!row ? <p role="status">{tr('终端已变化，请刷新后重试')}</p>
        : inbox.query.isError ? <p role="alert">{tr('刷新失败，以下为上次结果')}</p>
        : other ? <p>{tr('请在原知识库打开此会话')}</p>
        : !live ? <p>{tr('会话已离线，保留历史供查看')}</p>
        : query.isPending ? <p>{tr('正在读取执行状态…')}</p>
        : !preview ? <p role="status">{tr('暂时无法读取执行记录')}</p>
        : <p><time>{localTime(preview.observed_ms)}</time> · {tr(sessionState(preview.agent.state).label)}</p>}
      {preview?.events_unavailable && <p>{tr('暂时无法读取执行记录')}</p>}
    </div>
    {preview && <ReadOnlyActivity data={preview} />}
  </Detail>
}

export function MobileShell({view, vault, groups, agents, inbox, mcp, issue, retryPull, onCanvas}: Props) {
  const desk = useDesk()
  const {rows, query, log, unread, count, updateLog} = inbox
  const [tab, setTab] = useState<Tab>(view === 'tasks' ? '任务' : '会话')
  const [openedTasks, setOpenedTasks] = useState(tab === '任务')
  const [history, setHistory] = useState(view === 'inbox')
  const [filter, setFilter] = useState<Filter>('all')
  const [machine, setMachine] = useState('*')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [selected, select] = useState<{row: InboxRow; target?: PersonalChatAgent}>()
  const [statusOpen, setStatusOpen] = useState(false)
  const [note, openNote] = useState('')
  const [search, setSearch] = useState('')
  const notifications = useMobileNotifications(desk.root, vault, log.events)
  const {herdr} = agents
  const known = herdr?.machines || []
  const local = herdr?.core_name || known.find(m => m.local)?.name || tr('本机')
  const machines = new Set(['', ...known.filter(m => !m.local).map(m => m.name), ...rows.map(r => r.terminal.machine || '')])
  const states = new Map(rows.map(r => [r.terminal.machine, r.machine_state]))
  const offline = query.isError || herdr?.available === false
  const online = (name: string) => !offline && inboxMachine(name, known, states.get(name)).online
  const connected = [...machines].filter(online).length
  const connection = offline ? tr('已断开') : query.isPending ? tr('连接中') : tr('{0} 台在线', connected)
  const warning = issue || retryPull || mcp.error || ['warn','error'].includes(mcp.summary.tone)
  const names = new Map(groups.map(g => [g.id, groupLabel(g)]))
  const times = new Map(log.seen.map(s => [s.key, s.since]))
  const byKey = new Map(rows.map(row => [inboxKey(row.terminal), row]))
  const matches = rows.filter(r => machine === '*' || (r.terminal.machine || '') === machine)
  const visible = matches.filter(r => matchFilter(r, filter))
  const events = log.events.filter(e => machine === '*' || e.machine === machine)
  const unreadHere = events.filter(e => !e.read)
  const feed = unreadOnly ? unreadHere : events
  if (history) for (const event of log.events) machines.add(event.machine)
  if (machine !== '*') machines.add(machine)
  function refresh() {
    void agents.refreshHerdr()
    void query.refetch({cancelRefetch: false})
    if (statusOpen) void mcp.refresh()
    if (tab === '笔记' || !desk.workspaceReady) desk.refresh()
  }
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.data !== 'wuwei:open-inbox') return
      setStatusOpen(false); select(undefined); openNote(''); setMachine('*'); setHistory(true); setTab('会话')
    }
    if (!window.isSecureContext || !navigator.serviceWorker) return
    navigator.serviceWorker.addEventListener('message', receive)
    return () => navigator.serviceWorker?.removeEventListener('message', receive)
  }, [])
  function inspect(row: InboxRow) {
    const key = inboxKey(row.terminal)
    if (log.events.some(e => !e.read && e.key === key)) updateLog(markInboxRead(log, e => e.key === key))
    select({row})
  }
  const current = selected && byKey.get(inboxKey(selected.row.terminal))
  return <main className="mobile-shell">
    <header className="mobile-header">
      <strong>{vault}</strong>
      <button type="button" className="mobile-connection" aria-haspopup="dialog" data-warning={!!warning || offline}
        onClick={() => setStatusOpen(true)}><i />{connection}<Icon name="down" /></button>
      {tab !== '任务' && <Refresh busy={query.isFetching} refresh={refresh} />}
      <button type="button" className="mobile-canvas" onClick={onCanvas}>{tr('画布')}</button>
    </header>
    {tab === '会话' && <>
      <div className="mobile-counts" role="group" aria-label={tr('会话状态')}>
        {filters.map(([id, label]) => {
          const total = matches.filter(r => matchFilter(r, id)).length
          return <button type="button" key={id} aria-pressed={!history && filter === id} data-attention={id === 'attention' && total > 0}
            onClick={() => { setFilter(id); setHistory(false) }}>
            <b>{total}</b>{tr(label)}
          </button>
        })}
      </div>
      <div className="mobile-machines" role="group" aria-label={tr('按机器筛选')}>
        <button type="button" aria-pressed={machine === '*'} onClick={() => setMachine('*')}>{tr('全部机器')}</button>
        {[...machines].map(id => <button type="button" key={id} aria-pressed={machine === id} onClick={() => setMachine(id)}>
          <i data-online={online(id)} /><code>{id || local}</code>
        </button>)}
      </div>
      <div className="mobile-switch">
        <button type="button" aria-pressed={!history} onClick={() => setHistory(false)}>{tr('会话')}</button>
        <button type="button" aria-pressed={history} onClick={() => setHistory(true)}>{tr('通知')}<Badge count={unread} /></button>
        {history && <button type="button" disabled={!unreadHere.length} onClick={() => {
          updateLog(markInboxRead(log, e => unreadHere.includes(e))); setUnreadOnly(false)
        }}>{tr('全部标为已读')}</button>}
      </div>
      {offline && <div className="mobile-error" role="alert">
        {query.dataUpdatedAt && query.isError ? tr('刷新失败，以下为上次结果') : tr('Herdr 暂时无法连接')}
        <button type="button" disabled={query.isFetching} onClick={refresh}>{tr('重试')}</button>
      </div>}
      <div className="mobile-scroll" key={JSON.stringify([history, filter, machine])}>
        {history ? <>
          <div className="mobile-actions">
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)}>{tr('仅未读')} <code>{unreadHere.length}</code></button>
            {notifications.supported && <button type="button" onClick={notifications.toggle}>
              {notifications.enabled ? tr('关闭浏览器通知') : tr('开启浏览器通知')}</button>}
          </div>
          {notifications.failed && <p role="status">{tr('浏览器通知不可用，请检查网站权限')}</p>}
          {!feed.length && <p>{tr('暂无通知')}</p>}
          {feed.map(e => <button type="button" className="mobile-row" data-unread={!e.read} key={e.key + e.at} onClick={() => {
            updateLog(markInboxRead(log, item => item === e))
            const row = byKey.get(e.key)
            if (row) select({row})
          }}>
            <strong>{e.title}</strong><State status={e.status} />
            <span className="mobile-meta"><code>{e.machine || local}</code><span>{names.get(e.group) || e.group}</span><time>{localTime(e.at)}</time></span>
          </button>)}
          <p>{tr('仅本机保存当前库最近 100 条通知')}</p>
        </> : <>
          {!visible.length && !offline && <p role="status">{query.isPending ? tr('正在读取终端…') :
            rows.length ? tr('没有匹配的终端') : tr('暂无 Herdr 会话')}</p>}
          {visible.map(row => {
            const t = row.terminal, key = inboxKey(t), name = nameOf(t), host = machineLabel(t, local)
            const since = times.get(key)
            return <button type="button" className="mobile-row" key={key} onClick={() => inspect(row)}>
              <strong>{name}</strong><State status={row.status} />
              <span className="mobile-meta">
                <code>{t.address.includes('/') ? t.address : host + '/' + t.address}</code>
                {t.cwd && <code>{leaf(t.cwd)}</code>}
                {t.turn != null ? <code className="mobile-turn">{tr('第 {0} 轮', t.turn)}</code> : row.status === 'working' && since &&
                  <code className="mobile-turn">{tr('已观察 {0} 秒', Math.max(0, Math.round((query.dataUpdatedAt - since) / 1000)))}</code>}
              </span>
              {row.filter === 'attention' && <span className="mobile-reason">
                {row.exit_code ? <code>{tr('退出码 {0}', row.exit_code)}</code> : row.message && row.message !== name ? row.message
                  : row.status === 'error' ? tr('异常') : attentionLabel(t.status)}
              </span>}
            </button>
          })}
        </>}
      </div>
    </>}
    {openedTasks && <Activity mode={tab === '任务' ? 'visible' : 'hidden'}>
      {desk.workspaceReady ? <ProjectHub inline inbox={inbox} openNote={openNote}
      follow={(_, target) => {
        const row = rows.find(r => r.terminal.address === target.id && r.current_vault)
        if (row) select({row, target})
        else { setTab('会话'); setHistory(false); setFilter('all'); setMachine('*') }
      }} /> : <div className="mobile-error" role="status">{desk.issue || tr('正在读取…')}
        {desk.issue && <button type="button" onClick={refresh}>{tr('重试')}</button>}</div>}
    </Activity>}
    {tab === '笔记' && <NoteList search={search} setSearch={setSearch} open={openNote} />}
    <nav className="mobile-tabs" aria-label={tr('手机视图')}>
      {tabs.map(([id, icon]) => <button type="button" key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => {
        if (id === '任务') setOpenedTasks(true)
        setTab(id)
      }}>
        <Icon name={icon} />{tr(id)}{id === '会话' && <Badge count={unread || count} />}
      </button>)}
    </nav>
    {statusOpen && <Detail title={tr('连接状态')} back={() => setStatusOpen(false)} refresh={refresh} busy={query.isFetching}>
      <div className="mobile-info">
        <h2>{connection}</h2>
        <dl>{[...machines].map(id => <div key={id}>
          <dt><code>{id || local}</code></dt><dd>{online(id) ? tr('已连接') : tr('已断开')}</dd>
        </div>)}</dl>
        <p>{tr('上次刷新')} <time>{query.dataUpdatedAt ? localTime(query.dataUpdatedAt) : '—'}</time></p>
        <p><code>{mcp.summary.label}</code></p>
        {mcp.error && <p>{mcp.error}</p>}
        {issue && <p>{issue}</p>}
        {retryPull && <button type="button" className="text-button" onClick={retryPull}>{tr('拉取失败 · 重试')}</button>}
      </div>
    </Detail>}
    {selected && <SessionDetail selected={selected.row} target={selected.target} row={current} refresh={refresh} inbox={inbox}
      machine={machineLabel(selected.row.terminal, local)} group={names.get(selected.row.terminal.group_id || '')} close={() => select(undefined)} />}
    {note && <NoteReader initial={note} close={() => openNote('')} search={q => { openNote(''); setSearch(q); setTab('笔记') }} />}
  </main>
}

function NoteList({search, setSearch, open}: {search: string; setSearch: (text: string) => void; open: (path: string) => void}) {
  const {root, revision} = useDesk()
  const [q, setQuery] = useState(search.trim())
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 180)
    return () => clearTimeout(timer)
  }, [search])
  const query = useQuery({
    queryKey: ['mobile-notes', root, revision, q], gcTime: 0, retry: false,
    queryFn: ({signal}) => post<QueryResult>('query', {q, mode: q ? 'keyword' : 'graph_only', limit: 40}, signal),
    enabled: q === search.trim(),
  })
  const recent = new Map<string, number>()
  if (!search.trim()) {
    try {
      for (const item of readVisits(localStorage.getItem(visitsKey(root))).opened) recent.set(item.path, item.time)
    } catch { /* A fresh browser may have no history. */ }
  }
  const notes = new Map([...recent.keys()].map(path => [path, leaf(path).replace(/\.md$/i, '')]))
  for (const item of query.data?.items || []) notes.set(item.path, item.title || leaf(item.path))
  return <>
    <label className="mobile-search">
      <Icon name="search" />
      <input type="search" placeholder={tr('搜索笔记')} aria-label={tr('搜索笔记')} value={search}
        onChange={e => setSearch(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
        }} />
    </label>
    <div className="mobile-scroll" key={q}>
      {query.isError && <div className="mobile-error" role="alert">{tr('无法读取笔记')}
        <button type="button" onClick={() => void query.refetch()}>{tr('重试')}</button></div>}
      {q !== search.trim() || query.isPending ? <p role="status">{tr('正在读取…')}</p>
        : !notes.size && !query.isError ? <p>{q ? tr('没有匹配的笔记') : tr('暂无笔记')}</p>
        : [...notes].map(([path, title]) => <button type="button" className="mobile-row" key={path} onClick={() => open(path)}>
          <strong>{title}</strong>{recent.has(path) && <time>{localTime(recent.get(path)!)}</time>}
          <code>{path}</code>
        </button>)}
    </div>
  </>
}

function NoteReader({initial, close, search}: {initial: string; close: () => void; search: (q: string) => void}) {
  const desk = useDesk()
  const [stack, setStack] = useState([initial])
  const path = stack[stack.length - 1]
  const query = useQuery({
    queryKey: ['mobile-note', desk.root, path, desk.revision], gcTime: 0, retry: false,
    queryFn: ({signal}) => readNote(path, signal),
  })
  const doc = query.data
  useEffect(() => {
    if (!doc) return
    const key = visitsKey(desk.root)
    try {
      const history = readVisits(localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify(recordVisits(history, {opened: doc.path, closed: []}, Date.now())))
    } catch { /* Reading also works without local storage. */ }
  }, [desk.root, doc])
  return <Detail key={path} title={doc?.title || leaf(path)} back={() => stack.length > 1 ? setStack(stack.slice(0, -1)) : close()}
    busy={query.isFetching} refresh={() => void query.refetch()}>
    {query.isError && <p role="alert">{tr('无法读取笔记')}</p>}
    {query.isPending && <p role="status">{tr('正在读取…')}</p>}
    {doc && <div className="mobile-reader">
      <code>{doc.path}</code>
      <Desk value={{...desk, searchTag: search, missing: async target => search(target)}}>
        <Reading doc={doc} open={next => { if (next !== path) setStack([...stack, next]) }} />
      </Desk>
    </div>}
  </Detail>
}
