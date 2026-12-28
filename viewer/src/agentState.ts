import {tr} from './i18n.ts'
import type {AgentRuntime, AgentStreamEvent} from './api'
import type {Capabilities, PermissionPolicy, PermissionRequest, ToolEvent} from './mygo'

export type TimedTool = ToolEvent & {started?: number; finished?: number}

export interface AgentMessage {
  model?: string
  id: string; role: 'user' | 'assistant'; text: string; thought?: boolean; tools?: TimedTool[]
  requestedPermission?: boolean
  done?: boolean; error?: string; savedPath?: string; sourcePath?: string; cancelled?: boolean
}

export interface AgentCardState {
  workspaceScope?: string
  // 对话启动后也会获得终端地址，保留它和手动接入终端的区别。
  conversation?: boolean
  id: string; tabId: string; selection?: string; initialPrompt?: string; draft?: string; annotationId?: string
  sourcePath?: string; focusNonce?: number; provider: string; runtime?: AgentRuntime; terminal?: string
  agentName: string; policy: PermissionPolicy; sendContext: boolean
  status: 'cancelling' | 'idle' | 'connecting' | 'ready' | 'running' | 'blocked' | 'disconnected' | 'error'
  error: string; messages: AgentMessage[]; permissions: PermissionRequest[]; generation?: number
  sessionId?: string; turnId?: string; capabilities?: Capabilities; mcpVerified?: boolean; policyPending?: boolean
}

export function promptContext(card: AgentCardState, text: string, activeNote: string | null, openNotes: string[]) {
  if (!card.sendContext) return {text, send_context: false}
  const quote = card.selection?.trim()
  return {
    text: quote ? text + '\n\n> ' + quote.replace(/\n/g, '\n> ') : text,
    active_note: card.sourcePath || activeNote || undefined,
    open_notes: card.sourcePath ? [card.sourcePath] : openNotes,
    send_context: true,
  }
}

// ACP sends partial updates without timestamps. Keep the first observation
// and the first terminal event stable across subsequent output patches.
function upsertTool(list: TimedTool[] = [], next: ToolEvent, now: number): TimedTool[] {
  const index = list.findIndex(t => t.id === next.id)
  const current = list[index]
  const status = current?.finished != null ? current.status : next.status || current?.status
  const ended = ['completed', 'failed', 'error', 'cancelled'].includes(status ?? '')
  const tool: TimedTool = {
    ...current, ...next, status,
    started: current?.started ?? (ended ? undefined : now),
    finished: current?.finished ?? (ended ? now : undefined),
    name: next.name || current?.name, title: next.title || current?.title, kind: next.kind || current?.kind,
    input: next.input || current?.input, output: next.output || current?.output,
    locations: next.locations?.length ? next.locations : current?.locations,
  }
  return index < 0 ? [...list, tool] : list.map((item, i) => index === i ? tool : item)
}

export const beginAgentTurn = (card: AgentCardState, turnId: string, text: string, sourcePath?: string): AgentCardState => ({
  ...card, selection: undefined, initialPrompt: undefined, draft: undefined, turnId, error: '', permissions: [], status: card.sessionId ? 'running' : 'connecting',
  messages: [...card.messages, {id: turnId + '-user', role: 'user', text, done: true, sourcePath}, {id: turnId, role: 'assistant', text: '', done: false, sourcePath}],
})

// Some Herdr clients stream an API error as an answer followed by end_turn.
// Only accept a complete error envelope, never a JSON example embedded in prose.
export function providerDiagnostic(text: string) {
  const line = text.trim().replace(/^⚠\uFE0F?\s*/u, '')
  const body = line.replace(/^Warning: Model metadata for [^\r\n]+ not found\. Defaulting to fallback metadata; this can degrade performance and cause issues\.\s*/, '')
  if (body.startsWith('{') && body.endsWith('}')) {
    try {
      const {type, status, error} = JSON.parse(body)
      if (type !== 'error' || !Number.isInteger(status) || status < 400 || status > 599 ||
          typeof error?.message !== 'string' || !error.message.trim()) return ''
      const code = typeof error.code === 'string' && /^\w+$/.test(error.code) ? error.code + ' · ' : ''
      return 'HTTP ' + status + ' · ' + code + error.message.trim()
    } catch { return '' }
  }
  return /^(?:FAILED_PRECONDITION|RESOURCE_EXHAUSTED|UNAUTHENTICATED|PERMISSION_DENIED|UNAVAILABLE|INTERNAL|NOT_FOUND) \(code [45]\d\d\): [^\r\n]+$/.test(line) ? line : ''
}

