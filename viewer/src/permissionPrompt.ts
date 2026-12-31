import {permissionSnapshot, type inboxSnapshot, type PersonalExecution, type PersonalToolCall} from './api.ts'

function body(text?: string) {
  const value = text?.trim() || ''
  if (/•••|\[redacted\]/i.test(value) || /^(?:\[\s*!\s*\]\s*)?action required\s*\|/i.test(value)) return ''
  return /^(?:等待授权|需要授权|待批准|等待审批|permission|approval required|action required|waiting for approval|exec|wait|\{\}|null)[. …]*$/i.test(value) ? '' : value
}

function objectArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* Codex exec can be a JavaScript wrapper. Never run it. */ }
  return {}
}

function toolRequest(call: PersonalToolCall) {
  const raw = call.args?.trim() || ''
  const args = objectArgs(raw)
  const reasons = call.name === 'exec' && !Object.keys(args).length
    ? [...raw.matchAll(/(?:^|[{,])\s*["']?justification["']?\s*:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)] : []
  if (reasons.length > 1) return ''
  const reason = body(typeof args.justification === 'string' ? args.justification : reasons[0]?.[2])
  if (reason && !reason.endsWith('…')) return reason
  if (raw && !body(raw)) return ''
  const command = [args.cmd, args.command].find((v): v is string => typeof v === 'string' && !!body(v))
  const text = command?.trim() || body(raw) || body(call.summary)
  if (!text || text === call.name || text.endsWith('…') || text.includes('…"')) return ''
  return call.name + ' · ' + text
}

// A wait can still refer to a yielded exec. Only follow an explicit cell
// reference back to its own call, never the last completed tool in the feed.
function pendingTool(data: PersonalExecution) {
  if (data.tools_issue) return
  const start = data.events.filter(e => e.kind === 'status' && e.turn === data.turn && e.state === 'working').at(-1)?.at ?? data.created_ms ?? 0
  const calls = data.tools?.filter(t => t.started_ms >= start) ?? []
  const pending = calls.filter(t => t.state === 'started')
  if (pending.length !== 1) return
  const call = pending[0]
  if (call.name !== 'wait') return call
  const id = objectArgs(call.args || '').cell_id
  if (typeof id !== 'string' || !id) return
  const matches = calls.filter(t => t.name === 'exec' && t.state === 'completed' && t.started_ms <= call.started_ms &&
    t.output?.match(/^Script running with cell ID\s+(\S+)/)?.[1] === id)
  return matches.length === 1 ? matches[0] : undefined
}

// The host can emit the actual request separately, immediately after the
// matching status change. Never search back through previous prompts.
function permissionEvent(data: PersonalExecution) {
  const last = data.events.at(-1)
  const status = data.events.at(-2)
  if (data.events_unavailable || last?.kind !== 'permission' || status?.kind !== 'status' ||
      status.state !== 'permission' || status.turn !== data.turn || !data.turn ||
      (last.turn != null && last.turn !== data.turn)) return ''
  const title = body(last.title)
  if (title === data.agent.title || /^[a-z_][\w.:-]*$/i.test(title)) return ''
  return title
}

// Matching session identity alone cannot tell the user what they are approving.
export function reviewPermission(snapshot: ReturnType<typeof inboxSnapshot>, data?: PersonalExecution) {
  const match = data?.agent.id && data.agent.id !== snapshot?.terminal ? undefined : permissionSnapshot(snapshot, data)
  const request = body(snapshot?.instance.message)
  let prompt = ''
  if (match && data) {
    prompt = request && request !== data.agent.title?.trim() ? request : permissionEvent(data)
  }
  const tool = !prompt && match && data ? pendingTool(data) : undefined
  if (tool) prompt = toolRequest(tool)
  const missing = !prompt && (!request || request === data?.agent.title?.trim() || !body(data?.detail))
  return {prompt, verified: prompt ? match : undefined, missing, toolId: tool?.call_id}
}
