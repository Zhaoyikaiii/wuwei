import {useMemo, useState, type ReactNode} from 'react'
import {type PersonalExecution, type PersonalExecutionEvent, type PersonalToolCall} from './api'
import {ConsoleMarkdown} from './ConsoleMarkdown'
import {Icon} from './Icon'
import {displayIdentity} from './agentLabels'
import {tr} from './i18n'
import {SessionState, sessionState} from './PersonalSessions'
import {consoleTool, ToolCallRow} from './ToolCallRow'

export function activityTime(ms: number) {
  return new Date(ms).toTimeString().slice(0, 8)
}

function toolLabel(name: string, state: string) {
  if (state === 'started') return tr('开始调用 {0}', name)
  if (state === 'failed') return tr('{0} 调用失败', name)
  if (state === 'stopped') return name + ' · ' + tr('已停止')
  return tr('{0} 调用完成', name)
}

export function toolsNotice(issue: PersonalExecution['tools_issue']) {
  if (issue === 'unidentified') return tr('无法确认会话 ID，未读取工具详情。')
  if (issue === 'ambiguous') return tr('会话标识不唯一，未读取工具详情。')
  if (issue === 'missing') return tr('目标机器上未找到会话记录。')
  return issue ? tr('暂时无法读取工具详情。') : ''
}

export function pendingApprovalPrompt(tools?: PersonalToolCall[]) {
  const started = [...(tools ?? [])].reverse().find(call => call.state === 'started')
  if (!started) return ''
  let justification = ''
  if (started.args) {
    try {
      const parsed = JSON.parse(started.args) as {justification?: unknown}
      if (typeof parsed?.justification === 'string') justification = parsed.justification.trim()
    } catch {
      const match = started.args.match(/\bjustification\s*:\s*(?:'([^'\n]{1,240})'|"([^"\n]{1,240})")/)
      justification = (match?.[1] || match?.[2] || '').trim()
    }
  }
  if (justification) return justification.slice(0, 240)
  const text = started.summary || started.args || ''
  return [started.name, text].filter(Boolean).join(' · ').slice(0, 240)
}

export function latestTool(data?: PersonalExecution, since = 0) {
  if (!data?.tools?.length) return ''
  const recent = data.tools.filter(t => (t.summary || t.args) && t.started_ms >= since)
  const last = recent.at(-1)
  if (!last) return ''
  // agy may retain RUNNING for background work long after its planner batch.
  // Only prefer open calls from the current turn (latest batch for agy).
  const turn = data.events.find(e => e.kind === 'status' && e.turn === data.turn && e.state === 'working')
  const from = data.agent.provider === 'agy' ? last.started_ms : turn?.at ?? since
  const running = sessionState(data.agent.state).tone === 'active' &&
    recent.filter(t => t.started_ms >= from && t.state === 'started').at(-1)
  const tool = running || last
  return consoleTool(tool).activity || [tool.name, tool.summary].filter(Boolean).join(' · ')
}

export function executionStep(data: PersonalExecution, tool = latestTool(data)) {
  if (data.exit_code != null) return tr('退出码 {0}', data.exit_code)
  const last = data.events.at(-1)
  if (sessionState(data.agent.state).tone === 'blocked') {
    if (last?.kind === 'permission' && last.title) return last.title
    if (data.detail) return data.detail
  }
  if (tool) return tool
  if (data.detail) return data.detail
  if (!last) return ''
  if (last.kind === 'tool' && ['working', 'error', 'live'].includes(data.agent.state)) {
    return toolLabel(last.title ?? '', last.state)
  }
  if (last.kind === 'status' && last.state === data.agent.state && last.turn === data.turn) return last.title
  return ''
}

function duration(ms: number) {
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s'
}

function ActivityRow({at, label, tone, elapsed}: {at: number; label: string; tone: string; elapsed?: number}) {
  return <li data-tone={tone}>
    <time title={at ? new Date(at).toLocaleString() : undefined}>{at ? activityTime(at) : '—'}</time>
    <span title={label}>{label}</span>
    {elapsed != null && <code>{duration(elapsed)}</code>}
  </li>
}

function eventLabel(row: PersonalExecutionEvent) {
  const state = sessionState(row.state)
  return row.state === 'created' ? tr('已启动') : row.state === 'restarted' ? tr('已重启')
    : row.state === 'lost' ? tr('连接丢失') : tr(state.label)
}

type Activity = PersonalExecutionEvent | PersonalToolCall
type Call = {active?: boolean; kind: 'call'; id: string; tool: PersonalToolCall}
type ActivityPart = Call | {kind: 'event' | 'turn'; id: string; event: PersonalExecutionEvent}

function at(row: Activity) {
  return 'started_ms' in row ? row.started_ms : row.at
}

