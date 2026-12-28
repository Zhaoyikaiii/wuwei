// @vitest-environment jsdom
import {act, type ComponentProps} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import * as api from '../src/api'
import {Desk, useWorkspace} from '../src/desk'
import {setLanguage} from '../src/i18n'
import {ProjectButton} from '../src/ProjectControls'
import {ProjectHub} from '../src/ProjectHub'
import {WorkspaceDrafts} from '../src/WorkspaceDrafts'

let client:QueryClient, root:Root, feed:api.ProjectFeed
const inbox = {rows:[],log:{muted:[]}} as unknown as ComponentProps<typeof ProjectHub>['inbox']
const schema = {entities:[{entity:'task',match:{path:'tasks/**'},properties:{
  status:{type:'enum',values:['todo','in_progress','done']},
}}]}
const agents = ['a','b'].map(id=>({id,machine:'lab',created_ms:4,state:'idle',herdr:true,provider:'codex'}))
const chat = {state:'idle' as const,active_turn_id:'',activity:'',queued_count:0,streaming_text:''}
function Fixture({vault}:{vault:string}) {
  const desk = useWorkspace('', 'default',{revision:1},[],vi.fn(),vi.fn(),vi.fn(),vi.fn(),vi.fn(),vi.fn())
  return <Desk value={{...desk,root:vault,workspaceReady:true,schema}}>
    <ProjectHub inbox={inbox} openNote={vi.fn()} follow={vi.fn()}><ProjectButton /></ProjectHub>
  </Desk>
}
const el = (selector:string) => document.querySelector<HTMLElement>(selector)!
const button = (name:string) => Array.from(document.querySelectorAll('button')).find(b=>b.textContent===name || b.getAttribute('aria-label')===name)
const settle = () => act(async () => { await new Promise(resolve=>setTimeout(resolve,5)) })
const click = (name:string) => act(async () => button(name)!.click())
const change = (selector:string,value:string) => act(async () => {
  const field = el(selector)
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value')!.set!.call(field,value)
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input',{bubbles:true}))
})
const project = (path:string) => change('[aria-label="筛选项目"]',path)
async function open(vault='first') {
  await act(async () => root.render(<QueryClientProvider client={client}><WorkspaceDrafts><Fixture vault={vault} /></WorkspaceDrafts></QueryClientProvider>))
  await settle()
  await click('项目总览')
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  setLanguage('zh-CN')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  HTMLDialogElement.prototype.showModal = function () { this.open=true }
  HTMLDialogElement.prototype.close = function () { this.open=false }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  client = new QueryClient()
  feed = {projects:{'p.md':'P','q.md':'Q'},links:[],tasks:['A','B'].map(title=>({
    path:'tasks/'+title+'.md',title,entity:'task',value:'todo',content_hash:'v1',project:'p.md',
  }))}
  vi.spyOn(api,'projectFeed').mockImplementation(async ()=>feed)
  vi.spyOn(api,'getHerdrSessions').mockResolvedValue({agents})
  vi.spyOn(api,'getPersonalChat').mockResolvedValue({...chat,messages:[]})
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a partial plan survives dismissal, tab, project and vault switches and only retries missing notes',async()=>{
  vi.spyOn(api,'validateProjectPlan').mockResolvedValue({invalid_path:''})
  let fail!:(error:Error)=>void
  const saved = {path:'tasks/First.md',updated:true,content_hash:'new'}
  const create = vi.spyOn(api,'createDocument').mockResolvedValueOnce(saved)
    .mockImplementationOnce(()=>new Promise((_,reject)=>{fail=reject})).mockResolvedValue({...saved,path:'tasks/Second.md'})
  await open()
  await project('p.md')
  await click('拆解目标')
  await change('.project-plan textarea','First\nSecond')
  await click('本地拆解')
  await change('.project-step + .project-step textarea','edited')
  await click('创建 2 条任务笔记')
  expect(create).toHaveBeenCalledTimes(2)
  await act(async () => { el('.project-hub').dispatchEvent(new Event('cancel',{cancelable:true})) })
  expect(el('.project-hub')).toBeNull()
  await act(async () => fail(Error('disk full')))
  expect(el('.project-hub')).toBeNull()
  await open('second')
  await project('p.md')
  await click('拆解目标')
  expect(el('.project-step')).toBeNull()
  await open()
  await project('p.md')
  await click('拆解目标')
  await project('q.md')
  expect(el('.project-step')).toBeNull()
  await project('p.md')
  await click('任务清单')
  await click('拆解目标')
  expect(el('.project-plan').textContent).toContain('disk full')
  expect(el('.project-plan').textContent).toContain('✓ tasks/First.md')
  expect((el('.project-step + .project-step textarea') as HTMLTextAreaElement).value).toBe('edited')
  await click('创建 1 条任务笔记')
  expect(create.mock.calls.map(([,note])=>note.path)).toEqual(['tasks/First.md','tasks/Second.md','tasks/Second.md'])
  await click('拆解目标')
  expect(el('.project-step')).toBeNull()
})

