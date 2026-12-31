import {Activity, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type PointerEvent, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, errorText, inboxSnapshot, queryVault, readVaultNote, type PersonalChatAgent} from './api'
import {displayIdentity, isLiveTerminal, terminalName} from './agentLabels'
import {Desk, useDesk} from './desk'
import {groupLabel} from './groupState'
import type {Walk} from './useWalk'
import {isPdf, pdfPath} from './pdf'
import {machineLabel} from './HerdrHub'
import {Icon} from './Icon'
import {getLocale, tr, type Message} from './i18n'
import type {useHerdrInbox} from './Inbox'
import {clearInboxEvents, findInboxRow, inboxKey, inboxMachine, markInboxRead, sameCandidate, type InboxEvent, type InboxRow, type InboxStatus} from './inboxModel'
import {MobileSession} from './MobileSession'
import {useDismissedSessions} from './shell/dismissedSessions'
import {SessionHandoff} from './shell/SessionHandoff'
import {SessionWorkspace} from './shell/SessionWorkspace'
import {agentKey, type WorkflowFeed, type OpenRun} from './shell/agentFeed'
import {readLastSessionMachine, rememberSessionMachine} from './machineBot'
import {MobileNewSession} from './MobileNewSession'
import {MachineList} from './Machines'
import {AgentFiles} from './AgentFiles'
import {useMobileNotifications} from './mobileNotifications'
import type {HerdrInboxItem} from './mygo'
import {looksLikePath} from './pathLabel'
import {PathLabel} from './ui/path-label'
import {sessionState} from './PersonalSessions'
import {localTime} from './ProjectControls'
import type {ProjectSpace} from './shell/ProjectSessions'
import {ProjectHub, ProjectWorkspace} from './ProjectHub'
import {AgentPortrait, AgentSpotlight} from './shell/AgentPortrait'
import {Reading} from './Reading'
import {Modal} from './Search'
import type {AgentController} from './useAgentCards'
import type {MCPStatusController} from './useMCPStatus'
import type {WorkspaceMode} from './store'
import {readVisits, saveVisits, visitsSnapshot} from './workspaceHistory'
import {isShellSession} from './workspaceTerminal'
import {
  Button, DropdownMenu, IconButton, SegmentedControl, Select, TextField,
  type MenuAction, type SelectOption,
} from './ui'

const canvasKey = 'wuwei.mobile.canvas'
const phoneLandscapeQuery = '(pointer: coarse) and (max-height: 500px) and (max-width: 960px)'
export function useMobileView(root: string, inboxRequest: number) {
  const media = useMemo(() => matchMedia('(max-width: 640px)'), [])
  const landscape = useMemo(() => matchMedia(phoneLandscapeQuery), [])
  const [narrowWidth, setNarrowWidth] = useState(media.matches)
  const [phoneLandscape, setPhoneLandscape] = useState(landscape.matches)
  const view = inboxRequest ? 'inbox' : new URLSearchParams(location.search).get('view')
  const linked = view === 'mobile' || view === 'herdr' || view === 'inbox' || view === 'notes'
  const explicitDesktop = !linked && (view === 'workspace' || view === 'canvas')
  const [desktop, setDesktop] = useState(explicitDesktop)
  useEffect(() => {
    try { sessionStorage.removeItem(canvasKey) } catch { /* Ignore storage failures. */ }
  }, [])
  useEffect(() => {
    let wasNarrow = media.matches || landscape.matches
    const resize = () => {
      const nextNarrow = media.matches
      const nextLandscape = landscape.matches
      setNarrowWidth(nextNarrow)
      setPhoneLandscape(nextLandscape)
      if ((nextNarrow || nextLandscape) && !wasNarrow && !explicitDesktop) setDesktop(false)
      wasNarrow = nextNarrow || nextLandscape
    }
    media.addEventListener('change', resize)
    landscape.addEventListener('change', resize)
    return () => {
      media.removeEventListener('change', resize)
      landscape.removeEventListener('change', resize)
    }
  }, [media, landscape, explicitDesktop])
  useEffect(() => { if (inboxRequest) setDesktop(false) }, [inboxRequest])
  const narrow = narrowWidth || phoneLandscape
  const mobileMode = linked || (narrow && location.pathname !== '/personal' && view !== 'kanban')
  const available = !!root && mobileMode
  function switchView() {
    setDesktop(value => !value)
  }
  return {
    narrow,
    mobile: available && !desktop,
    mobilePending: !root && mobileMode && !desktop,
    fullView: available && desktop,
    switchView,
    view,
  }
}

// Feed explicit host permission states into the same transition log as blocked turns.
export function mobileStatus({terminal, exit_code}: HerdrInboxItem): InboxStatus | undefined {
  if (exit_code != null) return exit_code || terminal.status === 'error' ? 'error' : 'finished'
  if (isLiveTerminal(terminal) && (sessionState(terminal.status || '').tone === 'blocked' ||
      terminal.status === 'attention' || terminal.status === 'waiting')) return 'blocked'
  return undefined
}

type Inbox = ReturnType<typeof useHerdrInbox>
type Props = {
  view: string | null
  vault: string
  walk: Walk
  projectSpace: ProjectSpace
  feed: WorkflowFeed
  openBot?: () => void
  onOpenMode?: (mode: WorkspaceMode) => void
  onOpenSearch?: () => void
  onToggleTheme?: () => void
  isDark?: boolean
  noteCount?: number
  machineLabel?: string
  openRun: OpenRun
  refreshLayout: () => void
  agents: AgentController
  inbox: Inbox
  mcp: MCPStatusController
  issue?: string
  retryPull?: () => void
}
type Tab = '会话' | '任务' | '笔记'
const filters = [['all', '全部'], ['attention', '待处理'], ['working', '运行中'], ['done', '已完成']] as const
type Filter = typeof filters[number][0]
const labels: Record<InboxStatus, Message> = {
  blocked: '待处理', error: '待处理', working: '运行中', done: '已完成', finished: '已完成', idle: '空闲', unknown: '状态未知',
}

