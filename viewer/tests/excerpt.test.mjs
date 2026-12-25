import assert from 'node:assert/strict'
import test from 'node:test'
import {destinationKey, excerptPoint, insertAtPoint, excerptRange, referenceQueries, pdfReferences, formatExcerpt, insertExcerpt} from '../src/excerpt.ts'

test('each vault and group owns its own excerpt destination', () => {
  assert.notEqual(destinationKey('a','b'), destinationKey('a','c'))
  assert.notEqual(destinationKey('a','b'), destinationKey('b','b'))
})

test('excerpt links point back to a PDF page or Markdown note and preserve multiline text', () => {
  const clip = {path: 'A folder/A (1).pdf', mark: {quote: 'one\n[[link]]', page: 6}}
  assert.equal(formatExcerpt(clip, true), 'one\n[[link]]')
  const translated = {...clip, result: {label:'AI · 翻译', text:'译文\n[[link]]'}}
  assert.equal(formatExcerpt(translated, true), translated.result.text)
  const quoted = formatExcerpt(clip, false)
  assert.equal(formatExcerpt(translated, false), quoted + '\n\n> **AI · 翻译**\n>\n> 译文\n> \\[\\[link\\]\\]')
  assert.match(quoted, /\/A%20folder\/A%20%281%29.pdf#page=6\)/)
  assert.ok(quoted.startsWith('> one\n> \\[\\[link\\]\\]\n>\n> — '))
  const note = formatExcerpt({path: 'Folder/Note.md', mark: {quote:'A', line:3}}, false)
  assert.match(note, /3.*\]\(\/Folder\/Note\.md\)$/)
})

test('append preserves the original Markdown including line endings', () => {
  for (const [before, expected] of [
    ['', 'quote\n'],
    ['# Title', '# Title\n\nquote\n'],
    ['hello\n', 'hello\n\nquote\n'],
    ['---\r\ntitle: original\r\n---\r\n\r\n', '---\r\ntitle: original\r\n---\r\n\r\nquote\r\n'],
  ]) assert.equal(insertExcerpt({content:before}, 'quote'), expected)
})

test('section insertion follows subsections and checks the selected revision', () => {
  const doc = {content_hash:'v1', content:'# T\r\n## One\r\n### Sub\r\nText\r\n## Two\r\nEnd',
    headings:[{line:1,level:1},{line:2,level:2},{line:3,level:3},{line:5,level:2}]}
  assert.equal(insertExcerpt(doc, 'one\ntwo', {line:2, hash:'v1'}), '# T\r\n## One\r\n### Sub\r\nText\r\n\r\none\r\ntwo\r\n\r\n## Two\r\nEnd')
  for (const section of [{line:2,hash:'old'}, {line:4,hash:'v1'}]) assert.throws(() => insertExcerpt(doc,'no',section))
})

test('连续摘录保持原有段落、代码块和换行符，下一条紧跟上一条', () => {
  for (const [input,cursor,before,after] of [
    ['A\n\nB',0,'A\n\n','\nB'],
    ['A\n\nB',2,'A\n\n','\nB'],
    ['A\n\nB',undefined,'A\n\nB\n\n',''],
    ['~~~\ncode\n~~~\n\nB',5,'~~~\ncode\n~~~\n\n','\nB'],
    ['---\r\nid: test\r\n---\r\nA\r\n\r\nB',18,'---\r\nid: test\r\n---\r\nA\r\n\r\n','\r\nB'],
    ['',0,'',''],
  ]) {
    const point = excerptPoint(input,cursor)
    const one = insertAtPoint(point,'> first')
    const two = insertAtPoint(one,'> second')
    const br = input.includes('\r') ? '\r\n' : '\n'
    assert.equal(two.content,before + '> first' + br + br + '> second' + br + after)
  }
})

test('PDF excerpt selections map DOM offsets to Darkline characters', () => {
  // 选区端点以 UTF-16 计数，PDF 字形按字符计数。换行和空白都不占定位偏移。
  for (const [value, from, to, expected] of [
    ['one\ntwo', 4, 7, {text: 'onetwo', start: 3, end: 6}],
    ['😀 你 好', 3, 6, {text: '😀你好', start: 1, end: 3}],
    ['A B A B', 4, 7, {text: 'ABAB', start: 2, end: 4}],
    ['跨\n行', undefined, undefined, {text: '跨行', start: 0, end: 2}],
    ['a \nb', 1, 3, undefined],
  ]) assert.deepEqual(excerptRange(value, from, to), expected, value)
})

test('PDF links keep a page and compact position hint for repeated text', () => {
  // 旧摘录只含页码，新摘录补充首行坐标，跨页时保留末页。
  for (const [lines, suffix] of [
    [undefined, ''],
    [[6, 10.25, 20, 112, 32], '&xy=10.3,20.0'],
    [[6, 10, 20, 110, 35, 7, 1, 2, 3, 4], '&xy=10.0,20.0&end=7'],
  ]) {
    const mark = {quote: 'test', page: 6, lines}
    assert.ok(formatExcerpt({path: 'book.pdf', mark}, false).endsWith('(/book.pdf#page=6' + suffix + ')'))
  }
})

test('only PDF excerpts in rendered note blocks become backlinks', () => {
  const pdf = 'books/测试 A (1).pdf', path = 'notes/读书.md'
  const quote = 'one [a] *hi*\nKubernetes'
  const block = formatExcerpt({path: pdf, mark: {quote, page: 6, lines:[6,10,20,40,40]}}, false)
  assert.ok(referenceQueries(pdf).some(q => block.includes(q)))
  // 既有的页码链接不需要迁移。定位时按和笔记渲染器相同的行号计算，排除代码块及其他来源。
  for (const [content, lines] of [
    [block, [1]],
    // 译文包含 Markdown 时也只用原文匹配 PDF，跨页坐标和摘录行号保持不变。
    [formatExcerpt({path: pdf, mark: {quote, page: 6, lines:[6,10,20,40,40]},
      result: {label: 'MyMemory', text: '译文\n[[another]]'}}, false), [1]],
    ['---\r\na: 1\r\n---\r\n\r\n' + block.replaceAll('\n','\r\n'), [5]],
    [block.replace('&xy=10.0,20.0', ''), [1]],
    [block + '\n\n' + block, [1,6]],
    ['~~~\n' + block + '\n~~~', []],
    [block.replace('books/', 'other/'), []],
    ['[manual](/books/test.pdf#page=6)', []],
  ]) {
    const {excerpts:links,citations} = pdfReferences({path,content},pdf)
    assert.deepEqual(citations, [])
    assert.deepEqual(links.map(l => l.line), lines, content)
    for (const link of links) {
      assert.equal(link.path,path)
      assert.equal(link.quote,quote)
      assert.equal(link.page,6)
    }
  }
})

test('章节汇总可定位手写页码链接，代码和其他目录里的同名 PDF 不参与', () => {
  const pdf = 'books/测试 A (1).pdf'
  for (const [content,pages] of [
    ['[阅读](<../books/测试 A (1).pdf#page=41>)', [41]],
    ['[[books/测试 A (1).pdf#page=7|第七页]]', [7]],
    ['[同名](<测试 A (1).pdf#page=4>)', []],
    ['~~~\n[阅读](<../books/测试 A (1).pdf#page=41>)\n~~~', []],
  ]) {
    const refs = pdfReferences({path:'notes/guide.md',content},pdf)
    assert.deepEqual(refs.citations.map(c => c.page),pages)
    assert.deepEqual(refs.excerpts,[])
  }
})
