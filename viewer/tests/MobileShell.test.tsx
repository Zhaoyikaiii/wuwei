// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import App from '../src/App'
import {activityTime, executionStep, HerdrActivity, herdrParts} from '../src/HerdrActivity'
import {setLanguage} from '../src/i18n'
import {agentApi, type PersonalExecution} from '../src/api'
import {restoreDismissedSessions} from '../src/shell/dismissedSessions'
import type {HerdrInboxItem, MCPStatusSnapshot} from '../src/mygo'

vi.mock('../src/GlobalCanvas', () => ({default: () => <div className="global-plot" />}))
vi.mock('../src/useToolbarBubble', () => ({useToolbarBubble: () => ({})}))

let root: Root, client: QueryClient
let media: EventTarget & {matches: boolean}
let items: HerdrInboxItem[], offline: boolean
let execution: PersonalExecution
const inputRequest = vi.fn<(body: object) => Promise<Response>>()
const directoryRequest = vi.fn<(body: object, signal?: AbortSignal | null) => Promise<Response>>()
const requests: string[] = []
const composer = () => document.querySelector<HTMLTextAreaElement>('.mobile-compose textarea')!
async function loadMobileStyles() {
  // Vitest stubs CSS imports. Apply the real selectors for the layout assertions.
  const fs = await vi.importActual<{readFileSync(path: string, encoding: string): string}>('node:fs')
  const style = document.body.appendChild(document.createElement('style'))
  style.textContent = fs.readFileSync('src/mobile.css', 'utf8')
}
async function draft(text: string, field = composer()) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', {bubbles: true}))
  })
}

const el = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const buttons = (selector: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
const click = async (selector: string, text = '') => {
  const button = buttons(selector).find(b => !text || (b.getAttribute('aria-label') || '').includes(text) || b.textContent.includes(text))!
  await act(async () => button.click())
  await tick()
}
const selectMachine = async (label: string) => {
  await click('.mdeck-machine-select .ui-selc__trigger')
  const option = Array.from(document.querySelectorAll<HTMLElement>('.ui-selc__option')).find(o => o.textContent?.includes(label))!
  await act(async () => option.click())
  await tick()
}
const tick = (ms = 32) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function resize(narrow: boolean) {
  await act(async () => { media.matches = narrow; media.dispatchEvent(new Event('change')) })
  await tick()
  await tick()
}
async function render(url = '/') {
  history.replaceState(null, '', url)
  await act(async () => root.render(<QueryClientProvider client={client}><App /></QueryClientProvider>))
  await tick()
  await tick()
}

beforeEach(() => {
  try { localStorage.removeItem('wuwei.lastSessionMachine.v1') } catch {}
  HTMLElement.prototype.hidePopover = vi.fn()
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
  directoryRequest.mockReset().mockImplementation(async () => Response.json({dir:'/home/test',names:[],more:false}))
  execution = {agent:{id:'ykmac-mini/t34',provider:'codex',machine:'ykmac-mini',state:'permission',herdr:true},
    pid:34,created_ms:1000,turn:3,detail:'Confirm package upload',events:[],observed_ms:Date.now()}
  items = [
    {current_vault:true, terminal:{address:'t1', group_id:'default', program:'codex', status:'working', turn:5}},
    {current_vault:true, created_ms:1000, message:execution.detail, terminal:{address:'ykmac-mini/t34', machine:'ykmac-mini', group_id:'default',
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
    if (path === '/api/hostd/directories') return directoryRequest(JSON.parse(String(init.body)), init.signal)
    if (path === '/api/query') {
      const {q} = JSON.parse(String(init.body))
      return Response.json({items:q === '指南' ? [{title:'指南',path:'guide.md'}] : []})
    }
    const responses: Record<string, unknown> = {
      '/api/mcp/status': {available:true, port:4317, bundled_version:'0.1.0', clients:[
        {name:'ykmac-mini',state:'connected',transport:'ws',mcp_port:4318,hostd_version:'0.1.0',version:'0.1.23',connected_ms:1000,last_seen_ms:4000,latency_ms:17},
        {name:'yk-3',state:'connected',transport:'ws',mcp_port:4318,os:'wsl',arch:'x86_64',hostd_version:'0.2.0'},
      ]},
      '/api/status': {root:'/work', name:'Demo', vectors:{}, revision:1},
      '/api/canvas/workspace': {aliases:{}, folders:[], tags:[], relations:[], views:[], schema:''},
      '/api/graph': {nodes:[],edges:[]}, '/api/workspace/actions': [], '/api/agent/providers': [],
      '/api/agent/herdr': {available:true, machines:[{name:'vm',local:true},{name:'ykmac-mini',state:'connected'},{name:'yk-3',state:'connected'}]},
      '/api/agent/herdr/inbox': items,
      '/api/personal/execution': execution,
      '/api/personal/tracking': {tasks:[{entity:'task',value:'todo',path:'guide.md',title:'Write guide',content_hash:'v1'}],projects:{},links:[]},
      '/api/personal/agents': {agents:[]},
      '/api/personal/config': {config:{memory_root:'',ignored_paths:[]}},
      '/api/personal/chat': {messages:[],state:'idle'},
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
  restoreDismissedSessions()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('narrow vault starts with live sessions, filters counts by machine, and keeps the inbox log', async () => {
  await render()
  expect(requests).not.toContain('/api/graph')
  expect(el('.mobile-tabs [aria-current]').getAttribute('aria-label')).toBe('会话')
  expect(el('.mobile-tabs [aria-current] svg.icon')).toBeTruthy()
  expect(el('.mobile-connection').textContent).toContain('3 台在线')
  expect(buttons('.mdeck-filters button').map(b => b.textContent)).toEqual(['全部3','待处理1','运行中1','已完成1'])
  expect(el('.mdeck-spotlight').textContent).toContain('需要你处理')
  expect(el('.mobile-switch .ui-seg-count').textContent).toBe('1')
  await click('.mdeck-filters button','待处理')
  expect(buttons('.mobile-row')).toHaveLength(1)
  expect(el('.mobile-row').textContent).not.toContain('yk-3/t4')
  await selectMachine('ykmac-mini')
  expect(buttons('.mobile-row')).toHaveLength(1)
  expect(el('.mobile-row').textContent).toContain('ykmac-mini/t34')
  expect(el('.mobile-row').textContent).not.toContain('ykmac-mini/ykmac-mini')
  expect(el('.mobile-row').textContent).toContain('Confirm package upload')
  await click('.mobile-switch button','通知')
  expect(el('.mdeck-filters')).toBeNull()
  expect(el('.mobile-row').dataset.unread).toBe('true')
  expect(el('.mobile-row').getAttribute('aria-description')).toBe('未读')
  expect(document.body.textContent).not.toContain('开启浏览器通知')
  await click('.mobile-switch button','全部标为已读')
  expect(el('.mobile-row').hasAttribute('aria-description')).toBe(false)
  expect(el('.mobile-switch .ui-seg-count')).toBeNull()
  expect(JSON.parse(localStorage.getItem('wuwei.inbox.v1./work')!).events[0].read).toBe(true)
})

test('an empty session list has one creation action and no status filters', async () => {
  items = []
  await render()
  expect(document.body.textContent).toContain('暂无 Herdr 会话')
  expect(buttons('button[aria-label="新建会话"]')).toHaveLength(1)
  expect(el('.mdeck-filters')).toBeNull()
})

test('mobile spotlight highlights blocked runs, folds extras, and never fires permission keys from home', async () => {
  items.push({current_vault:false, terminal:{address:'t8', status:'blocked', state:'live'}})
  await render()
  expect(el('.mdeck-spotlight').textContent).toContain('需要你处理')
  expect(el('.mdeck-spotlight-fold').dataset.open).toBe('false')
  await click('.mdeck-spotlight-more')
  expect(el('.mdeck-spotlight-fold').dataset.open).toBe('true')
  expect(buttons('.mdeck-spotlight-mini')).toHaveLength(1)
  expect(inputRequest).not.toHaveBeenCalled()
  await click('.mdeck-spotlight-actions button', '立即处理')
  expect(el('.mobile-session')).not.toBeNull()
  expect(inputRequest).not.toHaveBeenCalled()
})

async function launchField(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLSelectElement>('.mobile-launch ' + selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', {bubbles:true}))
  })
}

function newShell(machine = 'ykmac-mini') {
  const address = (machine ? machine + '/' : '') + 't42'
  const terminal = {address, machine:machine || undefined, group_id:'default', pid:42, state:'live', vault:'/work', program:'shell'}
  execution = {agent:{id:address,provider:'shell',machine,state:'live',herdr:true}, pid:42,created_ms:4000,events:[],observed_ms:Date.now()}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('EventSource', class { close() {} })
  return {terminal, current_vault:true, created_ms:4000, machine_state:'connected'}
}

test('directory hints wait for typing, descend on the selected host and never execute shell input', async () => {
  await render()
  await selectMachine('ykmac-mini')
  await click('.mobile-new')
  directoryRequest.mockResolvedValueOnce(Response.json({dir:'/Users/user/', names:['Work Space','work 中文'], more:true}))
    .mockResolvedValueOnce(Response.json({dir:'/Users/user/work 中文/', names:['src'], more:false}))
  await launchField('label:nth-of-type(2) input','~/w')
  await tick(130)
  await launchField('label:nth-of-type(2) input','~/wo')
  await tick(180)
  expect(directoryRequest).not.toHaveBeenCalled()
  await tick(50)
  await tick()
  expect(directoryRequest.mock.calls[0][0]).toEqual({machine:'ykmac-mini',connected_ms:1000,dir:'~/',prefix:'wo'})
  expect(el('.directory-hints').textContent).toContain('输入更多字符')
  expect(el('.mobile-launch [role=alert]')).toBeNull()
  expect(el('.mobile-launch .primary-button').disabled).toBe(true)
  await click('.directory-hint-list button','work 中文')
  expect(el('.mobile-launch input').value).toBe('/Users/user/work 中文/')
  expect(el('.directory-hint-list')).toBeNull()
  await tick(240)
  await tick()
  expect(directoryRequest.mock.calls[1][0]).toEqual({machine:'ykmac-mini',connected_ms:1000,dir:'/Users/user/work 中文/',prefix:''})
  expect(el('.directory-hint-list').textContent).toBe('src')
  await click('.directory-hints [aria-label="上一级目录"]')
  expect(el('.mobile-launch input').value).toBe('/Users/user/')
  await click('.directory-hints [aria-label="用户主目录"]')
  await tick(240)
  await tick()
  await click('.directory-hint-base')
  expect(el('.mobile-launch input').value).toBe('/home/test/')
  expect(el('.directory-hints')).toBeNull()
  expect(requests).not.toContain('/api/agent/herdr/spawn')
  expect(inputRequest).not.toHaveBeenCalled()
})

test('directory hints preserve Windows roots, block UNC lookups and cancel on destination changes', async () => {
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue({available:true,clients:[
    {name:'win',transport:'ws',os:'windows',state:'connected',connected_ms:2300},
  ]})
  await render()
  await selectMachine('win')
  await click('.mobile-new')
  directoryRequest.mockResolvedValueOnce(Response.json({dir:'D:\\',names:['Work'],more:false}))
  await launchField('label:nth-of-type(2) input','\\\\server\\folder')
  await tick(250)
  await tick()
  expect(directoryRequest).not.toHaveBeenCalled()
  await launchField('label:nth-of-type(2) input','D:/wo')
  await tick(250)
  await tick()
  expect(directoryRequest.mock.calls[0][0]).toEqual({machine:'win',connected_ms:2300,dir:'D:\\',prefix:'wo'})
  expect(el('.directory-hints [aria-label="上一级目录"]').disabled).toBe(true)
  let reply!: (result: Response) => void
  directoryRequest.mockImplementationOnce(() => new Promise(resolve => {reply = resolve}))
  await click('.directory-hint-list button','Work')
  await tick(250)
  await tick()
  expect(el('.mobile-launch input').value).toBe('D:\\Work\\')
  const signal = directoryRequest.mock.calls[1][1]
  await launchField('select','')
  expect(signal?.aborted).toBe(true)
  reply(Response.json({dir:'D:\\Work',names:['other device'],more:false}))
  await launchField('label:nth-of-type(2) input','/home/')
  await tick(250)
  await tick()
  expect(directoryRequest.mock.calls[2][0]).toEqual({machine:'',connected_ms:0,dir:'/home/',prefix:''})
  expect(el('.directory-hints').textContent).not.toContain('other device')
})

test('directory errors allow retry, going up and manual absolute paths', async () => {
  await render()
  await selectMachine('ykmac-mini')
  await click('.mobile-new')
  directoryRequest.mockRejectedValueOnce(Error('unavailable'))
  await launchField('label:nth-of-type(2) input','/tmp/private/')
  await tick(250)
  await tick()
  expect(el('.directory-hints').textContent).toContain('目录提示不可用')
  expect(el('.mobile-launch .primary-button').disabled).toBe(false)
  directoryRequest.mockRejectedValueOnce(Error('unavailable'))
  await click('.directory-hint-bar button','重试')
  await tick()
  expect(directoryRequest.mock.calls[1][0]).toEqual(directoryRequest.mock.calls[0][0])
  await click('.directory-hints [aria-label="上一级目录"]')
  expect(el('.mobile-launch input').value).toBe('/tmp/')
  expect(requests).not.toContain('/api/agent/herdr/spawn')
})

test('mobile selects provider and approvals for one launch and drops opt-in on host or session changes', async () => {
  await render()
  const spawn = vi.spyOn(agentApi, 'spawnHerdr').mockRejectedValueOnce(Error('test offline'))
  await selectMachine('ykmac-mini')
  await click('.mobile-new')
  expect(el('.mobile-launch .session-approval')).toBeNull()
  await click('.mobile-kind button', 'Agent')
  const provider = '.mobile-launch button[aria-label="选择 Agent"]'
  const selectProvider = async (id: string) => {
    await click(provider)
    await click('.ui-mp-agent', id)
    await click('.ui-mp-default')
  }
  const approval = '.session-approval select'
  await launchField(approval, 'auto')
  await launchField('select', 'yk-3')
  await launchField('select', 'ykmac-mini')
  expect(el('.mobile-launch ' + approval).value).toBe('default')
  await selectProvider('gemini')
  expect(el('.mobile-launch .session-approval option[value=auto]')).toBeNull()
  await launchField(approval, 'edits')
  await selectProvider('agy')
  expect(el('.mobile-launch ' + approval).value).toBe('default')
  await launchField(approval, 'auto')
  await launchField('label:last-child input', '检查改动')
  await click('.mobile-launch .primary-button')
  expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
    machine:'ykmac-mini', command:'agy', args:['--mode', 'auto'], prompt:'检查改动',
  }))
  expect(inputRequest).not.toHaveBeenCalled()
  await click('.mobile-launch .mobile-back')
  await click('.mobile-new')
  await click('.mobile-kind button', 'Agent')
  expect(el(provider).textContent).toContain('Codex')
  expect(el('.mobile-launch ' + approval).value).toBe('default')
})

test('mobile starts a shell on the filtered machine, submits one line to its exact instance and keeps the terminal interactive', async () => {
  await render()
  const item = newShell()
  const spawn = vi.spyOn(agentApi, 'spawnHerdr').mockImplementation(async () => {
    items.push(item)
    return item.terminal
  })
  await selectMachine('ykmac-mini')
  await click('.mobile-new')
  expect(el('.mobile-launch select').value).toBe('ykmac-mini')
  await click('.mobile-paths button', '/work/project')
  const command = 'cd "my project" && pwd'
  await launchField('label:last-child input', command)
  const start = el('.mobile-launch .primary-button')
  expect(start.textContent).toBe('创建并运行')
  await act(async () => { start.click(); start.click() })
  await tick()
  await act(async () => { await vi.dynamicImportSettled() })
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(spawn).toHaveBeenCalledWith({machine:'ykmac-mini', cwd:'/work/project', group_id:'default', vault_root:'/work'})
  expect(inputRequest).toHaveBeenCalledTimes(1)
  expect(inputRequest).toHaveBeenCalledWith({terminal:'ykmac-mini/t42', text:command,
    instance:{pid:42,created_ms:4000,group_id:'default',vault:'/work'}})
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  expect(el('.mobile-compose,.mobile-detail .mobile-switch')).toBeNull()
  execution.agent.provider = 'claude'
  await tick(2600)
  await tick()
  expect(el('.mobile-title strong').textContent).toContain('Claude')
  expect(composer().value).toBe('')
  expect(el('.mobile-message')).toBeNull()
  execution.agent.provider = 'shell'
  await tick(2600)
  await tick()
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  await click('.mobile-back')
  expect(el('.mdeck-machine-select .ui-selc__value').textContent).toBe('ykmac-mini')
  expect(el('.mdeck-filters [aria-checked=true]').textContent).toContain('全部')
  await click('.mobile-row', 'shell')
  await tick(4100)
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  expect(el('.mobile-message,.mobile-compose')).toBeNull()
  expect(inputRequest).toHaveBeenCalledOnce()
})

test('mobile requires a destination, clears machine-specific input, and can open a server shell without typing', async () => {
  await render()
  const item = newShell('')
  const spawn = vi.spyOn(agentApi, 'spawnHerdr').mockImplementation(async () => {
    items.push(item)
    return item.terminal
  })
  await click('.mobile-new')
  expect(el('.mobile-launch .primary-button').disabled).toBe(true)
  await launchField('select','ykmac-mini')
  await launchField('label:nth-of-type(2) input','~/temp')
  expect(el('.mobile-launch .primary-button').disabled).toBe(true)
  await click('.mobile-paths button')
  await launchField('label:last-child input', 'cd work')
  await launchField('select','')
  expect(buttons('.mobile-launch input').map(x => x.value)).toEqual(['',''])
  expect(el('.mobile-paths')).toBeNull()
  await click('.mobile-launch .primary-button','打开终端')
  expect(spawn).toHaveBeenCalledWith({machine:undefined,cwd:undefined,group_id:'default',vault_root:'/work'})
  expect(inputRequest).not.toHaveBeenCalled()
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  expect(el('.mobile-compose')).toBeNull()
  await act(async () => { await vi.dynamicImportSettled() })
})

test('mobile new session defaults to the machine from the previous opened session when online', async () => {
  await render()
  await click('.mobile-row', 'Review release')
  await click('.mobile-session .mobile-back')
  await click('.mobile-new')
  expect(el('.mobile-launch select').value).toBe('ykmac-mini')
  expect(el('.mobile-launch .primary-button').disabled).toBe(false)
})

test('mobile changes tab keeps diff expanded directly when stepping to the next file', async () => {
  execution.tools = [
    {
      name: 'edit_file', state: 'completed', started_ms: 2100, completed_ms: 2200,
      summary: 'viewer/src/first.ts',
      args: JSON.stringify({Path: '/work/project/viewer/src/first.ts', Target: 'const a = 1', Replacement: 'const a = 2'}),
    },
    {
      name: 'edit_file', state: 'completed', started_ms: 2300, completed_ms: 2400,
      summary: 'viewer/src/second.ts',
      args: JSON.stringify({Path: '/work/project/viewer/src/second.ts', Target: 'const b = 1', Replacement: 'const b = 9'}),
    },
  ]
  await render()
  await click('.mobile-row', 'Review release')
  await click('.mdeck-bottom-tabs button', '变更')
  expect(el('.mdeck-diff-bar').textContent).toContain('first.ts')
  expect(el('.mdeck-diff-bar').textContent).toContain('1 / 2')
  expect(el('.mdeck-diff-card .sc-diff-code').textContent).toContain('const a = 2')
  await click('.mdeck-diff-next')
  expect(el('.mdeck-diff-bar').textContent).toContain('second.ts')
  expect(el('.mdeck-diff-bar').textContent).toContain('2 / 2')
  expect(el('.mdeck-diff-card .sc-diff-code').textContent).toContain('const b = 9')
})

test('mobile accepts Windows paths and never silently retargets a disconnected machine', async () => {
  const mcp = vi.spyOn(agentApi,'mcpStatus').mockResolvedValue({available:true, clients:[
    {name:'win', transport:'ws', os:'windows', state:'connected'},
  ]})
  await render()
  await selectMachine('win')
  await click('.mobile-new')
  await launchField('label:nth-of-type(2) input', 'D:\\My Projects')
  await launchField('label:last-child input', 'dir')
  expect(el('.mobile-launch .primary-button').disabled).toBe(false)
  mcp.mockResolvedValue({available:true, clients:[]})
  await tick(16000)
  expect(el('.mobile-launch select').value).toBe('win')
  expect(el('.mobile-launch .primary-button').disabled).toBe(true)
  await click('.mobile-launch .primary-button')
  expect(requests).not.toContain('/api/agent/herdr/spawn')
  expect(inputRequest).not.toHaveBeenCalled()
})

test('mobile checks the new shell PID, does not spawn twice or replay a command after a failed lookup', async () => {
  await render()
  const item = newShell('yk-3')
  const spawn = vi.spyOn(agentApi, 'spawnHerdr').mockImplementation(async () => {
    items.push({...item,terminal:{...item.terminal,pid:93}})
    return item.terminal
  })
  await click('.mobile-connection')
  await click('.machine-new[aria-label="在 yk-3 新建会话"]')
  expect(el('.mobile-launch select').value).toBe('yk-3')
  await launchField('label:last-child input','cd work')
  await click('.mobile-launch .primary-button')
  expect(el('.mobile-launch [role=alert]').textContent).toContain('yk-3/t42')
  expect(el('.mobile-session')).toBeNull()
  items[items.length-1] = item
  await click('.mobile-launch .primary-button','重新查找会话')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(inputRequest).not.toHaveBeenCalled()
  expect(el('.terminal-preview p').textContent).toBe('cd work')
  expect(el('.mobile-compose')).toBeNull()
})

test('mobile preserves an unacknowledged first command for manual retry on the same terminal', async () => {
  await render()
  const item = newShell()
  vi.spyOn(agentApi, 'spawnHerdr').mockImplementation(async () => {
    items.push(item)
    return item.terminal
  })
  inputRequest.mockRejectedValueOnce(new Error('disconnected'))
  await selectMachine('ykmac-mini')
  await click('.mobile-new')
  await launchField('label:last-child input','cd work')
  await click('.mobile-launch .primary-button')
  await act(async () => { await vi.dynamicImportSettled() })
  await tick(4100)
  expect(el('.terminal-preview p').textContent).toBe('cd work')
  expect(el('.mobile-compose')).toBeNull()
  expect(el('.console-receipt').textContent).toContain('未确认送达')
  expect(inputRequest).toHaveBeenCalledTimes(1)
})

test('detail stops following a reused address and returns to the filtered list', async () => {
  await render()
  await selectMachine('ykmac-mini')
  await click('.mobile-row','Review release')
  const detail = el('.mobile-detail')
  expect(detail.textContent).not.toContain('/work/project')
  expect(el('.mobile-title code').textContent).toBe('t34 · ykmac-mini · #3')
  await click('.mobile-header [aria-label="详情"]')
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
  expect(el('.mdeck-machine-select .ui-selc__value').textContent).toContain('ykmac-mini')
})

test('task link embeds ProjectHub without moving focus, and opens task notes in the reader', async () => {
  await render('/?view=tasks')
  expect(el('.mobile-tabs [aria-current]').getAttribute('aria-label')).toBe('任务')
  expect(el('dialog.project-hub')).toBeNull()
  expect(el('.project-hub header select')).not.toBe(document.activeElement)
  await click('.project-name','Write guide')
  expect(el('.reading strong').textContent).toBe('正文')
  await click('.mobile-back')
  expect(el('.project-hub')).toBeTruthy()
  await click('.project-hub nav button','拆解目标')
  await draft('Keep my plan', document.querySelector('textarea')!)
  await click('.mobile-tabs button','会话')
  await click('.mobile-tabs button','任务')
  expect(document.querySelector('textarea')?.value).toBe('Keep my plan')
  await click('.project-hub nav button','批量分派')
  await click('.project-step input')
  await draft('Keep my instructions', document.querySelector('.project-step textarea')!)
  await resize(false)
  expect(el('.mobile-shell')).toBeNull()
  await resize(true)
  await click('.project-hub nav button','批量分派')
  expect(document.querySelector<HTMLTextAreaElement>('.project-step textarea')?.value).toBe('Keep my instructions')
  await click('.project-hub nav button','拆解目标')
  expect(document.querySelector('textarea')?.value).toBe('Keep my plan')
})

test('mobile notes follow the shared group and write closures without loading the graph', async () => {
  const original = window.fetch
  const card = (path: string) => ({path, x:0, y:0, w:320, h:400})
  const shared = {version:1,selected:'books',groups:[
    {id:'books',name:'Books',color:0,items:[card('other.md'),card('guide.md')],active:'guide.md',hops:[],snapshots:[]},
    {id:'plans',name:'Plans',color:1,items:[card('plan.md')],active:'plan.md',hops:[],snapshots:[]},
  ]}
  const writes: string[] = []
  let hash = 'first'
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/workspace/portable') return original(url, init)
    const body = JSON.parse(String(init.body))
    if (body.content) {
      writes.push(body.expected_hash)
      Object.assign(shared, JSON.parse(body.content))
      hash += '-saved'
    }
    return Response.json({content:JSON.stringify(shared),content_hash:hash})
  })
  await render('/?view=notes')
  await tick()
  expect(el('.mdeck-open-row [aria-current]').textContent).toContain('guide')
  expect(el('.mdeck-group-head').textContent).toContain('Books')
  await click('.mdeck-open-row [aria-label="关闭 guide"]')
  expect(shared.groups[0].items.map(c => c.path)).toEqual(['other.md'])
  expect(writes).toEqual(['first'])
  shared.selected = 'plans'
  hash = 'remote'
  await tick(4100)
  await tick()
  expect(el('.mdeck-group-head').textContent).toContain('Plans')
  expect(el('.mdeck-open-row [aria-current]').textContent).toContain('plan')
  expect(writes).toEqual(['first'])
  await click('.mdeck-group-head .ui-selc__trigger')
  await click('.ui-selc__option', 'Books')
  expect(writes).toEqual(['first', 'remote'])
  expect(shared.selected).toBe('books')
  expect(requests).not.toContain('/api/graph')
})

test('notes use a bounded search and return from Markdown to the same search', async () => {
  await render()
  await click('.mobile-tabs [role=menuitem]','笔记')
  const field = document.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'指南')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await tick(200)
  await tick()
  await click('.mobile-row','指南')
  expect(el('.reading strong').textContent).toBe('正文')
  expect(requests).toContain('/api/query?root=%2Fwork')
  expect(requests).toContain('/api/note?path=guide.md&root=%2Fwork')
  await click('.mobile-back')
  expect(field.value).toBe('指南')
  expect(el('.mobile-detail')).toBeNull()
  expect(requests).not.toContain('/api/graph')
})

