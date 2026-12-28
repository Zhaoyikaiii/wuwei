import {Activity, useEffect, useMemo, useState, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {queryVault, readVaultNote, type HerdrTerminal, type PersonalChatAgent} from './api'
import {isLiveTerminal} from './agentLabels'
import {Desk, useDesk} from './desk'
import {groupLabel, type Group} from './groupState'
import {machineLabel} from './HerdrHub'
import {Icon} from './Icon'
import {tr, type Message} from './i18n'
import type {useHerdrInbox} from './Inbox'
import {inboxKey, inboxMachine, markInboxRead, mobileSessionKey, type InboxRow, type InboxStatus} from './inboxModel'
import {MobileSession} from './MobileSession'
import {MobileNewSession} from './MobileNewSession'
import {MachineList} from './Machines'
import {AgentFiles} from './AgentFiles'
import {useMobileNotifications} from './mobileNotifications'
import type {HerdrInboxItem} from './mygo'
import {sessionState} from './PersonalSessions'
import {localTime} from './ProjectControls'
import {ProjectHub} from './ProjectHub'
import {Reading} from './Reading'
import {Modal} from './Search'
import type {AgentController} from './useAgentCards'
import type {MCPStatusController} from './useMCPStatus'
import {readVisits, recordVisits, visitsKey} from './workspaceHistory'
import {
  Avatar, Badge as UiBadge, Button, EmptyState, IconButton, SegmentedControl, Select, TextField,
  type SelectOption,
} from './ui'

const canvasKey = 'wuwei.mobile.canvas'
export function useMobileView(root: string, inboxRequest: number) {
  const media = useMemo(() => matchMedia('(max-width: 640px)'), [])
  const [narrow, setNarrow] = useState(media.matches)
  useEffect(() => {
    const resize = () => setNarrow(media.matches)
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [media])
  const view = inboxRequest ? 'inbox' : new URLSearchParams(location.search).get('view')
  const linked = view === 'mobile' || view === 'herdr' || view === 'inbox'
  const [desktop, setDesktop] = useState(() => {
    if (linked) return false
    try { return sessionStorage.getItem(canvasKey) === '1' } catch { return false }
  })
  useEffect(() => { if (inboxRequest) setDesktop(false) }, [inboxRequest])
  const available = !!root && (linked || (narrow && location.pathname !== '/personal' && view !== 'kanban'))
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
  if (isLiveTerminal(terminal) && (sessionState(terminal.status || '').tone === 'blocked' ||
      terminal.status === 'attention' || terminal.status === 'waiting')) return 'blocked'
  return undefined
}

type Inbox = ReturnType<typeof useHerdrInbox>
type Props = {
  view: string | null
  vault: string
  groups: Group[]
  agents: AgentController
  inbox: Inbox
  mcp: MCPStatusController
  issue?: string
  retryPull?: () => void
  onCanvas: () => void
}
const tabs = [['会话', 'terminal'], ['任务', 'list'], ['笔记', 'file']] as const
type Tab = typeof tabs[number][0]
const filters = [['all', '全部'], ['attention', '待处理'], ['working', '运行中'], ['done', '已完成']] as const
type Filter = typeof filters[number][0]
const labels: Record<InboxStatus, Message> = {
  blocked: '待处理', error: '待处理', working: '运行中', done: '已完成', finished: '已完成', idle: '空闲', unknown: '状态未知',
}
const nameOf = (t: HerdrTerminal) => t.title || t.name || t.program || t.agent || t.address
const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
const matchFilter = (row: InboxRow, id: Filter) => id === 'all' || row.filter === id || (id === 'done' && row.status === 'finished')
const LOCAL_MACHINE_VALUE = '__local__'
const encodeMachine = (id: string) => id === '' ? LOCAL_MACHINE_VALUE : id
const decodeMachine = (v: string) => v === LOCAL_MACHINE_VALUE ? '' : v

function DockBadge({count}: {count: number}) {
  return count > 0 ? <b className="mdeck-dock-badge mobile-badge">{count > 99 ? '99+' : count}</b> : null
}

function Detail({title, back, refresh, busy, children}: {
  title: string; back: () => void; refresh: () => void; busy: boolean; children: ReactNode
}) {
  return <Modal title={title} close={back} className="mobile-detail">
    <header className="mdeck-sheet-header mobile-header">
      <button type="button" className="mobile-back" onClick={back}><Icon name="left" />{tr('返回')}</button>
      <strong>{title}</strong>
      <IconButton icon={<Icon name="refresh" />} label={tr('刷新')} disabled={busy} onClick={refresh} />
    </header>
    <div className="mobile-scroll">{children}</div>
  </Modal>
}

function State({status}: {status: InboxStatus}) {
  const tone = status === 'blocked' ? 'warning'
    : status === 'error' ? 'danger'
    : status === 'working' ? 'info'
    : status === 'done' || status === 'finished' ? 'success'
    : 'neutral'
  return <span className="mobile-state" data-status={status}>
    <UiBadge tone={tone} live={status === 'working'} dot={status !== 'working'}>{tr(labels[status])}</UiBadge>
  </span>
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

export function MobileShell({view, vault, groups, agents, inbox, mcp, issue, retryPull, onCanvas}: Props) {
  const desk = useDesk()
  const {rows, query, log, unread, count, updateLog} = inbox
  const [tab, setTab] = useState<Tab>(view === 'tasks' ? '任务' : '会话')
  const [openedTasks, setOpenedTasks] = useState(tab === '任务')
  const [history, setHistory] = useState(view === 'inbox')
  const [filter, setFilter] = useState<Filter>('all')
  const [machine, setMachine] = useState('*')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [spotlightExpanded, setSpotlightExpanded] = useState(false)
  const [selected, select] = useState<{row: InboxRow; target?: PersonalChatAgent; terminal?: boolean}>()
  const [launch, setLaunch] = useState<string>()
  const [statusOpen, setStatusOpen] = useState(false)
  useEffect(() => {
    if (mcp.notifications.requested) setStatusOpen(true)
  }, [mcp.notifications.requested])
  const [skills, setSkills] = useState<string>()
  const [note, openNote] = useState('')
  const [search, setSearch] = useState('')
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
  const names = new Map(groups.map(g => [g.id, groupLabel(g)]))
  const times = new Map(log.seen.map(s => [s.key, s.since]))
  const byKey = new Map(rows.map(row => [inboxKey(row.terminal), row]))
  const matches = rows.filter(r => machine === '*' || (r.terminal.machine || '') === machine)
  const visible = matches.filter(r => matchFilter(r, filter))
  const attentionRows = matches.filter(r => r.filter === 'attention' && online(r.terminal.machine || ''))
  const events = log.events.filter(e => machine === '*' || e.machine === machine)
  const unreadHere = events.filter(e => !e.read)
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
    if (tab === '笔记' || !desk.workspaceReady) desk.refresh()
  }
  function inspect(row: InboxRow) {
    const key = inboxKey(row.terminal)
    if (log.events.some(e => !e.read && e.key === key)) updateLog(markInboxRead(log, e => e.key === key))
    select({row})
  }
  function startSession(id: string) {
    setStatusOpen(false)
    setLaunch(id)
    void mcp.refresh()
  }
  const match = selected && byKey.get(inboxKey(selected.row.terminal))
  const current = match && match.created_ms === selected?.row.created_ms && match.terminal.vault === selected?.row.terminal.vault
    ? match : undefined
  const session = selected && mobileSessionKey(desk.root, selected.row)

  const leadAttention = attentionRows[0]
  const restAttention = attentionRows.slice(1)

  return <main className="mobile-shell mdeck-shell">
    <header className="mdeck-header mobile-header">
      <div className="mdeck-brand">
        <Avatar name={vault} size={24} shape="square" />
        <strong className="mdeck-vault">{vault}</strong>
      </div>
      <button type="button" className="mdeck-fleet mobile-connection" aria-haspopup="dialog" data-warning={!!warning || offline}
        onClick={() => setStatusOpen(true)}>
        <i /><span>{connection}</span><Icon name="down" />
      </button>
      <div className="mdeck-header-actions">
        {tab === '会话' && !history && <Button size="sm" variant="primary" className="mdeck-new mobile-new"
          aria-haspopup="dialog" aria-label={tr('新建会话')} icon={<Icon name="plus" />} onClick={() => startSession(machine)}>
          {tr('新建')}
        </Button>}
        {tab !== '任务' && <IconButton icon={<Icon name="refresh" />} label={tr('刷新')} disabled={query.isFetching} onClick={refresh} />}
        <IconButton className="mdeck-canvas mobile-canvas" variant="secondary" icon={<Icon name="map" />} label={tr('画布')} onClick={onCanvas} />
      </div>
    </header>

    {tab === '会话' && <>
      <section className="mdeck-toolbar" aria-label={tr('会话状态')}>
        <div className="mdeck-toolbar-row">
          <SegmentedControl<Filter>
            className="mdeck-filters"
            size="sm"
            variant="buttons"
            value={history ? 'all' : filter}
            onChange={next => { setFilter(next); setHistory(false) }}
            options={filters.map(([id, label]) => ({
              value: id,
              label: tr(label),
              count: matches.filter(r => matchFilter(r, id)).length,
            }))}
          />
        </div>
        <div className="mdeck-toolbar-row mdeck-toolbar-split mobile-switch">
          <Select
            className="mdeck-machine-select"
            size="sm"
            aria-label={tr('按机器筛选')}
            value={encodeMachine(machine)}
            onChange={v => setMachine(decodeMachine(v))}
            options={machineOptions}
          />
          <SegmentedControl<'sessions' | 'notifications'>
            className="mdeck-mode"
            size="sm"
            variant="tray"
            value={history ? 'notifications' : 'sessions'}
            onChange={v => setHistory(v === 'notifications')}
            options={[
              {value: 'sessions', label: tr('会话')},
              {value: 'notifications', label: tr('通知'), count: unread || undefined},
            ]}
          />
          {history && <Button size="sm" variant="ghost" disabled={!unreadHere.length} onClick={() => {
            updateLog(markInboxRead(log, e => unreadHere.includes(e))); setUnreadOnly(false)
          }}>{tr('全部标为已读')}</Button>}
        </div>
      </section>

      {offline && <div className="mobile-availability" role="status">
        <span>{query.dataUpdatedAt && query.isError ? tr('刷新失败，以下为上次结果') : tr('Herdr 暂时无法连接')}</span>
        <Button size="sm" variant="secondary" disabled={query.isFetching} onClick={refresh}>{tr('重试')}</Button>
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
          {!feed.length && <div className="mdeck-empty">
            <EmptyState bare icon={<Icon name="inbox" />} title={tr('暂无通知')} />
          </div>}
          {feed.map(e => <button type="button" className="mdeck-notif-card mobile-row" data-unread={!e.read} key={e.key + e.at} onClick={() => {
            updateLog(markInboxRead(log, item => item === e))
            const row = byKey.get(e.key)
            if (row) select({row})
          }}>
            <div className="mdeck-run-top">
              <strong>{e.title}</strong>
              <State status={e.status} />
            </div>
            <span className="mobile-meta">
              <code>{e.machine || local}</code>
              <span>{names.get(e.group) || e.group}</span>
              <time>{localTime(e.at)}</time>
            </span>
          </button>)}
          <p className="mdeck-footnote">{tr('仅本机保存当前库最近 100 条通知')}</p>
        </> : <>
          {leadAttention && filter === 'all' && <section className="mdeck-spotlight" aria-label={tr('需要你处理')}>
            <div className="mdeck-spotlight-head">
              <span className="mdeck-spotlight-kicker">
                <i className="mdeck-spotlight-dot" data-error={leadAttention.status === 'error'} />
                {tr('需要你处理')}
              </span>
              <UiBadge tone={leadAttention.status === 'error' ? 'danger' : 'warning'}>{attentionRows.length}</UiBadge>
            </div>
            {(() => {
              const t = leadAttention.terminal
              const name = nameOf(t)
              const host = machineLabel(t, local)
              const snippet = rowSnippet(leadAttention, name)
              return <div className="mdeck-spotlight-body">
                <div className="mdeck-spotlight-row">
                  <Avatar kind="agent" size={24} seed={inboxKey(t)} name={name} />
                  <div className="mdeck-spotlight-copy">
                    <strong>{name}</strong>
                    <code>{t.address.includes('/') ? t.address : host + '/' + t.address}</code>
                  </div>
                </div>
                {snippet && <p className="mdeck-spotlight-msg">{snippet}</p>}
                <div className="mdeck-spotlight-actions">
                  <Button size="sm" variant="primary" onClick={() => inspect(leadAttention)}>
                    {leadAttention.status === 'error' ? tr('查看异常') : tr('立即处理')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => select({row: leadAttention, terminal: true})}>
                    {tr('终端')}
                  </Button>
                  {restAttention.length > 0 && <button type="button" className="mdeck-spotlight-more"
                    aria-expanded={spotlightExpanded} onClick={() => setSpotlightExpanded(v => !v)}>
                    {spotlightExpanded ? tr('收起其余') : tr('另外 {0} 项待处理', restAttention.length)}
                  </button>}
                </div>
              </div>
            })()}
            {restAttention.length > 0 && <div className="mdeck-spotlight-fold" data-open={spotlightExpanded}>
              <div className="mdeck-spotlight-fold-inner">
                {restAttention.map(row => {
                  const t = row.terminal, key = inboxKey(t), name = nameOf(t)
                  return <button type="button" className="mdeck-spotlight-mini" key={key} onClick={() => inspect(row)}>
                    <Avatar kind="agent" size={20} seed={key} name={name} />
                    <span>{name}</span>
                    <code>{rowSnippet(row, name) || machineLabel(t, local)}</code>
                  </button>
                })}
              </div>
            </div>}
          </section>}

          {!visible.length && !offline && <div className="mdeck-empty">
            <EmptyState
              bare
              icon={<Icon name="terminal" />}
              title={query.isPending ? tr('正在读取终端…') : rows.length ? tr('没有匹配的终端') : tr('暂无 Herdr 会话')}
              action={!query.isPending && !rows.length ? <Button size="sm" variant="primary" onClick={() => startSession(machine)}>{tr('新建会话')}</Button> : undefined}
            />
          </div>}

          <div className="mdeck-card-list">
            {visible.map(row => {
              const t = row.terminal, key = inboxKey(t), name = nameOf(t), host = machineLabel(t, local)
              const isOnline = online(t.machine || '')
              const since = times.get(key)
              const snippet = rowSnippet(row, name)
              return <button type="button" className="mdeck-run-card mobile-row" data-offline={!isOnline} data-status={isOnline ? row.status : undefined} key={key} onClick={() => inspect(row)}>
                <div className="mdeck-run-main">
                  <Avatar kind="agent" size={32} seed={key} name={name} working={isOnline && row.status === 'working'} />
                  <div className="mdeck-run-info">
                    <div className="mdeck-run-top">
                      <strong className="mdeck-run-title">{name}</strong>
                      {isOnline ? <State status={row.status} /> : <span>{tr('离线')}</span>}
                    </div>
                    <span className="mobile-meta">
                      <code>{t.address.includes('/') ? t.address : host + '/' + t.address}</code>
                      {t.cwd && <code>{leaf(t.cwd)}</code>}
                      {t.turn != null ? <code className="mobile-turn">{tr('第 {0} 轮', t.turn)}</code> : row.status === 'working' && since &&
                        <code className="mobile-turn">{tr('已观察 {0} 秒', Math.max(0, Math.round((query.dataUpdatedAt - since) / 1000)))}</code>}
                    </span>
                  </div>
                </div>
                {snippet && <span className="mdeck-run-snippet mobile-reason">
                  {row.exit_code ? <code>{snippet}</code> : snippet}
                </span>}
              </button>
            })}
          </div>
        </>}
      </div>
    </>}

    {openedTasks && <Activity mode={tab === '任务' ? 'visible' : 'hidden'}>
      {desk.workspaceReady ? <ProjectHub inline inbox={inbox} openNote={openNote}
      follow={(_, target) => {
        const row = rows.find(r => r.terminal.address === target.id && (!r.terminal.machine || r.terminal.machine === target.machine))
        if (row) select({row, target})
        else { setTab('会话'); setHistory(false); setFilter('all'); setMachine('*') }
      }} /> : <div className="mobile-error mdeck-alert" role="status"><span>{desk.issue || tr('正在读取…')}</span>
        {desk.issue && <Button size="sm" variant="secondary" onClick={refresh}>{tr('重试')}</Button>}</div>}
    </Activity>}

    {tab === '笔记' && <NoteList search={search} setSearch={setSearch} open={openNote} />}

    <div className="mdeck-dock">
      <nav className="mdeck-capsule mobile-tabs" aria-label={tr('手机视图')}>
        {tabs.map(([id, icon]) => <button type="button" key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => {
          if (id === '任务') setOpenedTasks(true)
          setTab(id)
        }}>
          <Icon name={icon} />
          <span>{tr(id)}</span>
          {id === '会话' && <DockBadge count={unread || count} />}
        </button>)}
      </nav>
    </div>

    {skills !== undefined && <Modal title={tr('Skill 管理')} close={() => setSkills(undefined)} className="mobile-detail mobile-skills">
      <header className="mdeck-sheet-header mobile-header">
        <button type="button" className="mobile-back" onClick={() => setSkills(undefined)}><Icon name="left" />{tr('返回')}</button>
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
        select({row, terminal: !agent})
      }} />}

    {selected && session && <MobileSession key={session} session={session} selected={selected.row} target={selected.target} startInTerminal={selected.terminal}
      current={current} title={nameOf((current ?? selected.row).terminal)}
      connected={!!current && online(current.terminal.machine || '') && inboxMachine(current.terminal.machine, known, current.machine_state).online} refresh={refresh} inbox={inbox}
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
    queryFn: ({signal}) => queryVault(root, {q, mode: q ? 'keyword' : 'graph_only', limit: 40}, signal),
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
    <div className="mdeck-search-bar">
      <TextField
        type="search"
        size="md"
        clearable
        prefix={<Icon name="search" />}
        placeholder={tr('搜索笔记')}
        aria-label={tr('搜索笔记')}
        value={search}
        onChange={e => setSearch(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
        }}
      />
    </div>
    <div className="mobile-scroll mdeck-scroll" key={q}>
      {query.isError && <div className="mobile-error mdeck-alert" role="alert">
        <span>{tr('无法读取笔记')}</span>
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{tr('重试')}</Button>
      </div>}
      {q !== search.trim() || query.isPending ? <p role="status" className="mdeck-status">{tr('正在读取…')}</p>
        : !notes.size && !query.isError ? <div className="mdeck-empty">
          <EmptyState bare icon={<Icon name="file" />} title={q ? tr('没有匹配的笔记') : tr('暂无笔记')} />
        </div>
        : <div className="mdeck-card-list">
          {[...notes].map(([path, title]) => <button type="button" className="mdeck-note-card mobile-row" key={path} onClick={() => open(path)}>
            <div className="mdeck-note-head">
              <Icon name="file" />
              <strong>{title}</strong>
              {recent.has(path) && <time>{localTime(recent.get(path)!)}</time>}
            </div>
            <code>{path}</code>
          </button>)}
        </div>}
    </div>
  </>
}

function NoteReader({initial, close, search}: {initial: string; close: () => void; search: (q: string) => void}) {
  const desk = useDesk()
  const [stack, setStack] = useState([initial])
  const path = stack[stack.length - 1]
  const query = useQuery({
    queryKey: ['mobile-note', desk.root, path, desk.revision], gcTime: 0, retry: false,
    queryFn: ({signal}) => readVaultNote(desk.root, path, signal),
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
