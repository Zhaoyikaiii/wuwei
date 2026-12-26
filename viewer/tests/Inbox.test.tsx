// @vitest-environment jsdom
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {HerdrInbox, useHerdrInbox} from '../src/Inbox'
import {TerminalPicker} from '../src/TerminalPicker'
import {agentApi} from '../src/api'
import {emptyInbox, inboxKey, inboxRows, observeInbox} from '../src/inboxModel'
import {setLanguage} from '../src/i18n'
import {useAgentCards, type AgentController} from '../src/useAgentCards'
import {useCanvasTerminals, type CanvasTerminalsController} from '../src/useCanvasTerminals'
import {useWalk} from '../src/useWalk'

// jsdom has no popover positioning. Mount the actual popover contents.
vi.mock('../src/useToolbarBubble', () => ({useToolbarBubble: () => ({})}))

const blocked = {address: 't1', group_id: 'default', title: 'Approval', status: 'blocked'}
const running = {address: 't2', group_id: 'default', title: 'Build', status: 'working'}
const unlinked = {address: 't3', title: 'Review', status: 'working'}
const listExternalTerminals = vi.fn<AgentController['listExternalTerminals']>()
const bindTerminal = vi.fn<AgentController['bindTerminal']>()
const place = vi.fn<CanvasTerminalsController['place']>()
const onOpenChange = vi.fn()
let root: Root, client: QueryClient

function Toolbar({open, target}: {open: boolean; target: string}) {
  const walk = useWalk('')
  const agents = {...useAgentCards('', walk.group.id), hubOpen: true, herdrScope: 'demo',
    herdr: {available: true, app_available: true, terminals: [running]}, listExternalTerminals, bindTerminal}
  const terminals = {...useCanvasTerminals('', walk.group.id, null, '', () => [], () => walk.viewportCenter.current),
    groups: {[walk.group.id]: []}, place}
  const inbox = useHerdrInbox('demo', walk.group.id, agents, open)
  return <>
    <HerdrInbox open={open} onOpenChange={onOpenChange} inbox={{...inbox, target}} walk={walk}
      agents={agents} terminals={terminals} onUsage={vi.fn()} />
    <TerminalPicker walk={walk} agents={agents} terminals={terminals} notes={new Map()} move={undefined} />
  </>
}

async function render(open: boolean, target = '') {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <Toolbar open={open} target={target} />
  </QueryClientProvider>))
}
const click = (label: string) => act(async () => {
  Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === label)!.click()
})
const select = (selector: string, value: string) => act(async () => {
  const input = document.querySelector<HTMLSelectElement>(selector)!
  input.value = value
  input.dispatchEvent(new Event('change', {bubbles: true}))
})

function mockPlacedCard() {
  const card = document.body.appendChild(document.createElement('div'))
  card.dataset.terminalId = 'card-1'
  place.mockResolvedValueOnce('card-1')
  vi.stubGlobal('CSS', {...globalThis.CSS, escape: (value: string) => value})
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  return card
}