export function canFailOver(reply: AgentMessage) {
  if (!reply.done || reply.cancelled || !reply.error || reply.text.trim() || reply.tools?.length || reply.requestedPermission) return false
  const message = providerDiagnostic(reply.error) || reply.error.trim()
  return /^FAILED_PRECONDITION \(code 400\): User location is not supported for the API use\.?$/i.test(message) ||
    /^HTTP (?:400|404) · model_not_found · /.test(message) ||
    /^(?:RESOURCE_EXHAUSTED|UNAVAILABLE) \(code (?:429|503)\): .+$/i.test(message) ||
    /^(?:HTTP(?: error)? |status(?: code)? )?(?:429|503)\b.*$/i.test(message)
}

// Events never create assistant messages. Only a user submission opens a turn.
export function applyAgentEvent(card: AgentCardState, ev: AgentStreamEvent, now = Date.now()): AgentCardState {
  if (card.id !== ev.card_id || ev.generation < (card.generation ?? 0)) return card
  const disconnected = ev.type === 'status' && ev.status === 'disconnected'
  if (disconnected ? Boolean(ev.turn_id && ev.turn_id !== card.turnId) : !ev.turn_id || ev.turn_id !== card.turnId) return card
  const same = ev.generation === card.generation
  if (same && card.sessionId && ev.session_id && card.sessionId !== ev.session_id) return card
  const next: AgentCardState = {
    ...card, generation: ev.generation,
    sessionId: ev.session_id || (same ? card.sessionId : undefined),
    agentName: ev.agent_name || (same ? card.agentName : ''),
    runtime: ev.runtime || card.runtime,
    terminal: ev.terminal !== undefined ? (ev.terminal || undefined) : card.terminal,
    capabilities: ev.capabilities ?? (same ? card.capabilities : undefined),
    mcpVerified: same && card.mcpVerified,
  }
  const tail = next.messages.at(-1), targetTurn = ev.turn_id || (disconnected ? card.turnId : undefined)
  const update = (patch: Partial<AgentMessage>) => {
    if (tail && tail.role === 'assistant' && tail.id === targetTurn && !tail.done) next.messages = [...next.messages.slice(0, -1), {...tail, ...patch}]
  }
  if (ev.model && ev.type === 'status') update({model: ev.model})
  if (disconnected || ev.type === 'error' || ev.type === 'turn_done') {
    const cancelled = ev.stop_reason === 'cancelled'
    const diagnostic = !cancelled && !next.terminal && providerDiagnostic(tail?.text || '')
    const error = (ev.error && providerDiagnostic(ev.error)) || ev.error || diagnostic || (ev.type === 'error' ? tr('AI 请求失败') : '')
    update({done: true, error, cancelled, model: ev.model || tail?.model, text: diagnostic && !ev.error ? '' : tail?.text || '',
      tools: tail?.tools?.map((t) => (t.finished == null ? {...t, status: cancelled || disconnected ? 'cancelled' : error ? 'failed' : 'completed', finished: now} : t))})
    next.turnId = undefined
    if (disconnected) next.sessionId = undefined
    next.permissions = []; next.error = error
    next.status = disconnected ? 'disconnected' : error ? 'error' : next.sessionId ? 'ready' : 'idle'
    return next
  }
  if (ev.type === 'status' && ev.status === 'cancelling') return {...next, status: 'cancelling', permissions: []}
  if (card.status === 'cancelling' && ev.type !== 'tool_call') return card
  switch (ev.type) {
    case 'status': if (ev.status === 'running' || ev.status === 'blocked') next.status = ev.status; return next
    case 'message_chunk': update({text: (tail?.text || '') + (ev.text || '')}); return next
    case 'thought_chunk': if (!tail?.thought) update({thought: true}); return next
    case 'tool_call':
      if (!ev.tool) return card
      update({tools: upsertTool(tail?.tools, ev.tool, now)})
      if (ev.tool.is_wuwei_mcp && ev.tool.status === 'completed') next.mcpVerified = true
      return next
    case 'permission':
      if (ev.permission) update({requestedPermission: true})
      return !ev.permission || card.permissions.some((p) => p.request_id === ev.permission?.request_id) ? card : {...next, permissions: [...card.permissions, ev.permission]}
    default: return card
  }
}
