// @vitest-environment jsdom
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, useState} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {setLanguage} from '../src/i18n'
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
  address: 't3', program: 'zsh', name: 'starting', state: 'live', pid: 1234,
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
function renderWorkspace(rows: InboxRow[], initialKey = '') {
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
    const space = {board,walk:board.walk,enter:vi.fn(),manage:vi.fn(),launch:vi.fn()}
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
          <Workbench/>
        </WorkspaceDrafts>
        </Desk.Provider>
      </QueryClientProvider>,
    )
  })
}

beforeEach(() => {
  HTMLElement.prototype.hidePopover = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  setLanguage('zh-CN')
  localStorage.clear()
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