const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
const matchFilter = (row: InboxRow, id: Filter) => id === 'all' || row.filter === id || (id === 'done' && row.status === 'finished')
const LOCAL_MACHINE_VALUE = '__local__'
const encodeMachine = (id: string) => id === '' ? LOCAL_MACHINE_VALUE : id
const decodeMachine = (v: string) => v === LOCAL_MACHINE_VALUE ? '' : v

function mobileBucketName(row: InboxRow, groups: Map<string, string>, local: string) {
  const t = row.terminal
  if (row.current_vault && t.group_id && groups.has(t.group_id)) return groups.get(t.group_id)!
  const raw = t.cwd?.replace(/[\\/]+$/, '')
  if (raw) {
    const segs = raw.split(/[\\/]/).filter(Boolean)
    const tail = segs.at(-1)
    if (tail && !/\.[a-z0-9]{1,5}$/i.test(tail)) return tail
    const parent = segs.at(-2)
    if (parent) return parent
  }
  return t.machine || local
}

function mobileShortTime(ms?: number) {
  if (!ms || !Number.isFinite(ms)) return ''
  const date = new Date(ms)
  const now = new Date()
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
    return date.toTimeString().slice(0, 5)
  }
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((startToday - startTarget) / 86400000)
  if (days === 1) return tr('昨天')
  if (days > 1 && days < 7) {
    if (getLocale().startsWith('zh')) return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()]
    return date.toLocaleDateString(getLocale(), {weekday: 'short'})
  }
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
}

function WorkflowDrop({feed, open}: {feed: WorkflowFeed; open: OpenRun}) {
  const run = feed.first
  const label = run ? feed.title(run) + ' · ' + feed.status(run) : ''
  if (!run) return null
  return <button type="button" className="mdeck-run-link mdeck-drop" aria-live="polite" onClick={() => open(run)}>
    <span>{label}</span>
  </button>
}

function Detail({title, back, refresh, busy, children}: {
  title: string; back: () => void; refresh: () => void; busy: boolean; children: ReactNode
}) {
  return <Modal title={title} close={back} className="mobile-detail">
    <header className="mdeck-sheet-header mobile-header">
      <button type="button" className="mobile-back" onClick={back}>{tr('返回')}</button>
      <strong>{title}</strong>
      <IconButton icon={<Icon name="refresh" />} label={tr('刷新')} disabled={busy} onClick={refresh} />
    </header>
    <div className="mobile-scroll">{children}</div>
  </Modal>
}

function State({status}: {status: InboxStatus}) {
  if (status !== 'blocked' && status !== 'error') return null
  return <span className="mobile-state" data-status={status}>{tr(labels[status])}</span>
}

function NotificationState({status, live}: {status: InboxStatus; live: boolean}) {
  if (!live) return <span className="mobile-state" data-status="ended">{tr('已结束')}</span>
  const text = status === 'blocked' ? tr('待处理')
    : status === 'error' ? tr('异常')
    : status === 'done' ? tr('已完成')
    : status === 'finished' ? tr('已退出')
    : ''
  if (!text) return null
  return <span className="mobile-state" data-status={status}>{text}</span>
}

function attentionLabel(status?: string) {
  const state = sessionState(status || '')
  return tr(state.tone === 'blocked' && status !== 'blocked' ? state.label : '等待确认')
}

function rowSnippet(row: InboxRow, name: string): string {
  if (row.exit_code) return tr('退出码 {0}', row.exit_code)
  if (row.message && row.message !== name) return row.message
  if (row.filter === 'attention') return row.status === 'error' ? tr('异常') : attentionLabel(row.kind || row.terminal.status)
  return ''
}

