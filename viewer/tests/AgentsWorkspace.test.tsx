// @vitest-environment jsdom
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, useState} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {setLanguage} from '../src/i18n'
import {agentApi} from '../src/api'
import {hydrateProviderModels, resetModelCatalog} from '../src/agentModels'
import {ChatImageGallery} from '../src/ChatImages'
import {clearRecentDirs, readRecentDirs, recordRecentDir} from '../src/recentDirs'
import {clearZedHostConfigs, ZedEnabled} from '../src/zedLinks'
import {Desk, type useDesk} from '../src/desk'
import {createWorkflowApprovals} from '../src/workflowApprovals'
import {AgentsWorkspace} from '../src/shell/AgentsWorkspace'
import {restoreDismissedSessions} from '../src/shell/dismissedSessions'
import {WorkspaceDrafts} from '../src/WorkspaceDrafts'
import type {InboxRow} from '../src/inboxModel'
import {agentKey, workflowFeed} from '../src/shell/agentFeed'
import {AgentList} from '../src/shell/AgentList'
import type {AgentController} from '../src/useAgentCards'
import type {Board} from '../src/WalkLayer'
import type {useHerdrInbox} from '../src/Inbox'

let root: Root
let client: QueryClient
const killed: string[] = []
const executionUrls: string[] = []
const sentInputs: unknown[] = []
const spawnTerminal = vi.fn(async () => ({
  address: 't3', program: 'zsh', name: 'starting', state: 'live', pid: 1234, group_id: 'g1',
}))

function makeRow(address: string, overrides: Partial<InboxRow> = {}): InboxRow {
  const [machine] = address.includes('/') ? address.split('/') : ['']
  return {
    terminal: {
      address,
      machine,
      name: address,
      title: `Session ${address}`,
      agent: 'agy',
      program: 'agy',
      cwd: '/data/workspace',
      state: 'live',
      status: 'done',
      pid: 1001,
      turn: 1,
    },
    created_ms: 1000,
    current_vault: false,
    status: 'done',
    filter: 'all',
    ...overrides,
  }
}

let fresh: InboxRow[]
async function chooseOption(selector: string, value: string) {
  const select = document.querySelector<HTMLSelectElement>(selector)!
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', {bubbles: true}))
  })
}

function renderWorkspace(rows: InboxRow[], initialKey = '', onEnter?: (group: string, path?: string) => void, enableZed = true) {
  const board = {
    walk: {
      root: '/vault',
      group: {id: 'g1', name: 'Main'},
      groups: [{id: 'g1', name: 'Main'}],
      allGroups: [{id: 'g1', name: 'Main'}],
      selectGroup: vi.fn(),
    },
  } as unknown as Board

  const agents = {
    cards: [],
    activeId: null,
    herdr: {
      available: true,
      machines: [
        {name: 'workspace', state: 'connected', transport: 'ws', host: 'workspace'},
        {name: 'windows', state: 'connected', transport: 'ws', host: 'windows'},
      ],
      terminals: [],
    },
    spawnTerminal,
    killTerminal: vi.fn(async (address: string) => { killed.push(address) }),
    refreshHerdr: vi.fn(async () => {}),
    bindTerminal: vi.fn(async () => ({address: ''})),
    openTerminalInPanel: vi.fn(async () => {}),
  } as unknown as AgentController

  fresh = rows
  function Workbench() {
    const [selected,pick] = useState(initialKey)
    const [sessions,setSessions] = useState(rows)
    const feed = workflowFeed()
    const inbox = {
      rows:sessions,
      query:{refetch:vi.fn(async () => {
        if (!spawnTerminal.mock.calls.length) return {data:rows}
        const created = makeRow('t3',{current_vault:true,terminal:await spawnTerminal.mock.results[0]?.value,status:'working'})
        setSessions([...rows,created])
        return {data:[...rows,created]}
      })},
    } as unknown as ReturnType<typeof useHerdrInbox>
    const space = {board,walk:board.walk,enter:vi.fn((g: string, path?: string) => { onEnter?.(g, path) }),manage:vi.fn(),launch:vi.fn()}
    return <>
      <AgentList walk={board.walk} inbox={inbox} selected={selected} agents={agents} feed={feed} pick={pick}
        collapsed={false} onUsage={vi.fn()} onLog={vi.fn()}/>
      <AgentsWorkspace workflows={[]} refreshWorkflows={vi.fn()} space={space} agents={agents} inbox={inbox}
        selected={selected} pick={pick} motion={false} feed={feed} openRun={vi.fn()}/>
    </>
  }
  return act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Desk.Provider value={{approvals:createWorkflowApprovals(vi.fn())} as ReturnType<typeof useDesk>}>
        <WorkspaceDrafts>
          <ZedEnabled value={enableZed}><Workbench/></ZedEnabled>
        </WorkspaceDrafts>
        </Desk.Provider>
      </QueryClientProvider>,
    )
  })
}

beforeEach(() => {
  HTMLElement.prototype.hidePopover = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  setLanguage('zh-CN')
  localStorage.clear()
  clearRecentDirs()
  clearZedHostConfigs()
  restoreDismissedSessions()
  spawnTerminal.mockClear()
  killed.length = 0
  executionUrls.length = 0
  sentInputs.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', '')
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
    if (url === '/api/agent/herdr/inbox') return Response.json(fresh)
    if (url.startsWith('/api/personal/execution?')) {
      executionUrls.push(url)
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'done'},
        created_ms: 1000,
        turn: 1,
        observed_ms: 2500,
        events: [{at: 1500, kind: 'status', state: 'done', title: '巡检完成', turn: 1}],
        tools: [{
          call_id: 'c1',
          name: 'run_command',
          state: 'completed',
          summary: 'git status',
          args: '{"CommandLine":"git status"}',
          output: 'clean',
          started_ms: 1200,
          completed_ms: 1400,
        }],
        replies: [{at: 2000, text: '### 巡检结论\n\n一切正常，无需修改。'}],
      })
    }
    if (url === '/api/agent/herdr/keys') {
      sentInputs.push(JSON.parse(String(options.body)))
      return Response.json({ok: true})
    }
    return Response.json({ok: true})
  })
  client = new QueryClient({defaultOptions: {queries: {retry: false}}})
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('only a working session on a reachable machine without an exit code gets the running mark', async () => {
  await renderWorkspace([
    makeRow('workspace/t1', {status: 'working'}),
    makeRow('windows/t2', {status: 'working', machine_state: 'disconnected'}),
    makeRow('workspace/t3', {status: 'working', exit_code: 0}),
    makeRow('workspace/t4', {status: 'blocked'}),
    makeRow('workspace/t5', {status: 'idle'}),
    makeRow('workspace/t6', {exit_code: 1}),
    makeRow('workspace/t7', {exit_code: 130}),
    makeRow('workspace/t8', {terminal: {address:'t8', state:'finished'}}),
  ])
  expect([...document.querySelectorAll('.al-open strong')].map(el => el.textContent)).toEqual(['t1','t2','t4','t5'])
  const dots = document.querySelectorAll('.al-open .agent-running')
  expect(dots).toHaveLength(1)
  expect(dots[0].parentElement?.querySelector('strong')?.textContent).toBe('t1')
})

