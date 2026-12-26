import assert from 'node:assert/strict'
import test from 'node:test'
import {collectExcerpt, destinationKey, excerptPoint, existingExcerpt, undoExcerpt, excerptRange, referenceQueries, pdfReferences, formatExcerpt, insertedLink, insertExcerpt} from '../src/excerpt.ts'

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
  ]) assert.equal(insertExcerpt({content:before}, 'quote').content, expected)
})

test('section insertion follows subsections and checks the selected revision', () => {
  const doc = {content_hash:'v1', content:'# T\r\n## One\r\n### Sub\r\nText\r\n## Two\r\nEnd',
    headings:[{line:1,level:1},{line:2,level:2},{line:3,level:3},{line:5,level:2}]}
  assert.equal(insertExcerpt(doc, 'one\ntwo', {line:2, hash:'v1'}).content, '# T\r\n## One\r\n### Sub\r\nText\r\n\r\none\r\ntwo\r\n\r\n## Two\r\nEnd')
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
    const one = collectExcerpt(point,'> first')
    const two = collectExcerpt(one,'> second')
    const br = input.includes('\r') ? '\r\n' : '\n'
    assert.equal(two.content,before + '> first' + br + br + '> second' + br + after)
    assert.deepEqual(undoExcerpt(two), one)
    const original = undoExcerpt(one)
    assert.deepEqual(original, {...point,previous:undefined})
    assert.equal(undoExcerpt(original), undefined)
    assert.deepEqual(collectExcerpt(original,'> first'), one)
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

test('查看笔记定位到新插入的副本，跨行摘录和译文按实际 Markdown 行号定位', () => {
  const clip = {path:'book.pdf',mark:{page:3,lines:[3,10,20,30,40],quote:'one\n😀 two'}}
  const original = formatExcerpt(clip, false)
  for (const [br,result] of [['\n',undefined], ['\r\n',{label:'译文',text:'一\n二'}]]) {
    const doc = {path:'note.md',content:original.replaceAll('\n',br) + br + br + '## Next'}
    const text = formatExcerpt({...clip,result},false)
    const next = collectExcerpt(excerptPoint(doc.content,0), text)
    const link = insertedLink(doc.path, clip, text, next.line)
    const refs = pdfReferences({...doc,content:next.content},clip.path).excerpts
    assert.equal(refs.length,2)
    assert.equal(link.line,refs[1].line)
    assert.equal(link.text,refs[1].text)
  }
})

test('仅拦截当前笔记里来源、位置和文字都相同的 PDF 摘录', () => {
  const path = 'books/测试 A (1).pdf'
  const mark = {quote:'one [a] *hi*\nKubernetes', page:6, lines:[6,10,20,40,40]}
  const clip = {path, mark}
  const block = formatExcerpt(clip, false)
  const box = {...mark, area:true}
  for (const [content, selection, line] of [
    [block, clip, 1],
    ['# Title\r\n\r\n' + block.replaceAll('\n','\r\n'), clip, 3],
    ['~~~\n' + block + '\n~~~', clip, undefined],
    [block, {...clip, path:'other/测试 A (1).pdf'}, undefined],
    [block, {path, mark:{...mark, quote:'one'}}, undefined],
    [block, {path, mark:{...mark, lines:[6,10,21,40,40]}}, undefined],
    [block, {path, mark:{...mark, lines:[...mark.lines,7,1,2,3,4]}}, undefined],
    [block, {path, mark:box}, undefined],
    [formatExcerpt({path,mark:box}, false), {path,mark:box}, 1],
  ]) assert.equal(existingExcerpt({content,path:'demo.md'}, selection)?.line, line)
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

test('area crops stay part of one undoable, searchable excerpt without leaking image bytes', () => {
  const clip = {path:'book.pdf',mark:{page:3,area:true,lines:[3,10,20,30,40],quote:'框选区域'},image:'data:image/png;base64,AAA'}
  const text = formatExcerpt(clip,true,'图 表/a (1).png')
  assert.ok(text.startsWith('> ![](/%E5%9B%BE%20%E8%A1%A8/a%20%281%29.png)'))
  assert.ok(!text.includes('base64'))
  const next = collectExcerpt(excerptPoint('Title\r\n'),text)
  const link = existingExcerpt({content:next.content,path:'demo.md'},clip)
  assert.equal(link.line,insertedLink('demo.md',clip,text,next.line).line)
  assert.equal(link.quote,'框选区域')
  assert.equal(undoExcerpt(next).content,'Title\r\n')
})
