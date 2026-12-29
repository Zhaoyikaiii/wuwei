// @vitest-environment jsdom
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {getPersonalContext, runPersonalSkill, type PersonalChatMessage, type PersonalChatHistory, type PersonalConfig, type PersonalInboxItem, type PersonalSkill} from '../src/api'
import {findShortcutConflicts, matchesCombo, resolveShortcut} from '../src/commands'
import {setLanguage} from '../src/i18n'
import {PersonalAgentPanel} from '../src/PersonalAgentPanel'
import {localBot, MachineContext} from '../src/machineBot'
import {createPersonalDrafts} from '../src/personalDrafts'
import {PersonalCanvas, usePersonalCanvas} from '../src/PersonalCanvas'
import {useWalk} from '../src/useWalk'

const skills: PersonalSkill[] = [
  {id: 'brief', name: 'Daily briefing', layer: 'builtin', description: 'Today’s priorities', path: 'brief/SKILL.md',
    triggers: [{type: 'slash', command: '/today'}, {type: 'schedule', cron: '0 8 * * *'}], runtime: {autonomy: 'preview'}},
  {id: 'capture', name: 'Remember', layer: 'personal', description: 'Capture a fact', path: 'skills/capture/SKILL.md',
    triggers: [{type: 'canvas_action'}, {type: 'lifecycle', event: 'on_session_end'}], runtime: {autonomy: 'manual'}},
]
const markdown = '# Proposed\n\n**Check dates**\n\n<img src="https://example.org" onerror="alert(1)"><script>bad()</script>'
let client: QueryClient, root: Root, config: PersonalConfig, inbox: PersonalInboxItem[]
let history: PersonalChatHistory
class PersonalEvents extends EventTarget {
  static latest: PersonalEvents
  closed = false
  onerror?: () => void
  constructor(readonly url: string) {
    super()
    if (new URL(url).pathname === '/api/personal/events') {
      PersonalEvents.latest = this
      queueMicrotask(() => this.emit('snapshot', history))
    }
  }
  emit(type: string, data: unknown) {
    if (!this.closed) this.dispatchEvent(new MessageEvent(type, {data: JSON.stringify(data)}))
  }
  close() { this.closed = true }
}
function finishReply(content: string, saved = false) {
  const assistant: PersonalChatMessage = {
    id: 'a' + history.messages.length, turn_id: history.active_turn_id, role: 'assistant',
    time: new Date().toISOString(), content, bot_engine: {provider: 'codex', model: 'analysis-1'}, status: 'done',
  }
  if (saved) {
    assistant.triggered_skills = [{id: 'personal-memory', name: 'Remember', source: 'personal', reason: 'Preference', draft_path: 'inbox/new.md'}]
    inbox.unshift({path: 'inbox/new.md', title: 'New draft', status: 'pending'})
  }
  history.messages.push(assistant)
  PersonalEvents.latest.emit('message', assistant)
  history.state = 'idle'
  history.active_turn_id = history.activity = history.streaming_text = ''
  PersonalEvents.latest.emit('state', {state: 'idle', active_turn_id: '', activity: '', queued_count: 0})
}
const close = vi.fn()
const requestID = expect.stringMatching(/^[0-9a-f]{32}$/)
const calls: {path: string; method?: string; body?: Record<string, unknown>}[] = []
const write = (action: string) => calls.filter(c => c.path === '/api/personal/' + action && c.body).at(-1)?.body
const view = () => document.querySelector<HTMLElement>('.personal-settings') ?? document.querySelector<HTMLElement>('.personal-panel')!
const input = () => control('输入消息') as HTMLTextAreaElement
const send = async (text: string) => { await change('输入消息', text); await click('发送') }
const expand = async (label: string) => click([...view().querySelectorAll('summary')].find(s => s.textContent.startsWith(label))!)
const control = (label: string) => [...document.querySelectorAll<HTMLElement>('button, input, textarea, select')]
  .find(el => !el.closest('[hidden]') && (el.getAttribute('aria-label') === label || el.textContent === label || el.closest('label')?.firstChild?.textContent === label))!
async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
}
async function click(element: string | HTMLElement) {
  await act(async () => { (typeof element === 'string' ? control(element) : element).click() })
  await settle()
}
async function change(label: string, value: string) {
  const field = control(label)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true}))
  })
}
async function renderPanel(activeNote = 'Notes/Plan.md', selection = 'Important', drafts?: ReturnType<typeof createPersonalDrafts>) {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PersonalAgentPanel activeNote={activeNote} groupId="a & b" selection={selection} close={close} drafts={drafts} />
  </QueryClientProvider>))
  await settle()
}

beforeEach(async () => {
  HTMLElement.prototype.hidePopover = vi.fn()
  setLanguage('zh-CN')
  calls.length = 0
  history = {messages: [], state: 'idle', active_turn_id: '', queued_count: 0, streaming_text: '', activity: ''}
  vi.stubGlobal('EventSource', PersonalEvents)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  close.mockClear()
  config = {memory_root: '/memory', ignored_paths: ['local/', 'private/']}
  inbox = [{path: 'inbox/old.md', title: 'Old draft', status: 'pending', created_at: '2026-03-02T12:00:00Z'}]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', 'http://viewer.test')
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.slice('http://viewer.test'.length)
    const body = init.body && JSON.parse(String(init.body))
    calls.push({path, method: init.method, body})
    if (body) {
      expect(init.method).toBe('POST')
      expect(init.headers).toMatchObject({'Content-Type': 'application/json', 'X-Wuwei-Request': '1'})
    }
    if (path === '/api/personal/config') {
      config = {...config, ...body}
      return Response.json({config, initialized: true, git_status: {is_repo: true, branch: 'main', change_id: 'displayed', files: [{path: 'profile/identity.md'}]}})
    }
    if (path.startsWith('/api/personal/draft?')) return Response.json({body: markdown, version: 'preview1'})
    if (path === '/api/personal/review') {
      inbox = inbox.filter(item => item.path !== body.path)
      return Response.json({path: 'memory/facts/old.md'})
    }
    if (path === '/api/personal/overview') return Response.json({herdr: true, sessions: 5, waiting: 2, working: 1, pending: inbox.length})
    if (path === '/api/personal/skills') return Response.json({skills})
    if (path === '/api/personal/tracking') return Response.json({links: []})
    if (path === '/api/personal/agents?herdr=1&links=1&bot=local') return Response.json({agents: [
      {id: 'devbox/t8', title: '界面回归', provider: 'codex', machine: 'devbox', created_ms: 100, workspace: 'Build', state: 'working', progress: 40, herdr: true},
      {id: 't8', title: '读书记录', provider: 'agy', machine: 'local', created_ms: 100, directory: 'Notes', state: 'idle', herdr: true},
    ]})
    if (path === '/api/personal/agents?id=t8&links=1&herdr=1') return Response.json({agents: [
      {id: 't8', title: '读书记录', provider: 'agy', machine: 'local', created_ms: 100, directory: 'Notes', state: 'idle', herdr: true},
    ]})
    if (path.startsWith('/api/personal/execution?')) return preview(new URL(url).searchParams.get('id')!, {
      agent: {id: new URL(url).searchParams.get('id'), provider: 'codex', herdr: true, machine: path.endsWith('=t8') ? 'local' : 'devbox', state: 'done'},
    })
    if (path.startsWith('/api/personal/agents?')) return Response.json({agents: [{id: 'devbox/t8', provider: 'codex', machine: 'devbox', state: 'done', progress: 100, group_id: 'g', group_name: 'Review', linked_note: 'Dev/Tests.md', workspace: 'Build', directory: 'viewer'}]})
    if (path.startsWith('/api/personal/context')) return Response.json({
      memory_root: config.memory_root, initialized: true, active_vault: {name: 'work'}, inbox,
      profile: [{path: 'profile/identity.md', content: '---\nkind: identity\n---\n# About me'}],
    })
    if (path === '/api/personal/topic') {
      history.messages.push({role: 'user', status: 'topic', content: '', time: new Date().toISOString(), id: 'boundary'})
      return Response.json(history)
    }
    if (new URL(url).pathname === '/api/personal/chat' && init.method === 'DELETE') {
      history.messages = []
      return Response.json({ok: true})
    }
    if (new URL(url).pathname === '/api/personal/chat' && !body) return Response.json(history)
    if (path === '/api/personal/chat' && body) {
      if (body.message === 'Missing') return Response.json({error: '未找到该技能，请刷新技能列表'}, {status: 400})
      if (body.message === 'Fail') return Response.json({error: '目标机器上的 CLI 未登录'}, {status: 409})
      const queued = history.state === 'working'
      const user: PersonalChatMessage = {id: 'u' + history.messages.length, role: 'user', time: new Date().toISOString(),
        content: body.message, request_id: body.request_id, active_note: body.active_note, status: queued ? 'queued' : 'running',
        agent_id: body.agent_id, skill_id: body.skill_id, skill_name: skills.find(s => s.id === body.skill_id)?.name}
      history.messages.push(user)
      if (queued) history.queued_count++
      else {
        history.state = 'working'
        history.active_turn_id = user.id
        history.activity = '正在匹配技能并执行…'
      }
      const {state, active_turn_id, activity, queued_count} = history
      const result = Response.json({status: user.status, state, active_turn_id, activity, queued_count, user_message: user, messages: history.messages}, {status: 202})
      PersonalEvents.latest.emit('message', user)
      PersonalEvents.latest.emit('state', {state, active_turn_id, activity, queued_count})
      if (body.message.includes('记住')) finishReply(markdown, true)
      return result
    }
    if (path === '/api/personal/stop') {
      PersonalEvents.latest.emit('state', {state: 'idle', active_turn_id: '', activity: '', queued_count: 0})
      return Response.json({ok: true, state: 'idle'})
    }
    if (path.startsWith('/api/personal/run-skill')) {
      if (body.save_draft) inbox.unshift({path: 'inbox/new.md', title: 'New draft', status: 'pending'})
      return Response.json({skill_id: body.skill_id, output: markdown, draft_path: body.save_draft ? 'inbox/new.md' : undefined})
    }
    if (path === '/api/personal/init') {
      if (body.bind) config.memory_root = body.dir
      return Response.json({dir: body.dir, created: ['schema.yaml'], skipped: [], git_initialized: body.git})
    }
    if (path === '/api/personal/sync') return Response.json({ok: true, summary: 'Local commit created', action: 'sync'})
    throw Error('Unexpected URL ' + url)
  }))
  client = new QueryClient({defaultOptions: {queries: {retry: false}}})
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await renderPanel()
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function renderBoardDraft(hasPendingNote: (path: string) => boolean) {
  const drafts = createPersonalDrafts()
  drafts.openBoardNote({path: 'tasks/ship.md', title: 'Ship', status: 'todo'}, '检查进展')
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PersonalAgentPanel key="board" vaultRoot="demo" activeNote="other.md" groupId="current"
      selection="unrelated selection" close={close} drafts={drafts} hasPendingNote={hasPendingNote} />
  </QueryClientProvider>))
  await settle()
  return drafts
}

test('a board question is scoped to the saved card, never the canvas selection', async () => {
  const pending = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  await renderBoardDraft(pending)
  expect(view().querySelector('.personal-context')?.textContent).toBe('ship.md')
  await click('发送')
  expect(pending).toHaveBeenCalledWith('tasks/ship.md')
  expect(write('chat')).toBeUndefined()
  expect(view().textContent).toContain('未保存的修改')
  expect(input().value).toBe('检查进展')
  await click('发送')
  expect(write('chat')).toEqual({root: 'demo', request_id: requestID, message: '检查进展', active_note: 'tasks/ship.md', group_id: 'current'})
})

test('board recipients are pinned without implicit note access, including after a blocked write', async () => {
  const drafts = await renderBoardDraft(() => true)
  const target = {id: 'devbox/t8', provider: 'codex', machine: 'devbox', created_ms: 100, state: 'working', herdr: true}
  await act(async () => drafts.edit(current => ({...current, target})))
  const record = view().querySelector<HTMLInputElement>('.board-follow-options input')!
  await click(record)
  await click('发送')
  expect(write('chat')).toBeUndefined()
  expect(view().textContent).toContain('未保存的修改')
  await click(record)
  await click('发送')
  expect(write('chat')).toEqual({root: 'demo', request_id: requestID, message: '检查进展', agent_id: target.id,
    exclude_context: true, board_recipient: {root: 'demo', machine: target.machine, created_ms: target.created_ms}})
})