// A transcript supersedes hooks only for that exact call. Pair other calls in
// their original time slots, even when several finish out of order.
export function herdrParts(events: Activity[]) {
  const detailed = new Set(events.flatMap(row => 'started_ms' in row && row.call_id ? [row.call_id] : []))
  const pending = new Map<string, Call>()
  const parts: ActivityPart[] = []
  for (const [index, row] of events.entries()) {
    const id = row.call_id || at(row) + '-' + index
    if ('started_ms' in row) {
      parts.push({kind: 'call', id, tool: row})
    } else if (row.kind !== 'tool') {
      parts.push({kind: 'event', id: row.at + '-' + index, event: row})
    } else if (!detailed.has(id)) {
      const state = row.state === 'started' || row.state === 'failed' || row.state === 'stopped' ? row.state : 'completed'
      const first = pending.get(id)
      if (first && state !== 'started') {
        first.tool = {...first.tool, state, completed_ms: row.at}
        pending.delete(id)
      } else {
        const part: Call = {kind: 'call', id, tool: {call_id: row.call_id, name: row.title ?? '', state, started_ms: row.at}}
        parts.push(part)
        if (row.call_id && state === 'started') pending.set(id, part)
      }
    }
  }
  return parts
}

export function HerdrActivity({data, since}: {data: PersonalExecution; since?: number}) {
  const compact = since != null
  const {agent, turn} = data
  const events = useMemo(() => {
    const rows = data.tools?.length ? [...data.events, ...data.tools].sort((a, b) => at(a) - at(b)) : data.events
    return since == null ? rows : rows.filter(row => at(row) >= since)
  }, [data.events, data.tools, since])
  const summary = compact && latestTool(data, since)
  const notice = !compact && toolsNotice(data.tools_issue)
  if (!events.length && notice) return <p className="execution-empty">{notice}</p>
  if (!events.length) return compact ? <span className="execution-current">{tr('会话状态')}<SessionState agent={agent} /></span> : null
  return <>
    <ActivityGroup events={events} compact={compact} live={['working','running'].includes(agent.state)}>
      {compact && <><SessionState agent={agent} />{!!turn && <code>{tr('第 {0} 轮', turn)}</code>}</>}
      {summary && <span className="tool-latest">{displayIdentity(summary)}</span>}
    </ActivityGroup>
    {notice && <p className="execution-empty">{notice}</p>}
  </>
}

export function PersonalToolTrace({tools, live}: {tools: PersonalToolCall[]; live?: boolean}) {
  const running = live && tools.find(t => t.state === 'started')
  const issue = tools.find(t => t.state === 'failed' || t.state === 'stopped')
  const detail = running ? tr('正在调用 {0}', running.name) : issue ? toolLabel(issue.name, issue.state) : ''
  if (!tools.length) return null
  if (tools.length === 1) return <ol className="agent-tools personal-tool-trace" aria-label={tr('执行记录')}>
    <ToolCallRow tool={consoleTool(tools[0])} active={!!running} />
  </ol>
  return <div className="execution-receipt personal-tool-trace">
    <ActivityGroup events={tools} compact toolsOnly live={live}>
      {detail && <span>{displayIdentity(detail)}</span>}
    </ActivityGroup>
  </div>
}

function ActivityGroup({events, compact, toolsOnly, live, children}: {
  events: Activity[]; compact: boolean; toolsOnly?: boolean; live?: boolean; children: ReactNode
}) {
  const [open, setOpen] = useState(!compact)
  const parts = useMemo(() => herdrParts(events), [events])
  return <div className="herdr-activity" data-compact={compact}>
    <button type="button" className="herdr-activity-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      {children}
      <span>{tr(toolsOnly ? '工具调用 {0} 次' : '{0} 条执行记录', parts.length)}</span>
      <Icon name={open ? 'down' : 'right'} />
    </button>
    {open && <ol className="execution-events" aria-label={tr('执行记录')}>
      {parts.map(part => {
        if (part.kind !== 'call') {
          const row = part.event
          const label = [eventLabel(row), row.title, row.percent ? row.percent + '%' : ''].filter(Boolean).join(' · ')
          return <ActivityRow key={part.id} at={row.at} label={displayIdentity(label)} tone={sessionState(row.state).tone} />
        }
        const {tool} = part
        const end = tool.completed_ms
        const elapsed = end != null && end >= tool.started_ms ? end - tool.started_ms : undefined
        if (tool.summary || tool.args || tool.output) return <ToolCallRow key={part.id} tool={consoleTool(tool)}
          active={!!live && tool.state === 'started'} />
        return <ActivityRow key={part.id} at={tool.started_ms} label={toolLabel(displayIdentity(tool.name), tool.state)}
          tone={tool.state === 'failed' ? 'error' : tool.state === 'started' ? 'active' : 'done'} elapsed={elapsed} />
      })}
    </ol>}
  </div>
}

