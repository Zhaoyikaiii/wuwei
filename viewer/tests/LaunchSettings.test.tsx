// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {agentApi, type HerdrMachine} from '../src/api'
import {restoreGroups} from '../src/groupState'
import {setLanguage} from '../src/i18n'
import {LaunchSettings} from '../src/LaunchSettings'
import type {LaunchProfile} from '../src/workspaceTerminal'

const server = {name:'server', transport:'local', local:true, os:'linux'}
const workspace = {name:'workspace', transport:'ws', state:'connected', os:'linux', connected_ms:42}
const save = vi.fn<(profile: LaunchProfile) => void>()
const lookup = vi.fn<typeof agentApi.suggestDirectories>()
let root: Root, client: QueryClient
const tick = (ms = 32) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const click = (selector: string) => act(async () => button(selector).click())
const focus = (input: HTMLInputElement) => act(async () => input.focus())
const key = (input: HTMLInputElement, key: string) => act(async () => {
  input.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))
})
async function change(field: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', {bubbles:true}))
  })
}

async function render(machine = '', machines: HerdrMachine[] = [server, workspace]) {
  const group = restoreGroups('/notes').groups[0]
  group.launch = {machine, command:'codex', cwd:'', yolo:true}
  const agents = {herdr:{available:true,app_available:true,machines}, config:{}, configLoaded:true,
    configError:'', providers:[], reloadConfig:async () => {}}
  await act(async () => root.render(<QueryClientProvider client={client}>
    <LaunchSettings walk={{root:'/notes', group, setLaunch:save}} agents={agents} />
  </QueryClientProvider>))
  const [repo, cwd] = document.querySelectorAll<HTMLInputElement>('.launch-directory input')
  return {repo, cwd, machine:document.querySelector('select')!}
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollIntoView = vi.fn()
  setLanguage('zh-CN')
  client = new QueryClient()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  save.mockReset()
  lookup.mockReset().mockResolvedValue({dir:'/home/user', names:[], more:false})
  vi.spyOn(agentApi, 'suggestDirectories').mockImplementation(lookup)
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('local launch directories support filtering, keyboard and mouse selection without submitting', async () => {
  const {repo, cwd} = await render()
  await tick(250)
  expect(lookup).not.toHaveBeenCalled()
  lookup.mockResolvedValueOnce({dir:'/home/user', names:['Work','Work 中文'], more:false})
    .mockResolvedValueOnce({dir:'/home/user/Work 中文', names:['src'], more:false})
  await focus(repo)
  await change(repo, '~/w')
  await tick(140)
  await change(repo, '~/wo')
  await tick(170)
  expect(lookup).not.toHaveBeenCalled()
  await tick(60)
  await tick()
  expect(lookup.mock.calls[0][0]).toEqual({machine:'', connected_ms:0, dir:'~/', prefix:'wo'})
  await key(repo, 'ArrowUp')
  expect(button('[aria-selected=true]').textContent).toBe('Work 中文')
  await key(repo, 'Enter')
  expect(repo.value).toBe('/home/user/Work 中文/')
  expect(cwd.value).toBe('')
  await focus(cwd)
  await tick(230)
  await tick()
  expect(lookup.mock.calls[1][0]).toEqual({machine:'', connected_ms:0, dir:repo.value, prefix:''})
  expect(document.querySelectorAll('.directory-hints')).toHaveLength(1)
  expect(cwd.value).toBe('')
  await click('.directory-hint-list button')
  expect(cwd.value).toBe('/home/user/Work 中文/src/')
  expect(document.activeElement).toBe(cwd)
  await key(cwd, 'Escape')
  expect(document.querySelector('.directory-hints')).toBeNull()
  expect(save).not.toHaveBeenCalled()
  await click('button[type=submit]')
  expect(save).toHaveBeenCalledWith({machine:'', command:'codex', yolo:true,
    repository:'/home/user/Work 中文', cwd:'/home/user/Work 中文/src'})
})

test('switching machines cancels a remote lookup and never reuses its paths on the server', async () => {
  const {repo, machine} = await render('workspace')
  lookup.mockImplementationOnce(() => new Promise(() => {}))
  await focus(repo)
  await change(repo, '/home/ub')
  await tick(230)
  expect(lookup.mock.calls[0][0]).toEqual({machine:'workspace', connected_ms:42, dir:'/home/', prefix:'ub'})
  await change(machine, '')
  expect(lookup.mock.calls[0][1].aborted).toBe(true)
  expect(document.querySelector('.directory-hints')).toBeNull()
  const [newRepo, cwd] = document.querySelectorAll<HTMLInputElement>('.launch-directory input')
  expect(newRepo.value).toBe('')
  await focus(cwd)
  await tick(230)
  expect(lookup.mock.calls[1][0]).toEqual({machine:'', connected_ms:0, dir:'/notes/', prefix:''})
  await click('button[type=submit]')
  expect(save).toHaveBeenCalledWith({machine:'', command:'codex', cwd:'', yolo:false})
})

test('server hints narrow the working directory fallback even without a Herdr core', async () => {
  const {cwd} = await render('', [])
  await focus(cwd)
  await change(cwd, 'src')
  await tick(230)
  expect(lookup.mock.calls[0][0]).toEqual({machine:'', connected_ms:0, dir:'/notes/', prefix:'src'})
  await change(cwd, '/')
  await click('button[type=submit]')
  expect(save).toHaveBeenCalledWith(expect.objectContaining({cwd:'/'}))
})

test('a missing remote never queries the server, and older clients still allow manual paths', async () => {
  const {cwd} = await render('workspace', [server])
  await focus(cwd)
  await tick(230)
  expect(lookup).not.toHaveBeenCalled()
  expect(button('button[type=submit]').disabled).toBe(true)
  lookup.mockRejectedValueOnce(new Error('请更新目标机器的 hostd 后使用目录提示'))
  await render('workspace')
  await tick(230)
  await tick()
  expect(button('.directory-hints [role=status]').textContent).toContain('hostd')
  await change(cwd, '/srv/manual')
  await click('button[type=submit]')
  expect(save).toHaveBeenCalledWith(expect.objectContaining({machine:'workspace', cwd:'/srv/manual'}))
})

test('Windows suggestions keep drive roots intact when saved', async () => {
  const {cwd} = await render('workspace', [{...workspace, os:'windows'}])
  lookup.mockResolvedValueOnce({dir:'D:\\', names:['Dev'], more:false})
  await change(cwd, 'D:/De')
  await tick(230)
  await tick()
  expect(lookup.mock.calls[0][0]).toEqual({machine:'workspace', connected_ms:42, dir:'D:\\', prefix:'De'})
  await click('.directory-hint-base')
  await click('button[type=submit]')
  expect(save).toHaveBeenCalledWith(expect.objectContaining({cwd:'D:\\'}))
})
