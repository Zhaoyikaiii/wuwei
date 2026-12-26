// @vitest-environment jsdom
import {AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessage} from '@assistant-ui/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {HerdrActivity, HerdrActivityUI} from '../src/HerdrActivity'
import {setLanguage} from '../src/i18n'
import {PersonalAgentPanel} from '../src/PersonalAgentPanel'

let root: Root, client: QueryClient
class Stream extends EventTarget {
  static latest: Stream
  constructor() { super(); Stream.latest = this }
  close() {}
}
const state = {active_turn_id: 'u', state: 'working', activity: 'notes', queued_count: 0}
const user = {id: 'u', role: 'user', status: 'running', content: 'Search', time: new Date().toISOString()}
const first = {name: 'vault_lookup', state: 'started', started_ms: 1000}
const rows = () => [...document.querySelectorAll('.execution-events li')].map(row => row.textContent)
const toggle = () => document.querySelector<HTMLButtonElement>('.herdr-activity-toggle')!
async function emit(name: string, data: unknown) {
  await act(async () => { Stream.latest.dispatchEvent(new MessageEvent(name, {data: JSON.stringify(data)})) })
}

beforeEach(() => {
  setLanguage('zh-CN')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', 'http://viewer.test')
  vi.stubGlobal('EventSource', Stream)
  vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/config')
    ? {config: {ignored_paths: []}} : {skills: [], agents: []}))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  HTMLElement.prototype.scrollTo = vi.fn()
  client = new QueryClient()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('keeps live tool progress across queue updates and replaces it with the persisted trace', async () => {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PersonalAgentPanel activeNote="" groupId="" groupName="" selection="" close={vi.fn()} />
  </QueryClientProvider>))
  await emit('snapshot', {...state, messages: [user], streaming_text: '', tools: [first]})
  expect(toggle().textContent).toContain('正在调用 vault_lookup')
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  await act(async () => toggle().click())
  await emit('state', {...state, queued_count: 1})
  expect(rows()[0]).toContain('开始调用 vault_lookup')
  const tools = [
    {...first, state: 'completed', completed_ms: 1000},
    {...first, state: 'failed', completed_ms: 2100},
    {name: 'read_note', started_ms: 2200, state: 'stopped', completed_ms: 2300},
  ]
  await emit('state', {...state, tools})
  expect(toggle().textContent).toContain('工具调用 3 次')
  expect(rows()[0]).toContain('vault_lookup 调用完成0 ms')
  expect(rows()[1]).toContain('vault_lookup 调用失败1.1 s')
  expect(rows()[2]).toContain('read_note · 已停止100 ms')
  await emit('message', {id: 'a', turn_id: 'u', role: 'assistant', time: user.time, content: '', status: 'stopped', tools})
  await emit('state', {...state, active_turn_id: 'next'})
  expect(document.querySelectorAll('.personal-tool-trace')).toHaveLength(1)
  expect(toggle().getAttribute('aria-expanded')).toBe('false')
  await act(async () => toggle().click())
  expect(rows()).toHaveLength(3)
  await emit('cleared', {})
  expect(toggle()).toBeNull()
})

function Receipt() {
  const runtime = useExternalStoreRuntime<ThreadMessage>({messages: [], onNew: async () => {}})
  return <AssistantRuntimeProvider runtime={runtime}>
    <HerdrActivityUI />
    <HerdrActivity since={1000} data={{
      agent: {id: 'a', machine: 'local', provider: 'codex', state: 'working'}, observed_ms: 3000,
      events: [{kind: 'status', state: 'working', at: 1500}],
      tools: [
        {name: 'old', started_ms: 900, state: 'completed', completed_ms: 1100},
        {name: 'search', started_ms: 1000, state: 'completed', completed_ms: 1200},
        {name: 'read', started_ms: 1700, state: 'started'},
      ],
    }} />
  </AssistantRuntimeProvider>
}

test('merges structured Codex tools with session events and excludes calls predating the message', async () => {
  await act(async () => root.render(<Receipt />))
  await act(async () => toggle().click())
  expect(rows()).toHaveLength(3)
  expect(rows()[0]).toContain('search 调用完成200 ms')
  expect(rows()[1]).toContain('工作中')
  expect(rows()[2]).toContain('开始调用 read')
})
