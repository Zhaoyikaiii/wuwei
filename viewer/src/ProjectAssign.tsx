import {useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, getBoardExecution, getHerdrSessions, getPersonalChat, sendPersonalChat,
  type BoardExecution, type BoardTracking, type PersonalChatAgent} from './api'
import {tr} from './i18n'
import {useDesk} from './desk'
import {prepareSubmission, type PersonalDraft} from './personalDrafts'
import {matchesSession, sessionState, useSessionList} from './PersonalSessions'
import type {WorkItem} from './projectTasks'
import type {Draft} from './ProjectHub'
import {DiscardDraft} from './DiscardDraft'
import {reportRows} from './TaskReport'
import {ProjectReceipt, useProjectReceipts, type Ticket} from './ProjectReceipts'

const identity = (a: PersonalChatAgent) => JSON.stringify([a.id,a.machine,a.created_ms])
export function assignable(agent: PersonalChatAgent, path: string, source?: string) {
  return agent.herdr && !agent.other_vault && agent.machine && agent.created_ms && agent.id !== source &&
    (!agent.linked_note || agent.linked_note === path) && ['idle','done'].includes(agent.state)
}

export type Handoff = {row:WorkItem; source:BoardTracking}
function handoffText({row, source}: Handoff, data: BoardExecution) {
  const lines = reportRows(data,row.links.some(l => l !== source && l.state !== 'done'))
  return [tr('交接任务 · {0}',row.item.title), tr('来源会话 · @{0}',source.agent_id),
    ...lines.map(r => r.label+'\n'+r.lines.join('\n')),
    tr('待办事项'), tr('核对已有结果，继续未完成的工作，说明验证结果和剩余风险。')].join('\n\n')
}

type Assignment = PersonalDraft & {address:string; hash:string; version?:string; accepted?:Ticket; issue?:string}
export type AssignmentDraft = {assign?:Record<string,Assignment>; sync:boolean; saving?:boolean}
type Props = Draft<AssignmentDraft> & {items:WorkItem[]; handoff?:Handoff; busy:boolean}

export function ProjectAssign(props: Props) {
  const desk = useDesk()
  const {handoff,draft} = props
  const {source, row} = handoff ?? {}
  const data = useQuery({
    queryKey:['project-handoff',desk.root,source?.path,source?.machine,source?.agent_id,source?.created_ms],
    enabled:!!source, gcTime:0, retry:false, refetchOnWindowFocus:false,
    queryFn:async ({signal}) => {
      const result = await getBoardExecution(desk.root,source!,signal)
      if (!matchesSession(result,source!.agent_id,source!.machine,source!.created_ms) || !result.handoff_version) throw Error(tr('跟进记录已变化'))
      return result
    },
  })
  if (handoff && !data.data && !draft.assign) return <p role="status">{data.isError ? <>
    {tr('无法读取交接记录，请刷新后重试')}
    <button type="button" className="text-button" onClick={()=>void data.refetch()}>{tr('重试')}</button>
  </> : tr('正在读取…')}</p>
  return <AssignmentForm {...props}
    initial={handoff && row && data.data ? {[row.item.path]:{text:handoffText(handoff,data.data), address:'',
      hash:row.item.content_hash || '',version:data.data.handoff_version}} : {}} />
}