test('a reused address cannot show another session or send a saved board reply', async () => {
  const drafts = await renderBoardDraft(() => false)
  const target = {id: 'devbox/t8', provider: 'codex', machine: 'devbox', created_ms: 35, state: 'working', herdr: true}
  await act(async () => drafts.edit(current => ({...current, target})))
  await settle()
  await act(async () => client.setQueryData(['personal', 'agents', 'execution', target.id], {
    agent: {...target, created_ms: 100, title: 'Other session'}, created_ms: 100,
    observed_ms: Date.now(), events: [], detail: 'Not your task',
  }))
  await settle()
  expect(view().textContent).not.toContain('Not your task')
  expect(view().textContent).not.toContain('Other session')
  expect(view().querySelector<HTMLButtonElement>('.execution-line')?.disabled).toBe(true)
  await click('发送')
  expect(view().textContent).toContain('会话状态已变化')
  expect(input().value).toBe('检查进展')
  expect(write('chat')).toBeUndefined()
})

test('reopening a moved board task preserves the text and asks for status sync again', () => {
  const drafts = createPersonalDrafts()
  const board = {path: 'tasks/ship.md', title: 'Ship', status: 'todo', follow: true, sync: true}
  drafts.edit({board, text: 'Edited task'})
  drafts.openBoardNote({path: 'another.md', title: 'Another'}, 'Another task')
  drafts.openBoardNote({...board, status: 'blocked'}, 'New template')
  expect(drafts.snapshot().draft).toMatchObject({text: 'Edited task', board: {status: 'blocked', follow: true, sync: false}})
  expect(drafts.snapshot().saved).toHaveLength(1)
})

test('opens a neutral conversation with a composer and live, read-only suggestions', async () => {
  expect(view().matches('aside.personal-panel')).toBe(true)
  expect(view().querySelector('.mw-switch > span')?.textContent).toBe('本机')
  expect(view().querySelector('.bot-intro')?.textContent).not.toContain('本机')
  expect(input().placeholder).toBe('发消息...')
  expect(document.activeElement).toBe(input())
  expect(view().querySelector('[role=tab], [role=tablist], .personal-skills, .personal-settings')).toBeNull()
  expect(control('选择 Herdr 会话')).toBeDefined()
  expect(control('语音输入')).toBeDefined()
  expect(view().querySelector('.personal-session-bar')).toBeNull()
  expect(view().querySelector('.personal-context')?.textContent).toBe('Plan.md')
  expect(view().querySelector('.bot-tools [role=status]')?.getAttribute('data-connection')).toBe('online')
  expect(view().querySelector('aside, nav')).toBeNull()
  expect(view().querySelector('.personal-top, .personal-resize, .agent-avatar')).toBeNull()
  expect(control('新对话')).toBeUndefined()
  expect(control('停止')).toBeUndefined()
  expect(PersonalEvents.latest.url).toBe('http://viewer.test/api/personal/events')
  expect((control('发送') as HTMLButtonElement).disabled).toBe(true)
  expect(calls.map(c => c.path).sort()).toEqual(['/api/personal/config', '/api/personal/overview', '/api/personal/skills'])
  expect([...view().querySelectorAll('.bot-intro button')].map(b => b.textContent)).toEqual(['机器状态', '查看会话', '最近进展'])
  expect(view().querySelector('.personal-examples')).toBeNull()
  await click('对话建议')
  expect([...view().querySelectorAll('.personal-examples button')].map(b => b.textContent)).toEqual([
    '提炼选文要点，列出待确认的问题',
    '查看 Herdr 工作区状态5 个会话 · 2 个待处理', '有哪些待处理草稿1 条待处理', '梳理当前知识库的待办',
  ])
  await click('梳理当前知识库的待办')
  expect(input().value).toBe('梳理当前知识库的待办')
  expect(write('chat')).toBeUndefined()
  await press('Escape')
  expect(view().querySelector('.personal-examples')).toBeNull()
  expect(close).not.toHaveBeenCalled()
  await press('Escape')
  expect(close).toHaveBeenCalledOnce()
})

test('context suggestions follow the note attachment and only fill a draft', async () => {
  await click('对话建议')
  await click('移除 Notes/Plan.md')
  expect(control('提炼选文要点，列出待确认的问题')).toBeUndefined()
  await click('恢复上下文')
  await renderPanel('Notes/Plan.md', '')
  await click('总结当前笔记，列出待办事项')
  expect(input().value).toBe('总结当前笔记，列出待办事项')
  expect(write('chat')).toBeUndefined()
})

test('renders safe Markdown, one collapsed activity summary and a copy button without turn headers', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', {...navigator, clipboard: {writeText}})
  const message = '记住我写技术文档偏好先给结论'
  await send(message)
  expect(write('chat')).toEqual({request_id: requestID, message, group_id: 'a & b', active_note: 'Notes/Plan.md', selection: 'Important'})
  expect(write('run-skill')).toBeUndefined()
  expect(view().querySelector('.personal-user')?.textContent).toBe(message)
  expect(view().querySelector('article footer time')?.getAttribute('datetime')).toBe(history.messages[1].time)
  expect(view().querySelector('article footer')?.textContent).toContain('analysis-1')
  expect(view().querySelector('.personal-examples, article header, .personal-user footer, img, script')).toBeNull()
  expect(view().querySelector('.personal-markdown strong')?.textContent).toBe('Check dates')
  expect(view().querySelectorAll('article button')).toHaveLength(1)
  const activity = view().querySelector('details')!
  expect(activity.parentElement?.previousElementSibling?.classList.contains('personal-markdown')).toBe(true)
  expect(activity.open).toBe(false)
  expect(activity.querySelector('summary')?.textContent).toBe('已生成记忆草稿')
  expect(activity.textContent).not.toContain('personal-memory')
  await click(activity.querySelector('summary')!)
  expect(activity.open).toBe(true)
  expect(activity.textContent).not.toContain('Preference')
  expect(activity.textContent).toContain('inbox/new.md')
  await click('复制 Markdown')
  expect(writeText).toHaveBeenCalledWith(markdown)
  await change('输入消息', 'Keep typing')
  await click('记忆与设置')
  expect(calls.some(c => c.path === '/api/personal/context?group_id=a+%26+b')).toBe(true)
  expect(view().textContent).toContain('New draft')
  await act(async () => { view().dispatchEvent(new Event('cancel', {cancelable: true})) })
  expect(close).not.toHaveBeenCalled()
  expect(document.querySelectorAll('dialog')).toHaveLength(0)
  expect(input().value).toBe('Keep typing')
})

test('groups the continuous timeline by local calendar dates and replaces it on clear', async () => {
  const now = new Date()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12)
  const messages = [new Date(2020, 0, 2, 12), yesterday, now, now].map((d, i) => ({
    id: String(i), time: d.toISOString(), role: i % 2 ? 'assistant' : 'user', content: 'line ' + i,
  }))
  await act(async () => PersonalEvents.latest.emit('snapshot', {...history, messages}))
  expect([...view().querySelectorAll('.personal-date')].map(el => el.textContent)).toEqual(['2020-01-02', '昨天', '今天'])
  expect([...view().querySelectorAll('.personal-user, .personal-markdown')].map(el => el.textContent.trim())).toEqual(messages.map(m => m.content))
  await act(async () => PersonalEvents.latest.emit('cleared', {}))
  expect(view().querySelector('article, time')).toBeNull()
  expect(view().querySelector('.mw-switch > span')?.textContent).toBe('本机')
  expect(view().querySelectorAll('.bot-intro button')).toHaveLength(3)
})

test('streams safe Markdown from a mid-turn snapshot and queues another message without losing text', async () => {
  history = {...history, state: 'working', active_turn_id: 'first', activity: 'Review', streaming_text: 'A **live',
    messages: [{id: 'first', role: 'user', time: new Date().toISOString(), content: 'First'}]}
  await act(async () => PersonalEvents.latest.emit('snapshot', history))
  expect(view().querySelector('.personal-live')?.textContent.trim()).toBe('A **live')
  expect(view().querySelector('.agent-avatar')).toBeNull()
  expect(view().querySelector('.bot-tools [role=status]')?.getAttribute('data-working')).toBe('true')
  expect(view().textContent).not.toContain('后台运行中')
  expect(input().readOnly).toBe(false)
  await act(async () => {
    PersonalEvents.latest.emit('delta', {turn_id: 'wrong', delta: 'stale'})
    PersonalEvents.latest.emit('delta', {turn_id: 'first', delta: ' reply** <img src="https://example.org"><script>unsafe()</script>'})
  })
  expect(view().querySelector('.personal-live strong')?.textContent).toBe('live reply')
  expect(view().querySelector('img, script')).toBeNull()
  expect(view().textContent).not.toContain('stale')
  await send('Second')
  expect(write('chat')).toEqual({request_id: requestID, message: 'Second', group_id: 'a & b', active_note: 'Notes/Plan.md', selection: 'Important'})
  expect([...view().querySelectorAll('.personal-user')].map(el => el.textContent)).toEqual(['First', 'Second'])
  expect(view().querySelector('.personal-live strong')?.textContent).toBe('live reply')
  expect(view().textContent).toContain('排队 1')
  expect(view().querySelector('.personal-user-state')?.textContent).toBe('排队中')
  expect(view().querySelector('.personal-progress-turn .personal-reply-context')?.textContent).toContain('First')
  await act(async () => {
    PersonalEvents.latest.emit('message', {id: 'a1', turn_id: 'first', role: 'assistant', time: new Date().toISOString(), content: 'Finished'})
    PersonalEvents.latest.emit('state', {state: 'working', active_turn_id: 'u1', activity: '', queued_count: 0})
    PersonalEvents.latest.emit('activity', {turn_id: 'u1', activity: 'Reviewing'})
  })
  expect(view().querySelector('.personal-live')).toBeNull()
  expect(view().querySelector('.personal-steps')?.textContent).toBeTruthy()
  expect(view().textContent).not.toContain('Reviewing')
  expect(view().textContent).toContain('Finished')
  expect(view().querySelector('.personal-user-state')).toBeNull()
  expect(view().querySelector('.personal-assistant .personal-reply-context')?.textContent).toContain('First')
  expect(view().querySelector('.personal-progress-turn .personal-reply-context')?.textContent).toContain('Second')
  expect(view().textContent).not.toContain('排队')
  await change('输入消息', 'Keep typing')
  await click('停止')
  expect(write('stop')).toEqual({clear_queue: false, turn_id: 'u1'})
  expect(control('停止')).toBeUndefined()
  expect(input().value).toBe('Keep typing')
  expect(view().querySelector('.bot-tools [role=status]')?.getAttribute('data-connection')).toBe('online')
})

test('shows an optimistic user turn while awaiting acceptance and keeps later input', async () => {
  const request = globalThis.fetch
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') await pending
    return request(url, init)
  })
  await send('Pending question')
  expect(view().querySelector('.personal-user')?.textContent).toBe('Pending question')
  expect(input().readOnly).toBe(false)
  await change('输入消息', 'Follow up')
  await act(async () => finish())
  await settle()
  expect(view().querySelectorAll('.personal-user')).toHaveLength(1)
  expect(view().querySelector('.personal-steps')?.textContent).toBeTruthy()
  expect(view().textContent).not.toContain('正在匹配技能')
  expect(input().value).toBe('Follow up')
  expect((control('发送') as HTMLButtonElement).disabled).toBe(false)
  await act(async () => finishReply('Done'))
  expect(view().querySelector('.personal-steps')).toBeNull()
  expect(view().querySelector('.personal-markdown')?.textContent.trim()).toBe('Done')
})

