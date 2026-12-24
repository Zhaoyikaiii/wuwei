import {useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, onHerdrEvent, readStorage, type HerdrTerminal} from './api'
import {canLink, canRemove, sameCandidate, inboxMachine} from './inboxModel'
import {InboxActions} from './InboxActions'
import {machineAccent} from './HerdrHub'
import {herdrSummary, isLiveTerminal, terminalLabels} from './agentLabels'
import {groupLabel} from './groupState'
import {tr} from './i18n.ts'
import {canVisit, inboxRows, matchTerminal, emptyInbox, inboxKey, markInboxRead, observeInbox, type InboxLog, type InboxFilter, type InboxRow} from './inboxModel'
import {Icon} from './Icon'
import {resolveShortcut, toAriaKeyShortcuts, withShortcutHint} from './commands'
import {useView} from './store'
import {useToolbarBubble} from './useToolbarBubble'
import type {AgentController} from './useAgentCards'
import type {CanvasTerminalsController} from './useCanvasTerminals'
import {focusCanvasTerminalById} from './HerdrScreen'
import type {Walk} from './useWalk'
import type {Board} from './WalkLayer'
import {TerminalChoices} from './TerminalPicker'
import {QuotaStrip, quotaSource} from './QuotaStrip'

export function useHerdrInbox(root: string, groupId: string, agents: AgentController, open: boolean) {
  const storageKey = 'wuwei.inbox.v1.' + root
  const load = () => readStorage<InboxLog>(storageKey, emptyInbox())
  const [state, setState] = useState(() => ({root, log: load()}))
  if (state.root !== root) setState({root, log: load()})
  const log = state.log
  const [banner, setBanner] = useState(0)
  const [showHistory, setHistory] = useState(false)
  const [target, setTarget] = useState('')
  function updateLog(next: InboxLog) {
    if (next === log) return
    setState({root, log: next})
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* 存储不可用时保留本次运行记录。 */ }
  }
  const enabled = !!root && (open || !!agents.herdr?.available)
  const query = useQuery({
    queryKey: ['herdr-inbox', root],
    queryFn: ({signal}) => agentApi.inbox(signal),
    enabled, retry: false, gcTime: 0, networkMode: 'always',
    refetchIntervalInBackground: true,
    refetchInterval: open ? 4000 : 10000,
  })
  const {data, isError, refetch} = query
  useEffect(() => {
    if (!enabled) return
    const update = () => { void refetch({cancelRefetch: false}) }
    if (open) update()
    let timer: number | undefined
    const unsubscribe = onHerdrEvent(() => {
      if (timer === undefined) timer = window.setTimeout(() => { timer = undefined; update() }, 350)
    })
    return () => { window.clearTimeout(timer); unsubscribe() }
  }, [enabled, open, refetch])
  const background = useMemo(() => enabled && !isError && data
    ? data.filter(item => item.current_vault && isLiveTerminal(item.terminal)).map(item => item.terminal) : [],
  [data, enabled, isError])
  const rows = useMemo(() => inboxRows(data || [], groupId, agents.cards), [data, groupId, agents.cards])
  const observe = useEffectEvent(() => {
    const next = observeInbox(log, rows, Date.now())
    if (!open && next.events[0] && next.events[0] !== log.events[0]) setBanner(next.events[0].at)
    updateLog(next)
  })
  useEffect(() => { if (enabled && data && !isError) observe() }, [enabled, data, isError, query.dataUpdatedAt])
  useEffect(() => {
    if (!banner) return
    const timer = window.setTimeout(() => setBanner(0), 6000)
    return () => clearTimeout(timer)
  }, [banner])
  useEffect(() => { setTarget(''); setHistory(false); setBanner(0) }, [root])
  const unread = log.events.filter(e => !e.read).length
  const count = enabled && !isError ? rows.filter(row => row.filter === 'attention' && !log.muted.includes(row.terminal.group_id || '')).length : 0
  return {query, rows, background, count, log, updateLog, unread, showHistory, setHistory, target, setTarget,
    alert: banner && log.events[0]?.at === banner && !log.events[0].read ? log.events[0] : undefined, setBanner}
}

