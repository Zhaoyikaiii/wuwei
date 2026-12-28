// @vitest-environment jsdom
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {DecisionInbox} from '../src/ui/DecisionInbox'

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