test('single-row delete kills immediately without confirmation', async () => {
  await renderWorkspace([makeRow('workspace/t1')])
  await act(async () => document.querySelector<HTMLButtonElement>('.al-open')!.click())
  const delBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-actions [role=menuitem]')].find(b => b.textContent === '结束终端')!
  expect(delBtn).toBeTruthy()
  await act(async () => { delBtn.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  expect(killed).toEqual(['workspace/t1'])
  expect(document.body.textContent).not.toContain('确认结束')
})

test('batch select all includes working sessions, respects filters and can be cleared without deleting', async () => {
  await renderWorkspace([makeRow('workspace/t1'), makeRow('workspace/t2', {status:'working'}), makeRow('windows/t3')])
  const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent === text)!
  await act(async () => button('批量删除').click())
  await chooseOption('select[aria-label="按机器筛选"]', 'workspace')
  await act(async () => button('全选').click())
  expect(document.querySelectorAll('.al-row input:checked')).toHaveLength(2)
  expect(button('删除所选 (2)').disabled).toBe(false)
  await chooseOption('select[aria-label="按机器筛选"]', '')
  expect(document.querySelectorAll('.al-row input:checked')).toHaveLength(2)
  await act(async () => button('全选').click())
  expect(document.querySelectorAll('.al-row input:checked')).toHaveLength(3)
  await act(async () => button('取消全选').click())
  expect(button('删除所选 (0)').disabled).toBe(true)
  expect(document.querySelectorAll('.al-row input:checked')).toHaveLength(0)
  expect(killed).toEqual([])
})

test('idle cleanup excludes unknown states and skips a terminal that started a new turn after selection', async () => {
  const one = makeRow('workspace/t1')
  const two = makeRow('workspace/t2')
  const three = makeRow('workspace/t3')
  const four = makeRow('workspace/t4', {status:'unknown'})
  await renderWorkspace([one,two,three,four])
  const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)!
  await act(async () => button('批量删除').click())
  await act(async () => button('选已完成/空闲').click())
  expect(document.querySelectorAll('.al-row input:checked')).toHaveLength(3)
  fresh = [{...one,terminal:{...one.terminal,status:'working'}}, {...two,terminal:{...two.terminal,turn:2}}, three, four]
  await act(async () => {button('删除所选 (3)').click()})
  await act(async () => {await new Promise(r => setTimeout(r, 20))})
  expect(killed).toEqual(['workspace/t3'])
  expect(document.querySelector('.al-section [role=alert]')?.textContent).toContain('终端已变化')
})

test('batch delete selects cleanable sessions and kills them in one click without confirmation', async () => {
  const rows = [
    makeRow('workspace/t1', {status: 'done'}),
    makeRow('workspace/t2', {status: 'idle'}),
    makeRow('windows/t3', {status: 'working'}),
  ]
  await renderWorkspace(rows)

  const batchToggle = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('批量删除'))!
  await act(async () => { batchToggle.click() })

  const quickBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('选已完成/空闲'))!
  await act(async () => { quickBtn.click() })

  const deleteSelected = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('删除所选 (2)'))!
  expect(deleteSelected).toBeTruthy()
  await act(async () => { deleteSelected.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })

  expect(killed.sort()).toEqual(['workspace/t1', 'workspace/t2'])
})

test('SessionInspector defaults to messages view, fetches replies=1, renders agent reply, sends message, and kills without confirmation', async () => {
  const row = makeRow('workspace/t1', {status: 'done'})
  await renderWorkspace([row], agentKey('/vault',row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  expect(executionUrls.some(u => u.includes('replies=1'))).toBe(true)
  expect(document.body.textContent).toContain('巡检结论')
  expect(document.body.textContent).toContain('一切正常，无需修改。')
  const call = document.querySelector<HTMLButtonElement>('.console-toggle')!
  expect(call.textContent).toContain('检查 Git 工作区状态')
  expect(document.body.textContent).not.toContain('git status')
  await act(async () => call.click())
  expect(document.querySelector('.console-detail')?.textContent).toContain('git status')
  expect(document.querySelector('.console-detail')?.textContent).toContain('clean')

  const textarea = document.querySelector<HTMLTextAreaElement>('.si-compose textarea')!
  expect(textarea).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '继续检查 PR')
    textarea.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))
  })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })

  expect(sentInputs.length).toBe(1)
  expect(document.body.textContent).toContain('继续检查 PR')

  const headerKill = [...document.querySelectorAll<HTMLButtonElement>('.si-actions button')].find(b => b.textContent?.includes('结束终端'))!
  await act(async () => { headerKill.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  expect(killed).toEqual(['workspace/t1'])
})

