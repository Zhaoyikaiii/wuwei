import test from 'node:test'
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
