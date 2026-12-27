// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import App from '../src/App'
import {setLanguage} from '../src/i18n'
import type {PersonalExecution} from '../src/api'
import type {HerdrInboxItem} from '../src/mygo'

vi.mock('../src/GlobalCanvas', () => ({default: () => <div className="global-plot" />}))
vi.mock('../src/useToolbarBubble', () => ({useToolbarBubble: () => ({})}))

let root: Root, client: QueryClient
let media: EventTarget & {matches: boolean}
let items: HerdrInboxItem[], offline: boolean
let execution: PersonalExecution
const inputRequest = vi.fn<(body: object) => Promise<Response>>()
const requests: string[] = []
const composer = () => document.querySelector<HTMLTextAreaElement>('.mobile-compose textarea')!
async function draft(text: string) {
  await act(async () => {
    const field = composer()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', {bubbles: true}))
  })
}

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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLElement.prototype.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  media = Object.assign(new EventTarget(), {matches: true})
  vi.stubGlobal('matchMedia', (q: string) => q === '(max-width: 640px)' ? media : Object.assign(new EventTarget(), {matches:false}))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  setLanguage('zh-CN')
  requests.length = 0
  offline = false
  inputRequest.mockReset().mockImplementation(async () => Response.json({ok:true}))
  execution = {agent:{id:'ykmac-mini/t34',provider:'codex',machine:'ykmac-mini',state:'permission',herdr:true},
    pid:34,created_ms:1000,turn:3,detail:'Confirm package upload',events:[],observed_ms:Date.now()}
  items = [
    {current_vault:true, terminal:{address:'t1', group_id:'default', program:'codex', status:'working', turn:5}},
    {current_vault:true, created_ms:1000, terminal:{address:'ykmac-mini/t34', machine:'ykmac-mini', group_id:'default',
      title:'Review release', pid:34, status:'permission', turn:3, cwd:'/work/project', vault:'/work'}},
    {current_vault:true, terminal:{address:'t2', title:'Docs', status:'done'}},
    {current_vault:false, terminal:{address:'yk-3/t4', machine:'yk-3', state:'finished'}, exit_code:1},
    {current_vault:false, terminal:{address:'t7', state:'finished'}, exit_code:0},
  ]
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(url)
    const path = url.split('?')[0]
    if (offline && path === '/api/agent/herdr/inbox') throw Error('offline')
    if (path === '/api/agent/herdr/keys') return inputRequest(JSON.parse(String(init.body)))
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
      '/api/personal/execution': execution,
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
  vi.restoreAllMocks()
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