test('the full workspace opens in tabs and canvas is an optional view', async () => {
  sessionStorage.setItem('wuwei.mobile.canvas', '1')
  await render()
  expect(el('.mobile-shell')).toBeTruthy()
  expect(sessionStorage.getItem('wuwei.mobile.canvas')).toBeNull()
  await click('.mobile-workspace')
  expect(el('.tab-workspace')).toBeTruthy()
  expect(el('.global-plot')).toBeNull()
  expect(el('.nav-sidebar').textContent).not.toContain('手机视图')
  await click('.tw-heading button', '无限画布')
  expect(el('.global-plot')).toBeTruthy()
  await click('.mobile-return')
  expect(el('.mobile-shell')).toBeTruthy()
  expect(el('.global-plot')).toBeNull()
  await act(async () => { media.matches = false; media.dispatchEvent(new Event('change')) })
  await tick()
  expect(el('.global-plot')).toBeTruthy()
  expect(el('.mobile-return')).toBeNull()
  await act(async () => { media.matches = true; media.dispatchEvent(new Event('change')) })
  await tick()
  expect(el('.mobile-shell')).toBeTruthy()
})

test.each(['/personal', '/?view=kanban'])('%s takes precedence over the narrow default', async link => {
  await render(link)
  expect(el('.mobile-shell')).toBeNull()
  expect(el(link === '/personal' ? '.personal-panel' : '.global-plot')).toBeTruthy()
})

test('an unexpected query root or vault change during a note read cannot leak results or history', async () => {
  await render()
  const original = window.fetch
  let switched = false
  vi.stubGlobal('fetch', async (url:string, init:RequestInit) => {
    if (url.startsWith('/api/query?')) return Response.json({root:'/elsewhere', items:[{path:'wrong.md',title:'Wrong result'}]})
    if (url.startsWith('/api/note?')) {
      switched = true
      return Response.json({path:'guide.md',title:'Wrong note',content:'Secret content'})
    }
    if (url === '/api/status' && switched) return Response.json({root:'/elsewhere'})
    return original(url, init)
  })
  await click('.mobile-tabs [role=menuitem]','笔记')
  expect(el('.mobile-error').textContent).toContain('无法读取笔记')
  expect(document.body.textContent).not.toContain('Wrong result')
  await click('.mobile-tabs button','任务')
  await click('.project-name','Write guide')
  expect(el('.mobile-detail [role=alert]').textContent).toContain('无法读取笔记')
  expect(el('.reading')).toBeNull()
  expect(document.body.textContent).not.toContain('Wrong note')
  expect(localStorage.getItem('wuwei.visits.v1./work')).toBeNull()
})