test.each([false, true])('retains both drafts and privacy choices after a delayed failure (panel closed %s)', async closed => {
  const drafts = createPersonalDrafts()
  await act(async () => root.render(null))
  await renderPanel(undefined, undefined, drafts)
  const request = globalThis.fetch
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') await pending
    return request(url, init)
  })
  await click('移除 Notes/Plan.md')
  await send('Fail')
  await change('输入消息', 'Follow up')
  if (closed) await act(async () => root.render(null))
  await act(async () => finish())
  await settle()
  await renderPanel('Notes/Other.md', '', drafts)
  expect(input().value).toBe('Follow up')
  expect(view().querySelector('.personal-unsent')?.textContent).toContain('Fail')
  await click('切换草稿')
  expect(input().value).toBe('Fail')
  expect(view().querySelector('.personal-context')).toBeNull()
  expect(control('恢复上下文')).toBeDefined()
  await click('切换草稿')
  expect(input().value).toBe('Follow up')
  expect(view().querySelector('.personal-context')?.textContent).toContain('Other.md')
  await change('输入消息', '')
  await click('恢复草稿')
  expect(input().value).toBe('Fail')
  expect(view().querySelector('.personal-unsent')).toBeNull()
  expect(calls.filter(c => c.path === '/api/personal/chat' && c.body)).toHaveLength(1)
})

test.each([true, false])('withdraw one waiting message without interrupting the active stream (events %s)', async events => {
  await send('First')
  await send('Second')
  await send('Third')
  await act(async () => PersonalEvents.latest.emit('delta', {turn_id: 'u0', delta: 'In progress'}))
  await change('输入消息', 'Unsent draft')
  const oldFetch = window.fetch
  const ids: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!url.endsWith('/api/personal/queue/cancel')) return oldFetch(url, init)
    const {turn_id} = JSON.parse(String(init.body))
    ids.push(turn_id)
    if (events) {
      PersonalEvents.latest.emit('message', {...history.messages[1], status: 'stopped'})
      PersonalEvents.latest.emit('state', {state: 'working', active_turn_id: 'u0', activity: 'notes', queued_count: 1})
    }
    return Response.json({ok: true, turn_id, queued_count: 1})
  }))
  await click('撤回排队消息「Second」')
  expect(ids).toEqual(['u1'])
  expect(write('stop')).toBeUndefined()
  expect(view().querySelector('.personal-live')?.textContent).toContain('In progress')
  expect(view().querySelector('.bot-tools [role=status]')?.textContent).toContain('排队 1')
  expect(control('撤回排队消息「Third」')).toBeDefined()
  expect(control('撤回排队消息「Second」')).toBeUndefined()
  expect(input().value).toBe('Unsent draft')
})

test('withdrawal arriving after promotion never stops the running turn', async () => {
  await send('First')
  await send('Second')
  const oldFetch = window.fetch
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!url.endsWith('/api/personal/queue/cancel')) return oldFetch(url, init)
    history = {...history, active_turn_id: 'u1', queued_count: 0, streaming_text: 'Second started',
      messages: history.messages.map(m => ({...m, status: m.id === 'u1' ? 'running' : 'done'}))}
    return Response.json({error: 'Already running'}, {status: 409})
  }))
  await click('撤回排队消息「Second」')
  expect(write('stop')).toBeUndefined()
  expect(view().querySelector('.personal-live')?.textContent).toContain('Second started')
  expect(view().querySelector('.personal-queue')).toBeNull()
  expect(control('停止')).toBeDefined()
})

test('a stale stop refreshes the queue without stopping the next turn or losing a draft', async () => {
  await send('First')
  await send('Second')
  await change('输入消息', 'Draft')
  const previous = window.fetch
  const stops: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!url.endsWith('/api/personal/stop')) return previous(url, init)
    stops.push(JSON.parse(String(init.body)))
    history = {...history, active_turn_id: 'u1', queued_count: 0, streaming_text: 'Answering second',
      messages: history.messages.map(m => ({...m, status: m.id === 'u1' ? 'running' : 'done'}))}
    return Response.json({error: 'Turn changed'}, {status: 409})
  }))
  await click('停止')
  expect(stops).toEqual([{turn_id: 'u0', clear_queue: false}])
  expect(view().querySelector('[role=alert]')?.textContent).toContain('原来的回复已结束')
  expect(view().querySelector('.personal-live')?.textContent).toContain('Answering second')
  expect(control('停止')).toBeDefined()
  expect(input().value).toBe('Draft')
  await click('发送')
  expect(view().querySelector('[role=alert]')).toBeNull()
})

test('recovers through history during a disconnect and resumes from the next SSE snapshot', async () => {
  history = {...history, state: 'working', active_turn_id: 'live', streaming_text: 'On disk',
    messages: [{id: 'live', content: 'Question', role: 'user', time: new Date().toISOString()}]}
  await act(async () => { PersonalEvents.latest.onerror?.() })
  await settle()
  expect(view().querySelector('.personal-live')?.textContent.trim()).toBe('On disk')
  expect(view().querySelector('.bot-tools [role=status]')?.textContent).toBe('定时刷新')
  await act(async () => {
    PersonalEvents.latest.emit('snapshot', {...history, streaming_text: 'Reconnected'})
    PersonalEvents.latest.emit('delta', {turn_id: 'live', delta: ' again'})
  })
  expect(view().querySelector('.personal-live')?.textContent.trim()).toBe('Reconnected again')
  expect(view().querySelectorAll('.personal-user')).toHaveLength(1)
  expect(view().querySelector('.bot-tools [role=status]')?.getAttribute('data-working')).toBe('true')
  expect(view().querySelector('.bot-tools [role=status]')?.textContent).toBe('处理中…')
})

test('does not offer to resend a message already acknowledged over the live stream', async () => {
  const request = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = await request(url, init)
    if (init.method === 'POST') throw new TypeError('Connection dropped after acceptance')
    return response
  })
  await send('Delivered')
  expect(input().value).toBe('')
  expect(view().querySelector('.personal-unsent, .personal-problem')).toBeNull()
  expect(view().querySelectorAll('.personal-user')).toHaveLength(1)
  expect(view().querySelector('.personal-user')?.textContent).toBe('Delivered')
})

test.each(['', 'box/other'])('another device sending identical text cannot acknowledge this draft (recipient %s)', async agent => {
  const request = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method !== 'POST') return request(url, init)
    PersonalEvents.latest.emit('message', {role: 'user', content: 'Same', id: 'other', request_id: 'a'.repeat(32), agent_id: agent, status: 'running', time: new Date().toISOString()})
    throw new TypeError('Network lost')
  })
  await send('Same')
  expect(input().value).toBe('Same')
  expect(view().querySelector('.personal-problem')).not.toBeNull()
})

test.each(['snapshot', 'history'])('recovers an accepted message from %s when the response was lost', async mode => {
  const request = globalThis.fetch
  let posts = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method !== 'POST') return request(url, init)
    posts++
    const body = JSON.parse(String(init.body))
    history.messages.push({id: 'accepted', request_id: body.request_id, content: body.message, role: 'user', time: new Date().toISOString(), status: 'running'})
    history.state = 'working'
    history.active_turn_id = 'accepted'
    if (mode === 'snapshot') PersonalEvents.latest.emit('snapshot', history)
    throw new TypeError('HTTP response lost')
  })
  await send('Already delivered')
  expect(input().value).toBe('')
  expect(view().querySelector('.personal-unsent, .personal-problem')).toBeNull()
  expect(view().querySelectorAll('.personal-user')).toHaveLength(1)
  expect(view().querySelector('.personal-user')?.textContent).toBe('Already delivered')
  expect(posts).toBe(1)
})

test('only an unchanged explicit retry reuses its submission ID', async () => {
  const request = globalThis.fetch
  const attempts: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method !== 'POST') return request(url, init)
    attempts.push(JSON.parse(String(init.body)).request_id)
    if (attempts.length <= 3) throw new TypeError('Offline')
    return request(url, init)
  })
  await send('Same text')
  expect(input().value).toBe('Same text')
  expect(attempts).toHaveLength(1)
  await click('发送')
  expect(attempts[1]).toBe(attempts[0])
  await click('移除 Notes/Plan.md')
  await click('发送')
  expect(attempts[2]).not.toBe(attempts[1])
  await send('Edited')
  expect(attempts[3]).not.toBe(attempts[2])
  await send('Edited')
  expect(attempts[4]).not.toBe(attempts[3])
  expect(attempts).toHaveLength(5)
  for (const id of attempts) expect(id).toEqual(requestID)
})

test('accepts a follow-up when the first 202 arrives after its SSE events', async () => {
  const request = globalThis.fetch
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = await request(url, init)
    if (String(init.body).includes('First')) await delayed
    return response
  })
  await send('First')
  await send('Second')
  expect(write('chat')?.message).toBe('Second')
  await act(async () => release())
  await settle()
  expect(view().querySelectorAll('.personal-user')).toHaveLength(2)
  expect(view().textContent).toContain('排队 1')
  expect(view().querySelector('.personal-user-state')?.textContent).toBe('排队中')
  expect(view().querySelector('.personal-progress-turn .personal-reply-context')?.textContent).toContain('First')
})

test('refreshes an open memory dialog after a background draft arrives', async () => {
  await send('Review')
  await click('记忆与设置')
  const loads = () => calls.filter(c => c.path.startsWith('/api/personal/context')).length
  const count = loads()
  expect(view().textContent).not.toContain('New draft')
  await act(async () => finishReply('Ready', true))
  await settle()
  expect(loads()).toBeGreaterThan(count)
  expect(view().textContent).toContain('New draft')
  expect(calls.filter(c => c.path === '/api/personal/config')).toHaveLength(2)
  await click('关闭')
  expect(document.activeElement).toBe(input())
})

test('excludes note context for one turn, respects Shift+Enter and IME composition, then sends on Enter', async () => {
  await click('移除 Notes/Plan.md')
  expect(view().querySelector('.personal-context')).toBeNull()
  const message = 'Hello\nHow are you?'
  await change('输入消息', message)
  const enter = async (options: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true, ...options})
    await act(async () => { input().dispatchEvent(event) })
    await settle()
    return event.defaultPrevented
  }
  expect(await enter({shiftKey: true})).toBe(false)
  expect(await enter({isComposing: true})).toBe(false)
  expect(write('chat')).toBeUndefined()
  expect(await enter({})).toBe(true)
  expect(write('chat')).toEqual({request_id: requestID, message, exclude_context: true})
  expect(view().querySelector('.personal-activity')).toBeNull()
  expect(view().querySelector('.personal-user')?.textContent).toBe(message)
  expect(input().value).toBe('')
  expect(control('移除 Notes/Plan.md')).toBeDefined()
  await send('Follow-up')
  expect(write('chat')).toEqual({request_id: requestID, message: 'Follow-up', group_id: 'a & b', active_note: 'Notes/Plan.md', selection: 'Important'})
})

test('hides all attachment controls when there is no note or settings exclude the note', async () => {
  await renderPanel('', '')
  expect(view().querySelector('.personal-context, .personal-excerpt, .personal-restore')).toBeNull()
  expect(view().textContent).not.toContain('Work')
  await renderPanel()
  await click('记忆与设置')
  await expand('记忆库与隐私')
  await change('忽略路径（每行一个相对路径）', 'private/\nnotes/')
  await click('保存')
  await click('关闭')
  expect(view().querySelector('.personal-context')).toBeNull()
  expect(view().textContent).not.toContain('Plan.md')
  expect(view().textContent).not.toContain('已忽略')
  await send('Hello')
  expect(write('chat')).toEqual({request_id: requestID, message: 'Hello', exclude_context: true})
})

test('a persisted missing CLI error explains the failure and opens the right settings without resending', async () => {
  const error = 'Herdr 智能体不可用 · herdr:codex'
  await act(async () => PersonalEvents.latest.emit('message', {id: 'err', role: 'assistant',
    time: new Date().toISOString(), content: '', status: 'error', error}))
  const problem = view().querySelector('.personal-problem')!
  expect(problem.textContent).toContain('未检测到 Codex CLI')
  expect(problem.textContent).toContain('切换机器')
  expect(problem.textContent).not.toContain('herdr:codex')
  await click('查看详情')
  expect(problem.querySelector('pre')?.textContent).toBe(error)
  await click('收起详情')
  expect(problem.querySelector('pre')?.hidden).toBe(true)
  await change('输入消息', '保留草稿')
  await click('更换 CLI')
  await change('Personal Bot CLI', 'claude')
  await click('保存')
  expect(view().querySelector('.bot-recovery')).toBeNull()
  expect(input().value).toBe('保留草稿')
  expect(write('chat')).toBeUndefined()
})