export function MobileShell({view, vault, walk, projectSpace, feed:workflow, openRun, openBot, onOpenMode, onOpenSearch, onToggleTheme, isDark, noteCount, machineLabel:hostName, refreshLayout, agents, inbox, mcp, issue, retryPull}: Props) {
  const desk = useDesk()
  const dismissed = useDismissedSessions()
  const {rows: allRows, query, log, unread, count, updateLog} = inbox
  const rows = useMemo(() => allRows.filter(r => !dismissed.has(inboxKey(r.terminal))), [allRows, dismissed])
  const [tab, setTab] = useState<Tab>(view === 'tasks' ? '任务' : view === 'notes' ? '笔记' : '会话')
  const focusSearch = useCallback((el: HTMLInputElement | null) => el?.focus(), [])
  const [botOrigin, setBotOrigin] = useState<DOMRect>()
  const motion = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const [openedTasks, setOpenedTasks] = useState(tab === '任务')
  const [history, setHistory] = useState(view === 'inbox')
  const [filter, setFilter] = useState<Filter>('all')
  const [machine, setMachine] = useState('*')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [notifNotice, setNotifNotice] = useState<{event: InboxEvent; text: string}>()
  const [spotlightExpanded, setSpotlightExpanded] = useState(false)
  const [selected, select] = useState<{row: InboxRow; origin?: DOMRect; target?: PersonalChatAgent; terminal?: boolean}>()
  const [actionRow, setActionRow] = useState<InboxRow>()
  const [handoffRow, setHandoffRow] = useState<InboxRow>()
  const [confirmKill, setConfirmKill] = useState(false)
  const [actionBusy, setActionBusy] = useState<'stop' | 'kill'>()
  const [actionError, setActionError] = useState('')
  const [listNotice, setListNotice] = useState('')
  const pressTimer = useRef<number | undefined>(undefined)
  const pressOrigin = useRef<{x: number; y: number} | undefined>(undefined)
  const longPressed = useRef(false)
  useEffect(() => () => window.clearTimeout(pressTimer.current), [])
  useEffect(() => {
    if (!listNotice) return
    const timer = window.setTimeout(() => setListNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [listNotice])
  const [launch, setLaunch] = useState<string>()
  const [statusOpen, setStatusOpen] = useState(false)
  useEffect(() => {
    if (mcp.notifications.requested) setStatusOpen(true)
  }, [mcp.notifications.requested])
  const [skills, setSkills] = useState<string>()
  const [note, openNote] = useState('')
  const [search, setSearch] = useState('')
  const [sessionSearch, setSessionSearch] = useState<string>()
  const searching = sessionSearch !== undefined && tab === '会话' && !history
  const notifications = useMobileNotifications(desk.root, vault, log.events)
  const {herdr} = agents
  const known = herdr?.machines || []
  const local = herdr?.core_name || known.find(m => m.local)?.name || tr('服务端')
  const machines = new Set(['', ...known.map(m => m.local ? '' : m.name), ...rows.map(r => r.terminal.machine || '')])
  for (const name of mcp.connected || []) machines.add(name)
  for (const peer of mcp.snapshot?.offline ?? []) if (!peer.collect_only) machines.add(peer.name)
  const states = new Map(rows.map(r => [r.terminal.machine, r.machine_state]))
  const offline = query.isError || herdr?.available === false
  const online = (name: string) => !offline && (name && mcp.connected
    ? mcp.connected.has(name) : inboxMachine(name, known, states.get(name)).online)
  const connected = mcp.snapshot ? Number(online('')) + mcp.snapshot.clients.length : [...machines].filter(online).length
  const connection = query.isError || offline && connected === 0 ? tr('已断开') : query.isPending ? tr('连接中') : tr('{0} 台在线', connected)
  const warning = issue || retryPull || mcp.error || mcp.summary.tone === 'error'
  const names = new Map(walk.allGroups.map(g => [g.id, groupLabel(g)]))
  const times = new Map(log.seen.map(s => [s.key, s.since]))
  const byKey = new Map(rows.map(row => [inboxKey(row.terminal), row]))
  const needle = searching ? sessionSearch.trim().toLocaleLowerCase() : ''
  const matches = rows.filter(({terminal:t}) => (machine === '*' || (t.machine || '') === machine) && (!needle ||
    [terminalName(t),t.machine || local,t.agent,t.cwd,names.get(t.group_id || '')]
      .some(value => value?.toLocaleLowerCase().includes(needle))))
  const visible = matches.filter(r => matchFilter(r, filter))
  const attentionRows = matches.filter(r => r.filter === 'attention' && online(r.terminal.machine || ''))
  const events = log.events.filter(e => machine === '*' || e.machine === machine)
  const unreadHere = events.filter(e => !e.read)
  const endedHere = events.filter(e => !findInboxRow(e, rows, byKey))
  const feed = unreadOnly ? unreadHere : events
  if (history) for (const event of log.events) machines.add(event.machine)
  if (machine !== '*') machines.add(machine)

  const machineOptions: SelectOption[] = [
    {value: '*', label: tr('全部机器')},
    ...[...machines].map(id => {
      const isUp = online(id)
      return {
        value: encodeMachine(id),
        label: (id || tr('服务端')) + (isUp ? '' : ' · ' + tr('离线')),
        icon: <i className="mdeck-machine-dot" data-online={isUp} aria-hidden="true" />,
      }
    }),
  ]

  function refresh() {
    void agents.refreshHerdr()
    void query.refetch({cancelRefetch: false})
    if (statusOpen) void mcp.refresh()
    if (tab === '笔记') refreshLayout()
    if (tab === '笔记' || !desk.workspaceReady) desk.refresh()
  }
  function inspect(row: InboxRow, origin?: DOMRect) {
    const key = inboxKey(row.terminal)
    if (log.events.some(e => !e.read && e.key === key)) updateLog(markInboxRead(log, e => e.key === key))
    rememberSessionMachine(row.terminal.machine || '')
    select({row, origin})
  }
  function startSession(id: string) {
    setStatusOpen(false)
    let target = id
    if (target === '*') {
      const remembered = readLastSessionMachine()
      if (remembered !== undefined && online(remembered)) target = remembered
    }
    setLaunch(target)
    void mcp.refresh()
  }
  function clearLongPress() {
    window.clearTimeout(pressTimer.current)
    pressTimer.current = undefined
    pressOrigin.current = undefined
  }
  function openRowActions(row: InboxRow) {
    longPressed.current = true
    setActionError('')
    setConfirmKill(false)
    setActionBusy(undefined)
    setActionRow(row)
  }
  function startLongPress(row: InboxRow, event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    clearLongPress()
    pressOrigin.current = {x: event.clientX, y: event.clientY}
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = undefined
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(12)
      openRowActions(row)
    }, 460)
  }
  function moveLongPress(event: PointerEvent<HTMLButtonElement>) {
    const start = pressOrigin.current
    if (!start) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) clearLongPress()
  }
  function closeRowActions() {
    if (actionBusy) return
    setActionRow(undefined)
    setConfirmKill(false)
    setActionError('')
  }
  async function stopRowSession(target: InboxRow) {
    const snap = inboxSnapshot(target)
    if (!snap || actionBusy) return
    setActionBusy('stop')
    setActionError('')
    try {
      const res = await agentApi.sendInboxInput(snap, {keys: ['ctrl+c']})
      if (!res?.ok) throw new Error(tr('发送失败，请重试。'))
      setActionRow(undefined)
      setListNotice(tr('已发送停止信号'))
      refresh()
    } catch (err) {
      setActionError(errorText(err))
    } finally {
      setActionBusy(undefined)
    }
  }
  async function killRowSession(target: InboxRow) {
    if (actionBusy) return
    setActionBusy('kill')
    setActionError('')
    try {
      const t = target.terminal
      if (isLiveTerminal(t) && target.exit_code == null) {
        const fresh = await agentApi.inbox()
        if (!fresh.some(r => sameCandidate(target, r) && target.created_ms === r.created_ms && isLiveTerminal(r.terminal))) {
          throw new Error(tr('终端已变化，请刷新后重试'))
        }
        await agents.killTerminal(t.address)
      }
      dismissed.dismiss(inboxKey(t))
      setActionRow(undefined)
      setConfirmKill(false)
      setListNotice(tr('已结束会话'))
      refresh()
    } catch (err) {
      setActionError(errorText(err))
    } finally {
      setActionBusy(undefined)
    }
  }
  const match = selected && (byKey.get(inboxKey(selected.row.terminal)) ??
    rows.find(row => !!row.created_ms && agentKey(desk.root,row) === agentKey(desk.root,selected.row)))
  const current = match && match.created_ms === selected?.row.created_ms && (match.terminal.vault === selected?.row.terminal.vault || (!selected?.row.terminal.vault && match.current_vault))
    ? match : undefined
  const session = selected && agentKey(desk.root, selected.row)
  const selectedRun = current && workflow.forSession(current)

  const leadAttention = filter === 'all' ? attentionRows[0] : undefined
  const restAttention = attentionRows.slice(1)
  const sessionRows = leadAttention ? visible.filter(row => !attentionRows.includes(row)) : visible
  const groupedSessions: {label: string; items: InboxRow[]}[] = []
  const byBucket = new Map<string, InboxRow[]>()
  for (const row of sessionRows) {
    const label = mobileBucketName(row, names, local)
    let items = byBucket.get(label)
    if (!items) {
      items = []
      byBucket.set(label, items)
      groupedSessions.push({label, items})
    }
    items.push(row)
  }

  return <main className="mobile-shell mdeck-shell"
    onPointerDownCapture={() => { longPressed.current = false }}
    onClickCapture={event => {
      // 松手时浏览器会把合成的点击发给指尖下刚弹出的菜单项。仅吞掉同一次按压的点击。
      if (!longPressed.current || !event.detail) return
      longPressed.current = false
      event.preventDefault()
      event.stopPropagation()
    }}>
    {botOrigin && <AgentSpotlight origin={botOrigin} close={() => setBotOrigin(undefined)} animate={motion}
      state={workflow.attention ? 'listen' : 'idle'}>
      <strong>Bloub</strong>
      <span className="ui-meta">{connection} · {workflow.summary || tr('工作流')}</span>
      <div className="ap-actions">
        {openBot && <button type="button" onClick={openBot}>Personal Bot</button>}
        <button type="button" onClick={() => openRun(workflow.first)}>{tr('工作流')}</button>
        <button type="button" onClick={() => {setBotOrigin(undefined); startSession(machine)}}>{tr('新建会话')}</button>
      </div>
    </AgentSpotlight>}
    <header key={tab} className="mdeck-header mobile-header">
      <div className="mdeck-brand">
        <AgentPortrait label={tr('和 Bloub 互动')} size={28} animate={motion && !botOrigin && !selected}
          state={workflow.attention ? 'listen' : 'idle'} onActivate={setBotOrigin}/>
        {!searching && <>
          <strong className="mdeck-vault" title={vault}>{vault}</strong>
          <button type="button" className="mdeck-fleet mobile-connection ui-meta" aria-haspopup="dialog"
            data-warning={!!warning || offline} onClick={() => setStatusOpen(true)}>
            <span>{connection}</span>
          </button>
        </>}
      </div>
      {searching ? <div className="mdeck-find">
        <input ref={focusSearch} type="search" aria-label={tr('搜索会话')}
          placeholder={tr('搜索会话')} value={sessionSearch} onChange={event => setSessionSearch(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') {event.preventDefault(); setSessionSearch(undefined)} }}/>
        <button type="button" onClick={() => setSessionSearch(undefined)}>{tr('取消')}</button>
      </div> : <>
        <div className="mdeck-header-actions">
          {tab === '会话' && !history && <IconButton icon={<Icon name="search"/>} label={tr('搜索会话')} onClick={() => setSessionSearch('')}/>}
          {tab === '会话' && !history && <IconButton className="mdeck-new mobile-new" icon={<Icon name="squarePen"/>}
            aria-haspopup="dialog" label={tr('新建会话')} onClick={() => startSession(machine)}/>}
          {tab !== '任务' && <IconButton icon={<Icon name="refresh" />} label={tr('刷新')} disabled={query.isFetching} onClick={refresh} />}
        </div>
      </>}
    </header>

    {tab === '会话' && <>
      <WorkflowDrop feed={workflow} open={openRun}/>
      <section className="mdeck-toolbar" aria-label={tr('会话状态')}>
        {!history && rows.length > 0 && <div className="mdeck-toolbar-row">
          <SegmentedControl<Filter>
            aria-label={tr('会话状态')}
            className="mdeck-filters"
            selected={filter}
            onSelect={setFilter}
            items={filters.map(([id, label]) => ({
              id,
              label: tr(label),
              count: matches.filter(r => matchFilter(r, id)).length,
            }))}
          />
        </div>}
        <div className="mdeck-toolbar-row mdeck-toolbar-split mobile-switch">
          <Select
            className="mdeck-machine-select"
            size="sm"
            aria-label={tr('按机器筛选')}
            value={encodeMachine(machine)}
            onChange={v => { setMachine(decodeMachine(v)); setNotifNotice(undefined) }}
            options={machineOptions}
          />
          <SegmentedControl<'sessions' | 'notifications'>
            aria-label={tr('通知')}
            className="mdeck-mode"
            selected={history ? 'notifications' : 'sessions'}
            onSelect={v => { setHistory(v === 'notifications'); setNotifNotice(undefined) }}
            items={[
              {id: 'sessions', label: tr('会话')},
              {id: 'notifications', label: tr('通知'), count: unread || undefined},
            ]}
          />
          {history && <div className="mdeck-notif-quick">
            <Button variant="ghost" disabled={!unreadHere.length} onClick={() => {
              updateLog(markInboxRead(log, e => unreadHere.includes(e))); setUnreadOnly(false); setNotifNotice(undefined)
            }}>{tr('全部标为已读')}</Button>
            {endedHere.length > 0 ? <Button variant="ghost" onClick={() => {
              updateLog(clearInboxEvents(log, e => endedHere.includes(e)))
              setNotifNotice(undefined)
            }}>{tr('清空已结束')}</Button> : <Button variant="ghost" disabled={!events.length} onClick={() => {
              updateLog(clearInboxEvents(log, e => events.includes(e)))
              setUnreadOnly(false)
              setNotifNotice(undefined)
            }}>{tr('清空记录')}</Button>}
          </div>}
        </div>
      </section>

      {offline && <div className="mobile-availability" role="status">
        <span>{query.dataUpdatedAt && query.isError ? tr('刷新失败，以下为上次结果') : tr('Herdr 暂时无法连接')}</span>
        <Button disabled={query.isFetching} onClick={refresh}>{tr('重试')}</Button>
      </div>}

      <div className="mobile-scroll mdeck-scroll" key={JSON.stringify([history, filter, machine])}>
        {history ? <>
          <div className="mobile-actions mdeck-notif-bar">
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)}>
              {tr('仅未读')} <code>{unreadHere.length}</code>
            </button>
            {notifications.supported && <button type="button" onClick={notifications.toggle}>
              {notifications.enabled ? tr('关闭浏览器通知') : tr('开启浏览器通知')}
            </button>}
          </div>
          {notifications.failed && <p role="status">{tr('浏览器通知不可用，请检查网站权限')}</p>}
          {notifNotice && <div className="mdeck-notif-notice" role="status">
            <span>{notifNotice.text}</span>
            <button type="button" onClick={() => {
              const target = notifNotice.event
              updateLog(clearInboxEvents(log, item =>
                item.key === target.key && item.at === target.at && item.turn === target.turn && item.status === target.status))
              setNotifNotice(undefined)
            }}>{tr('移除')}</button>
          </div>}
          {!feed.length && <p role="status">{tr('暂无通知')}</p>}
          {feed.map(e => {
            const row = findInboxRow(e, rows, byKey)
            const scopeText = e.group ? (names.get(e.group) || e.group) : (row?.terminal.cwd ? leaf(row.terminal.cwd) : tr('未关联'))
            return <button type="button" className="mdeck-notif-card mobile-row" data-unread={!e.read}
              data-ended={!row || undefined}
              aria-description={e.read ? undefined : tr('未读')} key={e.key + e.at} onClick={() => {
              updateLog(markInboxRead(log, item => item === e))
              if (row) {
                setNotifNotice(undefined)
                rememberSessionMachine(row.terminal.machine || '')
                select({row})
              } else {
                setNotifNotice({
                  event: e,
                  text: tr('「{0}」会话已结束，无法打开', displayIdentity(e.title)),
                })
              }
            }}>
              <div className="mdeck-run-top">
                <strong>{displayIdentity(e.title)}</strong>
                <NotificationState status={e.status} live={!!row} />
              </div>
              <span className="mobile-meta">
                <code>{e.machine || local}</code>
                <span>{scopeText}</span>
                <time>{localTime(e.at)}</time>
              </span>
            </button>
          })}
          <p className="mdeck-footnote">{tr('仅本机保存当前库最近 100 条通知')}</p>
        </> : <>
          {leadAttention && <section className="mdeck-spotlight" aria-label={tr('需要你处理')}>
            <div className="mdeck-spotlight-head">
              <span className="mdeck-spotlight-kicker">
                <i className="mdeck-spotlight-dot" data-error={leadAttention.status === 'error'} />
                {tr('需要你处理')}
              </span>
              <small>{attentionRows.length}</small>
            </div>
            {(() => {
              const t = leadAttention.terminal
              const name = terminalName(t)
              const host = machineLabel(t, local)
              const snippet = rowSnippet(leadAttention, name)
              return <div className="mdeck-spotlight-body">
                <button type="button" className="mobile-row mdeck-spotlight-row"
                  onPointerDown={e => startLongPress(leadAttention, e)} onPointerMove={moveLongPress}
                  onPointerUp={clearLongPress} onPointerCancel={clearLongPress} onPointerLeave={clearLongPress}
                  onContextMenu={e => { e.preventDefault(); clearLongPress(); openRowActions(leadAttention) }}
                  onClick={() => inspect(leadAttention)}>
                  <span className="mdeck-spotlight-copy">
                    <strong>{name}</strong>
                    <code>{displayIdentity(t.address.includes('/') ? t.address : host + '/' + t.address)}</code>
                  </span>
                  {snippet && <span className="mdeck-spotlight-msg">{snippet}</span>}
                </button>
                <div className="mdeck-spotlight-actions">
                  <Button variant="accent" onClick={() => inspect(leadAttention)}>
                    {leadAttention.status === 'error' ? tr('查看异常') : tr('立即处理')}
                  </Button>
                  <Button onClick={() => select({row: leadAttention, terminal: true})}>
                    {tr('终端')}
                  </Button>
                  {restAttention.length > 0 && <button type="button" className="mdeck-spotlight-more"
                    aria-expanded={spotlightExpanded} onClick={() => setSpotlightExpanded(v => !v)}>
                    {spotlightExpanded ? tr('收起其余') : tr('另外 {0} 项待处理', restAttention.length)}
                  </button>}
                </div>
              </div>
            })()}
            {restAttention.length > 0 && <div className="mdeck-spotlight-fold" inert={!spotlightExpanded} data-open={spotlightExpanded}>
              <div className="mdeck-spotlight-fold-inner">
                {restAttention.map(row => {
                  const t = row.terminal, key = inboxKey(t), name = terminalName(t)
                  return <button type="button" className="mdeck-spotlight-mini mobile-row" key={key} onClick={() => inspect(row)}>
                    <span>{name}</span>
                    <code>{rowSnippet(row, name) || machineLabel(t, local)}</code>
                  </button>
                })}
              </div>
            </div>}
          </section>}

          {listNotice && <div className="mdeck-notif-notice" role="status">
            <span>{listNotice}</span>
          </div>}

          {!visible.length && !offline && <p role="status">
            {query.isPending ? tr('正在读取终端…') : rows.length ? tr('没有匹配的终端') : tr('暂无 Herdr 会话')}
            {!rows.length && dismissed.count > 0 && <button type="button" className="text-button" onClick={dismissed.restoreAll}>
              {tr('恢复已隐藏 ({0})', dismissed.count)}
            </button>}
          </p>}

          <div className="mdeck-card-list">
            {groupedSessions.map(group => <section key={group.label} className="mdeck-bucket" aria-label={group.label}>
              <h3 className="mdeck-bucket-head">{group.label}</h3>
              {group.items.map(row => {
                const t = row.terminal, key = inboxKey(t), name = terminalName(t), host = machineLabel(t, local)
                const isOnline = online(t.machine || '')
                const since = times.get(key)
                const snippet = rowSnippet(row, name)
                const run = workflow.forSession(row)
                const activeRow = selected && inboxKey(selected.row.terminal) === key
                const phase = !isOnline ? 'offline' : row.filter === 'attention' || run?.status === 'blocked' ? 'attention'
                  : row.status === 'working' && isLiveTerminal(t) && row.exit_code == null ? 'working' : 'idle'
                const stamp = mobileShortTime(since || row.created_ms)
                return <div className="mdeck-agent" key={key} data-offline={!isOnline} data-selected={activeRow || undefined}>
                  <i className={phase === 'working' ? 'mdeck-phase-dot' : 'mdeck-phase-glyph'} data-phase={phase} aria-hidden="true"/>
                  {!isShellSession(t) && <AgentPortrait terminal={t} size={24} label={tr('查看 {0} 的进度', name)} onActivate={origin => inspect(row, origin)}/>}
                  <button type="button" className="mdeck-run-card mobile-row" data-offline={!isOnline} data-status={isOnline ? row.status : undefined}
                    onPointerDown={e => startLongPress(row, e)} onPointerMove={moveLongPress}
                    onPointerUp={clearLongPress} onPointerCancel={clearLongPress} onPointerLeave={clearLongPress}
                    onContextMenu={e => { e.preventDefault(); clearLongPress(); openRowActions(row) }}
                    onClick={() => inspect(row)}>
                    <span className="mdeck-run-top">
                      <strong className="mdeck-run-title">{name}</strong>
                      {!isOnline ? <span className="mdeck-row-flag">{tr('离线')}</span>
                        : run ? <span className="mobile-state">{workflow.status(run)}</span>
                        : <State status={row.status}/>}
                      {stamp && <time className="mdeck-row-time">{stamp}</time>}
                    </span>
                    <span className="mobile-meta">
                      <code>{displayIdentity(t.address.includes('/') ? t.address : host + '/' + t.address)}</code>
                      {t.cwd && <code title={t.cwd}>{leaf(t.cwd)}</code>}
                      {t.turn != null ? <code className="mobile-turn">{tr('第 {0} 轮', t.turn)}</code> : row.status === 'working' && since &&
                        <code className="mobile-turn">{tr('已观察 {0} 秒', Math.max(0, Math.round((query.dataUpdatedAt - since) / 1000)))}</code>}
                    </span>
                    {snippet && <span className="mdeck-run-snippet mobile-reason">
                      {row.exit_code ? <code>{snippet}</code> : looksLikePath(snippet) ? <PathLabel path={snippet} /> : snippet}
                    </span>}
                  </button>
                </div>
              })}
            </section>)}
          </div>
        </>}
      </div>
    </>}

    <nav className="mobile-tabs mdeck-bottom-nav" aria-label={tr('手机视图')} onKeyDown={event => {
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button'))
      const target = (event.target as Element)?.closest<HTMLButtonElement>('button')
      const index = target ? items.indexOf(target) : -1
      const next = {ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: items.length - 1}[event.key]
      if (index < 0 || next === undefined) return
      event.preventDefault()
      items[(next + items.length) % items.length].focus()
    }}>
      <button type="button" data-nav="agents" aria-label={tr('会话')} title={tr('会话')}
        aria-current={tab === '会话' ? 'page' : undefined} onClick={() => {
          setSessionSearch(undefined)
          setTab('会话')
        }}>
        <Icon name="message" />
        {(unread || count) > 0 && <span className="ui-meta mdeck-nav-count" data-alert>{(unread || count) > 99 ? '99+' : (unread || count)}</span>}
      </button>
      <button type="button" className="mobile-workspace" data-nav="workspace" aria-label={tr('工作区')}
        title={tr('工作区')} onClick={() => projectSpace.enter(walk.group.id)}>
        <Icon name="home" />
      </button>
      <button type="button" data-nav="workflows" aria-label={tr('工作流')}
        title={workflow.summary || tr('工作流')} aria-description={workflow.summary}
        onClick={() => openRun(workflow.first)}>
        <Icon name="workflow" />
        {workflow.attention > 0 && <span className="ui-meta mdeck-nav-count" data-alert>{workflow.attention > 99 ? '99+' : workflow.attention}</span>}
      </button>
      <button type="button" data-nav="projects" aria-label={tr('任务')} title={tr('任务')}
        aria-current={tab === '任务' ? 'page' : undefined} onClick={() => {
          setOpenedTasks(true)
          setSessionSearch(undefined)
          setTab('任务')
        }}>
        <Icon name="box" />
      </button>
      <DropdownMenu label={tr('更多')} button={{
        children: <Icon name="more" />,
        title: tab === '笔记' ? `${tr('更多')} · ${tr('笔记')}` : tr('更多'),
        'aria-current': tab === '笔记' ? 'page' : undefined,
        'aria-description': tab === '笔记' ? tr('笔记') : undefined,
      }} actions={[
        {label: tr('笔记'), current: tab === '笔记', run: () => { refreshLayout(); setSessionSearch(undefined); setTab('笔记') }},
        ...(onOpenMode ? [{label: tr('知识库'), meta: noteCount ? tr('{0} 篇', noteCount) : undefined, run: () => onOpenMode('knowledge')}] : []),
        ...(openBot ? [{label: 'Personal Bot', meta: hostName, run: openBot}] : []),
        ...(onOpenSearch ? [{label: tr('搜索与命令'), divider: true, run: onOpenSearch}] : []),
        ...(onOpenMode ? [{label: tr('设置'), divider: !onOpenSearch, run: () => onOpenMode('settings')}] : []),
        ...(onToggleTheme ? [{label: isDark ? tr('切换浅色主题') : tr('切换深色主题'), run: onToggleTheme}] : []),
        ...(notifications.supported && !(tab === '会话' && history)
          ? [{label: notifications.enabled ? tr('关闭通知') : tr('开启通知'), run: notifications.toggle}] : []),
        {label: connection, divider: true, run: () => setStatusOpen(true)},
      ] satisfies MenuAction[]} />
    </nav>

    {(openedTasks || selected || handoffRow) && <ProjectHub active inbox={inbox} openNote={openNote}
      space={{...projectSpace, inspect, manage: () => { setHistory(false); setTab('会话') }, launch: () => startSession(machine)}}
      follow={(_, target) => {
        const row = rows.find(r => r.terminal.address === target.id && (!r.terminal.machine || r.terminal.machine === target.machine))
        if (row) {
          rememberSessionMachine(row.terminal.machine || '')
          select({row, target})
        } else { setTab('会话'); setHistory(false); setFilter('all'); setMachine('*') }
      }}>
      {openedTasks && <Activity mode={tab === '任务' ? 'visible' : 'hidden'}>
        {desk.workspaceReady ? <ProjectWorkspace /> : <div className="mobile-error mdeck-alert" role="status"><span>{desk.issue || tr('正在读取…')}</span>
          {desk.issue && <Button onClick={refresh}>{tr('重试')}</Button>}</div>}
      </Activity>}
      {selected && session && <MobileSession origin={selected.origin} key={session} session={session} selected={selected.row} target={selected.target} startInTerminal={selected.terminal}
        space={projectSpace} agents={agents} onSelectRow={nextRow => select({row: nextRow})}
        workspace={<><SessionWorkspace space={projectSpace} agents={agents} row={current ?? selected.row}
          disabled={!current || inbox.query.isError || !online(current.terminal.machine || '')} refresh={refresh}/>
          {selectedRun && <button type="button" className="mdeck-run-link" onClick={() => openRun(selectedRun)}>
            {workflow.title(selectedRun)} · {workflow.status(selectedRun)} ↗
          </button>}</>}
        current={current} title={terminalName((current ?? selected.row).terminal)}
        connected={!!current && online(current.terminal.machine || '') && inboxMachine(current.terminal.machine, known, current.machine_state).online} refresh={refresh} inbox={inbox}
        machine={machineLabel(selected.row.terminal, local)} group={names.get((current ?? selected.row).terminal.group_id || '')} close={() => select(undefined)} />}
      {handoffRow && <Modal title={tr('换模型接力')} close={() => setHandoffRow(undefined)} className="mobile-detail mobile-handoff">
        <header className="mdeck-sheet-header mobile-header">
          <button type="button" className="mobile-back" onClick={() => setHandoffRow(undefined)}>{tr('返回')}</button>
          <strong>{tr('换模型接力')}</strong>
          <span />
        </header>
        <SessionHandoff row={handoffRow} space={projectSpace} agents={agents} inbox={inbox}
          pick={() => {}} onSelectRow={nextRow => { setHandoffRow(undefined); select({row: nextRow}) }}
          variant="sheet" currentProvider={handoffRow.terminal.agent || handoffRow.terminal.program}
          turn={handoffRow.terminal.turn} onClose={() => setHandoffRow(undefined)}/>
      </Modal>}
    </ProjectHub>}

    {actionRow && (() => {
      const t = actionRow.terminal
      const name = terminalName(t)
      const host = machineLabel(t, local)
      const isLive = isLiveTerminal(t) && actionRow.exit_code == null
      const isOnline = online(t.machine || '')
      const canStop = isLive && isOnline && !!inboxSnapshot(actionRow) &&
        (actionRow.status === 'working' || actionRow.status === 'blocked')
      return <Modal title={name} close={closeRowActions} className="mobile-detail mdeck-action-sheet">
        <header className="mdeck-sheet-header mobile-header">
          <div className="mdeck-action-title">
            <strong>{name}</strong>
            <code className="ui-meta">{displayIdentity(t.address.includes('/') ? t.address : host + '/' + t.address)}
              {t.turn != null && ' · ' + tr('第 {0} 轮', t.turn)}</code>
          </div>
          <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={closeRowActions}/>
        </header>
        <div className="mdeck-action-list">
          {actionError && <p className="mdeck-action-error" role="alert">{actionError}</p>}
          {confirmKill ? <div className="mdeck-action-confirm">
            <p>{tr('确定结束「{0}」终端进程并移除？', name)}</p>
            <div className="mdeck-action-confirm-btns">
              <Button variant="ghost" disabled={!!actionBusy} onClick={() => setConfirmKill(false)}>{tr('取消')}</Button>
              <button type="button" className="mdeck-action-danger-btn" disabled={!!actionBusy}
                onClick={() => void killRowSession(actionRow)}>
                {actionBusy === 'kill' ? tr('正在处理…') : tr('确认结束')}
              </button>
            </div>
          </div> : <>
            {!isShellSession(t) && <button type="button" className="mdeck-action-item" disabled={!!actionBusy}
              onClick={() => { const row = actionRow; setActionRow(undefined); setHandoffRow(row) }}>
              {tr('交接 / 换模型')}
            </button>}
            {canStop && <button type="button" className="mdeck-action-item" disabled={!!actionBusy}
              onClick={() => void stopRowSession(actionRow)}>
              {actionBusy === 'stop' ? tr('正在处理…') : tr('停止当前轮')}
            </button>}
            <button type="button" className="mdeck-action-item" disabled={!!actionBusy}
              onClick={() => { const row = actionRow; setActionRow(undefined); select({row, terminal: true}) }}>
              {tr('打开终端')}
            </button>
            <button type="button" className="mdeck-action-item" disabled={!!actionBusy}
              onClick={() => { dismissed.dismiss(inboxKey(t)); setActionRow(undefined) }}>
              {tr('从列表隐藏')}
            </button>
            <button type="button" className="mdeck-action-item" data-danger="true" disabled={!!actionBusy || (isLive && !isOnline)}
              onClick={() => {
                if (isLive) setConfirmKill(true)
                else void killRowSession(actionRow)
              }}>
              {tr('结束并删除')}
            </button>
          </>}
        </div>
      </Modal>
    })()}

    {note && <NoteReader initial={note} onRead={walk.open} close={() => openNote('')} search={q => { openNote(''); setSearch(q); setTab('笔记') }} />}
    {tab === '笔记' && <NoteList walk={walk} search={search} setSearch={setSearch} open={path => {
      if (isPdf(path)) projectSpace.enter(walk.group.id, path)
      else openNote(path)
    }} />}

    {skills !== undefined && <Modal title={tr('Skill 管理')} close={() => setSkills(undefined)} className="mobile-detail mobile-skills">
      <header className="mdeck-sheet-header mobile-header">
        <button type="button" className="mobile-back" onClick={() => setSkills(undefined)}>{tr('返回')}</button>
        <strong>{tr('Skill 管理')}</strong>
      </header>
      <div className="mobile-scroll">
        <AgentFiles kind="skill" snapshot={mcp.snapshot} machine={skills} setMachine={setSkills} root={desk.root || ''}
          openVault={() => setSkills(undefined)} />
      </div>
    </Modal>}

    {statusOpen && skills === undefined && <Detail title={tr('连接状态')} back={() => setStatusOpen(false)} refresh={refresh} busy={query.isFetching}>
      <div className="mobile-info mobile-machine-status">
        <MachineList herdr={herdr} mcp={mcp} inbox={inbox} skills={setSkills} startSession={startSession} sessions={id => {
          setTab('会话'); setMachine(id); setHistory(false); setFilter('all'); setStatusOpen(false)
        }} />
        <p>{tr('上次刷新')} <time>{query.dataUpdatedAt ? localTime(query.dataUpdatedAt) : '—'}</time></p>
        {issue && <p>{issue}</p>}
        {retryPull && <button type="button" className="text-button" onClick={retryPull}>{tr('拉取失败 · 重试')}</button>}
      </div>
    </Detail>}

    {launch !== undefined && <MobileNewSession key={desk.groupId} initial={launch} agents={agents} inbox={inbox} mcp={mcp}
      group={names.get(desk.groupId) || desk.groupId} close={() => setLaunch(undefined)} open={(row, agent) => {
        setLaunch(undefined)
        setTab('会话')
        setHistory(false)
        setFilter('all')
        setMachine(row.terminal.machine || '')
        rememberSessionMachine(row.terminal.machine || '')
        select({row, terminal: agent ? false : undefined})
      }} />}

  </main>
}

