import {useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {InboxApprovals} from './AgentPermissions'
import {agentApi, onHerdrEvent, readStorage, type HerdrTerminal} from './api'
import {canLink, sameCandidate, inboxMachine} from './inboxModel'
import {machineAccent} from './HerdrHub'
import {platform} from './machineModel'
import {PathLabel} from './ui/path-label'
import {displayIdentity, terminalName, herdrSummary, isLiveTerminal, terminalLabels} from './agentLabels'
import {groupLabel} from './groupState'
import {tr} from './i18n.ts'
import {activeSession, canVisit, clearInboxEvents, dedupeInboxLog, findInboxRow, inboxRows, matchTerminal, emptyInbox, inboxKey, markInboxRead, observeInbox, type InboxEvent, type InboxLog, type InboxFilter, type InboxRow} from './inboxModel'
import {useProjects} from './ProjectControls'
import {Icon} from './Icon'
import {resolveShortcut, toAriaKeyShortcuts, withShortcutHint} from './commands'
import {useView} from './store'
import {useToolbarBubble} from './useToolbarBubble'
import type {AgentController} from './useAgentCards'
import type {CanvasTerminalsController} from './useCanvasTerminals'
import {focusCanvasTerminalById} from './HerdrScreen'
import type {Walk} from './useWalk'

export const inboxQueryKey = (root: string) => ['herdr-inbox', root]

export function useHerdrInbox(root: string, groupId: string, agents: AgentController, open: boolean, classify?: Parameters<typeof inboxRows>[3], viewing = open) {
  const storageKey = 'wuwei.inbox.v1.' + root
  const load = () => dedupeInboxLog(readStorage<InboxLog>(storageKey, emptyInbox()))
  const [state, setState] = useState(() => ({root, log: load()}))
  if (state.root !== root) setState({root, log: load()})
  const log = state.log
  const [banner, setBanner] = useState(0)
  const [target, setTarget] = useState('')
  const [targetMachine, setTargetMachine] = useState<string>()
  useEffect(() => { if (!open) setTargetMachine(undefined) }, [open])
  function updateLog(next: InboxLog) {
    if (next === log) return
    setState({root, log: next})
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* 存储不可用时保留本次运行记录。 */ }
  }
  const enabled = !!root && (open || !!agents.herdr?.available)
  const query = useQuery({
    queryKey: inboxQueryKey(root),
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
    ? data.filter(item => item.current_vault && activeSession(item)).map(item => item.terminal) : [],
  [data, enabled, isError])
  const history = useMemo(() => inboxRows(data || [], groupId, agents.cards, classify), [data, groupId, agents.cards, classify])
  const rows = useMemo(() => history.filter(activeSession), [history])
  const observe = useEffectEvent(() => {
    const next = observeInbox(log, history, Date.now())
    if (!viewing && next.events[0] && next.events[0] !== log.events[0]) setBanner(next.events[0].at)
    updateLog(next)
  })
  useEffect(() => { if (enabled && data && !isError) observe() }, [enabled, data, isError, query.dataUpdatedAt])
  useEffect(() => {
    if (!banner) return
    const timer = window.setTimeout(() => setBanner(0), 6000)
    return () => clearTimeout(timer)
  }, [banner])
  useEffect(() => { setTarget(''); setBanner(0) }, [root])
  const unread = log.events.filter(e => !e.read).length
  const count = enabled && !isError ? rows.filter(row => row.filter === 'attention' && !log.muted.includes(row.terminal.group_id || '')).length : 0
  return {query, rows, background, count, log, updateLog, unread, target, setTarget, targetMachine, setTargetMachine,
    alert: banner && log.events[0]?.at === banner && !log.events[0].read ? log.events[0] : undefined, setBanner}
}

interface Props {
  onUsage: () => void
  inbox: ReturnType<typeof useHerdrInbox>
  walk: Walk
  terminals: CanvasTerminalsController
  agents: AgentController
}

function machineInfo(machine: ReturnType<typeof inboxMachine>) {
  const {name, host, state, online} = machine
  const status = online ? tr('已连接') : state === 'connecting' ? tr('连接中')
    : state === 'unknown' ? tr('连接状态未知') : tr('已断开')
  const title = name ? tr('客户端 · {0}', name) : tr('服务端')
  const detail = [title, host !== name && host, status].filter(Boolean).join(' · ')
  return {...machine, title, detail, status}
}

function MachineTag({info}: {info: ReturnType<typeof machineInfo>}) {
  return <span className="inbox-machine" data-online={info.online} title={info.detail}>
    <i style={{backgroundColor: info.online ? machineAccent(info.name, !info.name) : 'var(--aui-warning)'}} />
    <span>{info.title}</span>{!info.online && <b>{info.status}</b>}
  </span>
}

export function HerdrInbox({open, onOpenChange, detached, ...props}: Props & {detached?: boolean; open: boolean; onOpenChange: (open: boolean) => void}) {
  const {anchor, bubble} = useToolbarBubble(open)
  const combo = resolveShortcut('workspace.inbox', useView(s => s.keybindings))
  const leader = useView(s => s.leaderKey)
  const projects = useProjects()
  const {count, unread, alert, setBanner} = props.inbox
  const label = tr('Herdr 收件箱 · {0} 未读 · {1} 待处理', unread, count)
  const badge = unread || count
  return <>
    <button type="button" className="icon-button inbox-trigger" hidden={detached} ref={anchor} popoverTarget="herdr-inbox"
      aria-haspopup="dialog" aria-expanded={open} data-active={open} aria-label={label}
      title={withShortcutHint(label, combo, leader)} aria-keyshortcuts={toAriaKeyShortcuts(combo, leader)}>
      <Icon name="inbox" />{badge > 0 && <b className="launcher-count" data-unread={!!unread} aria-hidden="true">{badge > 99 ? '99+' : badge}</b>}
    </button>
    {!open && alert && !projects?.managed.has(alert.key) && <button type="button" className="inbox-banner" aria-live="polite" onClick={() => {
      setBanner(0); onOpenChange(true)
    }}>{alert.machine ? tr('客户端 · {0}', alert.machine) : tr('服务端')} · {({...terminalLabels(), done: tr('已完成'), finished: tr('已退出')})[alert.status]} · {alert.title}</button>}
    <div popover="auto" id="herdr-inbox" ref={bubble} className="toolbar-bubble herdr-inbox"
      role="dialog" aria-label={tr('Herdr 收件箱')} onToggle={e => onOpenChange(e.newState === 'open')}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onOpenChange(false)
          anchor.current?.focus({preventScroll: true})
        }
      }}>
      {open && <InboxContents key={props.walk.root} {...props} close={() => onOpenChange(false)} />}
    </div>
  </>
}

