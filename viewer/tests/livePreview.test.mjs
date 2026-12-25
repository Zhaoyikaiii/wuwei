import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState, Text} from '@codemirror/state'
import {history, redo, undo} from '@codemirror/commands'
import {blankRows} from '../src/markdown.ts'
import {
  activeBlock, adjacentLine, betweenParagraphs, draftBody, draftPosition, liveBlock, openGap, pendingGap, previewChanged, previewDecorations, previewDocument, writingBody,
} from '../src/livePreview.ts'

test('live preview excludes frontmatter and preserves the original BOM and line endings', () => {
  const header = '\uFEFF---\r\ntitle: 示例\r\n---\r\n'
  const body = writingBody(header + '甲\r\n\r\n乙', false)
  assert.equal(body.doc.toString(), '甲\n\n乙')
  assert.equal(body.offset, header.replaceAll('\r', '').length)
  assert.equal(body.full(body.doc.toString() + '。'), header + '甲\r\n\r\n乙。')
  const different = writingBody(header + '甲\n\n乙', false)
  assert.equal(different.full('甲\n\n乙。'), header + '甲\n\n乙。')
  const mixed = writingBody('甲\n\n乙\r\n\r\n丙', false)
  assert.equal(mixed.full('甲\n\n乙。\n\n丙'), '甲\n\n乙。\r\n\r\n丙')
  const empty = writingBody('---\ntitle: 示例\n---', true)
  assert.equal(empty.full(''), '---\ntitle: 示例\n---')
  assert.equal(empty.full('第一行'), '---\ntitle: 示例\n---\n第一行')
  assert.equal(writingBody('\uFEFF', true).full('你好'), '\uFEFF你好')
})

test('cursor activates a whole Markdown block, an empty line, or a multi-block selection', () => {
  const parts = ['# Heading', 'First **paragraph**', '- [ ] One\n- Two', '~~~js\na\n\nb\n~~~', '| a | b |\n|---|---|\n| 1 | 2 |']
  const text = parts.join('\n\n'), doc = Text.of(text.split('\n'))
  for (const part of parts) {
    const from = text.indexOf(part), to = from + part.length
    for (const pos of [from, Math.floor((from + to) / 2), to]) {
      assert.deepEqual(activeBlock(doc, pos, pos), from === 0 ? {from, to, heading: 1} : {from, to})
    }
  }
  const blank = parts[0].length + 1
  assert.deepEqual(activeBlock(doc, blank, blank), {from: blank, to: blank})
  assert.deepEqual(activeBlock(doc, 2, text.indexOf('One')), {from: 0, to: text.indexOf('Two') + 3})
  assert.deepEqual(activeBlock(Text.empty, 0, 0), {from: 0, to: 0})
})

test('changing paragraphs reuses the document, even when the active paragraph grows', () => {
  let state = EditorState.create({doc: 'one\n\ntwo\n\nthree', selection: {anchor: 8}, extensions: [liveBlock]})
  assert.equal(previewDecorations(state).size, 2)
  function update(spec) {
    const tr = state.update(spec)
    state = tr.state
    return previewChanged(tr)
  }
  assert.equal(update(state.replaceSelection('修改')), false)
  assert.deepEqual(state.field(liveBlock), {from: 5, to: 10})
  assert.equal(update({selection: {anchor: 12}}), true)
  assert.equal(previewDecorations(state).size, 1)
  assert.equal(update({changes: {from: 0, to: 3, insert: 'ONE'}}), true)
  assert.equal(update({selection: {anchor: 0, head: state.doc.length}}), true)
  assert.equal(previewDecorations(state).size, 0)
  assert.equal(update(state.replaceSelection('新段落')), true)
  assert.deepEqual(state.field(liveBlock), {from: 0, to: 3})
})

test('clicking the tail adds no bytes and undo restores the exact pre-append draft', () => {
  for (const source of ['tail', 'tail\n', 'tail\n\n', '', '---\r\nname: title\r\n---\r\ntext']) {
    const body = writingBody(source, true)
    let state = EditorState.create({
      doc: body.doc, selection: {anchor: body.doc.length}, extensions: [history(), pendingGap.init(() => body.gap)],
    })
    const dispatch = tr => { state = tr.state }
    const content = () => body.full(draftBody(state))
    assert.equal(content(), source)
    dispatch(state.update(state.replaceSelection('新段落')))
    const edited = content()
    assert.equal(edited.replaceAll('\r', ''), source ? source.replaceAll('\r', '').trimEnd() + '\n\n新段落' : '新段落')
    assert.ok(undo({state, dispatch}))
    assert.equal(content(), source)
    assert.ok(redo({state, dispatch}))
    assert.equal(content(), edited)
  }
})

test('returning to a previous paragraph does not commit a pending blank line', () => {
  const state = EditorState.create({doc: '文末\n\n', extensions: [pendingGap.init(() => 2)]})
  const tr = state.update({changes: {from: 2, insert: '。'}})
  assert.equal(draftBody(tr.state), '文末。')
})

