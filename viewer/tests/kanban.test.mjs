import assert from 'node:assert/strict'
import test from 'node:test'
import {boardFields, boardColumns, boardEdit, canMove, boardDefaults, boardFolder, boardParents, defaultBoard} from '../src/kanban.ts'

const status = {type: 'enum', values: ['todo', 'in_progress', 'blocked', 'done'],
  transitions: {todo: ['in_progress'], done: []}}
const schema = {
  properties: {kind: {type: 'enum', values: ['task']}, priority: {type: 'enum', values: ['high', 'low']},
    status: {type: 'enum', values: ['active', 'planned']}, title: {type: 'string'}},
  entities: [{entity: 'task', properties: {status}}],
}
const item = {entity: 'task', path: 'A.md', title: 'A', value: 'todo'}

test('new cards inherit a single matching template directory without guessing across workspaces', () => {
  const task = {entity: 'task'}
  const entity = path => ({...task, match: {path}})
  const one = {entities: [entity('work/tasks/**')]}
  assert.equal(boardFolder(one, task), 'work/tasks/')
  assert.equal(boardFolder(one, {...task, folder: 'work'}), 'work/tasks/')
  assert.equal(boardFolder(one, {...task, folder: 'work/tasks/active'}), 'work/tasks/active/')
  assert.equal(boardFolder(one, task, 'projects/X.md'), 'work/tasks/')
  assert.equal(boardFolder(one, task, 'work/tasks/active/X.md'), 'work/tasks/active/')
  assert.equal(boardFolder(one, {...task, folder: 'other'}), 'other/')
  const many = {entities: [...one.entities, entity('home/tasks/*.md')]}
  assert.equal(boardFolder(many, task), '')
  assert.equal(boardFolder(many, {...task, folder: 'home'}), 'home/tasks/')
  assert.equal(boardFolder({entities: [entity('teams/*/tasks/**')]}, task), '')
})

test('default board uses the workgroup pin, then the configured layout, then an all-status task view', () => {
  const todo = {name: 'todo', entity: 'task', where: {status: 'todo'}}
  const tasks = {name: 'tasks', entity: 'task'}
  const saved = {name: 'project', layout: 'kanban'}
  for (const [views, pinned, expected] of [
    [[todo, tasks, saved], 'todo', todo], [[todo, tasks, saved], 'deleted', saved],
    [[todo, tasks], undefined, tasks], [[todo], undefined, todo], [[], 'deleted', undefined],
  ]) assert.equal(defaultBoard(schema, views, pinned), expected)
  assert.equal(defaultBoard({}, [saved]), undefined)
})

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
  for (const [to, allowed] of [['todo', true], ['done', false]]) {
    assert.equal(canMove({...status, transitions: {'': ['todo']}}, '', to), allowed)
  }
})

test('moving only edits the selected property and rejects stale or forbidden changes', () => {
  const content = '\uFEFF---\r\nkind: task\r\nstatus: todo\r\npriority: high\r\n---\r\n# A\r\n正文 todo'
  const next = boardEdit(schema, item, 'status', 'in_progress', content)
  assert.equal(next, content.replace('status: todo', 'status: in_progress'))
  assert.throws(() => boardEdit(schema, item, 'status', 'in_progress', next))
  assert.throws(() => boardEdit(schema, item, 'status', 'blocked', content))
  assert.match(boardEdit(schema, {...item, value: ''}, 'priority', 'high', '# A'), /priority: high/)
  for (const [key, raw, value] of [['Status', 'todo', 'todo'], ['STATUS', '', ''], ['status', 'false', 'false'], ['StaTus', '3', '3']]) {
    const input = '---\n' + key + ': ' + raw + '\n---\n# A'
    const result = boardEdit(schema, {...item, value}, 'status', 'in_progress', input)
    assert.equal(result, '---\n' + key + ': in_progress\n---\n# A')
  }
  for (const bad of ['Status: todo\nstatus: todo', 'Status: [todo]', 'Status: done',
    'status: &state todo\ncopy: *state', 'copy: &state todo\nstatus: *state']) {
    assert.throws(() => boardEdit(schema, item, 'status', 'in_progress', '---\n' + bad + '\n---\n# A'))
  }
})