function InboxContents({inbox, walk, terminals, agents, close, onUsage}: Props & {close: () => void}) {
  const {rows, query, log, updateLog, count, unread, target, targetMachine} = inbox
  // Match the badge on open, then leave the user's tab and filters alone during refreshes.
  // A palette selection must remain visible even when another session needs attention.
  const [showHistory, setHistory] = useState(targetMachine === undefined && !target && (unread > 0 || count === 0))
  const [onlyUnread, setOnlyUnread] = useState(unread > 0)
  const [filter, setFilter] = useState<InboxFilter>(targetMachine !== undefined || target || !count ? 'all' : 'attention')
  const [scopeId, setScope] = useState('')
  const [machine, setMachine] = useState(targetMachine ?? '*')
  const [search, setSearch] = useState('')
  const [pending, setPending] = useState<{term: HerdrTerminal; verified: boolean; events?: InboxEvent[]} | null>(null)
  const [notice, setNotice] = useState('')
  const [selected, setSelected] = useState(target)
  const [destination, setDestination] = useState(walk.group.id)
  const [linking, setLinking] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const busy = linking || !!pending
  const groups = new Map(walk.groups.map(g => [g.id, groupLabel(g)]))
  const names = new Map(walk.allGroups.map(g => [g.id, groupLabel(g)]))
  const muted = log.muted.includes(scopeId)
  const known = agents.herdr?.machines || []
  const machines = new Set([...known.map(m => m.local ? '' : m.name), ...rows.map(r => r.terminal.machine || '')])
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
  const visible = matches.filter(r => filter === 'all' || r.filter === filter)
  const selectedIndex = !showHistory && selected ? visible.findIndex(r => inboxKey(r.terminal) === selected) : -1
  useEffect(() => {
    if (selectedIndex >= 0) list.current?.querySelector('[data-match=true]')?.scrollIntoView({block: 'nearest'})
  }, [selected, selectedIndex])
  const history = log.events.filter(e => (!onlyUnread || !e.read) && (!scopeId || scopeId === e.group) &&
    (machine === '*' || e.machine === machine) && [e.title, info(e.machine).detail, names.get(e.group), labels[e.status]].join(' ').toLowerCase().includes(needle))
  const visitableRows = rows.filter(r => reachable(r) && canVisit(r, groups))
  const liveByKey = new Map(visitableRows.map(r => [inboxKey(r.terminal), r]))
  const times = new Map(log.seen.map(s => [s.key, s.since]))
  const refresh = () => {
    void agents.refreshHerdr()
    void query.refetch({cancelRefetch: false})
  }
  const visit = (row: InboxRow, event?: InboxEvent) => {
    if (busy) return
    if (!reachable(row) || !canVisit(row, groups)) {
      setSelected(selected === inboxKey(row.terminal) ? '' : inboxKey(row.terminal))
      setDestination(groups.has(scopeId) ? scopeId : walk.group.id)
      setNotice('')
      return
    }
    // Only acknowledge the selected notifications after a successful jump. New events may arrive while connecting.
    const key = inboxKey(row.terminal)
    const events = event ? [event] : log.events.filter(e => !e.read && e.key === key)
    setNotice('')
    setPending({term: row.terminal, verified: false, events})
  }
  const switchGroup = useEffectEvent((term: HerdrTerminal) => {
    if (!term.group_id || !groups.has(term.group_id)) throw new Error(tr('工作组不存在'))
    walk.selectGroup(term.group_id)
    setPending(current => current && {...current, term, verified: true})
  })
  const openTerminal = useEffectEvent(async (term: HerdrTerminal) => {
    if (agents.cards.some(c => c.terminal === term.address)) {
      await agents.openTerminalInPanel(term)
      return null
    }
    const id = await terminals.place(term, walk.viewportCenter.current)
    if (!id) throw new Error(tr('终端已变化，请刷新后重试'))
    return id
  })
  const finish = useEffectEvent((id: string | null, events?: InboxEvent[]) => {
    if (events?.length) updateLog(markInboxRead(log, e => events.includes(e)))
    if (id && agents.panelOpen) agents.hide()
    close()
    if (id) requestAnimationFrame(() => focusCanvasTerminalById(id))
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
      if (verified) {
        const id = await openTerminal(term)
        if (!cancelled) finish(id, pending.events)
        return
      }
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
  const unavailable = agents.herdr && !agents.herdr.available
  const stale = query.isError && !!query.dataUpdatedAt
  const placeholder = showHistory ? tr('搜索通知、工作组或机器') : tr('搜索终端、工作组或目录')
  return <>
    <header>
      <strong>{tr('Herdr 收件箱')}</strong>
      <button className="text-button" onClick={onUsage}>{tr('用量')}</button>
      <time>{query.dataUpdatedAt > 0 && new Date(query.dataUpdatedAt).toLocaleTimeString()}</time>
      <button className="icon-button" title={tr('刷新列表')} aria-label={tr('刷新列表')} disabled={query.isFetching} onClick={refresh}><Icon name="refresh" /></button>
      <button className="icon-button" title={tr('关闭')} aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="inbox-search">
      <Icon name="search" />
      <input autoFocus type="search" placeholder={showHistory ? tr('搜索通知') : tr('搜索终端')} aria-label={placeholder}
        value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.currentTarget.closest('.herdr-inbox')!.querySelector<HTMLButtonElement>('.inbox-row')?.focus()
          }
          if (e.key === 'Enter' && (showHistory ? history : visible).length === 1) {
            e.preventDefault()
            list.current?.querySelector<HTMLButtonElement>('.inbox-row')?.click()
          }
        }} />
      <select aria-label={tr('按机器筛选')} value={machine} title={source?.detail || tr('全部机器')} onChange={e => { setMachine(e.target.value); setNotice('') }}>
        <option value="*">{tr('全部机器')}</option>
        {[...machines].sort().map(m => <option key={m} value={m}>{[info(m).title, platform(known.find(peer => m ? !peer.local && peer.name === m : peer.local)), info(m).status].filter(Boolean).join(' · ')}</option>)}
      </select>
    </div>
    <div className="inbox-scopes">
      <button aria-pressed={showHistory} onClick={() => { setNotice(''); if (scopeId === '@none') setScope(''); setHistory(true) }}>{tr('通知')} {unread || ''}</button>
      <button aria-pressed={!showHistory} onClick={() => { setNotice(''); setHistory(false) }}>{tr('跨组会话')}</button>
      <select aria-label={tr('筛选工作组')} value={scopeId} onChange={e => {
        setScope(e.target.value)
        if (e.target.value === '@none') setFilter('all')
      }}>
        <option value="">{tr('全部工作组')}</option>
        {!showHistory && <option value="@none">{tr('可关联')}</option>}
        {walk.allGroups.map(g => <option key={g.id} value={g.id}>{groupLabel(g)}{g.archivedAt ? ' · ' + tr('已归档') : g.id === group ? ' · ' + tr('当前组') : ''}</option>)}
      </select>
      {names.has(scopeId) && <button onClick={() => updateLog({...log, muted: muted ? log.muted.filter(id => id !== scopeId) : [...log.muted, scopeId]})}>
        {muted ? tr('恢复提醒') : tr('本机静音')}</button>}
    </div>
    {showHistory ? <div className="inbox-filters">
      <button aria-pressed={onlyUnread} onClick={() => setOnlyUnread(!onlyUnread)}>{tr('仅未读')}</button>
      <button disabled={!history.some(e => !e.read)} onClick={() => {
        updateLog(markInboxRead(log, e => history.includes(e)))
        setOnlyUnread(false)
      }}>{tr('全部标为已读')}</button>
      <button disabled={!history.length} onClick={() => {
        updateLog(clearInboxEvents(log, e => history.includes(e)))
        setOnlyUnread(false)
        setNotice('')
      }}>{tr('清空记录')}</button>
    </div> : <div className="inbox-filters">
      {filters.map(([id, name]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
        {name} <small>{id === 'all' ? matches.length : matches.filter(r => r.filter === id).length}</small>
      </button>)}
    </div>}
    {source && <div className="inbox-source">
      <span title={source.detail}>{source.detail}</span>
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
      {showHistory && !history.length && <p>{log.events.length ? tr('没有匹配项') : tr('暂无通知')}</p>}
      {showHistory && history.map(event => {
        const live = findInboxRow(event, visitableRows, liveByKey)
        const activeOther = live ? undefined : findInboxRow(event, rows)
        const groupText = event.group ? (names.get(event.group) || tr('工作组不存在')) : tr('未关联')
        return <button key={event.key + event.at} className="inbox-row" data-status={event.status} data-unread={!event.read}
          aria-description={event.read ? undefined : tr('未读')}
          disabled={busy || query.isPending || query.isError} onClick={() => {
            if (live) visit(live, event)
            else if (activeOther) {
              updateLog(markInboxRead(log, e => e === event))
              setNotice('')
              setScope('')
              setFilter('all')
              setHistory(false)
              setSelected(inboxKey(activeOther.terminal))
            } else { updateLog(markInboxRead(log, e => e === event)); setNotice(tr('本机没有对应的在线会话，已保留记录')) }
          }}>
          <strong>{event.title}</strong><span className="inbox-state">{labels[event.status]}</span>
          <small><MachineTag info={info(event.machine)} /><span>{groupText} · <time>{new Date(event.at).toLocaleString()}</time></span></small>
          <span className="inbox-action"><Icon name={live || activeOther ? 'terminal' : 'check'} /></span>
        </button>
      })}
      {!showHistory && !visible.length && (!query.isError || stale) && <p>{query.isPending ? tr('正在读取终端…') : rows.length ? tr('没有匹配的终端') : tr('Herdr 暂无终端')}</p>}
      {!showHistory && visible.map(row => {
        const t = row.terminal, jump = reachable(row) && canVisit(row, groups)
        const origin = info(t.machine)
        const name = terminalName(t)
        const detail = [scope(row), t.agent || t.program].filter(Boolean).join(' · ')
        const bind = reachable(row) && canLink(row, names)
        const archived = row.current_vault && t.group_id && names.has(t.group_id) && !groups.has(t.group_id)
        const action = jump ? tr('打开') : bind ? tr('关联') : tr('详情')
        const expanded = selected === inboxKey(t)
        const since = times.get(inboxKey(t))
        return <div key={inboxKey(t)} data-match={expanded}>
          <button className="inbox-row" data-status={row.status}
          data-running={row.status === 'working' && row.exit_code == null && reachable(row) && isLiveTerminal(t)} aria-expanded={jump ? undefined : expanded}
          title={[action, origin.detail, detail, t.cwd, row.message].filter(Boolean).join('\n')}
          disabled={busy} onClick={() => visit(row)}>
          <strong>{name}</strong>
          <span className="inbox-state">
            {row.status === 'done' ? <Icon name="check" /> : <i />}
            {labels[row.status]}{row.exit_code != null && ' (' + row.exit_code + ')'}
          </span>
          <small><MachineTag info={origin} /><span>{detail}{row.status === 'working' && since && ' · ' + tr('已观察 {0} 秒', Math.max(0, Math.round((query.dataUpdatedAt - since) / 1000)))}</span>
            {t.cwd && <PathLabel path={displayIdentity(t.cwd)}/>}</small>
          {row.message && row.message !== name && <span className="inbox-message">{row.message}</span>}
          <span className="inbox-action">{action}</span>
          </button>
          <InboxApprovals rows={[row]} disabled={busy || !reachable(row)} refresh={refresh}/>
          {expanded && !jump && <div className="inbox-link">
            <div>{origin.detail}{t.cwd && ' · ' + t.cwd}</div>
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
    <footer role="status">{busy ? tr('正在处理…') : notice || (showHistory ? tr('仅本机保存当前库最近 100 条通知') : tr('当前工作组 · {0}', groupLabel(walk.group)))}</footer>
  </>
}
