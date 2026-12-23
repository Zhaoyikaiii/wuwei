import assert from 'node:assert/strict'
import test from 'node:test'
import {conflictParts, inScope, retryDelay, scopePaths, unmerged, validScope} from '../src/gitWorkflow.ts'
import {checkEntry, skillVersion} from '../src/agentHealth.ts'
import {sanitizePrefs, writingChange} from '../src/writingPreferences.ts'

test('sync scope preview matches literal paths, excluded subtrees and size limits', () => {
  // Windows 输入归一化，只按完整路径段匹配。根目录和父目录不能误变成全库。
  const scope = {include: scopePaths('笔记\\\n笔记/\nREADME.md'), exclude: ['笔记/private'], max_mib: 1}
  assert.deepEqual(scope.include, ['笔记', 'README.md'])
  assert.ok(validScope(scope))
  for (const path of ['../笔记', '/', 'C:\\笔记', 'a//b', '*.md', './x']) {
    assert.ok(!validScope({...scope, exclude: scopePaths(path)}), path)
  }
  for (const [path, size, expected] of [
    ['笔记/private/1.md', 3, false], ['笔记/private2/1.md', 3, true],
    ['笔记本/a.md', 1, false], ['README.md', 1048576, true], ['README.md', 1048577, false],
    ['笔记/a.md', undefined, true],
  ]) assert.equal(inScope(scope, {path, size}), expected, path)
})

test('Git conflict choices preserve CRLF and exclude diff3 base lines', () => {
  const block = '<<<<<<< HEAD\r\nours\r\n||||||| base\r\nold\r\n=======\r\ntheirs\r\n>>>>>>> sha\r\n'
  const text = 'begin\r\n' + block + 'middle\r\n' + block
  const parts = conflictParts(text)
  assert.equal(parts.length, 2)
  assert.equal(parts[0].left, 'ours\r\n')
  assert.equal(parts[0].right, 'theirs\r\n')
  assert.equal(text.slice(parts[0].end, parts[1].start), 'middle\r\n')
  assert.deepEqual(conflictParts('<<<<<<< HEAD\n'+block), [])
  for (const x of ['AA','DD','AU','UA','UU','UD','DU']) assert.ok(unmerged(x))
  assert.ok(!unmerged('M'))
})

test('only temporary network errors get bounded retries', () => {
  assert.deepEqual([0,1,2,3].map(n => retryDelay('拉取失败 · connection reset', n)), [15,30,60,0])
  for (const msg of ['拉取失败 · permission denied', '推送失败 · rejected', '合并未完成 · timed out']) assert.equal(retryDelay(msg, 0), 0)
})

test('agent entry checks validate skill metadata and masked MCP entries', () => {
  assert.ok(checkEntry(true, '# Skill'))
  assert.equal(checkEntry(true, '---\nname: test\ndescription: help\n---\nHow to use'), '')
  assert.equal(checkEntry(false, '[mcp_servers.test]\ncommand = "tool"'), '')
  assert.ok(checkEntry(false, '[mcp_servers.test]\nenabled = true'))
})

test('Skill versions use declared metadata without guessing from the title', () => {
  for (const [source, version] of [['metadata:\n  version: "1.5.2"', '1.5.2'], ['version: 3', '3'], ['name: demo', ''], ['version: [', '']]) {
    assert.equal(skillVersion('---\n' + source + '\n---\n# v7.0'), version)
  }
})

test('reading preferences accept system font names and clamp line height', () => {
  assert.deepEqual(writingChange('family',' 微软雅黑 '), {family:'微软雅黑'})
  assert.equal(sanitizePrefs({leading: 999, family: 'url(a)'}).leading, 240)
  assert.equal(sanitizePrefs({family: 'url(a)'}).family, '')
})
