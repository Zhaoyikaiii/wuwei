// @vitest-environment jsdom
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {act, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import App from '../src/App'
import {tr} from '../src/i18n'

vi.mock('../src/GlobalCanvas', () => ({default: ({personalLauncher, canvasControls}: {
  personalLauncher: ReactNode; canvasControls: ReactNode
}) => <div className="canvas-toolbar">{personalLauncher}{canvasControls}</div>}))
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

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', '')
  vi.stubGlobal('EventSource', undefined)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), {matches: false}))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  let vault = ''
  pending.length = 0
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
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

test('the welcome screen exposes only available controls until a vault opens', async () => {
  expect(document.querySelector('.vault-welcome .language-select select')).not.toBeNull()
  expect(document.querySelector('.canvas-actions .settings-launch')).not.toBeNull()
  expect(document.querySelector('.quick-routes,.schema-launch,.wf-launch,.graph-toggle,.personal-launch')).toBeNull()
  await openVault()
  expect(document.querySelector('.vault-welcome')).toBeNull()
  expect(document.querySelectorAll('.quick-routes,.schema-launch,.wf-launch,.graph-toggle,.personal-launch')).toHaveLength(5)
  expect(document.querySelectorAll('.inbox-trigger,.project-trigger')).toHaveLength(2)
})

test('board and inbox shortcuts stay available in an empty vault', async () => {
  await openVault()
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
  else expect(document.querySelector('dialog.project-hub[open]')).not.toBeNull()
})

test('file search leaves Tab and Shift+Tab available for focus navigation', async () => {
  await openVault()
  await press('KeyK', true)
  await act(async () => document.querySelector<HTMLButtonElement>('.search-modal [role=tab]')!.click())
  const input = document.querySelector('.search-field input')!
  const views = document.querySelectorAll('.search-quick-views button')
  expect(views.length).toBeGreaterThan(1)
  for (const shiftKey of [false,true]) {
    const tab = new KeyboardEvent('keydown', {key:'Tab', shiftKey, bubbles:true, cancelable:true})
    await act(async () => { input.dispatchEvent(tab) })
    expect(tab.defaultPrevented).toBe(false)
  }
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', altKey:true, bubbles:true})) })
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
