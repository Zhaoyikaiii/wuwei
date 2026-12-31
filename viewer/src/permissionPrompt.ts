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

export function permissionTool(call: PersonalToolCall) {
  const raw = call.args?.trim() || ''
  const args = objectArgs(raw)
  const reasons = call.name === 'exec' && !Object.keys(args).length
    ? [...raw.matchAll(/(?:^|[{,])\s*["']?justification["']?\s*:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)] : []
  if (reasons.length > 1) return
  const reason = body(typeof args.justification === 'string' ? args.justification : reasons[0]?.[2])
  const command = [args.cmd, args.command].find((v): v is string => typeof v === 'string' && !!body(v))
  if (reason && !reason.endsWith('…')) {
    // Show the supplied input alongside a human explanation. Keep wrappers
    // intact rather than evaluating code or guessing a variable's value.
    const input = body(raw) && (command || (Object.keys(args).length === 1 && args.justification ? '' : raw))
    return {prompt: reason, input, reason}
  }
  if (raw && !body(raw)) return
  const text = command?.trim() || body(raw) || body(call.summary)
  if (!text || text === call.name || text.endsWith('…') || text.includes('…"')) return
  return {prompt: call.name + ' · ' + text, input: text}
}

// A wait can still refer to a yielded exec. Only follow an explicit cell
// reference back to its own call, never the last completed tool in the feed.
function pendingTool(data: PersonalExecution) {
  if (data.tools_issue || !data.tools?.length) return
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
  const tool = match && data ? pendingTool(data) : undefined
  const candidate = tool && permissionTool(tool)
  const requestTool = !prompt || candidate?.prompt === prompt ? candidate : undefined
  prompt ||= requestTool?.prompt || ''
  const input = requestTool?.input && !prompt.includes(requestTool.input) ? requestTool.input : undefined
  const missing = !prompt && (!request || request === data?.agent.title?.trim() || !body(data?.detail))
  return {prompt, verified: prompt ? match : undefined, missing, toolId: requestTool ? tool?.call_id : undefined, input}
}

export type ApprovalRecord = {
  at: number; turn?: number; prompt: string; input?: string; approved?: boolean; toolId?: string
}

// A finished tool (including a Codex wait) says nothing about whether anyone
// approved it. Only an explicit request or a successfully sent reply belongs here.
export function approvalHistory(data: PersonalExecution | undefined, sent: ApprovalRecord[], current: string) {
  const rows = [...sent]
  if (!data) return rows
  const events = data.approval_requests ?? data.events
  const unmatched = new Set(sent)
  const pending = data.agent.state === 'permission' ? pendingTool(data) : undefined
  for (const event of [...events].reverse()) {
    if (event.kind !== 'permission' && !(event.kind === 'status' && event.state === 'permission')) continue
    const prompt = body(event.title)
    if (!prompt || prompt === data.agent.title || /^[a-z_][\w.:-]*$/i.test(prompt) ||
        (prompt === current && (!event.turn || event.turn === data.turn))) continue
    const receipt = sent.find(row => unmatched.has(row) && row.prompt === prompt && row.at >= event.at &&
      (!event.turn || row.turn === event.turn))
    if (receipt) { unmatched.delete(receipt); continue }
    if (rows.some(row => row.at === event.at && row.prompt === prompt)) continue
    rows.push({at:event.at, turn:event.turn, prompt})
  }
  if (!data.tools_issue) for (const tool of data.tools ?? []) {
    if (tool === pending || tool.state === 'started' || !tool.args || !['exec','exec_command'].includes(tool.name)) continue
    const args = objectArgs(tool.args)
    const escalated = args.sandbox_permissions === 'require_escalated' || (tool.name === 'exec' && !Object.keys(args).length &&
      /[{,]\s*["']?sandbox_permissions["']?\s*:\s*["']require_escalated["']/.test(tool.args))
    if (!escalated) continue
    const request = permissionTool(tool)
    if (!request || tool.call_id && rows.some(row => row.toolId === tool.call_id)) continue
    const existing = rows.find(row => !row.toolId && row.prompt === request.prompt &&
      row.at >= tool.started_ms && row.at <= (tool.completed_ms ?? tool.started_ms) + 1000)
    if (existing) {
      const index = rows.indexOf(existing)
      rows[index] = {...existing, toolId:tool.call_id, input:existing.input || request.input}
    } else rows.push({at:tool.started_ms, toolId:tool.call_id, prompt:request.prompt, input:request.reason ? request.input : undefined})
  }
  return rows.sort((a,b) => b.at - a.at).slice(0,12)
}