test('new Agent uses the selected Agent model and immediately shows chat even while the CLI starts', async () => {
  client.setQueryData(['personal', 'config'], {config: {machines: {local: {
    bot: {provider: 'codex', model: 'bot-1'}, agent: {provider: 'claude', model: 'agent-1'},
  }}}})
  await renderWorkspace([], 'agent')
  const text = document.querySelector<HTMLTextAreaElement>('.aw-launch textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, '检查构建')
    text.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('.aw-launch [type=submit]')!.click() })
  expect(spawnTerminal).toHaveBeenCalledWith({command: 'claude', args: ['--model', 'agent-1'], prompt: '检查构建'})
  expect(document.querySelector('.si-log')?.textContent).toContain('检查构建')
  expect(document.querySelector('.si-pty')).toBeNull()
})

test('offline sessions stay readable without polling or posting input', async () => {
  const row = makeRow('workspace/t1', {machine_state: 'offline', message: '上次巡检记录'})
  await renderWorkspace([row], agentKey('/vault',row))
  expect(document.querySelector('.si-log')?.textContent).toContain('上次巡检记录')
  expect(document.querySelector('.si-name')?.textContent).toContain('离线')
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(executionUrls).toEqual([])
  expect(sentInputs).toEqual([])
})

test('attention quick-tab shows pending count and filters sessions in sync with status select', async () => {
  await renderWorkspace([
    makeRow('workspace/t1', {status: 'working'}),
    makeRow('workspace/t2', {status: 'blocked', filter: 'attention'}),
    makeRow('workspace/t4', {status: 'done'}),
  ])
  const count = document.querySelector('.al-tab-count')
  expect(count?.textContent).toBe('1')
  const pendingTab = [...document.querySelectorAll<HTMLButtonElement>('.al-tab')].find(b => b.textContent?.includes('待处理'))!
  await act(async () => { pendingTab.click() })
  expect([...document.querySelectorAll('.al-open strong')].map(el => el.textContent)).toEqual(['t2'])
  const allTab = [...document.querySelectorAll<HTMLButtonElement>('.al-tab')].find(b => b.textContent === 'Coordinators')!
  await act(async () => { allTab.click() })
  expect([...document.querySelectorAll('.al-open strong')].map(el => el.textContent)).toEqual(['t1', 't2', 't4'])
})

test('SessionHandoff drawer launches a clean_retry session on another model and switches selection', async () => {
  const row = makeRow('workspace/t1', {status: 'done', current_vault: true})
  await renderWorkspace([row], agentKey('/vault', row))

  const toggle = [...document.querySelectorAll<HTMLButtonElement>('.si-composer-tools button')].find(b => b.textContent === '换模型')!
  expect(toggle).toBeTruthy()
  await act(async () => { toggle.click() })

  const drawer = document.querySelector('.sh-drawer')
  expect(drawer).toBeTruthy()

  const retryRadio = [...drawer!.querySelectorAll<HTMLButtonElement>('[role=radio]')].find(b => b.textContent === '基线重跑')!
  await act(async () => { retryRadio.click() })
  expect(drawer!.querySelector<HTMLSelectElement>('.session-approval select')!.value).toBe('default')
  await chooseOption('.sh-drawer .session-approval select', 'auto')

  const modelInput = drawer!.querySelector<HTMLInputElement>('input[placeholder="留空用默认模型"]')!
  const deltaField = drawer!.querySelector<HTMLTextAreaElement>('textarea[placeholder="输入差距与要求"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(modelInput, 'claude-sonnet-4')
    modelInput.dispatchEvent(new Event('input', {bubbles: true}))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(deltaField, '保持左侧目录交互，补齐暗色对比度')
    deltaField.dispatchEvent(new Event('input', {bubbles: true}))
  })

  const submit = drawer!.querySelector<HTMLButtonElement>('button[type=submit]')!
  await act(async () => { submit.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })

  expect(spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({
    machine: 'workspace',
    cwd: '/data/workspace',
    command: 'codex',
    args: ['--model', 'claude-sonnet-4', '--approve-for-me'],
    prompt: expect.stringContaining('交接模式：基线重跑 (clean_retry)'),
  }))
  expect(spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({
    prompt: expect.stringContaining('保持左侧目录交互，补齐暗色对比度'),
  }))
  expect(document.querySelector('.sh-drawer')).toBeNull()
})

test('SessionCompare drawer compares peer sessions and hands off directly from the peer', async () => {
  const rowA = makeRow('workspace/t1', {status: 'done', message: '方案 A 结论'})
  const rowB = makeRow('windows/t2', {status: 'working', message: '方案 B 更清晰'})
  await renderWorkspace([rowA, rowB], agentKey('/vault', rowA))

  const compareBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-composer-tools button')].find(b => b.textContent === '对比')!
  expect(compareBtn).toBeTruthy()
  await act(async () => { compareBtn.click() })

  const drawer = document.querySelector('.sc-drawer')
  expect(drawer).toBeTruthy()
  expect(drawer?.textContent).toContain('t2')
  expect(drawer?.textContent).toContain('方案 B 更清晰')

  const handoffFromPeer = [...drawer!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '基于此轮换模型')!
  await act(async () => { handoffFromPeer.click() })

  expect(document.querySelector('.sc-drawer')).toBeNull()
  expect(document.querySelector('.sh-drawer')).toBeTruthy()
  expect(document.querySelector('.si-name strong')?.textContent).toBe('t2')
})

