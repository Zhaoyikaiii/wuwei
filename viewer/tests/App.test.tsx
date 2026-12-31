// @vitest-environment jsdom
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {act, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import App from '../src/App'
import {useView} from '../src/store'
import {tr} from '../src/i18n'

vi.mock('../src/GlobalCanvas', () => ({default: ({canvasControls}: {
  canvasControls: ReactNode
}) => <div className="canvas-toolbar">{canvasControls}</div>}))
vi.mock('../src/useToolbarBubble', () => ({useToolbarBubble: () => ({})}))

let client: QueryClient, root: Root
const pending: AbortSignal[] = []
const enter = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', {bubbles: true}))
})
const press = (code: string, ctrlKey = false) => act(async () => {
  window.dispatchEvent(new KeyboardEvent('keydown', {code, ctrlKey, cancelable: true}))
})
async function openVault() {
  await enter(document.querySelector('.vault-open input')!, '/work')
  await act(async () => document.querySelector<HTMLButtonElement>('.vault-open button')!.click())
  await act(async () => { await vi.advanceTimersByTimeAsync(32) })
}
const board = () => document.querySelector<HTMLButtonElement>(`button[aria-label="${tr('打开默认看板')}"]`)!
const navButton = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.nav-sidebar :is(.nav-item, .coord-nav-btn, .settings-launch)')).find(b => (b.ariaLabel || b.textContent)?.includes(label))!

beforeEach(async () => {
  try { localStorage.removeItem('wuwei.lastSessionMachine.v1') } catch {}
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', '')
  vi.stubGlobal('EventSource', undefined)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), {matches: false}))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  HTMLElement.prototype.hidePopover = vi.fn()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  useView.setState({mode: 'command', sidebar: null, canvasExplorer: false, canvasDrawer: false})
  let vault = ''
  pending.length = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://test').pathname
    if (path === '/api/query') {
      pending.push(init.signal!)
      return new Promise<Response>(() => {})
    }
    if (path === '/api/library') vault = JSON.parse(String(init.body)).root
    const responses: Record<string, unknown> = {
      '/api/mcp/status': {available: true, port: 4317, clients: []},
      '/api/status': {root: vault, vectors: {}, revision: 1}, '/api/library': {root: vault},
      '/api/graph': {nodes: [], edges: []}, '/api/canvas/view-paths': [],
      '/api/canvas/workspace': {aliases: {}, folders: [], tags: [], relations: [], views: [{name: 'Board', entity: 'task'}],
        schema: JSON.stringify({entities: [{entity: 'task', match: {}, properties: {status: {type: 'enum', values: ['todo', 'done']}}}]})},
      '/api/personal/tracking': {tasks: [], projects: {}, links: []},
      '/api/personal/config': {config: {memory_root: '', ignored_paths: []}, initialized: false, git_status: {is_repo: false}},
      '/api/personal/chat': {state: 'idle', messages: [], active_turn_id: '', activity: '', queued_count: 0, streaming_text: ''},
      '/api/personal/skills': {skills: []},
      '/api/workspace/actions': [], '/api/agent/herdr/inbox': [], '/api/agent/providers': [],
    }
    return Response.json(responses[path] ?? {})
  })
  client = new QueryClient({defaultOptions: {queries: {retry: false}}})
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<QueryClientProvider client={client}><App /></QueryClientProvider>))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  history.replaceState(null, '', '/')
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('the welcome screen exposes settings until a vault opens into the Agent-First command center', async () => {
  expect(document.querySelector('.vault-welcome .language-select select')).not.toBeNull()
  expect(document.querySelector('.nav-sidebar .settings-launch')).not.toBeNull()
  expect(document.querySelector('.nav-section')).toBeNull()
  await openVault()
  expect(document.querySelector('.vault-welcome')).toBeNull()
  expect(document.querySelector('.app-shell')).not.toBeNull()
  expect(document.querySelector('.bot-stream')).not.toBeNull()
  expect(document.querySelector('.mw-avatar, .status-bar')).toBeNull()
  expect(document.querySelector('.mw-switch')).not.toBeNull()
  expect(document.querySelectorAll('.personal-top')).toHaveLength(0)
  expect([...document.querySelectorAll<HTMLElement>('.coord-top-nav .coord-nav-btn')].map(b => b.dataset.nav))
    .toEqual(['agents','workspace','workflows','projects','knowledge','command'])
  expect(document.querySelector('.nav-workbench .bot-rail')).not.toBeNull()
  expect(document.querySelector('.al-section')).toBeNull()
})

