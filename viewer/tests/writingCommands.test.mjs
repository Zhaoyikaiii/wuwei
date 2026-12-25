import test from 'node:test'
import assert from 'node:assert/strict'
import {EditorState} from '@codemirror/state'
import {history, undo} from '@codemirror/commands'
import {CompletionContext, insertBracket} from '@codemirror/autocomplete'
import {previewMarkdown} from '../src/inlinePreview.ts'
import {toggleMark, indentList, pasteAddress, slashCommands, writingKeys} from '../src/writingCommands.ts'
import {moveBlock, writingStats, imageSource, imageLayout, parseTable, writeTable} from '../src/writingBlocks.ts'

function editor(doc, anchor = doc.length, head = anchor) {
  const view = {
    state: EditorState.create({doc, selection: {anchor, head}, extensions: [previewMarkdown, writingKeys, history()]}),
    dispatch: spec => { view.state = spec.state ?? view.state.update(spec).state },
    text: () => view.state.doc.toString(),
  }
  return view
}

test('format toggles preserve the selection, nested marks and undo', () => {
  const v = editor('看南门', 1, 3)
  for (const [symbol, expected] of [['**', '看**南门**'], ['*', '看***南门***'], ['**', '看*南门*'], ['*', '看南门'],
    ['~~', '看~~南门~~'], ['~~', '看南门'], ['\x60', '看\x60南门\x60'], ['\x60', '看南门']]) {
    toggleMark(symbol)(v)
    assert.equal(v.text(), expected)
    const {from, to} = v.state.selection.main
    assert.equal(v.state.sliceDoc(from, to), '南门')
  }
  const caret = editor('**甲乙**', 3)
  toggleMark('**')(caret)
  assert.equal(caret.text(), '甲乙')
  assert.equal(caret.state.selection.main.head, 1)
  assert.ok(undo(caret))
  assert.equal(caret.text(), '**甲乙**')
})

test('web addresses wrap a label only for a safe single-line selection outside literal code', () => {
  const link = editor('选中 标题', 3, 5)
  assert.ok(pasteAddress(' https://example.org/a(b)?q=1 ')(link))
  assert.equal(link.text(), '选中 [标题](https://example.org/a%28b%29?q=1)')
  for (const address of ['file:///var', 'javascript:bad', 'http://', 'https://ex ample.org', '正文']) {
    assert.equal(pasteAddress(address)(editor('甲', 0, 1)), false)
  }
  for (const v of [editor('甲'), editor('\x60甲\x60', 1, 2), editor('甲\n乙', 0, 3), editor('[甲](a)', 1, 2)]) {
    assert.equal(pasteAddress('https://example.org')(v), false)
  }
})

test('list indentation moves selected subtrees together and leaves ordinary Tab alone', () => {
  const doc = '- 甲\n- [x] 乙\n  - 子\n- 丙\n\n正文'
  const v = editor(doc, doc.indexOf('乙'))
  assert.ok(indentList(false)(v))
  assert.equal(v.text(), '- 甲\n  - [x] 乙\n    - 子\n- 丙\n\n正文')
  assert.ok(indentList(true)(v))
  assert.equal(v.text(), doc)
  const ordered = editor('10. 甲\n11. 乙\n12. 丙', 10, 17)
  assert.ok(indentList(false)(ordered))
  assert.equal(ordered.text(), '10. 甲\n    11. 乙\n    12. 丙')
  for (const input of ['普通正文', '- 第一项', '~~~\n- 甲\n- 乙']) assert.equal(indentList(false)(editor(input)), false)
})