test('empty boards use entity and scoped enums within their folder', () => {
  const local = {entities: schema.entities, scoped_properties: [
    {scope_dir: 'docs', properties: {phase: {type: 'enum', values: ['draft', 'final']}}},
    {scope_dir: 'other', properties: {phase: {type: 'enum', values: ['hidden']}}},
  ]}
  for (const [field, folder, entity, expected] of [
    ['status', '', '', status.values], ['phase', '', '', ['draft', 'final', 'hidden']],
    ['phase', 'docs', '', ['draft', 'final']], ['phase', 'docs', 'task', ['draft', 'final']],
  ]) {
    assert.ok(boardFields(local, entity, folder).includes(field))
    assert.deepEqual(boardColumns(local, field, entity, [], folder).map(c => c.value), expected)
  }
  assert.ok(!boardFields(local, 'task', 'unknown').includes('phase'))
  const course = {properties: {reading_role: status, study_status: status}}
  assert.deepEqual(boardFields(course), ['study_status', 'reading_role'])
})

test('board parents respect explicit scope, prefer membership and expose named hierarchy fields', () => {
  const edge = (relation, tree_scope) => ({source: item.path, target: relation + '.md', relation, tree_scope, is_hierarchy: true})
  const parent = edge('parent', 'outline'), member = edge('belongs_to', 'membership')
  for (const [edges, scope, expected] of [
    [[parent], '', parent], [[member, parent], '', member], [[parent, member], '', member],
    [[member, parent], 'outline', parent], [[parent], 'membership', undefined],
  ]) {
    const result = boardParents([item], [edge('folder', 'folder_tree'), ...edges], scope)
    assert.equal(result.byNote.get(item.path), expected)
    assert.equal(result.byRelation.get(item.path).get('parent'), 'parent.md')
  }
})

test('new cards prefill allowed equalities and tags while honoring the target lane', () => {
  for (const [priority, expected] of [['high', 'high'], [{eq: 'low'}, 'low'], [{ne: 'high'}, undefined], ['bad', undefined]]) {
    const view = {entity: 'task', tags: ['board', 'test'], where: {status: 'todo', priority}}
    const values = boardDefaults(schema, view, 'status', 'blocked', '')
    assert.equal(values.priority, expected)
    assert.equal(values.status, 'blocked')
    assert.equal(values.tags, 'board, test')
  }
})

test('an entity matching the board folder itself keeps its status picker and lane order', () => {
  const scoped = {entities: [{entity: 'task', scope_dir: 'projects', match: {path: 'projects/**'}, properties: {status}}]}
  assert.deepEqual(boardFields(scoped, 'task', 'projects'), ['status'])
  assert.deepEqual(boardColumns(scoped, 'status', 'task', [], 'projects').map(c => c.value), status.values)
  assert.deepEqual(boardFields(scoped, 'task', 'other'), [])
})

test('a filtered entity board retains empty lanes declared by sibling folders in scope', () => {
  const scoped = {scoped_properties: ['one', 'two', 'outside'].map(value => ({
    scope_dir: value === 'outside' ? value : 'projects/' + value,
    properties: {phase: {type: 'enum', values: [value]}},
  }))}
  const note = {...item, path: 'projects/two/B.md', value: 'two'}
  for (const rows of [[], [note]]) {
    const lanes = boardColumns(scoped, 'phase', 'task', rows, 'projects')
    assert.deepEqual(lanes.map(c => c.value), ['one', 'two'])
  }
  assert.throws(() => boardEdit(scoped, note, 'phase', 'one', '---\nphase: two\n---\n# B'))
})