test('stale assignments keep edits, and late receipts lock submitted tasks across closing and switching',async()=>{
  let release!:()=>void
  const response = new Promise<void>(resolve=>{release=resolve})
  const messages:api.PersonalChatMessage[] = []
  const send = vi.spyOn(api,'sendPersonalChat').mockImplementation(async req=>{
    if (req.agent_id==='b') await response
    const user:api.PersonalChatMessage = {id:'ticket-'+req.agent_id,agent_id:req.agent_id,role:'user',request_id:req.request_id,
      content:req.message,time:'',status:'running'}
    messages.push(user)
    return {...chat,status:'running',messages,user_message:user}
  })
  vi.mocked(api.getPersonalChat).mockResolvedValue({...chat,messages})
  await open()
  await project('p.md')
  await click('批量分派')
  await settle()
  for (const [i,agent] of agents.entries()) {
    const step = i ? '.project-step + .project-step' : '.project-step'
    await act(async () => el(step+' input').click())
    await change(step+' select',JSON.stringify([agent.id,agent.machine,agent.created_ms]))
    await change(step+' textarea','Assign '+agent.id)
  }
  await project('q.md')
  await project('p.md')
  await click('任务清单')
  feed = {...feed,tasks:feed.tasks.map((t,i)=>i ? t : {...t,content_hash:'v2'})}
  await click('刷新项目')
  await settle()
  await click('批量分派')
  await settle()
  await click('更新任务版本')
  await click('核对派发内容')
  await click('确认派发 2 项')
  expect(send.mock.calls[0][0]).toMatchObject({message:'Assign a',board_follow:{project_version:'v2'}})
  expect(send).toHaveBeenCalledTimes(2)
  await click('关闭')
  expect(el('.project-hub')).toBeNull()
  await act(async () => release())
  expect(el('.project-hub')).toBeNull()
  await click('项目总览')
  await click('批量分派')
  await settle()
  expect(document.querySelectorAll('.project-receipt')).toHaveLength(2)
  expect(api.getPersonalChat).toHaveBeenCalledWith(expect.any(AbortSignal),'first','lab')
  expect(el('.project-assign').textContent).toContain('正在发送到 Herdr')
  expect(el('.project-assign textarea')).toBeNull()
  expect(send).toHaveBeenCalledTimes(2)
})

test('a version refresh preserves the retry key for the same payload, never for a different revision',async()=>{
  const send = vi.spyOn(api,'sendPersonalChat').mockRejectedValue(Error('no response'))
  await open()
  await click('批量分派')
  await settle()
  await act(async()=>el('.project-step input').click())
  await change('.project-step select',JSON.stringify(['a','lab',4]))
  await change('.project-step textarea','Keep these instructions')
  const submit = async () => {
    await click('核对派发内容')
    await click('确认派发 1 项')
    await settle()
  }
  const refresh = async (hash:string) => {
    feed = {...feed,tasks:feed.tasks.map(t=>({...t,content_hash:hash}))}
    await click('刷新项目')
    await settle()
    await click('更新任务版本')
  }
  await submit()
  expect(api.getPersonalChat).toHaveBeenCalledWith(expect.any(AbortSignal),'first','lab')
  await click('任务清单')
  await click('批量分派')
  await settle()
  await refresh('v2')
  await refresh('v1')
  await submit()
  await refresh('v2')
  await submit()
  const requests = send.mock.calls.map(([req])=>req)
  expect(requests).toHaveLength(3)
  expect(requests[1].request_id).toBe(requests[0].request_id)
  expect(requests[2].request_id).not.toBe(requests[0].request_id)
  expect(requests.every(req=>req.message==='Keep these instructions')).toBe(true)
})

test('undoing a move never offers the reverse of the undo',async()=>{
  const move = vi.spyOn(api,'moveBoardCards').mockResolvedValue({results:[{path:'tasks/A.md',updated:true,content_hash:'v2'}]})
  await open()
  await change('.project-row select','done')
  await settle()
  const undo = button('撤销移列')!
  await act(async()=>{undo.click();undo.click()})
  await settle()
  expect(move.mock.calls.map(([,req])=>req.moves[0].to)).toEqual(['done','todo'])
  expect(el('.project-content').textContent).toContain('已撤销移列')
  expect(button('撤销移列')).toBeUndefined()
})
