import {
  groupPartByType, makeAssistantDataUI, MessagePrimitive, MessageProvider,
  type ThreadAssistantMessage, type ThreadAssistantMessagePart,
} from '@assistant-ui/react'
import {useEffect, useId, useMemo, useState, type ReactNode} from 'react'
import {copyText, type PersonalExecution, type PersonalExecutionEvent, type PersonalToolCall} from './api'
import {ConsoleCode, ConsoleMarkdown} from './ConsoleMarkdown'
import {Icon} from './Icon'
import {tr} from './i18n'
import {SessionState, sessionState} from './PersonalSessions'
import {ToolCallCard} from './ui'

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

export function latestTool(data?: PersonalExecution, since = 0) {
  if (!data?.tools?.length) return ''
  const recent = data.tools.filter(t => t.summary && t.started_ms >= since)
  const last = recent.at(-1)
  if (!last) return ''
  // agy may retain RUNNING for background work long after its planner batch.
  // Only prefer open calls from the current turn (latest batch for agy).
  const turn = data.events.find(e => e.kind === 'status' && e.turn === data.turn && e.state === 'working')
  const from = data.agent.provider === 'agy' ? last.started_ms : turn?.at ?? since
  const running = sessionState(data.agent.state).tone === 'active' &&
    recent.filter(t => t.started_ms >= from && t.state === 'started').at(-1)
  const tool = running || last
  return [tool.name, tool.summary].join(' · ')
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

const statusPart = 'herdr-activity'
function eventLabel(row: PersonalExecutionEvent) {
  const state = sessionState(row.state)
  return row.state === 'created' ? tr('已启动') : row.state === 'restarted' ? tr('已重启')
    : row.state === 'lost' ? tr('连接丢失') : tr(state.label)
}

export const HerdrActivityUI = makeAssistantDataUI<PersonalExecutionEvent>({
  name: statusPart,
  render: ({data: row}) => {
    const state = sessionState(row.state)
    const label = [eventLabel(row), row.title, row.percent ? row.percent + '%' : ''].filter(Boolean).join(' · ')
    return <ActivityRow at={row.at} label={label} tone={state.tone} />
  },
})

type Activity = PersonalExecutionEvent | PersonalToolCall
type ToolPart = Extract<ThreadAssistantMessagePart, {type: 'tool-call'}>
function at(row: Activity) {
  return 'started_ms' in row ? row.started_ms : row.at
}

function toolArgs(text: string) {
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // A patch, a plain command or a clipped JSON preview is still useful.
  }
  return {preview: text}
}

function displayArgs(part: Pick<ToolPart, 'args' | 'argsText'>) {
  return part.argsText.trim() === '{}' ? undefined : part.args.preview ? part.argsText : JSON.stringify(part.args, null, 2)
}

// Prefer a detailed transcript record over hooks for the same exact call.
// Other concurrent host calls still pair by ID, even if they finish out of order.
export function herdrParts(events: Activity[]) {
  const detailed = new Set(events.flatMap(row => 'started_ms' in row && row.call_id ? [row.call_id] : []))
  const pending = new Map<string, number>()
  const content: ThreadAssistantMessagePart[] = []
  for (const [index, row] of events.entries()) {
    const id = at(row) + '-' + index
    if ('started_ms' in row) {
      const argsText = row.args || '{}'
      const detail = row.summary || row.args || row.output
      content.push({
        type: 'tool-call', toolCallId: row.call_id || id, toolName: row.name, args: toolArgs(argsText), argsText,
        result: row.state === 'started' ? undefined : row.output ?? (detail ? '' : row.state), isError: row.state === 'failed',
        artifact: detail ? {summary: row.summary, state: row.state} : row.started_ms, providerExecuted: true,
        timing: {startedAt: row.started_ms, completedAt: row.completed_ms},
      })
      continue
    }
    if (row.kind !== 'tool') {
      content.push({type: 'data', name: statusPart, id, data: row})
      continue
    }
    const call = row.call_id
    if (call && detailed.has(call)) continue
    const started = row.state === 'started'
    const previous = !started && call ? pending.get(call) : undefined
    const first = previous != null ? content[previous] : undefined
    const from = first?.type === 'tool-call' ? first.timing?.startedAt : undefined
    if (call && started) pending.set(call, content.length)
    else if (call) pending.delete(call)
    const part: ThreadAssistantMessagePart = {
      type: 'tool-call', toolCallId: call || id, toolName: row.title ?? '', providerExecuted: true, args: {}, argsText: '{}',
      result: started ? undefined : row.state, isError: row.state === 'failed', artifact: row.at,
      timing: started ? {startedAt: row.at} : from != null ? {startedAt: from, completedAt: row.at} : undefined,
    }
    if (previous != null) content[previous] = part
    else content.push(part)
  }
  return content
}

