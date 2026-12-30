import test from 'node:test'
import {machineOption, platformDetails, terminalCounts, versionCounts} from '../src/machineModel.ts'
import {QueryClient} from '@tanstack/react-query'
import {Desktop} from '../src/mygo.ts'
import {autoRepair, managedClient, repairKey} from '../src/mcpRepair.ts'
import assert from 'node:assert/strict'
import {summarizeMCPStatus} from '../src/useMCPStatus.ts'

const peer = {name:'workspace', host:'workstation', transport:'ws', state:'connected', mcp_port:53717}

test('MCP status shows the server and live WebSocket clients', () => {
  assert.equal(summarizeMCPStatus(null).tone, 'off')
  assert.equal(summarizeMCPStatus({available:false, clients:[peer]}).tone, 'error')
  assert.equal(summarizeMCPStatus({available:true, clients:[]}).label, 'MCP')
  const connected = summarizeMCPStatus({available:true, clients:[peer, {...peer, name:'probe', collect_only:true}]})
  assert.equal(connected.tone, 'ok')
  assert.equal(connected.label, '1 MCP')
  assert.equal(summarizeMCPStatus({available:true, clients:[peer, {...peer, state:'connecting'}]}).label, '1 MCP')
  assert.doesNotMatch(connected.tooltip, /probe/)
  assert.match(connected.tooltip, /workspace .*WS .*127.0.0.1:53717/)
})

test('automatic MCP repair is scoped to the connected client, deduplicated and verified', async t => {
  assert.equal(managedClient(peer), true)
  for (const override of [{transport:'local'}, {mcp_port:0}, {state:'connecting'}, {collect_only:true}]) {
    assert.equal(managedClient({...peer, ...override}), false)
  }
  const key = repairKey(peer, 'codex')
  assert.notEqual(key, repairKey({...peer, host:'other'}, 'codex'))
  assert.notEqual(key, repairKey(peer, 'cursor'))
  let enabled = true
  globalThis.localStorage = {getItem: k => enabled && k === key ? 'true' : null}
  const cache = new QueryClient()
  t.after(() => {cache.clear(); delete globalThis.localStorage})
  const actions = []
  let status = 'both'
  t.mock.method(Desktop, 'manageAgentFiles', async req => {
    assert.equal(req.auto_target, 'http://127.0.0.1:53717/mcp')
    assert.equal(req.name, 'wuwei')
    actions.push(req.action)
    return req.action === 'list' ? {wuwei_status:status} : {backup:'saved'}
  })
  const run = () => autoRepair(cache, peer, 'codex')
  await Promise.all([run(),run()])
  assert.deepEqual(actions, ['list','repair-wuwei','probe'])
  for (status of ['matched','custom','disabled',undefined]) {
    actions.length = 0
    await run()
    assert.deepEqual(actions, ['list'])
  }
  enabled = false
  status = 'auth'
  actions.length = 0
  await run()
  assert.deepEqual(actions, ['list'])
})

test('machine labels use the OS, keeping Windows and WSL with identical host names distinct', () => {
  assert.equal(machineOption({name:'desk', host:'pc', os:'windows'}), 'desk · Windows')
  assert.equal(machineOption({name:'linux', host:'pc', os:'wsl'}), 'linux · WSL')
  assert.equal(platformDetails({os:'macos', arch:'aarch64'}), 'macOS · arm64')
  assert.equal(platformDetails({os:'linux', arch:'amd64'}), 'Linux · x64')
  assert.equal(machineOption({name:'desk'}), 'desk')
})

test('machine totals include unbound terminals without counting exited terminals or other vaults as current', () => {
  const {live, current, machines} = terminalCounts([
    {terminal:{address:'t1'}, current_vault:true},
    {terminal:{address:'a/t1',machine:'a',state:'live'}, current_vault:false},
    {terminal:{address:'a/t2',machine:'a',state:'finished'}, current_vault:true},
    {terminal:{address:'offline/t1',machine:'offline',state:'live'}, current_vault:true},
  ], new Set(['a']))
  assert.equal(live, 2)
  assert.equal(current, 1)
  assert.deepEqual([...machines], [['',1], ['a',1]])
})

test('hostd comparisons ignore the Herdr version and count unreported versions separately', () => {
  const clients = [{version:'0.1.0'}, {hostd_version:'0.1.0'}, {hostd_version:'0.1.0+feedback.1'}, {hostd_version:'0.1.0-rc.1'}]
  assert.deepEqual(versionCounts(clients, '0.1.0'), {matched:2, different:1, unknown:1})
})