test('explicit inbox link opens notifications and prompts only by user action in a secure context', async () => {
  sessionStorage.setItem('wuwei.mobile.canvas','1')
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
  expect(el('.mobile-switch [aria-checked=true]').textContent).toContain('通知')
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

test('offline status allows retry without dropping unread history', async () => {
  await render()
  offline = true
  await click('.mobile-header [aria-label="刷新"]')
  expect(el('.mobile-availability').textContent).toContain('上次结果')
  expect(el('.mobile-connection').textContent).toContain('已断开')
  expect(document.querySelector('.mobile-error[role=alert]')).toBeNull()
  expect(el('.mobile-row').dataset.offline).toBe('true')
  offline = false
  await click('.mobile-availability button')
  expect(el('.mobile-availability')).toBeNull()
  expect(el('.mobile-switch .ui-seg-count').textContent).toBe('1')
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

test('connection panel counts live sessions across machines and opens a filtered inbox', async () => {
  await render('/?view=mobile')
  await click('.mobile-connection')
  expect(el('.machine-totals')).toBeNull()
  expect(el('.machine-list').textContent).toContain('WSL · x64')
  expect(buttons('.machine-open').map(b => b.textContent)).toEqual(['vm2 个活动终端', 'ykmac-mini1 个活动终端', 'yk-30 个活动终端'])
  await click('.machine-open', 'ykmac-mini')
  expect(el('.mobile-detail')).toBeNull()
  expect(el('.mdeck-machine-select .ui-selc__value').textContent).toContain('ykmac-mini')
  expect(buttons('.mobile-row')).toHaveLength(1)
})

test('losing a socket excludes stale sessions and reconnecting restores the same row', async () => {
  await render('/?view=mobile')
  await click('.mobile-connection')
  const key = ['mcp-status', '/work']
  const snapshot = client.getQueryData<MCPStatusSnapshot>(key)!
  client.setQueryData(key, {...snapshot, clients:snapshot.clients.filter(c => c.name !== 'ykmac-mini'),
    offline:[{name:'ykmac-mini',transport:'ws',state:'disconnected',last_seen_ms:4000,hostd_version:'0.1.0'}]})
  await tick()
  expect(el('.mobile-connection').textContent).toContain('2 台在线')
  expect(el('.machine-open:disabled')).not.toBeNull()
  expect(el('.machine-row[data-offline] .machine-open').textContent).toContain('ykmac-miniWS · 已断开')
  expect(el('.machine-row[data-offline] .machine-open').disabled).toBe(true)
  expect(el('.machine-row[data-offline] .machine-meta').textContent).not.toContain('MCP')
  expect(el('.machine-row[data-offline] .device-time').textContent).toContain('最近在线')
  await click('.device-forget')
  expect(el('.device-review')).toBeTruthy()
  client.setQueryData(key, snapshot)
  await tick()
  expect(el('.device-review')).toBeNull()
  expect(el('.machine-row[data-offline]')).toBeNull()
  expect(buttons('.machine-row')).toHaveLength(3)
  expect(el('.mobile-connection').textContent).toContain('3 台在线')
  expect(el('.machine-totals')).toBeNull()
})

test('direct pairing uses the ZIP trust root and hides consumed codes on mobile', async () => {
  const status: MCPStatusSnapshot = {available:true,clients:[],devices:[]}
  vi.spyOn(agentApi,'mcpStatus').mockImplementation(async () => ({...status}))
  vi.spyOn(agentApi,'installers').mockResolvedValue({
    version:'0.1.3',platforms:['windows-x64'],direct_server:'wss://192.0.2.1/api/hostd/ws',direct_ca:true,
  })
  const code = 'ABC'.repeat(9)
  const issue = vi.spyOn(agentApi,'pairDevice').mockResolvedValue({name:'desk',code,expires_ms:Date.now()+300000})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  await click('.device-manager button','添加设备')
  expect(el('.device-form a').getAttribute('href')).toBe('/api/hostd/download/windows-x64')
  const input = el('.device-inputs input')
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await type('local')
  expect(el('.device-form button[type=submit]').disabled).toBe(true)
  await type('desk')
  await click('.device-form button','生成安装命令')
  expect(issue.mock.calls.map(([req]) => req)).toEqual([{name:'desk'}])
  expect(el('.pair-command>code').textContent).toBe('.\\wuwei-hostd.exe install --server wss://192.0.2.1/api/hostd/ws --ca wuwei-hostd-ca.pem --pair ' + code)
  status.devices = [{device_id:'device',name:'desk',disabled:false,paired_ms:Date.now()}]
  await act(async () => {await client.invalidateQueries({queryKey:['mcp-status']})})
  await tick()
  expect(el('.device-manager').textContent).toContain('desk 已配对')
  expect(el('.device-manager').textContent).not.toContain(code)
})

test('a collector shows the queue and degraded services without offering execution controls', async () => {
  const device = {name:'probe',device_id:'collector',disabled:false,paired_ms:1000}
  const now = Date.now()
  const collector = {herdr:false,mcp:false,hook:false,outbox:true,collect_only:true,pending:17,dropped:3,failures:2,last_success_ms:now}
  const metrics = {sample_ms:now,cpu:5,cores:4,memory_used:512,memory_total:1024,disk_free:0,disk_total:0,
    host_uptime:60,uptime:30,hostd_cpu:0.5,hostd_memory:1024,disconnects:1,agents:{},collector}
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue({available:true,devices:[device],clients:[
    {name:'probe',device_id:'collector',transport:'ws',state:'connected',connected_ms:1000,collect_only:true,can_manage:true,metrics},
  ]})
  await render('/?view=mobile')
  expect(el('.mobile-connection').textContent).toContain('2 台在线')
  await click('.mobile-new')
  expect(el('.mobile-launch select').textContent).not.toContain('probe')
  await click('.mobile-launch .mobile-back')
  await click('.mobile-connection')
  const row = buttons('.machine-row').find(r => r.textContent.includes('probe'))!
  expect(row.textContent).toContain('仅采集')
  expect(row.textContent).toContain('诊断与日志')
  expect(row.textContent).not.toContain('重启 hostd')
  expect(row.querySelector('.machine-new,.machine-skill,.machine-meta button')).toBeNull()
  await click('.machine-list > button','设备管理')
  const status = el('.managed-device').textContent
  expect(status).toContain('Herdr 暂时无法连接')
  expect(status).toContain('Hook 未监听')
  expect(status).toContain('MCP已关闭')
  expect(status).toContain('待确认事件17')
  expect(status).toContain('采集失败 / 丢弃事件2 / 3')
})

test('agent activity and alerts load immediately, history only on demand, including offline', async () => {
  const device = {name:'probe',device_id:'collector',disabled:false,paired_ms:1000}
  const now = Date.now()
  const proc = {kind:'codex',pid:17,started_sec:12,uptime_sec:75,cpu:2.5,memory:1024}
  const activity = {details:true,omitted:2,processes:[
    {...proc,terminal:'t7',project:'web',repo:'alpha',group_id:'g-linked'},
    {...proc,kind:'gemini',pid:19},
  ], usage:[{kind:'codex',terminal:'t7',model:'gpt-5.1',tokens:345,last_task_ms:3200}]}
  const metrics = {sample_ms:now,cpu:96,cores:4,memory_used:512,memory_total:1024,disk_free:0,disk_total:0,
    host_uptime:60,uptime:30,hostd_cpu:0.5,hostd_memory:1024,disconnects:1,agents:{},activity}
  const status: MCPStatusSnapshot = {available:true,devices:[device],metric_history:true,
    metric_alerts:{collector:[{kind:'cpu',time_ms:now,value:96}]},
    clients:[{name:'probe',device_id:'collector',transport:'ws',state:'connected',connected_ms:1000,collect_only:true,metrics}]}
  vi.spyOn(agentApi,'mcpStatus').mockImplementation(async () => ({...status}))
  const point = {time_ms:now,cpu:96,memory_used:512,memory_total:1024,disk_free:0,disk_total:0,
    agents:4,outbox:true,pending:0,dropped:0,uptime:30}
  const load = vi.spyOn(agentApi,'hostdMetrics').mockResolvedValue({device_id:'collector',as_of_ms:now,
    points:[{...point,time_ms:now-7200000,cpu:45},{...point,time_ms:now-60000,cpu:35},point],
    alerts:[{kind:'dropped',value:2,time_ms:now-7200000}]})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  expect(el('.managed-device .device-warning').textContent).toContain('96.0%')
  await click('.managed-device summary','Agent 进程')
  const text = el('.device-activity').textContent
  for (const s of ['PID 17','CPU 2.5%','目录 web','Git alpha','g-linked','未关联终端','还有 2 个','gpt-5.1','345 Token','3.2 s']) {
    expect(text).toContain(s)
  }
  expect(load).not.toHaveBeenCalled()
  await click('.managed-device summary','监控趋势')
  await tick()
  expect(load.mock.calls.map(args => args[0])).toEqual(['collector'])
  const slider = el('.trend-chart')
  expect(slider.getAttribute('aria-valuemax')).toBe('2')
  expect(el('.trend-value').textContent).toContain('96.0%')
  await act(async () => {slider.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))})
  expect(el('.trend-value').textContent).toContain('35.0%')
  expect(el('.trend-notice')).toBeNull()
  await click('.trend-controls button','24 小时')
  expect(el('.trend-chart').getAttribute('aria-valuemax')).toBe('3')
  expect(el('.trend-notice').textContent).toContain('新增丢弃事件 2 条')
  const select = document.querySelector<HTMLSelectElement>('.trend-controls select')!
  await act(async () => {
    select.value = 'disk'
    select.dispatchEvent(new Event('change',{bubbles:true}))
  })
  expect(el('.device-trends').textContent).toContain('此时段暂无采样')
  status.clients = []
  await act(async () => {await client.invalidateQueries({queryKey:['mcp-status']})})
  await tick()
  expect(el('.device-activity')).toBeNull()
  expect(el('.managed-device .device-warning')).toBeNull()
  expect(el('.device-trends')).not.toBeNull()
})

test('live fleet totals and per-model estimates follow device filtering and never post rates', async () => {
  const now = Date.now() - 3600000 // Deliberate server clock skew.
  const devices = ['east','west'].map(name => ({name,device_id:'pair-'+name,paired_ms:1000,disabled:false}))
  const clients = devices.map((device,i) => ({
    ...device, transport:'ws',state:'connected',metrics:{
      sample_ms:now,cpu:40,cores:4,memory_used:500,memory_total:1000,disk_free:200,disk_total:500,
      host_uptime:120,uptime:110,hostd_cpu:0.5,hostd_memory:1024,disconnects:0,agents:{},
      activity:{details:true,omitted:0,
        processes:[{kind:'codex',pid:12,started_sec:110,uptime_sec:12,cpu:i?3:10,memory:i?900:500,terminal:'t7',repo:'atlas'}],
        usage:[{kind:'codex',terminal:'t7',model:'gpt-demo',tokens:100000,
          breakdown:{input:40000,cached_input:50000,cache_write:0,output:10000}}]},
    },
  }))
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue({clients,devices,as_of_ms:now,available:true})
  const rules = vi.spyOn(agentApi,'setMonitorRules')
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  await click('.fleet-panel summary','Agent 总览')
  expect(el('.fleet-total').textContent).toContain('200,000 Token')
  expect(el('.fleet-total').textContent).toContain('未估算')
  expect(el('.fleet-sort + ol li').textContent).toContain('east')
  await click('.fleet-sort button','内存')
  expect(el('.fleet-sort + ol li').textContent).toContain('west')
  await click('.fleet-content button','设置模型单价')
  el('.monitor-fields input[name=input]').value = '2'
  el('.monitor-fields input[name=cached_input]').value = '0'
  el('.monitor-fields input[name=output]').value = '10'
  await click('.fleet-content button','保存单价')
  expect(el('.fleet-total').textContent).toContain('$0.36')
  expect(rules).not.toHaveBeenCalled()
  const saved = localStorage.getItem('wuwei.hostd.prices.v1')!
  expect(JSON.parse(saved)).toEqual({'gpt-demo':{input:2,cached_input:0,output:10}})
  const search = el('.device-manager input[type=search]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'west')
    search.dispatchEvent(new Event('input',{bubbles:true}))
  })
  expect(el('.fleet-total').textContent).toContain('100,000 Token')
  expect(el('.fleet-total').textContent).toContain('$0.18')
  expect(el('.fleet-panel').textContent).not.toContain('east')
})

test('monitor rules save on the server, system notices require consent and deduplicate transitions', async () => {
  const now = Date.now()
  const requestPermission = vi.fn().mockResolvedValue('granted')
  const notify = vi.fn()
  vi.stubGlobal('isSecureContext',true)
  vi.stubGlobal('Notification', class {
    static requestPermission = requestPermission
    static permission = 'default'
    constructor(...args: unknown[]) {notify(...args)}
  })
  const device = {name:'private-machine',device_id:'probe',disabled:false,paired_ms:1000}
  const rules = {cpu:90,memory:90,disk:5,pending:6144,offline_sec:60}
  const first = {id:'1',device_id:'probe',kind:'offline',time_ms:now-5000,recovered:false,value:61}
  const status = {available:true,devices:[device],clients:[],monitor:{rules,events:[first],warning:true}}
  vi.spyOn(agentApi,'mcpStatus').mockImplementation(async () => structuredClone(status))
  const save = vi.spyOn(agentApi,'setMonitorRules').mockImplementation(async next => {
    status.monitor.rules = next
    status.monitor.warning = false
    return structuredClone(status)
  })
  const refresh = async () => {
    await act(async () => {await client.invalidateQueries({queryKey:['mcp-status']})})
    await tick()
  }
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  await click('.monitor-panel summary')
  expect(el('.monitor-panel').textContent).toContain('设备离线')
  expect(el('.monitor-panel [role=alert]').textContent).toContain('无法读取告警规则')
  expect(requestPermission).not.toHaveBeenCalled()
  await click('.monitor-panel button','编辑告警规则')
  el('.monitor-fields input[name=cpu]').value = '75'
  await click('.monitor-panel button','保存规则')
  await tick()
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0][0]).toEqual({...rules,cpu:75})
  expect(el('.monitor-panel').textContent).toContain('CPU ≥ 75%')
  expect(document.querySelector('.monitor-panel [role=alert]')).toBeNull()
  await click('.monitor-panel button','开启设备通知')
  expect(requestPermission).toHaveBeenCalledOnce()
  expect(notify).not.toHaveBeenCalled()
  status.monitor.events.unshift({...first,id:'2',recovered:true,time_ms:now})
  await refresh()
  await refresh()
  expect(notify).toHaveBeenCalledOnce()
  expect(notify.mock.calls[0][1].body).toContain('设备重新上线')
  expect(JSON.stringify(notify.mock.calls)).not.toContain(device.name)
  status.monitor.events.shift()
  await refresh()
  expect(notify).toHaveBeenCalledOnce()
  await click('.monitor-panel button','关闭设备通知')
  status.monitor.events.unshift({...first,id:'3',time_ms:now+50})
  await refresh()
  expect(notify).toHaveBeenCalledOnce()
  await click('.mobile-detail .mobile-back')
  await act(async () => {window.dispatchEvent(new Event('wuwei:open-monitor'))})
  await tick()
  expect(el('.monitor-panel').hasAttribute('open')).toBe(true)
})