const group = groupPartByType({data: ['group-activity'], 'tool-call': ['group-activity']})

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
    <ActivityGroup events={events} observed={data.observed_ms} compact={compact} tone={sessionState(agent.state).tone}>
      {compact && <><SessionState agent={agent} />{!!turn && <code>{tr('第 {0} 轮', turn)}</code>}</>}
      {summary && <span className="tool-latest">{summary}</span>}
    </ActivityGroup>
    {notice && <p className="execution-empty">{notice}</p>}
  </>
}

export function PersonalToolTrace({tools, live}: {tools: PersonalToolCall[]; live?: boolean}) {
  const running = live && tools.find(t => t.state === 'started')
  const issue = tools.find(t => t.state === 'failed' || t.state === 'stopped')
  const detail = running ? tr('正在调用 {0}', running.name) : issue ? toolLabel(issue.name, issue.state) : ''
  if (!tools.length) return null
  return <div className="execution-receipt personal-tool-trace">
    <ActivityGroup events={tools} compact toolsOnly tone={running ? 'active' : issue ? 'error' : 'done'}>
      {detail && <span>{detail}</span>}
    </ActivityGroup>
  </div>
}

// Scope read-only activity to a message in the existing assistant-ui runtime.
function ActivityGroup({events, tone, compact, toolsOnly, observed, children: summary}: {
  events: Activity[]; tone: ReturnType<typeof sessionState>['tone']; compact: boolean; toolsOnly?: boolean; observed?: number; children: ReactNode
}) {
  const id = useId()
  const message = useMemo<ThreadAssistantMessage>(() => ({
    id, role: 'assistant', createdAt: new Date(at(events[0])),
    content: herdrParts(events),
    status: tone === 'active' ? {type: 'running'} : tone === 'blocked' ? {type: 'requires-action', reason: 'interrupt'}
      : tone === 'error' ? {type: 'incomplete', reason: 'error'} : {type: 'complete', reason: 'unknown'},
    metadata: {unstable_state: null, unstable_annotations: [], unstable_data: [], steps: [], custom: {}},
  }), [id, events, tone])
  return <MessageProvider message={message} index={0}>
    <HerdrActivityParts compact={compact} toolsOnly={toolsOnly} observed={observed}>{summary}</HerdrActivityParts>
  </MessageProvider>
}

function ToolRow({tool, elapsed}: {tool: PersonalToolCall; elapsed?: number}) {
  const {name, state, summary, args, output, started_ms: started} = tool
  const status = state === 'failed' ? 'error' : state === 'started' ? 'running' : 'success'
  const command = /^(Bash|exec|exec_command|run_command|shell)$/i.test(name)
  return (
    <li className="tool-row" data-tone={state === 'failed' ? 'error' : state === 'started' ? 'active' : state === 'stopped' ? 'stopped' : 'done'}>
      <ToolCallCard
        name={name}
        summary={summary}
        icon={<Icon name={command ? 'terminal' : 'bolt'} />}
        status={status}
        args={args || undefined}
        result={state === 'failed' ? undefined : output}
        error={state === 'failed' ? (output || tr('{0} 调用失败', name)) : undefined}
        startedAt={started || undefined}
        duration={elapsed}
      />
    </li>
  )
}

