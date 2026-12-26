// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import * as api from '../src/api'
import {canvasDrafts} from '../src/canvasDraft'
import {Desk, useWorkspace} from '../src/desk'
import {setLanguage} from '../src/i18n'
import {useKanban} from '../src/KanbanCard'
import {KanbanTasks} from '../src/KanbanTask'
import {useWalk} from '../src/useWalk'

const vault = 'board-test'
const key = 'wuwei.kanban.v1.' + JSON.stringify([vault, 'default'])
const view = {name: 'Tasks', entity: 'task', where: {status: 'todo'}}
const schema = {properties: {status: {type: 'enum', values: ['todo', 'in_progress', 'done'], transitions: {done: []}}}}
const first = {path: 'A.md', title: 'Alpha', entity: 'task', value: 'todo'}
const second = {...first, path: 'B.md', title: 'Beta'}
const last = {...first, path: 'C.md', title: 'Gamma', value: 'done'}
const doc = {...first, content_hash: 'base', content: '---\nstatus: todo\n---\n# Alpha'}
const read = vi.fn<Parameters<typeof canvasDrafts>[1]['read']>()
const write = vi.fn<Parameters<typeof canvasDrafts>[1]['write']>()
const open = vi.fn()
const locateInGroup = vi.fn()
const assist = vi.fn()
const newNote = vi.fn()
let root: Root, client: QueryClient, drafts: ReturnType<typeof canvasDrafts>
let rows = [first, second, last]

function Fixture() {
  const walk = {...useWalk(''), root: vault, open, locateInGroup}
  const base = useWorkspace('', walk.group.id, {revision: 1}, [], vi.fn(), vi.fn(), open, vi.fn(), vi.fn(), vi.fn())
  const desk = {...base, root: vault, info: {...base.info, views: [view]}, newNote,
    schema: {...schema, entities: [{entity: 'task', match: {path: 'tasks/**'}}]}, drafts}
  const board = useKanban(walk, desk, {nodes: [], edges: []}, 0)
  return <Desk.Provider value={desk}>
    <button id="open" onClick={() => board.open(view, '')}>Open</button>
    <KanbanTasks root={vault} visible={!!board.panel?.rect} open={assist}>{board.panel?.card}</KanbanTasks>
  </Desk.Provider>
}

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (selector: string) => act(async () => el(selector).click())
const keydown = (target: HTMLElement, key: string) => act(async () => {
  target.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}))
})
const firstCard = '.kb-open[data-path="A.md"]'
const move = () => act(async () => {
  const picker = document.querySelector<HTMLSelectElement>('.kb-move select')!
  picker.value = 'in_progress'
  picker.dispatchEvent(new Event('change', {bubbles: true}))
})
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
async function mount() {
  await act(async () => root.render(<QueryClientProvider client={client}><Fixture /></QueryClientProvider>))
  if (!el('.kanban-sheet')) await click('#open')
  await settle()
}

beforeEach(() => {
  setLanguage('zh-CN')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  rows = [first, second, last]
  read.mockResolvedValue(doc)
  write.mockResolvedValue({content_hash: 'saved'})
  drafts = canvasDrafts(vault, {read, write, copy: vi.fn(), lint: async () => [], delay: () => 1000, refresh: vi.fn(), report: vi.fn()})
  vi.spyOn(api, 'boardItems').mockImplementation(async (_, request) => request.all_values ? rows : rows.filter(r => r.value === 'todo'))
  vi.spyOn(api, 'getBoardTracking').mockResolvedValue({links: [
    {path: first.path, agent_id: 'dev/t1', machine: 'dev', created_ms: 1, state: 'working', progress: 45},
  ]})
  client = new QueryClient()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a narrow viewport fits a desktop pin without persisting its temporary size', async () => {
  vi.stubGlobal('innerWidth', 320)
  vi.stubGlobal('innerHeight', 640)
  const rect = {x: 0, y: 0, w: 1080, h: 660}
  localStorage.setItem(key, JSON.stringify({name: 'Tasks', field: 'status', pinned: true, anchor: '', rect}))
  await mount()
  expect(el('.kanban-sheet').style.width).toBe('288px')
  expect(el('.kanban-sheet').style.height).toBe('460px')
  expect(document.querySelectorAll('.kb-open')).toHaveLength(2)
  await click('.kb-controls [aria-pressed]')
  await settle()
  expect(document.querySelectorAll('.kb-open')).toHaveLength(3)
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({rect, all: true})
  await act(async () => root.render(null))
  await mount()
  expect(el('.kb-controls [aria-pressed]').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelectorAll('.kb-open')).toHaveLength(3)
})

test('the column add button preselects the entity folder and overrides the original status filter', async () => {
  await mount()
  await click('[data-value=in_progress] header button')
  expect(newNote).toHaveBeenCalledWith('tasks/', {}, expect.objectContaining({entity: 'task', values: {status: 'in_progress'}}))
  expect(write).not.toHaveBeenCalled()
})

test('navigate cards across empty lanes and search by localized status', async () => {
  await mount()
  await click('.kb-controls [aria-pressed]')
  await settle()
  const input = el('.kb-controls input')
  await keydown(input, 'ArrowDown')
  expect(document.activeElement).toBe(el(firstCard))
  await keydown(el(firstCard), 'ArrowDown')
  expect(document.activeElement?.textContent).toContain(second.title)
  await keydown(document.activeElement as HTMLElement, 'ArrowRight')
  expect(document.activeElement?.textContent).toContain(last.title)
  await keydown(document.activeElement as HTMLElement, '/')
  expect(document.activeElement).toBe(input)
  const filter = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await filter('已完成')
  expect(document.querySelectorAll('.kb-open')).toHaveLength(1)
  await keydown(input, 'Enter')
  expect(open).toHaveBeenCalledWith(last.path, undefined, expect.anything())
  expect(locateInGroup).toHaveBeenCalledWith('default', last.path)
  await filter('no match')
  await click('.kb-notice button')
  expect(document.querySelectorAll('.kb-open')).toHaveLength(3)
  expect(document.activeElement).toBe(input)
})

