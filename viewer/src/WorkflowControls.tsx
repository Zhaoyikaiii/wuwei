import {useQuery, useQueryClient} from '@tanstack/react-query'
import {useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react'
import {errorText, workflowApi} from './api'
import {Icon} from './Icon'
import {tr} from './i18n.ts'
import type {ScheduledJob, WorkflowRecord, WorkflowView} from './mygo'
import {DecisionInbox, type Decision} from './ui/DecisionInbox'
import {liveRun, parseApprovalPrompt, setScheduleEnabled} from './workflows'
import {useDesk} from './desk'
import {approvalKey, matchesWorkflowPrompt} from './workflowApprovals'

// A keyed vault switch unmounts the old owner. Invalidate its callbacks during
// commit, including requests that finish after switching away and back.
export function useWorkflowRoot(root: string) {
  const rootRef = useRef<string | null>(root)
  useLayoutEffect(() => {
    rootRef.current = root
    return () => { rootRef.current = null }
  }, [root])
  return rootRef
}

// The workspace keeps the inbox, command palette and designer on the same
// server snapshot. Unsaved changes in the designer stay local.
export function useWorkflowSnapshot(root: string, monitor?: 'open' | 'closed') {
  const client = useQueryClient()
  const {data: view, error, refetch} = useQuery({
    queryKey: ['workflows', root],
    queryFn: ({signal}) => workflowApi.load(root, signal),
    enabled: !!root, retry: false,
    gcTime: 0,
    refetchInterval: monitor ? query => {
      if (query.state.data?.recent?.some(liveRun)) return 2000
      return monitor === 'open' || query.state.error ? 4000 : 12000
    } : false,
  })
  const refresh = useCallback(async (afterMutation = false) => {
    if (root) await refetch({cancelRefetch: afterMutation})
  }, [root, refetch])

  function setView(next: WorkflowView) {
    const queryKey = ['workflows', root]
    void client.cancelQueries({queryKey})
    client.setQueryData(queryKey, next)
  }
  return {view, setView, refresh, loadError: error ? errorText(error) : ''}
}

export function useWorkflowApprovalRecords(source: 'menu' | 'designer', records?: WorkflowRecord[]) {
  const {approvals} = useDesk()
  useLayoutEffect(() => { approvals.observe(source, records) }, [approvals, source, records])
  // Replacing a snapshot must not briefly unregister every pending prompt.
  useLayoutEffect(() => () => approvals.observe(source, []), [approvals, source])
}

export function WorkflowDecisions({records, onSent}: {records: WorkflowRecord[]; onSent?: () => void}) {
  const {approvals, root} = useDesk()
  const rootRef = useWorkflowRoot(root)
  useSyncExternalStore(approvals.subscribe, approvals.revision)
  const requests = new Map<string, {terminal: string; signature: string; record: WorkflowRecord}>()
  const decisions: Decision[] = []
  for (const record of records) {
    if (record.status !== 'blocked' || record.finished_at || !record.terminal) continue
    const {terminal} = record
    const info = parseApprovalPrompt(record.output)
    const key = approvalKey(terminal, info.signature)
    const id = JSON.stringify([record.causation_id, record.id, key, approvals.instance(key)])
    if (requests.has(id)) continue
    requests.set(id, {terminal, signature: info.signature, record})
    const verified = !!record.id && !!record.output?.trim()
    decisions.push({
      id, title: [record.workflow_id, info.title, info.selected].filter(Boolean).join(' · '),
      disabled: !verified,
      detail: [info.subject || record.target || terminal, verified ? info.question : tr('授权请求尚未核实，请刷新后重试。')].filter(Boolean).join('\n'),
      risk: info.kind === 'permission' ? undefined : 'high', receipt: approvals.receipt(key),
    })
  }
  return <DecisionInbox decisions={decisions} onDecide={async ({id}, approved) => {
    const request = requests.get(id)
    if (!request || !root || rootRef.current !== root) return false
    // A workflow terminal may have moved on since the last poll.
    const current = await workflowApi.load(root, AbortSignal.timeout(8000))
    if (rootRef.current !== root || !matchesWorkflowPrompt(request.record, current.recent)) return false
    const ok = await approvals.submit(request.terminal, request.signature, approved ? 'approve' : 'reject')
    if (ok) onSent?.()
    return ok
  }}/>
}

export function WorkflowScheduleButton({root, view, job, disabled, dirty, onSaved, onError}: {
  root: string
  view: WorkflowView
  job: ScheduledJob
  disabled?: boolean
  dirty?: boolean
  onSaved: (view: WorkflowView) => void
  onError: (error: string) => void
}) {
  const rootRef = useWorkflowRoot(root)
  const [saving, setSaving] = useState(false)
  const label = job.enabled ? tr('暂停计划') : tr('启动计划')
  const hint = job.enabled ? tr('暂停自动触发，当前执行会继续') : tr('按计划自动触发')
  async function toggle() {
    const targetRoot = root
    if (!targetRoot || rootRef.current !== targetRoot || disabled || dirty || saving) return
    setSaving(true)
    onError('')
    try {
      const yaml = setScheduleEnabled(view.yaml, job.workflow_id, !job.enabled)
      const result = await workflowApi.save({root: targetRoot, expected_hash: view.content_hash, yaml})
      if (rootRef.current === targetRoot) onSaved(result)
    } catch (e) {
      if (rootRef.current === targetRoot) onError(errorText(e))
    } finally {
      if (rootRef.current === targetRoot) setSaving(false)
    }
  }
  return <button type="button" className="plain-button wf-sched-run wf-schedule-toggle"
    disabled={disabled || dirty || saving} title={dirty ? tr('请先保存工作流再切换计划') : label + ' · ' + hint}
    aria-label={label}
    onClick={() => void toggle()}>
    <Icon name={job.enabled ? 'clockPause' : 'clockStart'} /><span>{label}</span>
  </button>
}

export function WorkflowPauseButton({root, record, onSaved, onError, fallback = null}: {
  root: string
  record: WorkflowRecord
  fallback?: ReactNode
  onSaved: (view: WorkflowView) => void
  onError: (error: string) => void
}) {
  const rootRef = useWorkflowRoot(root)
  const [busy, setBusy] = useState(false)
  const paused = record.status === 'paused'
  const label = paused ? tr('继续执行') : tr('暂停执行')
  async function toggle() {
    const targetRoot = root
    if (!targetRoot || rootRef.current !== targetRoot || !record.id || busy) return
    setBusy(true)
    onError('')
    try {
      const result = await workflowApi.setPaused({
        root: targetRoot, workflow_id: record.workflow_id, causation_id: record.causation_id,
        record_id: record.id, paused: !paused,
      })
      if (rootRef.current === targetRoot) onSaved(result)
    } catch (e) {
      if (rootRef.current === targetRoot) onError(errorText(e))
    } finally {
      if (rootRef.current === targetRoot) setBusy(false)
    }
  }
  if (!record.terminal || !record.id || !record.causation_id || record.finished_at || (!paused && record.status !== 'running')) return fallback
  return <button type="button" className="plain-button wf-sched-run wf-execution-toggle"
    disabled={busy} title={label + ' · ' + tr('只影响本次执行')} aria-label={label} onClick={() => void toggle()}>
    <Icon name={paused ? 'play' : 'pause'} /><span>{label}</span>
  </button>
}