test('SessionInspector renders server user inputs and agent replies with distinct speaker roles and deduplicates sent messages', async () => {
  const now = Date.now()
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'working'},
        created_ms: 1000,
        turn: 8,
        observed_ms: now,
        detail: '重构 pencil ade-project 设计方案',
        events: [
          {at: now - 4000, kind: 'status', state: 'done', title: '已推送远端仓库 origin/main', turn: 7},
        ],
        tools: [],
        replies: [{at: now - 4000, text: '已推送远端仓库 origin/main'}],
        messages: [
          {at: now - 6000, role: 'user', text: '可以推送远端'},
          {at: now - 4000, role: 'assistant', text: '已推送远端仓库 origin/main'},
        ],
      })
    }
    if (url === '/api/agent/herdr/keys') {
      sentInputs.push(JSON.parse(String(init?.body)))
      return Response.json({ok: true})
    }
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'working', message: '重构 pencil ade-project 设计方案'})
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  const userArticles = [...document.querySelectorAll('.si-log article[data-role=user]')]
  const assistantArticles = [...document.querySelectorAll('.si-log article[data-role=assistant]')]
  expect(userArticles).toHaveLength(1)
  expect(userArticles[0].querySelector('.si-msg-role')?.textContent).toBe('你')
  expect(userArticles[0].querySelector('.si-user')?.textContent).toBe('可以推送远端')
  expect(assistantArticles).toHaveLength(1)
  expect(assistantArticles[0].querySelector('.si-msg-role')?.textContent).toBe('agy')
  expect(assistantArticles[0].querySelector('.si-assistant')?.textContent).toContain('已推送远端仓库 origin/main')
  // Duplicate status event and redundant session topic note should not pollute active dialogue.
  expect(document.querySelector('.console-event')).toBeNull()
  expect(document.querySelector('.si-topic-note')).toBeNull()

  // Sending the same text again should not duplicate an already-synced server user message.
  const textarea = document.querySelector<HTMLTextAreaElement>('.si-compose textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '可以推送远端')
    textarea.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))
  })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  expect(document.querySelectorAll('.si-log article[data-role=user]')).toHaveLength(1)
})

test('SessionInspector promotes substantive done status summary when server replies are absent and labels fallback topic', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'working'},
        created_ms: 1000,
        turn: 7,
        observed_ms: 3000,
        events: [
          {at: 2000, kind: 'status', state: 'done', title: '已完成桌面端工作台调整并通过检查', turn: 7},
        ],
        tools: [],
      })
    }
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'working', message: '重构 pencil ade-project 设计方案'})
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  const assistantArticles = [...document.querySelectorAll('.si-log article[data-role=assistant]')]
  expect(assistantArticles).toHaveLength(1)
  expect(assistantArticles[0].querySelector('.si-msg-role')?.textContent).toBe('Agent 摘要')
  expect(assistantArticles[0].textContent).toContain('已完成桌面端工作台调整并通过检查')
  expect(document.querySelector('.console-event')).toBeNull()
})

test('SessionInspector renders clickable vault, Zed, and external links plus inline git file diffs', async () => {
  const now = Date.now()
  let openedNote = ''
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'done'},
        created_ms: 1000,
        turn: 2,
        observed_ms: now,
        events: [],
        tools: [{
          call_id: 'e1',
          name: 'edit_file',
          state: 'completed',
          started_ms: now - 3000,
          completed_ms: now - 2500,
          args: JSON.stringify({
            Path: '/data/workspace/wuwei/viewer/src/shell/SessionInspector.tsx',
            Target: 'const oldLine = 1\n',
            Replacement: 'const newLine = 2\nconst extraLine = 3\n',
          }),
        }],
        messages: [
          {at: now - 4000, role: 'user', text: '把改动和链接都接上'},
          {
            at: now - 1000,
            role: 'assistant',
            text: '已更新 [SessionInspector.tsx](file:///data/workspace/wuwei/viewer/src/shell/SessionInspector.tsx#L42) 与 [[projects/personal/leaf/notes/spec|设计笔记]]，参考 [Panelo](https://www.paneloui.com/components)。',
          },
        ],
      })
    }
    if (url.startsWith('/api/agent/capabilities')) {
      return Response.json({codex: {servers: [], skills: []}, agy: {servers: [], skills: []}})
    }
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'done', terminal: {address: 'workspace/t1', machine: 'workspace', state: 'live', agent: 'agy', program: 'agy', cwd: '/data/workspace/wuwei'}})
  await renderWorkspace([row], agentKey('/vault', row), (_g, path) => { if (path) openedNote = path })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  const zedLink = document.querySelector<HTMLAnchorElement>('a[data-link-kind="zed"]')!
  const vaultLink = document.querySelector<HTMLAnchorElement>('a[data-link-kind="vault"]')!
  const extLink = document.querySelector<HTMLAnchorElement>('a[data-link-kind="external"]')!
  expect(zedLink.getAttribute('href')).toBe('zed://file/data/workspace/wuwei/viewer/src/shell/SessionInspector.tsx:42')
  expect(zedLink.dataset.linkTag).toBe('Zed')
  expect(vaultLink.dataset.linkTag).toBe('笔记')
  expect(extLink.dataset.linkTag).toBe('↗')

  await act(async () => { vaultLink.click() })
  expect(openedNote).toBe('projects/personal/leaf/notes/spec.md')

  const changes = document.querySelector('.si-changes')!
  expect(changes.textContent).toContain('变更 1 个文件')
  expect(changes.textContent).toContain('+2')
  expect(changes.textContent).toContain('-1')
  expect(changes.querySelectorAll('.si-zed-icon-link svg')).toHaveLength(2)
  expect(changes.textContent).not.toContain('Zed ·')
  const fileToggle = changes.querySelector<HTMLButtonElement>('.si-change-file')!
  await act(async () => { fileToggle.click() })
  expect(changes.querySelector('.sc-diff-line[data-kind="del"]')?.textContent).toContain('const oldLine = 1')
  expect(changes.querySelector('.sc-diff-line[data-kind="add"]')?.textContent).toContain('const newLine = 2')
})

test('SessionInspector shows Codex slash commands and machine skills popover via typing and toolbar', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'codex', state: 'idle'},
        created_ms: 1000,
        turn: 1,
        observed_ms: 2000,
        events: [],
        tools: [],
      })
    }
    if (url.startsWith('/api/agent/capabilities')) {
      return Response.json({
        codex: {servers: [], skills: ['boss-crawler', 'site-design']},
        claude: {servers: [], skills: ['other-claude-skill']},
      })
    }
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'idle', terminal: {address: 'workspace/t1', machine: 'workspace', state: 'live', program: 'codex', agent: 'codex'}})
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  const skillBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-composer-tools button')].find(b => b.textContent?.includes('Skill'))!
  expect(skillBtn.textContent).toBe('Skill · 2')

  const textarea = document.querySelector<HTMLTextAreaElement>('.si-compose textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '/com')
    textarea.dispatchEvent(new Event('input', {bubbles: true}))
  })
  const menu = document.querySelector('.si-cmd-menu')!
  expect(menu).toBeTruthy()
  expect(menu.textContent).toContain('/compact')

  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))
  })
  expect(textarea.value).toBe('/compact ')
  expect(sentInputs).toHaveLength(0)

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '$boss')
    textarea.dispatchEvent(new Event('input', {bubbles: true}))
  })
  const skillMenu = document.querySelector('.si-cmd-menu')!
  expect(skillMenu.textContent).toContain('$boss-crawler')
  expect(skillMenu.textContent).not.toContain('other-claude-skill')
})