test('detailed project and usage sampling requires a separate choice at pairing', async () => {
  vi.spyOn(agentApi,'installers').mockResolvedValue({version:'0.1.8',platforms:['linux-x64'],
    supports_collect_only:true,supports_agent_details:true,direct_server:'wss://desk.test/api/hostd/ws'})
  const code = 'ABC'.repeat(9)
  vi.spyOn(agentApi,'pairDevice').mockResolvedValue({name:'probe',code,expires_ms:Date.now()+300000})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  await click('.device-manager button','添加设备')
  const scope = document.querySelector<HTMLOptionElement>('.device-form option[value="details"]')!.closest('select')!
  expect(scope.value).toBe('basic')
  await act(async () => {
    scope.value = 'details'
    scope.dispatchEvent(new Event('change',{bubbles:true}))
    const input = el('.device-inputs input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'probe')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  expect(el('.device-form').textContent).toContain('额外上报目录名')
  await click('.device-form button','生成安装命令')
  expect(el('.pair-command>code').textContent).toBe('./wuwei-hostd install --server wss://desk.test/api/hostd/ws --agent-details --pair ' + code)
})

test('pairing a compatible build defaults to execution and can opt in to collection only', async () => {
  vi.spyOn(agentApi,'installers').mockResolvedValue({version:'0.1.7',platforms:['linux-x64'],
    supports_collect_only:true,direct_server:'wss://desk.test/api/hostd/ws'})
  const code = 'ABC'.repeat(9)
  vi.spyOn(agentApi,'pairDevice').mockResolvedValue({name:'probe',code,expires_ms:Date.now()+300000})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  await click('.device-manager button','添加设备')
  const mode = document.querySelector<HTMLOptionElement>('.device-form option[value="collect"]')!.closest('select')!
  expect(mode.value).toBe('execute')
  expect(el('.device-form option[value="details"]')).toBeNull()
  await act(async () => {
    mode.value = 'collect'
    mode.dispatchEvent(new Event('change',{bubbles:true}))
    const input = el('.device-inputs input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'probe')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  expect(el('.device-inputs').textContent).toContain('诊断端口')
  await click('.device-form button','生成安装命令')
  expect(el('.pair-command>code').textContent).toBe('./wuwei-hostd install --server wss://desk.test/api/hostd/ws --collect-only --pair ' + code)
})

test('device profile actions require confirmation and use the immutable ID', async () => {
  const device = {name:'desk',label:'开发机',device_id:'immutable',disabled:false,paired_ms:1000}
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue({available:true,clients:[],devices:[device]})
  const change = vi.spyOn(agentApi,'updateDevice').mockResolvedValue({available:true,clients:[],devices:[]})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.machine-list > button','设备管理')
  expect(el('.managed-device').textContent).toContain('开发机')
  await click('.managed-device button','编辑')
  await click('.device-form button','禁用设备')
  await click('.device-form button','取消')
  await click('.device-form button','撤销授权')
  expect(change).not.toHaveBeenCalled()
  await click('.device-form button','确认撤销')
  expect(change.mock.calls.map(([req]) => req)).toEqual([{action:'revoke',device_id:'immutable'}])
})

test('device history comes from the server on first load and forgetting a record uses its last seen time', async () => {
  const initial = {available:true, clients:[], bundled_version:'0.2.0',
    offline:[{name:'old-pc', transport:'ws', state:'disconnected', hostd_version:'0.1.0', last_seen_ms:6000}]}
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue(initial)
  const change = vi.spyOn(agentApi,'updateDevice').mockResolvedValue({available:true, clients:[]})
  await render('/?view=mobile')
  await click('.mobile-connection')
  expect(el('.machine-list').textContent).toContain('1 台离线')
  expect(el('.machine-row[data-offline] .machine-skill')).toBeNull()
  expect(el('.machine-row[data-offline] .device-difference')).toBeNull()
  expect(el('.machine-row[data-offline] .machine-open').disabled).toBe(true)
  expect(el('.machine-row[data-offline] .device-time time').getAttribute('datetime')).toBe(new Date(6000).toISOString())
  await click('.device-forget')
  await click('.device-review button','取消')
  expect(change).not.toHaveBeenCalled()
  await click('.device-forget')
  await click('.device-review .primary-button')
  expect(change.mock.calls.map(([req]) => req)).toEqual([{action:'forget',name:'old-pc',last_seen_ms:6000}])
  expect(el('.machine-row[data-offline]')).toBeNull()
  expect(el('.machine-list').textContent).toContain('还没有客户端连接')
})

test('device details distinguish the daemon from Herdr and allow setting and clearing the comparison version', async () => {
  const change = vi.spyOn(agentApi,'updateDevice')
  await render('/?view=mobile')
  await click('.mobile-connection')
  const snapshot = client.getQueryData<MCPStatusSnapshot>(['mcp-status','/work'])!
  change.mockImplementation(async req => ({...snapshot,target_version:req.version}))
  expect(el('.device-details summary').textContent).toContain('hostd 0.1.0')
  expect(el('.device-details summary').textContent).toContain('往返 17 ms')
  await click('.device-details summary')
  expect(el('.device-details dl').textContent).toContain('Herdr0.1.23')
  expect(buttons('.device-details dl time').map(t => t.getAttribute('datetime'))).toEqual([1000,4000].map(ms => new Date(ms).toISOString()))
  expect(el('.device-versions summary').textContent).toContain('1 台不同')
  await click('.device-versions summary')
  await act(async () => {
    const version = el('.device-versions input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(version,'0.3.0')
    version.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await click('.device-versions button','保存')
  expect(el('.device-versions summary').textContent).toContain('2 台不同')
  await click('.device-versions button','跟随内置版本')
  expect(el('.device-versions summary').textContent).toContain('1 台不同')
  expect(change.mock.calls.map(([req]) => req)).toEqual([{action:'version',version:'0.3.0'},{action:'version',version:''}])
})

test('upgrade confirms the exact release and connection and waits for the verified reconnection', async () => {
  const clientInfo = {name:'mac',transport:'ws',state:'connected',hostd_version:'0.1.0',connected_ms:555}
  const offer = {status:'ready',version:'0.1.1',sha256:'a'.repeat(64),size:1048576}
  const start = {available:true,bundled_version:'0.1.1',clients:[clientInfo],upgrades:{mac:offer}}
  const key = ['mcp-status','/work']
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue(start)
  const upgrade = vi.spyOn(agentApi,'upgradeDevices').mockResolvedValue({...start,upgrades:{mac:{...offer,status:'downloading'}}})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.device-upgrade button','更新到')
  expect(el('.upgrade-review').textContent).toContain('0.1.0 → 0.1.1')
  expect(el('.upgrade-review').textContent).toContain('1.0 MiB')
  await click('.upgrade-review .plain-button')
  expect(upgrade).not.toHaveBeenCalled()
  await click('.device-upgrade button','更新到')
  client.setQueryData(key,{...start,clients:[{...clientInfo,connected_ms:666}]})
  await tick()
  expect(el('.upgrade-review')).toBeNull()
  await click('.device-upgrade button','更新到')
  await click('.upgrade-review .primary-button')
  expect(upgrade.mock.calls.map(([req])=>req)).toEqual([{devices:[{name:'mac',connected_ms:666,version:'0.1.1',sha256:offer.sha256}]}])
  expect(el('.device-upgrade').textContent).toContain('正在下载')
  client.setQueryData(key,{...start,clients:[],offline:[{...clientInfo,connected_ms:undefined,state:'disconnected',last_seen_ms:800}],upgrades:{mac:{...offer,status:'restarting'}}})
  await tick()
  expect(el('.device-upgrade').textContent).toContain('等待新版 hostd 重连')
  expect(el('.device-forget')).toBeNull()
  client.setQueryData(key,{...start,clients:[{...clientInfo,connected_ms:998}],upgrades:{mac:{...offer,status:'rolled_back'}}})
  await tick()
  expect(el('.device-upgrade [role=alert]').textContent).toContain('已自动回滚并重连')
  await click('.device-upgrade button','重试')
  expect(el('.upgrade-review').textContent).toContain('0.1.0 → 0.1.1')
  await click('.upgrade-review .plain-button')
  client.setQueryData(key,{...start,clients:[{...clientInfo,connected_ms:999,hostd_version:'0.1.1'}],upgrades:{mac:{...offer,status:'updated'}}})
  await tick()
  expect(el('.device-upgrade').textContent).toContain('更新完成，已重连')
  expect(el('.device-upgrade button')).toBeNull()
})

test('an unavailable package or a newer hostd never presents an install button', async () => {
  await render('/?view=mobile')
  await click('.mobile-connection')
  const key = ['mcp-status','/work']
  const snapshot = client.getQueryData<MCPStatusSnapshot>(key)!
  client.setQueryData(key,{...snapshot,upgrades:{
    'ykmac-mini':{status:'unavailable',version:'0.1.1'},'yk-3':{status:'newer',version:'0.1.1'},
  }})
  await tick()
  expect(el('.device-upgrade button')).toBeNull()
  expect(el('.machine-list').textContent).toContain('已阻止降级')
  expect(el('.machine-list').textContent).toContain('尚无已签名的目标版本')
})

async function openSkills() {
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('[aria-label="管理 yk-3 的 Skill"]')
  expect(el('.mobile-skills .agent-machine-switch [aria-pressed=true]').textContent).toBe('yk-3')
}

async function chooseSource(value: string) {
  const field = document.querySelector<HTMLSelectElement>('.skill-source select')!
  await act(async () => {
    field.value = value
    field.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await tick()
}

test('skill installation requires confirmation and an offline destination never becomes the server', async () => {
  const skills = vi.spyOn(agentApi,'skills').mockResolvedValue({})
  await openSkills()
  await click('.agent-file-connect button','安装')
  expect(el('.skill-review').textContent).toContain('Codex · yk-3')
  await click('.skill-review button','取消')
  expect(skills.mock.calls.map(([req]) => req.action)).toEqual(['list'])
  await click('.agent-file-connect button','安装')
  const key = ['mcp-status','/work']
  const snapshot = client.getQueryData<MCPStatusSnapshot>(key)!
  client.setQueryData(key,{...snapshot,clients:snapshot.clients.filter(c => c.name !== 'yk-3')})
  await tick()
  expect(el('.skill-review')).toBeNull()
  expect(el('.agent-files [role=alert]').textContent).toContain('yk-3')
  client.setQueryData(key,snapshot)
  await tick()
  await click('.agent-file-connect button','安装')
  await click('.skill-review .primary-button')
  expect(skills.mock.calls.map(([req]) => req).filter(r => r.action !== 'list')).toEqual([{
    action:'install-wuwei',client:'codex',machine:'yk-3',name:'.codex/skills/wuwei-skill',expected:'missing',
  }])
  await click('.mobile-skills .mobile-back')
  expect(el('.mobile-machine-status')).toBeTruthy()
})

test('skill sync uses both displayed revisions and removes selections when switching sources', async () => {
  const name = '.codex/skills/demo'
  const skills = vi.spyOn(agentApi,'skills').mockImplementation(async req => req.action === 'list' ? {
    items:{[name]:'old'}, sources:req.source ? {[name]:'new'} : undefined, changes:{[name]:['run.sh']},
  } : {backed_up:true})
  await openSkills()
  await click('.skill-modes button','对比与同步')
  await chooseSource('ykmac-mini')
  expect(el('.skill-direction').textContent).toContain('ykmac-mini → yk-3')
  expect(el('.skill-items').textContent).toContain('1 个文件不同')
  await click('.skill-items input[type=checkbox]')
  expect(el('.agent-file-heading').textContent).toContain('同步所选')
  await chooseSource('')
  expect(el('.agent-file-heading').textContent).not.toContain('同步所选')
  expect(el('.skill-items input[type=checkbox]')).toBeNull()
  await chooseSource('ykmac-mini')
  await click('.skill-items button','同步')
  expect(el('.skill-review').textContent).toContain('old → new')
  await click('.skill-review .primary-button')
  expect(skills.mock.calls.map(([req]) => req).filter(r => r.action === 'sync')).toEqual([{
    action:'sync',name,client:'codex',machine:'yk-3',source:'ykmac-mini',expected:'old',source_version:'new',
  }])
  expect(el('.agent-files [role=status]').textContent).toContain('已备份')
})

test('skill history restores only the selected backup for the displayed target', async () => {
  const name = '.codex/skills/demo'
  const skills = vi.spyOn(agentApi,'skills').mockResolvedValue({
    items:{[name]:'old'}, history:[{id:'change-a',time:10,client:'codex',kind:'skill',name}],
  })
  await openSkills()
  await click('.skill-modes button','版本历史')
  await click('.skill-items button','恢复')
  await click('.skill-review .primary-button')
  expect(skills.mock.calls.map(([req]) => req).find(r => r.action === 'restore')).toEqual({
    action:'restore',name,client:'codex',machine:'yk-3',expected:'old',backup_id:'change-a',
  })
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
    await click('.mobile-tabs [role=menuitem]','笔记')
    items[0].terminal.status = 'blocked'
    await tick(4100)
    await tick()
    expect(showNotification).toHaveBeenCalledOnce()
    await click('.mobile-workspace')
    expect(el('.tab-workspace')).toBeTruthy()
    await act(async () => { worker.dispatchEvent(new MessageEvent('message',{data:'wuwei:open-inbox'})) })
    await tick()
    expect(el('.mobile-switch [aria-checked=true]').textContent).toContain('通知')
    expect(el('.mobile-row').textContent).toContain('codex')
  } finally { Reflect.deleteProperty(navigator, 'serviceWorker') }
})

test('drafts survive Back, notifications and resize without following a replacement process', async () => {
  vi.stubGlobal('isSecureContext', true)
  await render()
  await click('.mobile-row','Review release')
  await draft('Stay with this process')
  await click('.mobile-back')
  await click('.mobile-row','Review release')
  expect(composer().value).toBe('Stay with this process')
  await resize(false)
  await resize(true)
  await click('.mobile-row','Review release')
  expect(composer().value).toBe('Stay with this process')
  await act(async () => { window.dispatchEvent(new Event('wuwei:open-inbox')) })
  await tick()
  expect(el('.mobile-session')).toBeNull()
  await click('.mobile-row','Review release')
  expect(composer().value).toBe('Stay with this process')
  await click('.mobile-back')
  await click('.mobile-switch button','会话')
  items[1].created_ms = execution.created_ms = 2000
  await click('.mobile-header [aria-label="刷新"]')
  await click('.mobile-row','Review release')
  expect(composer().value).toBe('')
})

test.each([true,false])('an in-flight session send survives resize and dismissal, ok = %s', async ok => {
  await render()
  await click('.mobile-row','Review release')
  await draft('Keep the receipt')
  let finish!: (response:Response)=>void
  inputRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await click('.mobile-compose .ui-compose-send')
  await resize(false)
  expect(el('.mobile-session')).toBeNull()
  await resize(true)
  await click('.mobile-row','Review release')
  expect(el('.mobile-compose .ui-compose-send').disabled).toBe(true)
  expect(el('.console-receipt').textContent).toContain('发送中')
  await click('.mobile-back')
  await act(async () => finish(Response.json({ok})))
  await tick()
  await click('.mobile-row','Review release')
  expect(el('.console-receipt').textContent).toContain(ok ? '已发送' : '请先核对终端再重试')
  expect(composer().value).toBe(ok ? '' : 'Keep the receipt')
  expect(!!el('.mobile-message[data-user=true]')).toBe(ok)
  expect(inputRequest).toHaveBeenCalledOnce()
})

test('cross-path session shows live activity, assistant replies and accepts follow-ups while working', async () => {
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
  expect(el('.mobile-detail .mobile-switch [aria-pressed=true]').getAttribute('aria-label')).toBe('对话')
  expect(el('.mobile-detail').textContent).not.toContain('请在原知识库')
  expect(el('.console-event').textContent).toBe('Preparing')
  expect(el('.console-call[data-tone=active] .call-name').textContent).toBe('Read')
  expect(el('.console-duration').textContent).toBe('…')
  expect(inputRequest).not.toHaveBeenCalled()
  await click('.mobile-detail [aria-label="详情"]')
  expect(el('.mobile-info').textContent).toContain('/Users/yk/work/TheForest')
  await draft('  Review README.md\n再看看')
  expect(inputRequest).not.toHaveBeenCalled()
  let finish!: (response: Response) => void
  inputRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await click('.mobile-compose [aria-label="发送"]')
  expect(inputRequest).toHaveBeenCalledExactlyOnceWith({
    terminal:'ykmac-mini/t34',text:'  Review README.md\n再看看',
    instance:{pid:34,created_ms:1000,group_id:'default',status:'working',turn:3,vault:'/Users/yk/work/TheForest',message:'Running checks'},
  })
  expect(el('.mobile-message[data-user=true]').textContent).toContain('发送中…')
  expect(el('.mobile-compose .ui-compose-send').disabled).toBe(true)
  await act(async () => finish(Response.json({ok:true})))
  await tick()
  expect(el('.mobile-message[data-user=true] .console-meta').textContent).toContain('you')
  expect(el('.console-receipt').textContent).toMatch(/^已发送 \d\d:\d\d$/)
  expect(el('.mobile-message[data-user=true] p').textContent).toBe('  Review README.md\n再看看')
  expect(composer().value).toBe('')
  execution.events.push({at:2700,kind:'tool',call_id:'a',title:'Read',state:'completed'})
  execution.replies = [{at:Date.now(),text:'Checked the release notes'}]
  execution.detail = 'Review completed'
  await tick(2600)
  await tick()
  expect(el('.call-name').textContent).toBe('Read')
  expect(el('.console-duration').textContent).toBe('400ms')
  expect(el('.mobile-message[data-user=false] .console-meta').textContent).toContain('agent')
  expect(el('.mobile-thread').textContent).toContain('Checked the release notes')
  expect(el('.mobile-thread').textContent).toContain('Review completed')
  expect(requests.some(path => /agent\/(start|prompt|herdr\/(bind|spawn|watch))/.test(path))).toBe(false)
})

test('failed delivery restores the draft and only retries on an explicit send', async () => {
  await render()
  await click('.mobile-row','Review release')
  expect(composer().form).toBe(el('form.mobile-compose'))
  inputRequest.mockResolvedValueOnce(Response.json({error:'Offline'}, {status:503}))
  await draft('Keep Mixed Case')
  await click('.mobile-compose [aria-label="发送"]')
  expect(composer().value).toBe('Keep Mixed Case')
  expect(el('.mobile-controls [role=alert]').textContent).toContain('重试')
  expect(el('.mobile-message[data-user=true]')).toBeNull()
  await tick(5000)
  expect(inputRequest).toHaveBeenCalledTimes(1)
  await click('.console-receipt button','重试')
  expect(inputRequest).toHaveBeenCalledTimes(2)
  expect(inputRequest.mock.calls[0]).toEqual(inputRequest.mock.calls[1])
  expect(composer().value).toBe('')
  expect(el('.mobile-message[data-user=true] .console-meta').textContent).toContain('you')
  expect(el('.console-receipt').textContent).toMatch(/^已发送 \d\d:\d\d$/)
})

test('a blank approval cannot be accepted from chat or pending, and offers the agent terminal', async () => {
  items[1].kind = 'permission'
  items[1].terminal.status = 'blocked'
  items[1].message = undefined
  execution.agent.title = 'Review release'
  execution.detail = ''
  execution.messages = [{at: 3800, role: 'assistant', text: 'Previous progress'}]
  execution.tools = [{name:'exec', state:'completed', started_ms:3500, summary:'Previous command'}]
  await render()
  await click('.mobile-row','Review release')
  expect(el('.mobile-prompt').textContent).toContain('没有收到这次审批的内容')
  expect(el('.mdeck-key-allow').disabled).toBe(true)
  expect(el('.mdeck-key-deny').disabled).toBe(true)
  await click('.mdeck-key-allow')
  await click('.mdeck-bottom-tabs button','待处理')
  expect(el('.mdeck-approval-card').textContent).not.toContain('Review release')
  expect(el('.mdeck-approval-note').textContent).toContain('没有收到这次审批的内容')
  expect(el('.mdeck-approval-allow').disabled).toBe(true)
  expect(el('.mdeck-approval-deny').disabled).toBe(true)
  await click('.mdeck-approval-allow')
  expect(inputRequest).not.toHaveBeenCalled()
  const streams = terminalStreams()
  await click('.mdeck-approval-note button','查看终端')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(el('.mdeck-term-stage')).not.toBeNull()
  expect(streams[0].url).toContain('terminal=ykmac-mini%2Ft34')
})

test('both approval views recover the exact pending tool, then drop it on a stale or incomplete refresh', async () => {
  items[1].kind = 'permission'
  items[1].message = '   '
  items[1].terminal.status = 'blocked'
  execution.detail = ''
  execution.agent.title = 'Review release'
  execution.events = [{at:3400,turn:3,kind:'status',state:'working'}]
  execution.tools = [
    {name:'exec',state:'started',started_ms:3000,summary:'Old turn'},
    {name:'exec',state:'completed',started_ms:3500,output:'Script running with cell ID g25:21',
      args:'await tools.exec_command({cmd:"go test", "justification": "允许执行测试吗？"})'},
    {name:'wait',state:'started',started_ms:4000,args:'{"cell_id":"g25:21","yield_time_ms":1000}'},
  ]
  await render()
  await click('.mobile-row','Review release')
  expect(el('.mobile-prompt').textContent).toBe('允许执行测试吗？')
  expect(el('.mdeck-key-allow').disabled).toBe(false)
  await click('.mdeck-bottom-tabs button','待处理')
  expect(el('.mdeck-approval-code').textContent).toBe('允许执行测试吗？')
  expect(el('.mdeck-approval-input').textContent).toContain('cmd:"go test"')
  execution.tools[2].args = '{"cell_id":"g25:22"}'
  await click('.mobile-detail [aria-label="刷新"]')
  expect(el('.mdeck-approval-code')).toBeNull()
  expect(el('.mdeck-approval-allow').disabled).toBe(true)
  execution.tools = [{name:'exec',state:'started',started_ms:4000,args:'{"justification":"Do not show"}'}]
  execution.tools_issue = 'ambiguous'
  await click('.mobile-detail [aria-label="刷新"]')
  await click('.mdeck-bottom-tabs button','对话')
  expect(el('.mobile-prompt').textContent).not.toContain('Do not show')
  expect(el('.mdeck-key-allow').disabled).toBe(true)
  expect(inputRequest).not.toHaveBeenCalled()
})

test('permission keys require an exact shared turn, process and prompt across staggered polls', async () => {
  items[1].terminal.status = 'blocked'
  items[1].kind = 'permission'
  const prefix = 'a'.repeat(205)
  items[1].message = prefix + '1'
  execution.detail = prefix + '2'
  const allow = '.mobile-keys [aria-label="允许 (y)"]'
  await render()
  await click('.mobile-row','Review release')
  expect(el(allow).disabled).toBe(true)
  await draft('y')
  expect(el('.mobile-compose .ui-compose-send').disabled).toBe(true)
  await click(allow)
  execution.turn = 4
  items[1].message = execution.detail
  await tick(4100)
  await tick()
  expect(el(allow).disabled).toBe(true)
  await click(allow)
  items[1].terminal.turn = 4
  await click('.mobile-detail [aria-label="刷新"]')
  expect(el('.mobile-prompt').textContent).toBe(prefix + '2')
  expect(el(allow).disabled).toBe(false)
  execution.detail = 'Another action'
  await tick(2600)
  await tick()
  expect(el(allow).disabled).toBe(true)
  expect(el('.mobile-keys [aria-label="拒绝 (n)"]').disabled).toBe(true)
  expect(inputRequest).not.toHaveBeenCalled()
  items[1].message = execution.detail
  await click('.mobile-detail [aria-label="刷新"]')
  expect(el('.mobile-prompt').textContent).toBe('Another action')
  await click(allow)
  expect(inputRequest).toHaveBeenCalledExactlyOnceWith({terminal:'ykmac-mini/t34', keys:['y','enter'],
    instance:{status:'blocked',kind:'permission',message:'Another action',pid:34,created_ms:1000,turn:4,group_id:'default',vault:'/work'}})
  expect(composer().value).toBe('y')
})

test.each(['question','auth','blocked','waiting','attention'])('%s never offers permission shortcuts', async state => {
  items[1].terminal.status = 'blocked'
  items[1].kind = execution.agent.state = state
  await render()
  await click('.mobile-row','Review release')
  expect(buttons('.mobile-keys > button')).toHaveLength(0)
  expect(buttons('.mobile-compose [role=menuitem]:enabled').map(b => b.title)).toEqual(['Enter','Esc','Ctrl+C','换模型接力'])
  expect(inputRequest).not.toHaveBeenCalled()
})

test.each(['pid','created_ms'])('a zero %s is never sufficient for permission or terminal access', async field => {
  if (field === 'pid') items[1].terminal.pid = execution.pid = 0
  else items[1].created_ms = execution.created_ms = 0
  await render()
  await click('.mobile-row','Review release')
  expect(el('.mobile-keys button:enabled')).toBeNull()
  expect(composer().disabled).toBe(true)
  expect(inputRequest).not.toHaveBeenCalled()
})

test.each(['/api/personal/execution', '/api/agent/herdr/inbox'])('shortcuts wait for a fresh %s after submission', async path => {
  await render()
  await click('.mobile-row','Review release')
  const original = window.fetch
  let resume!: () => void
  const delayed = new Promise<void>(resolve => { resume = resolve })
  vi.stubGlobal('fetch', async (url:string, init:RequestInit) => {
    if (url.startsWith(path)) await delayed
    return original(url, init)
  })
  await click('.mobile-keys [aria-label="允许 (y)"]')
  const deny = '.mobile-keys [aria-label="拒绝 (n)"]'
  expect(el(deny).disabled).toBe(true)
  await click(deny)
  expect(inputRequest).toHaveBeenCalledOnce()
  await act(async () => resume())
  await tick()
  expect(el(deny).disabled).toBe(false)
})

test('offline history stays readable only for the verified process and does not echo status as a reply', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  const text = 'All checks passed'
  execution.replies = [{at:3000,text}]
  execution.detail = text
  execution.events = [{kind:'status',state:'done',title:text,at:3001}]
  await render()
  await click('.mobile-row','Review release')
  offline = true
  await click('.mobile-detail [aria-label="刷新"]')
  expect(el('.mobile-thread').textContent.match(/All checks passed/g)).toHaveLength(1)
  expect(el('.mobile-message[data-user=false]').textContent).toContain(text)
  expect(composer().disabled).toBe(true)
  offline = false
  items[1].created_ms = 2001
  await click('.mobile-detail [aria-label="刷新"]')
  expect(el('.mobile-thread').textContent).not.toContain(text)
})

test('quick keys and cancel send only the requested keys and keep the draft', async () => {
  await render()
  await click('.mobile-row','Review release')
  await draft('draft')
  expect(buttons('.mobile-keys>button').map(b => b.textContent)).toEqual(['批准','拒绝'])
  await click('.mobile-keys [aria-label="允许 (y)"]')
  await click('.mobile-keys [aria-label="拒绝 (n)"]')
  for (const key of ['Enter','Esc']) await click('.mobile-compose [role=menuitem]', key)
  items[1].terminal.status = execution.agent.state = 'working'
  await click('.mobile-detail [aria-label="刷新"]')
  expect(buttons('.mobile-keys>button')).toHaveLength(0)
  await click('.mobile-compose [role=menuitem]','Ctrl+C')
  expect(inputRequest.mock.calls.map(([body]) => body)).toEqual(
    [['y','enter'],['n','enter'],['enter'],['esc'],['ctrl+c']].map(keys =>
      expect.objectContaining({terminal:'ykmac-mini/t34',instance:expect.objectContaining({pid:34}),keys})))
  expect(composer().value).toBe('draft')
  expect(requests).not.toContain('/api/agent/cancel')
})

test('a failed permission key can only be retried for the same prompt and never submits the draft', async () => {
  await render()
  await click('.mobile-row','Review release')
  await draft('keep local')
  inputRequest.mockResolvedValueOnce(Response.json({ok:false})).mockResolvedValueOnce(Response.json({ok:false}))
  await click('.mobile-keys [aria-label="允许 (y)"]')
  await click('.console-receipt button', '重试 y')
  expect(inputRequest.mock.calls[1]).toEqual(inputRequest.mock.calls[0])
  expect(el('.console-receipt button')).toBeTruthy()
  execution.detail = 'Confirm a different action'
  await tick(2600)
  await tick()
  expect(el('.console-receipt button')).toBeNull()
  expect(inputRequest).toHaveBeenCalledTimes(2)
  expect(composer().value).toBe('keep local')
})

function terminalStreams() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const streams: Stream[] = []
  class Stream {
    onmessage?: (event: MessageEvent) => void
    close = vi.fn()
    constructor(readonly url: string) { streams.push(this) }
    frame(data: object) { this.onmessage?.(new MessageEvent('message', {data:JSON.stringify(data)})) }
  }
  vi.stubGlobal('EventSource', Stream)
  return streams
}

test('terminal follows read-only SSE, decodes split ANSI and UTF-8, and detaches on switch and close', async () => {
  await render()
  const streams = terminalStreams()
  await click('.mobile-row','Review release')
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
  expect(el('.mobile-terminal-status span').textContent).toBe('100×32')
  const screen = el('.mobile-screen')
  Object.defineProperties(screen, {scrollHeight:{value:900}, clientHeight:{value:250}})
  screen.scrollTop = 150
  await act(async () => { screen.dispatchEvent(new Event('scroll')) })
  expect(el('.mobile-terminal-status span').textContent).toBe('100×32 · 已暂停')
  streams[0].frame({data:btoa('\r\x1b[2Kdone')})
  await tick(100)
  expect(el('.mobile-screen pre').textContent).toBe('实时 output\ndone')
  expect(screen.scrollTop).toBe(150)
  const rule = '─'.repeat(96)
  streams[0].frame({data:btoa(String.fromCharCode(...new TextEncoder().encode('\r\n' + rule)))})
  await tick(100)
  expect(el('.mobile-screen pre').textContent).toContain(rule)
  await loadMobileStyles()
  expect(getComputedStyle(el('.mobile-screen pre')).whiteSpace).toBe('pre')
  await click('.mobile-terminal-status button','折行')
  expect(getComputedStyle(el('.mobile-screen pre')).whiteSpace).toBe('pre-wrap')
  expect(el('.mobile-terminal-status span').textContent).toBe('100×32 · 已暂停')
  await click('.mobile-terminal-status button','原宽')
  expect(getComputedStyle(el('.mobile-screen pre')).whiteSpace).toBe('pre')
  await tick(4100)
  expect(streams).toHaveLength(1)
  await click('.mobile-detail .mobile-switch button','对话')
  expect(streams[0].close).toHaveBeenCalledOnce()
  expect(composer().value).toBe('Unsent')
  await click('.mobile-detail .mobile-switch button','终端')
  await act(async () => streams[1].frame({ended:true}))
  expect(el('.mobile-detail').textContent).toContain('终端已断开')
  expect(el('.mobile-compose')).toBeNull()
  expect(streams[1].close).toHaveBeenCalledOnce()
  await click('.mobile-detail [aria-label="刷新"]')
  await click('.mobile-detail .mobile-back')
  expect(streams[2].close).toHaveBeenCalledOnce()
  expect(inputRequest).not.toHaveBeenCalled()
  expect(requests.some(path => path.includes('/herdr/watch'))).toBe(false)
})

test('an unbound local shell opens a direct terminal without a chat composer or card', async () => {
  items[0] = {current_vault:false, created_ms:200, terminal:{address:'t1',program:'shell',pid:22,state:'live'}}
  execution = {agent:{id:'t1',machine:'vm',state:'live',provider:'shell',herdr:true},created_ms:200,observed_ms:Date.now(),events:[]}
  await render()
  await click('.mobile-row','shell')
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  expect(el('.mobile-compose,.mobile-detail .mobile-switch')).toBeNull()
  expect(inputRequest).not.toHaveBeenCalled()
})

test('the foreground job switches between a Shell and Agent chat without transferring drafts or pinning the view', async () => {
  items[1].terminal = {...items[1].terminal, title:'cd work', program:'/bin/zsh', status:'idle', turn:undefined}
  items[1].message = 'cd work'
  execution = {...execution, agent:{...execution.agent, provider:'zsh', state:'idle'}, turn:undefined, detail:undefined,
    events:[{at:1000, kind:'lifecycle', state:'created'}]}
  await render()
  const streams = terminalStreams()
  await click('.mobile-row','cd work')
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  expect(el('.mobile-title .ap-face, .mobile-message, .mobile-compose')).toBeNull()
  execution.agent.provider = 'codex'
  execution.replies = [{at:2000,text:'Ready'}]
  await tick(2600)
  await tick()
  expect(el('.mobile-message[data-user=false]').textContent).toContain('Ready')
  expect(el('.mobile-message[data-user=true]')).toBeNull()
  expect(composer().placeholder).toBe('发消息...')
  expect(el('.mobile-compose .photos-add')).toBeTruthy()
  await draft('Unsent chat')
  await click('.mobile-detail .mobile-switch button', '终端')
  await act(async () => { await vi.dynamicImportSettled() })
  await tick(4100)
  expect(el('.mobile-screen')).toBeTruthy()
  expect(streams).toHaveLength(2)
  expect(streams[0].close).toHaveBeenCalledOnce()
  execution.agent.provider = 'zsh'
  await tick(2600)
  await tick()
  expect(streams[1].close).toHaveBeenCalledOnce()
  expect(el('.mobile-pty .herdr-viewport')).toBeTruthy()
  expect(el('.mobile-compose,.terminal-preview')).toBeNull()
  execution.agent.provider = 'claude'
  await tick(2600)
  await tick()
  expect(el('.mobile-pty')).toBeNull()
  expect(composer().value).toBe('Unsent chat')
  expect(inputRequest).not.toHaveBeenCalled()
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
  expect(el('.mobile-compose .ui-compose-send').disabled).toBe(true)
  expect(buttons('.mobile-keys button').every(button => button.disabled)).toBe(true)
  expect(inputRequest).not.toHaveBeenCalled()
})

test('tool rows fold when completed and can reopen with redacted input and results', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  execution.observed_ms = 5500
  execution.events = [{at:2000,kind:'tool',state:'started',call_id:'a',title:'exec_command'}]
  execution.tools = [
    {call_id:'a', name:'exec_command', state:'completed', started_ms:2000, completed_ms:3200, summary:'go test ./...',
      args:'{"cmd":"go test ./...","token":"•••"}', output:'ok\n42 tests'},
    {call_id:'b', name:'Read', state:'started', started_ms:4000, summary:'src/App.tsx', args:'{"file_path":"src/App.tsx"}'},
    {call_id:'c', name:'Grep', state:'failed', started_ms:4100, completed_ms:4200, summary:'main', args:'{"pattern":"main"}',
      output:'permission denied •••\nsecond line'},
    {call_id:'d', name:'apply_patch', state:'completed', started_ms:4200, completed_ms:4646, summary:'MobileSession.tsx'},
  ]
  expect(herdrParts([...execution.events, ...execution.tools])[0]).toMatchObject({
    kind: 'call', id: 'a', tool: {name: 'exec_command', args: execution.tools[0].args, output: 'ok\n42 tests'},
  })
  expect(executionStep(execution)).toBe('Read · src/App.tsx')
  expect(executionStep({...execution, agent:{...execution.agent, provider:'agy'}})).toBe('apply_patch · MobileSession.tsx')
  expect(executionStep({...execution, agent:{...execution.agent, state:'idle'}})).toBe('apply_patch · MobileSession.tsx')
  await render()
  await click('.mobile-row','Review release')
  expect(buttons('.console-toggle')).toHaveLength(4)
  await loadMobileStyles()
  const first = el('.console-toggle')
  expect(first.getAttribute('aria-expanded')).toBe('false')
  expect(getComputedStyle(first).fontVariantNumeric).toBe('tabular-nums')
  expect(buttons('.call-name').map(b => b.textContent)).toEqual(['Read', 'Grep', 'apply_patch'])
  expect(first.textContent).toContain('运行 Go 测试1.2s')
  expect(first.textContent).not.toContain('go test')
  expect(el('.console-call[data-tone=active]').textContent).toContain('src/App.tsx…')
  expect(el('.console-call:last-child .console-duration').textContent).toBe('446ms')
  expect(el('.mobile-controls .console-latest span').textContent).toBe('R src/App.tsx')
  expect(el('.mobile-thread').textContent).not.toContain('42 tests')
  expect(el('.console-call[data-tone=error] .console-error').textContent).toBe('permission denied •••')
  expect(el('.mobile-thread').textContent).not.toContain('second line')
  expect(el('.execution-events')).toBeNull()
  await click('.console-toggle', '运行 Go 测试')
  expect(el('.console-detail .call-actions').textContent).toContain('exec_command')
  expect(el('.console-detail time').textContent).toBe(activityTime(2000))
  expect(el('.console-detail').textContent).toContain('命令')
  expect(el('.console-detail pre').textContent).toBe('go test ./...')
  expect(el('.console-detail .hljs-attr').textContent).toBe('"token"')
  expect(el('.console-detail').textContent).toContain('"token": "•••"')
  expect(el('.console-detail').textContent).toContain('结果ok\n42 tests')
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText}})
  try {
    await click('.console-copy', '复制')
    expect(writeText).toHaveBeenCalledExactlyOnceWith('go test ./...' + '\n\nok\n42 tests')
    expect(el('.console-copy').textContent).toBe('已复制')
    await tick(1900)
    expect(el('.console-copy').textContent).toBe('复制')
  } finally { Reflect.deleteProperty(navigator, 'clipboard') }
  await click('.console-toggle', '运行 Go 测试')
  expect(el('.console-detail').closest('[inert]')).toBeTruthy()
  await tick(220)
  expect(el('.console-detail')).toBeNull()
  await click('.console-toggle', 'main')
  expect(el('.console-call[data-tone=error] .console-detail').textContent).toContain('参数')
  expect(el('.console-detail').textContent).toContain('错误permission denied •••\nsecond line')
  await click('.console-toggle', 'src/App.tsx')
  execution.tools[1] = {...execution.tools[1], state:'completed', completed_ms:6000, output:'file contents'}
  await tick(2600)
  await tick()
  expect(el('.console-call:nth-child(2) .console-toggle').getAttribute('aria-expanded')).toBe('false')
  await click('.console-toggle', 'src/App.tsx')
  expect(el('.console-call:nth-child(2) .console-detail')?.textContent).toContain('file contents')
  expect(inputRequest).not.toHaveBeenCalled()
})

test('an unverified agy transcript explains why tool details are unavailable', async () => {
  execution.agent.provider = 'agy'
  execution.tools_issue = 'ambiguous'
  execution.detail = ''
  await render()
  await click('.mobile-row','Review release')
  expect(el('.mobile-thread').textContent).toContain('会话标识不唯一，未读取工具详情。')
  expect(el('.console-toggle')).toBeNull()
  expect(requests.some(path => path.includes('herdr/watch'))).toBe(false)
})

test('bare hooks fold across idle flips within a turn and link to the read-only terminal', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  execution.detail = '工作中'
  execution.events = [
    {kind:'status', state:'working', at:1000, turn:3},
    {kind:'tool', title:'exec', state:'started', at:2000, call_id:'a'},
    {kind:'tool', title:'exec', state:'completed', at:3000, call_id:'a'},
    {kind:'status', state:'idle', at:4000, turn:3},
    {kind:'status', state:'working', at:5000, turn:3},
    {kind:'tool', title:'exec', state:'completed', at:110000},
    {kind:'status', state:'working', at:111000, turn:4},
    {kind:'tool', title:'exec', state:'completed', at:112000},
    {kind:'tool', title:'exec', state:'failed', at:113000},
  ]
  await render()
  await click('.mobile-row','Review release')
  expect(buttons('.console-turn').map(b => b.textContent)).toEqual(
    ['第 3 轮 · ' + activityTime(1000).slice(0,5), '第 4 轮 · ' + activityTime(111000).slice(0,5)])
  expect(el('.mobile-thread').textContent).not.toMatch(/工作中|空闲|调用完成|开始调用/)
  expect(buttons('.console-fold')).toHaveLength(1)
  expect(el('.console-fold').textContent).toBe('2 × exec · 1m 48s · 查看终端 →')
  expect(buttons('.console-call')).toHaveLength(2)
  expect(el('.console-call[data-tone=error]').textContent).toContain('失败')
  vi.stubGlobal('EventSource', class { close() {} })
  await click('.console-fold')
  expect(el('.mobile-detail .mobile-switch [aria-pressed=true]').getAttribute('aria-label')).toBe('终端')
  await click('.mobile-detail .mobile-switch button', '对话')
  await click('.console-toggle')
  await click('.console-terminal-link', '无详情记录')
  expect(el('.mobile-detail .mobile-switch [aria-pressed=true]').getAttribute('aria-label')).toBe('终端')
  expect(inputRequest).not.toHaveBeenCalled()
})

test('agy shows only the current command as active, with terse file, web and task grammar', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  execution.agent.provider = 'agy'
  execution.tools = [
    {name:'view_file', state:'started', started_ms:1000, summary:'http.go'},
    {name:'write_to_file', state:'completed', started_ms:2000, completed_ms:16000, summary:'notes.md'},
    {name:'web_search', state:'completed', started_ms:16000, completed_ms:56500, args:'{"urls":["a","b"]}'},
    {name:'manage_task', state:'completed', started_ms:57000, summary:'check lint'},
    {name:'run_command', state:'started', started_ms:58000, args:'{"CommandLine":"git status --short"}'},
  ]
  await render()
  await click('.mobile-row','Review release')
  expect(buttons('.call-name').map(b => b.textContent)).toEqual(['view_file','write_to_file','web_search','manage_task'])
  expect(buttons('.console-duration').map(b => b.textContent)).toEqual(['','14.0s','40.5s','','…'])
  expect(buttons('.console-call[data-tone=active]')).toHaveLength(1)
  expect(el('.console-call[data-tone=active] .console-action').textContent).toBe('执行中… 检查 Git 工作区状态')
  await click('.console-toggle', '检查 Git 工作区状态')
  expect(el('.console-detail pre').textContent).toBe('git status --short')
  expect(el('.console-activity').textContent).toContain('2 refs')
})

test('adjacent turns share one live reply and never append the opening prompt as a step', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  items[1].message = '梳理 wuwei 功能'
  execution.detail = undefined
  execution.agent.provider = 'agy'
  execution.turn = 84
  const title = '**已部署** https://example.org/，小米上的 DOM'
  execution.events = [
    {kind:'status', state:'question', at:1500, turn:82, title:'请确认具体情况'},
    {kind:'status', state:'question', at:1500, turn:83, title:'请确认具体情况'},
    {kind:'status', state:'done', at:2000, turn:83, title},
    {kind:'status', state:'done', at:2000, turn:84, title},
    {kind:'status', state:'working', at:3000, turn:84},
  ]
  const command = "node --input-type=module <<'NODE'\nimport {spawn} from 'node:child_process'\nNODE"
  execution.tools = [{name:'run_command', started_ms:4000, state:'started', summary:'"node --input-type=module…',
    args:JSON.stringify({CommandLine:JSON.stringify(command), toolSummary:'Capture screenshots', WaitMsBeforeAsync:8000})}]
  await render()
  await click('.mobile-row','Review release')
  expect(buttons('.console-turn')).toHaveLength(2)
  expect(buttons('.console-turn')[1].textContent).toContain('第 84 轮')
  expect(buttons('.console-event')).toHaveLength(2)
  expect(buttons('.console-event')[0].textContent).toBe('请确认具体情况')
  expect(el('.console-event strong').textContent).toBe('已部署')
  expect(el('.console-event a').getAttribute('href')).toBe('https://example.org/')
  await click('.console-event button')
  expect(el('.console-event button').getAttribute('aria-expanded')).toBe('true')
  await act(async () => {
    el('.console-event button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape', bubbles:true}))
  })
  expect(el('.console-event button').getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(el('.console-event button'))
  expect(el('.mobile-thread').textContent).not.toContain(items[1].message)
  expect(el('.console-latest span').textContent).toBe('Capture screenshots')
  expect(el('.console-latest small').textContent).toBe('运行中')
  await click('.console-toggle', 'Capture screenshots')
  await loadMobileStyles()
  expect(el('.console-action').textContent).toContain('Capture screenshots')
  expect(el('.console-detail pre').textContent).toBe(command)
  expect(getComputedStyle(el('.console-detail pre')).whiteSpace).toBe('pre-wrap')
  expect(el('.console-detail pre .hljs-keyword').textContent).toBe('import')
  expect(buttons('.console-detail .hljs-attr').map(b => b.textContent)).toContain('"WaitMsBeforeAsync"')
  expect(el('.console-call').textContent.match(/import/g)).toHaveLength(1)
  expect(el('.console-detail').textContent).not.toContain('CommandLine')
})

