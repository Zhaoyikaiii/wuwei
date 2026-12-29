import assert from 'node:assert/strict'
import test from 'node:test'
import {setLanguage} from '../src/i18n.ts'
import {executionLabel} from '../src/toolActivity.ts'

test('describes redacted Codex wrappers without evaluating their contents', () => {
  setLanguage('zh-CN')
  const describe = text => executionLabel('exec', text)
  assert.equal(describe("text(await tools.exec_command({cmd:'pwd; git status --short; cat AGENT.md'}))"),
    '检查 Git 工作区状态 · 读取 AGENT.md')
  assert.equal(describe("await eval(load('shell'))(`rg -n 'botProblem' viewer/src; head -20 internal/acp/bot.go`)"),
    '搜索「botProblem」 · 读取 bot.go')
  assert.equal(describe('await eval(load("shell"))(`ssh -o BatchMode=yes -i /private/key cloud \'systemctl --user status app\'`)'),
    '检查远程服务状态 · cloud')
  assert.equal(describe("await tools.web__run({open:[{ref_id:'https://www.example.com/article?q=private'}]})"),
    '查阅网页 · example.com')
  assert.equal(describe('await tools.apply_patch(`*** Begin Patch\n*** Update File: src/App.tsx\n*** End Patch`)'), '修改 App.tsx')
  assert.equal(describe('throw Error("do not evaluate this")'), '运行 JavaScript 脚本')
  assert.equal(describe("await tools.exec_command({cmd:`rg -n 'herdrProviders|herdrAgentPath' internal/acp`})"), '搜索「herdrProviders」等内容')
  assert.equal(executionLabel('exec_command', 'TMPDIR=/var/tmp go test ./internal/acp'), '运行 Go 测试')
  assert.equal(describe('•••'), '')
})

test('keeps tool descriptions, localizes labels, and does not infer a result from command text', () => {
  setLanguage('en')
  assert.equal(executionLabel('Bash', 'go test ./...', 'Verify the login prompt'), 'Verify the login prompt')
  assert.equal(executionLabel('exec_command', 'npm --prefix viewer run test:browser'), 'Run browser tests')
  assert.equal(executionLabel('exec', 'await tools.exec_command({cmd:"go test ./..."})'), 'Run Go tests')
  assert.equal(executionLabel('exec', 'await tools.web__run({search_query:[]})'), 'Search the web')
  assert.equal(executionLabel('Bash', 'echo "do not run git status; go test ./..."'), '')
})
