import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {runInNewContext} from 'node:vm'

const script = readFileSync(new URL('../src/notificationWorker.js', import.meta.url), 'utf8')
const base = 'https://example.org/wuwei/'

async function tap(...pages) {
  const actions = []
  const clients = {
    matchAll: async () => pages.map(path => ({
      url: base + path,
      postMessage: message => actions.push([path, message]),
      focus: () => actions.push([path, 'focus']),
    })),
    openWindow: url => actions.push(['open', url]),
  }
  let click, done
  const self = {clients, location:{href:base + 'assets/notificationWorker.js'},
    addEventListener: (type, handler) => { if (type === 'notificationclick') click = handler }}
  runInNewContext(script, {self, URL})
  click({notification:{close() {}}, waitUntil: promise => { done = promise }})
  await done
  return actions
}

test('notification taps prefer the inbox, then an app tab, and leave explicit deep links alone', async () => {
  assert.deepEqual(await tap('', '?view=inbox'), [['?view=inbox', 'wuwei:open-inbox'], ['?view=inbox', 'focus']])
  assert.deepEqual(await tap('personal', ''), [['', 'wuwei:open-inbox'], ['', 'focus']])
  assert.deepEqual(await tap('personal', '?view=kanban'), [['open', base + '?view=inbox']])
})