test('slash commands match in both languages, insert a dated template and keep the caret in its first field', () => {
  const options = v => slashCommands(new CompletionContext(v.state, v.state.selection.main.head, false))
  for (const doc of ['https://example.org/', '段落 /', '~~~md\n/']) assert.equal(options(editor(doc)), null)
  const all = options(editor('/')).options
  assert.deepEqual([...new Set(all.map(o => o.section.name))], ['基础内容', '写作模板'])
  assert.equal(all.filter(o => o.section.rank === 0).length, 8)
  assert.equal(all.filter(o => o.section.rank === 1).length, 3)
  for (const [query, command] of [['/h2','heading'], ['/task','todo'], ['/表','table'], ['/meeting','meeting']]) {
    const first = options(editor(query)).options[0]
    assert.equal(first.detail, command)
    assert.equal(first.type, 'slash')
    assert.equal(first.section, undefined)
  }
  const v = editor('开头\n\n/meeting'), result = options(v)
  assert.equal(result.options.length, 1)
  result.options[0].apply(v, result.options[0], result.from, v.state.doc.length)
  assert.match(v.text(), /^开头\n\n## 会议记录 · \d{4}-\d{2}-\d{2}/)
  assert.ok(v.text().endsWith('- [ ] '))
  assert.equal(v.state.selection.main.head, v.text().indexOf('议题 · ') + 5)
  assert.equal(options(editor('/表')).options[0].detail, 'table')
  assert.ok(undo(v))
  assert.equal(v.text(), '开头\n\n/meeting')
})

test('bracket completion supports CJK punctuation, paired quotes and nested wikilinks', () => {
  for (const pair of ['（）', '“”', '《》', '【】', '[]', '{}', '""', '\x60\x60']) {
    const v = editor('')
    v.dispatch(insertBracket(v.state, pair[0]))
    assert.equal(v.text(), pair)
    assert.equal(v.state.selection.main.head, 1)
    v.dispatch(insertBracket(v.state, pair[1]))
    assert.equal(v.state.selection.main.head, 2)
    assert.equal(v.text(), pair)
  }
  const v = editor('')
  for (const c of '[[') v.dispatch(insertBracket(v.state, c))
  assert.equal(v.text(), '[[]]')
})

test('block moves preserve headers, line endings, repeated paragraphs and whole lists', () => {
  const prefix = '\uFEFF---\r\ntitle: 标题\r\n---\r\n'
  const text = prefix + '甲\r\n\r\n- 一\r\n- 二\r\n\r\n甲\r\n\r\n乙\r\n'
  assert.equal(moveBlock(text, 6, 11, true), prefix + '甲\r\n\r\n甲\r\n\r\n乙\r\n\r\n- 一\r\n- 二\r\n')
  assert.equal(moveBlock(text, 9, 4, false), prefix + '甲\r\n\r\n甲\r\n\r\n- 一\r\n- 二\r\n\r\n乙\r\n')
  assert.equal(moveBlock(text, 6, 6, true), text)
  assert.equal(moveBlock(text, 2, 9, true), text)
})

test('editing a Markdown table preserves alignment, escapes literal pipes and pads empty cells', () => {
  const table = '| 地点 | 时间 |\r\n| :--- | ---: |\r\n| 甲\\|乙 | 9 |\r\n| 丙 |'
  const data = parseTable(table)
  assert.deepEqual(data.rows[2], ['丙', ''])
  data.rows[2][1] = '等|待'
  assert.equal(writeTable(data, '\r\n'), table + ' 等\\|待 |')
  assert.equal(parseTable('| 甲 |\n| --- |\n| 甲 | 多余 |'), undefined)
})

test('image layout round-trips while preserving the target and Markdown title', () => {
  const layout = {caption: '小路', align: 'right', width: 240}
  assert.equal(imageSource('![[图像/路.png|120]]', layout), '![[图像/路.png|小路|right|240]]')
  assert.equal(imageSource('![旧](./road.png "路")', layout), '![小路|right|240](./road.png "路")')
  assert.deepEqual(imageLayout('小路|right|240'), layout)
  assert.deepEqual(imageLayout('center|360'), {caption: '', align: 'center', width: 360})
  assert.deepEqual(imageLayout('120'), {caption: '', align: 'left', width: 120})
})

test('reading estimates ignore frontmatter, URLs and hidden wikilink targets', () => {
  const text = '---\ntitle: secret\n---\n**南门** [[目标|东门]] [hello world](https://example.org)'
  assert.deepEqual(writingStats(text), {chars: 14, words: 6, minutes: 1})
  assert.equal(writingStats('字'.repeat(401)).minutes, 2)
  assert.equal(writingStats('word '.repeat(221)).minutes, 2)
  assert.equal(writingStats('').minutes, 0)
})