test.each([
  ['bot timed out', '请求超时'],
  ['agent reply too large', '只返回摘要'],
  ['Herdr 智能体未返回内容', '核对任务是否已完成'],
  ['invalid model', '默认模型'],
  ['unexpected error output', '核对执行结果后再试'],
])('gives recovery guidance for %s without exposing the raw error or retrying', async (error, advice) => {
  await act(async () => PersonalEvents.latest.emit('message', {id: 'err', role: 'assistant',
    time: new Date().toISOString(), content: '', status: 'error', error}))
  const problem = view().querySelector('.personal-problem')!
  expect(problem.textContent).toContain(advice)
  expect(problem.textContent).not.toContain(error)
  expect(write('chat')).toBeUndefined()
})

test('warns before sending and offers online alternatives without switching or disabling host commands', async () => {
  const select = vi.fn()
  const hosts = [localBot, {id: 'work', online: true}, {id: 'offline', online: false}]
  const request = globalThis.fetch
  let installed = false
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => url.endsWith('/personal/config')
    ? Response.json({config, local_bot_clis: {codex: installed}}) : request(url, init))
  await act(async () => root.render(<QueryClientProvider client={client}>
    <MachineContext value={{host: localBot, hosts, select}}>
      <PersonalAgentPanel activeNote="" groupId="" selection="" />
    </MachineContext>
  </QueryClientProvider>))
  await settle()
  const recovery = view().querySelector('.bot-recovery')!
  expect(recovery.textContent).toContain('未检测到 Codex CLI')
  expect(recovery.textContent).toContain('PATH')
  expect(recovery.textContent).not.toContain('offline')
  expect((control('查看会话') as HTMLButtonElement).disabled).toBe(false)
  expect(select).not.toHaveBeenCalled()
  await click(recovery.querySelector<HTMLButtonElement>('[role=menuitem]')!)
  expect(select).toHaveBeenCalledExactlyOnceWith('work')
  expect(write('chat')).toBeUndefined()
  installed = true
  await click('重新检测')
  expect(view().querySelector('.bot-recovery')).toBeNull()
})

test('restores a failed message and its privacy choice while leaving setup in the dialog', async () => {
  await click('移除 Notes/Plan.md')
  await send('Fail')
  expect(view().querySelector('[role=alert]')?.textContent).toContain('发送失败')
  expect(view().querySelector('[role=alert]')?.textContent).toContain('登录所选命令行工具')
  expect(view().textContent).not.toContain('目标机器上的 CLI 未登录')
  await click('查看详情')
  expect(view().textContent).toContain('目标机器上的 CLI 未登录')
  expect(view().querySelector('article, .personal-steps, .personal-context, .personal-settings')).toBeNull()
  expect(input().value).toBe('Fail')
  await click('记忆与设置')
  expect(control('绑定已有记忆库')).toBeDefined()
})

test('localizes the empty state, composer and settings independently of the memory binding', async () => {
  setLanguage('en')
  await renderPanel()
  expect(control('Suggested prompts')).toBeDefined()
  expect(control('Enter a message').getAttribute('placeholder')).toBe('Message...')
  await click('Memory & settings')
  config.memory_root = ''
  await click('Refresh')
  expect(view().textContent).toContain('Unbound')
  await click('Close')
  expect(view().querySelector('.bot-tools [role=status]')?.getAttribute('data-connection')).toBe('online')
  expect(view().textContent).not.toContain('Unbound')
})

test('filters by trigger metadata and source, then selects a skill without sending', async () => {
  await click('记忆与设置')
  await expand('已安装技能')
  expect(view().textContent).toContain('canvas_action')
  await change('搜索技能', '/TODAY')
  expect(view().textContent).toContain('Daily briefing')
  expect(view().textContent).not.toContain('Remember')
  await change('技能来源', 'personal')
  expect(view().textContent).toContain('没有匹配的技能')
  await change('搜索技能', 'on_session_end')
  await click(view().querySelector('.personal-skills summary')!)
  expect(view().querySelector('.personal-skills details[open]')?.textContent).toContain('lifecycle on_session_end')
  await click('在对话中使用')
  expect(document.querySelector('.personal-settings')).toBeNull()
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Remember')
  expect(write('chat')).toBeUndefined()
  expect(write('run-skill')).toBeUndefined()
})

test('sends direct skill requests without model overrides', async () => {
  await runPersonalSkill({skill_id: 'capture'})
  expect(write('run-skill')).toEqual({skill_id: 'capture'})
  await runPersonalSkill({skill_id: 'brief'}, undefined, 'devbox')
  expect(write('run-skill?bot=devbox')).toEqual({skill_id: 'brief'})
})

test('initializes and binds a repo, then saves an existing path and privacy preferences', async () => {
  await click('记忆与设置')
  await expand('初始化新个人记忆库')
  await change('新目录', '/new')
  await click('初始化')
  expect(write('init')).toEqual({dir: '/new', git: true, bind: true})
  expect((control('绑定已有记忆库') as HTMLInputElement).value).toBe('/new')
  await expand('记忆库与隐私')
  await change('绑定已有记忆库', '/existing')
  expect(view().textContent).not.toContain('自动同步')
  await change('忽略路径（每行一个相对路径）', ' private/ \n\nlocal/\nsecret/')
  await click('保存')
  expect(write('config')).toEqual({memory_root: '/existing',
    ignored_paths: ['private/', 'local/', 'secret/']})
  expect(view().textContent).toContain('/existing')
})

test('initialization can skip Git and binding, and changing the binding alone preserves server defaults', async () => {
  await click('记忆与设置')
  await expand('初始化新个人记忆库')
  await change('新目录', '/standalone')
  for (const box of view().querySelectorAll<HTMLInputElement>('details[open] form input[type=checkbox]')) await click(box)
  await click('初始化')
  expect(write('init')).toEqual({dir: '/standalone', git: false, bind: false})
  await expand('记忆库与隐私')
  expect((control('绑定已有记忆库') as HTMLInputElement).value).toBe('/memory')
  await change('绑定已有记忆库', '/other')
  await click('保存')
  expect(write('config')).toEqual({memory_root: '/other'})
})

test('displays profile, pending items and Git state, and requests sync only on click', async () => {
  await getPersonalContext()
  expect(calls.at(-1)?.path).toBe('/api/personal/context')
  await click('记忆与设置')
  await expand('常驻资料')
  await expand('profile/identity.md')
  await expand('待处理草稿')
  for (const value of ['main', '1 处变更', 'profile/identity.md', 'About me', 'Old draft', 'inbox/old.md']) {
    expect(view().textContent).toContain(value)
  }
  expect(view().querySelector('time')?.dateTime).toBe('2026-03-02T12:00:00Z')
  expect(write('sync')).toBeUndefined()
  await expand('记忆库与同步')
  await click('Git 同步')
  expect(write('sync')).toEqual({root: '/memory', branch: 'main', upstream: '', change_id: 'displayed'})
  expect(view().textContent).toContain('Local commit created')
})

test('previews a pending draft and saves only the reviewed version', async () => {
  await click('记忆与设置')
  await expand('待处理草稿')
  expect(calls.some(c => c.path.startsWith('/api/personal/draft'))).toBe(false)
  await expand('Old draft')
  expect(view().querySelector('.personal-draft .personal-markdown')?.textContent).toContain('Check dates')
  expect(view().querySelector('.personal-draft img, .personal-draft script')).toBeNull()
  expect(write('review')).toBeUndefined()
  await click('存为事实')
  expect(write('review')).toEqual({path: 'inbox/old.md', version: 'preview1', action: 'fact'})
  expect(view().textContent).toContain('已保存到 memory/facts/old.md')
  expect(view().textContent).not.toContain('Old draft')
  expect(write('sync')).toBeUndefined()
})

test('shows host-supplied sources and allows opting out without an active note', async () => {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PersonalAgentPanel vaultRoot="/work/Research" activeNote="" groupId="" selection="" close={close} />
  </QueryClientProvider>))
  await settle()
  expect(view().querySelector('.personal-context')?.textContent).toContain('Research')
  await send('我的任务')
  expect(write('chat')).toEqual({root: '/work/Research', request_id: requestID, message: '我的任务', vault_only: true})
  await act(async () => PersonalEvents.latest.emit('message', {id: 'a', role: 'assistant', time: new Date().toISOString(),
    content: 'Hello', triggered_skills: [{id: 'wuwei-skill', source: 'builtin'}],
    sources: [{kind: 'vault', path: 'Tasks/Plan.md'}, {kind: 'memory', path: 'memory/decisions/design.md'}]}))
  await expand('查看来源（2）')
  expect(view().textContent).toContain('Tasks/Plan.md')
  expect(view().textContent).toContain('memory/decisions/design.md')
  await click('移除 Research')
  await send('Skip lookup')
  expect(write('chat')).toEqual({root: '/work/Research', request_id: requestID, message: 'Skip lookup', exclude_context: true})
})

test('renders task and agent cards, live steps and checklists, and opens a task note', async () => {
  const openNote = vi.fn()
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PersonalAgentPanel activeNote="" groupId="" selection="" close={close} openNote={openNote} />
  </QueryClientProvider>))
  await settle()
  // Reopening mid-turn: the state carries every phase entered so far.
  await act(async () => PersonalEvents.latest.emit('state', {state: 'working', active_turn_id: 'u1', activity: 'notes', phases: ['thinking', 'notes'], queued_count: 0}))
  await act(async () => PersonalEvents.latest.emit('activity', {turn_id: 'u1', activity: 'memory'}))
  const steps = [...view().querySelectorAll('.personal-steps li')]
  expect(steps.map(li => [li.textContent, li.getAttribute('data-state')])).toEqual([['分析请求', 'done'], ['检索笔记', 'done'], ['检索记忆', 'active']])
  await act(async () => {
    PersonalEvents.latest.emit('message', {id: 'a', turn_id: 'u1', role: 'assistant', time: new Date().toISOString(), status: 'done',
      content: '- [x] shipped\n- [ ] review',
      tasks: [{path: 'tasks/ship.md', title: 'Ship', status: 'todo'}, {path: 'tasks/build.md', title: 'Build', status: 'in_progress'}],
      agents: [{id: 'devbox/t8', provider: 'codex', machine: 'devbox', state: 'working', title: 'Run tests', progress: 40, group_id: 'g', group_name: 'Review'}]})
    PersonalEvents.latest.emit('state', {state: 'idle', active_turn_id: '', activity: '', queued_count: 0})
  })
  expect(view().querySelector('.personal-steps')).toBeNull()
  const groups = [...view().querySelectorAll('.personal-card-group h4')].map(h => h.textContent)
  expect(groups).toEqual(['进行中1', '待办1'])
  expect(view().querySelector('.personal-agent')).toBeNull()
  await click(view().querySelector<HTMLElement>('.session-disclosure')!)
  await settle()
  // The saved snapshot said working. The live refresh reports the finished turn.
  expect(calls.some(c => c.path === '/api/personal/agents?id=devbox%2Ft8&links=1')).toBe(true)
  expect(view().querySelector('.personal-agent')?.getAttribute('data-tone')).toBe('done')
  expect(view().querySelector('.personal-agent')?.textContent).toContain('Run tests')
  expect(view().querySelector('.personal-address')).toBeNull()
  expect(view().querySelector('[role=progressbar]')).toBeNull()
  expect(view().querySelectorAll('.personal-markdown input[type=checkbox]')).toHaveLength(2)
  await click(view().querySelector<HTMLElement>('button[title="打开 tasks/ship.md"]')!)
  expect(openNote).toHaveBeenCalledWith('tasks/ship.md')
})