test('legacy clipped commands recover embedded newlines without interpreting shell escapes', async () => {
  const command = 'cd /work\nprintf "%s\\n" "$HOME"'
  const encoded = JSON.stringify({CommandLine:JSON.stringify(command + ' && make test')})
  execution.tools = [{name:'run_command', started_ms:2000, state:'completed', summary:'"cd /work\\nprintf…',
    args:encoded.slice(0, encoded.indexOf(' &&')) + '…'}]
  await render()
  await click('.mobile-row','Review release')
  expect(el('.console-summary').textContent).toBe('cd /work')
  await click('.console-toggle')
  expect(el('.console-detail pre').textContent).toBe(command + '…')
})

test('assistant and user Markdown is rich, inert and deduplicated only at identical timestamps', async () => {
  const text = '**Summary** with `code` and [docs](https://example.org)\n\n- first\n- second\n\n' +
    '```ts\nconst safe = "<img src=x>"\n```\n\n[bad](javascript:alert(1)) <img src=x onerror=alert(1)>'
  execution.replies = [{at:1001, text}, {at:1001, text}, {at:1002, text}]
  await render()
  await click('.mobile-row','Review release')
  expect(buttons('.mobile-message[data-user=false]')).toHaveLength(2)
  expect(el('.mobile-message strong').textContent).toBe('Summary')
  expect(el('.mobile-message p code').textContent).toBe('code')
  expect(buttons('.mobile-message li')).toHaveLength(4)
  expect(el('.mobile-message pre .hljs-keyword').textContent).toBe('const')
  expect(el('.mobile-message pre').textContent).toContain('<img src=x>')
  expect(buttons('.mobile-message a')).toHaveLength(2)
  expect(el('.mobile-message a').getAttribute('rel')).toBe('noopener noreferrer')
  expect(el('.mobile-message img, .mobile-message script, .mobile-message [onerror]')).toBeNull()
  await draft('Run **tests** in `viewer`')
  await click('.mobile-compose [aria-label="发送"]')
  expect(el('.mobile-message[data-user=true] strong').textContent).toBe('tests')
  expect(el('.mobile-message[data-user=true] code').textContent).toBe('viewer')
})

