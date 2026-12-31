import test from 'node:test'
import assert from 'node:assert/strict'
import {approvalOptions, approvalProvider} from '../src/sessionApproval.ts'
import {agentLaunch, preferredBotHost} from '../src/machineBot.ts'
import {launchArgs} from '../src/workspaceTerminal.ts'

test('each Agent receives only its own native session flags before the initial prompt', () => {
  const cases = [
    ['codex', 'auto', ['--approve-for-me']],
    ['agy', 'auto', ['--mode', 'auto']],
    ['agy', 'edits', ['--mode', 'accept-edits']],
    ['claude', 'auto', ['--permission-mode', 'auto']],
    ['claude', 'edits', ['--permission-mode', 'acceptEdits']],
    ['gemini', 'edits', ['--approval-mode', 'auto_edit']],
  ]
  for (const [provider, mode, args] of cases) {
    const engine = {provider, model: 'test-model'}
    const prompt = 'inspect work'
    const interactive = provider === 'gemini' ? ['-i'] : []
    assert.deepEqual(agentLaunch(engine, prompt, mode), {
      command: provider, args: ['--model', 'test-model', ...args, ...interactive], prompt,
    })
    assert.deepEqual(agentLaunch(engine, prompt).args, ['--model', 'test-model', ...interactive])
    assert.deepEqual(agentLaunch({provider, model: ''}, '', mode).args, args)
  }
  assert.throws(() => agentLaunch({provider: 'gemini'}, '', 'auto'), /Unsupported/)
  assert.throws(() => agentLaunch({provider: 'codex'}, '', 'edits'), /Unsupported/)
})

test('only offer native modes and account for older Claude builds reported by a machine', () => {
  assert.deepEqual(approvalOptions('custom'), [])
  assert.deepEqual(approvalOptions('gemini'), [{mode: 'edits', disabled: false}])
  assert.deepEqual(approvalOptions('claude', '2.1.17 (Claude Code)'), [
    {mode: 'auto', disabled: true}, {mode: 'edits', disabled: false},
  ])
  for (const version of ['2.1.111', 'v2.2.0', '3.0.1', undefined]) {
    assert.equal(approvalOptions('claude', version)[0].disabled, false)
  }
})

test('explicit session modes replace legacy YOLO and never modify custom commands or shell', () => {
  const profile = {machine: 'workspace', yolo: true}
  const launch = (command, mode) => launchArgs('/vault', profile, 'workspace', command, mode)
  assert.deepEqual(launch('codex', 'auto'), ['--approve-for-me'])
  assert.deepEqual(launch('claude', 'edits'), ['--permission-mode', 'acceptEdits'])
  assert.deepEqual(launch('agy', 'auto'), ['--mode', 'auto'])
  assert.deepEqual(launch('gemini', 'edits'), ['--approval-mode', 'auto_edit'])
  assert.deepEqual(launch('codex', 'default'), ['--dangerously-bypass-approvals-and-sandbox'])
  for (const cmd of ['', 'shell', 'echo agy', 'codex --help', '/bin/agy', 'constructor', '__proto__']) {
    assert.equal(approvalProvider(cmd), undefined)
    assert.equal(launch(cmd, 'auto'), undefined)
  }
})

test('preferredBotHost selects an available online peer when local server has no installed CLIs', () => {
  const now = Date.now()
  const hosts = [
    {id: 'local', online: true},
    {id: 'older', online: true, device: {bot_upgrade_required: true, metrics: {sample_ms: now, agents: {codex: {installed: true}}}}},
    {id: 'offline', online: false, device: {metrics: {sample_ms: now, agents: {codex: {installed: true}}}}},
    {id: 'workspace', online: true, device: {metrics: {sample_ms: now, agents: {codex: {installed: true}, agy: {installed: true}}}}},
  ]
  // Local has codex installed -> stays on local.
  assert.equal(preferredBotHost(hosts, {config: {}, local_bot_clis: {codex: true}}), 'local')
  // Local has zero CLIs (cloud hub) -> picks online usable peer, skipping older/offline.
  assert.equal(preferredBotHost(hosts, {config: {}, local_bot_clis: {codex: false, claude: false, gemini: false, agy: false}}), 'workspace')
  // Last-used session machine is preferred when online and usable, even if local has CLIs.
  assert.equal(preferredBotHost(hosts, {config: {}, local_bot_clis: {codex: true}}, 'workspace'), 'workspace')
  // Offline or upgrade-required remembered machine falls back cleanly to an available host.
  assert.equal(preferredBotHost(hosts, {config: {}, local_bot_clis: {codex: false}}, 'offline'), 'workspace')
  assert.equal(preferredBotHost(hosts, {config: {}, local_bot_clis: {codex: false}}, 'older'), 'workspace')
  // Before local_bot_clis is known -> does not guess.
  assert.equal(preferredBotHost(hosts, {config: {}}), undefined)
})
