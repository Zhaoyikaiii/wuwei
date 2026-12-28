import type {WorkflowRecord} from './mygo'
import {parseApprovalPrompt} from './workflows.ts'

type Decision = 'approve' | 'reject'
type Source = 'menu' | 'designer'

export const approvalKey = (terminal: string, signature: string) => JSON.stringify([terminal, signature])

export function matchesWorkflowPrompt(request: WorkflowRecord, records?: WorkflowRecord[]) {
  if (!request.id || !request.terminal || !request.output?.trim() || request.status !== 'blocked' || request.finished_at) return false
  const current = records?.find(r => r.id === request.id && r.workflow_id === request.workflow_id &&
    r.causation_id === request.causation_id && r.terminal === request.terminal)
  return current?.status === 'blocked' && !current.finished_at &&
    parseApprovalPrompt(current.output).signature === parseApprovalPrompt(request.output).signature
}

// The inbox and the designer poll independently. Keep
// each decision until neither view can still submit the old prompt.
export function createWorkflowApprovals(sendKeys: (terminal: string, keys: string[]) => Promise<void>) {
  const visible = new Map<Source, Set<string>>()
  const decisions = new Map<string, {state: Decision | 'sent'; receipt?: {approved: boolean; at: number}}>()
  const instances = new Map<string, number>()
  let revision = 0
  const listeners = new Set<() => void>()
  const notify = () => { revision++; listeners.forEach(listener => listener()) }
  const active = (key: string) => visible.get('menu')?.has(key) || visible.get('designer')?.has(key)

  return {
    observe(source: Source, records: WorkflowRecord[] = []) {
      const keys = new Set<string>()
      for (const r of records) {
        if (r.status === 'blocked' && r.terminal && !r.finished_at) {
          keys.add(approvalKey(r.terminal, parseApprovalPrompt(r.output).signature))
        }
      }
      const previous = visible.get(source)
      visible.set(source, keys)
      const before = decisions.size
      // The first render precedes observe(). Change identity only when both
      // views have retired a prompt and the same signature may be reused.
      for (const key of previous ?? []) if (!active(key)) {
        instances.set(key, (instances.get(key) ?? 0) + 1)
      }
      for (const key of decisions.keys()) if (!active(key)) decisions.delete(key)
      if (decisions.size !== before) notify()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    revision: () => revision,
    instance: (key: string) => instances.get(key) ?? 0,
    receipt: (key: string) => decisions.get(key)?.receipt,
    state: (key: string) => decisions.get(key)?.state,
    async submit(terminal: string, signature: string, kind: Decision) {
      const key = approvalKey(terminal, signature)
      if (signature === 'empty' || !active(key) || decisions.has(key)) return false
      // Claim synchronously, before another button or a second click can send.
      const pending = {state: kind}
      decisions.set(key, pending)
      notify()
      try {
        await sendKeys(terminal, [kind === 'approve' ? 'enter' : 'esc'])
      } catch {
        if (decisions.get(key) === pending) decisions.delete(key)
        notify()
        return false
      }
      if (decisions.get(key) !== pending) return false
      decisions.set(key, {state: 'sent', receipt:{approved:kind === 'approve', at:Date.now()}})
      notify()
      return true
    },
  }
}