test('mobile details unwrap shell arrays, edit fields and escaped output as inert code', async () => {
  execution.tools = [
    {name:'exec_command', started_ms:2000, state:'completed', args:JSON.stringify({command:['/bin/zsh', '-lc', 'echo "ok"']}),
      output:JSON.stringify('const value = "<script>alert(1)</script>"\nconsole.log(value)')},
    {name:'edit_file', started_ms:3000, state:'completed', args:JSON.stringify({
      Path:'"src/main.ts"', Target:JSON.stringify('const x = 1\n'), Replacement:JSON.stringify('const x = 2\n'),
    })},
  ]
  await render()
  await click('.mobile-row','Review release')
  await click('.console-toggle','echo')
  expect(el('.console-detail pre').textContent).toBe('echo "ok"')
  expect(el('.console-detail .hljs-string')).toBeTruthy()
  expect(el('.console-detail script')).toBeNull()
  expect(el('.console-detail>pre .hljs-keyword').textContent).toBe('const')
  await click('.console-toggle','echo')
  await tick(220)
  await click('.console-toggle','main.ts')
  expect(buttons('.console-detail pre').map(b => b.textContent)).toEqual(['src/main.ts','const x = 1\n','const x = 2\n'])
  expect(buttons('.console-detail .hljs-keyword')).toHaveLength(2)
})

test.each([false,true])('console keeps long paths compact and falls back to selected text when clipboard rejects = %s', async rejects => {
  const writeText = vi.fn().mockRejectedValue(Error('permission denied'))
  if (rejects) Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}})
  items[1].terminal.status = execution.agent.state = 'working'
  const path = '/Users/yk/work/wuwei/viewer/src/MobileSession.tsx'
  execution.tools = Array.from({length:40}, (_, i) => ({
    call_id:'read-' + i, name:'read_file', state:i === 39 ? 'started' : 'completed',
    started_ms:2000 + i * 500, summary:path, args:JSON.stringify({path}),
  }))
  await render()
  await click('.mobile-row','Review release')
  await loadMobileStyles()
  expect(buttons('.console-call')).toHaveLength(40)
  expect(el('.console-summary').textContent).toBe('MobileSession.tsx')
  expect(getComputedStyle(el('.console-summary')).textOverflow).toBe('ellipsis')
  expect(el('.console-latest span').textContent).toBe('R MobileSession.tsx')
  expect(el('.console-latest').disabled).toBe(true)
  await click('.console-toggle')
  expect(el('.console-summary').textContent).toBe(path)
  expect(getComputedStyle(el('.console-summary')).whiteSpace).toBe('nowrap')
  expect(el('.console-detail pre').textContent).toBe(path)
  for (const button of buttons('.mobile-session button:enabled')) {
    expect(parseInt(getComputedStyle(button).minHeight), button.outerHTML).toBeGreaterThanOrEqual(40)
    expect(parseInt(getComputedStyle(button).minWidth), button.outerHTML).toBeGreaterThanOrEqual(40)
  }
  const copy = vi.fn(() => {
    const field = document.querySelector<HTMLTextAreaElement>('.mobile-session .console-selection')!
    return field.value.slice(field.selectionStart, field.selectionEnd) === execution.tools![0].args
  })
  Object.defineProperty(document, 'execCommand', {configurable:true, value:copy})
  try {
    await click('.console-copy')
    if (rejects) expect(writeText).toHaveBeenCalledOnce()
    expect(copy).toHaveBeenCalledWith('copy')
    expect(el('.console-copy').textContent).toBe('已复制')
    expect(el('.console-selection')).toBeNull()
  } finally {
    Reflect.deleteProperty(document, 'execCommand')
    if (rejects) Reflect.deleteProperty(navigator, 'clipboard')
  }
})

test('keyboard viewport tracks height and offset while the dialog is open and detaches on close', async () => {
  const viewport = Object.assign(new EventTarget(), {height:780, scale:1, offsetTop:0})
  const remove = vi.spyOn(viewport, 'removeEventListener')
  vi.stubGlobal('visualViewport', viewport)
  await render()
  await click('.mobile-row','Review release')
  const dialog = el('.mobile-session')
  viewport.height = 402
  viewport.dispatchEvent(new Event('resize'))
  viewport.offsetTop = 34
  viewport.dispatchEvent(new Event('scroll'))
  expect(dialog.style.getPropertyValue('--vv-height')).toBe('402px')
  expect(dialog.style.getPropertyValue('--vv-top')).toBe('34px')
  await click('.mobile-back')
  for (const event of ['resize','scroll']) expect(remove).toHaveBeenCalledWith(event, expect.any(Function))
  expect(dialog.style.getPropertyValue('--vv-height')).toBe('')
})

test('mobile shell defaults to Herdr-synced view with command bar, extra keys, keyboard height and direct PTY toggle', async () => {
  const viewport = Object.assign(new EventTarget(), {width:412, height:780, scale:1.0001, offsetTop:0})
  vi.stubGlobal('visualViewport', viewport)
  items[1].terminal = {...items[1].terminal, title:'pwsh', program:'pwsh.exe', status:'idle', turn:undefined, cols:66, rows:43}
  execution = {...execution, agent:{...execution.agent, provider:'pwsh', state:'idle'}, turn:undefined, detail:undefined,
    events:[{at:1000, kind:'lifecycle', state:'created'}]}
  await render()
  const streams = terminalStreams()
  await click('.mobile-row', 'pwsh')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(el('.mobile-pty .mpty-observed .herdr-viewport')).toBeTruthy()
  expect(streams).toHaveLength(1)
  // Submit command via bottom input bar and send extra shell keys without resizing remote PTY.
  const cmdInput = document.querySelector<HTMLInputElement>('.mpty-input')!
  await act(async () => {
    cmdInput.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(cmdInput, 'ls')
    cmdInput.dispatchEvent(new Event('input', {bubbles:true}))
  })
  // Simulate Android Chrome Custom Tab where visualViewport.height exceeds window.innerHeight.
  viewport.height = 446
  viewport.dispatchEvent(new Event('resize'))
  const dialog = el('.mobile-session')
  expect(dialog.style.getPropertyValue('--vv-height')).toBe('446px')
  expect(dialog.dataset.keyboard).toBe('true')
  await act(async () => { document.querySelector<HTMLFormElement>('.mpty-cmd')!.requestSubmit() })
  await tick()
  expect(inputRequest).toHaveBeenCalledWith(expect.objectContaining({
    terminal: 'ykmac-mini/t34',
    text: 'ls',
    instance: expect.objectContaining({pid:34, created_ms:1000, status:'idle', group_id:'default', vault:'/work'}),
  }))
  await click('.mpty-keys button', 'Tab')
  await tick()
  expect(inputRequest).toHaveBeenLastCalledWith(expect.objectContaining({
    terminal: 'ykmac-mini/t34',
    keys: ['tab'],
    instance: expect.objectContaining({pid:34, created_ms:1000, status:'idle', group_id:'default', vault:'/work'}),
  }))
  // Toggle fit mode and switch to direct PTY mode and back.
  expect(el('.mpty-observed').getAttribute('data-fit')).toBe('false')
  await click('.mpty-keys button', '适配')
  expect(el('.mpty-observed').getAttribute('data-fit')).toBe('true')
  await click('.mpty-keys button', '直输')
  expect(el('.mpty-observed')).toBeNull()
  expect(el('.mobile-pty .herdr-screen[data-control=true]')).toBeTruthy()
})

test('desktop HerdrActivity keeps its grouped timeline, command details and duration formatting', async () => {
  execution.events = [{kind:'status', state:'working', at:1000, turn:3},
    {kind:'tool', title:'exec', state:'completed', at:1200}, {kind:'tool', title:'exec', state:'completed', at:1500}]
  execution.tools = [{name:'run_command', state:'completed', started_ms:2000, completed_ms:2446, summary:'git status'}]
  await act(async () => root.render(<HerdrActivity data={execution} />))
  expect(buttons('.execution-events li')).toHaveLength(4)
  expect(el('.execution-events').textContent).toContain('工作中')
  expect(el('.execution-events').textContent).toContain('exec 调用完成')
  expect(el('.execution-events .console-toggle').textContent).toBe('检查 Git 工作区状态446ms')
  await click('.execution-events .console-toggle')
  expect(el('.console-detail .call-actions').textContent).toContain('run_command')
  expect(el('.console-detail pre').textContent).toBe('git status')
  expect(el('.console-activity')).toBeNull()
  await click('.herdr-activity-toggle')
  expect(el('.execution-events')).toBeNull()
})