test('Herdr tool output is one line and a truncated snapshot defers the complete roster until expansion', async () => {
  const time = new Date().toISOString()
  const path = '/api/personal/agents?herdr=1&links=1&bot=local'
  const id = '0d09a8b1-3884-4b57-9f19-123456789abc'
  const agents = [{id, title: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', machine:'local', state:'working', herdr:true}]
  const content = '**local** · Herdr 有 43 个会话，1 个工作中。优先显示前 12 个会话。'
  await act(async () => PersonalEvents.latest.emit('message', {id:'summary', role:'assistant', time, status:'done', content, agents,
    tools: [{name: 'workspace.query', started_ms: 100, completed_ms: 220, state:'completed'}]}))
  const group = view().querySelector<HTMLElement>('.personal-assistant')!
  const button = group.querySelector<HTMLButtonElement>('.session-disclosure')!
  expect(group.textContent).toBe('工具调用 · Herdr (1 工作中 / 43 会话)›')
  expect(group.querySelector('ul, footer, .personal-markdown, .personal-agent')).toBeNull()
  expect(calls.some(c => c.path === path)).toBe(false)
  await click(button)
  await settle()
  expect(calls.some(c => c.path === path)).toBe(true)
  expect(group.textContent).toContain('界面回归')
  expect(group.textContent).not.toContain(id)
  await click(button)
  expect(group.querySelector('ul')).toBeNull()
})

test('past topics and direct receipts do not poll old agent cards', async () => {
  const time = new Date().toISOString()
  const report = {role: 'assistant', time, host_snapshot: true, content: 'Status',
    agents: [{id: 't8', provider: 'codex', machine: 'local', herdr: true, state: 'working'}]}
  const messages = [
    {...report, id: 'old'},
    {id: 'topic', role: 'user', status: 'topic', time, content: ''},
    {id: 'task', role: 'user', time, content: '查看状态', agent_id: 't8'},
    {...report, id: 'answer', turn_id: 'task'},
  ]
  await act(async () => PersonalEvents.latest.emit('snapshot', {...history, messages}))
  await settle()
  expect(view().querySelectorAll('.session-disclosure')).toHaveLength(2)
  expect(view().querySelector('.personal-agent')).toBeNull()
  expect(view().querySelector('.personal-assistant footer')?.textContent).not.toContain('analysis-1')
  expect(calls.some(c => c.path.startsWith('/api/personal/agents?id='))).toBe(false)
  expect(calls.some(c => c.path.startsWith('/api/personal/execution?id=t8'))).toBe(true)
})

test('distinguishes no results, a skipped search and incomplete results', async () => {
  const labels = {empty: '未找到相关记录。', disabled: '这次没查笔记和记忆。', limited: '这次只查到部分资料，可能有遗漏。'}
  for (const [status, label] of Object.entries(labels)) {
    await act(async () => PersonalEvents.latest.emit('message', {id: status, role: 'assistant', time: new Date().toISOString(),
      content: 'OK', lookup_status: status, triggered_skills: [{id: 'wuwei-skill', source: 'builtin'}]}))
    expect([...view().querySelectorAll('.personal-evidence p')].at(-1)?.textContent).toContain(label)
  }
})

test('the personal command has an unambiguous chord on Mac and Windows', () => {
  const chord = resolveShortcut('agent.personal', {})
  expect(findShortcutConflicts(chord, 'agent.personal', {})).toEqual([])
  for (const mac of [true, false]) expect(matchesCombo({
    code: 'KeyY', metaKey: mac, ctrlKey: !mac, shiftKey: true, altKey: false,
  }, chord, mac ? 'darwin' : 'windows')).toBe(true)
})

test('the global button captures the active note selection and the shortcut toggles the workspace', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), {matches: false}))
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.doMock('../src/GlobalCanvas', () => ({default: ({personalLauncher}: {personalLauncher: React.ReactNode}) =>
    <><article className="walk-card" data-note-path="Plan.md"><div className="card-body-scroll">Plan excerpt</div></article>
      <div className="canvas-toolbar">{personalLauncher}</div></>}))
  const {default: App} = await import('../src/App')
  const {useView} = await import('../src/store')
  useView.setState({mode: 'canvas', canvasDrawer: false, sidebar: null})
  const fetchPanel = globalThis.fetch
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
    const path = new URL(url).pathname
    if (path.startsWith('/api/personal/')) return fetchPanel(url, options)
    const responses: Record<string, unknown> = {
      '/api/mcp/status': {available: true, port: 4317, clients: []},
      '/api/status': {root: '/work', name: 'Work', vectors: {}, revision: 1},
      '/api/graph': {nodes: [{title: 'Plan', path: 'Plan.md'}], edges: []},
      '/api/canvas/workspace': {aliases: {}, folders: [], tags: [], schema: '', views: [], relations: []},
      '/api/workspace/actions': [], '/api/agent/herdr/inbox': [], '/api/agent/providers': [],
    }
    return Promise.resolve(Response.json(responses[path] ?? {}))
  })
  sessionStorage.setItem('wuwei.walk.v1./work', JSON.stringify({
    items: [{path: 'Plan.md', x: 0, y: 0, w: 520, h: 420}], hops: [], history: ['Plan.md'], index: 0,
  }))
  await act(async () => root.render(<QueryClientProvider client={client}><App /></QueryClientProvider>))
  await settle()
  window.getSelection()!.selectAllChildren(document.querySelector('.card-body-scroll')!)
  const assistantBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.workspace-heading button')).find(b => b.textContent?.includes('助手'))!
  await click(assistantBtn)
  expect(view().querySelector('.personal-excerpt')?.getAttribute('title')).toBe('Plan excerpt')
  await change('输入消息', 'Summarize this excerpt')
  await click('发送')
  expect(write('chat')).toEqual({root: '/work', request_id: requestID, message: 'Summarize this excerpt', group_id: 'default', active_note: 'Plan.md', selection: 'Plan excerpt'})
  const toggle = () => act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', {code: 'KeyY', shiftKey: true, ctrlKey: true}))
  })
  const previous = PersonalEvents.latest
  await change('输入消息', 'Unsent draft')
  await toggle()
  expect(previous.closed).toBe(true)
  expect(document.querySelector('.personal-panel')).toBeNull()
  await toggle()
  expect(document.querySelector('.personal-panel')).not.toBeNull()
  await settle()
  expect(input().value).toBe('Unsent draft')
  expect(view().textContent).toContain('Summarize this excerpt')
})

function CanvasTest({vault, group, open = true}: {vault: string; group: string; open?: boolean}) {
  const walk = useWalk(vault)
  const canvas = usePersonalCanvas({...walk, group: {...walk.group, id: group}}, [])
  return <PersonalCanvas value={canvas}>
    <div className="walk-plane">{canvas.layer}</div>
    {open && <PersonalAgentPanel activeNote="" selection="" groupId={group} vaultRoot={vault} close={close} />}
  </PersonalCanvas>
}

async function renderCanvas(vault: string, group: string, open = true) {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <CanvasTest vault={vault} group={group} open={open} />
  </QueryClientProvider>))
  await settle()
}

test('a reply becomes one sanitized card, survives closing the panel and is never saved in the workspace', async () => {
  await renderCanvas('/canvas-test', 'one')
  await act(async () => finishReply(markdown))
  await click('放到画布')
  const cards = () => document.querySelectorAll('.walk-plane .personal-reply')
  expect(cards()).toHaveLength(1)
  expect(cards()[0].querySelector('strong')?.textContent).toBe('Check dates')
  expect(cards()[0].querySelector('img,script')).toBeNull()
  await click('在画布上定位')
  expect(cards()).toHaveLength(1)
  await renderCanvas('/canvas-test', 'one', false)
  expect(cards()).toHaveLength(1)
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('Check dates')
  await renderCanvas('/canvas-test', 'two')
  expect(cards()).toHaveLength(0)
  await renderCanvas('/canvas-test', 'one')
  expect(cards()).toHaveLength(1)
  await click('关闭卡片')
  expect(cards()).toHaveLength(0)
  expect(control('放到画布')).toBeDefined()
})

test('a Herdr session reply keeps its session cards on the canvas and short replies stay compact', async () => {
  await renderCanvas('/canvas-test', 'one')
  await act(async () => {
    PersonalEvents.latest.emit('message', {
      id: 'herdr-summary', role: 'assistant', time: new Date().toISOString(), status: 'done',
      content: 'Herdr 有 1 个会话。',
      agents: [{id: 'mac/t1', name: 't1', state: 'working', kind: 'codex', machine: 'mac', herdr: true, created_ms: 1}],
    })
  })
  const disclosure = view().querySelector<HTMLElement>('.session-disclosure')!
  expect(disclosure.getAttribute('aria-expanded')).toBe('false')
  await click(disclosure)
  await click('放到画布')
  const card = document.querySelector<HTMLElement>('.walk-plane .personal-reply')!
  expect(card.textContent).toContain('1 工作中 / 1 会话')
  expect(card.querySelector('.personal-agent')).toBeNull()
  await click(card.querySelector<HTMLElement>('.session-disclosure')!)
  expect(card.textContent).toContain('t1')
  expect(parseFloat(card.style.height)).toBeGreaterThan(144)
  await click('关闭卡片')
  await act(async () => finishReply('Short answer.'))
  const pinButtons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.getAttribute('aria-label') === '放到画布' || b.textContent?.trim() === '放到画布')
  await act(async () => { pinButtons.at(-1)!.click() })
  const shortCard = document.querySelector<HTMLElement>('.walk-plane .personal-reply')!
  expect(shortCard.textContent).toContain('Short answer.')
  expect(parseFloat(shortCard.style.height)).toBe(144)
})

test('clearing the timeline or switching vaults discards temporary replies', async () => {
  await renderCanvas('/canvas-test', 'one')
  await act(async () => finishReply('First reply'))
  await click('放到画布')
  await act(async () => PersonalEvents.latest.emit('cleared', {}))
  expect(document.querySelector('.personal-reply')).toBeNull()
  await act(async () => finishReply('Second reply'))
  await click('放到画布')
  expect(document.querySelector('.personal-reply')).not.toBeNull()
  await renderCanvas('/different', 'one')
  expect(document.querySelector('.personal-reply')).toBeNull()
  await renderCanvas('/canvas-test', 'one')
  expect(document.querySelector('.personal-reply')).toBeNull()
})

test('reviews a versioned draft from chat, keeping the preview out of sent text', async () => {
  await click('对话建议')
  await click('有哪些待处理草稿')
  expect(write('chat')?.message).toBe('有哪些待处理草稿')
  expect(calls.some(c => c.path.startsWith('/api/personal/draft?'))).toBe(false)
  await act(async () => {
    PersonalEvents.latest.emit('message', {id: 'list', role: 'assistant', time: new Date().toISOString(),
      content: '有 1 条待处理草稿。', draft_list: true, drafts: [{path: 'inbox/old.md', version: 'preview1'}]})
    PersonalEvents.latest.emit('state', {state: 'idle', active_turn_id: '', activity: '', queued_count: 0})
  })
  await settle()
  expect(view().querySelector('.personal-review strong')?.textContent).toBe('Check dates')
  expect(view().querySelector('.personal-review img, .personal-review script, .personal-settings')).toBeNull()
  expect(view().querySelector('.personal-review-actions')).toBeNull()
  await click('处理第 1 条草稿')
  await click('存为决定')
  expect(write('chat')).toEqual({request_id: requestID, message: '第 1 条存为决定', review_for: 'list', group_id: 'a & b', active_note: 'Notes/Plan.md', selection: 'Important'})
  expect(write('review')).toBeUndefined()
  await act(async () => PersonalEvents.latest.emit('message', {id: 'receipt', role: 'assistant', time: new Date().toISOString(),
    content: '第 1 条已存为决定。', review: {for: 'list', index: 1, action: 'decision'}}))
  expect(view().querySelector('.personal-outcome')?.textContent).toBe('已存为决定')
  expect(view().querySelector('.personal-review-actions')).toBeNull()
})

test('rejects a changed preview and expires the old list on a new topic', async () => {
  await send('/memory')
  expect(write('chat')?.message).toBe('/memory')
  const stamp = new Date().toISOString()
  await act(async () => PersonalEvents.latest.emit('message', {id: 'batch', role: 'assistant', time: stamp,
    content: 'Pending', draft_list: true, drafts: [{path: 'inbox/old.md', version: 'older'}]}))
  await settle()
  expect(view().querySelector('.personal-review')?.textContent).toContain('草稿已变化')
  expect(view().querySelector('.personal-review-menu, .personal-review strong')).toBeNull()
  await act(async () => PersonalEvents.latest.emit('message', {id: 'topic', role: 'user', status: 'topic', content: '', time: stamp}))
  expect(view().querySelector('.personal-review')).toBeNull()
})