test('SessionInspector renders live step checklist with statuses from update_steps tool calls', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'working'},
        created_ms: 1000,
        turn: 8,
        observed_ms: 3000,
        events: [],
        tools: [{
          call_id: 'stale-bg',
          name: 'run_command',
          state: 'started',
          started_ms: 1200,
          summary: 'old finished deploy task',
        }, {
          call_id: 'step-1',
          name: 'update_steps',
          state: 'completed',
          started_ms: 2000,
          completed_ms: 2100,
          args: JSON.stringify({
            steps: JSON.stringify([
              {title: 'Project opt-in dialogue turns', status: 'done'},
              {title: 'Run full test suite', status: 'in_progress'},
              {title: 'Capture UI screenshots', status: 'pending'},
            ]),
          }),
        }, {
          call_id: 'bg-1',
          name: 'run_command',
          state: 'started',
          started_ms: 2200,
          summary: 'npm --prefix viewer run test:browser',
          output: 'Tool is running as a background task with task id: conv/task-1010',
        }],
      })
    }
    if (url.startsWith('/api/agent/capabilities')) return Response.json({})
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'working', terminal: {address: 'workspace/t1', machine: 'workspace', state: 'live', program: 'agy', agent: 'agy'}})
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  const steps = document.querySelector('.si-steps')!
  expect(steps).toBeTruthy()
  expect(steps.querySelector('.si-steps-count')?.textContent).toBe('1/3')
  expect(steps.querySelectorAll('.si-step-row')).toHaveLength(3)
  expect(steps.querySelector('.si-step-row[data-status="done"]')?.textContent).toContain('Project opt-in dialogue turns')
  expect(steps.querySelector('.si-step-row[data-status="in_progress"]')?.textContent).toContain('Run full test suite')
  expect(steps.querySelector('.si-step-row[data-status="in_progress"]')?.textContent).toContain('进行中')
  expect(steps.querySelector('.si-step-row[data-status="pending"]')?.textContent).toContain('Capture UI screenshots')
  // Tool row summary also surfaces the step progress instead of bare "3 steps"
  expect([...document.querySelectorAll('.console-summary')].map(el => el.textContent).join('\n')).toContain('1/3 · Run full test suite')
  // Live running background task row is shown right above the composer, without older stale agy calls
  const bg = document.querySelector('.si-bg-tasks')!
  expect(bg).toBeTruthy()
  expect(bg.textContent).toContain('npm --prefix viewer run test:browser')
  expect(bg.textContent).toContain('运行中')
  expect(bg.textContent).not.toContain('old finished deploy task')
})

test('SessionInspector links Zed per-machine via SSH alias and supports composer + sent image lightbox preview', async () => {
  const now = Date.now()
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'done'},
        created_ms: 1000,
        turn: 2,
        observed_ms: now,
        events: [],
        tools: [],
        messages: [
          {
            at: now - 1000,
            role: 'assistant',
            text: '查看 [ws_client.rs](file:///data/workspace/wuwei/hostd/src/ws_client.rs#L12)',
          },
        ],
      })
    }
    if (url.startsWith('/api/agent/capabilities')) return Response.json({})
    if (url === '/api/personal/session-images') return Response.json({ok: true})
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'done', terminal: {address: 'workspace/t1', machine: 'workspace', state: 'live', agent: 'agy', program: 'agy', cwd: '/data/workspace/wuwei'}})
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  // Open Context tab and switch workspace machine to SSH remote with custom host alias
  const ctxBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-composer-tools button')].find(b => b.textContent === '上下文')!
  await act(async () => { ctxBtn.click() })
  const sshBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-zed-mode')].find(b => b.textContent === 'SSH 远程')!
  await act(async () => { sshBtn.click() })
  const aliasInput = document.querySelector<HTMLInputElement>('.si-zed-input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(aliasInput, 'root@workspace')
    aliasInput.dispatchEvent(new Event('input', {bubbles: true}))
  })

  const zedLink = document.querySelector<HTMLAnchorElement>('a[data-link-kind="zed"]')!
  expect(zedLink.getAttribute('href')).toBe('zed://ssh/root@workspace/data/workspace/wuwei/hostd/src/ws_client.rs:12')
  expect(zedLink.dataset.linkTag).toBe('Zed · root@workspace')
  const projectLink = document.querySelector<HTMLAnchorElement>('.si-zed-open')!
  expect(projectLink.getAttribute('href')).toBe('zed://ssh/root@workspace/data/workspace/wuwei')
  expect(document.querySelector('.si-provider-icon')?.getAttribute('data-provider')).toBe('gemini')
})

test('phone workspace keeps the directory and completed result without Zed controls or a resume prompt', async () => {
  const row = makeRow('workspace/t1', {status:'done'})
  row.terminal.cwd = '/data/workspace/wuwei'
  row.terminal.status = 'done'
  const original = globalThis.fetch
  vi.stubGlobal('fetch', async (url:string, init: RequestInit) => url.startsWith('/api/personal/execution')
    ? Response.json({
        agent: {id: 'workspace/t1', machine:'workspace', provider:'codex', state:'done', herdr:true},
        pid:1001, created_ms:1000, turn:1, observed_ms:Date.now(), events:[],
        controls:{version:'old', resume:true, fork:'brief'},
        messages:[{role:'assistant', at:Date.now(), text:'已检查 [配置](src/main.ts)'}],
      }) : original(url, init))
  await renderWorkspace([row], agentKey('/vault', row), undefined, false)
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  expect(document.querySelector('.si-log')?.textContent).toContain('已检查 配置')
  expect(document.querySelector('.si-compose .ui-compose-send')?.getAttribute('aria-label')).toBe('发送')
  expect(document.querySelector('.si-compose .session-turn')).toBeNull()
  const context = [...document.querySelectorAll<HTMLButtonElement>('.si-composer-tools button')].find(b => b.textContent === '上下文')!
  await act(async () => context.click())
  expect(document.querySelector('.si-context-pane [title="/data/workspace/wuwei"]')).toBeTruthy()
  expect(document.querySelector('.si-zed-row, a[href^="zed:"]')).toBeNull()
})

