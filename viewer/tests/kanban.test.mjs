import assert from 'node:assert/strict'
import test from 'node:test'
import {boardFields, boardColumns, boardEdit, canMove} from '../src/kanban.ts'

const status = {type: 'enum', values: ['todo', 'in_progress', 'blocked', 'done'],
  transitions: {todo: ['in_progress'], done: []}}
const schema = {
  properties: {kind: {type: 'enum', values: ['task']}, priority: {type: 'enum', values: ['high', 'low']},
    status: {type: 'enum', values: ['active', 'planned']}, title: {type: 'string'}},
  entities: [{entity: 'task', properties: {status}}],
}
const item = {entity: 'task', path: 'A.md', title: 'A', value: 'todo'}

test('board uses task enum order, retaining empty lanes, old values and missing values', () => {
  assert.deepEqual(boardFields(schema, 'task'), ['status', 'priority'])
  const cards = [item, {...item, value: 'legacy'}, {...item, value: ''}]
  const lanes = boardColumns(schema, 'status', 'task', cards)
  assert.deepEqual(lanes.map(c => c.value), [...status.values, 'legacy', ''])
  assert.deepEqual(lanes.map(c => c.items.length), [1, 0, 0, 0, 1, 1])
  assert.deepEqual(lanes.filter(c => c.writable).map(c => c.value), status.values)
  assert.deepEqual(boardColumns(schema, 'priority', 'task', []).map(c => c.value), ['high', 'low'])
})

test('moves respect enum membership and explicit terminal states', () => {
  assert.equal(canMove(status, 'todo', 'in_progress'), true)
  assert.equal(canMove(status, 'todo', 'blocked'), false)
  assert.equal(canMove(status, 'in_progress', 'done'), true)
  assert.equal(canMove(status, 'done', 'todo'), false)
  assert.equal(canMove(status, 'blocked', 'active'), false)
  assert.equal(canMove(undefined, 'todo', 'blocked'), false)
})

test('moving only edits the selected property and rejects stale or forbidden changes', () => {
  const content = '\uFEFF---\r\nkind: task\r\nstatus: todo\r\npriority: high\r\n---\r\n# A\r\n正文 todo'
  const next = boardEdit(schema, item, 'status', 'in_progress', content)
  assert.equal(next, content.replace('status: todo', 'status: in_progress'))
  assert.throws(() => boardEdit(schema, item, 'status', 'in_progress', next))
  assert.throws(() => boardEdit(schema, item, 'status', 'blocked', content))
  assert.match(boardEdit(schema, {...item, value: ''}, 'priority', 'high', '# A'), /priority: high/)
})