test('detail stops following a reused address and returns to the filtered list', async () => {
  await render()
  await click('.mobile-machines button','ykmac-mini')
  await click('.mobile-row','Review release')
  const detail = el('.mobile-detail')
  expect(detail.textContent).not.toContain('/work/project')
  await click('.mobile-header button', '详情')
  expect(detail.textContent).toContain('/work/project')
  expect(detail.textContent).toContain('第 3 轮')
  expect(detail.textContent).toContain('Confirm package upload')
  expect(composer().disabled).toBe(false)
  expect(el('.mobile-switch .mobile-badge')).toBeNull()
  items[1].terminal.pid = 50
  await click('.mobile-detail [aria-label="刷新"]')
  expect(detail.textContent).toContain('终端已变化')
  expect(composer().disabled).toBe(true)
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

test('cross-path session shows live grouped activity, assistant replies and accepts follow-ups while working', async () => {
  items[1].current_vault = false
  items[1].terminal.vault = '/Users/yk/work/TheForest'
  items[1].terminal.status = execution.agent.state = 'working'
  items[1].message = 'Running checks'
  execution.detail = 'Running checks'
  execution.events = [{at:2000,kind:'status',state:'working',title:'Preparing'},
    {at:2300,kind:'tool',call_id:'a',title:'Read',state:'started'}]
  await render()
  expect(el('.mobile-scroll').textContent).toContain('Running checks')
  await click('.mobile-row','Review release')
  expect(el('.mobile-detail .mobile-switch [aria-pressed=true]').textContent).toBe('动态')
  expect(el('.mobile-detail').textContent).not.toContain('请在原知识库')
  expect(el('.execution-events').textContent).toContain('Preparing')
  expect(el('.execution-events').textContent).toContain('开始调用 Read')
  expect(inputRequest).not.toHaveBeenCalled()
  await click('.mobile-detail button','详情')
  expect(el('.mobile-info').textContent).toContain('/Users/yk/work/TheForest')
  await draft('  Review README.md\n再看看')
  expect(inputRequest).not.toHaveBeenCalled()
  let finish!: (response: Response) => void
  inputRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await click('.mobile-compose button','发送')
  expect(inputRequest).toHaveBeenCalledExactlyOnceWith({
    terminal:'ykmac-mini/t34',text:'  Review README.md\n再看看',
    instance:{pid:34,created_ms:1000,group_id:'default',status:'working',turn:3,vault:'/Users/yk/work/TheForest',message:'Running checks'},
  })
  expect(el('.mobile-message[data-user=true]').textContent).toContain('发送中…')
  expect(el('.mobile-compose button').disabled).toBe(true)
  await act(async () => finish(Response.json({ok:true})))
  await tick()
  expect(el('.mobile-message[data-user=true]').textContent).toContain('已发送')
  expect(el('.mobile-message[data-user=true] p').textContent).toBe('  Review README.md\n再看看')
  expect(composer().value).toBe('')
  execution.events.push({at:2700,kind:'tool',call_id:'a',title:'Read',state:'completed'})
  execution.replies = [{at:Date.now(),text:'Checked the release notes'}]
  execution.detail = 'Review completed'
  await tick(2600)
  await tick()
  expect(el('.execution-events').textContent).toContain('Read 调用完成')
  expect(el('.execution-events').textContent).toContain('400 ms')
  expect(el('.mobile-thread').textContent).toContain('Checked the release notes')
  expect(el('.mobile-thread').textContent).toContain('Review completed')
  expect(requests.some(path => /agent\/(start|prompt|herdr\/(bind|spawn|watch))/.test(path))).toBe(false)
})

test('failed delivery restores the assistant-ui draft and only retries on an explicit send', async () => {
  await render()
  await click('.mobile-row','Review release')
  expect(el('form[data-aui-composer-type]')).toBeTruthy()
  inputRequest.mockResolvedValueOnce(Response.json({error:'Offline'}, {status:503}))
  await draft('Keep Mixed Case')
  await click('.mobile-compose button','发送')
  expect(composer().value).toBe('Keep Mixed Case')
  expect(el('.mobile-controls [role=alert]').textContent).toContain('重试')
  expect(el('.mobile-message[data-user=true]')).toBeNull()
  await tick(5000)
  expect(inputRequest).toHaveBeenCalledTimes(1)
  await click('.mobile-compose button','重试')
  expect(inputRequest).toHaveBeenCalledTimes(2)
  expect(inputRequest.mock.calls[0]).toEqual(inputRequest.mock.calls[1])
  expect(composer().value).toBe('')
  expect(el('.mobile-message[data-user=true]').textContent).toContain('已发送')
})

test('quick keys and assistant-ui cancel send only the requested keys and keep the draft', async () => {
  await render()
  await click('.mobile-row','Review release')
  await draft('draft')
  for (const key of ['允许 (y)','拒绝 (n)','Enter','Esc']) await click('.mobile-keys button', key)
  items[1].terminal.status = execution.agent.state = 'working'
  await click('.mobile-detail [aria-label="刷新"]')
  expect(el('.mobile-keys').textContent).not.toContain('允许')
  await click('.mobile-keys button','中断')
  expect(inputRequest.mock.calls.map(([body]) => body)).toEqual(
    [['y','enter'],['n','enter'],['enter'],['esc'],['ctrl+c']].map(keys =>
      expect.objectContaining({terminal:'ykmac-mini/t34',instance:expect.objectContaining({pid:34}),keys})))
  expect(composer().value).toBe('draft')
  expect(requests).not.toContain('/api/agent/cancel')
})

test('terminal follows read-only SSE, decodes split ANSI and UTF-8, and detaches on switch and close', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  await render()
  await click('.mobile-row','Review release')
  const streams: Stream[] = []
  class Stream {
    onmessage?: (event: MessageEvent) => void
    close = vi.fn()
    constructor(readonly url: string) { streams.push(this) }
    frame(data: object) { this.onmessage?.(new MessageEvent('message', {data:JSON.stringify(data)})) }
  }
  vi.stubGlobal('EventSource', Stream)
  await draft('Unsent')
  await click('.mobile-detail .mobile-switch button','终端')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(streams).toHaveLength(1)
  expect(streams[0].url).toBe('/api/agent/herdr/watch?terminal=ykmac-mini%2Ft34&pid=34&created_ms=1000')
  const bytes = new TextEncoder().encode('\x1b[32m实时 output\x1b[0m\r\nnext')
  streams[0].frame({cols:100,rows:32})
  for (const chunk of [bytes.slice(0,3), bytes.slice(3,6), bytes.slice(6)]) {
    streams[0].frame({data:btoa(String.fromCharCode(...chunk))})
  }
  await tick(100)
  expect(el('.mobile-screen pre').textContent).toBe('实时 output\nnext')
  const screen = el('.mobile-screen')
  Object.defineProperties(screen, {scrollHeight:{value:900}, clientHeight:{value:250}})
  screen.scrollTop = 150
  screen.dispatchEvent(new Event('scroll'))
  streams[0].frame({data:btoa('\r\x1b[2Kdone')})
  await tick(100)
  expect(el('.mobile-screen pre').textContent).toBe('实时 output\ndone')
  expect(screen.scrollTop).toBe(150)
  await tick(4100)
  expect(streams).toHaveLength(1)
  await click('.mobile-detail .mobile-switch button','动态')
  expect(streams[0].close).toHaveBeenCalledOnce()
  expect(composer().value).toBe('Unsent')
  await click('.mobile-detail .mobile-switch button','终端')
  await act(async () => streams[1].frame({ended:true}))
  expect(el('.mobile-detail').textContent).toContain('终端已断开')
  expect(composer().disabled).toBe(true)
  expect(streams[1].close).toHaveBeenCalledOnce()
  await click('.mobile-detail [aria-label="刷新"]')
  await click('.mobile-detail .mobile-back')
  expect(streams[2].close).toHaveBeenCalledOnce()
  expect(inputRequest).not.toHaveBeenCalled()
  expect(requests.some(path => path.includes('/herdr/watch'))).toBe(false)
})

test('a local shell can receive explicit input without a linked vault, agent card or structured events', async () => {
  items[0] = {current_vault:false, created_ms:200, terminal:{address:'t1',program:'shell',pid:22,state:'live'}}
  execution = {agent:{id:'t1',machine:'vm',state:'live',provider:'shell',herdr:true},created_ms:200,observed_ms:Date.now(),events:[]}
  await render()
  await click('.mobile-row','shell')
  expect(el('.mobile-thread').textContent).toContain('查看实时输出')
  await draft('pwd')
  await act(async () => {
    composer().dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))
  })
  expect(inputRequest).not.toHaveBeenCalled()
  await click('.mobile-compose button','发送')
  expect(inputRequest).toHaveBeenCalledExactlyOnceWith({terminal:'t1',text:'pwd',instance:{pid:22,created_ms:200}})
})

test.each(['disconnected','exited','replaced','offline','removed'])('%s disables both chat and quick keys', async reason => {
  await render()
  await click('.mobile-row','Review release')
  await draft('do not deliver')
  if (reason === 'disconnected') items[1].machine_state = 'disconnected'
  if (reason === 'exited') items[1].exit_code = 0
  if (reason === 'replaced') items[1].created_ms = 2000
  if (reason === 'offline') offline = true
  if (reason === 'removed') execution.agent.state = 'removed'
  await click('.mobile-detail [aria-label="刷新"]')
  expect(composer().disabled).toBe(true)
  expect(composer().value).toBe('do not deliver')
  expect(el('.mobile-compose button').disabled).toBe(true)
  expect(buttons('.mobile-keys button').every(button => button.disabled)).toBe(true)
  expect(inputRequest).not.toHaveBeenCalled()
})