test('desktop restores a session attachment on a second device with no local draft', async () => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(readonly callback: IntersectionObserverCallback) {}
    observe(target:Element) { this.callback([{isIntersecting:true, target} as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    disconnect() {}
    unobserve() {}
  })
  const image = 'CQIUX6EM2KYHCDLPWIFWUV7KUL.jpeg'
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input:RequestInfo | URL) => {
    const url = new URL(String(input), 'http://test')
    if (url.pathname !== '/api/personal/execution') return Response.json({})
    if (url.searchParams.has('image')) {
      calls.push(url.search)
      return Response.json('AAAA')
    }
    return Response.json({
      agent:{id:'workspace/t1', machine:'workspace', provider:'codex', state:'done'},
      created_ms:1000, pid:1001, turn:1, observed_ms:Date.now(), events:[],
      messages:[{at:2000, role:'user', text:'截图正文', image_files:[image]}],
    })
  })
  const row = makeRow('workspace/t1')
  await renderWorkspace([row],agentKey('/vault',row))
  await act(async () => { await new Promise(r => setTimeout(r, 45)) })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  expect(document.querySelector('.si-user')?.textContent).toBe('截图正文')
  expect(calls).toEqual(['?id=workspace%2Ft1&replies=1&created_ms=1000&image=' + image])
  await act(async () => document.querySelector<HTMLButtonElement>('.si-user .photo-gallery-item')!.click())
  expect(document.querySelector('.photo-lightbox img')?.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA')
})

test('ChatImageGallery previews uploaded images in a lightbox modal with keyboard switching', async () => {
  await act(async () => {
    root.render(<ChatImageGallery images={['AAAA', 'BBBB']} />)
  })
  const thumbs = [...document.querySelectorAll<HTMLButtonElement>('.photo-gallery-item')]
  expect(thumbs).toHaveLength(2)
  await act(async () => { thumbs[0].click() })
  const lightbox = document.querySelector('.photo-lightbox')!
  expect(lightbox).toBeTruthy()
  expect(lightbox.textContent).toContain('1 / 2')
  expect(lightbox.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA')

  const nextBtn = lightbox.querySelector<HTMLButtonElement>('button[aria-label="下一张"]')!
  await act(async () => { nextBtn.click() })
  expect(lightbox.textContent).toContain('2 / 2')
  expect(lightbox.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,BBBB')
})

test('new session directory input recommends per-machine frequent paths and live directory hints', async () => {
  const dirCalls: unknown[] = []
  client.setQueryData(['personal', 'config'], {config: {machines: {local: {
    bot: {provider: 'codex', model: ''}, agent: {provider: 'codex', model: ''},
  }}}})
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/hostd/directories') {
      const body = JSON.parse(String(init?.body))
      dirCalls.push(body)
      if (body.dir === '/') return Response.json({dir: '/', names: ['data', 'srv'], more: false})
      return Response.json({dir: '/root', names: ['notes'], more: false})
    }
    return Response.json({ok: true})
  })
  recordRecentDir('local', '/srv/pinned')
  const rows = [
    makeRow('t1', {terminal: {address: 't1', machine: '', cwd: '/data/workspace/wuwei', state: 'live', agent: 'codex', program: 'codex'}}),
    makeRow('t2', {terminal: {address: 't2', machine: '', cwd: '/data/workspace/wuwei', state: 'live', agent: 'codex', program: 'codex'}}),
    makeRow('t3', {terminal: {address: 't3', machine: '', cwd: '/data/workspace/other', state: 'live', agent: 'codex', program: 'codex'}}),
    makeRow('windows/t4', {terminal: {address: 'windows/t4', machine: 'windows', cwd: 'D:\\workspace\\TheForest', state: 'live', agent: 'codex', program: 'codex'}}),
  ]
  await renderWorkspace(rows, 'agent')

  const folder = document.querySelector<HTMLInputElement>('.aw-launch .aw-folder')!
  expect(folder).toBeTruthy()
  expect(folder.closest('.launch-directory')?.getAttribute('data-placement')).toBe('above')

  // Focusing immediately recommends saved + frequent local paths (never leaking other machines' paths).
  await act(async () => { folder.focus() })
  const menu = document.querySelector('.directory-hints')!
  expect(menu).toBeTruthy()
  const recentButtons = [...menu.querySelectorAll<HTMLButtonElement>('.directory-hint-recent')]
  expect(recentButtons.map(b => b.textContent)).toEqual([
    '/srv/pinned',
    '/data/workspace/wuwei',
    '/data/workspace/other',
  ])
  expect(menu.textContent).not.toContain('TheForest')

  // Typing "/" triggers live directory hints alongside matching frequent paths.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(folder, '/')
    folder.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await act(async () => { await new Promise(r => setTimeout(r, 260)) })
  expect(dirCalls.some(c => (c as {dir?: string}).dir === '/')).toBe(true)
  expect(document.querySelector('.directory-hints')?.textContent).toContain('data')
  expect(document.querySelector('.directory-hints')?.textContent).toContain('/data/workspace/wuwei')

  // Picking a frequent path fills the input cleanly and closes the menu.
  const wuweiBtn = [...document.querySelectorAll<HTMLButtonElement>('.directory-hint-recent')]
    .find(b => b.textContent === '/data/workspace/wuwei')!
  await act(async () => { wuweiBtn.click() })
  expect(folder.value).toBe('/data/workspace/wuwei')
  expect(document.querySelector('.directory-hints')).toBeNull()

  // Launching records the chosen path at the front of that machine's recent history.
  await act(async () => { document.querySelector<HTMLButtonElement>('.aw-launch [type=submit]')!.click() })
  expect(spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({cwd: '/data/workspace/wuwei'}))
  expect(readRecentDirs('local')[0]).toBe('/data/workspace/wuwei')
})