test('uses workspace skill starters without executing skill-provided commands on click', async () => {
  await act(async () => client.setQueryData(['personal', 'skills', undefined, config.memory_root, config.ignored_paths],
    {skills: [{...skills[0], collaboration: {mode: 'workspace', starters: ['/dispatch custom example']}}]}))
  await settle()
  await click('对话建议')
  await click('/dispatch custom example')
  expect(input().value).toBe('/dispatch custom example')
  expect(write('chat')).toBeUndefined()
  await click('记忆与设置')
  expect(view().textContent).not.toContain('形象与性格')
  await click('关闭')
  expect(input().value).toBe('/dispatch custom example')
})

test('shows neutral phases and hides legacy avatar cues, skill labels and provider details', async () => {
  await send('First')
  expect(view().querySelector('.bot-tools [role=status]')?.textContent).toBe('处理中…')
  const phase = (activity: string) => act(async () =>
    PersonalEvents.latest.emit('activity', {turn_id: history.active_turn_id, activity}))
  await phase('private/meeting/SKILL.md')
  expect(view().textContent).not.toContain('private/meeting')
  await phase('notes')
  expect(view().querySelector('.personal-steps')?.textContent).toContain('检索笔记')
  await phase('正在查找长期记忆…')
  expect(view().textContent).not.toContain('正在查找')
  await act(async () => {
    PersonalEvents.latest.emit('message', {id: 'a', role: 'assistant', time: new Date().toISOString(), content: '好呀',
      expression: 'happy', triggered_skills: [{id: 'daily-briefing', reason: 'secret reason', source: 'builtin'}]})
    PersonalEvents.latest.emit('state', {state: 'idle', active_turn_id: '', activity: '', queued_count: 0})
  })
  expect(view().querySelector('.aw-portrait, .personal-companion')).toBeNull()
  expect(view().querySelector('.bot-tools [role=status]')?.textContent).toBe('')
  expect(view().textContent).not.toMatch(/daily-briefing|secret reason|builtin/)
  expect(view().querySelector('.personal-activity')).toBeNull()
  await act(async () => PersonalEvents.latest.emit('message', {id: 'err', role: 'assistant',
    time: new Date().toISOString(), content: '', status: 'error', error: 'private/provider unavailable'}))
  expect(view().querySelector('[role=alert]')?.textContent).toContain('没能回复')
  expect(view().textContent).not.toContain('private/provider')
  await click('查看详情')
  expect(view().textContent).toContain('private/provider')
})

test('text only keeps the wait message and hides implementation details in English', async () => {
  setLanguage('en')
  config.companion = {avatar: 'none', tone: 'direct'}
  await act(async () => { await client.invalidateQueries({queryKey: ['personal', 'config']}) })
  await settle()
  expect(view().querySelector('.aw-portrait, .agent-avatar')).toBeNull()
  await change('Enter a message', 'First')
  await click('Send')
  expect(view().querySelector('.personal-steps')?.textContent).toBe('Processing')
  expect(view().textContent).not.toMatch(/Matching skills|正在匹配/)
})

async function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...options})
  await act(async () => { input().dispatchEvent(event) })
  await settle()
  return event.defaultPrevented
}

class Dictation {
  static latest: Dictation
  lang = ''
  onstart!: () => void
  onend!: () => void
  onerror!: (event: {error: string}) => void
  onresult!: (event: {results: {transcript: string}[][]}) => void
  start() { Dictation.latest = this; this.onstart() }
  stop = vi.fn()
  abort = vi.fn(() => this.onerror({error: 'aborted'}))
  say(...parts: string[]) { this.onresult({results: parts.map(transcript => [{transcript}])}) }
}

test('Chinese dictation revises provisional punctuation in place and keeps the draft editable', async () => {
  vi.stubGlobal('SpeechRecognition', Dictation)
  await click('语音输入')
  const mic = Dictation.latest
  const phrase = (transcript: string, isFinal: boolean) => Object.assign([{transcript}], {isFinal})
  const first = phrase('先看看今天的任务', true)
  await act(async () => mic.onresult({results: [first]}))
  expect(input().value).toBe('先看看今天的任务。')
  await act(async () => mic.onresult({results: [first, phrase('然后更新', false)]}))
  expect(input().value).toBe('先看看今天的任务，然后更新')
  await act(async () => { mic.say('先看看今天的任务然后更新笔记可以吗'); mic.onend() })
  expect(input().value).toBe('先看看今天的任务，然后更新笔记可以吗？')
  expect(input().selectionStart).toBe(input().value.length)
  expect(input().readOnly).toBe(false)
  expect(write('chat')).toBeUndefined()
})

test('voice input previews revisions at the selection and sends only the edited text', async () => {
  vi.stubGlobal('webkitSpeechRecognition', Dictation)
  await change('输入消息', '帮我检查一下')
  input().setSelectionRange(2, 4)
  await click('语音输入')
  const mic = Dictation.latest
  expect(mic).toMatchObject({lang: 'zh-CN', continuous: true, interimResults: true})
  expect(view().textContent).toContain('正在听写…')
  expect(view().querySelector('.agent-avatar')).toBeNull()
  await act(async () => mic.say('跟尽'))
  expect(input().value).toBe('帮我跟尽一下')
  await act(async () => mic.say('跟进', '安卓'))
  expect(input().value).toBe('帮我跟进安卓一下')
  expect(await press('Enter')).toBe(true)
  expect(mic.stop).toHaveBeenCalledOnce()
  await act(async () => { mic.say('跟进', '回归'); mic.onend() })
  expect(input().value).toBe('帮我跟进回归一下')
  expect(input().selectionStart).toBe(6)
  expect(input().readOnly).toBe(false)
  expect(write('chat')).toBeUndefined()
  await send('帮我跟进一下安卓回归')
  expect(write('chat')).toEqual({request_id: requestID, message: '帮我跟进一下安卓回归', group_id: 'a & b', active_note: 'Notes/Plan.md', selection: 'Important'})
})

test('cancellation restores the draft and ignores stale results, even across sessions', async () => {
  vi.stubGlobal('SpeechRecognition', Dictation)
  await change('输入消息', '原稿')
  input().select()
  await click('语音输入')
  const first = Dictation.latest
  await act(async () => first.say('/clear'))
  expect(input().value).toBe('/clear')
  expect(view().querySelector('[role=listbox]')).toBeNull()
  expect(await press('Escape')).toBe(true)
  expect(first.abort).toHaveBeenCalledOnce()
  expect(input().value).toBe('原稿')
  expect([input().selectionStart, input().selectionEnd]).toEqual([0, 2])
  expect(close).not.toHaveBeenCalled()
  await click('语音输入')
  const second = Dictation.latest
  await act(async () => { second.say('新的'); first.say('旧的'); first.onend() })
  expect(input().value).toBe('新的')
  await click('完成听写')
  expect(second.stop).toHaveBeenCalledOnce()
  await act(async () => second.onend())
  expect(input().value).toBe('新的')
  expect(write('chat')).toBeUndefined()
  await click('语音输入')
  await act(async () => root.render(null))
  expect(Dictation.latest.abort).toHaveBeenCalledOnce()
})

test('voice input handles missing recognition, denied permission and a silent mic', async () => {
  await change('输入消息', '还在写')
  await click('语音输入')
  expect(view().textContent).toContain('系统听写')
  vi.stubGlobal('SpeechRecognition', Dictation)
  await click('语音输入')
  await act(async () => Dictation.latest.onerror({error: 'not-allowed'}))
  expect(view().textContent).toContain('请允许浏览器使用麦克风')
  await click('语音输入')
  await act(async () => Dictation.latest.onend())
  expect(view().textContent).toContain('没听清')
  expect(input().value).toBe('还在写')
  expect(document.activeElement).toBe(input())
  expect(write('chat')).toBeUndefined()
})

test('English dictation separates adjacent words and finishes when the tab is hidden', async () => {
  vi.stubGlobal('SpeechRecognition', Dictation)
  setLanguage('en')
  await renderPanel()
  const field = control('Enter a message') as HTMLTextAreaElement
  await change('Enter a message', 'Check today')
  field.setSelectionRange(5, 6)
  await click('Voice input')
  const mic = Dictation.latest
  expect(mic.lang).toBe('en-US')
  await act(async () => mic.say('the', 'build', ' logs'))
  expect(field.value).toBe('Check the build logs today')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(mic.stop).toHaveBeenCalledOnce()
    await act(async () => mic.onend())
    expect(field.readOnly).toBe(false)
    expect(write('chat')).toBeUndefined()
  } finally { hidden.mockRestore() }
})

test('the slash menu supports keyboard completion, IME and custom triggers without auto-sending', async () => {
  await click('对话指令')
  const menu = () => view().querySelector('[role=listbox]')
  expect(menu()?.textContent).toContain('/today')
  expect(menu()?.textContent).not.toContain('schedule')
  expect(input().getAttribute('aria-activedescendant')).toBe(menu()?.querySelector('[aria-selected=true]')?.id)
  expect(await press('ArrowDown')).toBe(true)
  expect(await press('Tab')).toBe(true)
  expect(input().value).toBe('/new')
  expect(write('topic')).toBeUndefined()
  await change('输入消息', '/to')
  expect(await press('Escape')).toBe(true)
  expect(close).not.toHaveBeenCalled()
  expect(menu()).toBeNull()
  expect(input().value).toBe('/to')
  await change('输入消息', '／toD')
  expect(await press('Enter', {isComposing: true})).toBe(false)
  expect(await press('Enter')).toBe(true)
  expect(input().value).toBe('/today ')
  expect(write('chat')).toBeUndefined()
  await change('输入消息', '/TODAY 项目计划')
  await press('Enter')
  expect(write('chat')?.message).toBe('/today 项目计划')
  await send('/stop')
  expect(write('stop')).toEqual({clear_queue: false, turn_id: 'u0'})
  expect(write('chat')?.message).toBe('/today 项目计划')
})

test('searches by purpose, preserves a draft and includes the chosen skill only on that turn', async () => {
  await change('输入消息', '原来的文字')
  await click('选择技能')
  await change('搜索技能', 'fact')
  const options = view().querySelectorAll<HTMLElement>('.personal-skill-menu [role=option]')
  expect(options).toHaveLength(1)
  expect(options[0].textContent).toContain('Remember')
  await click(options[0])
  expect(input().value).toBe('原来的文字')
  expect(document.activeElement).toBe(input())
  expect(write('chat')).toBeUndefined()
  await click('发送')
  expect(write('chat')).toMatchObject({message: '原来的文字', skill_id: 'capture', selection: 'Important', active_note: 'Notes/Plan.md'})
  expect(view().querySelector('.personal-pin')).toBeNull()
  const tag = view().querySelector<HTMLElement>('.personal-used-skill')!
  expect(tag.textContent).toBe('Remember')
  await act(async () => finishReply('ok'))
  await send('next turn')
  expect(write('chat')).not.toHaveProperty('skill_id')
  await click(tag)
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Remember')
  await click('更换技能')
  await click(view().querySelector<HTMLElement>('.personal-skill-menu [role=option]')!)
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Daily briefing')
  await click('移除技能')
  expect(view().querySelector('.personal-pin')).toBeNull()
  expect(write('run-skill')).toBeUndefined()
})

test('skill completion handles IME, keyboard navigation, escape and backspace', async () => {
  await change('输入消息', '$')
  expect(view().querySelectorAll('.personal-skill-menu [role=option]')).toHaveLength(2)
  expect(await press('Enter', {isComposing: true})).toBe(false)
  expect(await press('ArrowDown')).toBe(true)
  expect(input().getAttribute('aria-activedescendant')).toBe(view().querySelector('[aria-selected=true]')?.id)
  expect(await press('Tab')).toBe(true)
  expect(input().value).toBe('')
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Remember')
  expect(await press('Backspace')).toBe(true)
  expect(view().querySelector('.personal-pin')).toBeNull()
  await change('输入消息', '＄cap')
  expect(await press('Escape')).toBe(true)
  expect(close).not.toHaveBeenCalled()
  expect(input().value).toBe('＄cap')
  expect(view().querySelector('.personal-skill-menu')).toBeNull()
  await change('输入消息', '$cap')
  await press('Enter')
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Remember')
  expect(write('chat')).toBeUndefined()
})

