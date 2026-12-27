import {useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, projectFeed, type BoardTracking} from './api'
import {completion} from './briefing'
import {useDesk} from './desk'
import {tr} from './i18n'
import {Icon} from './Icon'
import type {useHerdrInbox} from './Inbox'
import {inboxKey} from './inboxModel'
import {canMove} from './kanban'
import {KanbanReview, type FollowTask, type TaskReview} from './KanbanReview'
import {reverseMoves, writeBoardMoves} from './KanbanSelection'
import {trackingLabel} from './KanbanTask'
import type {BoardMoveRequest} from './mygo'
import {PermissionTerminal} from './PermissionTerminal'
import {ProjectAssign, type AssignmentDraft, type Handoff} from './ProjectAssign'
import {DelayTask, localTime, ProjectControls, useProjects, type ProjectTab} from './ProjectControls'
import {ProjectPlan, type PlanDraft} from './ProjectPlan'
import {ProjectRecap} from './ProjectRecap'
import {coversInbox, delayTask, observeTasks, projectItems, readTaskLog, taskLogKey, type TaskLog, type WorkItem} from './projectTasks'
import {propertyRuleFor} from './queryBuilder'
import {Modal} from './Search'
import {TaskPermission} from './TaskPermission'

type Actions = {openNote:(path:string)=>void; follow:FollowTask}
type Inbox = ReturnType<typeof useHerdrInbox>
const tabs: ProjectTab[] = ['任务清单','任务提醒','拆解目标','批量分派','项目复盘']
const initial = (root:string) => ({root, log:readTaskLog(root),
  tab:new URLSearchParams(location.search).get('view') === 'tasks' ? tabs[0] : undefined as ProjectTab | undefined,
  alert:0, project:''})

// Keep edits and late responses in the hub, scoped to the form that started them.
export type Draft<T> = {
  draft:T
  update:(change:Partial<T> | ((current:T)=>Partial<T>))=>void
  discard:()=>void
}
function useDrafts<T extends object>(empty:T) {
  const [drafts,setDrafts] = useState<Record<string,T>>({})
  return (key:string):Draft<T> => ({
    draft:drafts[key] ?? empty,
    update:change=>setDrafts(all=>{
      const current = all[key] ?? empty
      return {...all,[key]:{...current,...(typeof change==='function' ? change(current) : change)}}
    }),
    discard:()=>setDrafts(all=>{
      const next = {...all}
      delete next[key]
      return next
    }),
  })
}

