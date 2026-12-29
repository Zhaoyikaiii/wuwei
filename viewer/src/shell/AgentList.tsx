import {useLayoutEffect, useRef, useState} from 'react'
import {isLiveTerminal, terminalName} from '../agentLabels'
import {agentApi, errorText} from '../api'
import {groupLabel} from '../groupState'
import {tr} from '../i18n'
import type {useHerdrInbox} from '../Inbox'
import {activeSession, inboxKey, sameCandidate, type InboxRow} from '../inboxModel'
import {Icon} from '../Icon'
import {sessionOffline, useBotMachine} from '../machineBot'
import {DropdownMenu, IconButton} from '../ui'
import type {AgentController} from '../useAgentCards'
import type {Walk} from '../useWalk'
import {agentKey, sessionBadge, type WorkflowFeed} from './agentFeed'
import {AgentPortrait} from './AgentPortrait'
import {useDismissedSessions} from './dismissedSessions'

export function AgentList({walk, inbox, agents, selected, collapsed, pick, feed, onUsage, onLog}: {
  walk: Walk; inbox: ReturnType<typeof useHerdrInbox>; agents: AgentController
  selected: string; collapsed: boolean; pick: (key: string, origin?: DOMRect) => void
  feed: WorkflowFeed; onUsage: () => void; onLog: () => void
}) {
  const {hosts,select} = useBotMachine()
  const dismissed = useDismissedSessions()
  const [query, setQuery] = useState('')
  const [machine, setMachine] = useState('')
  const [filter, setFilter] = useState('')
  const [batch, setBatch] = useState<Set<string>>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const key = (r: InboxRow) => agentKey(walk.root,r)
  const groups = new Map(walk.groups.map(g => [g.id,groupLabel(g)]))
  const names = new Set([...hosts.map(h => h.id),...inbox.rows.map(r => r.terminal.machine || 'local')])
  const stale = inbox.query.isError
  const offline = (r: InboxRow) => stale || sessionOffline(r,hosts)
  function phase(row: InboxRow) {
    const run = feed.forSession(row)
    if (offline(row)) return 'offline'
    if (row.filter === 'attention' || run?.status === 'blocked') return 'attention'
    if (run?.status === 'paused') return 'paused'
    return run || sessionBadge(row).live ? 'working' : 'rest'
  }
  const needle = query.trim().toLowerCase()
  const rows = inbox.rows.filter(row => {
    const t = row.terminal
    if (!activeSession(row) || dismissed.has(inboxKey(t))) return false
    if (collapsed) return true
    if (machine && (t.machine || 'local') !== machine) return false
    if (filter && phase(row) !== filter) return false
    const run = feed.forSession(row)
    return !needle || [terminalName(t), t.agent,t.program,t.machine,t.address,t.cwd,row.message,
      row.current_vault && groups.get(t.group_id || ''),run && feed.title(run)].join(' ').toLowerCase().includes(needle)
  })
  const picked = rows.filter(r => batch?.has(key(r)) && !offline(r))
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
  }, [selected, collapsed])

  function launch(kind: 'agent' | 'terminal') {
    if (!collapsed && machine) select(machine)
    setBatch(undefined)
    pick(kind)
  }
  async function remove() {
    if (busy || !picked.length) return
    setBusy(true)
    setIssue('')
    const removed: string[] = []
    try {
      const fresh = await agentApi.inbox()
      for (const row of picked) {
        if (isLiveTerminal(row.terminal)) {
          if (!fresh.some(r => sameCandidate(row,r) && r.created_ms === row.created_ms && isLiveTerminal(r.terminal)))
            throw new Error(tr('终端已变化，请刷新后重试'))
          await agents.killTerminal(row.terminal.address)
        }
        removed.push(inboxKey(row.terminal))
      }
    } catch (err) { setIssue(errorText(err)) }
    finally {
      dismissed.dismissMany(removed)
      setBatch(undefined)
      setBusy(false)
      void inbox.query.refetch()
    }
  }
  return <section className="al-section" aria-label={tr('会话列表')}>
    <style>{styles}</style>
    <div className="al-head">
      {!collapsed && <h2 className="al-title">{tr('Agent 会话')}</h2>}
      <IconButton icon={<Icon name="plus" />} label={tr('新建 Agent')} onClick={() => launch('agent')}/>
      {!collapsed && <DropdownMenu label={tr('会话操作')} button={{className:'icon-button', children:<Icon name="more" />}}
        actions={[
          {label:tr('新建终端'), run:() => launch('terminal')},
          {label:tr('刷新会话'), run:() => void inbox.query.refetch()},
          {label:tr('事件日志'), run:onLog},
          {label:tr('用量'), run:onUsage},
          ...(dismissed.count ? [{label:tr('恢复全部'), run:dismissed.restoreAll}] : []),
          {label:tr('批量删除'), disabled:busy || !!batch || !rows.length || stale, run:() => setBatch(new Set())},
        ]}/>}
    </div>
    {!collapsed && <div className="al-filters">
      <input type="search" placeholder={tr('搜索会话')} aria-label={tr('搜索会话')} value={query}
        onChange={e => setQuery(e.target.value)} />
      <select className="ui-meta" aria-label={tr('按机器筛选')} value={machine} onChange={e => setMachine(e.target.value)}>
        <option value="">{tr('全部机器')}</option>
        {Array.from(names, id => <option key={id} value={id}>{id === 'local' ? tr('本机') : id}</option>)}
      </select>
      <select aria-label={tr('会话状态')} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">{tr('全部状态')}</option>
        <option value="attention">{tr('待处理')}</option>
        <option value="working">{tr('运行中')}</option>
        <option value="paused">{tr('已暂停')}</option>
        <option value="rest">{tr('已完成 / 空闲')}</option>
        <option value="offline">{tr('离线')}</option>
      </select>
    </div>}
    {!collapsed && batch && <div className="al-batch">
      <button type="button" disabled={busy} onClick={() => setBatch(new Set(rows.filter(r => phase(r) === 'rest').map(key)))}>{tr('选已完成/空闲')}</button>
      <button type="button" disabled={busy || !picked.length} onClick={() => void remove()}>{tr('删除所选 ({0})',picked.length)}</button>
      <button type="button" disabled={busy} onClick={() => setBatch(undefined)}>{tr('取消')}</button>
    </div>}
    {issue && <p role="alert">{issue}</p>}
    {stale && <button type="button" className="al-retry" onClick={() => void inbox.query.refetch()}>{tr('重试')}</button>}
    {!rows.length && !collapsed && <p role="status">{stale ? tr('无法读取 Herdr 终端') : inbox.query.isPending ?
      tr('正在读取终端…') : query || machine || filter ? tr('没有匹配的会话') : tr('暂无活跃会话')}</p>}
    <div ref={list} className="al-list" onKeyDown={event => {
      if (!(event.target instanceof HTMLButtonElement)) return
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(event.target.matches('.al-open') ? '.al-open' : '.ap-face'))
      const i = buttons.indexOf(event.target)
      const next = {ArrowUp:i-1,ArrowDown:i+1,Home:0,End:buttons.length-1}[event.key]
      if (next == null) return
      event.preventDefault()
      buttons[(next+buttons.length)%buttons.length].focus()
    }}>
      {rows.map(row => {
        const t = row.terminal, id = key(row)
        const name = terminalName(t)
        const host = t.machine && t.machine !== 'local' ? t.machine : tr('本机')
        const run = feed.forSession(row)
        const context = run ? feed.title(run) : row.current_vault && groups.get(t.group_id || '')
        const badge = sessionBadge(row)
        const state = offline(row) ? tr('离线') : run ? feed.status(run) : badge.label
        const current = phase(row)
        const running = badge.live && current === 'working'
        const attention = current === 'attention'
        const full = [name,host,context,state].filter(Boolean).join(' · ')
        return <div key={id} className="al-row">
          {batch && !collapsed && <input type="checkbox" aria-label={name} disabled={busy || offline(row)}
            checked={batch.has(id)} onChange={() => {
              const next = new Set(batch)
              if (batch.has(id)) next.delete(id)
              else next.add(id)
              setBatch(next)
            }}/>}
          {!collapsed && <AgentPortrait terminal={t} size={42} label={tr('查看 {0} 的进度',name)} onActivate={from => pick(id,from)}/>}
          <button type="button" className="al-open" aria-current={id === selected || undefined}
            aria-label={full} title={full} data-alert={attention} onClick={e => pick(id,collapsed ? e.currentTarget.getBoundingClientRect() : undefined)}>
            {collapsed && <AgentPortrait terminal={t}/>}
            {!collapsed && <span className="al-text">
              <strong>{name}</strong>
              <span className="al-context"><code className="ui-meta">{host}</code>{context && <span> · {context}</span>}</span>
            </span>}
            {running ? <i className="agent-running" aria-hidden="true"/> :
              (attention || (!collapsed && (offline(row) || run))) && <small>{collapsed ? '!' : state}</small>}
          </button>
        </div>
      })}
    </div>
  </section>
}

