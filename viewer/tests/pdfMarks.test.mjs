import assert from 'node:assert/strict'
import test from 'node:test'
import {packPdfMarks} from '../src/pdfMarks.ts'

test('PDF annotations keep the list index and page-space geometry used by Darkline', async t => {
  const page = {id: 'p', page: 2, note: '检查图示', quote: ''}
  const text = {id: 't', page: 3, note: '', quote: 'text', lines: [3, 1, 2, 3, 4]}
  // 整页批注不绘制矩形，但仍占据列表位置。跨页选区每一行指向同一条批注。
  for (const [name, marks, expected] of [
    ['whole page', [page], []],
    ['highlight after a page note', [page, text], [1, 0, 3, 1, 2, 3, 4]],
    ['one comment across pages', [{...text, note: '多页', lines: [...text.lines, 4, 3, 2, 5, 4]}],
      [0, 1, 3, 1, 2, 3, 4, 0, 1, 4, 3, 2, 5, 4]],
  ]) await t.test(name, () => assert.deepEqual(Array.from(packPdfMarks(marks)), expected))
})