test('returning to the draft dismisses skill search and leaves prices alone', async () => {
  await change('输入消息', '先写一段')
  await click('选择技能')
  await act(async () => input().focus())
  expect(view().querySelector('.personal-skill-menu')).toBeNull()
  expect(input().value).toBe('先写一段')
  await change('输入消息', '$25.50')
  expect(view().querySelector('.personal-skill-menu')).toBeNull()
  await press('Enter')
  expect(write('chat')?.message).toBe('$25.50')
  expect(write('chat')).not.toHaveProperty('skill_id')
})

test('accepts a complete skill invocation and keeps a failed selection editable', async () => {
  await send('/skill')
  await change('搜索技能', '/today')
  await click(view().querySelector<HTMLElement>('.personal-skill-menu [role=option]')!)
  await send('Fail')
  expect(input().value).toBe('Fail')
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Daily briefing')
  await click('移除技能')
  await send('＄capture 第一行\n第二行')
  expect(write('chat')).toMatchObject({skill_id: 'capture', message: '第一行\n第二行'})
  await send('/skill brief agenda')
  expect(write('chat')).toMatchObject({skill_id: 'brief', message: 'agenda'})
})

test('refreshes and presents the current skill catalog in chat without auto-sending', async () => {
  const fetches = () => calls.filter(c => c.path === '/api/personal/skills').length
  const before = fetches()
  await send('/skills')
  expect(write('chat')?.message).toBe('/skills')
  await act(async () => {
    const item: PersonalChatMessage = {id: 'a1', role: 'assistant', content: '可用技能', time: new Date().toISOString(), status: 'done', skill_list: true}
    PersonalEvents.latest.emit('message', item)
  })
  await settle()
  expect(fetches()).toBe(before + 1)
  const item = view().querySelector<HTMLElement>('.personal-skill-list .personal-skill-option')!
  expect(item.textContent).toContain('Daily briefing')
  await click(item)
  expect(view().querySelector('.personal-pin')?.textContent).toBe('Daily briefing')
  expect(input().value).toBe('')
  expect(write('chat')?.message).toBe('/skills')
})

test('a selected skill offers its starters in ongoing chat but never executes one on click', async () => {
  await send('Start')
  await act(async () => finishReply('OK'))
  await act(async () => client.setQueryData(['personal', 'skills', undefined, config.memory_root, config.ignored_paths],
    {skills: [{...skills[1], collaboration: {mode: 'custom', label: '新技能', starters: ['/dispatch example']}}]}))
  await settle()
  await change('输入消息', '$新技能')
  await press('Enter')
  expect(view().querySelector('.personal-pin')?.textContent).toBe('新技能')
  await click('/dispatch example')
  expect(input().value).toBe('/dispatch example')
  expect(write('chat')?.message).toBe('Start')
  expect(view().querySelector('.personal-examples')).toBeNull()
})

async function renderExecution(reply: (id: string) => Response | Promise<Response>) {
  const original = window.fetch
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!url.includes('/api/personal/execution?')) return original(url, init)
    const request = new URL(url)
    calls.push({path: request.pathname + request.search, method: init.method})
    expect(init.cache).toBe('no-store')
    return reply(request.searchParams.get('id')!)
  }))
  vi.stubGlobal('matchMedia', (media: string) => Object.assign(new EventTarget(), {matches: media.includes('min-width')}))
  await act(async () => root.render(<QueryClientProvider client={client}>
    <PersonalAgentPanel activeNote="" groupId="" selection="" close={close} />
  </QueryClientProvider>))
  await settle()
  await settle()
}

const preview = (id: string, extra = {}) => Response.json({
  agent: {id, machine: 'devbox', provider: 'codex', state: 'working', herdr: true}, observed_ms: Date.now(), created_ms: 100, turn: 8,
  events: [], ...extra,
})

async function chooseRemote() {
  await click('选择 Herdr 会话')
  await change('搜索 Herdr 会话', 'Build')
  const rows = view().querySelectorAll<HTMLElement>('[data-sessions=true] [role=option]')
  expect(rows).toHaveLength(1)
  await click(rows[0])
}

test('a recovered Herdr draft keeps its recipient separate from the next note question', async () => {
  await renderExecution(id => preview(id))
  await chooseRemote()
  const request = globalThis.fetch
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') await delayed
    return request(url, init)
  })
  await send('Fail')
  await change('输入消息', 'New question')
  await act(async () => release())
  await settle()
  expect(write('chat')).toEqual({machine: 'devbox', created_ms: 100, request_id: requestID, message: 'Fail', agent_id: 'devbox/t8', exclude_context: true})
  expect(control('移除会话')).toBeUndefined()
  await click('切换草稿')
  expect(input().value).toBe('Fail')
  expect(control('更换会话 devbox/t8')).toBeDefined()
  await click('切换草稿')
  expect(input().value).toBe('New question')
  expect(control('移除会话')).toBeUndefined()
  await click('放弃草稿')
  expect(view().querySelector('.personal-unsent')).toBeNull()
  expect(input().value).toBe('New question')
  expect(calls.filter(c => c.path === '/api/personal/chat' && c.body)).toHaveLength(1)
})

test('only explicit recipients start tracking, with details on demand and a zero exit code', async () => {
  let tick = 1000
  await renderExecution(id => preview(id, tick === 3000 ? {
    agent: {id, machine: 'devbox', state: 'finished', provider: 'codex'}, exit_code: 0,
    events: [{kind: 'status', state: 'finished', at: tick, turn: 8}],
  } : {detail: '编译项目', events: [{kind: 'status', state: 'working', at: tick, turn: 8}]}))
  expect(view().querySelector('.personal-execution-rail, .execution-line')).toBeNull()
  expect(calls.some(c => c.path.startsWith('/api/personal/agents') || c.path.startsWith('/api/personal/execution'))).toBe(false)
  await chooseRemote()
  const line = () => view().querySelector('.execution-line')?.textContent
  expect(calls.some(c => c.path === '/api/personal/execution?id=devbox%2Ft8')).toBe(true)
  expect(line()).toContain('编译项目')
  expect(line()).toContain('第 8 轮')
  expect(view().querySelector('.personal-session-live')?.textContent).toBe('工作中')
  expect(view().querySelector('.execution-events')).toBeNull()
  await click('查看执行详情')
  const time = view().querySelector('.execution-events time')?.textContent
  const refresh = async () => {
    await act(async () => { await client.invalidateQueries({queryKey: ['personal', 'agents', 'execution']}) })
    await settle()
  }
  tick = 2000
  await refresh()
  expect(view().querySelector('.execution-events time')?.textContent).toBe(time)
  tick = 3000
  await refresh()
  expect(view().querySelectorAll('.execution-events li')).toHaveLength(2)
  expect(view().querySelector('section.execution-panel')?.textContent).toContain('退出码 0')
  await click('关闭')
  expect(line()).toContain('退出码 0')
  expect(line()).toContain('会话已结束')
  expect(write('chat')).toBeUndefined()
})

test('reading a session preserves the draft and the receipt scopes events to this request', async () => {
  await renderExecution(id => preview(id, {detail: '写入测试报告', events: [
    {kind: 'tool', state: 'completed', title: 'PreviousTask', at: 2000},
    {kind: 'tool', state: 'failed', title: 'Build', at: Date.now()},
  ]}))
  const line = () => view().querySelector('.execution-line')?.textContent
  await change('输入消息', '只重试失败项')
  await chooseRemote()
  await click('查看执行详情')
  expect(view().querySelector('.execution-events')?.textContent).toContain('Build 调用失败')
  expect(view().querySelector('.execution-events')?.textContent).toContain('PreviousTask')
  expect(write('chat')).toBeUndefined()
  await click('关闭')
  expect(input().value).toBe('只重试失败项')
  await click('发送')
  expect(write('chat')).toEqual({machine: 'devbox', created_ms: 100, request_id: requestID, message: '只重试失败项', agent_id: 'devbox/t8', exclude_context: true})
  expect(line()).toContain('正在发送到 Herdr')
  await act(async () => finishReply('消息已发给 devbox/t8'))
  await settle()
  expect(line()).toContain('写入测试报告')
  const group = view().querySelector<HTMLButtonElement>('.execution-receipt .herdr-activity-toggle')!
  expect(group.getAttribute('aria-expanded')).toBe('false')
  await click(group)
  expect(view().querySelector('.execution-receipt .execution-events')?.textContent).toContain('Build 调用失败')
  expect(view().querySelector('.execution-receipt')?.textContent).not.toContain('PreviousTask')
  expect(history.messages).toHaveLength(2)
  expect(JSON.stringify(history)).not.toContain('Build')
  await send('现在保存记录')
  expect(write('chat')).not.toHaveProperty('agent_id')
  await click('收起会话状态')
  const requests = () => calls.filter(c => c.path.startsWith('/api/personal/execution?')).length
  const before = requests()
  await act(async () => { await client.invalidateQueries({queryKey: ['personal', 'agents']}) })
  expect(requests()).toBe(before)
})

test('a failed refresh locks confirmation and preserves the unsent brief', async () => {
  let offline = false
  await renderExecution(id => offline ? Response.json({}, {status: 503})
    : preview(id, {controls: {version: 'v1', fork: 'brief'}}))
  await chooseRemote()
  await click('查看执行详情')
  await click('从说明新建')
  await change('交接说明', 'Review the two remaining items')
  const confirm = () => control('确认从说明新建') as HTMLButtonElement
  expect(confirm().disabled).toBe(false)
  offline = true
  await act(async () => { await client.invalidateQueries({queryKey: ['personal', 'agents', 'execution']}) })
  await settle()
  expect(confirm().disabled).toBe(true)
  offline = false
  await click('重试')
  expect(confirm().disabled).toBe(false)
  expect((control('交接说明') as HTMLTextAreaElement).value).toBe('Review the two remaining items')
  expect(write('session')).toBeUndefined()
})

test('desktop clears stale events on errors, recovers and discards mismatched responses', async () => {
  let mode = 'working'
  await renderExecution(id => {
    if (mode === 'offline') return Response.json({error: 'offline'}, {status: 503})
    if (mode === 'wrong') return preview('other/t8', {detail: 'unrelated terminal'})
    if (mode === 'partial') return preview(id, {events_unavailable: true})
    return preview(id, {detail: '<img src="http://example.invalid/"> 最新结果', output: 'hidden terminal'})
  })
  await chooseRemote()
  await click('查看执行详情')
  const state = () => view().querySelector('.personal-session-live')?.textContent
  const refresh = async (next: string) => {
    mode = next
    await act(async () => { await client.invalidateQueries({queryKey: ['personal', 'agents', 'execution']}) })
    await settle()
  }
  expect(view().querySelector('.execution-detail img')).toBeNull()
  expect(view().textContent).not.toContain('hidden terminal')
  expect(view().textContent).toContain('最新结果')
  await refresh('offline')
  expect(state()).toBe('状态不可用')
  expect(view().textContent).not.toContain('最新结果')
  await refresh('wrong')
  expect(view().textContent).not.toContain('unrelated terminal')
  expect(state()).toBe('状态不可用')
  await refresh('partial')
  expect(state()).toBe('工作中')
  expect(view().textContent).toContain('暂时无法读取执行记录')
  await refresh('working')
  expect(view().textContent).toContain('最新结果')
  await click('关闭')
  await click('移除会话')
  expect(view().querySelector('.execution-terminal')).toBeNull()
  expect(view().querySelector('.execution-line')).toBeNull()
})

test('the activity log pairs simultaneous calls by ID and keeps real statuses with no terminal output', async () => {
  await renderExecution(id => preview(id, {events: [
    {kind: 'status', at: 500, state: 'working'},
    {kind: 'tool', call_id: 'a', at: 1000, state: 'started', title: 'Build'},
    {kind: 'tool', call_id: 'b', at: 1100, state: 'started', title: 'Build'},
    {kind: 'tool', call_id: 'b', at: 1250, state: 'failed', title: 'Build'},
    {kind: 'tool', call_id: 'a', at: 2300, state: 'completed', title: 'Build'},
    {kind: 'tool', at: 3000, state: 'started', title: 'Read'},
  ]}))
  await chooseRemote()
  await click('查看执行详情')
  const events = () => [...view().querySelectorAll('.execution-events li')].map(e => e.textContent)
  expect(events()).toHaveLength(4)
  expect(events()[0]).toContain('工作中')
  expect(events()[1]).toContain('Build 调用完成1.3 s')
  expect(events()[2]).toContain('Build 调用失败150 ms')
  expect(events()[3]).toContain('开始调用 Read')
  expect(view().querySelector('.execution-line')?.textContent).toContain('开始调用 Read')
  const group = view().querySelector<HTMLButtonElement>('.herdr-activity-toggle')!
  await click(group)
  expect(events()).toEqual([])
  await click(group)
  expect(events()).toHaveLength(4)
  expect(write('chat')).toBeUndefined()
})

