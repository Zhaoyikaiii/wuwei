import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {copyText, getBoardExecution, projectFeed} from './api'
import {useDesk} from './desk'
import {getLocale, tr} from './i18n'
import {matchesSession} from './PersonalSessions'
import {localTime, useProjects} from './ProjectControls'
import {projectItems, reviewPeriod, reviewSections} from './projectTasks'
import {reportRows} from './TaskReport'

export function ProjectRecap({project,title,inspect}:{project:string; title:string; inspect:(path:string)=>void}) {
  const desk = useDesk()
  const {log} = useProjects()!
  const [weekly,setWeekly] = useState(false)
  const [copy,setCopy] = useState<{at:number; ok:boolean}>()
  const from = reviewPeriod(weekly,new Date())
  const query = useQuery({
    queryKey:['personal','tracking',desk.root,'recap',project,from,desk.revision],
    retry:false, gcTime:0, refetchOnWindowFocus:false,
    queryFn:async ({signal})=>{
      const feed = await projectFeed(desk.root,true,signal)
      const items = projectItems(desk.schema,feed).filter(t=>!project || t.project===project)
      const links = items.flatMap(row=>row.links.map(link=>({row,link})))
      const records:{path:string; text:string; at:number}[] = []
      let missing = 0
      async function worker() {
        while (!signal.aborted && links.length) {
          const {link,row} = links.shift()!
          try {
            if (link.stale || !link.created_ms) {missing++; continue}
            const data = await getBoardExecution(desk.root,link,signal)
            if (!matchesSession(data,link.agent_id,link.machine,link.created_ms)) {missing++;continue}
            const at = Math.max(0,...data.events.filter(e=>!!data.turn && e.turn===data.turn).map(e=>e.at))
            if (!at || at>Date.now()) {missing++;continue}
            if (at<from) continue
            const evidence = reportRows(data,row.links.some(l=>l!==link && l.state!=='done'))
            const text = [localTime(at)+' · '+row.item.title+' · @'+link.agent_id,...evidence.map(r=>r.label+' · '+r.lines.join('、'))].join('\n')
            records.push({path:row.item.path,text,at})
          } catch {missing++}
        }
      }
      await Promise.all([worker(),worker(),worker()])
      return {items,records:records.sort((a,b)=>b.at-a.at),missing}
    },
  })
  const data = query.data
  const period = weekly ? tr('本周') : tr('今天')
  const date = new Date(from).toLocaleDateString(getLocale())
  const sections = data ? reviewSections(data.items,log,from,query.dataUpdatedAt) : []
  const note = tr('按任务更新时间与本机提醒汇总。执行记录仅包含本期有时间戳的最近一轮。')
  const unavailable = data?.missing ? tr('{0} 个会话缺少可核实的时间或记录',data.missing) : ''
  const name = title+' · '+period+' · '+date
  const heading = tr('执行记录')
  const report = [name,note,...sections.map(({label,rows})=>[label+' ('+rows.length+')',...rows.map(r=>'- '+r.item.title+' · '+tr(r.phase))].join('\n')),
    heading,...(data?.records.map(r=>r.text) ?? []),unavailable].filter(Boolean).join('\n\n')
  return <div className="project-recap">
    <div className="project-inline">
      {[false,true].map(w=><button type="button" key={String(w)} className="plain-button" aria-pressed={w===weekly}
        onClick={()=>{setCopy(undefined);setWeekly(w)}}>{w ? tr('本周') : tr('今天')}</button>)}
      <button type="button" className="text-button" disabled={!data || query.isError || query.isFetching} onClick={()=>{
        const at = query.dataUpdatedAt
        void copyText(report).then(()=>setCopy({at,ok:true}),()=>setCopy({at,ok:false}))
      }}>{query.isFetching ? tr('正在读取…') : copy?.at===query.dataUpdatedAt ? tr(copy.ok ? '已复制' : '复制失败') : tr('复制复盘')}</button>
    </div>
    {query.isError ? <p role="alert">{tr('项目暂时不可用，请刷新后重试')}</p> : !data ? <p>{tr('正在读取…')}</p> : <>
      <h3>{name}</h3><small>{note}</small>
      {sections.map(({label,rows})=><section key={label}><h3>{label} · {rows.length}</h3>
        {rows.map(r=><button type="button" key={r.item.path} onClick={()=>inspect(r.item.path)}>{r.item.title} · {tr(r.phase)}</button>)}
      </section>)}
      <section><h3>{heading} · {data.records.length}</h3>
        {data.records.map((r,i)=><button type="button" key={i} onClick={()=>inspect(r.path)}>{r.text}</button>)}
        {unavailable && <small>{unavailable}</small>}
      </section>
    </>}
  </div>
}
