import assert from 'node:assert/strict'
import test from 'node:test'
import {filterMarks, findQuote, markMarkdown, knowledgeBody, nextReview} from '../src/annotationModel.ts'
import {packPdfMarks} from '../src/pdfMarks.ts'

const text = {id: 'a', page: 2, lines: [2, 1, 2, 3, 4], source_hash: 'v1', color: 'green', note: '', quote: 'Pods'}
const sets = [
  {path: 'Demo.md', items: [{id: 'b', line: 8, quote: 'foo\nbar', note: 'How?'}, {id: 'c', line: 9, quote: 'hello', note: 'Why?', resolved: true}]},
  {path: 'K8s book.pdf', source_hash: 'v2', items: [text]},
]
test('group mark search, status, Markdown and stale PDF version', () => {
  const pending = filterMarks(sets, 'pending', '')
  assert.deepEqual(pending.map(r => r.mark.id), ['b'])
  assert.match(markMarkdown(pending), /> foo\n> bar\n\n- \[ \] How\?/)
  assert.match(markMarkdown(filterMarks(sets, 'comment', 'why')), /- \[x\] Why\?/)
  const book = filterMarks(sets, 'highlight', 'k8s')
  assert.equal(book[0].stale, true)
  assert.match(markMarkdown(book), /K8s%20book.pdf#page=2/)
  assert.deepEqual([...packPdfMarks([text], 'a', 'v2')], [])
  assert.deepEqual([...packPdfMarks([text], 'a', 'v1')], [0, 6, ...text.lines])
})
test('moved Markdown excerpts need a unique match or unambiguous context', () => {
  assert.equal(findQuote('x this', {quote: 'this'}), 2)
  assert.equal(findQuote('a this b this', {quote: 'this'}), -1)
  assert.equal(findQuote('a this b this', {quote: 'this', context: 'b  […] '}), 9)
  assert.equal(findQuote('a this a this', {quote: 'this', context: 'a  […] '}), -1)
})

test('review schedule, discussion search and return link keep the original annotation ID', () => {
  const m = {...text, replies: [{question: 'How?', answer: 'Discussion'}]}
  const review = nextReview(m, false, 1)
  assert.equal(review.review_at, 600001)
  assert.equal(nextReview(m, true, 1).review_at, 604800001)
  const rows = filterMarks([{path: 'Book.pdf', items: [m, review]}], 'review', 'discussion')
  assert.equal(rows.length, 1)
  const body = knowledgeBody('Books/K8s 2.pdf', m)
  assert.match(body, /K8s%202.pdf#page=2&wuwei-mark=a/)
  assert.match(body, /Discussion/)
})
