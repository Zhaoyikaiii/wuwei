import {
  groupPartByType, makeAssistantDataUI, MessagePrimitive, MessageProvider,
  type ThreadAssistantMessage, type ThreadAssistantMessagePart,
} from '@assistant-ui/react'
import {useId, useMemo, useState, type ReactNode} from 'react'
import type {PersonalExecution, PersonalExecutionEvent, PersonalToolCall} from './api'
import {Icon} from './Icon'
import {tr} from './i18n'
import {SessionState, sessionState} from './PersonalSessions'

export function activityTime(ms: number) {
  return new Date(ms).toTimeString().slice(0, 8)
}

function toolLabel(name: string, state: string) {
  if (state === 'started') return tr('开始调用 {0}', name)
  if (state === 'failed') return tr('{0} 调用失败', name)
  if (state === 'stopped') return name + ' · ' + tr('已停止')
  return tr('{0} 调用完成', name)
}

// Use only current, structured host signals for the compact composer.
export function executionStep(data: PersonalExecution) {
  if (data.exit_code != null) return tr('退出码 {0}', data.exit_code)
  if (data.detail) return data.detail
  const last = data.events.at(-1)
  if (!last) return ''
  if (last.kind === 'permission' && sessionState(data.agent.state).tone === 'blocked') return last.title
  if (last.kind === 'tool' && ['working', 'error', 'live'].includes(data.agent.state)) {
    return toolLabel(last.title ?? '', last.state)
  }
  if (last.kind === 'status' && last.state === data.agent.state && last.turn === data.turn) return last.title
  return ''
}

function ActivityRow({at, label, tone, elapsed}: {at: number; label: string; tone: string; elapsed?: number}) {
  return <li data-tone={tone}>
    <time title={at ? new Date(at).toLocaleString() : undefined}>{at ? activityTime(at) : '—'}</time>
    <span title={label}>{label}</span>
    {elapsed != null && <code>{elapsed < 1000 ? elapsed + ' ms' : (elapsed / 1000).toFixed(1) + ' s'}</code>}
  </li>
}

const statusPart = 'herdr-activity'
export const HerdrActivityUI = makeAssistantDataUI<PersonalExecutionEvent>({
  name: statusPart,
  render: ({data: row}) => {
    const state = sessionState(row.state)
    const title = row.state === 'created' ? tr('已启动') : row.state === 'restarted' ? tr('已重启')
      : row.state === 'lost' ? tr('连接丢失') : tr(state.label)
    const label = [title, row.title, row.percent ? row.percent + '%' : ''].filter(Boolean).join(' · ')
    return <ActivityRow at={row.at} label={label} tone={state.tone} />
  },
})

type Activity = PersonalExecutionEvent | PersonalToolCall
function at(row: Activity) {
  return 'started_ms' in row ? row.started_ms : row.at
}

// Wuwei and Codex supply one record per call. Only Herdr events need
// pairing by id, since concurrent calls can finish out of order.
export function herdrParts(events: Activity[]) {
  const pending = new Map<string, number>()
  const content: ThreadAssistantMessagePart[] = []
  for (const [index, row] of events.entries()) {
    const id = at(row) + '-' + index
    if ('started_ms' in row) {
      content.push({
        type: 'tool-call', toolCallId: id, toolName: row.name, args: {}, argsText: '{}',
        result: row.state === 'started' ? undefined : row.state, isError: row.state === 'failed',
        timing: {startedAt: row.started_ms, completedAt: row.completed_ms},
      })
      continue
    }
    if (row.kind !== 'tool') {
      content.push({type: 'data', name: statusPart, id, data: row})
      continue
    }
    const call = row.call_id
    const started = row.state === 'started'
    const previous = !started && call ? pending.get(call) : undefined
    const first = previous != null ? content[previous] : undefined
    const from = first?.type === 'tool-call' ? first.timing?.startedAt : undefined
    if (call && started) pending.set(call, content.length)
    else if (call) pending.delete(call)
    const part: ThreadAssistantMessagePart = {
      type: 'tool-call', toolCallId: call || id, toolName: row.title ?? '', args: {}, argsText: '{}',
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
    // A local Codex session can supply tool records alongside status events.
    const rows = data.tools?.length ? [...data.events, ...data.tools].sort((a, b) => at(a) - at(b)) : data.events
    return since == null ? rows : rows.filter(row => at(row) >= since)
  }, [data.events, data.tools, since])
  if (!events.length) return compact ? <span className="execution-current">{tr('会话状态')}<SessionState agent={agent} /></span> : null
  return <ActivityGroup events={events} compact={compact} tone={sessionState(agent.state).tone}>
    {compact && <><SessionState agent={agent} />{!!turn && <code>{tr('第 {0} 轮', turn)}</code>}</>}
  </ActivityGroup>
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
// No tool arguments or outputs are required to render a lifecycle.
function ActivityGroup({events, tone, compact, toolsOnly, children: summary}: {
  events: Activity[]; tone: ReturnType<typeof sessionState>['tone']; compact: boolean; toolsOnly?: boolean; children: ReactNode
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
    <HerdrActivityParts compact={compact} toolsOnly={toolsOnly}>{summary}</HerdrActivityParts>
  </MessageProvider>
}

export function HerdrActivityParts({compact = false, toolsOnly, children: summary}: {
  compact?: boolean; toolsOnly?: boolean; children?: ReactNode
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
            const phase = part.isError ? 'failed' : part.result == null ? 'started' : part.result === 'stopped' ? 'stopped' : 'completed'
            return part.toolUI ?? <ActivityRow at={timing?.startedAt ?? Number(part.artifact)} label={toolLabel(part.toolName, phase)}
              tone={part.isError ? 'error' : phase === 'started' ? 'active' : 'done'} elapsed={ms} />
          }
          default: return null
        }
      }}
  </MessagePrimitive.GroupedParts>
}
