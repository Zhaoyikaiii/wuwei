import test from 'node:test'
import assert from 'node:assert/strict'
import {buildZedHref, defaultZedTarget, zedTagLabel} from '../src/zedLinks.ts'

test('cross-OS remote machines default to Zed SSH remote URIs while same-OS Windows stays local', () => {
  const linuxFromWin = defaultZedTarget({machine: 'workspace', machineOs: 'linux', samplePath: '/data/workspace/wuwei', clientOs: 'windows'})
  assert.deepEqual(linuxFromWin, {mode: 'ssh', sshHost: 'workspace', machine: 'workspace'})
  assert.equal(
    buildZedHref('/data/workspace/wuwei/hostd/src/ws_client.rs', {line: '42', target: linuxFromWin}),
    'zed://ssh/workspace/data/workspace/wuwei/hostd/src/ws_client.rs:42',
  )
  assert.equal(zedTagLabel(linuxFromWin), 'Zed · workspace')

  const macFromWin = defaultZedTarget({machine: 'ykmac-mini', machineOs: 'darwin', samplePath: '/Users/yk/work/wuwei', clientOs: 'windows'})
  assert.equal(
    buildZedHref('/Users/yk/work/wuwei/main.go', {target: macFromWin}),
    'zed://ssh/ykmac-mini/Users/yk/work/wuwei/main.go',
  )

  const winFromWin = defaultZedTarget({machine: 'windows', machineOs: 'windows', samplePath: 'D:\\workspace\\TheForest', clientOs: 'windows'})
  assert.deepEqual(winFromWin, {mode: 'local', machine: 'windows'})
  assert.equal(
    buildZedHref('D:\\workspace\\TheForest\\README.md', {target: winFromWin}),
    'zed://file/D:/workspace/TheForest/README.md',
  )
  assert.equal(zedTagLabel(winFromWin), 'Zed')
})

test('custom SSH alias overrides host and rejects unsafe host characters', () => {
  assert.equal(
    buildZedHref('/data/workspace/wuwei', {target: {mode: 'ssh', sshHost: 'root@devbox-1', machine: 'workspace'}}),
    'zed://ssh/root@devbox-1/data/workspace/wuwei',
  )
  assert.equal(
    buildZedHref('/data/workspace/wuwei', {target: {mode: 'ssh', sshHost: 'bad host;rm -rf /', machine: 'workspace'}}),
    'zed://file/data/workspace/wuwei',
  )
})
