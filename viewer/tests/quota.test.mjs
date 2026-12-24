import {test} from 'node:test'
import assert from 'node:assert/strict'
import {quotaWindows, quotaProvider} from '../src/quota.ts'

test('quota follows CLI identity, ignoring the runtime executable', () => {
  assert.equal(quotaProvider('herdr:agy', 'node.exe', 'codex'), 'agy')
  assert.equal(quotaProvider('node.exe', '/bin/codex', 'agy'), 'codex')
  assert.equal(quotaProvider('claude', 'codex'), 'claude')
})

test('quota keeps zero, skips expired windows and never substitutes another model group', () => {
  const rows = [
    {window:'weekly', group:'Gemini Models', remaining_percent:0},
    {window:'weekly', group:'Claude and GPT models', remaining_percent:63},
    {window:'5h', group:'Claude and GPT models', remaining_percent:12, reset_time:'2026-12-20T00:00:00Z'},
  ]
  const read = (model, day) => quotaWindows(rows, model, Date.parse(day)).map(w => w.percent)
  assert.deepEqual(read('gemini', '2026-12-19'), [undefined, 0])
  assert.deepEqual(read('claude', '2026-12-19'), [12, 63])
  assert.deepEqual(read('gpt', '2026-12-20'), [undefined, 63])
})