export function ProjectHub({children, inbox, inline, ...actions}: Actions & {children?:ReactNode; inbox:Inbox; inline?:boolean}) {
  const desk = useDesk()
  const {root,workspaceReady,revision} = desk
  const [state, set] = useState(()=>initial(root))
  const plans = useDrafts<PlanDraft>({goal:'',steps:[],issue:''})
  const assignments = useDrafts<AssignmentDraft>({sync:true})
  if (root !== state.root) set(initial(root))
  const {log, alert} = state
  const tab = state.tab ?? (inline ? tabs[0] : undefined)
  const enabled = !!root && workspaceReady
  const query = useQuery({
    queryKey:['personal','tracking',root,'projects'],
    queryFn:({signal})=>projectFeed(root,false,signal), enabled, retry:false, gcTime:0,
    refetchInterval:30000, refetchIntervalInBackground:true,
  })
  const {refetch,data,dataUpdatedAt,isError} = query
  useEffect(()=>{
    if (enabled) void refetch({cancelRefetch:false})
  },[enabled,refetch,revision])
  const valid = enabled && !isError && Array.isArray(data?.tasks)
  const rows = useMemo(()=>projectItems(desk.schema,valid ? data : undefined),[desk.schema,valid,data])
  const byPath = useMemo(()=>new Map(rows.map(t=>[t.item.path,t])),[rows])
  const save = (next:TaskLog, banner=0) => {
    if (next===log) return
    set(s=>({...s,log:next,alert:banner}))
    try { localStorage.setItem(taskLogKey(root),JSON.stringify(next)) } catch { /* Session only. */ }
  }
  useEffect(()=>{
    const sync = (event:StorageEvent) => {
      if (event.key===taskLogKey(root)) set(s=>({...s,log:readTaskLog(root),alert:0}))
    }
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[root])
  const observe = useEffectEvent(()=>{
    if (!valid) return
    const muted = new Set(inbox.rows.filter(r=>r.current_vault && inbox.log.muted.includes(r.terminal.group_id || '')).map(r=>r.terminal.address))
    const now = Date.now()
    const next = observeTasks(log,rows,now,muted)
    if (next===log) return
    const latest = next.reminders[0]
    save(next, !next.quiet && !tab && latest?.at===now ? now : 0)
  })
  useEffect(()=>{ if (valid) observe() },[valid,rows,dataUpdatedAt])
  useEffect(()=>{
    const due = Math.min(...Object.values(log.later))
    if (!valid || !Number.isFinite(due)) return
    const id = window.setTimeout(()=>observe(),Math.min(2147483647,Math.max(0,due-Date.now())))
    return ()=>clearTimeout(id)
  },[valid,log.later])
  useEffect(()=>{
    if (!alert) return
    const id = window.setTimeout(()=>set(s=>({...s,alert:0})),6500)
    return ()=>clearTimeout(id)
  },[alert])
  const unread = log.reminders.filter(r=>!r.read && byPath.has(r.path))
  const show = (tab?:ProjectTab)=>set(s=>({...s,tab,alert:0}))
  const read = (paths:Set<string>)=>{
    if (unread.some(r=>paths.has(r.path))) save({...log,reminders:log.reminders.map(r=>paths.has(r.path) ? {...r,read:true} : r)})
  }
  const latest = unread.find(r=>r.at===alert)
  const subject = latest && byPath.get(latest.path)
  const linked = new Map(rows.flatMap(row=>row.links.filter(l=>!l.stale).map(l=>[l.agent_id, row] as const)))
  const managed = new Set(inbox.rows.filter(r=>r.current_vault &&
    coversInbox(log,linked.get(r.terminal.address),r.terminal.address,r.status,alert)).map(r=>inboxKey(r.terminal)))
  const controls = enabled ? {log,count:unread.length,tab,show,managed,
    later:(path:string,until?:number)=>save(delayTask(log,path,until))} : undefined
  const overview = enabled && tab && <Overview key={root} inline={inline} tab={tab} show={show} rows={rows} byPath={byPath} {...actions}
    plans={plans} assignments={assignments} filter={state.project} setProject={project=>set(s=>({...s,project}))}
    projects={valid ? data!.projects : {}} loading={query.isLoading} error={!valid && !query.isLoading}
    refresh={()=>void refetch()} read={read} quiet={()=>save({...log,quiet:!log.quiet})} />
  return <ProjectControls value={controls}>
    {children}
    {subject && latest && !tab && (!inbox.alert || managed.has(inbox.alert.key)) && <button type="button" className="inbox-banner project-banner" aria-live="polite"
      onClick={()=>show('任务提醒')}>{tr(latest.reason)} · {subject.item.title || latest.path}{unread.length>1 && ' +' + (unread.length-1)}</button>}
    {inline ? overview : overview && createPortal(overview,document.body)}
  </ProjectControls>
}

type Props = Actions & {
  inline?:boolean
  plans:(key:string)=>Draft<PlanDraft>; assignments:(key:string)=>Draft<AssignmentDraft>
  filter:string; setProject:(project:string)=>void
  tab:ProjectTab; show:(tab?:ProjectTab)=>void; rows:WorkItem[]; byPath:Map<string,WorkItem>
  projects:Record<string,string>; error:boolean; loading:boolean; refresh:()=>void
  read:(paths:Set<string>)=>void; quiet:()=>void
}
function Overview({inline,tab,show,rows,byPath,projects,loading,error,refresh,read,quiet,openNote,follow,
  filter,setProject,plans,assignments}:Props) {
  const {log,count} = useProjects()!
  const desk = useDesk()
  const cache = useQueryClient()
  const [search,setSearch] = useState('')
  const [handoff,setHandoff] = useState<Handoff>()
  const [review,setReview] = useState<TaskReview>()
  const only = Object.keys(projects).length===1 ? Object.keys(projects)[0] : ''
  const common = only && rows.every(t=>t.project===only)
  const project = filter || (common ? only : '')
  const key = JSON.stringify([desk.root,project])
  const assignKey = handoff ? JSON.stringify([desk.root,handoff.row.project,handoff.row.item.path,
    handoff.source.machine,handoff.source.agent_id,handoff.source.created_ms]) : key
  const plan = plans(key), assignment = assignments(assignKey)
  const saving = tab==='拆解目标' ? plan.draft.saving : tab==='批量分派' && assignment.draft.saving
  const move = useMutation({
    retry:false, gcTime:0, networkMode:'always',
    mutationFn:async ({request,undo}:{request:BoardMoveRequest; undo?:boolean})=>{
      if (desk.drafts.hasPending(request.moves[0].path)) throw Error(tr('请先处理笔记的草稿或冲突'))
      const hashes = await writeBoardMoves(desk,request)
      return undo ? null : reverseMoves(desk.schema,request,hashes) ?? null
    },
    onSettled:()=>cache.invalidateQueries({queryKey:['personal','tracking',desk.root]}),
  })
  const busy = saving || move.isPending
  const consumed = useRef<BoardMoveRequest | null>(null)
  function undo() {
    if (!move.data || consumed.current===move.data) return
    consumed.current = move.data
    move.mutate({request:move.data,undo:true})
  }
  function refreshView() {
    refresh()
    if (tab==='项目复盘') void cache.invalidateQueries({queryKey:['personal','tracking',desk.root,'recap']})
  }
  const close = ()=>show()
  const open = (path:string)=>{ close(); openNote(path) }
  const selected = review && byPath.get(review.item.path)
  const finish = selected && !selected.waiting ? completion(desk.schema,selected.item) : undefined
  const rowsInProject = rows.filter(t=>!project || t.project===project)
  const paths = new Set(rowsInProject.map(t=>t.item.path))
  const paused = rowsInProject.filter(t=>log.later[t.item.path]).sort((a,b)=>log.later[a.item.path]-log.later[b.item.path])
  const matches = rowsInProject.filter(t=>[t.item.title,t.item.path,tr(t.phase),...t.links.map(l=>l.agent_id)]
    .join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const history = log.reminders.filter(r=>paths.has(r.path))
  function inspect(t:WorkItem, link=t.link) {
    read(new Set([t.item.path]))
    if (link) setReview({item:t.item,field:'status',link})
    else open(t.item.path)
  }
  function handover(row:WorkItem,source:BoardTracking) {
    setHandoff({row,source})
    show('批量分派')
  }
  function switchTab(t:ProjectTab) {
    setHandoff(undefined)
    if (t==='拆解目标' && !project && only) setProject(only)
    show(t)
  }
  const title = tr('项目总览')
  const content = <>
      <header>
        <h2>{title}</h2>
        <select aria-label={tr('筛选项目')} value={project} disabled={move.isPending || !!handoff} onChange={e=>setProject(e.target.value)}>
          {!common && <option value="">{tr('全部项目')}</option>}
          {Object.entries(projects).map(([path,name])=><option key={path} value={path}>{name || path}</option>)}
        </select>
        <button type="button" className="icon-button" aria-label={tr('刷新项目')} title={tr('刷新项目')} disabled={busy || loading} onClick={refreshView}><Icon name="refresh" /></button>
        {!inline && <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>}
      </header>
      <nav aria-label={title}>{tabs.map(t=><button type="button" key={t} aria-pressed={t===tab} disabled={move.isPending}
        onClick={()=>switchTab(t)}>{tr(t)}{t==='任务提醒' && count>0 ? ' '+count : ''}</button>)}</nav>
      <div className="project-content" key={tab}>
        {move.error && <p role="alert">{errorText(move.error)}</p>}
        {move.isSuccess && <p role="status">{move.variables.undo ? tr('已撤销移列') : tr('已更新任务状态')}
          {move.data && <button type="button" className="text-button" disabled={busy} onClick={undo}>{tr('撤销移列')}</button>}</p>}
        {saving && <p role="status">{tr('正在提交，关闭后会继续。')}</p>}
        {loading ? <p role="status">{tr('正在读取…')}</p> : error ? <p role="alert">{tr('项目暂时不可用，请刷新后重试')}</p> : <>
          {tab==='任务清单' && <>
            <div className="project-inline">
              <input type="search" aria-label={tr('查找任务或会话')} placeholder={tr('查找任务或会话')} value={search} onChange={e=>setSearch(e.target.value)} />
              <code>{matches.filter(t=>t.phase==='已完成').length}/{matches.length} {tr('已完成')}</code>
            </div>
            {!matches.length && <p>{tr('没有匹配的任务')}</p>}
            {matches.map(t=><ProjectRow key={t.item.path} row={t} project={!project && !common && projects[t.project] || ''} byPath={byPath}
              busy={busy} inspect={inspect} handover={handover} move={request=>move.mutate({request})} />)}
          </>}
          {tab==='任务提醒' && <>
            <div className="project-inline">
              <button type="button" className="plain-button" disabled={!history.some(r=>!r.read)} onClick={()=>read(paths)}>{tr('全部已读')}</button>
              <label className="project-inline"><input type="checkbox" checked={log.quiet} onChange={quiet} />{tr('静音任务提醒')}</label>
            </div>
            {paused.length>0 && <h3>{tr('稍后处理')}</h3>}
            {paused.map(({item})=><div className="project-notice" key={item.path}>
              <time>{localTime(log.later[item.path])}</time><span>{item.title}</span><DelayTask item={item} /></div>)}
            <h3>{tr('近期提醒')}</h3>
            {!history.length && <p>{tr('暂无任务提醒')}</p>}
            {history.map((r,i)=>{
              const row = byPath.get(r.path)!
              return <div className="project-notice" key={i} data-read={!!r.read}>
                <time>{localTime(r.at)}</time><button type="button" onClick={()=>inspect(row)}>{tr(r.reason)} · {row.item.title}</button>
                <DelayTask item={row.item} /></div>
            })}
          </>}
          {tab==='项目复盘' && <ProjectRecap project={project} title={projects[project] || (common && projects[only]) || tr('全部项目')} inspect={path=>{const row=byPath.get(path); if (row) inspect(row)}} />}
          {tab==='拆解目标' && <ProjectPlan key={key} project={project} busy={busy} {...plan}
            created={()=>{refresh();setSearch('');show('任务清单')}} />}
          {tab==='批量分派' && <ProjectAssign key={assignKey} items={rowsInProject} handoff={handoff}
            busy={busy} {...assignment} />}
        </>}
      </div>
  </>
  return <>
    {inline ? <section className="project-hub" aria-label={title}>{content}</section>
      : <Modal title={title} close={close} className="project-hub">{content}</Modal>}
    {review && <KanbanReview root={desk.root} review={review} close={()=>setReview(undefined)}
      current={!!selected && selected.item.content_hash===review.item.content_hash && selected.item.value===review.item.value}
      links={selected?.links ?? []} open={(note,agent)=>{close();follow(note,agent)}} openNote={()=>open(review.item.path)}
      finish={finish && (()=>move.mutate({request:finish}))} reversible={canMove(propertyRuleFor(desk.schema,'status','task',review.item.path),'done',review.item.value)} />}
  </>
}

function ProjectRow({row,project,byPath,busy,inspect,handover,move}:{
  row:WorkItem; project:string; byPath:Map<string,WorkItem>; busy:boolean; inspect:(t:WorkItem,l?:BoardTracking)=>void
  handover:(t:WorkItem,l:BoardTracking)=>void; move:(r:BoardMoveRequest)=>void
}) {
  const desk = useDesk()
  const {log} = useProjects()!
  const {item,phase,waiting,links} = row
  const {path,title,value,content_hash,entity} = item
  const rule = propertyRuleFor(desk.schema,'status','task',path)
  const targets = rule?.values?.filter(v=>canMove(rule,value,v) && !(links.length && v==='done') && !(waiting && ['in_progress','done'].includes(v)))
  return <section className="project-row">
    <div className="project-inline">
      <button type="button" className="project-name" title={path} disabled={busy} onClick={()=>inspect(row)}>{title || path}</button>
      <span data-warn={['异常退出','需要处理','等待授权'].includes(phase)}>{tr(phase)}</span>
      {!!targets?.length && content_hash && <select value="" aria-label={tr('更改状态 · {0}',title)} disabled={busy}
        onChange={e=>move({field:'status',moves:[{path,entity,from:value,to:e.target.value,expected_hash:content_hash}]})}>
        <option value="" disabled>{tr('移至')}</option>
        {targets.map(v=><option value={v} key={v}>{v==='todo'?tr('待办'):v==='in_progress'?tr('进行中'):v==='blocked'?tr('已阻塞'):v==='done'?tr('已完成'):v}</option>)}
      </select>}
      <DelayTask item={item} />
    </div>
    {(project || !!log.later[path]) && <small>{[project,log.later[path] && tr('推迟至 {0}',localTime(log.later[path]))].filter(Boolean).join(' · ')}</small>}
    {(item.unresolved || !!item.dependencies?.length) && <div className="project-deps">{tr('前置任务')}
      {item.dependencies?.map(p=>{
        const dep = byPath.get(p)
        return dep && <button type="button" key={p} disabled={busy} onClick={()=>inspect(dep)}>{dep.phase==='已完成' ? '✓ ' : ''}{dep.item.title || p}</button>
      })}
      {item.unresolved && <span>{tr('有未解析或不可见的前置任务')}</span>}
    </div>}
    {links.map(l=><div className="project-inline project-session" key={l.agent_id}>
      <button type="button" disabled={busy} onClick={()=>inspect(row,l)}><code>@{l.agent_id}</code> · {trackingLabel(l)}
        {!!l.progress && l.state==='working' && ' '+l.progress+'%'}</button>
      {l.state==='permission' && !l.stale && !l.failed && <>
        <PermissionTerminal key={JSON.stringify([l.machine,l.agent_id,l.created_ms])} root={desk.root} link={l} disabled={busy} />
        <TaskPermission root={desk.root} link={l} disabled={busy} /></>}
      {!waiting && value!=='done' && !l.stale && !!l.created_ms && <button type="button" disabled={busy}
        className="text-button" onClick={()=>handover(row,l)}>{tr('交接')}</button>}
    </div>)}
  </section>
}