test('service panel requests only fixed diagnostics and waits for a confirmed restart', async () => {
  const machine = {name:'mac',state:'connected',transport:'ws',hostd_version:'0.1.2',can_manage:true,connected_ms:42}
  const snapshot = {available:true,clients:[machine]}
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue(snapshot)
  const result = {ws:true,mcp:true,herdr:true,pid:314,uptime_sec:3661,release_key:true,tools:{git:true,agy:false}}
  const call = vi.spyOn(agentApi,'hostdService').mockImplementation(async req => ({
    ...result, restarted:req.action === 'restart', events:[{time_ms:500,event:'connected'},{time_ms:501,event:'background_ready'}],
  }))
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.device-details summary')
  expect(call).not.toHaveBeenCalled()
  await click('.device-actions button','诊断')
  expect(el('.service-summary').textContent).toContain('01:01:01')
  expect(el('.service-log').textContent).toContain('WS 已连接')
  expect(el('.service-log').textContent).toContain('已配置 Windows 无窗口启动')
  expect(el('.service-tools').textContent).toContain('agy · 未检测到')
  await click('.service-review .plain-button')
  await click('.device-actions button','重启')
  await click('.service-review .plain-button')
  expect(call.mock.calls.map(([r]) => r.action)).toEqual(['doctor','logs'])
  await click('.device-actions button','重启')
  await click('.service-review .primary-button')
  expect(call).toHaveBeenLastCalledWith({name:'mac',connected_ms:42,action:'restart'})
  expect(el('.service-review').textContent).toContain('已重启，心跳正常')
  await click('.service-review .plain-button')
  await click('.device-actions button','重启')
  client.setQueryData(['mcp-status','/work'],{...snapshot,clients:[{...machine,connected_ms:99}]})
  await tick()
  expect(el('.service-review .primary-button')).toBeNull()
  expect(el('.service-review').textContent).toContain('设备连接已变化')
})

test('batch updates pin only selected online targets and display queued and transfer states', async () => {
  const clients = ['a','b','c'].map((name,i) => ({name,connected_ms:i+1,state:'connected',transport:'ws',hostd_version:'0.1.1'}))
  const offer = {status:'ready',version:'0.1.2',sha256:'e'.repeat(64),size:1048576}
  const start = {available:true,bundled_version:offer.version,clients,upgrades:{a:offer,b:offer,c:offer}}
  vi.spyOn(agentApi,'mcpStatus').mockResolvedValue(start)
  const upgrade = vi.spyOn(agentApi,'upgradeDevices').mockResolvedValue({...start,upgrades:{
    a:{...offer,status:'downloading',percent:45}, b:offer, c:{...offer,status:'queued'},
  }})
  await render('/?view=mobile')
  await click('.mobile-connection')
  await click('.device-batch button')
  expect(buttons('.upgrade-targets input')).toHaveLength(3)
  await click('.upgrade-targets li:nth-child(2) input')
  await click('.upgrade-review .primary-button','确认更新 2 台')
  expect(upgrade).toHaveBeenCalledWith({devices:[
    {name:'a',connected_ms:1,version:offer.version,sha256:offer.sha256},
    {name:'c',connected_ms:3,version:offer.version,sha256:offer.sha256},
  ]},expect.anything())
  expect(el('.device-upgrade progress').getAttribute('value')).toBe('45')
  expect(el('.device-upgrade[data-state=queued]').textContent).toContain('等待更新')
  expect(el('.device-batch')).toBeNull()
})

test('mobile shell and session render grouped directory and 4-tab OpenPencil views (chat, approvals, changes, terminal)', async () => {
  const created = 1000
  const item = {
    terminal: {
      address: 'ykmac-mini/t99', machine: 'ykmac-mini', name: 'Coordinator 重构', title: 'Coordinator 重构',
      agent: 'codex', program: 'codex', cwd: '/data/workspace/wuwei', state: 'live', status: 'permission',
      pid: 99, turn: 3, group_id: 'g1', vault: '/work',
    },
    created_ms: created, current_vault: true, machine_state: 'connected', status: 'blocked', filter: 'attention', kind: 'permission',
    message: 'npm run test:browser',
  }
  vi.spyOn(agentApi, 'watchInboxTerminal').mockImplementation(() => () => {})
  const origFetch = globalThis.fetch
  const sent: unknown[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/agent/herdr/inbox') return Response.json([item])
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'ykmac-mini/t99', machine: 'ykmac-mini', provider: 'codex', state: 'permission', group_id: 'g1', created_ms: created, herdr: true},
        pid: 99, created_ms: created, turn: 3, observed_ms: 4000, detail: 'npm run test:browser',
        events: [],
        tools: [{
          call_id: 'e1', name: 'edit_file', state: 'completed', started_ms: 2000, completed_ms: 2200,
          summary: 'edit terminalScroll.ts',
          args: JSON.stringify({
            Path: '/data/workspace/wuwei/viewer/src/terminalScroll.ts',
            Target: 'const old = 1\n',
            Replacement: 'const next = 2\nconst extra = 3\n',
          }),
        }],
        messages: [
          {at: 1500, role: 'user', text: '把手机端按设计稿重构'},
          {at: 2500, role: 'assistant', text: '已完成手机端 4 视图调整 [源码](viewer/src/terminalScroll.ts) [文件](zed://file/abc) [帮助](https://example.com)'},
        ],
      })
    }
    if (url === '/api/agent/herdr/keys') {
      sent.push(JSON.parse(String(init?.body)))
      return Response.json({ok: true})
    }
    return origFetch(input, init)
  })
  await render('/?view=mobile')
  // 18g: header connection summary + unified 5-icon bottom nav + attention spotlight
  expect(el('.mobile-header .mobile-connection')).toBeTruthy()
  expect(buttons('.mobile-tabs > button').map(b => b.getAttribute('aria-label'))).toEqual(['会话', '工作区', '工作流', '任务', '更多'])
  await click('.mdeck-spotlight-actions button', '立即处理')
  await tick()

  // 18h/18i/20: bottom 4-icon session dock + count badges + user/assistant messages + inline changes
  expect(buttons('.mdeck-bottom-tabs button').map(b => [b.getAttribute('aria-label'), b.textContent.trim()])).toEqual([
    ['对话', ''],
    ['待处理', '1'],
    ['变更', '1'],
    ['终端', ''],
  ])
  expect(buttons('.mdeck-bottom-tabs button').every(b => !!b.querySelector('svg.icon'))).toBe(true)
  expect(el('.mobile-message[data-user=true]').textContent).toContain('把手机端按设计稿重构')
  expect(el('.si-changes')).toBeTruthy()
  expect(el('.mobile-session a[href^="zed:"]')).toBeNull()
  expect(el('.mobile-session a[data-link-kind="external"]')).toBeTruthy()
  expect(el('.mobile-session').textContent).toContain('源码')

  // 06c: approvals tab shows approval card + completed rail
  await click('.mdeck-bottom-tabs button', '待处理')
  expect(el('.mdeck-approval-card').textContent).toContain('npm run test:browser')
  expect(el('.mdeck-completed-rail').textContent).toContain('edit terminalScroll.ts')

  // The diff stays usable without a desktop editor.
  await click('.mdeck-bottom-tabs button', '变更')
  expect(el('.mdeck-diff-bar').textContent).toContain('terminalScroll.ts')
  expect(el('.mobile-session a[href^="zed:"]')).toBeNull()

  // 06d: terminal tab shows dark terminal card + direct command input
  await click('.mdeck-bottom-tabs button', '终端')
  expect(el('.mdeck-term-card')).toBeTruthy()
  const termInput = document.querySelector<HTMLInputElement>('.mdeck-term-cmd input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(termInput, 'git status')
    termInput.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await click('.mdeck-term-cmd button[type=submit]')
  expect(sent).toContainEqual(expect.objectContaining({text: 'git status'}))
})

test('mobile dialogue hides stale opening detail and older-turn file diffs below the latest messages', async () => {
  items[1].terminal.status = 'working'
  execution.agent.state = 'working'
  execution.detail = '重构 pencil ade-project 设计方案'
  execution.messages = [
    {at: 2000, role: 'user', text: '先改后端'},
    {at: 2500, role: 'assistant', text: '后端已改完'},
    {at: 4000, role: 'user', text: '你可以推送github'},
    {at: 4500, role: 'assistant', text: '已推送到 GitHub'},
  ]
  execution.tools = [{
    call_id: 'old-edit',
    name: 'edit_file',
    state: 'completed',
    started_ms: 2100,
    completed_ms: 2200,
    args: JSON.stringify({Path: '/work/old.ts', Target: 'a\n', Replacement: 'b\n'}),
  }]
  await render()
  await click('.mobile-row', 'Review release')
  await tick()

  // Stale session title must not appear as the last message below real dialogue.
  expect(el('.mobile-step')).toBeNull()
  // Older-turn edits stay in the 变更 tab instead of sitting below a newer conversation turn.
  expect(el('.si-changes')).toBeNull()
  const threadMsgs = [...document.querySelectorAll('.mobile-message')]
  expect(threadMsgs.at(-1)?.textContent).toContain('已推送到 GitHub')
  expect(el('.mdeck-bottom-tabs [data-tab="changes"]').textContent.trim()).toBe('1')
})

test('mobile notifications open live unlinked sessions, explain ended ones, and clear stale history', async () => {
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('Notification', {permission: 'granted', requestPermission: vi.fn().mockResolvedValue('granted')})
  localStorage.setItem('wuwei.inbox.v1./work', JSON.stringify({
    seen: [],
    muted: [],
    events: [
      {key: JSON.stringify(['kubernetes', 'win/t9', 99, 'windows']), turn: 0, status: 'blocked', since: 100, title: 'Administrator: pwsh', machine: 'windows', group: 'kubernetes', at: 200, read: true},
      {key: JSON.stringify(['kubernetes', 'win/t9', 99, 'windows']), turn: 0, status: 'blocked', since: 100, title: 'Administrator: pwsh', machine: 'windows', group: 'kubernetes', at: 199, read: true},
      {key: JSON.stringify(['kubernetes', 'win/t8', 88, 'windows']), turn: 1, status: 'done', since: 100, title: 'codex', machine: 'windows', group: 'kubernetes', at: 198, read: false},
    ],
  }))
  items.push({current_vault: false, created_ms: 5000, terminal: {address: 'workspace/t5z', machine: 'workspace', pid: 55, title: 'Antigravity', status: 'working', turn: 1, cwd: '/data/workspace/wuwei', state: 'live'}})
  await render('/?view=inbox')

  // Duplicate notification toggle is hidden in the 更多 menu while viewing 通知, and duplicate stored events are collapsed.
  expect(buttons('.mobile-tabs [role=menuitem]').some(b => b.title.includes('通知'))).toBe(false)
  const endedCards = buttons('.mdeck-notif-card[data-ended=true]')
  expect(endedCards).toHaveLength(2)
  expect(endedCards[0].textContent).toContain('已结束')

  // Tapping an ended notification marks it read and shows a clear removable notice instead of doing nothing.
  await click('.mdeck-notif-card', 'codex')
  expect(el('.mdeck-notif-notice').textContent).toContain('已结束，无法打开')
  await click('.mdeck-notif-notice button', '移除')
  expect(buttons('.mdeck-notif-card[data-ended=true]')).toHaveLength(1)

  // Unlinked live session generates a notification when finishing a turn and opens MobileSession on tap.
  items[items.length - 1].terminal.status = 'done'
  await tick(4100)
  await tick()
  const liveCard = buttons('.mdeck-notif-card').find(b => b.textContent?.includes('Antigravity'))!
  expect(liveCard).toBeTruthy()
  expect(liveCard.dataset.ended).toBeUndefined()
  expect(liveCard.textContent).toContain('已完成')
  expect(liveCard.textContent).toContain('wuwei')

  // One-tap clearing of remaining ended notifications preserves live ones.
  await click('.mobile-switch button', '清空已结束')
  expect(buttons('.mdeck-notif-card[data-ended=true]')).toHaveLength(0)

  // Tapping the live notification opens MobileSession directly.
  await click('.mdeck-notif-card', 'Antigravity')
  expect(el('.mobile-session')).not.toBeNull()
})

test('mobile session renders inline diffs before the final assistant reply and shows a toggleable context ring', async () => {
  items[1].terminal.status = 'done'
  execution.agent.state = 'done'
  execution.detail = ''
  execution.context = {used: 226998, window: 1000000, model: 'gemini-4-neon-xhigh'}
  execution.messages = [
    {at: 4000, role: 'user', text: '把通知改一下'},
    {at: 4500, role: 'assistant', text: '已修复移动端通知并完成发布'},
  ]
  execution.tools = [{
    call_id: 'edit-1',
    name: 'edit_file',
    state: 'completed',
    started_ms: 4100,
    completed_ms: 4200,
    args: JSON.stringify({Path: '/work/project/src/MobileShell.tsx', Target: 'a\n', Replacement: 'b\n'}),
  }]
  await render()
  await click('.mobile-row', 'Review release')
  await tick()

  // Inline diff summary must sit BEFORE the trailing assistant reply so the reply stays at the bottom.
  const log = el('.mobile-detail [role=log] > div')
  const children = [...log.children]
  const diffIdx = children.findIndex(node => node.classList.contains('si-changes'))
  const lastMsgIdx = children.map((node, i) => node.classList.contains('mobile-message') ? i : -1).filter(i => i >= 0).at(-1)!
  expect(diffIdx).toBeGreaterThanOrEqual(0)
  expect(lastMsgIdx).toBeGreaterThan(diffIdx)
  expect(children[lastMsgIdx].textContent).toContain('已修复移动端通知并完成发布')

  // Header shows circular context usage ring and expands exact used / total / remaining on tap.
  const ctxBtn = el('.mdeck-ctx-btn')
  expect(ctxBtn.textContent).toContain('23%')
  expect(ctxBtn.querySelector('.ctx-ring')).not.toBeNull()
  await click('.mdeck-ctx-btn')
  const ctxBar = el('.mdeck-ctx-bar')
  expect(ctxBar.textContent).toContain('227k / 1M (23%)')
  expect(ctxBar.textContent).toContain('剩余 773k')
  expect(ctxBar.textContent).toContain('gemini-4-neon-xhigh')
})