test('new session allows selecting machine, directory, and Agent + CLI model via popover bubble before dispatching on Enter', async () => {
  client.setQueryData(['personal', 'config'], {config: {machines: {local: {
    bot: {provider: 'codex', model: ''}, agent: {provider: 'codex', model: ''},
  }}}})
  const mockedProviders = [
    {
      id: 'herdr:codex', name: 'Codex', runtime: 'herdr', available: true, command: 'codex', args: [],
      models: [{id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra'}], models_synced_at: Date.now(),
    },
    {
      id: 'herdr:agy', name: 'Antigravity', runtime: 'herdr', available: true, command: 'agy', args: [],
      models: [{id: 'gemini-4-neon-high', name: 'Gemini Neon (High)'}], models_synced_at: Date.now(),
    },
  ]
  hydrateProviderModels(mockedProviders)
  const providersSpy = vi.spyOn(agentApi, 'providers').mockResolvedValue(mockedProviders)
  try {
    await renderWorkspace([], 'agent')

    // Machine selector is visible in the top-left alongside 新建会话.
    expect(document.querySelector('.aw-top-left select[aria-label="目标机器"]')).toBeTruthy()
    const approval = document.querySelector<HTMLSelectElement>('.aw-launch .session-approval select')!
    expect(approval.value).toBe('default')
    await chooseOption('.aw-launch .session-approval select', 'auto')

    async function pickInBubble(agentName: string, modelText: string) {
      await act(async () => {
        document.querySelector<HTMLButtonElement>('.aw-launch .aw-model-btn')!.click()
      })
      const agentBtn = [...document.querySelectorAll<HTMLButtonElement>('.ui-mp-agent')]
        .find(b => b.textContent?.includes(agentName))!
      expect(agentBtn).toBeTruthy()
      await act(async () => { agentBtn.click() })
      const opt = [...document.querySelectorAll<HTMLButtonElement>('.ui-mp-option')]
        .find(b => b.textContent?.includes(modelText))!
      expect(opt).toBeTruthy()
      await act(async () => { opt.click() })
    }

    await pickInBubble('agy', '默认模型')
    expect(approval.value).toBe('default')
    await pickInBubble('codex', 'GPT-6.3-Astra')
    expect(approval.value).toBe('default')
    await pickInBubble('agy', 'Gemini Neon (High)')
    await chooseOption('.aw-launch .session-approval select', 'auto')
    expect(document.querySelector('.aw-provider-icon')?.getAttribute('data-provider')).toBe('gemini')

    const folder = document.querySelector<HTMLInputElement>('.aw-launch .aw-folder')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(folder, '/data/workspace/wuwei')
      folder.dispatchEvent(new Event('input', {bubbles: true}))
    })
    const text = document.querySelector<HTMLTextAreaElement>('.aw-launch textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, '开始检查')
      text.dispatchEvent(new Event('input', {bubbles: true}))
    })
    await act(async () => {
      text.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))
    })
    expect(spawnTerminal).toHaveBeenCalledWith({
      machine: undefined,
      cwd: '/data/workspace/wuwei',
      command: 'agy',
      args: ['--model', 'gemini-4-neon-high', '--mode', 'auto'],
      prompt: '开始检查',
    })
  } finally {
    providersSpy.mockRestore()
    resetModelCatalog()
  }
})

test('switching to 终端 immediately opens a shell without bottom composer, ignores local hostname mismatch, and pops up dialogue on codex', async () => {
  let detectedProvider = 'bash'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        // Local server returns its real hostname ("vm-0-8-ubuntu") while inbox terminal.machine is "".
        agent: {id: 't3', machine: 'vm-0-8-ubuntu', provider: detectedProvider, state: 'live'},
        created_ms: 1000,
        pid: 1234,
        observed_ms: Date.now(),
        events: [],
        tools: [],
      })
    }
    if (url === '/api/agent/start') {
      return Response.json({terminal: 't3', generation: 1})
    }
    if (url.startsWith('/api/agent/capabilities')) return Response.json({codex: {servers: [], skills: ['site-design']}})
    return Response.json({ok: true})
  })
  await renderWorkspace([], 'terminal')
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })

  // Immediately opens an interactive shell with no bottom dialogue composer and no mismatch alert.
  expect(spawnTerminal).toHaveBeenCalledTimes(1)
  expect(spawnTerminal).toHaveBeenCalledWith({machine: undefined, cwd: undefined})
  expect(document.querySelector('.si-pty')).toBeTruthy()
  expect(document.querySelector('.si-log')).toBeNull()
  expect(document.querySelector('.si-compose')).toBeNull()
  expect(document.querySelector('[role="alert"]')).toBeNull()

  // Once the user runs codex inside the shell, the Agent dialogue + composer pop up automatically.
  detectedProvider = 'codex'
  await act(async () => { await client.invalidateQueries() })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })

  expect(document.querySelector('.si-log')).toBeTruthy()
  expect(document.querySelector('.si-compose textarea')?.getAttribute('placeholder')).toBe('给 Agent 发消息')
  expect(document.querySelector('.si-provider-icon')?.getAttribute('data-provider')).toBe('codex')
})