test('settings returns to the welcome form without a vault', async () => {
  await act(async () => navButton(tr('设置')).click())
  expect(document.querySelector('.settings-page')).not.toBeNull()
  await act(async () => navButton(tr('返回')).click())
  expect(document.querySelector('.vault-open input')).not.toBeNull()
})

test('search has one entry in the sidebar and remains available when collapsed', async () => {
  await openVault()
  await act(async () => navButton(tr('设置')).click())
  expect(document.querySelector('.stage-bar, .stage-subtitle')).toBeNull()
  expect(document.querySelectorAll('.nav-search-btn')).toHaveLength(1)
  await act(async () => navButton(tr('Agent 会话')).click())
  expect(document.querySelector('.nav-coordinator')).not.toBeNull()
  expect([...document.querySelectorAll<HTMLElement>('.coord-top-nav .coord-nav-btn')].map(b => b.dataset.nav))
    .toEqual(['agents','workspace','workflows','projects','knowledge','command'])
  expect(document.querySelector('.al-section')).not.toBeNull()
  const backToWorkspace = document.querySelector<HTMLButtonElement>('.nav-coordinator [data-nav=workspace]')!
  await act(async () => backToWorkspace.click())
  expect(document.querySelector('.nav-workbench .tw-context')).not.toBeNull()
  const collapse = () => document.querySelector<HTMLButtonElement>('.nav-sidebar .nav-toggle')!
  expect(collapse().getAttribute('aria-expanded')).toBe('true')
  await act(async () => collapse().click())
  expect(collapse().getAttribute('aria-expanded')).toBe('false')
  expect([...document.querySelectorAll<HTMLElement>('.nav-section .nav-item')].map(b => b.dataset.nav))
    .toEqual(['agents','workspace','workflows','projects','knowledge','command'])
  expect(navButton(tr('工作区')).getAttribute('aria-label')).toBe(tr('工作区'))
  expect(navButton(tr('工作区')).querySelector('svg.icon')).not.toBeNull()
  const search = document.querySelector<HTMLButtonElement>(`.nav-sidebar button[aria-label="${tr('搜索与命令')}"]`)!
  await act(async () => search.click())
  expect(document.querySelector('.search-modal')).not.toBeNull()
  await act(async () => collapse().click())
  expect(collapse().getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.nav-workbench .tw-context')).not.toBeNull()
})

test('switching to canvas enables board and inbox shortcuts in an empty vault', async () => {
  await openVault()
  await act(async () => { navButton(tr('工作区')).click() })
  expect(document.querySelector('.tab-workspace')).not.toBeNull()
  await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>('.tw-heading button')).find(b => b.textContent===tr('无限画布'))!.click())
  expect(document.querySelector('.nav-workbench .canvas-sidebar')).not.toBeNull()
  expect(board().dataset.active).toBe('false')
  await press('KeyG')
  await press('KeyB')
  expect(board().dataset.active).toBe('true')
  await press('Space')
  await press('KeyW')
  await press('KeyI')
  expect(document.querySelector('.inbox-trigger')?.getAttribute('aria-expanded')).toBe('true')
})

test.each(['kanban', 'tasks'])('opening a vault honors the %s link', async view => {
  history.replaceState(null, '', '?view=' + view)
  await openVault()
  if (view === 'kanban') expect(board().dataset.active).toBe('true')
  else expect(document.querySelector('.projects-embedded .project-hub')).not.toBeNull()
})

test('file search leaves Tab and Shift+Tab available for focus navigation', async () => {
  await openVault()
  await press('KeyK', true)
  await act(async () => document.querySelector<HTMLButtonElement>('.search-modal [role=tab]')!.click())
  const input = document.querySelector('.search-field input')!
  const views = document.querySelectorAll('.search-quick-views button')
  expect(views.length).toBeGreaterThan(1)
  for (const shiftKey of [false, true]) {
    const tab = new KeyboardEvent('keydown', {key: 'Tab', shiftKey, bubbles: true, cancelable: true})
    await act(async () => { input.dispatchEvent(tab) })
    expect(tab.defaultPrevented).toBe(false)
  }
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', altKey: true, bubbles: true})) })
  expect(views[1].getAttribute('aria-pressed')).toBe('true')
})

