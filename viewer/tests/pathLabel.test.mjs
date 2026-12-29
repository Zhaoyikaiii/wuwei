import assert from 'node:assert/strict'
import test from 'node:test'
import {formatPath, looksLikePath} from '../src/pathLabel.ts'

const example = 'projects/company/tencent/datalink/unifyQuery/00.esMappingCache.md'

test('inbox file references and human summaries use different typography', () => {
  for (const path of [example, 'Books/Chapter 12.md', '/var/lib', 'C:\\Work\\notes', '../notes', '~/tmp']) {
    assert.equal(looksLikePath(path), true)
  }
  for (const message of ['核对发布日程', 'See docs/setup.md', 'https://example.org/docs/', '10/12 tasks done']) {
    assert.equal(looksLikePath(message), false)
  }
})

test('path labels preserve short names and adapt the middle to the available column', () => {
  for (const path of ['', '/', './notes.md', '/Users/yk/work/wuwei', 'C:\\Work\\notes\\']) {
    assert.equal(formatPath(path), path)
  }
  assert.equal(formatPath(example, example.length), example)
  assert.equal(formatPath(example), 'projects/…/unifyQuery/00.esMappingCache.md')
  assert.equal(formatPath(example, 24), '…/00.esMappingCache.md')
})

test('path labels retain roots, Windows separators, trailing slashes and wide characters', () => {
  assert.equal(formatPath('/Users/yk/work/wuwei', 19), '/Users/…/work/wuwei')
  assert.equal(formatPath('C:\\Users\\yk\\work\\wuwei\\a.log', 19), 'C:\\…\\wuwei\\a.log')
  assert.equal(formatPath('/first/second/subfinal/final/', 24), '/first/…/subfinal/final/')
  const title = '团队/文档/稿件/设计规范/第十版.md'
  assert.equal(formatPath(title, 32), '团队/…/设计规范/第十版.md')
  assert.equal(formatPath(title, 24), '团队/…/第十版.md')
})

test('a single long filename retains its extension and intact Unicode characters', () => {
  const filename = '📘Kubernetes in Action, Second Edition.pdf'
  assert.match(formatPath(filename, 20), /^📘K.+….+\.pdf$/u)
  for (let size = 1; size <= filename.length; size++) {
    const label = formatPath(filename, size)
    assert.ok(label.isWellFormed())
    assert.ok(Array.from(label).length <= size)
  }
})
