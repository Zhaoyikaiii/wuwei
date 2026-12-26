import test from 'node:test'
import assert from 'node:assert/strict'
import {createPersonalDrafts, prepareSubmission} from '../src/personalDrafts.ts'

const board = {path: 'tasks/ship.md', title: 'Ship', status: 'todo'}
const tracked = {...board, follow: true, sync: true}
const target = {id: 'dev/t1', machine: 'dev', created_ms: 35, provider: 'codex', state: 'working', herdr: true}

test('ordinary board questions and direct replies reopen independently', () => {
  const drafts = createPersonalDrafts()
  drafts.edit({board: tracked, text: 'Edited question', tier: 'fast'})
  drafts.openBoardNote(tracked, 'Reply template', target)
  assert.deepEqual(drafts.snapshot().draft, {board: {...board, follow: false, sync: false}, text: 'Reply template', target})
  drafts.edit(d => ({...d, text: 'Edited reply'}))
  drafts.openBoardNote(board, 'Question template')
  assert.deepEqual(drafts.snapshot().draft, {board: tracked, text: 'Edited question', tier: 'fast'})
  drafts.openBoardNote(board, 'Another template', {...target})
  assert.equal(drafts.snapshot().draft.text, 'Edited reply')
  assert.equal(drafts.snapshot().saved.length, 1)
})

test('a direct reply stays with its card and fully identified session instance', () => {
  for (const [card, recipient] of [
    [{...board, path: 'tasks/other.md'}, target],
    [board, {...target, id: 'dev/t2'}],
    [board, {...target, machine: 'other'}],
    [board, {...target, created_ms: 36}],
  ]) {
    const drafts = createPersonalDrafts()
    const original = {board: tracked, text: 'Private reply', target}
    drafts.edit(original)
    drafts.openBoardNote(card, 'Fresh reply', recipient)
    assert.deepEqual(drafts.snapshot(), {
      draft: {board: {...card, follow: false, sync: false}, text: 'Fresh reply', target: recipient},
      saved: [original],
    })
  }
  const drafts = createPersonalDrafts()
  const unknown = {...target, created_ms: undefined}
  drafts.edit({board: tracked, text: 'Private reply', target: unknown})
  drafts.openBoardNote(board, 'Fresh reply', unknown)
  assert.equal(drafts.snapshot().draft.text, 'Fresh reply')
})

test('the same recipient keeps edits and must reconfirm status sync after a move', () => {
  const drafts = createPersonalDrafts()
  const original = {board: tracked, text: 'Edited reply', target}
  drafts.edit(original)
  drafts.openBoardNote(board, 'New template', {...target})
  assert.deepEqual(drafts.snapshot(), {draft: original, saved: []})
  drafts.openBoardNote({...board, status: 'blocked'}, 'New template', target)
  assert.deepEqual(drafts.snapshot().draft, {...original, board: {...tracked, status: 'blocked', sync: false}})
})

test('a late failed reply retains its exact retry only for the original recipient', () => {
  const drafts = createPersonalDrafts()
  const request = {message: 'Sent reply', agent_id: target.id, exclude_context: true,
    board_follow: {path: board.path, root: 'demo', machine: target.machine, created_ms: target.created_ms, sync_status: board.status}}
  const {original, req} = prepareSubmission({board: tracked, text: request.message, target}, request)
  drafts.openBoardNote(board, 'New session', {...target, created_ms: 36})
  drafts.recover(original)
  drafts.openBoardNote(board, 'Question')
  assert.deepEqual(drafts.snapshot().draft, {board, text: 'Question'})
  drafts.openBoardNote({...board, status: 'blocked'}, 'Reply', {...target})
  assert.equal(drafts.snapshot().draft, original)
  assert.equal(prepareSubmission(drafts.snapshot().draft, request).req.request_id, req.request_id)
  assert.deepEqual(drafts.snapshot().saved.map(d => d.text), ['Question', 'New session'])
})