export function HerdrActivityParts({compact = false, toolsOnly, children: summary, observed}: {
  compact?: boolean; toolsOnly?: boolean; children?: ReactNode; observed?: number
}) {
  const [open, setOpen] = useState(!compact)
  return <MessagePrimitive.GroupedParts groupBy={group} indicator="never">
      {({part, children}) => {
        switch (part.type) {
          case 'group-activity':
            return <div className="herdr-activity" data-compact={compact}>
              <button type="button" className="herdr-activity-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
                {summary}
                <span>{tr(toolsOnly ? '工具调用 {0} 次' : '{0} 条执行记录', part.indices.length)}</span>
                <Icon name={open ? 'down' : 'right'} />
              </button>
              {open && <ol className="execution-events" aria-label={tr('执行记录')}>{children}</ol>}
            </div>
          case 'data': return part.dataRendererUI
          case 'tool-call': {
            const timing = part.timing
            const ms = timing?.completedAt != null && timing.completedAt >= timing.startedAt ? timing.completedAt - timing.startedAt : undefined
            if (timing && part.artifact && typeof part.artifact === 'object') {
              const {summary, state} = part.artifact as Pick<PersonalToolCall, 'summary' | 'state'>
              const running = state === 'started' && observed && observed >= timing.startedAt ? observed - timing.startedAt : undefined
              return <ToolRow key={part.toolCallId} elapsed={ms ?? running} tool={{
                name: part.toolName, state, started_ms: timing.startedAt, summary, args: displayArgs(part),
                output: typeof part.result === 'string' ? part.result : undefined,
              }} />
            }
            const phase = part.isError ? 'failed' : part.result == null ? 'started' : part.result === 'stopped' ? 'stopped' : 'completed'
            return part.toolUI ?? <ActivityRow at={timing?.startedAt ?? Number(part.artifact)} label={toolLabel(part.toolName, phase)}
              tone={part.isError ? 'error' : phase === 'started' ? 'active' : 'done'} elapsed={ms} />
          }
          default: return null
        }
      }}
  </MessagePrimitive.GroupedParts>
}

// The phone uses the same paired assistant-ui calls, but a flat, command-first
// list. Keep status filtering and folding out of desktop receipts and reviews.
export function bareStatus(text?: string) {
  return !text || /^(idle|working|running|工作中|运行中|空闲)[. …]*$/i.test(text.trim())
}

function consoleToken(name: string) {
  const key = name.toLowerCase().split(/__|[.:]/).at(-1) || 'tool'
  if (/^(bash|exec|exec_command|shell|shell_command|run_command|run_shell_command)$/.test(key)) return '$'
  if (/web|fetch|url|browser/i.test(name)) return 'web'
  if (/grep|glob|find|search|list_dir/.test(key)) return '?'
  if (/task|agent|manage|update_steps|plan/.test(key)) return 'task'
  if (/patch|edit|replace|insert/.test(key)) return 'E'
  if (/write|create_file/.test(key)) return 'W'
  if (/read|view_file|open_file/.test(key)) return 'R'
  return key.slice(0, 4)
}

// Older readers also sent quoted field values and clipped JSON previews.
// Only unwrap string envelopes; leave normal shell quoting and escapes alone.
function unquote(text: string) {
  for (let i = 0; i < 2 && text.startsWith('"'); ++i) {
    const clipped = text.endsWith('…')
    try {
      const value = JSON.parse(clipped ? text.slice(0, -1) + '"' : text)
      if (typeof value !== 'string') break
      text = value + (clipped ? '…' : '')
    } catch { break }
  }
  return text
}

const commandKeys = ['CommandLine', 'cmd', 'command']
const pathKeys = ['Path', 'path', 'file_path', 'filePath', 'AbsolutePath', 'TargetFile']