function NoteList({walk, search, setSearch, open}: {walk: Walk; search: string; setSearch: (text: string) => void; open: (path: string) => void}) {
  const {root, revision} = useDesk()
  const [q, setQuery] = useState(search.trim())
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 180)
    return () => clearTimeout(timer)
  }, [search])
  const query = useQuery({
    queryKey: ['mobile-notes', root, revision, q], gcTime: 0, retry: false,
    queryFn: ({signal}) => queryVault(root, {q, mode: q ? 'keyword' : 'graph_only', limit: 40}, signal),
    enabled: q === search.trim(),
  })
  const recent = new Map<string, number>()
  if (!search.trim()) {
    try {
      for (const item of readVisits(visitsSnapshot(root)).opened) recent.set(item.path, item.time)
    } catch { /* A fresh browser may have no history. */ }
  }
  const notes = new Map([...recent.keys()].map(path => [path, leaf(path).replace(/\.md$/i, '')]))
  for (const item of query.data?.items || []) notes.set(item.path, item.title || leaf(item.path))
  const browsing = !search.trim()
  const opened = walk.items.map(({path}) => ({
    path, title: notes.get(path) || leaf(pdfPath(path)).replace(/\.md$/i, ''),
  })).sort((a, b) => Number(b.path === walk.active) - Number(a.path === walk.active))
  if (browsing) for (const {path} of opened) notes.delete(path)
  return <>
    <div className="mdeck-search-bar">
      <TextField
        type="search"
        clearLabel={tr('清除筛选')}
        leading={<Icon name="search" />}
        placeholder={tr('搜索笔记')}
        aria-label={tr('搜索笔记')}
        value={search}
        onEdit={setSearch}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
        }}
      />
    </div>
    <div className="mobile-scroll mdeck-scroll" key={q}>
      {browsing && <section className="mdeck-workspace" aria-label={tr('当前工作组已打开的笔记')}>
        <div className="mdeck-group-head">
          <h2>{tr('已打开')}</h2>
          {walk.groups.length > 1 ? <Select size="md" aria-label={tr('工作组')} value={walk.group.id}
            options={walk.groups.map(g => ({label: groupLabel(g), value: g.id}))} onChange={walk.selectGroup} />
            : <span>{groupLabel(walk.group)}</span>}
        </div>
        {!opened.length && <p>{tr('当前工作区尚未打开任何笔记。')}</p>}
        {opened.map(({path, title}) => <div className="mdeck-open-row" key={path}>
          <button type="button" className="mdeck-note-card mobile-row" onClick={() => open(path)}
            aria-current={path === walk.active || undefined}>
            <div className="mdeck-note-head">
              <strong>{title}</strong>
              {path === walk.active && <small>{tr('当前')}</small>}
            </div>
            <PathLabel path={pdfPath(path)} />
          </button>
          <div className="row-actions">
            <IconButton icon={<Icon name="close" />} label={tr('关闭 {0}', title)} onClick={() => walk.close(path)} />
          </div>
        </div>)}
      </section>}
      {browsing && notes.size > 0 && <h2 className="mdeck-library-heading">{tr('知识库')}</h2>}
      {query.isError && <div className="mobile-error mdeck-alert" role="alert">
        <span>{tr('无法读取笔记')}</span>
        <Button onClick={() => void query.refetch()}>{tr('重试')}</Button>
      </div>}
      {q !== search.trim() || query.isPending ? <p role="status" className="mdeck-status">{tr('正在读取…')}</p>
        : !notes.size && !query.isError && (!browsing || !opened.length) ? <p role="status">{q ? tr('没有匹配的笔记') : tr('暂无笔记')}</p>
        : <div className="mdeck-card-list">
          {[...notes].map(([path, title]) => <button type="button" className="mdeck-note-card mobile-row" key={path} onClick={() => open(path)}>
            <div className="mdeck-note-head">
              <strong>{title}</strong>
              {recent.has(path) && <time>{localTime(recent.get(path)!)}</time>}
            </div>
            <PathLabel path={path} />
          </button>)}
        </div>}
    </div>
  </>
}

function NoteReader({initial, onRead, close, search}: {initial: string; onRead: (path: string) => void; close: () => void; search: (q: string) => void}) {
  const desk = useDesk()
  const [stack, setStack] = useState([initial])
  const path = stack[stack.length - 1]
  const query = useQuery({
    queryKey: ['mobile-note', desk.root, path, desk.revision], gcTime: 0, retry: false,
    queryFn: ({signal}) => readVaultNote(desk.root, path, signal),
  })
  const doc = query.data
  const opened = useEffectEvent((path: string) => onRead(path))
  useEffect(() => {
    if (doc?.path) opened(doc.path)
  }, [doc?.path])
  useEffect(() => {
    if (doc) saveVisits(desk.root, {opened: doc.path, closed: []})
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
