// @vitest-environment jsdom
import {expect, test} from 'vitest'
import {parse} from 'yaml'
import {assignable} from '../src/ProjectAssign'
import {projectReceipt} from '../src/ProjectReceipts'
import {splitGoal, stepNote, stepPath} from '../src/ProjectPlan'
import {blockDelay, coversInbox, delayTask, emptyTaskLog, observeTasks, projectItems, readTaskLog, reviewPeriod, reviewSections, taskLogKey} from '../src/projectTasks'
import type {ProjectTask, BoardTracking, PersonalChatAgent} from '../src/api'

const schema = {entities:[{entity:'task',match:{},required_headings:['检查'],properties:{
  status:{type:'enum',values:['todo','in_progress','done','blocked']},
}}]}
const row = (name:string,value='todo'):ProjectTask=>({title:name,path:name+'.md',entity:'task',value,content_hash:name+'-v1'})
const tracked = (state:string):BoardTracking=>({path:'A.md',agent_id:'t1',machine:'lab',created_ms:7,state})
const items = (tasks:ProjectTask[],links:BoardTracking[]=[])=>projectItems(schema,{tasks,links,projects:{}})

test('release only when all prerequisites are visible and complete, with one reminder and no auto-start',()=>{
  const task={...row('C'),dependencies:['A.md','B.md']}
  let log=emptyTaskLog()
  for (const tasks of [[task],[row('A','done'),task],[row('A','done'),row('B'),task]]) {
    const rows=items(tasks)
    expect(rows.at(-1)?.waiting).toBe(true)
    log=observeTasks(log,rows,10)
    expect(log.reminders).toEqual([])
  }
  const unlocked=items([row('A','done'),row('B','done'),task])
  expect(unlocked[2].phase).toBe('待办')
  log=observeTasks(log,unlocked,20)
  expect(log.reminders.map(r=>r.reason)).toEqual(['已完成','前置已完成'])
  expect(observeTasks(log,unlocked,25)).toBe(log)
  expect(items([{...task,dependencies:[],unresolved:true}])[0].waiting).toBe(true)
  expect(observeTasks(log,[],30).reminders).toEqual([])
})

test('track blocked duration without polling duplicates, respect muted sessions and report nonzero exits',()=>{
  const active=items([row('A','in_progress')],[tracked('working')])
  const blocked=items([row('A','blocked')],[tracked('permission')])
  const log=observeTasks(emptyTaskLog(),active,1)
  const first=observeTasks(log,blocked,3)
  expect(first.reminders[0].reason).toBe('等待授权')
  expect(observeTasks(first,blocked,blockDelay+2)).toBe(first)
  const late=observeTasks(first,blocked,blockDelay+3)
  expect(late.reminders.map(r=>r.reason)).toEqual(['长时间受阻','等待授权'])
  expect(late.reminders[1].read).toBe(true)
  expect(observeTasks(late,blocked,3*blockDelay)).toBe(late)
  expect(observeTasks(log,blocked,3,new Set(['t1'])).reminders).toEqual([])
  const failed=items([row('A')],[{...tracked('finished'),failed:true}])
  expect(observeTasks(late,failed,4*blockDelay).reminders[0].reason).toBe('异常退出')
  expect(observeTasks(log,items([row('A','in_progress')],[tracked('done')]),6).reminders[0].reason).toBe('待验收')
})

test('snooze survives reload per vault, reappears once when due and clears when the note is gone',()=>{
  const rows=items([row('A')])
  const log=delayTask(observeTasks(emptyTaskLog(),rows,1),'A.md',500)
  localStorage.setItem(taskLogKey('/one'),JSON.stringify(log))
  expect(readTaskLog('/one').later).toEqual({'A.md':500})
  expect(readTaskLog('/two').later).toEqual({})
  const blocked=items([row('A')],[tracked('permission')])
  const paused=observeTasks(log,blocked,400)
  expect(paused.reminders).toEqual([])
  const next=observeTasks(paused,blocked,500)
  expect(next.later).toEqual({})
  expect(next.reminders.map(r=>r.reason)).toEqual(['提醒到期'])
  expect(observeTasks(next,blocked,501)).toBe(next)
  expect(observeTasks(paused,[],501).later).toEqual({})
  expect(delayTask(paused,'A.md').later).toEqual({})
  localStorage.setItem(taskLogKey('/one'),'{')
  expect(readTaskLog('/one')).toEqual(emptyTaskLog())
})

test('weekly reports start on local Monday and distinguish updates from current state',()=>{
  const now=new Date(2026,11,27,19)
  const week=reviewPeriod(true,now)
  expect(new Date(week)).toEqual(new Date(2026,11,21))
  const rows=items([{...row('A','done'),modified:week},row('B','blocked'),row('C')])
  const log=emptyTaskLog()
  log.reminders.push({path:'C.md',at:+now,reason:'提醒到期'})
  const sections=(weekly:boolean)=>reviewSections(rows,log,reviewPeriod(weekly,now),+now).map(s=>s.rows.map(t=>t.item.path))
  expect(sections(false)).toEqual([[],['C.md'],['B.md'],['C.md']])
  expect(sections(true)).toEqual([['A.md'],['C.md'],['B.md'],['C.md']])
})

