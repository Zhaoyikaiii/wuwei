import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildFileViewTabs,
  initialFileViewIndex,
  quickOpen,
  selectFileViewMatches,
  stepFileViewIndex,
} from '../src/quickOpen.ts'

const notes = [
  {path: 'reading/京城/路线.md', title: '路线', node_type: 'note'},
  {path: 'Reading/路线/目录.md', title: '目录', node_type: 'note'},
  {path: '项目/规划.md', title: '路线与 Reading', node_type: 'project'},
  {path: '树.md', title: 'Reading 路线', node_type: 'note'},
]

test('preserve literal titles first, require all words and a title match', () => {
  assert.deepEqual(quickOpen(notes, 'READING 路线', ''), [notes[3], notes[2], notes[0]])
  assert.deepEqual(quickOpen(notes, '路线  reading', 'note'), [notes[3], notes[0]])
  assert.deepEqual(quickOpen(notes, '路线 缺少', ''), [])
})
test('keep single terms with the backend and cap multi-word suggestions', () => {
  assert.deepEqual(quickOpen(notes, '路线', ''), [])
  assert.deepEqual(quickOpen(notes, '路线 路线', ''), [])
  assert.equal(quickOpen([...notes, {...notes[0], path: 'Reading/2.md'}], 'reading 路线', '').length, 3)
})

test('SPC SPC quick-view tabs default to the active or first quick view and cycle cleanly with Tab', () => {
  const views = [
    {name: '进行中任务'},
    {name: '本周设计'},
  ]
  const tabs = buildFileViewTabs(views)
  assert.deepEqual(tabs.map((t) => (t.kind === 'all' ? 'all' : t.view.name)), ['进行中任务', '本周设计', 'all'])
  assert.equal(initialFileViewIndex(views), 0)
  assert.equal(initialFileViewIndex(views, '本周设计'), 1)
  assert.equal(initialFileViewIndex(views, '不存在'), 0)
  assert.equal(initialFileViewIndex([]), 0)
  assert.deepEqual(buildFileViewTabs([]), [{kind: 'all'}])

  assert.equal(stepFileViewIndex(0, tabs.length, false), 1)
  assert.equal(stepFileViewIndex(2, tabs.length, false), 0)
  assert.equal(stepFileViewIndex(0, tabs.length, true), 2)
})

test('selectFileViewMatches preserves quick-view order when empty and fuzzy-filters inside the view', () => {
  const nodeByPath = new Map(notes.map((n) => [n.path, n]))
  const open = new Set([notes[2].path])
  const viewPaths = [notes[3].path, notes[2].path, notes[3].path, 'missing.md']

  const raw = selectFileViewMatches(notes, nodeByPath, viewPaths, '', open)
  assert.deepEqual(raw.map((m) => m.node.path), [notes[3].path, notes[2].path])
  assert.equal(raw[0].isOpen, false)
  assert.equal(raw[1].isOpen, true)

  const filtered = selectFileViewMatches(notes, nodeByPath, viewPaths, '规划', open)
  assert.deepEqual(filtered.map((m) => m.node.path), [notes[2].path])

  const all = selectFileViewMatches(notes, nodeByPath, undefined, '目录', open)
  assert.deepEqual(all.map((m) => m.node.path), [notes[1].path])
})