test.each(['Escape', 'Close'])('%s dismisses Search and aborts a stalled query', async action => {
  await openVault()
  await press('KeyK', true)
  const dialog = document.querySelector<HTMLDialogElement>('.search-modal')!
  await enter(dialog.querySelector('input')!, 'draft')
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(pending).toHaveLength(1)
  expect(pending[0].aborted).toBe(false)
  const tab = dialog.querySelector<HTMLButtonElement>('[role=tab]')!
  const escape = (isComposing: boolean) => new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true, isComposing})
  await act(async () => { tab.dispatchEvent(escape(true)) })
  expect(dialog.open).toBe(true)
  await act(async () => {
    if (action === 'Escape') tab.dispatchEvent(escape(false))
    else dialog.querySelector<HTMLButtonElement>('.search-field button')!.click()
  })
  expect(dialog.isConnected).toBe(false)
  expect(pending[0].aborted).toBe(true)
})

const chooseMachine = async (machine: string) => act(async () => {
  const select = document.querySelector<HTMLSelectElement>('.mw-switch select')!
  select.value = machine
  select.dispatchEvent(new Event('change', {bubbles: true}))
  await vi.advanceTimersByTimeAsync(32)
})

test('disconnected bots keep their own draft and reenable sending without resubmitting', async () => {
  await openVault()
  const original = globalThis.fetch
  const sends: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.startsWith('/api/personal/chat') && init.method === 'POST') sends.push(url)
    return original(url, init)
  })
  const setOnline = async (online: boolean) => {
    const box = {name: 'devbox', state: online ? 'connected' : 'offline', transport: 'ws'}
    await act(async () => {
      client.setQueryData(['mcp-status', '/work'], {clients: online ? [box] : [], offline: online ? [] : [box]})
      await vi.advanceTimersByTimeAsync(30)
    })
  }

  const input = () => document.querySelector<HTMLTextAreaElement>('.personal-composer textarea')!
  const send = () => document.querySelector<HTMLButtonElement>('.personal-send')!
  await setOnline(true)
  await chooseMachine('devbox')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), 'devbox-only')
    input().dispatchEvent(new Event('input', {bubbles: true}))
    await vi.advanceTimersByTimeAsync(32)
  })
  expect(send().disabled).toBe(false)
  await setOnline(false)
  expect(document.querySelector('.mw-presence')?.textContent).toBe('Offline')
  expect(document.querySelector('.bot-stream [role=alert]')).toBeNull()
  expect(send().disabled).toBe(true)
  expect(input().value).toBe('devbox-only')
  await chooseMachine('local')
  expect(input().value).toBe('')
  await chooseMachine('devbox')
  expect(input().value).toBe('devbox-only')
  await setOnline(true)
  expect(send().disabled).toBe(false)
  expect(sends).toHaveLength(0)
  await act(async () => send().click())
  expect(sends).toEqual(['/api/personal/chat?bot=devbox'])
})

test('saving Bot and Agent models changes only the selected machine and never sends a credential', async () => {
  await openVault()
  await act(async () => {
    client.setQueryData(['mcp-status', '/work'], {clients: [{name: 'lab', state: 'connected', transport: 'ws'}]})
    await vi.advanceTimersByTimeAsync(32)
  })
  const original = globalThis.fetch
  const updates: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/personal/config' && init.method === 'POST') {
      const patch = JSON.parse(String(init.body))
      updates.push(patch)
      return Response.json({config: {memory_root: '', ignored_paths: [], ...patch}, initialized: false})
    }
    return original(url, init)
  })
  await chooseMachine('lab')
  const models = Array.from(document.querySelectorAll<HTMLButtonElement>('.mw-tools [role=menuitem]'))
    .find(button => button.textContent === tr('机器模型'))!
  await act(async () => models.click())
  const inputs = document.querySelectorAll<HTMLInputElement>('.mw-models input')
  expect(inputs).toHaveLength(2)
  await enter(inputs[0], 'bot-model')
  await act(async () => {
    const select = document.querySelectorAll<HTMLSelectElement>('.mw-models select')[1]
    select.value = 'claude'
    select.dispatchEvent(new Event('change', {bubbles: true}))
  })
  await enter(inputs[1], 'agent-model')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.mw-models button[type=submit]')!.click()
    await vi.advanceTimersByTimeAsync(50)
  })
  expect(updates).toEqual([{machines: {lab: {
    bot: {provider: 'codex', model: 'bot-model'}, agent: {provider: 'claude', model: 'agent-model'},
  }}}])
  expect(document.querySelector('.bot-engine')?.textContent).toContain('bot-model')
  await chooseMachine('local')
  expect(document.querySelector('.bot-engine')?.textContent).toContain('codex')
})
