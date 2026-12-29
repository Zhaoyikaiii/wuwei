import type {HerdrInboxItem, HerdrMachine, HerdrTerminal} from './mygo'
import type {AgentCardState} from './agentState'
import {isLiveTerminal} from './agentLabels.ts'

const priority = ['blocked', 'error', 'working', 'done', 'finished', 'idle', 'unknown'] as const
export type InboxStatus = typeof priority[number]
export type InboxFilter = 'all' | 'attention' | 'working' | 'done' | 'other'
export type InboxRow = HerdrInboxItem & {status: InboxStatus; filter: InboxFilter}

export function activeSession({terminal, exit_code}: HerdrInboxItem) {
  return isLiveTerminal(terminal) && exit_code == null && !['exited','finished'].includes(terminal.status || '')
}

// Herdr 使用空机器名表示本机。远端即使从机器列表消失，仍保留原来的别名。
export function inboxMachine(name: string | undefined, machines: HerdrMachine[] = [], snapshotState?: string) {
  const machine = machines.find(m => name ? !m.local && m.name === name : m.local)
  const state = name ? snapshotState || machine?.state || 'unknown' : 'connected'
  return {name: name || '', host: machine?.host || machine?.name, state,
    online: state === 'connected'}
}

type Observed = {key: string; turn: number; status: InboxStatus; since: number}
export type InboxEvent = Observed & {title: string; machine: string; group: string; at: number; read: boolean}
export type InboxLog = {seen: Observed[]; events: InboxEvent[]; muted: string[]}
export const emptyInbox = (): InboxLog => ({seen: [], events: [], muted: []})
export const inboxKey = (t: HerdrTerminal) => JSON.stringify([t.group_id, t.address, t.pid, t.machine])
// A workspace move relabels the same process. Keep its selection and draft.
export function agentKey(root: string, {terminal: t, created_ms}: HerdrInboxItem) {
  return JSON.stringify([root, t.machine || '', t.address, t.pid, created_ms])
}

// 仅记录当前知识库的变化。首次看到已完成的会话时只建立基准。
export function observeInbox(log: InboxLog, rows: InboxRow[], at: number): InboxLog {
  const before = new Map(log.seen.map(item => [item.key, item]))
  const seen: Observed[] = [], added: InboxEvent[] = []
  for (const {current_vault, terminal: t, status} of rows) {
    if (!current_vault || !t.group_id) continue
    const key = inboxKey(t), prior = before.get(key), turn = t.turn || 0
    const same = prior?.turn === turn && prior.status === status
    const item = {key, turn, status, since: same ? prior.since : at}
    seen.push(item)
    if (same || log.muted.includes(t.group_id)) continue
    if (status !== 'blocked' && status !== 'error' && !(prior && (status === 'done' || status === 'finished'))) continue
    if (status === 'finished' && prior?.status === 'done' && turn === prior.turn) continue
    if (!prior && log.events.some(e => e.key === key && e.turn === turn && e.status === status)) continue
    added.push({...item, title: (t.title || t.name || t.agent || t.program || t.address).slice(0,120),
      machine: t.machine || '', group: t.group_id, at, read: false})
  }
  if (seen.length === before.size && seen.every(s => before.get(s.key)?.status === s.status && before.get(s.key)?.turn === s.turn)) return log
  return {seen, events: [...added, ...log.events].slice(0, 100), muted: log.muted}
}

export function markInboxRead(log: InboxLog, match: (item: InboxEvent) => boolean) {
  return {...log, events: log.events.map(e => e.read || !match(e) ? e : {...e, read: true})}
}
type Card = Pick<AgentCardState, 'terminal' | 'status' | 'turnId' | 'permissions'>

function statusOf(item: HerdrInboxItem, card?: Card): InboxStatus {
  const {terminal: term, exit_code: code} = item
  if (!isLiveTerminal(term)) {
    if (code || term.status === 'error') return 'error'
    return term.state === 'finished' || code === 0 ? 'finished' : 'unknown'
  }
  if (term.status === 'blocked' || term.status === 'permission' || card?.status === 'blocked' || card?.permissions.length) return 'blocked'
  if (term.status === 'error') return 'error'
  if (term.status === 'working' || term.status === 'running' || card?.turnId || card?.status === 'running') return 'working'
  return term.status === 'done' || term.status === 'idle' ? term.status : 'unknown'
}

export function inboxRows(items: HerdrInboxItem[], groupId: string, cards: Card[], classify?: (item: HerdrInboxItem) => InboxStatus | undefined): InboxRow[] {
  const active = new Map(cards.map(card => [card.terminal, card]))
  const rank = (r: InboxRow) => !r.current_vault ? 2 : r.terminal.group_id === groupId ? 0 : 1
  return items.map((item): InboxRow => {
    const term = item.terminal
    const status = classify?.(item) ?? statusOf(item, item.current_vault && term.group_id === groupId ? active.get(term.address) : undefined)
    const filter = status === 'blocked' || status === 'error' ? 'attention'
      : status === 'working' || status === 'done' ? status : 'other'
    return {...item, status, filter}
  }).sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status) || rank(a) - rank(b))
}

export function canLink(row: HerdrInboxItem, names: Map<string, string>) {
  const t = row.terminal
  return isLiveTerminal(t) && (!t.vault || row.current_vault) && (!t.group_id || (row.current_vault && !names.has(t.group_id)))
}

export function sameCandidate(row: HerdrInboxItem, fresh: HerdrInboxItem) {
  const a = row.terminal, b = fresh.terminal
  return inboxKey(a) === inboxKey(b) && a.vault === b.vault && a.cwd === b.cwd && row.current_vault === fresh.current_vault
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
