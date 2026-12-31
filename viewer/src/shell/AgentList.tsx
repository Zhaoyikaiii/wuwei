import {useLayoutEffect, useRef, useState} from 'react'
import {isLiveTerminal, terminalName} from '../agentLabels'
import {agentApi, errorText} from '../api'
import {groupLabel} from '../groupState'
import {getLocale, tr} from '../i18n'
import type {useHerdrInbox} from '../Inbox'
import {activeSession, inboxKey, sameCandidate, type InboxRow} from '../inboxModel'
import {Icon} from '../Icon'
import {sessionOffline, useBotMachine} from '../machineBot'
import {DropdownMenu, TextField} from '../ui'
import type {AgentController} from '../useAgentCards'
import type {Walk} from '../useWalk'
import {agentKey, sessionBadge, type WorkflowFeed} from './agentFeed'
import {useDismissedSessions} from './dismissedSessions'

function bucketName(row: InboxRow, groups: Map<string, string>) {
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
  return t.machine && t.machine !== 'local' ? t.machine : tr('本机')
}

const idleStatus = (status?: string) => status === 'idle' || status === 'done'

function shortRowTime(ms?: number) {
  if (!ms || !Number.isFinite(ms)) return ''
  const date = new Date(ms)
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return date.toTimeString().slice(0, 5)
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((startToday - startTarget) / 86400000)
  if (days === 1) return tr('昨天')
  if (days > 1 && days < 7) {
    if (getLocale().startsWith('zh')) return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()]
    return date.toLocaleDateString(getLocale(), {weekday: 'short'})
  }
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${mm}/${dd}`
}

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
  const [filtersOpen, setFiltersOpen] = useState(false)
  // A quick selection is conditional on that particular turn staying idle.
  // Explicit picks (including Select all) can include a running terminal.
  const [batch, setBatch] = useState<Map<string, number | 'manual'>>()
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
    if (run || sessionBadge(row).live) return 'working'
    return (row.status === 'idle' || row.status === 'done') && idleStatus(row.terminal.status) ? 'rest' : 'unknown'
  }
  const needle = query.trim().toLowerCase()
  const activeRows = inbox.rows.filter(row => activeSession(row) && !dismissed.has(inboxKey(row.terminal)))
  const attentionCount = activeRows.filter(row =>
    (!machine || (row.terminal.machine || 'local') === machine) && phase(row) === 'attention').length
  const rows = activeRows.filter(row => {
    const t = row.terminal
    if (collapsed) return true
    if (machine && (t.machine || 'local') !== machine) return false
    if (filter && phase(row) !== filter) return false
    const run = feed.forSession(row)
    return !needle || [terminalName(t), t.agent,t.program,t.machine,t.address,t.cwd,row.message,
      row.current_vault && groups.get(t.group_id || ''),run && feed.title(run)].join(' ').toLowerCase().includes(needle)
  })
  const buckets: {label: string; items: InboxRow[]}[] = []
  const byBucket = new Map<string, InboxRow[]>()
  for (const row of rows) {
    const label = bucketName(row, groups)
    let bucket = byBucket.get(label)
    if (!bucket) {
      bucket = []
      byBucket.set(label, bucket)
      buckets.push({label, items: bucket})
    }
    bucket.push(row)
  }
  const showFilters = !collapsed && (filtersOpen || !!query || !!machine || (!!filter && filter !== 'attention') || !!batch)
  const selectable = batch ? rows.filter(r => !offline(r)) : []
  function selectedForRemoval(row: InboxRow) {
    const mark = batch?.get(key(row))
    return mark === 'manual' || (mark != null && mark === (row.terminal.turn ?? 0) && phase(row) === 'rest')
  }
  const picked = selectable.filter(selectedForRemoval)
  const allPicked = selectable.length > 0 && picked.length === selectable.length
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
      for (const row of picked) {
        if (isLiveTerminal(row.terminal)) {
          const mark = batch?.get(key(row))
          const current = (await agentApi.inbox()).find(r => sameCandidate(row,r) && r.created_ms === row.created_ms && activeSession(r))
          if (!current || sessionOffline(current, hosts) || (mark !== 'manual' &&
            (!idleStatus(current.terminal.status) || (current.terminal.turn ?? 0) !== mark))) {
            setIssue(tr('终端已变化，请刷新后重试'))
            continue
          }
          await agents.killTerminal(row.terminal.address, mark !== 'manual' ? current.terminal : undefined)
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
    {!collapsed && <div className="al-tabs-row">
      <div className="al-tabs" role="group" aria-label={tr('会话筛选')}>
        <button type="button" className="al-tab" aria-pressed={filter === ''} onClick={() => setFilter('')}>
          Coordinators
        </button>
        <button type="button" className="al-tab" aria-pressed={filter === 'attention'}
          onClick={() => setFilter(filter === 'attention' ? '' : 'attention')}>
          <span>{tr('待处理')}</span>
          {attentionCount > 0 && <span className="al-tab-count">{attentionCount}</span>}
        </button>
      </div>
      <div className="al-tools">
        <button type="button" className="icon-button al-tool-btn" aria-label={tr('筛选会话')} title={tr('筛选会话')}
          aria-expanded={showFilters} onClick={() => setFiltersOpen(v => !v)}>
          <Icon name="sort"/>
        </button>
        <button type="button" className="icon-button al-tool-btn" aria-label={tr('事件日志')} title={tr('事件日志')}
          onClick={onLog}>
          <Icon name="clock"/>
        </button>
        <DropdownMenu label={tr('会话操作')} button={{className:'icon-button al-tool-btn', children:<Icon name="more"/>}}
          actions={[
            {label:tr('新建 Agent'), run:() => launch('agent')},
            {label:tr('新建终端'), run:() => launch('terminal')},
            {label:tr('刷新会话'), run:() => void inbox.query.refetch()},
            {label:tr('事件日志'), run:onLog},
            {label:tr('用量'), run:onUsage},
            ...(dismissed.count ? [{label:tr('恢复全部'), run:dismissed.restoreAll}] : []),
            {label:tr('批量删除'), disabled:busy || !!batch || !rows.length || stale, run:() => setBatch(new Map())},
          ]}/>
      </div>
    </div>}
    {showFilters && <div className="al-filters">
      <TextField type="search" placeholder={tr('搜索会话')} value={query} onEdit={setQuery}
        leading={<Icon name="search"/>} clearLabel={tr('清除筛选')}/>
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
      <button type="button" disabled={busy || !selectable.length}
        onClick={() => setBatch(new Map(allPicked ? [] : selectable.map(row => [key(row), 'manual'])))}>{allPicked ? tr('取消全选') : tr('全选')}</button>
      <button type="button" disabled={busy || !selectable.length} onClick={() => setBatch(new Map(selectable.filter(r => phase(r) === 'rest').map(row => [key(row), row.terminal.turn ?? 0])))}>{tr('选已完成/空闲')}</button>
      <button type="button" disabled={busy || !picked.length} onClick={() => void remove()}>{tr('删除所选 ({0})',picked.length)}</button>
      <button type="button" disabled={busy} onClick={() => setBatch(undefined)}>{tr('取消')}</button>
    </div>}
    {issue && <p role="alert">{issue}</p>}
    {stale && <button type="button" className="al-retry" onClick={() => void inbox.query.refetch()}>{tr('重试')}</button>}
    {!rows.length && !collapsed && <p role="status">{stale ? tr('无法读取 Herdr 终端') : inbox.query.isPending ?
      tr('正在读取终端…') : query || machine || filter ? tr('没有匹配的会话') : tr('暂无活跃会话')}</p>}
    <div ref={list} className="al-list" onKeyDown={event => {
      if (!(event.target instanceof HTMLButtonElement)) return
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.al-open'))
      const i = buttons.indexOf(event.target)
      const next = {ArrowUp:i-1,ArrowDown:i+1,Home:0,End:buttons.length-1}[event.key]
      if (next == null) return
      event.preventDefault()
      buttons[(next+buttons.length)%buttons.length].focus()
    }}>
      {buckets.map(group => <div key={group.label} className="al-group">
        {!collapsed && <div className="al-group-name" title={group.label}>{group.label}</div>}
        {group.items.map(row => {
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
          const glyphPhase = current === 'attention' ? 'attention'
            : current === 'working' ? 'working'
            : current === 'offline' ? 'offline' : 'idle'
          const timeLabel = shortRowTime(row.created_ms)
          const full = [name,host,context,state].filter(Boolean).join(' · ')
          return <div key={id} className="al-row">
            {batch && !collapsed && <input type="checkbox" aria-label={name} disabled={busy || offline(row)}
              checked={!offline(row) && selectedForRemoval(row)} onChange={() => {
                const next = new Map(batch)
                if (selectedForRemoval(row)) next.delete(id)
                else next.set(id, 'manual')
                setBatch(next)
              }}/>}
            <button type="button" className="al-open" aria-current={id === selected || undefined}
              aria-label={full} title={full} data-alert={attention} onClick={e => pick(id,collapsed ? e.currentTarget.getBoundingClientRect() : undefined)}>
              {running ? <i className="agent-running" aria-hidden="true"/>
                : <i className="al-glyph" data-phase={glyphPhase} aria-hidden="true"/>}
              <strong>{name}</strong>
              {attention ? <small className="al-attn-count">{collapsed ? '!' : '1'}</small>
                : !collapsed && offline(row) && <small className="al-offline-tag">{tr('离线')}</small>}
              {!collapsed && timeLabel && <time className="al-time">{timeLabel}</time>}
            </button>
          </div>
        })}
      </div>)}
    </div>
  </section>
}

const styles = `
.al-section { flex:1; display:flex; flex-direction:column; min-height:140px; min-width:0; container:agent-list / inline-size }
.al-section p,.al-retry { padding:10px 12px; color:var(--aui-muted); font-size:var(--aui-text-sm); overflow-wrap:anywhere }
.al-section [role=alert] { color:var(--aui-danger) }
.al-section :is(.al-tabs-row,.al-tabs,.al-tab,.al-tools,.al-row,.al-open,.al-batch) { display:flex; align-items:center; min-width:0 }
.al-tabs-row { justify-content:space-between; gap:4px; padding:4px 12px 6px; flex:none }
.al-tabs { gap:14px }
.al-tab { position:relative; gap:6px; height:30px; padding:0 1px; font-size:var(--aui-text-sm); font-weight:500; color:var(--aui-muted); border-radius:var(--aui-radius-sm) }
.al-tab:hover { color:var(--aui-ink) }
.al-tab[aria-pressed=true] { color:var(--aui-ink); font-weight:600 }
.al-tab[aria-pressed=true]::after { content:""; position:absolute; left:0; right:0; bottom:0; height:2px; background:var(--aui-ink) }
.al-tab-count { display:inline-grid; place-items:center; min-width:18px; height:18px; padding:0 5px; border-radius:var(--aui-radius-sm); background:var(--ui-al-amber-bg); color:var(--ui-al-amber-ink); font:500 11px/1 var(--font-mono); font-variant-numeric:tabular-nums }
.al-tools { gap:2px; flex:none }
.al-tool-btn { width:26px; height:26px; color:var(--aui-muted); border-radius:var(--aui-radius-sm) }
.al-tool-btn:hover,.al-tool-btn[aria-expanded=true] { color:var(--aui-ink); background:var(--aui-row-hover) }
.al-tool-btn .icon { width:14px; height:14px }
.al-filters { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 8px; padding:4px 12px 10px }
.al-filters select { min-width:0; max-width:100%; height:28px; font-size:var(--aui-text-xs); color:var(--aui-nav); border:none; padding-inline:2px; background:transparent; text-overflow:ellipsis; cursor:pointer; border-radius:var(--aui-radius-sm) }
.al-filters select:hover { color:var(--aui-ink) }
.al-filters .ui-field { grid-column:1/-1 }
.al-batch { gap:6px; justify-content:space-between; flex-wrap:wrap; font-size:var(--aui-text-xs); padding:4px 12px 6px }
.al-batch button { min-height:30px; white-space:nowrap }
@media (pointer:coarse) { .al-batch button { min-height:44px; min-width:44px } }
.al-list { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; padding:2px 8px 10px }
.al-group + .al-group { margin-top:14px }
.al-group-name { padding:4px 8px 5px; font-size:var(--aui-text-xs); font-weight:500; color:var(--aui-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.al-row + .al-row { margin-top:2px }
.al-row { position:relative; border-radius:var(--aui-radius) }
.al-row:hover { background:var(--aui-row-hover) }
.al-row:has([aria-current=true]) { background:var(--ui-al-selected); box-shadow:var(--ui-al-shadow) }
.al-row .al-open:hover { background:transparent }
.al-row:has([aria-current=true])::before { content:""; position:absolute; left:0; top:calc(50% - 7px); width:2px; height:14px; background:var(--wuwei-accent) }
.al-open { position:relative; flex:1; width:100%; height:34px; padding:0 8px; gap:8px; text-align:left; border-radius:var(--aui-radius); color:var(--aui-ink) }
.al-open strong { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--aui-ink); font-size:var(--aui-text-sm); font-weight:400; line-height:20px }
.al-open:is([aria-current=true],[data-alert=true]) strong { font-weight:500 }
.al-open .agent-running { flex:none; margin:0 4px }
.al-glyph { flex:none; width:14px; height:14px; background-position:center; background-repeat:no-repeat; background-size:14px 14px }
.al-glyph[data-phase=working] { background-image:var(--ui-al-glyph-working) }
.al-glyph[data-phase=attention] { background-image:var(--ui-al-glyph-attention) }
.al-glyph[data-phase=idle] { background-image:var(--ui-al-glyph-idle) }
.al-glyph[data-phase=offline] { background-image:var(--ui-al-glyph-offline) }
.al-attn-count { flex:none; display:inline-grid; place-items:center; min-width:18px; height:18px; padding:0 5px; border-radius:var(--aui-radius-sm); background:var(--ui-al-amber-bg); color:var(--ui-al-amber-ink); font:500 11px/1 var(--font-mono); font-variant-numeric:tabular-nums }
.al-offline-tag { flex:none; font-size:11px; color:var(--aui-muted) }
.al-time { flex:none; font:11px/1 var(--font-mono); font-variant-numeric:tabular-nums; color:var(--ui-al-time); white-space:nowrap }
@media (hover:hover) and (prefers-reduced-motion:no-preference) { .al-open { transition:background-color 120ms var(--aui-ease) } }
`