function AssignmentForm({items, handoff, busy, draft, update:edit, discard, initial}: Props & {initial:Record<string,Assignment>}) {
  const desk = useDesk()
  const cache = useQueryClient()
  const {sessions,loading,error} = useSessionList(true,'')
  const {assign=initial,sync} = draft
  const [confirm,setConfirm] = useState(false)
  const tickets = Object.values(assign).flatMap(a=>a.accepted ? [a.accepted] : [])
  const receipts = useProjectReceipts(desk.root,tickets,busy)
  const delivered = tickets.length > 0 && tickets.every(t=>{
    const receipt = receipts.data?.get(t.id)
    return receipt && !receipt.pending && !receipt.issue
  })
  const update = (path:string, patch:Partial<Assignment>) => edit(({assign:current=initial}) => ({
    assign:{...current,[path]:{...current[path],...patch}},
  }))
  const chosen = Object.entries(assign).filter(([,a]) => !a.accepted)
  const addresses = new Set(Object.values(assign).map(a=>a.address))
  const byPath = new Map(items.map(t=>[t.item.path,t]))
  const available = items.filter(t => (!handoff || t.item.path === handoff.row.item.path) &&
    (assign[t.item.path] || (t.item.value !== 'done' && !t.waiting && t.item.content_hash)))
  const missing = chosen.some(([path])=>!byPath.has(path))
  const hasSession = sessions.some(a=>assignable(a,handoff?.row.item.path ?? a.linked_note ?? '',handoff?.source.agent_id) &&
    (!a.linked_note || byPath.has(a.linked_note)))
  const current = !handoff || byPath.get(handoff.row.item.path)?.links.some(l=>!l.stale &&
    l.agent_id===handoff.source.agent_id && l.machine===handoff.source.machine && l.created_ms===handoff.source.created_ms)
  const valid = current && chosen.length > 0 && addresses.size === Object.keys(assign).length && !error && chosen.every(([path,a]) => {
    const t = byPath.get(path)
    return t && t.item.value !== 'done' && !t.waiting && t.item.content_hash === a.hash && a.text.trim() &&
      sessions.some(s=>identity(s)===a.address && assignable(s,path,handoff?.source.agent_id))
  })
  async function submit() {
    if (!valid || !confirm || busy) return
    edit({saving:true,assign})
    try {
      const roster = await getHerdrSessions()
      for (const [path, a] of chosen) {
        try {
          const agent = roster.agents.find(s => identity(s)===a.address && assignable(s,path,handoff?.source.agent_id))
          if (!agent || !agent.created_ms || !a.hash) throw Error(tr('会话状态已变化，请重新选择'))
          if (desk.drafts.hasPending(path)) throw Error(tr('请先处理笔记的草稿或冲突'))
          if (handoff) {
            const source = handoff.source
            const latest = await getBoardExecution(desk.root,source)
            if (!a.version || latest.handoff_version!==a.version ||
                !matchesSession(latest,source.agent_id,source.machine,source.created_ms)) {
              throw Error(tr('来源会话有新进展，请返回任务清单重新交接'))
            }
          }
          const status = byPath.get(path)?.item.value
          const {req,original} = prepareSubmission(a,{message:a.text.trim(), agent_id:agent.id, exclude_context:true,
            board_follow:{path,root:desk.root,machine:agent.machine,created_ms:agent.created_ms,project_version:a.hash,
              handoff_from:handoff?.source.agent_id,handoff_version:a.version,
              sync_status:sync && !byPath.get(path)?.links.some(l=>l.sync_status) && status && ['todo','in_progress','blocked'].includes(status) ? status : undefined}})
          update(path,{retry:original.retry,issue:undefined})
          const response = await sendPersonalChat(req, undefined, agent.machine).catch(async e => {
            if (e instanceof Error && 'status' in e && e.status===409) throw e
            const receipt = await getPersonalChat(AbortSignal.timeout(3000),desk.root,agent.machine).catch(()=>undefined)
            const user_message = receipt?.messages.find(m=>m.role==='user' && m.request_id===req.request_id && m.content===req.message)
            if (!user_message) throw e
            return {user_message}
          })
          const user = response.user_message
          if (!user?.id || user.request_id!==req.request_id || user.agent_id!==agent.id) throw Error(tr('未能确认派发结果'))
          update(path,{accepted:{id:user.id, request:req.request_id, agent:agent.id, machine:agent.machine}})
        } catch(e) { update(path,{issue:errorText(e)}) }
      }
    } catch(e) { for (const [path] of chosen) update(path,{issue:errorText(e)}) }
    finally {
      edit({saving:false})
      setConfirm(false)
      void cache.invalidateQueries({queryKey:['personal','tracking',desk.root]})
    }
  }
  return <div className="project-assign">
    <p>{handoff ? tr('核对交接说明，选择另一会话。原会话会保留。') : tr('每项任务选择一个不同的空闲会话。前置未完成的任务暂不可选。')}</p>
    {error ? <p role="alert">{tr('Herdr 暂时无法连接')}</p> : loading ? <p>{tr('正在读取…')}</p> :
      !hasSession && <p>{tr('没有可用的空闲会话')}</p>}
    {!handoff && missing && <p role="alert">{tr('部分所选任务已不可用')}
      <button type="button" disabled={busy} className="text-button" onClick={()=>{
        edit({assign:Object.fromEntries(Object.entries(assign).filter(([path,a])=>a.accepted || byPath.has(path)))})
        setConfirm(false)
      }}>{tr('移除不可用任务')}</button>
    </p>}
    {!available.length && <p>{tr('暂无可分派的任务')}</p>}
    {available.map(({item,waiting}) => {
      const path = item.path, a = assign[path]
      if (confirm && !a) return null
      const locked = busy || confirm || !!a?.accepted
      return <div className="project-step" key={path}>
        <label className="project-inline">
          <input type="checkbox" checked={!!a} disabled={locked || !!handoff} onChange={e => {
            if (e.target.checked) update(path,{address:'', hash:item.content_hash || '',text:tr('请完成「{0}」，说明交付内容和验证结果。',item.title)})
            else {const next = {...assign}; delete next[path]; edit({assign:next})}
          }} />{item.title || <span className="ui-meta">{path}</span>}</label>
        {a?.accepted ? <ProjectReceipt ticket={a.accepted} receipt={receipts.data?.get(a.accepted.id)} offline={receipts.isError} /> : a && <>
          <select value={a.address} aria-label={tr('执行会话 · {0}',item.title)} disabled={locked} onChange={e=>update(path,{address:e.target.value})}>
            <option value="">{tr('选择执行会话')}</option>
            {sessions.filter(s=>assignable(s,path,handoff?.source.agent_id) || identity(s)===a.address).map(s=>
              <option key={identity(s)} value={identity(s)} disabled={identity(s)!==a.address && addresses.has(identity(s))}>
                @{s.id} · {tr(sessionState(s.state).label)} {s.title}</option>)}
          </select>
          <textarea rows={handoff ? 9 : 3} aria-label={tr('执行说明')} value={a.text} readOnly={locked} onChange={e=>update(path,{text:e.target.value})} />
          {(waiting || item.value==='done' || item.content_hash!==a.hash) && <p role="alert">
            {waiting ? tr('等待前置') : item.value==='done' ? tr('已完成') : tr('任务已变化，请核对执行说明。')}
            {!waiting && item.value!=='done' && item.content_hash && <button type="button" className="text-button" disabled={busy}
              onClick={()=>{update(path,{hash:item.content_hash});setConfirm(false)}}>{tr('更新任务版本')}</button>}
          </p>}
          {a.issue && <p role="alert">{a.issue}</p>}
        </>}
      </div>
    })}
    {Object.entries(assign).map(([path,a])=>a.accepted && !byPath.has(path) && <div className="project-step" key={path}>
      <code>{path}</code>
      <ProjectReceipt ticket={a.accepted} receipt={receipts.data?.get(a.accepted.id)} offline={receipts.isError} />
    </div>)}
    {!!tickets.length && <p>{tr('可在个人助手查看送达回执和失败原因。')}
      <button type="button" className="text-button" disabled={busy || receipts.isFetching}
        onClick={()=>void receipts.refetch()}>{tr('刷新回执')}</button></p>}
    {chosen.length > 0 && <>
      {!current && <p role="alert">{tr('来源会话已变化，请重新发起交接')}</p>}
      <label className="project-inline"><input type="checkbox" checked={sync} disabled={busy || confirm}
        onChange={e=>edit({sync:e.target.checked})} />{tr('同步进行中和阻塞状态，保留已有同步会话')}</label>
      <p>{tr('仅发送上方说明，进度写入任务笔记。完成仍需验收。')}</p>
      <div className="project-inline">
        {confirm && <button type="button" className="text-button" disabled={busy} onClick={()=>setConfirm(false)}>{tr('返回修改')}</button>}
        <button type="button" className="primary-button" disabled={!valid || busy} onClick={()=>confirm ? void submit() : setConfirm(true)}>
          {confirm ? tr('确认派发 {0} 项',chosen.length) : tr('核对派发内容')}</button>
      </div>
    </>}
    {draft.assign && (!!chosen.length || !!tickets.length) && (!chosen.length && delivered ?
      <button type="button" className="text-button" disabled={busy} onClick={discard}>{tr('完成')}</button> :
      <DiscardDraft disabled={busy} discard={() => {discard(); setConfirm(false)}}/>)}
  </div>
}