test('plan steps link to earlier notes and serialize schema fields and filenames safely',()=>{
  const steps=splitGoal('交付报告')
  expect(steps.map(t=>t.after)).toEqual([-1,0,1])
  expect(splitGoal('编写\n然后测试').map(s=>s.title)).toEqual(['编写','测试'])
  const path=stepPath('任务/','../目标: "[标题]"')
  expect(path).toBe('任务/目标 标题.md')
  const note=stepNote(schema,steps[1],path,'发布: 项目.md','任务/准备.md')
  expect(parse(note.split('---')[1])).toEqual({kind:'task',status:'todo',belongs_to:'[[/发布: 项目.md]]',depends_on:'[[/任务/准备.md]]'})
  expect(note).toContain('## 检查')
})

test('assignment requires a fresh idle session, a compatible link and a different handoff destination',()=>{
  const agent:PersonalChatAgent={id:'t1',herdr:true,machine:'lab',created_ms:7,state:'idle',title:'worker',provider:'codex'}
  expect(assignable(agent,'A.md')).toBe(true)
  expect(assignable(agent,'A.md','t1')).toBe(false)
  expect(assignable({...agent,state:'permission'},'A.md')).toBe(false)
  expect(assignable({...agent,state:'live'},'A.md')).toBe(false)
  expect(assignable({...agent,state:'done'},'A.md')).toBe(true)
  expect(assignable({...agent,linked_note:'B.md'},'A.md')).toBe(false)
  expect(assignable({...agent,other_vault:true},'A.md')).toBe(false)
  expect(assignable({...agent,created_ms:0},'A.md')).toBeFalsy()
})

test('muting one group leaves unrelated permission prompts visible and snoozed work can finish silently',()=>{
  const tasks = [row('A','in_progress')]
  const quiet = {...tracked('working'),agent_id:'quiet'}
  const log = observeTasks(emptyTaskLog(),items(tasks,[quiet,tracked('working')]),1)
  const muted = new Set(['quiet'])
  const alert = observeTasks(log,items(tasks,[quiet,tracked('permission')]),2,muted)
  expect(alert.reminders.map(r=>r.reason)).toEqual(['等待授权'])
  const other = observeTasks(log,items(tasks,[{...quiet,state:'permission'},tracked('working')]),2,muted)
  expect(other.reminders).toEqual([])
  const paused = delayTask(log,'A.md',300)
  const done = observeTasks(paused,items([row('A','done')]),3)
  expect(done.reminders).toEqual([])
  expect(done.later).toEqual({})
  expect(observeTasks(done,items([row('A','done')]),400)).toBe(done)
})

test('only suppress an inbox banner when muted, snoozed or showing the matching task notification',()=>{
  const current=items([row('A')],[tracked('permission')])[0]
  const log=observeTasks(emptyTaskLog(),[current],10)
  expect(coversInbox(log,current,'t1','blocked',0)).toBe(false)
  expect(coversInbox({...log,quiet:true},current,'t1','blocked',0)).toBe(true)
  expect(coversInbox(delayTask(log,'A.md',100),current,'t1','blocked',0)).toBe(true)
  const prior=observeTasks(emptyTaskLog(),items([row('A')],[tracked('working')]),1)
  const notified=observeTasks(prior,[current],10)
  expect(coversInbox(notified,current,'t1','blocked',10)).toBe(true)
  expect(coversInbox(notified,current,'t1','error',10)).toBe(false)
  expect(coversInbox(notified,current,'t1','blocked',0)).toBe(false)
})

test('project receipts distinguish tracking failures and never infer delivery from the agent name or reply text',()=>{
  const ticket = {id:'turn-1',request:'req-1',agent:'t1',machine:'local'}
  const user = {role:'user',id:ticket.id,request_id:ticket.request,agent_id:'t1',content:'do it',time:''} as const
  const reply = {role:'assistant',turn_id:user.id,id:'reply',content:'已发送',time:'',status:'error'} as const
  const sent = {name:'host_resume',state:'completed',started_ms:1} as const
  const queued = {...user,status:'queued'} as const
  expect(projectReceipt([queued,{...reply,turn_id:'turn-2',tools:[sent]}],ticket).pending).toBe(true)
  expect(projectReceipt([{...user,agent_id:'t2'},reply],ticket).issue).toBe(true)
  expect(projectReceipt([{...user,status:'stopped'}],ticket).label).toBe('已停止，请核对会话')
  expect(projectReceipt([user,reply],ticket).label).toBe('未能确认派发结果')
  const failed = {...sent,name:'host_track',state:'failed'} as const
  expect(projectReceipt([user,{...reply,tools:[sent,failed]}],ticket).label).toBe('已送达，跟进未确认，请勿重发')
  expect(projectReceipt([user,{...reply,status:'done',tools:[sent,{...sent,name:'host_track'}]}],ticket).label).toBe('已送达并开启跟进')
})
