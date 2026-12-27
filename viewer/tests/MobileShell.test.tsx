// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import App from '../src/App'
import {setLanguage} from '../src/i18n'
import type {HerdrInboxItem} from '../src/mygo'

vi.mock('../src/GlobalCanvas', () => ({default: () => <div className="global-plot" />}))
vi.mock('../src/useToolbarBubble', () => ({useToolbarBubble: () => ({})}))

let root: Root, client: QueryClient
let media: EventTarget & {matches: boolean}
let items: HerdrInboxItem[], offline: boolean
const requests: string[] = []
const el = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const buttons = (selector: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
const click = async (selector: string, text = '') => {
  const button = buttons(selector).find(b => b.textContent.includes(text))!
  await act(async () => button.click())
  await tick()
}
const tick = (ms = 32) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function render(url = '/') {
  history.replaceState(null, '', url)
  await act(async () => root.render(<QueryClientProvider client={client}><App /></QueryClientProvider>))
  await tick()
  await tick()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', '')
  vi.stubGlobal('EventSource', undefined)
  vi.stubGlobal('Notification', undefined)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  media = Object.assign(new EventTarget(), {matches: true})
  vi.stubGlobal('matchMedia', (q: string) => q === '(max-width: 640px)' ? media : Object.assign(new EventTarget(), {matches:false}))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  setLanguage('zh-CN')
  requests.length = 0
  offline = false
  items = [
    {current_vault:true, terminal:{address:'t1', group_id:'default', program:'codex', status:'working', turn:5}},
    {current_vault:true, terminal:{address:'ykmac-mini/t34', machine:'ykmac-mini', group_id:'default',
      title:'Review release', pid:34, status:'permission', turn:3, cwd:'/work/project', vault:'/work'}},
    {current_vault:true, terminal:{address:'t2', title:'Docs', status:'done'}},
    {current_vault:false, terminal:{address:'yk-3/t4', machine:'yk-3', state:'finished'}, exit_code:1},
    {current_vault:false, terminal:{address:'t7', state:'finished'}, exit_code:0},
  ]
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(url)
    const path = url.split('?')[0]
    if (offline && path === '/api/agent/herdr/inbox') throw Error('offline')
    if (path === '/api/query') {
      const {q} = JSON.parse(String(init.body))
      return Response.json({items:q === '指南' ? [{title:'指南',path:'guide.md'}] : []})
    }
    const responses: Record<string, unknown> = {
      '/api/status': {root:'/work', name:'Demo', vectors:{}, revision:1},
      '/api/canvas/workspace': {aliases:{}, folders:[], tags:[], relations:[], views:[], schema:''},
      '/api/graph': {nodes:[],edges:[]}, '/api/workspace/actions': [], '/api/agent/providers': [],
      '/api/agent/herdr': {available:true, machines:[{name:'vm',local:true},{name:'ykmac-mini',state:'connected'},{name:'yk-3',state:'connected'}]},
      '/api/agent/herdr/inbox': items,
      '/api/personal/execution': {agent:{id:'ykmac-mini/t34',machine:'ykmac-mini',state:'permission',herdr:true},
        turn:3,detail:'Confirm package upload',events:[],observed_ms:Date.now()},
      '/api/personal/tracking': {tasks:[{entity:'task',value:'todo',path:'guide.md',title:'Write guide'}],projects:{},links:[]},
      '/api/note': {path:'guide.md',title:'指南',content:'# 研读\n\n这是**正文**。'},
    }
    return Response.json(responses[path] ?? {})
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  client = new QueryClient({defaultOptions:{queries:{retry:false}}})
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('narrow vault starts with all sessions, filters counts by machine, and keeps the inbox log', async () => {
  await render()
  expect(requests).not.toContain('/api/graph')
  expect(el('.mobile-tabs [aria-current]').textContent).toContain('会话')
  expect(el('.mobile-connection').textContent).toContain('3 台在线')
  expect(buttons('.mobile-counts button').map(b => b.textContent)).toEqual(['2待处理','1运行中','2已完成','5全部'])
  expect(el('.mobile-switch .mobile-badge').textContent).toBe('1')
  await click('.mobile-counts button','待处理')
  expect(buttons('.mobile-row')).toHaveLength(2)
  await click('.mobile-machines button','ykmac-mini')
  expect(buttons('.mobile-row')).toHaveLength(1)
  expect(el('.mobile-row').textContent).toContain('ykmac-mini/t34')
  expect(el('.mobile-row').textContent).not.toContain('ykmac-mini/ykmac-mini')
  expect(el('.mobile-row').textContent).toContain('等待授权')
  await click('.mobile-switch button','通知')
  expect(el('.mobile-row').dataset.unread).toBe('true')
  expect(document.body.textContent).not.toContain('开启浏览器通知')
  await click('.mobile-switch button','全部标为已读')
  expect(el('.mobile-switch .mobile-badge')).toBeNull()
  expect(JSON.parse(localStorage.getItem('wuwei.inbox.v1./work')!).events[0].read).toBe(true)
})

test('detail is read-only, stops following a reused address, and returns to the filtered list', async () => {
  await render()
  await click('.mobile-machines button','ykmac-mini')
  await click('.mobile-row','Review release')
  const detail = el('.mobile-detail')
  expect(detail.textContent).toContain('/work/project')
  expect(detail.textContent).toContain('第 3 轮')
  expect(detail.textContent).toContain('Confirm package upload')
  expect(detail.querySelector('input,textarea')).toBeNull()
  expect(el('.mobile-switch .mobile-badge')).toBeNull()
  items[1].terminal.pid = 50
  await click('.mobile-detail [aria-label="刷新"]')
  expect(detail.textContent).toContain('终端已变化')
  expect(detail.textContent).not.toContain('Confirm package upload')
  expect(requests.some(p => /agent\/(start|herdr\/(watch|keys))/.test(p))).toBe(false)
  await click('.mobile-back')
  expect(el('.mobile-detail')).toBeNull()
  expect(el('.mobile-machines [aria-pressed=true]').textContent).toContain('ykmac-mini')
})

test('task link embeds ProjectHub without moving focus, and opens task notes in the reader', async () => {
  await render('/?view=tasks')
  expect(el('.mobile-tabs [aria-current]').textContent).toBe('任务')
  expect(el('dialog.project-hub')).toBeNull()
  expect(el('.project-hub header select')).not.toBe(document.activeElement)
  await click('.project-name','Write guide')
  expect(el('.reading strong').textContent).toBe('正文')
  await click('.mobile-back')
  expect(el('.project-hub')).toBeTruthy()
  await click('.project-hub nav button','拆解目标')
  const field = document.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'Keep my plan')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await click('.mobile-tabs button','会话')
  await click('.mobile-tabs button','任务')
  expect(document.querySelector('textarea')?.value).toBe('Keep my plan')
})

test('notes use a bounded search and return from Markdown to the same search', async () => {
  await render()
  await click('.mobile-tabs button','笔记')
  const field = document.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'指南')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await tick(200)
  await tick()
  await click('.mobile-row','指南')
  expect(el('.reading strong').textContent).toBe('正文')
  expect(requests).toContain('/api/note?path=guide.md')
  await click('.mobile-back')
  expect(field.value).toBe('指南')
  expect(el('.mobile-detail')).toBeNull()
  expect(requests).not.toContain('/api/graph')
})

