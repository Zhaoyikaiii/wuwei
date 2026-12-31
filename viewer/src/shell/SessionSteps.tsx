import {useEffect, useState} from 'react'
import {displayIdentity} from '../agentLabels'
import type {PersonalToolCall} from '../api'
import {tr} from '../i18n'
import {consoleTool} from '../ToolCallRow'

export type StepStatus = 'done' | 'in_progress' | 'pending' | 'failed' | 'skipped'

export interface SessionStep {
  title: string
  status: StepStatus
}

export interface SessionPlanState {
  steps: SessionStep[]
  done: number
  active?: SessionStep
  failed?: SessionStep
}

const STEP_TOOL = /(?:^|[.:_])(?:update_steps|update_plan|todowrite)$/i

function parseMaybeJson(value: unknown): unknown {
  let cur = value
  for (let i = 0; i < 2 && typeof cur === 'string'; i++) {
    const trimmed = cur.trim()
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{') && !trimmed.startsWith('"')) break
    try { cur = JSON.parse(trimmed) } catch { break }
  }
  return cur
}

function normalizeStatus(raw: unknown): StepStatus {
  const s = String(raw || '').toLowerCase()
  if (s === 'done' || s === 'completed') return 'done'
  if (s === 'in_progress' || s === 'running' || s === 'active') return 'in_progress'
  if (s === 'failed' || s === 'error') return 'failed'
  if (s === 'skipped' || s === 'cancelled' || s === 'canceled') return 'skipped'
  return 'pending'
}

export function extractStepsFromArgs(raw?: string): SessionStep[] {
  const args = parseMaybeJson(raw)
  if (!args || typeof args !== 'object' || Array.isArray(args)) return []
  const record = args as Record<string, unknown>
  const list = parseMaybeJson(record.steps ?? record.plan ?? record.todos)
  if (!Array.isArray(list)) return []
  const steps: SessionStep[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const title = String(row.title ?? row.step ?? row.content ?? '').trim()
    if (!title) continue
    steps.push({title, status: normalizeStatus(row.status)})
  }
  return steps
}

export function extractSessionPlan(tools?: PersonalToolCall[]): SessionPlanState | null {
  if (!tools?.length) return null
  for (let i = tools.length - 1; i >= 0; i--) {
    const tool = tools[i]
    if (!STEP_TOOL.test(tool.name || '')) continue
    const steps = extractStepsFromArgs(tool.args)
    if (!steps.length) continue
    const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length
    const active = steps.find(s => s.status === 'in_progress')
    const failed = steps.find(s => s.status === 'failed')
    return {steps, done, active, failed}
  }
  return null
}

export function formatStepToolSummary(raw?: string) {
  const steps = extractStepsFromArgs(raw)
  if (!steps.length) return ''
  const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length
  const active = steps.find(s => s.status === 'in_progress')
  const failed = steps.find(s => s.status === 'failed')
  const focus = active?.title || failed?.title
  return focus ? `${done}/${steps.length} · ${focus}` : `${done}/${steps.length} · ${tr('全部完成')}`
}

function stepMark(status: StepStatus) {
  if (status === 'done') return '✓'
  if (status === 'failed') return '×'
  if (status === 'skipped') return '–'
  return '○'
}

export interface RunningBackgroundTask {
  id: string
  startedMs: number
  label: string
  isBackground: boolean
}

export function extractRunningTasks(
  tools?: PersonalToolCall[],
  live?: boolean,
  provider?: string,
  activeTurnStartMs?: number,
): RunningBackgroundTask[] {
  if (!live || !tools?.length) return []
  const isAgy = (provider || '').toLowerCase() === 'agy'
  const latestBatchMs = tools.reduce((max, t) => Math.max(max, t.started_ms || 0), 0)
  const items: RunningBackgroundTask[] = []
  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i]
    if (tool.state !== 'started') continue
    const isBackground = /background task with task id:/i.test(tool.output || '')
    const parsed = consoleTool(tool)
    if (!isBackground && parsed.token !== '$') continue
    if (isAgy) {
      // agy can leave older tool calls in "started" across turns when hostd hasn't synced SYSTEM_MESSAGE.
      if (!isBackground && tool.started_ms < latestBatchMs) continue
      if (activeTurnStartMs && tool.started_ms < activeTurnStartMs) continue
    }
    const label = parsed.summary || parsed.activity || tool.name
    items.push({
      id: tool.call_id || `${tool.started_ms}-${i}`,
      startedMs: tool.started_ms,
      label: displayIdentity(label),
      isBackground,
    })
  }
  return items.slice(-6)
}

function taskClock(ms: number) {
  return ms ? new Date(ms).toTimeString().slice(0, 8) : '--:--:--'
}

function TaskElapsed({startedMs}: {startedMs: number}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])
  if (!startedMs || now < startedMs) return null
  const secs = (now - startedMs) / 1000
  return <span className="si-bg-elapsed ui-meta">{secs < 60 ? secs.toFixed(1) + 's' : Math.floor(secs / 60) + 'm ' + Math.floor(secs % 60) + 's'}</span>
}

