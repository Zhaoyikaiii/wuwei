import type {PersonalChatAgent, PersonalChatRequest, PersonalSkill, PersonalTier} from './api'

export type PersonalDraft = {
  text: string
  tier?: PersonalTier
  excludeContext?: boolean
  skill?: PersonalSkill
  target?: PersonalChatAgent
  retry?: {id: string; payload: string}
  board?: BoardNote
}

export type BoardNote = {path: string; title: string; status?: string; follow?: boolean; sync?: boolean}

// Keep the retry key only on this draft, in memory. Changing the message,
// recipient, mode or attached context creates a distinct submission.
export function prepareSubmission(draft: PersonalDraft, request: Omit<PersonalChatRequest, 'request_id'>) {
  const payload = JSON.stringify(request)
  const id = draft.retry?.payload === payload ? draft.retry.id
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
  return {req: {...request, request_id: id}, original: {...draft, retry: {id, payload}}}
}

export function hasDraftEdits(draft: PersonalDraft) {
  return !!(draft.text || draft.tier || draft.excludeContext || draft.skill || draft.target || draft.board)
}

// One in-memory store per open vault. A failed POST can finish after the
// panel has closed, or after the user has started composing another turn.
export function createPersonalDrafts() {
  const listeners = new Set<() => void>()
  let state: {draft: PersonalDraft; saved: PersonalDraft[]} = {draft: {text: ''}, saved: []}
  function update(draft: PersonalDraft, saved = state.saved) {
    state = {draft, saved}
    listeners.forEach(notify => notify())
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    snapshot: () => state,
    edit(next: PersonalDraft | ((current: PersonalDraft) => PersonalDraft)) {
      update(typeof next === 'function' ? next(state.draft) : next)
    },
    openBoardNote(board: BoardNote, text: string) {
      const reopen = (draft: PersonalDraft) => {
        // Keep an unacknowledged submission intact for an idempotent retry.
        if (draft.retry || !draft.board) return draft
        const sameColumn = draft.board.status === board.status
        return {...draft, board: {...board, follow: draft.board.follow, sync: sameColumn && draft.board.sync}}
      }
      if (state.draft.board?.path === board.path) return update(reopen(state.draft))
      const saved = hasDraftEdits(state.draft) ? [state.draft, ...state.saved] : state.saved
      const found = saved.find(d => d.board?.path === board.path)
      update(found ? reopen(found) : {board, text}, found ? saved.filter(d => d !== found) : saved)
    },
    recover(sent: PersonalDraft) {
      if (!hasDraftEdits(sent)) return
      if (!hasDraftEdits(state.draft)) update(sent)
      else update(state.draft, [...state.saved, sent])
    },
    restore() {
      const [first, ...rest] = state.saved
      if (!first) return
      if (hasDraftEdits(state.draft)) rest.push(state.draft)
      update(first, rest)
    },
    discard() { update(state.draft, state.saved.slice(1)) },
  }
}
