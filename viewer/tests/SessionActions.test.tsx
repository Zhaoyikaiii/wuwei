// @vitest-environment jsdom
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act, type ComponentProps} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import type {PersonalExecution, SessionControls, SessionRequest} from '../src/api'
import {setLanguage} from '../src/i18n'
import {ExecutionBar, useExecutionBar} from '../src/PersonalExecution'
import {PersonalSessions} from '../src/PersonalSessions'
import {SessionActions} from '../src/SessionActions'

const agent = {id: 'dev/t1', machine: 'dev', provider: 'codex', state: 'working'}
const native: SessionControls = {version: 'v1', fork: 'native', pause: true}
const target = {...agent, id: 't2', state: 'idle'}
const posts: SessionRequest[] = []
let root: Root, client: QueryClient, conflict: boolean, rosterOffline: boolean, wrongResult: boolean

async function render(controls?: SessionControls, extra: Omit<ComponentProps<typeof SessionActions>, 'data'> = {}, state = 'working') {
  const data: PersonalExecution = {agent: {...agent, state}, observed_ms: 2000, events: [], controls}
  await act(async () => root.render(<QueryClientProvider client={client}>
    <SessionActions data={data} {...extra} />
  </QueryClientProvider>))
}
const button = (label: string) => [...document.querySelectorAll('button')].find(el => el.textContent === label)!
async function click(label: string) {
  await act(async () => button(label).click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
}
async function edit(selector: 'select' | 'textarea', value: string) {
  const el = document.querySelector(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(selector === 'select' ? 'change' : 'input', {bubbles: true}))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
}

beforeEach(() => {
  setLanguage('zh-CN')
  posts.length = 0
  conflict = false
  rosterOffline = false
  wrongResult = false
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WUWEI_API_ORIGIN', '')
  vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
    if (url.startsWith('/api/personal/agents?')) return rosterOffline
      ? Response.json({error: 'offline'}, {status: 503}) : Response.json({agents: [agent, target]})
    if (url === '/api/personal/execution?id=t2') {
      return Response.json({agent: target, controls: {can_receive: true, version: 'v2'}, observed_ms: 2000, events: []})
    }
    if (url === '/api/personal/execution?id=dev%2Ft1') {
      return Response.json({agent, controls: native, observed_ms: 2000, events: []})
    }
    expect(url).toBe('/api/personal/session')
    expect(options.method).toBe('POST')
    const request = JSON.parse(String(options.body))
    posts.push(request)
    if (conflict) return Response.json({error: 'changed'}, {status: 409})
    const id = request.target ?? (request.provider || request.action === 'fork' ? 'dev/t3' : request.id)
    return Response.json({action: request.action, id: wrongResult ? 'wrong' : id})
  })
  client = new QueryClient({defaultOptions: {mutations: {retry: 2, retryDelay: 0}}})
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test('requires review, guards against double confirmation and sends no implicit text', async () => {
  await render()
  expect(document.querySelector('button')).toBeNull()
  await render(native)
  expect(button('继续')).toBeUndefined()
  await click('暂停')
  expect(posts).toEqual([])
  await click('取消')
  await click('分叉会话')
  expect(document.querySelector('textarea')).toBeNull()
  await act(async () => {
    const submit = button('确认分叉会话')
    submit.click()
    submit.click()
  })
  expect(posts).toEqual([{action: 'fork', version: 'v1', id: agent.id}])
})

test.each(['idle', 'done'])('does not interpret a legacy %s response as an interruption', async state => {
  await render({version: 'old', resume: true, fork: 'brief'}, {}, state)
  expect(button('继续')).toBeUndefined()
  expect(button('交接任务')).toBeTruthy()
  expect(posts).toEqual([])
})

test('invalidates an open review on a turn change and never retries conflicts', async () => {
  await render(native)
  await click('暂停')
  await render({...native, version: 'next', pause: false, resume: true, can_receive: true}, {}, 'idle')
  expect(button('确认暂停').disabled).toBe(true)
  await click('取消')
  await click('继续')
  conflict = true
  await click('确认继续')
  expect(posts).toEqual([{action: 'resume', version: 'next', id: agent.id}])
  expect(document.querySelector('[role=alert]')?.textContent).toContain('操作冲突')
  expect(button('确认继续').disabled).toBe(true)
})

test('sends only a versioned pause request and refreshes the active execution', async () => {
  const queryKey = ['personal', 'agents', 'execution', agent.id]
  client.setQueryData(queryKey, {agent})
  await render(native)
  await click('暂停')
  await click('确认暂停')
  expect(posts).toEqual([{action: 'pause', version: 'v1', id: agent.id}])
  expect(document.querySelector('[role=status]')?.textContent).toContain('已发送中断请求')
  expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true)
})