export function SessionBackgroundTasks({tasks, onInspect}: {tasks: RunningBackgroundTask[]; onInspect?: () => void}) {
  if (!tasks.length) return null
  return <ul className="si-bg-tasks" aria-label={tr('后台任务')}>
    <style href="wuwei-session-steps" precedence="default">{styles}</style>
    {tasks.map(task => (
      <li key={task.id} className="si-bg-task">
        {onInspect ? <button type="button" className="si-bg-row" onClick={onInspect}>
          <i className="agent-running si-step-dot" aria-hidden="true"/>
          <span className="si-bg-body">
            <span className="si-bg-label">{task.label}</span>
            <span className="si-bg-meta ui-meta">
              <time>{taskClock(task.startedMs)}</time>
              <span className="si-bg-state">{tr('运行中')}</span>
              <TaskElapsed startedMs={task.startedMs}/>
            </span>
          </span>
        </button> : <div className="si-bg-row">
          <i className="agent-running si-step-dot" aria-hidden="true"/>
          <span className="si-bg-body">
            <span className="si-bg-label">{task.label}</span>
            <span className="si-bg-meta ui-meta">
              <time>{taskClock(task.startedMs)}</time>
              <span className="si-bg-state">{tr('运行中')}</span>
              <TaskElapsed startedMs={task.startedMs}/>
            </span>
          </span>
        </div>}
      </li>
    ))}
  </ul>
}

export function SessionSteps({plan, live}: {plan: SessionPlanState; live?: boolean}) {
  const hasOpen = !!plan.active || !!plan.failed
  const [manual, setManual] = useState<boolean>()
  const open = manual ?? hasOpen
  const headline = plan.active?.title || plan.failed?.title || tr('全部完成')

  return <section className="si-steps" aria-label={tr('步骤进度')}>
    <style href="wuwei-session-steps" precedence="default">{styles}</style>
    <button type="button" className="si-steps-head" aria-expanded={open} onClick={() => setManual(!open)}>
      <span className="si-steps-count ui-meta">{plan.done}/{plan.steps.length}</span>
      <span className="si-steps-current">{headline}</span>
      <span className="si-steps-toggle ui-meta">{open ? tr('收起') : tr('展开')}</span>
    </button>
    {open && <ol className="si-steps-list">
      {plan.steps.map((step, i) => (
        <li key={i} className="si-step-row" data-status={step.status}>
          {step.status === 'in_progress' && live
            ? <i className="agent-running si-step-dot" aria-hidden="true"/>
            : <span className="si-step-mark ui-meta" aria-hidden="true">{stepMark(step.status)}</span>}
          <span className="si-step-title">{step.title}</span>
          {step.status === 'in_progress' && <span className="si-step-state ui-meta">{tr('进行中')}</span>}
          {step.status === 'failed' && <span className="si-step-state ui-meta">{tr('失败')}</span>}
        </li>
      ))}
    </ol>}
  </section>
}

const styles = `
.si-steps { display:flex; flex-direction:column; gap:4px; border-inline-start:2px solid var(--ui-si-rail); padding-inline-start:12px; min-width:0 }
.si-steps-head { display:flex; align-items:flex-start; gap:8px; width:100%; min-height:28px; padding:2px 4px; margin-inline-start:-4px; border-radius:var(--aui-radius-sm); text-align:left; color:var(--aui-ink) }
.si-steps-head:hover { background:var(--aui-row-hover) }
.si-steps-count { flex:none; font-weight:500; font-variant-numeric:tabular-nums; color:var(--aui-nav); line-height:1.4 }
.si-steps-current { flex:1; min-width:0; font-size:var(--aui-text-xs); font-weight:500; color:var(--aui-ink); line-height:1.4; white-space:normal; overflow-wrap:anywhere }
.si-steps-toggle { flex:none; color:var(--aui-muted); line-height:1.4 }
.si-steps-list { list-style:none; margin:0; padding:2px 0 4px; display:flex; flex-direction:column; gap:5px }
.si-step-row { display:flex; align-items:flex-start; gap:8px; min-height:22px; font-size:var(--aui-text-xs); color:var(--aui-muted); min-width:0; line-height:1.4 }
.si-step-row[data-status=in_progress] { color:var(--aui-ink); font-weight:500 }
.si-step-row[data-status=failed] { color:var(--aui-danger) }
.si-step-row[data-status=skipped] .si-step-title { text-decoration:line-through }
.si-step-mark { width:14px; text-align:center; flex:none; color:var(--aui-muted) }
.si-step-row[data-status=done] .si-step-mark { color:var(--aui-success) }
.si-step-row[data-status=failed] .si-step-mark { color:var(--aui-danger) }
.si-step-dot { flex:none; margin:5px 3px 0 }
.si-step-title { flex:1; min-width:0; white-space:normal; overflow-wrap:anywhere }
.si-step-state { flex:none; color:var(--aui-muted) }
.si-step-row[data-status=failed] .si-step-state { color:var(--aui-danger) }
.si-bg-tasks { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px; min-width:0 }
.si-bg-task { min-width:0 }
.si-bg-row { display:flex; align-items:flex-start; gap:8px; width:100%; min-height:28px; padding:4px 6px; margin-inline:-6px; border-radius:var(--aui-radius-sm); text-align:left; font-size:var(--aui-text-xs); color:var(--aui-ink) }
button.si-bg-row:hover { background:var(--aui-row-hover) }
.si-bg-body { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px }
.si-bg-label { font:var(--aui-text-xs)/1.4 var(--font-mono); color:var(--aui-nav); white-space:normal; overflow-wrap:anywhere }
.si-bg-meta { display:flex; flex-wrap:wrap; align-items:center; gap:8px; color:var(--aui-muted) }
.si-bg-meta time { flex:none; font-variant-numeric:tabular-nums }
.si-bg-state { flex:none; color:var(--aui-warning) }
.si-bg-elapsed { flex:none; font:12px/1.4 var(--font-mono); font-variant-numeric:tabular-nums; color:var(--aui-muted) }
`