function consoleInput(part: ToolPart, args: string | undefined) {
  let fields: Record<string, unknown> = {...part.args}
  let raw = ''
  if (args && fields.preview === args) {
    const text = unquote(args)
    const clipped = text.match(/^\{"(CommandLine|cmd|command)":(".*…)$/s)
    if (clipped) fields = {[clipped[1]]: clipped[2]}
    else if (text !== args) fields = toolArgs(text)
    if (fields.preview === text) {
      raw = text
      fields = {}
    }
  }
  const sections: {label: string; text: string; language?: string}[] = []
  function take(keys: string[]) {
    for (const key of keys) {
      let value = fields[key]
      if (Array.isArray(value) && value.length === 3 && /^(.+\/)?(zsh|bash|sh|fish)$/.test(value[0]) &&
        ['-c', '-lc'].includes(value[1])) value = value[2]
      if (typeof value !== 'string') continue
      delete fields[key]
      return unquote(value)
    }
    return ''
  }
  const command = take(commandKeys)
  const path = take(pathKeys)
  const description = take(['toolSummary'])
  if (command) sections.push({label:tr('命令'), text:command, language:'bash'})
  if (path) sections.push({label:'Path', text:path, language:'plaintext'})
  const extension = path.match(/\.([\w-]+)$/)?.[1]
  for (const key of ['Target', 'Replacement']) {
    const text = take([key])
    if (text) sections.push({label:key, text, language:extension})
  }
  if (raw) {
    const shell = consoleToken(part.toolName) === '$'
    const language = part.toolName === 'exec' ? 'javascript' : shell ? 'bash' : part.toolName === 'apply_patch' ? 'diff' : undefined
    sections.push({label:tr(shell ? '命令' : '参数'), text:raw, language})
  }
  if (Object.keys(fields).length) sections.push({label:tr('参数'), text:JSON.stringify(fields, null, 2), language:'json'})
  return {command, path, description, sections}
}

function consoleTool(part: ToolPart) {
  const detail = typeof part.artifact === 'object' ? part.artifact as Pick<PersonalToolCall, 'summary' | 'state'> : undefined
  const name = part.toolName || 'tool'
  const args = part.argsText.trim() === '{}' ? undefined : part.argsText
  // Bare hook results carry the phase ("completed", etc.), not output.
  const output = detail && typeof part.result === 'string' ? unquote(part.result) : undefined
  const token = consoleToken(name)
  const {command, path, description, sections} = consoleInput(part, args)
  let summary = command || unquote(detail?.summary?.trim() || '') || path || description
  if (!summary && args) {
    const value = ['pattern', 'query', 'Query', 'url'].map(key => part.args[key]).find(v => typeof v === 'string' && v)
    const {urls} = part.args
    summary = typeof value === 'string' ? value : Array.isArray(urls) ? urls.length + ' refs' : args
  }
  summary = summary.trim().split(/\r?\n/, 1)[0]
  if (summary.length > 160) summary = summary.slice(0, 159) + '…'
  const short = summary && ['R','W','E'].includes(token) && /^(?:[A-Z]:)?[/\\]/i.test(summary)
    ? summary.split(/[/\\]/).at(-1) : summary
  const started = part.timing?.startedAt ?? Number(part.artifact)
  const end = part.timing?.completedAt
  return {
    name, token, sections, output, summary: description || summary, short, started, end,
    copy: [command || args || summary, output].filter(Boolean).join('\n\n'),
    failed: part.isError, stopped: detail ? detail.state === 'stopped' : part.result === 'stopped',
    bare: !summary && !args && !output,
  }
}

export function consoleParts(events: PersonalExecutionEvent[], tools: PersonalToolCall[], active: boolean, provider?: string) {
  const parts: ThreadAssistantMessagePart[] = []
  let turn: number | undefined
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
    if (part.type === 'data') {
      const row: PersonalExecutionEvent = part.data
      if (row.kind === 'status') {
        if (row.turn && row.turn !== turn && row.state !== 'idle') {
          turn = row.turn
          running = undefined
          recent = ''
          parts.push({...part, name: 'console-turn'})
        }
        if (['working', 'running', 'idle'].includes(row.state) && !row.percent && bareStatus(row.title)) continue
      }
    }
    if (part.type === 'tool-call') {
      // agy can leave old batches open indefinitely. Only highlight the
      // newest running call in the current batch.
      const {token, short, started, name} = consoleTool(part)
      const command = token + ' ' + (short || name)
      if (provider === 'agy' && running?.started !== started) running = undefined
      if (active && part.result == null) running = {id: part.toolCallId, started, command}
      recent = command
    }
    parts.push(part)
  }
  return {parts, activeId: running?.id, latest: running?.command || recent}
}

function shortDuration(ms: number) {
  return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's'
}

function spanDuration(ms: number) {
  if (ms < 60000) return shortDuration(ms)
  const seconds = Math.floor(ms / 1000)
  return Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
}

function CopyTool({text}: {text: string}) {
  const [feedback, setFeedback] = useState<'已复制' | '复制失败'>()
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(undefined), 1800)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy(button: HTMLButtonElement) {
    try {
      try { await copyText(text) }
      catch {
        if (!button.isConnected) return
        // Phones on a plain HTTP LAN cannot use the Clipboard API. The
        // selection must be inside the active dialog, outside its inert siblings.
        const field = document.createElement('textarea')
        field.readOnly = true
        field.className = 'console-selection'
        field.value = text
        button.after(field)
        try {
          field.select()
          if (!document.execCommand('copy')) throw Error()
        } finally {
          field.remove()
          button.focus({preventScroll: true})
        }
      }
      setFeedback('已复制')
    } catch { setFeedback('复制失败') }
  }
  return <button type="button" className="console-copy" onClick={e => void copy(e.currentTarget)} aria-live="polite">
    <Icon name={feedback === '已复制' ? 'check' : 'copy'} />{tr(feedback ?? '复制')}
  </button>
}

function ConsoleToolRow({tool, active, terminal}: {
  tool: ReturnType<typeof consoleTool>; active: boolean; terminal: () => void
}) {
  const [mode, setMode] = useState<'closed' | 'watching' | 'open' | 'folding'>('closed')
  const open = mode === 'watching' || mode === 'open'
  useEffect(() => {
    const watching = mode === 'watching' && !active
    if (!watching && mode !== 'folding') return
    const timer = setTimeout(() => setMode(watching ? 'folding' : 'closed'), watching ? 180 : 210)
    return () => clearTimeout(timer)
  }, [mode, active])
  const id = useId()
  const {name, token, summary, sections, copy, output, failed, stopped, started, end} = tool
  const elapsed = end != null && end >= started ? shortDuration(end - started) : ''
  const error = failed && output?.trim().split(/\r?\n/, 1)[0]
  return <li className="console-call" data-tone={failed ? 'error' : active ? 'active' : 'done'}>
    <button type="button" className="console-toggle" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setMode(open ? 'closed' : active ? 'watching' : 'open')}>
      <span className="console-token" title={name}>{token}</span>
      <span className="console-summary">{(open ? summary : tool.short) || name}</span>
      <span className="console-duration">
        {failed && <span>{tr('失败')} </span>}{stopped && <span>{tr('已停止')} </span>}
        {active ? '…' : elapsed}
      </span>
      {error && !open && <span className="console-error">{error}</span>}
    </button>
    {mode !== 'closed' && <div className="console-tool-fold" inert={!open}>
      <div><div className="console-detail" id={id}>
      <div className="console-meta">
        <time title={new Date(started).toLocaleString()}>{activityTime(started)}</time>
        <code>{name}</code>
        {copy && <CopyTool text={copy} />}
      </div>
      {sections.map(({label, text, language}) => <div key={label}>
        <div>{label}</div><ConsoleCode text={text} language={language} />
      </div>)}
      {output && <><div>{tr(failed ? '错误' : '结果')}</div><ConsoleCode text={output} error={failed} /></>}
      {!sections.length && !output && <button className="console-terminal-link" type="button" onClick={terminal}>
        {tr('无详情记录 — 可切换到「终端」查看实时画面')} →
      </button>}
      </div></div>
    </div>}
  </li>
}

