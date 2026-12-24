import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {history, redo, undo} from '@codemirror/commands'
import {continueList, inlineDecorations, previewMarkdown} from '../src/inlinePreview.ts'
import {liveBlock} from '../src/livePreview.ts'
import {blockSpans, lex, taskOffsets} from '../src/markdown.ts'

function editor(doc, anchor = doc.length, head = anchor) {
  return EditorState.create({doc, selection: {anchor, head}, extensions: [previewMarkdown, liveBlock, history()]})
}

// Project only the replacement decorations, without requiring a browser DOM.
function visible(state) {
  const replacements = []
  inlineDecorations(state).between(0, state.doc.length, (from, to, d) => {
    if (from === to || d.spec.class) return
    const w = d.spec.widget
    const label = w ? w.label ?? (w.checked ? '☑' : '☐') : ''
    replacements.push({from, to, label})
  })
  let text = state.doc.toString()
  for (const {from, to, label} of replacements.reverse()) text = text.slice(0, from) + label + text.slice(to)
  return text
}

test('inline marks follow the caret and selection without rewriting the document', () => {
  const doc = '读 **重要**、*斜体*、~~旧~~ 和 `代码`。'
  const state = editor(doc)
  assert.equal(visible(state), '读 重要、斜体、旧 和 代码。')
  for (const anchor of [doc.indexOf('**'), doc.indexOf('要'), doc.indexOf('、')]) {
    const next = state.update({selection: {anchor}}).state
    assert.equal(visible(next), '读 **重要**、斜体、旧 和 代码。')
    assert.equal(next.doc, state.doc)
  }
  assert.equal(visible(editor(doc, doc.indexOf('旧'), doc.indexOf('斜'))), '读 重要、*斜体*、~~旧~~ 和 代码。')
  assert.equal(visible(editor(doc, 0, doc.length)), doc)
  assert.equal(visible(editor('读 **粗 *斜* 体**。')), '读 粗 斜 体。')
})

test('links and aliases show labels unless the caret is editing the target', () => {
  const doc = '见 [[甲]]、[[乙#标题|原文]]、[参考](test.md) 和 <https://example.org>。'
  assert.equal(visible(editor(doc)), '见 甲、原文、参考 和 https://example.org。')
  assert.equal(visible(editor(doc, doc.indexOf('标题'))), '见 甲、[[乙#标题|原文]]、参考 和 https://example.org。')
  assert.equal(visible(editor(doc, doc.indexOf('.md'))), '见 甲、原文、[参考](test.md) 和 https://example.org。')
})

test('literal code, escapes, embeds, images and unfinished links keep their source', () => {
  for (const doc of [
    '~~~md\n**粗**\n- [x] [[甲]]\n~~~', '    - [x] **粗**', '文字 \\*强调\\*、\\[[甲]]。',
    '见 ![[甲]]、![照片](photo.png)、[普通]。', '正在写 [[甲|别名', '正在写 **内容',
  ]) assert.equal(visible(editor(doc, 0)), doc)
  assert.equal(visible(editor('读 `**未加粗** [[甲]]`。')), '读 **未加粗** [[甲]]。')
})

test('nested lists keep inactive tasks and bullets visible and respect a range selection', () => {
  const doc = '- [x] 甲\n  - [ ] 子项\n  - **乙**\n- 丙'
  assert.equal(visible(editor(doc, doc.indexOf('子'))), '•☑甲\n  - [ ] 子项\n•乙\n•丙')
  assert.equal(visible(editor(doc, doc.indexOf('甲'), doc.indexOf('子'))), '- [x] 甲\n  - [ ] 子项\n•乙\n•丙')
  assert.equal(visible(editor(doc)), '•☑甲\n•☐子项\n•乙\n- 丙')
  const ordered = '3. 甲\n3. 乙\n3. 丙'
  assert.equal(visible(editor(ordered, ordered.indexOf('乙'))), '3.甲\n3. 乙\n5.丙')
})

test('starting a new item retains the entire list, including a trailing space at EOF', () => {
  for (const suffix of [' ', '  ', ' \n', ' \n\n下段']) {
    const list = '- [x] 甲\n- [ ]', doc = list + suffix
    const state = editor(doc, list.length + 1)
    assert.deepEqual(state.field(liveBlock), {from: 0, to: list.length + suffix.split('\n')[0].length})
    assert.equal(visible(state), '•☑甲\n- [ ]' + suffix)
    const tokens = lex(doc)
    assert.equal(blockSpans(doc, doc, tokens)[0].start, 0)
    assert.equal(taskOffsets(doc, tokens)[0], 3)
  }
})

test('Enter continues tasks unchecked, renumbers ordered lists and exits one level at a time', () => {
  for (const [doc, result, pos] of [
    ['- [X] 甲', '- [X] 甲\n- [ ] '],
    ['- 甲\n  - [x] 乙', '- 甲\n  - [x] 乙\n  - [ ] '],
    ['- 甲\n  - [x] 乙\n  - [ ] ', '- 甲\n  - [x] 乙\n- '],
    ['- 甲\n- ', '- 甲\n\n'],
    ['- 甲\n\n- ', '- 甲\n\n'],
    ['- [ ] ', ''],
    ['1. 一\n2. 二', '1. 一\n2. \n3. 二', 4],
    ['> 引文', '> 引文\n> '],
  ]) {
    let state = editor(doc, pos)
    const dispatch = tr => { state = tr.state }
    assert.ok(continueList({state, dispatch}))
    assert.equal(state.doc.toString(), result)
    assert.ok(undo({state, dispatch}))
    assert.equal(state.doc.toString(), doc)
    assert.ok(redo({state, dispatch}))
    assert.equal(state.doc.toString(), result)
  }
  for (const doc of ['正文', '~~~\n- 代码']) {
    assert.equal(continueList({state: editor(doc), dispatch: assert.fail}), false)
  }
})

test('only paragraph separators shrink while dragging over multiple blocks', () => {
  const doc = '开头\n\n~~~\n甲\n\n乙\n~~~\n\n末尾'
  const gaps = []
  inlineDecorations(editor(doc, doc.length, 0)).between(0, doc.length, (from, _to, d) => {
    if (d.spec.class === 'cm-preview-gap') gaps.push(from)
  })
  assert.deepEqual(gaps, [doc.indexOf('\n\n') + 1, doc.lastIndexOf('\n\n') + 1])
})