interface Props {
  notes: Board['cards']
  move: Board['moveTerminalToGroup']
  inbox: ReturnType<typeof useHerdrInbox>
  walk: Walk
  terminals: CanvasTerminalsController
  agents: AgentController
}

function machineInfo(machine: ReturnType<typeof inboxMachine>) {
  const {name, host, state, online} = machine
  const status = online ? tr('已连接') : state === 'connecting' ? tr('连接中')
    : state === 'unknown' ? tr('连接状态未知') : tr('已断开')
  const title = name ? tr('远端 · {0}', name) : tr('本机')
  const detail = [title, host !== name && host, status].filter(Boolean).join(' · ')
  return {...machine, title, detail, status}
}

function MachineTag({info}: {info: ReturnType<typeof machineInfo>}) {
  return <span className="inbox-machine" data-online={info.online} title={info.detail}>
    <i style={{backgroundColor: info.online ? machineAccent(info.name, !info.name) : 'var(--warn)'}} />
    <span>{info.title}</span>{!info.online && <b>{info.status}</b>}
  </span>
}

export function HerdrInbox({open, onOpenChange, ...props}: Props & {open: boolean; onOpenChange: (open: boolean) => void}) {
  const {anchor, bubble} = useToolbarBubble(open)
  const combo = resolveShortcut('workspace.inbox', useView(s => s.keybindings))
  const leader = useView(s => s.leaderKey)
  const {count, unread, alert, setBanner, setHistory} = props.inbox
  const label = tr('Herdr 收件箱 · {0} 未读 · {1} 待处理', unread, count)
  const badge = unread || count
  return <>
    <button type="button" className="icon-button inbox-trigger" ref={anchor} popoverTarget="herdr-inbox"
      aria-haspopup="dialog" aria-expanded={open} data-active={open} aria-label={label}
      title={withShortcutHint(label, combo, leader)} aria-keyshortcuts={toAriaKeyShortcuts(combo, leader)}>
      <Icon name="inbox" />{badge > 0 && <b className="launcher-count" data-unread={!!unread} aria-hidden="true">{badge > 99 ? '99+' : badge}</b>}
    </button>
    {!open && alert && <button type="button" className="inbox-banner" aria-live="polite" onClick={() => {
      setBanner(0); setHistory(true); onOpenChange(true)
    }}>{alert.machine ? tr('远端 · {0}', alert.machine) : tr('本机')} · {({...terminalLabels(), done: tr('已完成'), finished: tr('已退出')})[alert.status]} · {alert.title}</button>}
    <div popover="auto" id="herdr-inbox" ref={bubble} className="toolbar-bubble herdr-inbox"
      role="dialog" aria-label={tr('Herdr 收件箱')} onToggle={e => onOpenChange(e.newState === 'open')}
      onKeyDown={e => {
        e.stopPropagation()
        if ((e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.code === 'KeyJ')) && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onOpenChange(false)
          anchor.current?.focus({preventScroll: true})
        }
      }}>
      {open && <InboxContents key={props.walk.root} {...props} close={() => onOpenChange(false)} />}
    </div>
  </>
}