test('canvas mode is per tab and the responsive boundary still follows viewport changes', async () => {
  await render()
  await click('.mobile-canvas')
  expect(el('.global-plot')).toBeTruthy()
  expect(sessionStorage.getItem('wuwei.mobile.canvas')).toBe('1')
  await click('.mobile-return')
  expect(el('.global-plot')).toBeNull()
  expect(sessionStorage.getItem('wuwei.mobile.canvas')).toBeNull()
  await act(async () => { media.matches = false; media.dispatchEvent(new Event('change')) })
  await tick()
  expect(el('.global-plot')).toBeTruthy()
  expect(el('.mobile-return')).toBeNull()
})

test('explicit inbox link opens notifications and prompts only by user action in a secure context', async () => {
  media.matches = false
  const requestPermission = vi.fn().mockResolvedValue('granted')
  const notify = vi.fn()
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('Notification', class {
    static requestPermission = requestPermission
    static permission = 'default'
    constructor(...args: unknown[]) { notify(...args) }
  })
  await render('/?view=inbox')
  expect(el('.mobile-switch [aria-pressed=true]').textContent).toContain('通知')
  expect(requestPermission).not.toHaveBeenCalled()
  await click('.mobile-actions button','开启浏览器通知')
  expect(requestPermission).toHaveBeenCalledOnce()
  expect(notify).not.toHaveBeenCalled()
  items[0].terminal.status = 'done'
  await tick(4100)
  await tick()
  expect(notify).toHaveBeenCalledOnce()
  expect(el('.mobile-row').textContent).toContain('codex')
  await click('.mobile-switch button','全部标为已读')
  expect(notify).toHaveBeenCalledOnce()
})

test('offline errors retry without dropping unread history', async () => {
  await render()
  offline = true
  await click('.mobile-header [aria-label="刷新"]')
  expect(el('.mobile-error').textContent).toContain('上次结果')
  expect(el('.mobile-connection').textContent).toContain('已断开')
  offline = false
  await click('.mobile-error button')
  expect(el('.mobile-error')).toBeNull()
  expect(el('.mobile-switch .mobile-badge').textContent).toBe('1')
})

test('insecure pages omit the browser opt-in and keep diagnostics in the status view', async () => {
  vi.stubGlobal('isSecureContext', false)
  vi.stubGlobal('Notification', {permission:'default', requestPermission:vi.fn()})
  await render('/?view=inbox')
  expect(document.body.textContent).not.toContain('开启浏览器通知')
  expect(el('.mobile-header').textContent).not.toContain('MCP')
  await click('.mobile-connection')
  expect(el('.mobile-detail').textContent).toContain('MCP')
  expect(el('.mobile-detail').textContent).toContain('ykmac-mini')
})

test('Android uses the notification worker and taps open the feed from another tab', async () => {
  const showNotification = vi.fn()
  const worker = Object.assign(new EventTarget(), {register:vi.fn().mockResolvedValue({active:true, showNotification})})
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('Notification', {permission:'granted', requestPermission:vi.fn()})
  Object.defineProperty(navigator, 'serviceWorker', {configurable:true, value:worker})
  try {
    await render('/?view=inbox')
    await click('.mobile-actions button','开启浏览器通知')
    await click('.mobile-tabs button','笔记')
    items[0].terminal.status = 'blocked'
    await tick(4100)
    await tick()
    expect(showNotification).toHaveBeenCalledOnce()
    await act(async () => { worker.dispatchEvent(new MessageEvent('message',{data:'wuwei:open-inbox'})) })
    expect(el('.mobile-switch [aria-pressed=true]').textContent).toContain('通知')
    expect(el('.mobile-row').textContent).toContain('codex')
  } finally { Reflect.deleteProperty(navigator, 'serviceWorker') }
})
