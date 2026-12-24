import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const require = createRequire(import.meta.url)
const {validateCommitMessage} = require('./commit-msg.cjs')
const {classifyFile, countLines, evaluateFile, formatDelta} = require('./check-size.cjs')

test('accepts standard Conventional Commits headers', () => {
  for (const msg of [
    'feat(hostd): auto-provision remote wuwei-hostd over SSH',
    'fix: prevent duplicate event sequence after daemon restart',
    'refactor(acp)!: route Herdr discovery through wuwei-hostd',
    'chore(ci/release): add 5-platform hostd build matrix',
    'docs: update Chinese README\n\n# commented line\nBody text.',
    '\n# leading git comment\ntest(viewer): verify SSE reconnection',
  ]) {
    const res = validateCommitMessage(msg)
    assert.equal(res.ok, true, `expected valid: ${msg} -> ${res.reason}`)
  }
})

test('accepts standard Git auto-generated headers', () => {
  for (const msg of [
    "Merge branch 'feat/hostd' into main",
    'Merge pull request #42 from Zhaoyikaiii/feat-hostd',
    'Revert "feat(hostd): temporary experiment"',
    'fixup! feat(hostd): auto-provision remote wuwei-hostd',
    'squash! fix(acp): fallback when disabled',
  ]) {
    assert.equal(validateCommitMessage(msg).ok, true, `expected exempt: ${msg}`)
  }
})

test('rejects non-conventional commit headers', () => {
  for (const msg of [
    '',
    '# only comments\n',
    'add hostd support',
    'FEAT(hostd): uppercase type',
    'feat(hostd):missing space',
    'unknown(hostd): unsupported type',
    'feat(): empty scope',
    'feat(bad scope): spaces in scope',
    'feat: ',
  ]) {
    assert.equal(validateCommitMessage(msg).ok, false, `expected invalid: ${JSON.stringify(msg)}`)
  }
})

test('check-size classifies source languages and excludes generated or test files', () => {
  assert.equal(classifyFile('internal/index/rules.go'), 'go')
  assert.equal(classifyFile('hostd/src/server.rs'), 'rust')
  assert.equal(classifyFile('viewer/src/App.tsx'), 'ts')
  assert.equal(classifyFile('scripts/pre-commit.cjs'), 'js')
  assert.equal(classifyFile('viewer/src/style.css'), 'css')

  for (const ignored of [
    'internal/index/rules_test.go',
    'internal/hostpb/wuwei/host/v1/host.pb.go',
    'internal/acp/testdata/herdrpeer/main.go',
    'viewer/src/mygo.ts',
    'viewer/src/locales/en.ts',
    'viewer/tests/walk.test.mjs',
    'scripts/hooks.test.mjs',
    'README.md',
  ]) {
    assert.equal(classifyFile(ignored), null, `expected ignored: ${ignored}`)
  }
})

test('check-size flags oversized files with severity and line delta', () => {
  assert.equal(countLines('a\nb\nc\n'), 3)
  assert.equal(countLines(''), 0)

  const ok = evaluateFile('internal/index/small.go', 'line\n'.repeat(100))
  assert.equal(ok, null)

  const warn = evaluateFile('internal/index/mid.go', 'line\n'.repeat(650), 620)
  assert.equal(warn?.severity, 'warn')
  assert.equal(warn?.delta, 30)
  assert.equal(formatDelta(warn?.delta), ' (+30)')

  const high = evaluateFile('hostd/src/big.rs', 'line\n'.repeat(1100), 1120)
  assert.equal(high?.severity, 'high')
  assert.equal(high?.delta, -20)
  assert.equal(formatDelta(high?.delta), ' (-20)')
})