export function bareStatus(text?: string) {
  return !text || /^(idle|working|running|工作中|运行中|空闲)[. …]*$/i.test(text.trim())
}

export function consoleParts(events: PersonalExecutionEvent[], tools: PersonalToolCall[], active: boolean, provider?: string) {
  const parts: ActivityPart[] = []
  let turn: number | undefined
  let firstCall = 0
  let running: {id: string; started: number; command: string} | undefined
  let recent = ''
  // Herdr can replay a completed status under the next turn number.
  // Collapse the pair before emitting turn dividers, keeping the current turn.
  const rows = [...events, ...tools].sort((a, b) => at(a) - at(b))
  const distinct = rows.filter((row, i) => {
    const next = rows[i + 1]
    return !('kind' in row && row.kind === 'status' && row.state === 'done' && row.title && row.turn &&
      next && 'kind' in next && next.kind === 'status' && next.state === row.state && next.title === row.title &&
      next.at === row.at && next.turn === row.turn + 1 && next.percent === row.percent)
  })
  for (const part of herdrParts(distinct)) {
    if (part.kind !== 'call') {
      const row = part.event
      if (row.kind === 'status') {
        if (row.turn && row.turn !== turn && row.state !== 'idle') {
          turn = row.turn
          firstCall = parts.length
          running = undefined
          recent = ''
          parts.push({...part, kind: 'turn'})
        }
        if (['working', 'running', 'idle', 'done'].includes(row.state) && !row.percent && bareStatus(row.title)) continue
      }
    } else {
      // agy can leave old batches open indefinitely. Only highlight the
      // newest running call in the current batch.
      const {token, short, started, name, activity} = consoleTool(part.tool)
      const command = activity || token + ' ' + (short || name)
      if (provider === 'agy' && running?.started !== started) running = undefined
      if (active && part.tool.state === 'started') running = {id: part.id, started, command}
      recent = command
    }
    parts.push(part)
  }
  for (let i = firstCall; i < parts.length; ++i) {
    const part = parts[i]
    if (part.kind === 'call') part.active = active && part.tool.state === 'started' &&
      (provider !== 'agy' || part.id === running?.id)
  }
  return {parts, activeId: running?.id, latest: running?.command || recent}
}

type TimelineItem =
  | {kind: 'user'; id: string; at: number; text: string; images?: string[]; pending: boolean; delivery?: 'queued' | 'steered'}
  | {kind: 'assistant'; id: string; at: number; text: string; summary?: boolean}
  | {kind: 'activity'; id: string; parts: ActivityPart[]}

export type AssistantFallback = {at: number; text: string; summary?: boolean}

export function buildTimeline(
  sent: {id: string; at: number; text: string; images?: string[]; pending: boolean; sentWhileWorking?: boolean}[],
  parts: ActivityPart[],
  replies?: PersonalExecution['replies'],
  serverMessages?: PersonalExecution['messages'],
  fallbackReplies?: AssistantFallback[],
): TimelineItem[] {
  const messages: Extract<TimelineItem, {kind: 'user' | 'assistant'}>[] = []
  for (const [i, item] of (serverMessages ?? []).entries()) {
    const text = item.text.trim()
    if (!text) continue
    const prev = messages.at(-1)
    if (prev && prev.kind === item.role && prev.at === item.at && prev.text.trim() === text) continue
    if (item.role === 'user') {
      messages.push({kind: 'user', id: `msg-user-${item.at}-${i}`, at: item.at, text: item.text, pending: false, delivery: item.delivery})
    } else if (item.role === 'assistant') {
      messages.push({kind: 'assistant', id: `msg-asst-${item.at}-${i}`, at: item.at, text: item.text})
    }
  }
  const serverAssistant = messages.filter(m => m.kind === 'assistant')
  for (const [i, reply] of (replies ?? []).entries()) {
    const previous = replies?.[i - 1]
    if (previous?.at === reply.at && previous.text === reply.text) continue
    const trimmed = reply.text.trim()
    if (!trimmed) continue
    if (serverAssistant.some(m => m.text.trim() === trimmed && Math.abs(m.at - reply.at) <= 10_000)) {
      continue
    }
    messages.push({
      kind: 'assistant',
      id: `reply-${reply.at}-${i}`,
      at: reply.at,
      text: reply.text,
    })
  }
  for (const [i, reply] of (fallbackReplies ?? []).entries()) {
    const trimmed = reply.text.trim()
    if (!trimmed) continue
    if (messages.some(m => m.kind === 'assistant' && m.text.trim() === trimmed && Math.abs(m.at - reply.at) <= 10_000)) {
      continue
    }
    messages.push({
      kind: 'assistant',
      id: `summary-${reply.at}-${i}`,
      at: reply.at,
      text: reply.text,
      summary: reply.summary ?? true,
    })
  }
  const lastAssistantAt = messages.reduce((maxAt, m) => m.kind === 'assistant' && m.at > maxAt ? m.at : maxAt, 0)
  const normUser = (text: string) => text.trim().replace(/\n(?:附图 \d+ 张|\d+ images? attached)$/, '').trim()
  for (const item of sent) {
    const trimmed = normUser(item.text)
    if (!trimmed) continue
    const matched = messages.find(
      (m): m is Extract<TimelineItem, {kind: 'user'}> => m.kind === 'user' && normUser(m.text) === trimmed &&
        (Math.abs(m.at - item.at) <= 180_000 || m.at >= item.at - 15_000),
    )
    if (matched) {
      if (item.images?.length && !matched.images?.length) matched.images = item.images
      continue
    }
    messages.push({
      kind: 'user',
      id: item.id,
      at: item.at,
      text: item.text,
      images: item.images,
      pending: item.pending,
      delivery: !item.pending && item.sentWhileWorking && item.at >= lastAssistantAt ? 'queued' : undefined,
    })
  }
  messages.sort((a, b) => a.at - b.at || (a.kind === b.kind ? 0 : a.kind === 'user' ? -1 : 1))

  const result: TimelineItem[] = []
  let start = 0
  function activityBefore(end: number) {
    let i = start
    for (; i < parts.length; ++i) {
      const part = parts[i]
      const time = part.kind === 'call' ? part.tool.started_ms : part.event.at
      if (time >= end) break
    }
    if (i > start) {
      result.push({
        kind: 'activity',
        id: `activity-${result.at(-1)?.id ?? 'start'}`,
        parts: parts.slice(start, i),
      })
      start = i
    }
  }
  for (const message of messages) {
    activityBefore(message.at)
    result.push(message)
  }
  activityBefore(Infinity)
  return result
}