test('SessionInspector shows Queue vs Steer delivery state below dialogue and sends alt+m to steer agy immediately', async () => {
  const now = Date.now()
  let delivery: 'queued' | 'steered' = 'queued'
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'working'},
        created_ms: 1000,
        pid: 1234,
        turn: 16,
        observed_ms: now,
        events: [],
        tools: [],
        messages: [
          {at: now - 4000, role: 'user', text: '先跑测试'},
          {at: now - 3000, role: 'assistant', text: '正在运行测试'},
          {at: now - 1000, role: 'user', text: '顺便看下排布', delivery},
        ],
      })
    }
    if (url === '/api/agent/herdr/keys') {
      const payload = JSON.parse(String(init?.body))
      sentInputs.push(payload)
      if (Array.isArray(payload.keys) && payload.keys[0] === 'alt+m') delivery = 'steered'
      return Response.json({ok: true})
    }
    if (url.startsWith('/api/agent/capabilities')) return Response.json({agy: {servers: [], skills: []}})
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {status: 'working', terminal: {address: 'workspace/t1', machine: 'workspace', state: 'live', agent: 'agy', program: 'agy', pid: 1234, turn: 16}})
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  const strip = document.querySelector('.si-delivery-strip')
  expect(strip?.getAttribute('data-delivery')).toBe('queued')
  expect(strip?.textContent).toContain('排队中 · Queue')
  expect(strip?.textContent).toContain('顺便看下排布')
  const toggleBtn = document.querySelector<HTMLButtonElement>('.si-delivery-toggle')!
  expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { toggleBtn.click() })
  expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.si-delivery-list')?.textContent).toContain('顺便看下排布')
  const steerBtn = document.querySelector<HTMLButtonElement>('.si-delivery-action')!
  expect(steerBtn.textContent).toContain('立即切入')

  await act(async () => { steerBtn.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 40)) })

  expect(sentInputs.some(entry => {
    const keys = (entry as {keys?: unknown})?.keys
    return Array.isArray(keys) && keys[0] === 'alt+m'
  })).toBe(true)
  const steeredStrip = document.querySelector('.si-delivery-strip')
  expect(steeredStrip?.getAttribute('data-delivery')).toBe('steered')
  expect(steeredStrip?.textContent).toContain('已切入 · Steer')
  expect(document.querySelector('.si-delivery-action')).toBeNull()
})

test('SessionInspector terminal tab can open a separate shell terminal in the Agent project directory', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('/api/personal/execution')) {
      return Response.json({
        agent: {id: 'workspace/t1', machine: 'workspace', provider: 'agy', state: 'working'},
        created_ms: 1000,
        pid: 1234,
        turn: 2,
        observed_ms: Date.now(),
        events: [],
        tools: [],
      })
    }
    if (url === '/api/agent/start') return Response.json({terminal: 't3', generation: 1})
    if (url.startsWith('/api/agent/capabilities')) return Response.json({agy: {servers: [], skills: []}})
    return Response.json({ok: true})
  })
  const row = makeRow('workspace/t1', {
    status: 'working',
    terminal: {address: 'workspace/t1', machine: 'workspace', state: 'live', agent: 'agy', program: 'agy', cwd: '/data/workspace/wuwei', pid: 1234, turn: 2},
  })
  await renderWorkspace([row], agentKey('/vault', row))
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  // Open the right split terminal pane, then click 目录终端 to launch a shell in the same machine & directory.
  const termBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-composer-tools button')].find(b => b.textContent === '终端')!
  await act(async () => { termBtn.click() })
  const dirBtn = [...document.querySelectorAll<HTMLButtonElement>('.si-term-modes button')].find(b => b.textContent === '目录终端')!
  await act(async () => { dirBtn.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })

  expect(spawnTerminal).toHaveBeenCalledWith({machine: 'workspace', cwd: '/data/workspace/wuwei'})
  expect(dirBtn.getAttribute('data-active')).toBe('true')
})

test.each(['working', 'permission'])('desktop agy %s rejects a stale pause confirmation and never sends an approval', async state => {
  const permission = state === 'permission'
  const row = makeRow('workspace/t1', {status:permission ? 'blocked' : 'working', message:'继续跟进', current_vault:true})
  if (permission) row.kind = 'permission'
  row.terminal.status = row.status
  let version = 'a'
  const original = globalThis.fetch
  const writes = vi.fn()
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('/api/personal/execution?')) return Response.json({
      agent:{id:'workspace/t1', provider:'agy', machine:'workspace', state, herdr:true},
      pid:1001, created_ms:1000, observed_ms:Date.now(), turn:1, events:[],
      ...(permission ? {detail:row.message} : {tools_issue:'unidentified'}),
      controls:{version, pause:true, fork:'brief'},
    })
    if (url === '/api/personal/session') {
      const req = JSON.parse(String(init.body))
      writes(req)
      return Response.json({id:req.id, action:req.action})
    }
    return original(url, init)
  })
  await renderWorkspace([row], agentKey('/vault', row))
  const control = (selector: string) => document.querySelector<HTMLButtonElement>('.si-compose ' + selector)!
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  expect(document.querySelector('.si-log')?.textContent).not.toContain('无法确认会话 ID')
  expect(control('.session-turn > button').querySelector('svg')).toBeTruthy()
  expect(control('.session-turn > button').textContent).toBe('')
  expect(control('.session-turn > button').getAttribute('aria-label')).toBe('暂停')
  expect(document.querySelectorAll('.si-compose .ui-compose-send')).toHaveLength(1)
  expect(control('[type="submit"]')).toBeNull()
  const input = document.querySelector<HTMLTextAreaElement>('.si-compose textarea')!
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})) })
  expect(control('.session-turn-dialog')).toBeNull()
  expect(writes).not.toHaveBeenCalled()
  expect(sentInputs).toHaveLength(0)
  await act(async () => control('.session-turn > button').click())
  if (permission) {
    expect(document.querySelector('.decision-inbox')).not.toBeNull()
    expect(control('.session-turn-dialog').textContent).toContain('不发送批准或拒绝')
  }
  version = 'b'
  await act(async () => {
    await client.invalidateQueries({queryKey:['personal','agents']})
    await new Promise(r => setTimeout(r, 20))
  })
  expect(control('.session-turn-dialog .primary-button').disabled).toBe(true)
  expect(writes).not.toHaveBeenCalled()
  await act(async () => control('.session-turn-dialog .plain-button').click())
  await act(async () => control('.session-turn > button').click())
  await act(async () => control('.session-turn-dialog .primary-button').click())
  expect(writes).toHaveBeenCalledWith({id:'workspace/t1', version:'b', action:'pause'})
  expect(sentInputs).toHaveLength(0)
})