function InboxContents({inbox, walk, terminals, agents, close, notes, move}: Props & {close: () => void}) {
  const [creating, create] = useState(false)
  const [resume, setResume] = useState<InboxRow>()
  const [cleanup, setCleanup] = useState<InboxRow[]>([])
  const sidebar = useRef(false)
  const {rows, query, log, updateLog, showHistory, setHistory, unread, target} = inbox
  const [scopeId, setScope] = useState('')
  const [onlyUnread, setOnlyUnread] = useState(false)
  const [filter, setFilter] = useState<InboxFilter>('all')
  const [machine, setMachine] = useState('*')
  const [search, setSearch] = useState('')
  const [pending, setPending] = useState<{term: HerdrTerminal; verified: boolean} | null>(null)
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState(target)
  const [destination, setDestination] = useState(walk.group.id)
  const [linking, setLinking] = useState(false)
  const [connecting, setConnecting] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const busy = linking || !!pending || !!connecting
  useEffect(() => {
    if (!selected) return
    list.current?.querySelector('[data-match=true]')?.scrollIntoView({block: 'nearest'})
  }, [selected])
  const groups = new Map(walk.groups.map(g => [g.id, groupLabel(g)]))
  const names = new Map(walk.allGroups.map(g => [g.id, groupLabel(g)]))
  const muted = log.muted.includes(scopeId)
  const known = agents.herdr?.machines
  const machines = new Set(['', ...rows.map(r => r.terminal.machine || '')])
  for (const m of known || []) if (!m.local) machines.add(m.name)
  if (showHistory) for (const e of log.events) machines.add(e.machine)
  if (machine !== '*') machines.add(machine)
  const states = new Map(rows.map(r => [r.terminal.machine, r.machine_state]))
  const info = (name?: string) => machineInfo(inboxMachine(name, known, states.get(name)))
  const source = machine === '*' ? null : info(machine)
  const reachable = (row: InboxRow) => !query.isError && inboxMachine(row.terminal.machine, known, row.machine_state).online
  const labels = {...terminalLabels(), done: tr('已完成'), finished: tr('已退出')}
  const filters: [InboxFilter, string][] = [
    ['all', tr('全部')], ['attention', tr('待处理')], ['working', tr('运行中')], ['done', tr('已完成')], ['other', tr('其他')],
  ]
  const scope = ({terminal: t, current_vault}: InboxRow) => {
    if (!current_vault && (t.vault || t.group_id)) return [tr('其他知识库'), t.vault, t.group_id].filter(Boolean).join(' · ')
    if (!t.group_id) return tr('未关联')
    if (!names.has(t.group_id)) return tr('工作组不存在') + ' · ' + t.group_id
    const kind = t.group_id === walk.group.id ? tr('当前组') : groups.has(t.group_id) ? tr('工作组') : tr('已归档')
    return kind + ' · ' + names.get(t.group_id)
  }
  const needle = search.trim().toLowerCase()
  const matches = rows.filter(row => {
    const t = row.terminal
    if (scopeId === '@none' ? !reachable(row) || !canLink(row, names) : scopeId && (!row.current_vault || scopeId !== t.group_id)) return false
    if (machine !== '*' && (t.machine || '') !== machine) return false
    return !needle || [t.title, t.name, t.agent, t.program, t.address, t.cwd, info(t.machine).detail,
      scope(row), labels[row.status], row.message].join(' ').toLowerCase().includes(needle)
  })
  const visible = matches.filter(r => filter === 'finished' ? r.terminal.state === 'finished' : filter === 'all' || r.filter === filter)
  const finished = matches.filter(r => r.terminal.state === 'finished')
  const removable = finished.filter(r => canRemove(r) && reachable(r))
  const confirming = !showHistory && filter === 'finished' && cleanup.length > 0 &&
    cleanup.length === removable.length && cleanup.every((r, i) => sameCandidate(r, removable[i]))
  const history = log.events.filter(e => (!onlyUnread || !e.read) && (!scopeId || scopeId === e.group) &&
    (machine === '*' || e.machine === machine) && [e.title, info(e.machine).detail, names.get(e.group), labels[e.status]].join(' ').toLowerCase().includes(needle))
  const liveByKey = new Map(rows.filter(r => reachable(r) && canVisit(r, groups)).map(r => [inboxKey(r.terminal), r]))
  const times = new Map(log.seen.map(s => [s.key, s.since]))
  const refresh = () => {
    void agents.refreshHerdr()
    void query.refetch({cancelRefetch: false})
  }
  async function reconnect(name: string) {
    if (busy || !info(name).reconnect) return
    setConnecting(name)
    setNotice('')
    try {
      await agents.connectMachine(name)
      await query.refetch()
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
    finally { setConnecting('') }
  }

  const visit = (row: InboxRow, asPanel = false) => {
    if (busy) return
    if (!reachable(row) || !canVisit(row, groups)) {
      setSelected(selected === inboxKey(row.terminal) ? '' : inboxKey(row.terminal))
      setDestination(groups.has(scopeId) ? scopeId : walk.group.id)
      setNotice('')
      return
    }
    updateLog(markInboxRead(log, e => e.key === inboxKey(row.terminal)))
    setNotice('')
    sidebar.current = asPanel
    setPending({term: row.terminal, verified: false})
  }
  const switchGroup = useEffectEvent((term: HerdrTerminal) => {
    if (!term.group_id || !groups.has(term.group_id)) throw new Error(tr('工作组不存在'))
    walk.selectGroup(term.group_id)
    setPending({term, verified: true})
  })
  const openTerminal = useEffectEvent(async (term: HerdrTerminal) => {
    if (sidebar.current || agents.cards.some(c => c.terminal === term.address)) {
      await agents.openTerminalInPanel(term)
      close()
      return
    }
    const id = await terminals.place(term, walk.viewportCenter.current)
    if (!id) throw new Error(tr('终端已变化，请刷新后重试'))
    if (agents.panelOpen) agents.hide()
    close()
    requestAnimationFrame(() => focusCanvasTerminalById(id))
  })
  const failed = useEffectEvent((message: string) => {
    setPending(null)
    setNotice(message)
    refresh()
  })
  const root = walk.root, group = walk.group.id
  const ready = terminals.currentGroupId === group && !!terminals.groups[group]
  useEffect(() => {
    if (!pending) return
    const {term, verified} = pending
    if (verified && (!ready || term.group_id !== group)) return
    let cancelled = false
    const connect = async () => {
      if (verified) return openTerminal(term)
      const info = await agentApi.herdr(root, term.group_id)
      if (cancelled) return
      if (!inboxMachine(term.machine, info.machines).online) throw Error(tr('目标机器不可用，请刷新后重试'))
      const fresh = matchTerminal(term, info.terminals || [])
      if (!fresh) throw new Error(tr('终端已变化，请刷新后重试'))
      switchGroup(fresh)
    }
    void connect().catch(e => { if (!cancelled) failed(e instanceof Error ? e.message : String(e)) })
    return () => { cancelled = true }
  }, [root, group, ready, pending])

  const link = async (row: InboxRow, open: boolean) => {
    if (busy || !reachable(row) || !canLink(row, names) || !groups.has(destination)) return
    setLinking(true)
    setNotice('')
    try {
      const fresh = (await agentApi.inbox()).find(r => sameCandidate(row, r))
      if (!list.current) return
      if (!fresh || !canLink(fresh, names)) throw Error(tr('终端已变化，请刷新后重试'))
      if (!inboxMachine(fresh.terminal.machine, known, fresh.machine_state).online) throw Error(tr('目标机器不可用，请刷新后重试'))
      const bound = await agents.bindTerminal(fresh.terminal.address, destination)
      if (!list.current) return
      if (!matchTerminal({...row.terminal, group_id: destination}, [bound])) throw Error(tr('终端已变化，请刷新后重试'))
      setSelected('')
      setNotice(tr('已关联到「{0}」', groups.get(destination)!))
      if (open) setPending({term: bound, verified: false})
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
    finally { setLinking(false); void query.refetch() }
  }
  async function manage(targets: InboxRow[], action: string, value?: string) {
    if (busy) return
    setLinking(true); setNotice(''); setCleanup([])
    let count = 0
    const errors: string[] = []
    for (const row of targets) {
      if (!list.current) break
      const t = row.terminal
      try {
        await agentApi.inboxAction(t, action, value)
        agents.inboxChanged(t, action, value)
        if (action === 'move') terminals.transferToGroup(t.address, value!, t.group_id)
        else if (action !== 'rename') terminals.removeByAddress(t.address, t.group_id)
        count++
      } catch (err) {
        errors.push((t.title || t.name || t.address) + ' · ' + (err instanceof Error ? err.message : String(err)))
      }
    }
    if (count) setSelected('')
    setNotice(errors.length ? tr('成功 {0} 项，失败 {1} 项 · {2}', count, errors.length, errors[0])
      : action === 'remove' ? tr('已清理 {0} 条退出记录', count) : tr('操作成功'))
    setLinking(false)
    refresh()
  }
  if (creating || agents.noteDraft || resume) return <div className="terminal-picker">
    <TerminalChoices key={walk.group.id} agents={agents} walk={walk} terminals={terminals} move={move} notes={notes}
      resume={resume && {id: resume.resume_id!, provider: resume.resume_provider!, cwd: resume.terminal.cwd || ''}}
      initialMachine={resume ? resume.terminal.machine || '' : machine === '*' ? undefined : machine}
      close={close} back={() => { create(false); setResume(undefined) }} />
  </div>
  const status = connecting ? tr('正在连接 {0}…', connecting) : busy ? tr('正在处理…') : notice
  const summary = showHistory ? tr('仅本机保存当前库最近 100 条通知') : tr('当前工作组 · {0}', groupLabel(walk.group))
  const unavailable = agents.herdr && !agents.herdr.available
  const stale = query.isError && !!query.dataUpdatedAt
  return <>
    <header>
      <strong>Inbox</strong><span>Herdr</span>
      <button type="button" className="inbox-create" disabled={busy} onClick={() => {
        if (groups.has(scopeId) && scopeId !== walk.group.id) walk.selectGroup(scopeId)
        create(true)
      }}><Icon name="plus" />{tr('新建终端')}</button>
      <time>{query.dataUpdatedAt > 0 && new Date(query.dataUpdatedAt).toLocaleTimeString()}</time>
      <button className="icon-button" title={tr('刷新列表')} aria-label={tr('刷新列表')} disabled={query.isFetching} onClick={refresh}><Icon name="refresh" /></button>
      <button className="icon-button" title={tr('关闭')} aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="inbox-search">
      <Icon name="search" />
      <input autoFocus type="search" placeholder={tr('搜索终端、工作组或目录')} aria-label={tr('搜索终端、工作组或目录')}
        value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.currentTarget.closest('.herdr-inbox')!.querySelector<HTMLButtonElement>('.inbox-row')?.focus()
          }
          if (!showHistory && e.key === 'Enter' && visible.length === 1) visit(visible[0], e.shiftKey)
        }} />
      <select aria-label={tr('按机器筛选')} value={machine} title={source?.detail || tr('全部机器')} onChange={e => { setMachine(e.target.value); setNotice('') }}>
        <option value="*">{tr('全部机器')}</option>
        {[...machines].sort().map(m => <option key={m} value={m}>{info(m).title} · {info(m).status}</option>)}
      </select>
    </div>
    <div className="inbox-scopes">
      <button aria-pressed={!showHistory} onClick={() => { setNotice(''); setHistory(false) }}>{tr('会话')}</button>
      <button aria-pressed={showHistory} onClick={() => { setNotice(''); if (scopeId === '@none') setScope(''); setHistory(true) }}>{tr('通知')} {unread || ''}</button>
      <select aria-label={tr('筛选工作组')} value={scopeId} onChange={e => setScope(e.target.value)}>
        <option value="">{tr('全部工作组')}</option>
        {!showHistory && <option value="@none">{tr('可关联')}</option>}
        {walk.allGroups.map(g => <option key={g.id} value={g.id}>{groupLabel(g)}{g.archivedAt ? ' · ' + tr('已归档') : g.id === group ? ' · ' + tr('当前组') : ''}</option>)}
      </select>
      {names.has(scopeId) && <button onClick={() => updateLog({...log, muted: muted ? log.muted.filter(id => id !== scopeId) : [...log.muted, scopeId]})}>
        {muted ? tr('恢复提醒') : tr('本机静音')}</button>}
    </div>
    {showHistory ? <div className="inbox-filters">
      <button aria-pressed={onlyUnread} onClick={() => setOnlyUnread(!onlyUnread)}>{tr('仅未读')}</button>
      <button disabled={!history.some(e => !e.read)} onClick={() => updateLog(markInboxRead(log, e => history.includes(e)))}>{tr('全部标为已读')}</button>
      <button disabled={!history.some(e => e.read)} onClick={() => {
        const read = new Set(history.filter(e => e.read))
        updateLog({...log, events: log.events.filter(e => !read.has(e))})
      }}>{tr('清理已读')}</button>
    </div> : <div className="inbox-filters">
      {filters.map(([id, name]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
        {name} <small>{id === 'all' ? matches.length : matches.filter(r => r.filter === id).length}</small>
      </button>)}
      {(finished.length > 0 || filter === 'finished') && <button aria-pressed={filter === 'finished'} onClick={() => setFilter('finished')}>
        {tr('已退出')} <small>{finished.length}</small>
      </button>}
    </div>}
    {!showHistory && !confirming && filter === 'finished' && removable.length > 0 && <div className="inbox-source">
      <span>{tr('仅清理筛选范围内本库已退出的记录')}</span>
      <button className="text-button" disabled={busy} onClick={() => setCleanup(removable)}>{tr('批量清理（{0}）', removable.length)}</button>
    </div>}
    {confirming && <div className="inbox-link inbox-cleanup">
      <div>{tr('从 Herdr 移除 {0} 条已退出记录，保留 CLI 会话日志。', cleanup.length)}</div>
      <button onClick={() => setCleanup([])}>{tr('取消')}</button>
      <button className="inbox-danger" disabled={busy} onClick={() => void manage(cleanup, 'remove')}>{tr('确认清理')}</button>
    </div>}
    {source && <div className="inbox-source">
      <span title={source.detail}>{source.detail}{source.reconnect && agents.retryErrors[source.name] && ' · ' + tr('自动重连失败')}</span>
      {source.reconnect && <button className="text-button" disabled={busy} onClick={() => void reconnect(source.name)}>{tr('重新连接')}</button>}
    </div>}
    {query.isError && <div role="alert" className="inbox-alert">
      {stale ? tr('刷新失败，以下为上次结果') : unavailable ? herdrSummary(agents.herdr) : tr('无法读取 Herdr 终端')}
      <button className="text-button" disabled={query.isFetching} onClick={refresh}>{tr('重试')}</button>
    </div>}
    <div ref={list} className="inbox-list" aria-busy={query.isFetching} onKeyDown={e => {
      if (!(e.target instanceof HTMLButtonElement) || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.preventDefault()
      const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.inbox-row'))
      const next = buttons[buttons.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)]
      if (next instanceof HTMLButtonElement) next.focus()
      else if (e.key === 'ArrowUp') e.currentTarget.closest('.herdr-inbox')!.querySelector('input')?.focus()
    }}>
      {showHistory && !history.length && <p>{tr('暂无记录')}</p>}
      {showHistory && history.map(event => {
        const live = liveByKey.get(event.key)
        return <button key={event.key + event.at} className="inbox-row" data-status={event.status} data-unread={!event.read}
          disabled={busy} onClick={() => {
            if (live) visit(live)
            else { updateLog(markInboxRead(log, e => e === event)); setNotice(tr('本机没有对应的在线会话，已保留记录')) }
          }}>
          <strong>{event.title}</strong><span className="inbox-state">{labels[event.status]}</span>
          <small><MachineTag info={info(event.machine)} /><span>{names.get(event.group) || tr('工作组不存在')} · <time>{new Date(event.at).toLocaleString()}</time></span></small>
          <span className="inbox-action"><Icon name={live ? 'terminal' : 'check'} /></span>
        </button>
      })}
      {!showHistory && !visible.length && (!query.isError || stale) && <p>{query.isPending ? tr('正在读取终端…') : rows.length ? tr('没有匹配的终端') : tr('Herdr 暂无终端')}</p>}
      {!showHistory && visible.map(row => {
        const t = row.terminal, jump = reachable(row) && canVisit(row, groups)
        const origin = info(t.machine)
        const name = t.title || t.name || t.agent || t.program || t.address
        const detail = [scope(row), t.agent || t.program].filter(Boolean).join(' · ')
        const bind = reachable(row) && canLink(row, names)
        const archived = row.current_vault && t.group_id && names.has(t.group_id) && !groups.has(t.group_id)
        const action = jump ? tr('打开') : bind ? tr('关联') : tr('详情')
        const expanded = selected === inboxKey(t)
        const since = times.get(inboxKey(t))
        const manageable = reachable(row) && row.current_vault && !!t.group_id && (isLiveTerminal(t) || canRemove(row))
        const toggle = () => {
          if (busy) return
          setSelected(expanded ? '' : inboxKey(t)); setNotice('')
          setDestination(groups.has(scopeId) ? scopeId : group)
        }
        return <div key={inboxKey(t)} data-match={expanded} className="inbox-entry">
          <div className="inbox-line" onContextMenu={e => { e.preventDefault(); if (!expanded) toggle() }}
            onKeyDown={e => { if (e.key === 'F10' && e.shiftKey) { e.preventDefault(); toggle() } }}>
          <button className="inbox-row" data-status={row.status} aria-expanded={jump ? undefined : expanded}
          title={[action, origin.detail, detail, t.cwd, row.message].filter(Boolean).join('\n')}
          disabled={busy} onClick={e => visit(row, e.shiftKey)}>
          <strong>{name}</strong>
          <span className="inbox-state">
            {row.status === 'done' ? <Icon name="check" /> : <i />}
            {row.status === 'unknown' && isLiveTerminal(t) && origin.online ? tr('在线') : labels[row.status]}{row.exit_code != null && ' (' + row.exit_code + ')'}
          </span>
          <small><MachineTag info={origin} /><span>{detail}{row.status === 'working' && since && ' · ' + tr('已观察 {0} 秒', Math.max(0, Math.round((query.dataUpdatedAt - since) / 1000)))}{t.cwd && <code> · {t.cwd}</code>}</span></small>
          {row.message && row.message !== name && <span className="inbox-message">{row.message}</span>}
          <span className="inbox-action">{action}</span>
          </button>
          <button type="button" className="icon-button inbox-more" disabled={busy}
            aria-label={tr('会话操作 · {0}', name)} aria-expanded={expanded} title={tr('会话操作')} onClick={toggle}><Icon name="more" /></button>
          </div>
          {expanded && !confirming && manageable && <InboxActions key={JSON.stringify([t.turn, t.state, t.status])}
            row={row} groups={groups} busy={busy} openPanel={() => visit(row, true)}
            resume={() => { if (t.group_id !== group) walk.selectGroup(t.group_id!); setResume(row) }}
            run={(action, value) => void manage([row], action, value)} />}
          {expanded && !jump && <div className="inbox-link">
            <div>{origin.detail}{t.cwd && ' · ' + t.cwd}</div>
            {origin.reconnect && agents.retryErrors[origin.name] && <div>{tr('自动重连失败')} · {agents.retryErrors[origin.name]}</div>}
            {origin.reconnect && !source && <button className="text-button" disabled={busy} onClick={() => void reconnect(origin.name)}>{tr('重新连接 {0}', origin.name)}</button>}
            {bind && t.machine && <div>{tr('关联后会话仍在 {0} 上运行', t.machine)}</div>}
            {bind ? <>
              <select aria-label={tr('关联工作组')} value={destination} disabled={busy} onChange={e => setDestination(e.target.value)}>
                {walk.groups.map(g => <option key={g.id} value={g.id}>{groupLabel(g)}{g.id === group ? ' · ' + tr('当前组') : ''}</option>)}
              </select>
              <button disabled={busy || !groups.has(destination)} onClick={() => void link(row, false)}>{tr('只关联')}</button>
              <button className="text-button" disabled={busy || !groups.has(destination)} onClick={() => void link(row, true)}>{tr('关联并打开')}</button>
            </> : <>
              {row.message && <div>{row.message}</div>}
              {archived && <button className="text-button" onClick={() => walk.restoreArchivedGroup(t.group_id!)}>{tr('恢复工作组')}</button>}
              {!isLiveTerminal(t) ? tr('会话已离线，保留历史供查看') : !origin.online
                ? <button className="text-button" disabled={busy} onClick={refresh}>{tr('刷新列表')}</button>
                : !row.current_vault && t.vault && tr('请在原知识库打开此会话')}
            </>}
          </div>}
        </div>
      })}
    </div>
    {status && <div className="inbox-feedback" role="status">{status}</div>}
    <footer>
      <QuotaStrip machines={['', ...(known || []).filter(m => !m.local && m.state === 'connected').map(m => m.name)]}
        source={quotaSource(walk, agents, terminals, machine === '*' ? undefined : machine)} />
      <span title={summary}>{summary}</span>
    </footer>
  </>
}
