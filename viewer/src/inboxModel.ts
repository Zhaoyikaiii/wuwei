import type {HerdrInboxItem, HerdrTerminal} from './mygo'
import type {AgentCardState} from './agentState'
import {isLiveTerminal} from './agentLabels.ts'

const priority = ['blocked', 'error', 'working', 'done', 'finished', 'idle', 'unknown'] as const
export type InboxStatus = typeof priority[number]
export type InboxFilter = 'all' | 'attention' | 'working' | 'done' | 'other'
export type InboxRow = HerdrInboxItem & {status: InboxStatus; filter: InboxFilter}
type Card = Pick<AgentCardState, 'terminal' | 'status' | 'turnId' | 'permissions'>

function statusOf(item: HerdrInboxItem, card?: Card): InboxStatus {
  const {terminal: term, exit_code: code} = item
  if (!isLiveTerminal(term)) {
    if (code || term.status === 'error') return 'error'
    return term.state === 'finished' || code === 0 ? 'finished' : 'unknown'
  }
  if (term.status === 'blocked' || card?.status === 'blocked' || card?.permissions.length) return 'blocked'
  if (term.status === 'error') return 'error'
  if (term.status === 'working' || term.status === 'running' || card?.turnId || card?.status === 'running') return 'working'
  return term.status === 'done' || term.status === 'idle' ? term.status : 'unknown'
}

export function inboxRows(items: HerdrInboxItem[], groupId: string, cards: Card[]): InboxRow[] {
  const active = new Map(cards.map(card => [card.terminal, card]))
  return items.map((item): InboxRow => {
    const term = item.terminal
    const status = statusOf(item, item.current_vault && term.group_id === groupId ? active.get(term.address) : undefined)
    const filter = status === 'blocked' || status === 'error' ? 'attention'
      : status === 'working' || status === 'done' ? status : 'other'
    return {...item, status, filter}
  }).sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status))
}

export function canVisit(row: HerdrInboxItem, groups: Map<string, string>) {
  const t = row.terminal
  return row.current_vault && !!t.group_id && groups.has(t.group_id) && isLiveTerminal(t)
}

// Recheck the selected identity using a fresh vault- and group-scoped list.
export function matchTerminal(selected: HerdrTerminal, terms: HerdrTerminal[]) {
  return terms.find(t => isLiveTerminal(t) && t.address === selected.address && t.pid === selected.pid &&
    t.machine === selected.machine && !!t.group_id && t.group_id === selected.group_id)
}
