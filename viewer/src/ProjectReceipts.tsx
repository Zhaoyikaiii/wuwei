import {useQuery} from '@tanstack/react-query'
import {getPersonalChat, type PersonalChatMessage} from './api'
import {tr, type Message} from './i18n'

export type Ticket = {id:string; request:string; agent:string; machine:string}
type Receipt = {label:Message; pending?:boolean; issue?:boolean; detail?:string}

// Requests and replies may be interleaved. A queue acknowledgement, a
// successful send and a successful note update are distinct outcomes.
export function projectReceipt(messages: PersonalChatMessage[], ticket: Ticket): Receipt {
  const user = messages.find(m=>m.role==='user' && m.id===ticket.id &&
    m.request_id===ticket.request && m.agent_id===ticket.agent)
  if (!user) return {label:'未找到回执，请在助手中核对',issue:true}
  const reply = messages.find(m=>m.role==='assistant' && m.turn_id===user.id)
  const sent = reply?.tools?.some(t=>t.name==='host_resume' && t.state==='completed')
  const tracked = reply?.tools?.some(t=>t.name==='host_track' && t.state==='completed')
  if (sent && tracked) return {label:'已送达并开启跟进'}
  if (sent) return {label:'已送达，跟进未确认，请勿重发',issue:true,detail:reply?.content}
  if (user.status==='stopped' || reply?.status==='stopped') return {label:'已停止，请核对会话',issue:true}
  if (!reply && user.status==='queued') return {label:'任务排队中，尚未送达',pending:true}
  if (!reply && user.status==='running') return {label:'正在发送到 Herdr…',pending:true}
  return {label:'未能确认派发结果',issue:true,detail:reply?.content}
}

export function useProjectReceipts(root:string, tickets:Ticket[], busy:boolean) {
  return useQuery({
    queryKey:['project-receipts',root,tickets],
    enabled:!!tickets.length && !busy, gcTime:0, retry:false, refetchOnWindowFocus:false,
    queryFn:async ({signal})=>{
      const byHost = new Map(await Promise.all(Array.from(new Set(tickets.map(t => t.machine)), async machine =>
        [machine, (await getPersonalChat(signal, root, machine)).messages] as const)))
      return new Map(tickets.map(t=>[t.id,projectReceipt(byHost.get(t.machine)!,t)]))
    },
    refetchInterval:q=>q.state.error ? 5000 :
      [...q.state.data?.values() ?? []].some(r=>r.pending) ? 2000 : false,
  })
}

export function ProjectReceipt({ticket,receipt,offline}:{ticket:Ticket; receipt?:Receipt; offline:boolean}) {
  if (!receipt && !offline) return <p role="status">{tr('已提交助手队列 · @{0}',ticket.agent)}</p>
  return <div role={offline || receipt?.issue ? 'alert' : 'status'} className="project-receipt">
    <code>@{ticket.agent}</code> · {offline ? tr('暂时无法刷新回执') : tr(receipt!.label)}
    {!offline && receipt?.detail && <p>{receipt.detail}</p>}
  </div>
}
