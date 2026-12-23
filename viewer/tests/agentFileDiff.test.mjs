import assert from 'node:assert/strict'
import test from 'node:test'
import {agentFileDiff} from '../src/agentFileDiff.ts'

test('双栏对比按共同内容对齐，插入或删除行不影响后续行', () => {
  for (const [label, left, right, count] of [
    ['一致', 'a\nb', 'a\nb', 0],
    ['新增', 'a\nb', 'a\nx\nb', 1],
    ['删除', 'a\nx\nb', 'a\nb', 1],
    ['多处变动', 'a\nlocal\nkeep\nx', 'a\nremote\nkeep\ny', 2],
    ['空行', 'a\n\nb', 'a\nb', 1],
    ['大文件保留共同首尾', 'a\n' + 'L\n'.repeat(1100) + 'end', 'a\n' + 'R\n'.repeat(1100) + 'end', 1100],
  ]) {
    const rows = agentFileDiff(left, right)
    assert.equal(rows.filter(r => r.changed).length, count, label)
    for (const [key, original] of [['left', left], ['right', right]]) {
      assert.equal(rows.map(r => r[key]).filter(s => s !== undefined).join('\n'), original, label)
    }
  }
})
