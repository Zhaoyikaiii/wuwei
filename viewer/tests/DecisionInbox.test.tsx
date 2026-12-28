// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {DecisionInbox} from '../src/ui/DecisionInbox'
import {AgentPermissions, InboxApprovals} from '../src/AgentPermissions'
import {agentApi, inboxSnapshot} from '../src/api'

let root: Root
const request = {id: 'copy', title: 'Overwrite', detail: '/folder/'+'x'.repeat(140)}
const row = () => document.querySelector<HTMLElement>('.decision-row')!
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test.each(['Enter','Escape','Backspace'])('%s confirms once and folds the retained receipt after 180ms', async key => {
  const decide = vi.fn(async () => true)
  await act(async () => root.render(<DecisionInbox decisions={[request]} onDecide={decide}/>))
  expect(row().dataset.state).toBe('pending')
  expect(row().querySelectorAll('button')).toHaveLength(2)
  row().focus()
  await act(async () => {
    for (let i=0;i<2;i++) row().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
  })
  expect(decide).toHaveBeenCalledExactlyOnceWith(request,key==='Enter')
  await act(async () => root.render(<DecisionInbox decisions={[]} onDecide={decide}/>))
  await act(async () => {await vi.advanceTimersByTimeAsync(179)})
  expect(row().dataset.state).toBe('confirming')
  expect(row().querySelector('button')).toBeNull()
  await act(async () => {await vi.advanceTimersByTimeAsync(1)})
  expect(row().dataset.state).toBe('resolved')
  expect(row().children).toHaveLength(3)
  expect(row().firstElementChild?.getAttribute('data-approved')).toBe(String(key==='Enter'))
})
test('failed action returns to pending',async()=>{
  await act(async () => root.render(<DecisionInbox decisions={[request]} onDecide={async () => false}/>))
  await act(async () => row().querySelector('button')!.click())
  await act(async () => {await vi.advanceTimersByTimeAsync(400)})
  expect(row().dataset.state).toBe('pending')
})

test.each(['y','n'])('shortcut %s waits for acknowledgement and keeps its slot after polling', async key => {
  let finish!: (ok: boolean) => void
  const decide = vi.fn(() => new Promise<boolean>(resolve => {finish = resolve}))
  const next = {...request,id:'next',title:'Next'}
  await act(async () => root.render(<DecisionInbox decisions={[request,next]} onDecide={decide}/>))
  const first = row()
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))
    first.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))
  })
  await act(async () => {await vi.advanceTimersByTimeAsync(900)})
  expect(decide).toHaveBeenCalledExactlyOnceWith(request,key === 'y')
  expect(first.querySelector('time')).toBeNull()
  await act(async () => root.render(<DecisionInbox decisions={[next]} onDecide={decide}/>))
  expect(row()).toBe(first)
  await act(async () => finish(true))
  await act(async () => {await vi.advanceTimersByTimeAsync(200)})
  expect(row()).toBe(first)
  expect(first.querySelector('time')?.dateTime).toBeTruthy()
  expect(first.querySelector('.decision-fold')?.hasAttribute('inert')).toBe(true)
  expect(first.dataset.state).toBe('resolved')
})

test('ACP approves the single use option and refuses to substitute a permanent grant', async () => {
  const send = vi.spyOn(agentApi, 'respondPermission').mockResolvedValue(undefined)
  const resolved = vi.fn()
  const permanent = {kind:'allow_always', optionId:'persist', name:'Always'}
  const once = {kind:'allow_once', optionId:'once', name:'Once'}
  const first = {request_id:'one', title:'Edit', input:'docs/a.md', is_wuwei_mcp:true, options:[permanent,once]}
  const second = {...first, request_id:'two', options:[permanent]}
  await act(async () => root.render(<AgentPermissions permissions={[first,second]} resolved={resolved}/>))
  const [a,b] = document.querySelectorAll<HTMLElement>('.decision-row')
  expect(a.querySelector('summary')?.textContent).toBe('docs/a.md')
  expect(b.querySelector('button')?.disabled).toBe(true)
  await act(async () => { b.dispatchEvent(new KeyboardEvent('keydown',{key:'y',bubbles:true})) })
  expect(send).not.toHaveBeenCalled()
  await act(async () => { a.querySelector('button')!.click() })
  expect(send).toHaveBeenCalledExactlyOnceWith('one','once')
  expect(resolved).toHaveBeenCalledExactlyOnceWith('one')
  await act(async () => { b.dispatchEvent(new KeyboardEvent('keydown',{key:'n',bubbles:true})) })
  expect(send).toHaveBeenLastCalledWith('two','')
  expect(document.querySelector('dialog')).toBeNull()
})

test('Herdr sends the exact verified prompt and never turns an open question into an approval', async () => {
  const send = vi.spyOn(agentApi, 'sendInboxInput').mockResolvedValueOnce({ok:false}).mockResolvedValueOnce({ok:true})
  const refresh = vi.fn()
  const terminal = {address:'dev/t1', state:'live', pid:41, turn:6, status:'blocked', group_id:'project'}
  const prompt = {terminal, current_vault:true, created_ms:1234, kind:'permission', message:'Deploy to prod?'}
  const rows = [prompt, {...prompt,kind:'question'}, {...prompt,current_vault:false}, {...prompt,exit_code:0},
    {...prompt,created_ms:undefined}, {...prompt, message:' '}]
  await act(async () => root.render(<InboxApprovals rows={rows} disabled refresh={refresh}/>))
  expect(document.querySelectorAll('.decision-row')).toHaveLength(1)
  expect(row().querySelector('button')!.disabled).toBe(true)
  await act(async () => root.render(<InboxApprovals rows={rows} disabled={false} refresh={refresh}/>))
  await act(async () => {row().dispatchEvent(new KeyboardEvent('keydown',{key:'n',bubbles:true}))})
  expect(send).toHaveBeenCalledExactlyOnceWith(inboxSnapshot(prompt), {keys:['n','enter']})
  expect(row().querySelector('[role=alert]')).not.toBeNull()
  expect(row().querySelector('time')).toBeNull()
  await act(async () => {row().dispatchEvent(new KeyboardEvent('keydown',{key:'n',bubbles:true}))})
  expect(refresh).toHaveBeenCalledTimes(2)
  await act(async () => root.render(<InboxApprovals rows={[]} disabled={false} refresh={refresh}/>))
  await act(async () => {await vi.advanceTimersByTimeAsync(200)})
  expect(row().dataset.state).toBe('resolved')
  expect(row().querySelector('time')).not.toBeNull()
})