test.each(['machine','created_ms'])('an ordinary recipient with changed %s blocks Enter and Send until reselected', async field => {
  await renderExecution(id => preview(id))
  if (field === 'machine') {
    await chooseRemote()
    await change('输入消息', 'Keep draft')
  } else {
    await change('输入消息', '@devbox/t8 Keep draft')
    await settle()
  }
  await settle()
  const id = 'devbox/t8'
  const key = ['personal', 'agents', 'execution', id]
  const replacement = {id, machine: field === 'machine' ? 'elsewhere' : 'devbox',
    created_ms: field === 'machine' ? 100 : 200, state:'idle', herdr:true, provider:'codex'}
  await act(async () => {
    client.setQueryData(key, {agent:replacement, created_ms:replacement.created_ms, events:[], detail:'Other terminal'})
  })
  await settle()
  expect(view().textContent).not.toContain('Other terminal')
  expect(view().textContent).toContain('会话状态已变化')
  expect((control('发送') as HTMLButtonElement).disabled).toBe(true)
  await press('Enter')
  await click('发送')
  expect(write('chat')).toBeUndefined()
  expect(input().value).toBe('Keep draft')
  await click('更换会话 devbox/t8')
  await act(async () => { client.setQueryData(['personal','agents','roster','local'], {agents:[replacement]}) })
  await settle()
  await click(view().querySelector<HTMLElement>('[role=option]')!)
  await press('Enter')
  expect(write('chat')).toMatchObject({message:'Keep draft', agent_id:id, exclude_context:true,
    machine:replacement.machine, created_ms:replacement.created_ms})
})

test('the Herdr picker preserves a draft and sends to the selected remote session only once', async () => {
  const task = '重跑失败用例\n汇报结果'
  await change('输入消息', task)
  await click('选择 Herdr 会话')
  await change('搜索 Herdr 会话', 't8')
  const rows = view().querySelectorAll<HTMLElement>('[data-sessions=true] [role=option]')
  expect(rows).toHaveLength(2)
  expect(rows[0].textContent).toContain('读书记录')
  expect(rows[1].textContent).toContain('devbox/t8')
  expect(rows[1].textContent).toContain('40%')
  await click(rows[1])
  expect(input().value).toBe(task)
  expect(view().querySelector('.personal-session-focus')?.textContent).toContain('发给devbox/t8')
  expect(view().querySelector('.personal-context')).toBeNull()
  expect(write('chat')).toBeUndefined()
  await click('发送')
  expect(write('chat')).toEqual({machine: 'devbox', created_ms: 100, request_id: requestID, message: task, agent_id: 'devbox/t8', exclude_context: true})
  expect(view().querySelector('.personal-session-focus')?.textContent).toContain('跟进devbox/t8')
  expect(view().querySelector('.personal-session-live')?.textContent).toContain('发送中…')
  expect(calls.some(c => c.path.startsWith('/api/personal/agents?id='))).toBe(false)
  expect(calls.filter(c => c.path.startsWith('/api/personal/execution?'))).toHaveLength(1)
  expect(view().querySelector('.personal-used-skill')?.textContent).toBe('@devbox/t8')
  await act(async () => finishReply('已发送'))
  expect(view().querySelector('.personal-session-live')?.textContent).toContain('本轮完成')
  await send('换个话题')
  expect(write('chat')).not.toHaveProperty('agent_id')
  await click('发给会话 devbox/t8')
  await send('查看输出')
  expect(write('chat')).toEqual({machine: 'devbox', created_ms: 100, request_id: requestID, message: '查看输出', agent_id: 'devbox/t8', exclude_context: true})
  await click('收起会话状态')
  expect(view().querySelector('.personal-session-focus')).toBeNull()
})

test('Herdr mentions accept fullwidth @, search by workspace, and keep a trailing draft', async () => {
  const options = () => view().querySelectorAll<HTMLElement>('[data-sessions=true] [role=option]')
  await change('输入消息', '＠')
  await settle()
  expect(options()).toHaveLength(2)
  expect(await press('Enter', {isComposing: true})).toBe(false)
  expect(await press('ArrowDown')).toBe(true)
  expect(await press('Tab')).toBe(true)
  expect(view().querySelector('.personal-session-focus')?.textContent).toContain('发给t8')
  expect(input().value).toBe('')
  await press('Backspace')
  await change('输入消息', '继续排查 @Build')
  await settle()
  expect(options()).toHaveLength(1)
  await press('Enter')
  expect(input().value).toBe('继续排查')
  expect(write('chat')).toBeUndefined()
  expect(view().querySelector('.personal-session-picker')).toBeNull()
  await click('更换会话 devbox/t8')
  await change('搜索 Herdr 会话', 'agy')
  await click(options()[0])
  expect(input().value).toBe('继续排查')
  await click('移除会话')
  expect(input().value).toBe('继续排查')
  await change('输入消息', '@devbox/t8 回看上次进度')
  await settle()
  expect(view().querySelector('.personal-session-focus')?.textContent).toContain('发给devbox/t8')
  await press('Enter')
  expect(write('chat')).toEqual({machine: 'devbox', created_ms: 100, request_id: requestID, agent_id: 'devbox/t8', message: '回看上次进度', exclude_context: true})
})

test('an exact pasted session address waits for the roster while unselected mentions never send', async () => {
  await change('输入消息', '@wrong 请查状态')
  await press('Enter')
  expect(input().value).toBe('@wrong 请查状态')
  expect(write('chat')).toBeUndefined()
  await press('Escape')
  expect(close).not.toHaveBeenCalled()
  await change('输入消息', 'hello somebody@example.test')
  expect(view().querySelector('[role=listbox]')).toBeNull()
  await send('@t8 继续')
  await settle()
  expect(write('chat')).toEqual({machine: 'local', created_ms: 100, request_id: requestID, agent_id: 't8', message: '继续', exclude_context: true})
  await act(async () => finishReply('ok'))
  await click(view().querySelector<HTMLElement>('.personal-used-skill')!)
  await send('Fail')
  expect(input().value).toBe('Fail')
  expect(view().querySelector('.personal-session-focus')?.textContent).toContain('发给t8')
  await click('移除会话')
  await send('正常对话')
  expect(write('chat')).not.toHaveProperty('agent_id')
})

test('a missing skill refreshes the roster and shows how to recover in place', async () => {
  await change('输入消息', '$capture')
  await press('Enter')
  const hits = () => calls.filter(c => c.path === '/api/personal/skills').length
  const before = hits()
  await send('Missing')
  expect(view().querySelector('[role=alert]')?.textContent).toContain('这个技能已不可用')
  expect(input().value).toBe('Missing')
  expect(hits()).toBe(before + 1)
  await click('移除技能')
  expect(view().querySelector('[role=alert]')).toBeNull()
  expect(input().value).toBe('Missing')
})

test('keeps unknown commands and missing parameters local while supporting normal paths', async () => {
  await send('/search')
  expect(input().value).toBe('/search ')
  expect(view().textContent).toContain('在指令后写上关键词')
  await send('/clear extra')
  expect(view().textContent).toContain('单独使用')
  await send('/unlisted Do not forward')
  expect(input().value).toContain('Do not forward')
  expect(view().textContent).toContain('没认出')
  expect(write('chat')).toBeUndefined()
  await send('/Users/test/doc.md')
  expect(write('chat')?.message).toBe('/Users/test/doc.md')
})

test('local shortcuts navigate to the requested section, then preserve a one-turn opt-out', async () => {
  await click('移除 Notes/Plan.md')
  await send('/help')
  expect(view().querySelector('[role=listbox]')?.textContent).toContain('/settings')
  await send('/model')
  await change('Personal Bot CLI', 'gemini')
  await change('Personal Bot 模型 ID', 'flash')
  await change('Agent 模型 ID', 'coding')
  await click('保存')
  expect(write('config')).toEqual({machines: {local: {bot: {provider: 'gemini', model: 'flash'}, agent: {provider: 'codex', model: 'coding'}}}})
  await send('/status')
  expect(write('chat')).toEqual({request_id: requestID, message: '/status', exclude_context: true})
  await act(async () => finishReply('OK'))
  await send('再聊聊')
  expect(write('chat')?.active_note).toBe('Notes/Plan.md')
})

test('pins the stream, fallback reads, new topic and clear to the displayed vault', async () => {
  vi.stubGlobal('confirm', () => true)
  const vault = 'C:\\A & B'
  await renderCanvas(vault, 'one')
  expect(new URL(PersonalEvents.latest.url).searchParams.get('root')).toBe(vault)
  await act(async () => PersonalEvents.latest.onerror?.())
  await settle()
  const path = '/api/personal/chat?' + new URLSearchParams({root: vault})
  expect(calls.some(c => c.path === path && !c.method)).toBe(true)
  await send('Old')
  await act(async () => finishReply('Answer'))
  await send('/new')
  expect(write('topic')).toEqual({root: vault})
  await send('/clear')
  expect(calls.some(c => c.path === path && c.method === 'DELETE')).toBe(true)
})

test('retries a paused write for the same turn without sending the question again', async () => {
  await send('Save once')
  const error = '对话未能保存，队列已暂停'
  await act(async () => PersonalEvents.latest.emit('state', {...history, error}))
  expect(view().textContent).toContain(error)
  await click('保存')
  expect(write('stop')).toMatchObject({turn_id: 'u0'})
  expect(calls.filter(c => c.path === '/api/personal/chat' && c.body)).toHaveLength(1)
})

test('new topic preserves previous replies, clear requires confirmation and no command reaches the provider', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  await send('Old')
  await send('/new')
  expect(write('topic')).toBeUndefined()
  await act(async () => finishReply('Answer'))
  await send('/new')
  expect(write('topic')).toEqual({})
  expect(view().textContent).toContain('Answer')
  expect(view().textContent).toContain('新话题')
  await send('/clear')
  expect(calls.some(c => c.method === 'DELETE')).toBe(false)
  expect(view().textContent).toContain('Answer')
  await click('发送')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(calls.filter(c => c.method === 'DELETE')).toHaveLength(1)
  expect(view().querySelector('.personal-assistant')).toBeNull()
  expect(write('chat')?.message).toBe('Old')
})

test('dispatches remote agent commands without asking users to edit notes manually', async () => {
  await click('对话指令')
  const names = [...view().querySelectorAll('[role=option] code')].map(el => el.textContent)
  for (const name of ['/machines', '/agents', '/progress', '/logs', '/dispatch', '/pause', '/resume']) {
    expect(names).toContain(name)
  }
  expect(names).not.toContain('/write')
  await send('/dispatch')
  expect(write('chat')).toBeUndefined()
  expect(view().textContent).toContain('agent 任务')
  for (const command of ['/dispatch codex@devbox 测试', '/pause devbox/t1', '/resume devbox/t1', '/logs devbox/t1']) {
    await send(command)
    expect(write('chat')?.message).toBe(command)
    await act(async () => finishReply('OK'))
  }
})

test('restored context and input survive a new topic without dropping the draft', async () => {
  await send('Old topic')
  await act(async () => finishReply('Earlier response'))
  await change('输入消息', 'New draft')
  await click('移除 Notes/Plan.md')
  await click('新话题')
  expect(write('topic')).toEqual({})
  expect(input().value).toBe('New draft')
  expect(view().querySelector('.personal-context')).toBeNull()
  await click('恢复上下文')
  await click('发送')
  expect(write('chat')).toMatchObject({message: 'New draft', active_note: 'Notes/Plan.md'})
  expect(write('config')).toBeUndefined()
  await send('Follow up')
})