test('连续回车保留空行，段间首个空行沿用原来的段距', () => {
  for (const [gap, leading, trailing, rows] of [
    ['\n', false, false, 0], ['\n\n', false, false, 0], ['\n\n\n', false, false, 1],
    ['\r\n\r\n\r\n\r\n', false, false, 2], ['\n \n\t\n', false, false, 1],
    ['\n\n', true, false, 2], ['\n\n', false, true, 1], ['\n\n', true, true, 2],
    ['\n[ref]: path\n\n', false, false, 0], ['\n'.repeat(50), false, false, 48],
  ]) assert.equal(blankRows(gap, leading, trailing), rows)
})

test('vertical movement visits each empty line, clamps columns and respects surrogate pairs', () => {
  const doc = Text.of(['abcd', '', '', '🌲树', '', '末尾'])
  assert.equal(adjacentLine(doc, 0, -1), undefined)
  for (let n = 1; n < doc.lines; n++) {
    assert.equal(adjacentLine(doc, doc.line(n).from, 1), doc.line(n + 1).from)
    assert.equal(adjacentLine(doc, doc.line(n + 1).from, -1), doc.line(n).from)
  }
  const pair = Text.of(['abcd', '🌲树'])
  assert.equal(adjacentLine(pair, 1, 1), pair.line(2).from + 2)
  assert.equal(adjacentLine(pair, 4, 1), pair.line(2).to)
  assert.equal(adjacentLine(doc, doc.length, 1), undefined)
})

test('cursor movements reuse the parse and structural edits update heading presentation', () => {
  const initial = EditorState.create({doc: '## 读书\n\n正文', selection: {anchor: 5}, extensions: [liveBlock]})
  const parsed = previewDocument(initial.doc)
  const moved = initial.update({selection: {anchor: 8}}).state
  assert.equal(previewDocument(moved.doc), parsed)
  assert.equal(moved.field(liveBlock).heading, undefined)
  const typed = initial.update(initial.replaceSelection('，思考。'))
  assert.equal(typed.state.field(liveBlock).heading, 2)
  assert.equal(previewChanged(typed), false)
  const demote = typed.state.update({changes: {from: 0, insert: '#'}})
  assert.equal(previewChanged(demote), true)
  assert.equal(demote.state.field(liveBlock).heading, 3)
  assert.notEqual(previewDocument(demote.state.doc), parsed)
  const plain = demote.state.update({changes: {from: 0, to: 4}})
  assert.equal(previewChanged(plain), true)
  assert.equal(plain.state.field(liveBlock).heading, undefined)
})

test('active block lookup handles repeated paragraphs and a selection starting in blank space', () => {
  const doc = Text.of(['下一段', '', '下一段', '', '下一段'])
  assert.deepEqual(activeBlock(doc, 5, 5), {from: 5, to: 8})
  assert.deepEqual(activeBlock(doc, 4, 11), {from: 4, to: 13})
  assert.deepEqual(activeBlock(doc, 7, 9), {from: 5, to: 9})
  assert.deepEqual(activeBlock(doc, 13, 13), {from: 10, to: 13})
})

function atGap(doc, anchor) {
  const view = {
    state: EditorState.create({doc, selection: {anchor}, extensions: [history(), liveBlock, pendingGap, betweenParagraphs]}),
    dispatch: spec => { view.state = spec.state ?? view.state.update(spec).state },
  }
  openGap(view)
  return view
}

test('opening a gap keeps the source and caret intact until text is inserted', () => {
  for (const doc of ['甲\n\n乙', '甲\n\n\n乙', '甲\n\n\n\n乙']) {
    const anchor = Math.min(3, doc.lastIndexOf('\n')), view = atGap(doc, anchor)
    assert.equal(draftBody(view.state), doc)
    assert.equal(draftPosition(view.state), anchor)
    const initial = view.state.doc.toString()
    view.dispatch(view.state.replaceSelection('正文'))
    assert.equal(draftBody(view.state), '甲\n\n正文\n\n乙')
    view.dispatch({selection: {anchor: 0}})
    assert.ok(undo(view))
    assert.equal(draftBody(view.state), doc)
    assert.ok(redo(view))
    assert.equal(draftBody(view.state), '甲\n\n正文\n\n乙')
    assert.ok(undo(view))
    assert.equal(view.state.doc.toString(), initial)
    view.dispatch({selection: {anchor: initial.length}})
    assert.equal(view.state.doc.toString(), doc)
    assert.equal(view.state.selection.main.head, doc.length)
    view.dispatch(view.state.replaceSelection('。'))
    assert.equal(draftBody(view.state), doc + '。')
  }
})

test('composition can replace provisional text or cancel it without leaving extra separators', () => {
  const doc = '甲\n\n乙', view = atGap(doc, 2)
  const at = view.state.selection.main.head
  for (const [before, after] of [['', 'pin'], ['pin', '拼'], ['拼', '']]) {
    view.dispatch({
      changes: {from: at, to: at + before.length, insert: after},
      selection: {anchor: at + after.length}, userEvent: 'input.type.compose',
    })
    assert.equal(draftBody(view.state), after ? '甲\n\n' + after + '\n\n乙' : doc)
  }
  view.dispatch({selection: {anchor: 0, head: view.state.doc.length}})
  assert.equal(view.state.sliceDoc(0, view.state.selection.main.to), doc)
  const fence = '~~~\n\n~~~'
  assert.equal(atGap(fence, 4).state.doc.toString(), fence)
})