const styles = `
.al-section { flex:1; display:flex; flex-direction:column; min-height:140px; min-width:0; margin-top:14px; container:agent-list / inline-size }
.al-section p,.al-retry { padding:10px; color:var(--aui-muted); font-size:var(--aui-text-sm); overflow-wrap:anywhere }
.al-section [role=alert],.al-open[data-alert=true] small { color:var(--aui-danger) }
.al-section :is(.al-head,.al-row,.al-open,.al-context,.al-batch) { display:flex; align-items:center; min-width:0 }
.al-head { gap:2px; padding-inline:4px; justify-content:center; flex:none }
.al-title { text-align:left; padding:6px; flex:1; color:var(--aui-ink); font-size:var(--aui-text-base); font-weight:500; border-radius:var(--aui-radius-sm) }
.al-filters { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 8px; padding:6px 6px 8px }
.al-filters :is(input,select) { min-width:0; max-width:100%; height:30px; font-size:var(--aui-text-xs); color:var(--aui-nav); border:none; padding-inline:2px; background:transparent; text-overflow:ellipsis }
.al-filters select { cursor:pointer; border-radius:var(--aui-radius-sm) }
.al-filters select:hover { color:var(--aui-ink) }
.al-filters input { grid-column:1/-1; background:var(--aui-control); border-radius:var(--aui-radius); height:34px; padding-inline:10px; font-size:var(--aui-text-sm) }
.al-filters input::placeholder { color:var(--aui-muted) }
.al-batch { gap:6px; justify-content:space-between; flex-wrap:wrap; font-size:var(--aui-text-xs); padding:6px }
.al-list { min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; padding:0 2px }
.al-row + .al-row { margin-top:6px }
.al-row { position:relative; padding-inline:4px; border-radius:var(--aui-radius) }
.al-row:hover { background:var(--aui-row-hover) }
.al-row:has([aria-current=true]) { background:var(--aui-selected) }
.al-row .al-open:hover { background:transparent }
.al-open { position:relative; flex:1; text-align:left; padding:8px; gap:8px; border-radius:var(--aui-radius); color:var(--aui-ink); justify-content:center; min-height:54px }
.al-row:has([aria-current=true])::before { content:""; position:absolute; left:0; top:calc(50% - 7px); width:2px; height:14px; background:var(--wuwei-accent) }
.al-text { flex:1; min-width:0; display:grid; gap:4px; line-height:18px }
.al-text strong,.al-context :is(span,code) { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.al-text strong { color:var(--aui-ink); font-size:var(--aui-text-sm); font-weight:400 }
.al-open:is([aria-current=true],[data-alert=true]) strong { font-weight:500 }
.al-open small,.al-context,.al-context code { font-size:var(--aui-text-xs); color:var(--aui-nav) }
.al-context code { flex:0 1 auto; min-width:0 }
.al-context span { flex:1; white-space:pre }
.al-open small { flex:none; max-width:36%; overflow-wrap:anywhere; line-height:1.3 }
.al-open .agent-running { flex:none; margin:0 3px 0 0 }
@container agent-list (max-width:210px) {
 .al-open { padding:6px 2px; gap:3px }
 .al-filters { gap:4px; padding-inline:2px }
 .al-context span { display:none }
 .al-head { padding-inline:0 }
 .al-title { font-size:var(--aui-text-sm) }
}
@container agent-list (max-width:100px) {
 .al-open :is(small,.agent-running) { position:absolute; right:2px; top:6px }
}
@media (hover:hover) and (prefers-reduced-motion:no-preference) { .al-open { transition:background-color 120ms var(--aui-ease) } }
`