test('requires a fresh, explicit brief for a non-native fork and a provider handoff', async () => {
  await render({...native, fork: 'brief'})
  await click('从说明新建')
  expect(button('确认从说明新建').disabled).toBe(true)
  await edit('textarea', '检查'.repeat(3000))
  expect(button('确认从说明新建').disabled).toBe(true)
  await edit('textarea', '  检查 CI  ')
  await click('确认从说明新建')
  expect(posts[0]).toEqual({id: agent.id, version: 'v1', action: 'fork', text: '检查 CI'})
  await click('交接任务')
  expect(document.querySelector('textarea')?.value).toBe('')
  await edit('textarea', '验证修复')
  expect(button('确认交接任务').disabled).toBe(true)
  await edit('select', 'claude')
  await click('确认交接任务')
  expect(posts[1]).toEqual({id: agent.id, version: 'v1', action: 'handoff', provider: 'claude', text: '验证修复'})
  expect(document.querySelector('[role=status]')?.textContent).toContain('dev/t3')
})

test('an existing destination must pass a separate version check', async () => {
  const follow = vi.fn()
  await render(native, {follow})
  await click('交接任务')
  expect(document.querySelector('option[value="@dev/t1"]')).toBeNull()
  await edit('select', '@t2')
  await edit('textarea', '修复构建')
  await click('确认交接任务')
  expect(follow).not.toHaveBeenCalled()
  // Once the handoff is acknowledged, navigating to the destination does
  // not depend on continued access to the original session.
  await render(undefined, {unavailable: true, follow})
  await click('继续跟进')
  expect(follow).toHaveBeenCalledWith(target.id)
  expect(posts).toEqual([{id: agent.id, version: 'v1', action: 'handoff', target: 't2', target_version: 'v2', text: '修复构建'}])
})

test('a destination that disappears cannot silently fall back to another provider', async () => {
  await render(native)
  await click('交接任务')
  await edit('select', '@t2')
  await edit('textarea', '修复构建')
  await act(async () => {
    client.setQueryData(['personal', 'agents', 'roster'], {agents: [agent]})
    await new Promise(resolve => setTimeout(resolve, 10))
  })
  expect(document.querySelector('select')?.value).toBe('@t2')
  expect(button('确认交接任务').disabled).toBe(true)
  expect(posts).toEqual([])
})

test('disables actions offline and keeps the brief if the source loses controls', async () => {
  await render(native, {unavailable: true})
  expect(button('交接任务').disabled).toBe(true)
  await render(native)
  await click('交接任务')
  await edit('select', 'claude')
  await edit('textarea', '保留说明')
  await render(undefined)
  expect(document.querySelector('textarea')?.value).toBe('保留说明')
  expect(button('确认交接任务').disabled).toBe(true)
  await click('取消')
  expect(document.querySelector('textarea')).toBeNull()
  expect(posts).toEqual([])
})

test('blocks cached destinations when the list fails to refresh', async () => {
  await render(native)
  await click('交接任务')
  await edit('select', '@t2')
  await edit('textarea', '修复构建')
  expect(button('确认交接任务').disabled).toBe(false)
  rosterOffline = true
  await act(async () => {
    await client.invalidateQueries({queryKey: ['personal', 'agents', 'roster']})
    await new Promise(resolve => setTimeout(resolve, 10))
  })
  expect(document.querySelector('[role=alert]')?.textContent).toContain('无法读取会话列表')
  expect(button('确认交接任务').disabled).toBe(true)
  expect(posts).toEqual([])
})

test('never offers to follow an unexpected handoff destination', async () => {
  await render(native, {follow: vi.fn()})
  await click('交接任务')
  await edit('select', '@t2')
  await edit('textarea', '修复构建')
  wrongResult = true
  await click('确认交接任务')
  expect(button('继续跟进')).toBeUndefined()
  expect(document.querySelector('[role=alert]')?.textContent).toContain('未能确认操作结果')
  expect(button('确认交接任务').disabled).toBe(true)
  expect(posts).toHaveLength(1)
})

test('closes details on session changes and follows a fork only on request, keeping the draft', async () => {
  const choose = vi.fn()
  function Bar({inline}: {inline: typeof agent}) {
    return <ExecutionBar bar={useExecutionBar(inline)} input="草稿" show={vi.fn()} disabled={false} />
  }
  async function bar(inline: typeof agent) {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <PersonalSessions value={{choose}}>
        <Bar inline={inline} />
      </PersonalSessions>
    </QueryClientProvider>))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  const details = () => act(async () => document.querySelector<HTMLButtonElement>('.execution-line')!.click())
  await bar(agent)
  await details()
  expect(document.querySelector('dialog')).toBeNull()
  expect(document.querySelector('.execution-panel')).toBeTruthy()
  await click('暂停')
  await bar(target)
  await bar(agent)
  expect(document.querySelector('.execution-panel')).toBeNull()
  await details()
  await click('分叉会话')
  await click('确认分叉会话')
  expect(choose).not.toHaveBeenCalled()
  await click('继续跟进')
  expect(document.querySelector('.execution-panel')).toBeNull()
  expect(choose).toHaveBeenCalledWith(expect.objectContaining({id: 'dev/t3'}), '草稿')
  expect(posts).toEqual([{action: 'fork', version: 'v1', id: agent.id}])
})