test('each card hands its own note to the assistant and only eligible tasks offer status updates', async () => {
  await mount()
  await click('.kb-controls [aria-pressed]')
  await settle()
  expect(document.querySelectorAll('.kb-assist')).toHaveLength(3)
  expect(api.getBoardTracking).toHaveBeenCalledTimes(1)
  expect(el('.kb-progress').textContent).toContain('@dev/t1')
  expect(el('.kb-progress').textContent).toContain('45%')
  await click('.kb-item:has([data-path="A.md"]) .kb-assist')
  expect(assist).toHaveBeenLastCalledWith({path: first.path, title: first.title, status: 'todo'})
  await click('.kb-lanes [data-value=done] .kb-assist')
  expect(assist).toHaveBeenLastCalledWith({path: last.path, title: last.title, status: undefined})
  expect(open).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

test('moving a card refreshes the original filter, committing once against the read hash', async () => {
  await mount()
  write.mockImplementationOnce(async () => {
    rows = [{...first, value: 'in_progress'}, second, last]
    return {content_hash: 'saved'}
  })
  await move()
  await settle()
  expect(write).toHaveBeenCalledExactlyOnceWith(first.path, doc.content.replace('todo', 'in_progress'), 'base')
  expect(el(firstCard)).toBeNull()
  expect(el('.kb-notice').textContent).toContain('按原筛选更新')
  expect(document.activeElement).toBe(el('.kb-controls input'))
})

test('a failed or conflicting move never replaces an open editor or leaves an unsaved board change', async () => {
  const session = drafts.get(first.path)
  const unsubscribe = session.subscribe(() => {})
  try {
    await session.load()
    await mount()
    write.mockRejectedValueOnce(new Error('Disk unavailable'))
    await move()
    expect(el('.kb-error').textContent).toContain('Disk unavailable')
    expect(session.snapshot().doc).toEqual(doc)
    expect(drafts.hasPending(first.path)).toBe(false)
    write.mockResolvedValueOnce({content_hash: '', conflict: {path: first.path, current_content: 'Changed', content_hash: 'new',
      difference: {start_line: 1, current: 'Changed', proposed: 'Board'}}})
    await move()
    expect(el('.kb-error').textContent).toContain('目标笔记已更改')
    expect(session.snapshot().doc).toEqual(doc)
    expect(drafts.hasPending(first.path)).toBe(false)
    await click('.kb-error button')
    expect(open).toHaveBeenCalledWith(first.path, undefined, expect.anything())
  } finally { unsubscribe() }
})

test('a move refuses editor changes made while the new snapshot was loading', async () => {
  const session = drafts.get(first.path)
  const unsubscribe = session.subscribe(() => {})
  try {
    await session.load()
    await mount()
    read.mockImplementationOnce(async () => { session.replace('Editing'); return doc })
    await move()
    expect(write).not.toHaveBeenCalled()
    expect(el('.kb-error').textContent).toContain('未保存')
    expect(session.snapshot().doc?.content).toBe('Editing')
  } finally { session.discard(); unsubscribe() }
})

test('closing a board during the read cancels the move before writing', async () => {
  await mount()
  let finish!: (value: api.Document) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await move()
  expect(document.querySelector<HTMLSelectElement>('.kb-move select')!.disabled).toBe(true)
  await click('.kanban-sheet .close-card')
  await act(async () => finish(doc))
  expect(write).not.toHaveBeenCalled()
})

test('a drop cannot target a changed row at the same path', async () => {
  await mount()
  await click('.kb-controls [aria-pressed]')
  await settle()
  const data = new Map<string, string>()
  const dataTransfer = {setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type)}
  const dispatch = (target: Element, name: string) => act(async () => {
    const event = new Event(name, {bubbles: true, cancelable: true})
    Object.defineProperty(event, 'dataTransfer', {value: dataTransfer})
    target.dispatchEvent(event)
  })
  await dispatch(el(firstCard).closest('.kb-item')!, 'dragstart')
  const target = el('.kb-lanes [data-value=done]')
  await dispatch(target, 'dragover')
  expect(target.dataset.over).toBe('true')
  rows = [{...first, value: 'in_progress'}, second, last]
  await click('[aria-label="刷新看板"]')
  await settle()
  expect(el(firstCard).closest('section')?.dataset.value).toBe('in_progress')
  await dispatch(target, 'drop')
  expect(read).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

test('empty constrained board explains the filter and manual refresh includes new links', async () => {
  rows = [last]
  vi.mocked(api.getBoardTracking).mockResolvedValueOnce({links: []})
  await mount()
  expect(el('.kb-notice').textContent).toContain('全部状态')
  await click('.kb-controls [aria-pressed]')
  await settle()
  expect(el('.kb-open').textContent).toContain(last.title)
  expect(el('.kb-notice')).toBeNull()
  rows = [...rows, first]
  await click('[aria-label="刷新看板"]')
  await settle()
  expect(el('.kb-progress').textContent).toContain('45%')
  expect(api.getBoardTracking).toHaveBeenCalledTimes(2)
})
