import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {EditorView} from '@codemirror/view'
import {liveBlock} from '../src/livePreview.ts'
import {previewSelection} from '../src/previewSelection.ts'

// Simulate the one editable paragraph in the middle of a scrolled reading card.
// CodeMirror itself treats points outside that paragraph as document edges.
function card(detail = 1) {
  const prefix = '---\ntags: [test]\n---\n'
  const text = Array.from({length: 11}, (_, i) => '第' + i + '段 正文')
  const state = EditorState.create({
    doc: text.join('\n\n'), selection: {anchor: text.slice(0, 5).join('\n\n').length + 3},
    extensions: [liveBlock, previewSelection(prefix)],
  })
  const line = i => state.doc.line(2 * i + 1)
  const children = text.map((_, i) => ({
    getBoundingClientRect: () => ({top: i * 30, bottom: i * 30 + 20, left: 0, right: 200}),
    matches: () => i !== 5, getAttribute: () => String(3 + line(i).number),
    ownerDocument: {}, // No caret API. Use the end of the hit paragraph.
  }))
  const panel = {getBoundingClientRect: () => ({top: 90, bottom: 230})}
  const view = {
    state, dom: {closest: () => ({children})},
    contentDOM: {...children[5], closest: () => panel},
    posAndSideAtCoords({y}) {
      return {pos: y < 150 ? 0 : y > 170 ? state.doc.length : line(5).from + 2, assoc: 1}
    },
  }
  const event = y => ({button: 0, detail, clientX: 22, clientY: y})
  const gesture = state.facet(EditorView.mouseSelectionStyle)[0](view, event(160))
  const drag = (y, extend = false) => gesture.get(event(y), extend, false).main
  return {line, drag, view}
}

test('drag across rendered paragraphs, reverse direction and clamp to visible edges', () => {
  const {line, drag, view} = card()
  for (const [y, head] of [
    [146, line(5).from], [135, line(4).to], [116, line(4).from], [98, line(3).to],
    [-200, line(3).to], [134, line(4).to], [175, line(5).to], [197, line(6).to], [600, line(7).to],
  ]) {
    const selected = drag(y)
    assert.equal(selected.anchor, line(5).from + 2)
    assert.equal(selected.head, head)
  }
  assert.equal(drag(132, true).anchor, view.state.selection.main.anchor)
})

test('dragging back through a separator keeps the next paragraph in place', () => {
  const {line, drag, view} = card()
  view.state = view.state.update({selection: drag(126)}).state
  view.posAndSideAtCoords = () => ({pos: line(4).to + 1, assoc: 1})
  assert.equal(drag(153).head, line(5).from)
  view.posAndSideAtCoords = () => ({pos: 0, assoc: 1})
  assert.equal(drag(153).head, line(4).from)
})

test('word and line drags preserve complete ranges without selecting the entire document', () => {
  const {line, drag} = card(2)
  assert.deepEqual([drag(160).from, drag(160).to], [line(5).from, line(5).from + 3])
  assert.equal(drag(130).head, line(4).to - 2)
  assert.equal(drag(190).head, line(6).to)
  const triple = card(3)
  assert.equal(triple.drag(130).head, line(4).from)
  assert.equal(triple.drag(130).anchor, line(5).to + 1)
})