beforeEach(() => {
  vi.clearAllMocks()
  setLanguage('zh-CN')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('EventSource', undefined)
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(agentApi, 'providers').mockResolvedValue([])
  vi.spyOn(agentApi, 'config').mockResolvedValue({default_provider: '', default_policy: 'ask'})
  vi.spyOn(agentApi, 'herdr').mockResolvedValue({available: true, app_available: true, terminals: [blocked, running]})
  listExternalTerminals.mockResolvedValue([unlinked])
  bindTerminal.mockResolvedValue({...unlinked, group_id: 'default'})
  place.mockResolvedValue(null)
  const rows = [blocked, running, unlinked].map(terminal => ({terminal, current_vault: true}))
  vi.spyOn(agentApi, 'inbox').mockResolvedValue(rows)
  client = new QueryClient()
  client.setQueryData(['herdr-inbox', 'demo'], rows)
  client.setQueryData(['herdr-external', 'demo'], [unlinked])
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  localStorage.removeItem('wuwei.inbox.v1.demo')
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('inbox opens on unread notifications, then prioritizes attention on the next open', async () => {
  await render(false)
  await render(true)
  const current = () => document.querySelector('.inbox-scopes [aria-pressed=true]')?.textContent.trim()
  expect(current()).toBe('通知 1')
  expect(document.querySelector('.inbox-row[data-unread=true]')?.textContent).toContain('Approval')
  await click('全部标为已读')
  expect(current()).toBe('通知')
  expect(document.querySelector('.inbox-row[data-unread=false]')).not.toBeNull()
  await render(false)
  await render(true)
  expect(current()).toBe('跨组会话')
  expect(document.querySelector('.inbox-filters [aria-pressed=true]')?.textContent).toContain('待处理')
  expect(document.querySelectorAll('.inbox-row')).toHaveLength(1)
  await select('.inbox-scopes select', '@none')
  expect(document.querySelector('.inbox-row')?.textContent).toContain('Review')
})

test('marking filtered notifications read does not clear other machines', async () => {
  const remote = {...blocked, machine: 'devbox', title: 'Deploy'}
  const rows = [blocked, remote].map(terminal => ({terminal, current_vault: true}))
  vi.mocked(agentApi.inbox).mockResolvedValue(rows)
  client.setQueryData(['herdr-inbox', 'demo'], rows)
  await render(false)
  await render(true)
  await select('.inbox-search select', 'devbox')
  await click('全部标为已读')
  expect(document.querySelector('.inbox-row[data-unread=false]')?.textContent).toContain('Deploy')
  await select('.inbox-search select', '*')
  expect(document.querySelector('.inbox-row[data-unread=true]')?.textContent).toContain('Approval')
})

test('a palette target takes precedence over unread and attention filters', async () => {
  await render(false)
  await render(true, inboxKey(running))
  expect(document.querySelector('.inbox-list [data-match=true]')?.textContent).toContain('Build')
  expect(document.querySelector('.inbox-filters [aria-pressed=true]')?.textContent).toContain('全部')
  await click('通知 1')
  vi.mocked(Element.prototype.scrollIntoView).mockClear()
  await click('跨组会话')
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(document.querySelector('.inbox-list [data-match=true]'))
})

test('a failed jump keeps the notification unread and allows a retry', async () => {
  await render(false)
  await render(true)
  vi.mocked(agentApi.herdr).mockResolvedValueOnce({available: true, app_available: true, terminals: [{...blocked, pid: 99}]})
  const open = () => act(async () => document.querySelector<HTMLButtonElement>('.inbox-row[data-unread=true]')!.click())
  await open()
  expect(document.querySelector('.herdr-inbox footer')?.textContent).toContain('终端已变化')
  expect(place).not.toHaveBeenCalled()
  expect(document.querySelector('.inbox-row[data-unread=true]')).not.toBeNull()
  await open()
  expect(place).toHaveBeenCalledWith(blocked, expect.anything())
  expect(document.querySelector('.inbox-row[data-unread=true]')).not.toBeNull()
  expect(onOpenChange).not.toHaveBeenCalled()
  const card = mockPlacedCard()
  await open()
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(document.querySelector('.inbox-row[data-unread=true]')).toBeNull()
  expect(document.activeElement).toBe(card)
})

test('opening a notification leaves other turns in the same session unread', async () => {
  const old = {...blocked, title: 'Earlier approval', status: 'error'}
  const rows = inboxRows([{terminal: old, current_vault: true}], 'default', [])
  localStorage.setItem('wuwei.inbox.v1.demo', JSON.stringify(observeInbox(emptyInbox(), rows, 1234)))
  await render(false)
  await render(true)
  expect(document.querySelectorAll('.inbox-row[data-unread=true]')).toHaveLength(2)
  mockPlacedCard()
  await act(async () => document.querySelector<HTMLButtonElement>('.inbox-row')!.click())
  expect(document.querySelectorAll('.inbox-row[data-unread=true]')).toHaveLength(1)
  expect(document.querySelector('.inbox-row')?.textContent).toContain('Earlier approval')
})

test('a quiet inbox starts on notification history and lets the user switch to sessions', async () => {
  const rows = [{terminal: running, current_vault: true}]
  vi.mocked(agentApi.inbox).mockResolvedValue(rows)
  client.setQueryData(['herdr-inbox', 'demo'], rows)
  await render(true)
  expect(document.querySelector('.inbox-list')?.textContent).toBe('暂无通知')
  await click('跨组会话')
  expect(document.querySelector('.inbox-row')?.textContent).toContain('Build')
})

test('the terminal picker keeps resume and exposes unlinked sessions through management', async () => {
  await render(false)
  expect(document.querySelector('.terminal-picker-foot')?.textContent).not.toContain('关联终端')
  await click('恢复会话')
  expect(document.querySelector('.resume-agent')).not.toBeNull()
  await click('返回')
  await click('终端管理')
  await click('其他 / 未关联')
  expect(document.querySelector('.herdr-scope-tab[aria-selected=true]')?.textContent).toContain('其他 / 未关联')
  expect(document.querySelector('.herdr-term-row')?.textContent).toContain('Review')
  vi.mocked(Element.prototype.scrollIntoView).mockClear()
  await click('返回')
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(document.querySelector('.terminal-picker [aria-selected=true]'))
})

test('management does not bind a different terminal that has reused the same address', async () => {
  await render(false)
  await click('终端管理')
  await click('其他 / 未关联')
  listExternalTerminals.mockResolvedValue([{...unlinked, pid: 99}])
  await act(async () => document.querySelector<HTMLButtonElement>('.herdr-term-row')!.click())
  expect(bindTerminal).not.toHaveBeenCalled()
  expect(document.querySelector('.herdr-hub [role=alert]')?.textContent).toContain('终端已变化')
})

test('management associates the verified terminal and focuses its canvas card', async () => {
  await render(false)
  await click('终端管理')
  await click('其他 / 未关联')
  const card = mockPlacedCard()
  await act(async () => document.querySelector<HTMLButtonElement>('.herdr-term-row')!.click())
  expect(bindTerminal).toHaveBeenCalledWith(unlinked.address)
  expect(place).toHaveBeenCalledWith({...unlinked, group_id: 'default'})
  expect(document.activeElement).toBe(card)
})