export function ConsoleActivity({parts, activeId, terminal}: {
  parts: readonly ThreadAssistantMessagePart[]; activeId?: string; terminal: () => void
}) {
  const rows: ReactNode[] = []
  for (let i = 0; i < parts.length; ++i) {
    const part = parts[i]
    if (part.type === 'data') {
      const row: PersonalExecutionEvent = part.data
      if (part.name === 'console-turn') {
        rows.push(<li key={'turn-' + row.turn} className="console-turn">turn {row.turn} · {activityTime(row.at).slice(0, 5)}</li>)
      } else {
        rows.push(<li key={part.id} className="console-event">
          {row.title ? <ConsoleMarkdown text={row.title} /> : eventLabel(row)}{!!row.percent && <code> {row.percent}%</code>}
        </li>)
      }
    }
    if (part.type !== 'tool-call') continue
    const tool = consoleTool(part)
    // Fold only matching bare calls within this message. Never obscure
    // failures, the active call, a turn boundary, or an intervening reply.
    if (tool.bare && !tool.failed && !tool.stopped && part.toolCallId !== activeId) {
      let end = tool.end ?? tool.started
      const start = i
      while (i + 1 < parts.length) {
        const next = parts[i + 1]
        if (next.type !== 'tool-call' || next.toolName !== part.toolName || next.toolCallId === activeId) break
        const call = consoleTool(next)
        if (!call.bare || call.failed || call.stopped) break
        end = Math.max(end, call.end ?? call.started)
        ++i
      }
      if (i > start) {
        rows.push(<li key={part.toolCallId}><button type="button" className="console-fold" onClick={terminal}>
          {i - start + 1} × {tool.name} · {spanDuration(end - tool.started)} · {tr('查看终端')} →
        </button></li>)
        continue
      }
    }
    rows.push(<ConsoleToolRow key={part.toolCallId} tool={tool} active={part.toolCallId === activeId} terminal={terminal} />)
  }
  return <ol className="console-activity" aria-label={tr('执行记录')}>{rows}</ol>
}