function shortDuration(ms: number) {
  return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's'
}

function spanDuration(ms: number) {
  if (ms < 60000) return shortDuration(ms)
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
}

function ConsoleEvent({row}: {row: PersonalExecutionEvent}) {
  const [open, setOpen] = useState(false)
  return <li className="console-event" data-expanded={open}
    onKeyDown={e => {
      if (open && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        e.currentTarget.querySelector('button')?.focus({preventScroll:true})
      }
    }}>
    {row.title ? <>
      <button className="icon-button" type="button" aria-label={open ? tr('收起详情') : tr('查看详情')}
        aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'down' : 'right'}/></button>
      <ConsoleMarkdown text={displayIdentity(row.title)} />
    </> : eventLabel(row)}
    {!!row.percent && <code> {row.percent}%</code>}
  </li>
}

export function ConsoleActivity({parts, activeId, terminal, retry, groupBare}: {
  groupBare?: boolean
  parts: readonly ActivityPart[]; activeId?: string; terminal: () => void; retry?: (text: string) => Promise<boolean>
}) {
  const rows: ReactNode[] = []
  for (let i = 0; i < parts.length; ++i) {
    const part = parts[i]
    if (part.kind !== 'call') {
      const row = part.event
      if (part.kind === 'turn') {
        rows.push(<li key={'turn-' + row.turn} className="console-turn">{tr('第 {0} 轮', row.turn)} · {activityTime(row.at).slice(0, 5)}</li>)
      } else {
        rows.push(<ConsoleEvent key={part.id} row={row}/>)
      }
      continue
    }
    const tool = consoleTool(part.tool)
    // Fold only matching bare calls within this message. Never obscure
    // failures, the active call, a turn boundary, or an intervening reply.
    if (groupBare && tool.bare && !tool.failed && !tool.stopped && part.id !== activeId) {
      let end = tool.end ?? tool.started
      const start = i
      while (i + 1 < parts.length) {
        const next = parts[i + 1]
        if (next.kind !== 'call' || next.tool.name !== part.tool.name || next.id === activeId) break
        const call = consoleTool(next.tool)
        if (!call.bare || call.failed || call.stopped) break
        end = Math.max(end, call.end ?? call.started)
        ++i
      }
      if (i > start) {
        rows.push(<li key={part.id}><button type="button" className="console-fold" onClick={terminal}>
          {i - start + 1} × {tool.name} · {spanDuration(end - tool.started)} · {tr('查看终端')} →
        </button></li>)
        continue
      }
    }
    rows.push(<ToolCallRow key={part.id} retry={retry} tool={tool} active={groupBare ? part.id === activeId : !!part.active} terminal={terminal} />)
  }
  return <ol className="console-activity" aria-label={tr('执行记录')}>{rows}</ol>
}
