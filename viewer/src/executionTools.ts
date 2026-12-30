import type {PersonalExecution} from './api'
import {tr} from './i18n'
import {sessionState} from './PersonalSessions'

// Client-only state. Advance on fresh execution polls, never on a render or a timer
// while the tab is asleep. Keep the original issue for identity and control checks.
export type ExecutionView = PersonalExecution & {
  toolRead?: {since: number; retrying: boolean}
}
const retryWindow = 15_000

export function trackToolRead(previous: ExecutionView | undefined, next: PersonalExecution, now: number): ExecutionView {
  if (!next.tools_issue || next.tools_issue === 'ambiguous' || next.exit_code != null ||
      next.events_unavailable || sessionState(next.agent.state).tone !== 'active') return next

  const same = previous && previous.agent.id === next.agent.id && previous.agent.machine === next.agent.machine &&
    previous.agent.provider === next.agent.provider && previous.agent.group_id === next.agent.group_id &&
    previous.pid === next.pid && previous.created_ms === next.created_ms && previous.turn === next.turn
  const since = same ? previous.toolRead?.since ?? now : now
  const toolRead = {since, retrying: now - since < retryWindow}
  // Preserve verified history only during a brief read failure on the same process.
  // Never substitute stale controls, permission text, or a prior turn's output.
  if (same && next.pid && next.created_ms && toolRead.retrying && next.tools_issue !== 'missing' &&
      !next.tools?.length && (!previous.tools_issue || previous.toolRead?.retrying)) {
    return {...next, toolRead, tools: previous.tools,
      messages: next.messages?.length ? next.messages : previous.messages,
      replies: next.replies?.length ? next.replies : previous.replies,
      context: next.context ?? previous.context}
  }
  return {...next, toolRead}
}

export function toolsNotice(data: ExecutionView | undefined, hasContent: boolean) {
  const issue = data?.tools_issue
  if (!issue) return ''
  if (data.toolRead) {
    if (data.toolRead.retrying) return hasContent ? '' : tr('会话运行中，正在读取工具详情…')
    return tr('会话运行中，工具详情暂时不可用。')
  }
  if (issue === 'unidentified') return hasContent ? tr('无法确认会话 ID，未读取工具详情。') : ''
  if (issue === 'ambiguous') return tr('会话标识不唯一，未读取工具详情。')
  if (issue === 'missing') return tr('目标机器上未找到会话记录。')
  return tr('暂时无法读取工具详情。')
}
