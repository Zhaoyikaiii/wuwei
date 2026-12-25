import test from 'node:test'
import {QueryClient} from '@tanstack/react-query'
import {Desktop} from '../src/mygo.ts'
import {autoRepair, managedTunnel, repairKey} from '../src/mcpRepair.ts'
import assert from 'node:assert/strict'
import {summarizeMCPStatus, tunnelStateLabel, tunnelTone} from '../src/useMCPTunnels.ts'

test('summarizeMCPStatus reflects local MCP and managed remote tunnel states', () => {
  assert.equal(summarizeMCPStatus(null).tone, 'off')

  const localOnly = summarizeMCPStatus({
    available: true,
    url: 'http://127.0.0.1:4318/mcp',
    port: 4318,
    tunnels: [],
  })
  assert.equal(localOnly.tone, 'ok')
  assert.equal(localOnly.label, 'MCP')

  const connected = summarizeMCPStatus({
    available: true,
    url: 'http://127.0.0.1:4318/mcp',
    port: 4318,
    tunnels: [
      {name: 'workspace', target: 'workspace', enabled: true, local_port: 4318, remote_port: 4318, state: 'connected'},
      {name: 'disabled-box', target: 'box', enabled: false, local_port: 4318, remote_port: 4318, state: 'disabled'},
    ],
  })
  assert.equal(connected.tone, 'ok')
  assert.equal(connected.label, 'MCP 1/1')
  assert.equal(connected.connectedCount, 1)
  assert.equal(connected.enabledCount, 1)

  const reconnecting = summarizeMCPStatus({
    available: true,
    url: 'http://127.0.0.1:4318/mcp',
    port: 4318,
    tunnels: [
      {name: 'workspace', target: 'workspace', enabled: true, local_port: 4318, remote_port: 4318, state: 'reconnecting', error: 'Connection timed out'},
    ],
  })
  assert.equal(reconnecting.tone, 'warn')
  assert.equal(reconnecting.label, 'MCP 0/1')
  assert.match(reconnecting.tooltip, /Connection timed out/)

  const errored = summarizeMCPStatus({
    available: true,
    url: 'http://127.0.0.1:4318/mcp',
    port: 4318,
    tunnels: [
      {name: 'workspace', target: 'workspace', enabled: true, local_port: 4318, remote_port: 4318, state: 'error', error: 'Permission denied'},
    ],
  })
  assert.equal(errored.tone, 'error')
  assert.equal(errored.errorCount, 1)

  assert.equal(tunnelTone({enabled: true, state: 'connected'}), 'ok')
  assert.equal(tunnelTone({enabled: true, state: 'connecting'}), 'warn')
  assert.equal(tunnelTone({enabled: true, state: 'error'}), 'error')
  assert.equal(tunnelTone({enabled: false, state: 'disabled'}), 'off')
  assert.ok(tunnelStateLabel({enabled: true, state: 'connected', external: true}).length > 0)
})

test('automatic MCP repair is scoped to the managed SSH target, deduplicated and verified', async t => {
  const tunnel = {name: 'workspace', target: 'ssh-alias', enabled: true, state: 'connected', remote_port: 53717}
  assert.equal(managedTunnel(tunnel), true)
  for (const override of [{external:true}, {enabled:false}, {state:'connecting'}, {target:''}]) {
    assert.equal(managedTunnel({...tunnel, ...override}), false)
  }
  const key = repairKey(tunnel, 'codex')
  assert.notEqual(key, repairKey({...tunnel, target:'other'}, 'codex'))
  assert.notEqual(key, repairKey(tunnel, 'cursor'))
  let enabled = true
  globalThis.localStorage = {getItem: k => enabled && k === key ? 'true' : null}
  const cache = new QueryClient()
  t.after(() => {cache.clear(); delete globalThis.localStorage})
  const actions = []
  let status = 'both'
  t.mock.method(Desktop, 'manageAgentFiles', async req => {
    assert.equal(req.auto_target, tunnel.target)
    assert.equal(req.name, 'wuwei')
    actions.push(req.action)
    return req.action === 'list' ? {wuwei_status:status} : {backup:'saved'}
  })
  const run = () => autoRepair(cache, tunnel, 'codex')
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
