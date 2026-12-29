import {inboxKey, type InboxRow} from '../inboxModel.ts'
import {displayIdentity, isLiveTerminal} from '../agentLabels.ts'
import {tr} from '../i18n.ts'
import type {HerdrInboxItem, HerdrTerminal, WorkflowRecord, WorkflowView} from '../mygo.ts'
import {liveRun, liveWorkflowRuns} from '../workflows.ts'

export function sessionBadge(row: InboxRow): {tone: 'warning' | 'danger' | 'info' | 'success' | 'neutral'; label: string; live: boolean} {
  if (row.exit_code === 0 || row.status === 'finished' && row.exit_code == null)
    return {tone: 'success', label: tr('已完成'), live: false}
  if (!isLiveTerminal(row.terminal) || row.exit_code != null) {
    const code = row.exit_code
    return {
      tone: 'neutral',
      label: code ? `${tr('已退出')} (${code})` : tr('已退出'),
      live: false,
    }
  }
  if (row.status === 'unknown') return {tone: 'neutral', label: tr('状态未知'), live: false}
  if (row.status === 'blocked') return {tone: 'warning', label: tr('待确认'), live: false}
  if (row.status === 'error') return {tone: 'danger', label: tr('异常'), live: false}
  if (row.status === 'working') return {tone: 'info', label: tr('运行中'), live: true}
  if (row.status === 'done') return {tone: 'success', label: tr('已完成'), live: false}
  return {tone: 'neutral', label: tr('空闲'), live: false}
}

export {agentKey} from '../inboxModel.ts'

export function groupSession(rows: HerdrInboxItem[], terminal: HerdrTerminal) {
  const key = inboxKey(terminal)
  return rows.find(row => row.current_vault && inboxKey(row.terminal) === key)
}

// A single trigger can launch more than one workflow.
function runKey(r: WorkflowRecord) {
  return JSON.stringify([r.workflow_id, r.causation_id || r.id || r.time])
}

export function workflowFeed(view?: WorkflowView) {
  const records = view?.recent ?? []
  const live = liveWorkflowRuns(records)
  const names = new Map(view?.workflows?.map(flow => [flow.id, flow.name]))
  const title = (record: WorkflowRecord) => displayIdentity(names.get(record.workflow_id) || record.workflow_id)
  const failures = new Map<string, WorkflowRecord>()
  const inProgress = new Set(live.map(runKey))
  for (const record of records) {
    if (record.status !== 'failed' || record.acknowledged) continue
    const key = runKey(record)
    if (!inProgress.has(key) && (failures.get(key)?.time ?? '') <= record.time) failures.set(key, record)
  }
  const blocked = live.filter(r => r.status === 'blocked')
  const running = live.filter(r => r.status === 'running')
  const failed = [...failures.values()].sort((a,b) => b.time.localeCompare(a.time))
  const first = blocked[0] ?? failed[0] ?? live[0]
  const attention = blocked.length + failed.length
  const status = (r: WorkflowRecord) => r.status === 'blocked' ? tr('待审批') : r.status === 'failed' ? tr('失败')
    : r.status === 'paused' ? tr('已暂停') : tr('运行中')
  const summary = [attention && tr('{0} 待处理', attention), running.length && tr('{0} 运行中', running.length),
    !attention && !running.length && live.length && tr('已暂停')].filter(Boolean).join(' · ')

  // A step can have its own terminal, even when another step leads the same run.
  const byTerminal = new Map<string, WorkflowRecord>()
  for (const record of records) {
    if (!record.terminal || !liveRun(record)) continue
    const previous = byTerminal.get(record.terminal)
    if (previous) {
      if (previous.status === 'blocked' && record.status !== 'blocked') continue
      if ((previous.status === 'blocked') === (record.status === 'blocked') && record.time < previous.time) continue
    }
    byTerminal.set(record.terminal, record)
  }
  function forSession(row: HerdrInboxItem) {
    if (row.terminal.vault && !row.current_vault) return
    const record = byTerminal.get(row.terminal.address)
    if (!record || row.exit_code != null || (row.terminal.state && row.terminal.state !== 'live')) return
    return record
  }
  return {first, status, title, summary, attention, forSession}
}
export type WorkflowFeed = ReturnType<typeof workflowFeed>
export type OpenRun = (record?: WorkflowRecord) => void