test('mobile session list supports long-press stop, delete and agent-summarized handoff', async () => {
  items[0].created_ms = 2000
  items[0].terminal.pid = 11
  const kills: string[] = []
  const spawns: Record<string, unknown>[] = []
  const createdNotes: Record<string, unknown>[] = []
  let summarized = false
  let finished = false
  let handoffDoc = ''
  const origFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const path = url.split('?')[0]
    if (path === '/api/canvas/create') {
      const body = JSON.parse(String(init?.body)) as {note: {path: string; content: string}}
      createdNotes.push(body.note)
      handoffDoc = body.note.content
      return Response.json({path: body.note.path, content_hash: 'h1'})
    }
    if (path === '/api/note' && url.includes('handoffs')) {
      if (!handoffDoc) return new Response('not found', {status: 404})
      return Response.json({path: createdNotes[0]?.path, title: 'Review release', content: handoffDoc, content_hash: 'h1'})
    }
    if (path === '/api/agent/herdr/kill') {
      const body = JSON.parse(String(init?.body)) as {terminal: string}
      kills.push(body.terminal)
      items = items.filter(i => i.terminal.address !== body.terminal)
      return Response.json({ok: true})
    }
    if (path === '/api/agent/herdr/spawn') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      spawns.push(body)
      const created = {address: 'ykmac-mini/t99', machine: 'ykmac-mini', group_id: 'default', agent: 'claude', status: 'working', state: 'live', cwd: '/work/project', vault: '/work'}
      items.push({current_vault: true, created_ms: 9000, terminal: created})
      return Response.json(created)
    }
    if (path === '/api/agent/herdr/bind') {
      return Response.json(items.at(-1)!.terminal)
    }
    if (path === '/api/agent/herdr/keys') {
      const body = JSON.parse(String(init?.body)) as {text?: string; keys?: string[]}
      if (body.text?.includes('总结当前任务进度')) summarized = true
      return inputRequest(body)
    }
    if (path === '/api/personal/execution') {
      // 新一轮先返回长进度消息，随后才写入最终摘要。不能用字数判定已完成。
      if (summarized && !finished) return Response.json({...execution, turn: 4, agent: {...execution.agent, state: 'working'},
        messages: [{at: 4000, role: 'assistant', text: '正在整理上一轮提交、已完成的验证和尚未完成的工作，请稍候。'}]})
      return Response.json(summarized
        ? {...execution, turn: 4, agent: {...execution.agent, state: 'done'}, messages: [{at: 5000, role: 'assistant', text: '1. 已完成移动通知修复；2. 下一步补齐交接验证。'}]}
        : {...execution, turn: 3, agent: {...execution.agent, state: 'idle'}, messages: [{at: 1000, role: 'assistant', text: '早先回复'}]})
    }
    return origFetch(input, init)
  })

  await render()
  // Long-press (contextmenu) on running session t1 opens action sheet and stops current turn.
  const t1Row = buttons('.mdeck-run-card').find(b => b.textContent?.includes('codex'))!
  await act(async () => { t1Row.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true})) })
  await tick()
  expect(el('.mdeck-action-sheet')).not.toBeNull()
  await click('.mdeck-action-item', '停止当前轮')
  expect(inputRequest).toHaveBeenCalledWith(expect.objectContaining({terminal: 't1', keys: ['ctrl+c']}))

  // Long-press on Review release -> 交接 / 换模型 -> 一键交接 automatically summarizes, creates vault timeline note, and launches new session.
  const reviewRow = buttons('.mobile-row').find(b => b.textContent?.includes('Review release'))!
  await act(async () => { reviewRow.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true})) })
  await tick()
  await click('.mdeck-action-item', '交接 / 换模型')
  expect(el('.mobile-handoff')).not.toBeNull()
  // Advanced form fields stay collapsed by default for 1-tap handoff.
  expect(document.querySelector<HTMLDetailsElement>('.sh-more')?.open).toBe(false)
  await click('.sh-actions button', '一键交接')
  await tick(2000)
  expect(spawns).toHaveLength(0)
  finished = true
  await tick(2000)
  expect(inputRequest).toHaveBeenCalledWith(expect.objectContaining({
    terminal: 'ykmac-mini/t34',
    text: expect.stringContaining('总结当前任务进度'),
  }))
  expect(spawns).toHaveLength(1)
  expect(String(spawns[0].prompt)).toContain('## 上一会话进度摘要')
  expect(String(spawns[0].prompt)).toContain('已完成移动通知修复')
  expect(String(spawns[0].prompt)).toContain('任务记录：handoffs/')
  expect(createdNotes).toHaveLength(1)
  expect(String(createdNotes[0].content)).toContain('## 交接时间线（Handoff Timeline）')
  expect(String(createdNotes[0].content)).toContain('ykmac-mini/t34')
  expect(String(createdNotes[0].content)).toContain('ykmac-mini/t99')
  // Automatically opened the newly spawned handoff session.
  expect(el('.mobile-session')).not.toBeNull()

  // Close new session, then long-press t1 -> 结束并删除 -> 确认结束 kills terminal and removes it.
  await click('.mobile-back')
  const t1Again = buttons('.mdeck-run-card').find(b => b.textContent?.includes('codex'))!
  await act(async () => { t1Again.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true})) })
  await tick()
  await click('.mdeck-action-item', '结束并删除')
  expect(el('.mdeck-action-confirm')).not.toBeNull()
  await click('.mdeck-action-danger-btn', '确认结束')
  expect(kills).toEqual(['t1'])
})

test.each(['truncated', 'replaced', 'conflict', 'offline'] as const)('mobile handoff protects incomplete records (%s)', async issue => {
  const original = globalThis.fetch
  const spawns: string[] = []
  const writes: string[] = []
  const partial = '完成第一项\n<truncated 1307 bytes>\n待验证'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0]
    if (path === '/api/personal/execution' && inputRequest.mock.calls.length) {
      return Response.json({...execution, turn: 4, created_ms: issue === 'replaced' ? 2000 : 1000,
        agent: {...execution.agent, state: 'done'}, replies: [{at: 5000, text: issue === 'truncated' ? partial : '最终摘要'}]})
    }
    if (path === '/api/agent/herdr/spawn') {
      spawns.push(JSON.parse(String(init?.body)).prompt)
      const terminal = {...items[1].terminal, address: 'ykmac-mini/t99', pid: 99, title: '接手', status: 'working'}
      items.push({current_vault: true, created_ms: 9000, terminal})
      return Response.json(terminal)
    }
    if (path === '/api/note') return Response.json({path:'guide.md', title:'指南', content:'# 指南', content_hash:'h1'})
    if (path === '/api/canvas/create' || path === '/api/canvas/edit') {
      writes.push(path)
      // 编辑冲突可通过 200 返回，网络错误也不能改为创建同名笔记。
      return issue === 'conflict' ? Response.json({conflict:{path:'guide.md'}}) : new Response('offline', {status:503})
    }
    return original(input, init)
  })
  await render()
  await click('.mobile-row', 'Review release')
  await click('.mobile-session [aria-label="详情"]')
  await click('.mobile-handoff-btn')
  if (issue === 'conflict' || issue === 'offline') {
    await click('.sh-note-chip .sh-inline-btn')
    const field = document.querySelector<HTMLInputElement>('.sh-note-picker input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '指南')
      field.dispatchEvent(new Event('input', {bubbles: true}))
    })
    await tick()
    await click('.sh-note-list button', '指南')
  }
  await click('.sh-actions button', '一键交接')
  await tick(2000)
  if (issue === 'truncated' || issue === 'replaced') {
    expect(spawns).toHaveLength(0)
    expect(writes).toHaveLength(0)
    expect(el('.sh-error').textContent).toContain(issue === 'truncated' ? '摘要已截断' : '终端已变化')
    if (issue === 'truncated') {
      expect(document.querySelector<HTMLDetailsElement>('.sh-more')?.open).toBe(true)
      expect(document.querySelector<HTMLTextAreaElement>('.sh-more textarea')?.value).toBe(partial)
    }
  } else {
    expect(el('.sh-error').textContent).toContain('时间线未写入')
    await click('.sh-actions button', '打开新会话')
    expect(spawns).toHaveLength(1)
    expect(writes).toEqual(['/api/canvas/edit'])
    expect(el('.mobile-handoff')).toBeNull()
    expect(el('.mobile-session').textContent).toContain('接手')
  }
})

test('mobile session approves empty-message Codex permissions via pending tool justification and offers Terminal on empty unidentified sessions', async () => {
  items[1].kind = 'permission'
  items[1].message = undefined
  items[1].terminal.status = 'blocked'
  items[1].terminal.program = 'codex'
  items[1].terminal.title = '[ ! ] Action Required | 核对验证结果 | wuwei'
  execution.agent.state = 'permission'
  execution.agent.provider = 'codex'
  execution.agent.title = '[ ! ] Action Required | 核对验证结果 | wuwei'
  execution.detail = ''
  execution.events = [{at: 4000, kind: 'status', state: 'permission', turn: 3}]
  execution.messages = [{at: 3900, role: 'user', text: '继续执行检查'}]
  execution.tools = [{
    call_id: 'call-esc',
    name: 'exec',
    state: 'started',
    started_ms: 4000,
    summary: 'go test ./...',
    args: "await eval(load('run'))(cmd,{sandbox_permissions:'require_escalated', justification:'允许执行 go test 验证吗？'})",
  }]
  items.push({
    current_vault: false,
    created_ms: 5000,
    terminal: {address: 'ykmac-mini/t60', machine: 'ykmac-mini', pid: 60, title: 'idle-codex', program: 'codex', status: 'idle', turn: 37, cwd: '/data/workspace/idle-codex', state: 'live'},
  })
  const origFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/personal/execution') && url.includes('t60')) {
      return Response.json({
        pid: 60, created_ms: 5000, turn: 37, observed_ms: 6000, tools_issue: 'unidentified',
        agent: {id: 'ykmac-mini/t60', machine: 'ykmac-mini', provider: 'codex', state: 'idle', herdr: true, title: 'idle-codex'},
        events: [],
      })
    }
    return origFetch(input, init)
  })
  await render()
  await click('.mobile-row', '核对验证结果')
  await tick()

  // Title & portrait strip the Codex status bracket prefix instead of showing '['.
  expect(el('.mobile-session .ap-initial').textContent).toBe('核')
  expect(el('.mobile-session .mobile-title strong').textContent).toContain('核对验证结果')
  // Empty-message Codex permission verifies cleanly and surfaces the tool justification with enabled buttons.
  expect(el('.mobile-prompt').textContent).toBe('允许执行 go test 验证吗？')
  expect(el('.mdeck-key-allow').disabled).toBe(false)
  expect(el('.mdeck-key-deny').disabled).toBe(false)
  await click('.mdeck-key-allow')
  expect(inputRequest).toHaveBeenCalledWith(expect.objectContaining({terminal: 'ykmac-mini/t34', keys: ['y', 'enter']}))

  await click('.mdeck-bottom-tabs button','待处理')
  expect(el('.mah-row button').textContent).toContain('已发送允许')
  await click('.mah-row button')
  expect(el('.mah-fold').textContent).toContain("sandbox_permissions:'require_escalated'")
  expect(inputRequest).toHaveBeenCalledTimes(1)

  // Empty unidentified Codex session shows a clear empty prompt + 打开终端 instead of raw 无法确认会话 ID.
  await click('.mobile-back')
  await click('.mobile-row', 'idle-codex')
  await tick()
  expect(el('.mdeck-empty-chat').textContent).toContain('暂无对话记录')
  expect(el('.mdeck-empty-chat').textContent).not.toContain('无法确认会话 ID')
  expect(el('.mdeck-empty-chat button').textContent).toBe('打开终端')
})

test('a running mobile session polls quietly, reports persistent read failures and recovers', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  execution.detail = ''
  execution.tools_issue = 'unidentified'
  execution.messages = [{at:2000, role:'user', text:'继续检查'}]
  await render()
  await click('.mobile-row', 'Review release')
  const thread = el('.mobile-thread')
  expect(thread.textContent).toContain('继续检查')
  expect(thread.textContent).not.toContain('无法确认会话 ID')
  expect(thread.textContent).not.toContain('工具详情')
  for (let i = 0; i < 5; i++) await tick(2600)
  expect(thread.textContent).not.toContain('工具详情')
  await tick(2600)
  await tick()
  expect(thread.textContent).toContain('会话运行中，工具详情暂时不可用。')
  execution.tools_issue = undefined
  execution.tools = [{name:'read_file', state:'completed', started_ms:3000, summary:'README.md'}]
  await tick(2600)
  await tick()
  expect(thread.textContent).not.toContain('工具详情')
  expect(el('.console-toggle')).toBeTruthy()
  expect(inputRequest).not.toHaveBeenCalled()
})

test.each(['codex','agy','claude','gemini'])('pauses a %s permission without approving, denying, or sending the draft', async provider => {
  items[1].kind = 'permission'
  items[1].terminal.status = 'blocked'
  items[1].terminal.agent = execution.agent.provider = provider
  execution.controls = {pause:true, version:'permission-v1', fork:'brief'}
  const posts: unknown[] = []
  const original = globalThis.fetch
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/personal/session') return original(url, init)
    const req = JSON.parse(String(init.body))
    posts.push(req)
    await ready
    items[1].terminal.status = execution.agent.state = 'idle'
    items[1].kind = undefined
    execution.controls = {resume:true, can_receive:true, version:'idle-v2', fork:'brief'}
    return Response.json({id:req.id, action:req.action})
  })
  await render()
  await click('.mobile-row', 'Review release')
  await draft('保留草稿')
  expect(el('.mdeck-key-allow').disabled).toBe(false)
  expect(el('.mobile-compose .session-turn')).toBeNull()
  await click('.mobile-compose [role="menuitem"]', '暂停')
  expect(el('.session-turn-dialog').textContent).toContain('不发送批准或拒绝')
  await click('.session-turn-dialog .plain-button','取消')
  expect(posts).toHaveLength(0)
  await click('.mdeck-bottom-tabs button','待处理')
  await click('.mdeck-approval-card .session-turn > button[aria-label="暂停"]')
  await click('.session-turn-dialog .primary-button','确认暂停')
  expect(el('.mdeck-approval-allow').disabled).toBe(true)
  expect(el('.mdeck-approval-deny').disabled).toBe(true)
  expect(posts).toEqual([{id:'ykmac-mini/t34', version:'permission-v1', action:'pause'}])
  await act(async () => release())
  await tick()
  await tick()
  expect(el('.mdeck-approval-card')).toBeNull()
  await click('.mdeck-bottom-tabs button','对话')
  expect(composer().value).toBe('保留草稿')
  expect(el('.ui-compose-send').getAttribute('aria-label')).toBe('发送')
  await draft('')
  expect(el('.session-turn > button').getAttribute('aria-label')).toBe('继续')
  expect(inputRequest).not.toHaveBeenCalled()
})

test('missing permission text still permits a versioned interrupt, but a stale idle action never appears', async () => {
  execution.detail = items[1].message = ''
  execution.controls = {pause:true, version:'approval', fork:'brief'}
  await render()
  await click('.mobile-row', 'Review release')
  expect(el('.mdeck-key-allow').disabled).toBe(true)
  expect(el('.mdeck-key-deny').disabled).toBe(true)
  expect(el('.session-turn > button').disabled).toBe(false)
  await click('.session-turn > button[aria-label="暂停"]')
  execution.agent.state = 'idle'
  execution.controls = {resume:true, can_receive:true, version:'next', fork:'brief'}
  await tick(2600)
  await tick()
  expect(el('.session-turn')).toBeNull()
  expect(el('.session-turn-dialog')).toBeNull()
  expect(requests).not.toContain('/api/personal/session')
  expect(inputRequest).not.toHaveBeenCalled()
})

test('mobile composer can pause and resume an exact session without sending its draft or terminal keys', async () => {
  items[1].terminal.status = execution.agent.state = 'working'
  execution.detail = ''
  execution.tools_issue = 'unidentified'
  execution.controls = {pause:true, version:'v1', fork:'brief'}
  const posts: unknown[] = []
  const original = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/personal/session') return original(url, init)
    const req = JSON.parse(String(init.body))
    posts.push(req)
    const pausing = req.action === 'pause'
    items[1].terminal.status = execution.agent.state = pausing ? 'idle' : 'working'
    execution.controls = pausing ? {resume:true, can_receive:true, version:'v2', fork:'brief'} : {pause:true, version:'v3', fork:'brief'}
    execution.tools_issue = undefined
    return Response.json({id:req.id, action:req.action})
  })
  await render()
  await click('.mobile-row', 'Review release')
  expect(el('.mdeck-empty-chat').textContent).toContain('会话运行中')
  expect(buttons('.mobile-compose .ui-compose-send')).toHaveLength(1)
  expect(el('.mobile-compose [type="submit"]')).toBeNull()
  await click('.mobile-compose .session-turn > button[aria-label="暂停"]')
  expect(posts).toHaveLength(0)
  await click('.session-turn-dialog .plain-button','取消')
  await draft('保留草稿')
  expect(el('.mobile-compose .session-turn')).toBeNull()
  expect(el('.mobile-compose .ui-compose-send').getAttribute('aria-label')).toBe('发送')
  await click('.mobile-compose [role="menuitem"]', '暂停')
  const confirm = el('.session-turn-dialog .primary-button')
  await act(async () => { confirm.click(); confirm.click() })
  await tick()
  expect(posts).toEqual([{id:'ykmac-mini/t34', version:'v1', action:'pause'}])
  expect(composer().value).toBe('保留草稿')
  expect(el('.mobile-compose .ui-compose-send').getAttribute('aria-label')).toBe('发送')
  await draft('  ')
  expect(buttons('.mobile-compose .ui-compose-send')).toHaveLength(1)
  await click('.session-turn > button[aria-label="继续"]')
  await click('.session-turn-dialog .primary-button', '确认继续')
  expect(posts[1]).toEqual({id:'ykmac-mini/t34', version:'v2', action:'resume'})
  expect(composer().value).toBe('  ')
  expect(inputRequest).not.toHaveBeenCalled()
  expect(el('.session-turn > button').getAttribute('aria-label')).toBe('暂停')
  items[1].terminal.status = execution.agent.state = 'done'
  execution.controls = {resume:true, can_receive:true, version:'v4', fork:'brief'}
  await tick(2600)
  await tick()
  expect(el('.session-turn')).toBeNull()
  expect(el('.mobile-compose .ui-compose-send').getAttribute('aria-label')).toBe('发送')
  expect(el('.mobile-compose .ui-compose-send').disabled).toBe(true)
  expect(posts).toHaveLength(2)
})
