// @vitest-environment jsdom
import {expect, test, vi} from 'vitest'
import {clearPersonalChat, getPersonalChat, projectFeed, subscribePersonalEvents} from '../src/api'

const bridge = vi.hoisted(()=>({invoke:vi.fn(),watch:vi.fn(),on:vi.fn(),off:vi.fn()}))
vi.mock('mygo-runtime',()=>({
  isMyGo:()=>true,
  bind:(name:string)=>({with:({signal}:{signal:AbortSignal})=>name==='Library.Personal' ? bridge.invoke :
    (key:string)=>{bridge.watch(key,signal);return new Promise<void>(()=>{})}}),
  event:(name:string)=>({on:(callback:unknown)=>{bridge.on(name,callback);return bridge.off}}),
}))

test('desktop uses the in-process assistant for reads, writes, errors and clears',async()=>{
  const controller = new AbortController()
  bridge.invoke.mockResolvedValueOnce({status:200,body:'{"messages":[]}'})
  expect(await getPersonalChat()).toEqual({messages:[]})
  expect(bridge.invoke).toHaveBeenCalledWith('GET','/api/personal/chat','')
  bridge.invoke.mockResolvedValueOnce({status:409,body:'{"error":"changed"}'})
  await expect(projectFeed('work',true,controller.signal)).rejects.toMatchObject({status:409})
  expect(bridge.invoke).toHaveBeenCalledWith('POST','/api/personal/tracking','{"root":"work","projects":true,"dates":true}')
  bridge.invoke.mockResolvedValueOnce({status:200,body:'{"ok":true}'})
  expect(await clearPersonalChat()).toEqual({ok:true})
  expect(bridge.invoke).toHaveBeenCalledWith('DELETE','/api/personal/chat','')
})

test('desktop stream accepts equivalent Windows paths and drops frames for a different vault',()=>{
  const receive = vi.fn(), disconnected = vi.fn()
  const off = subscribePersonalEvents(receive, disconnected, 'C:\\Displayed')
  const [key] = bridge.watch.mock.calls.at(-1)!
  const [,send] = bridge.on.mock.calls.at(-1)!
  send({key,frame:'event: snapshot\ndata: {"root":"c:/displayed","messages":[]}\n\n'})
  expect(receive).toHaveBeenCalledOnce()
  receive.mockClear()
  send({key,frame:'event: snapshot\ndata: {"root":"/other","messages":[]}\n\n'})
  send({key,frame:'event: cleared\ndata: null\n\n'})
  expect(receive).not.toHaveBeenCalled()
  expect(disconnected).toHaveBeenCalledOnce()
  off()
  vi.clearAllMocks()
})

test('desktop stream filters stale keys and detaches both the listener and the native watcher',()=>{
  const receive=vi.fn()
  const off=subscribePersonalEvents(receive)
  const [key,signal] = bridge.watch.mock.calls[0]
  const [name,send] = bridge.on.mock.calls[0]
  expect(name).toBe('wuwei:personal')
  send({key:'old',frame:'event: cleared\ndata: {}\n\n'})
  send({key,frame:'event: snapshot\ndata: {"messages":[]}\n\n'})
  send({key,frame:'event: delta\ndata: {"text":"one\\ntwo"}\n\n'})
  send({key,frame:'event: cleared\ndata: null\n\n'})
  expect(receive.mock.calls).toEqual([
    [{type:'snapshot',data:{messages:[]}}],[{type:'delta',data:{text:'one\ntwo'}}],[{type:'cleared'}],
  ])
  off()
  expect(bridge.off).toHaveBeenCalledOnce()
  expect(signal.aborted).toBe(true)
})
