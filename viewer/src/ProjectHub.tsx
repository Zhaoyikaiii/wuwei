import {useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {groupLabel} from './groupState'
import {matchTaskSessions, ProjectActivity, ProjectSessions, ProjectStatus, sessionGroup, taskGroup, type ProjectSpace} from './shell/ProjectSessions'
import {SessionInspector} from './shell/SessionInspector'
import {agentKey} from './shell/agentFeed'
import {Inspector} from './shell/Inspector'
import {SidebarSlot, useSidebarHost} from './shell/SidebarSlot'
import {NotePreview} from './shell/NotePreview'
import {Button, PathLabel, SegmentedControl, TextField} from './ui'
import {errorText, projectFeed, type BoardTracking} from './api'
import {displayIdentity, terminalName} from './agentLabels'
import {completion} from './briefing'
import {useDesk} from './desk'
import {getLocale, tr} from './i18n'
import {Icon} from './Icon'
import type {useHerdrInbox} from './Inbox'
import {inboxKey, type InboxRow} from './inboxModel'
import {canMove} from './kanban'
import {KanbanReview, type FollowTask, type TaskReview} from './KanbanReview'
import {reverseMoves, writeBoardMoves} from './KanbanSelection'
import {trackingLabel} from './KanbanTask'
import type {Schema} from './vault'
import type {BoardMoveRequest} from './mygo'
import {PermissionTerminal} from './PermissionTerminal'
import {ProjectAssign, type Handoff} from './ProjectAssign'
import {DelayTask, localTime, ProjectControls, useProjects, type ProjectTab} from './ProjectControls'
import {ProjectPlan} from './ProjectPlan'
import {ProjectRecap} from './ProjectRecap'
import {coversInbox, delayTask, observeTasks, projectItems, readTaskLog, taskLogKey, type TaskLog, type WorkItem} from './projectTasks'
import {propertyRuleFor} from './queryBuilder'
import {TaskPermission} from './TaskPermission'
import {useProjectDrafts} from './WorkspaceDrafts'
export type {Draft} from './WorkspaceDrafts'

type Actions = {space?:ProjectSpace; openNote:(path:string)=>void; follow:FollowTask}
type Inbox = ReturnType<typeof useHerdrInbox>
const tabs: ProjectTab[] = ['任务清单','任务提醒','拆解目标','批量分派','项目复盘']
const shortTabs: Record<ProjectTab,string> = {
  任务清单:'清单', 任务提醒:'提醒', 拆解目标:'拆解', 批量分派:'分派', 项目复盘:'复盘',
}
const initial = (root:string) => ({root, log:readTaskLog(root),
  tab:new URLSearchParams(location.search).get('view') === 'tasks' ? tabs[0] : undefined as ProjectTab | undefined,
  alert:0, project:''})

export function ProjectWorkspace() {
  return useProjects()?.overview ?? null
}

// Keep reminders and delayed tasks available to the agent inbox and briefing
// while the project page is closed. Only the selected page mounts the list.
export function ProjectHub({children, inbox, active, navigate, defaultBoard = false, collapsed = false, ...actions}: Actions & {
  children?:ReactNode; inbox:Inbox; active?:boolean; navigate?: () => void; defaultBoard?:boolean; collapsed?:boolean
}) {
  const desk = useDesk()
  const {root,workspaceReady,revision} = desk
  const [state, set] = useState(()=>initial(root))
  if (root !== state.root) set(initial(root))
  const {log, alert} = state
  const tab = active === false ? undefined : state.tab ?? (active ? tabs[0] : undefined)
  const enabled = !!root && workspaceReady
  const query = useQuery({
    queryKey:['personal','tracking',root,'projects'],
    queryFn:({signal})=>projectFeed(root,false,signal), enabled, retry:false, gcTime:0,
    refetchInterval:active ? 10000 : 30000, refetchIntervalInBackground:false,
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
  const show = (tab?:ProjectTab) => {
    set(s=>({...s,tab,alert:0}))
    if (tab && !active) navigate?.()
  }
  const read = (paths:Set<string>)=>{
    if (unread.some(r=>paths.has(r.path))) save({...log,reminders:log.reminders.map(r=>paths.has(r.path) ? {...r,read:true} : r)})
  }
  const latest = unread.find(r=>r.at===alert)
  const subject = latest && byPath.get(latest.path)
  const {linked, taskPaths} = useMemo(() => matchTaskSessions(rows, inbox.rows), [rows, inbox.rows])
  const managed = new Set(inbox.rows.filter(r=>r.current_vault &&
    coversInbox(log,byPath.get(taskPaths.get(r) ?? ''),r.terminal.address,r.status,alert)).map(r=>inboxKey(r.terminal)))
  const overview = enabled && tab && <Overview inbox={inbox} linked={linked} key={root} closable={active == null} defaultBoard={defaultBoard} collapsed={collapsed} tab={tab} show={show} rows={rows} byPath={byPath} {...actions}
    filter={state.project} setProject={project=>set(s=>({...s,project}))}
    projects={valid ? data!.projects : {}} loading={query.isLoading} error={!valid && !query.isLoading}
    refresh={()=>void refetch()} read={read} quiet={()=>save({...log,quiet:!log.quiet})} />
  const controls = enabled ? {log,count:unread.length,tab,show,managed,overview,taskPaths,
    taskTitle:(path:string)=>byPath.get(path)?.item.title,
    later:(path:string,until?:number)=>save(delayTask(log,path,until))} : undefined
  return <ProjectControls value={controls}>
    {children}
    {subject && latest && !tab && (!inbox.alert || managed.has(inbox.alert.key)) && <button type="button" className="inbox-banner project-banner" aria-live="polite"
      onClick={()=>show('任务提醒')}>{tr(latest.reason)} · {subject.item.title || latest.path.split('/').at(-1)}{unread.length>1 && ' +' + (unread.length-1)}</button>}
    {(!children || active == null) && overview}
  </ProjectControls>
}

type Props = Actions & {
  inbox:Inbox; linked:Map<BoardTracking,InboxRow>; closable:boolean; defaultBoard:boolean; collapsed?:boolean
  filter:string; setProject:(project:string)=>void
  tab:ProjectTab; show:(tab?:ProjectTab)=>void; rows:WorkItem[]; byPath:Map<string,WorkItem>
  projects:Record<string,string>; error:boolean; loading:boolean; refresh:()=>void
  read:(paths:Set<string>)=>void; quiet:()=>void
}
function Overview({space,inbox,linked,closable,defaultBoard,collapsed,tab,show,rows,byPath,projects,loading,error,refresh,read,quiet,openNote,follow,
  filter,setProject}:Props) {
  const {plans, assignments} = useProjectDrafts()
  const {log,count} = useProjects()!
  const sidebarHost = useSidebarHost()
  const docked = !!defaultBoard && !collapsed && !!sidebarHost
  const desk = useDesk()
  const cache = useQueryClient()
  const [layout, setLayout] = useState<'board' | 'list'>('list')
  const [showAgents,setShowAgents] = useState(false)
  const [search,setSearch] = useState('')
  const [preview, setPreview] = useState('')
  const [watch, setWatch] = useState<InboxRow>()
  const currentSession = watch && inbox.rows.find(r => agentKey('',r) === agentKey('',watch))
  const watching = currentSession ?? watch
  function inspectSession(row: InboxRow) {
    setPreview('')
    if (space?.inspect) space.inspect(row)
    else setWatch(row)
  }
  const [dragged, setDragged] = useState<WorkItem>()
  const [over, setOver] = useState('')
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
    void inbox.query.refetch({cancelRefetch:false})
    if (tab==='项目复盘') void cache.invalidateQueries({queryKey:['personal','tracking',desk.root,'recap']})
  }
  const close = ()=>show()
  const open = (path:string)=>{ close(); openNote(path) }
  const selected = review && byPath.get(review.item.path)
  const finish = selected && !selected.waiting ? completion(desk.schema,selected.item) : undefined
  const rowsInProject = rows.filter(t=>!project || t.project===project)
  const sessionTasks = new Map<InboxRow, string[]>()
  for (const task of rowsInProject) for (const link of task.links) {
    const row = linked.get(link)
    if (row) sessionTasks.set(row, [...sessionTasks.get(row) ?? [], task.item.title || task.item.path])
  }
  const paths = new Set(rowsInProject.map(t=>t.item.path))
  const paused = rowsInProject.filter(t=>log.later[t.item.path]).sort((a,b)=>log.later[a.item.path]-log.later[b.item.path])
  const matches = rowsInProject.filter(t=>[t.item.title,t.item.path,tr(t.phase),...t.links.flatMap(l=>{
      const session = linked.get(l)
      return [l.agent_id, session?.terminal.title, session?.message, session?.terminal.machine]
    })]
    .join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const history = log.reminders.filter(r=>paths.has(r.path))
  function inspect(t:WorkItem, link=t.link) {
    setWatch(undefined)
    read(new Set([t.item.path]))
    if (link) setReview({item:t.item,field:'status',link})
    else if (defaultBoard) setPreview(t.item.path)
    else open(t.item.path)
  }
  function handover(row:WorkItem,source:BoardTracking) {
    setPreview('')
    setWatch(undefined)
    setHandoff({row,source})
    show('批量分派')
  }
  function switchTab(t:ProjectTab) {
    setPreview('')
    setWatch(undefined)
    setHandoff(undefined)
    if (t==='拆解目标' && !project && only) setProject(only)
    show(t)
  }
  const title = defaultBoard ? tr(tab) : tr('项目总览')
  const board = layout === 'board' && tab === '任务清单'
  function filterProject(path: string) {
    setPreview('')
    setWatch(undefined)
    setProject(path)
  }
  function endDrag() {
    setDragged(undefined)
    setOver('')
  }
  const destinations = dragged && !busy ? moveTargets(desk.schema, dragged) : []
  const renderRow = (t: WorkItem) => <ProjectRow key={t.item.path} row={t}
    project={!project && !common && projects[t.project] || ''} byPath={byPath}
    space={space} linked={linked} stale={inbox.query.isError} inspectSession={inspectSession}
    current={preview === t.item.path || !!currentSession && t.links.some(l => linked.get(l) === currentSession)} drag={board && !busy && !t.links.length ? setDragged : undefined} endDrag={endDrag}
    busy={busy} inspect={inspect} handover={handover} move={request=>move.mutate({request})} />
  const counts = new Map<string, number>()
  for (const t of rows) counts.set(t.project, (counts.get(t.project) ?? 0) + 1)
  const content = <>
      <header className="editorial-header">
        <h1>{title}</h1>
        {tab === '任务清单' && <SegmentedControl selected={layout} aria-label={tr('任务视图')}
          onSelect={next => {setPreview(''); setLayout(next)}} items={[{id: 'board', label: tr('看板')}, {id: 'list', label: tr('列表')}]}/>}
        <select aria-label={tr('筛选项目')} value={project} disabled={move.isPending || !!handoff} onChange={e=>filterProject(e.target.value)}>
          {!common && <option value="">{tr('全部项目')}</option>}
          {Object.entries(projects).map(([path,name])=><option key={path} value={path}>{name || path}</option>)}
        </select>
        {space && defaultBoard && tab === '任务清单' && <div className="project-agents">
          {inbox.rows.length > 0 && <Button aria-pressed={showAgents} onClick={() => setShowAgents(!showAgents)}>
            {tr('全部会话')}
          </Button>}
          <Button variant="accent" onClick={space.launch}>{tr('新建 Agent')}</Button>
        </div>}
        <button type="button" className="icon-button" aria-label={tr('刷新项目')} title={tr('刷新项目')} disabled={busy || loading} onClick={refreshView}><Icon name="refresh" /></button>
        {closable && <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>}
      </header>
      <nav className="project-tabs" aria-label={title}>
        <SegmentedControl<ProjectTab>
          aria-label={title}
          selected={tab}
          disabled={move.isPending}
          onSelect={switchTab}
          items={tabs.map(t => ({
            id: t,
            label: <><span className="project-tab-title">{tr(t)}</span>
              <span className="project-tab-short" aria-hidden="true"
                data-short={getLocale() === 'zh-CN' ? shortTabs[t] : t === '任务提醒' ? tr('提醒') : tr(t)}/></>,
            count: t === '任务提醒' && count > 0 ? count : undefined,
          }))}
        />
      </nav>
      <div className="project-content" key={tab}>
        {move.error && <p role="alert">{errorText(move.error)}</p>}
        {move.isSuccess && <p role="status">{move.variables.undo ? tr('已撤销移列') : tr('已更新任务状态')}
          {move.data && <button type="button" className="text-button" disabled={busy} onClick={undo}>{tr('撤销移列')}</button>}</p>}
        {saving && <p role="status">{tr('正在提交，关闭后会继续。')}</p>}
        {tab==='任务清单' && (defaultBoard || (!loading && !error)) && <>
          <div className="project-inline project-filter">
            <TextField type="search" aria-label={tr('查找任务或会话')} placeholder={tr('查找任务或会话')}
              value={search} onEdit={setSearch} leading={<Icon name="search"/>} clearLabel={tr('清除筛选')}/>
            <code className="ui-meta">{matches.length}</code>
          </div>
          {space && showAgents && <ProjectSessions rows={inbox.rows} tasks={sessionTasks}
            space={space} inspect={inspectSession} search={search} scoped={!error && !!filter} stale={inbox.query.isError} pending={inbox.query.isPending}/>}
        </>}
        {loading ? <p role="status">{tr('正在读取…')}</p> : error ? <p role="alert">{tr('项目暂时不可用，请刷新后重试')}</p> : <>
          {tab==='任务清单' && <>
            {!matches.length && <p>{tr('没有匹配的任务')}</p>}
            {board && matches.length > 0 ? <div className="project-board">
              {taskLanes.map(label => {
                const items = matches.filter(t => taskLane(t) === label)
                const to = laneStatus[label]
                const allowed = !!dragged && !!to && destinations.includes(to) && taskLane(dragged) !== label
                return <section className="work-lane" key={label} aria-label={tr(label)}
                  data-lane={laneKey[label]}
                  data-drop={allowed ? over === label ? 'over' : 'available' : undefined}
                  onDragOver={e => {
                    if (!allowed) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setOver(label)
                  }}
                  onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver('')
                  }}
                  onDrop={e => {
                    e.preventDefault()
                    if (allowed && e.dataTransfer.getData(taskDragType) === dragged.item.path) {
                      move.mutate({request: moveTask(dragged, to)})
                    }
                    endDrag()
                  }}>
                  <header>{tr(label)}<span className="ui-meta">{items.length}</span></header>
                  {items.map(renderRow)}
                </section>
              })}
            </div> : defaultBoard ? (['待处理','进行中','待办','已完成'] as const).map(label => {
              const items = matches.filter(t => taskLane(t) === label)
              return items.length ? <TaskSection key={JSON.stringify([label,project,search])}
                title={tr(label)} items={items} renderRow={renderRow}/> : null
            }) : matches.map(renderRow)}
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
        {!defaultBoard && space && tab === '任务清单' && <ProjectSessions rows={inbox.rows} tasks={sessionTasks} space={space} inspect={inspectSession}
          search={search} scoped={!!filter} stale={inbox.query.isError} pending={inbox.query.isPending}/>}
      </div>
  </>
  return <>
    <section className="project-hub" aria-label={tr('项目总览')} data-board={board} data-docked={docked}>
      <div className="project-layout">
        {defaultBoard && !collapsed && <SidebarSlot active={docked}>
          <aside className="context-pane context-index project-index" aria-label={tr('筛选项目')}>
            {!docked && <h2>{tr('项目与任务')}</h2>}
            <h3>{tr('任务视图')}</h3>
            {tabs.map(t => <button type="button" key={t} disabled={move.isPending}
              aria-label={tr(t)}
              aria-current={tab === t ? 'page' : undefined} onClick={() => switchTab(t)}>
              {tr(t)}
              {t === '任务清单' && rows.length > 0 && <span className="ui-meta" aria-hidden="true">{rows.length}</span>}
              {t === '任务提醒' && count > 0 && <span className="ui-meta project-alert-count" aria-hidden="true">{count}</span>}
            </button>)}
            <h3>{tr('筛选项目')}</h3>
            {!common && <button type="button" disabled={move.isPending || !!handoff}
              aria-pressed={!project} onClick={() => filterProject('')}>
              {tr('全部项目')}<span className="ui-meta">{rows.length}</span>
            </button>}
            {Object.entries(projects).map(([path,name]) => <button type="button" key={path}
              title={path} aria-pressed={project === path} disabled={move.isPending || !!handoff}
              onClick={() => filterProject(path)}>
              {name || <PathLabel path={path}/>}<span className="ui-meta">{counts.get(path) ?? 0}</span>
            </button>)}
          </aside>
        </SidebarSlot>}
        <div className="inspector-layout">
          <div className="project-main">{content}</div>
          {watching && space?.board?.agents ? <Inspector title={tr('会话详情')} close={() => setWatch(undefined)}>
            <SessionInspector key={inboxKey(watching.terminal)} row={watching} stale={!currentSession || inbox.query.isError}
              board={space.board} space={space} agents={space.board.agents} onRefresh={refreshView}/>
          </Inspector> : preview ? <Inspector title={byPath.get(preview)?.item.title || tr('工作区笔记预览')} close={() => setPreview('')}
            actions={<Button onClick={() => open(preview)}>{tr('打开笔记')}</Button>}>
            <NotePreview key={preview} path={preview} open={setPreview}/>
          </Inspector> : null}
        </div>
      </div>
    </section>
    {review && <KanbanReview root={desk.root} review={review} close={()=>setReview(undefined)}
      current={!!selected && selected.item.content_hash===review.item.content_hash && selected.item.value===review.item.value}
      links={selected?.links ?? []} open={(note,agent)=>{close();follow(note,agent)}} openNote={()=>open(review.item.path)}
      finish={finish && (sessions=>move.mutate({request:{...finish, review_sessions:sessions}}))} reversible={canMove(propertyRuleFor(desk.schema,'status','task',review.item.path),'done',review.item.value)} />}
  </>
}

function TaskSection({title,items,renderRow}: {
  title:string; items:WorkItem[]; renderRow:(task:WorkItem) => ReactNode
}) {
  const [limit,setLimit] = useState(24)
  const [expanded,setExpanded] = useState(true)
  return <section className="project-group" aria-label={title}>
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {title}<code className="ui-meta">{items.length}</code><Icon name={expanded ? 'down' : 'right'}/>
    </button>
    {expanded && items.slice(0,limit).map(renderRow)}
    {expanded && items.length > limit && <Button onClick={() => setLimit(limit+40)}>{tr('显示更多')}</Button>}
  </section>
}

const taskLanes = ['待办', '进行中', '待处理', '已完成'] as const

function taskLane({phase}: WorkItem): typeof taskLanes[number] {
  if (phase === '待办' || phase === '进行中' || phase === '已完成') return phase
  return '待处理'
}

const taskDragType = 'application/x-wuwei-task'
// The attention lane groups several live states. It has no single writable value.
const laneStatus = {'待办': 'todo', '进行中': 'in_progress', '待处理': '', '已完成': 'done'}
const laneKey = {'待办': 'todo', '进行中': 'in_progress', '待处理': 'attention', '已完成': 'done'} as const

function moveTargets(schema: Schema, {item, links, waiting}: WorkItem) {
  if (!item.content_hash) return []
  const rule = propertyRuleFor(schema, 'status', 'task', item.path)
  return rule?.values?.filter(v => canMove(rule, item.value, v) &&
    !(links.length && v === 'done') && !(waiting && ['in_progress', 'done'].includes(v))) ?? []
}

function moveTask({item}: WorkItem, to: string): BoardMoveRequest {
  const {path, entity, value, content_hash} = item
  return {field: 'status', moves: [{path, entity, from: value, to, expected_hash: content_hash!}]}
}

function ProjectRow({row,project,byPath,busy,inspect,handover,move,drag,endDrag,current,space,linked,stale,inspectSession}:{
  space?: ProjectSpace; linked: Map<BoardTracking, InboxRow>; stale:boolean; inspectSession:(row:InboxRow)=>void
  current: boolean
  drag?: (row: WorkItem) => void; endDrag: () => void
  row:WorkItem; project:string; byPath:Map<string,WorkItem>; busy:boolean; inspect:(t:WorkItem,l?:BoardTracking)=>void
  handover:(t:WorkItem,l:BoardTracking)=>void; move:(r:BoardMoveRequest)=>void
}) {
  const desk = useDesk()
  const {log} = useProjects()!
  const {item,phase,waiting,links} = row
  const {path,title,value} = item
  const target = space && (links.map(link => linked.get(link)).map(r => r && sessionGroup(r, space.walk)).find(Boolean)
    ?? taskGroup(space.walk, path))
  const targets = moveTargets(desk.schema, row)
  const draggable = !!drag && taskLanes.some(lane => lane !== taskLane(row) && targets.includes(laneStatus[lane]))
  return <section className="project-row" data-current={current} draggable={draggable}
    onDragStart={event => {
      if (!draggable) return
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(taskDragType, path)
      drag(row)
    }}
    onDragEnd={endDrag}>
    <div className="project-inline">
      <button type="button" className="project-name" title={path} disabled={busy} onClick={()=>inspect(row)}>{title || <PathLabel path={path}/>}</button>
      <div className="row-actions">
        {!!targets.length && <select value="" aria-label={tr('更改状态 · {0}',title)} disabled={busy}
          onChange={e=>move(moveTask(row, e.target.value))}>
          <option value="" disabled>{tr('移至')}</option>
          {targets.map(v=><option value={v} key={v}>{v==='todo'?tr('待办'):v==='in_progress'?tr('进行中'):v==='blocked'?tr('已阻塞'):v==='done'?tr('已完成'):v}</option>)}
        </select>}
        <DelayTask item={item} />
        {space && !target && <button type="button" className="icon-button" disabled={busy}
          aria-label={tr('进入工作区')} title={tr('进入工作区')} onClick={() => space.enter(space.walk.group.id, path)}>
          <Icon name="tabs"/>
        </button>}
      </div>
      <small className="project-phase">
        {phase === taskLane(row) && title ? <PathLabel path={path}/> : tr(phase)}
      </small>
    </div>
    {(project || !!log.later[path]) && <small>{[project,log.later[path] && tr('推迟至 {0}',localTime(log.later[path]))].filter(Boolean).join(' · ')}</small>}
    {(item.unresolved || !!item.dependencies?.length) && <div className="project-deps">{tr('前置任务')}
      {item.dependencies?.map(p=>{
        const dep = byPath.get(p)
        return dep && <button type="button" key={p} disabled={busy} onClick={()=>inspect(dep)}>{dep.phase==='已完成' ? '✓ ' : ''}{dep.item.title || p}</button>
      })}
      {item.unresolved && <span>{tr('有未解析或不可见的前置任务')}</span>}
    </div>}
    {links.map(l=>{
      const session = linked.get(l)
      const group = session && space && sessionGroup(session, space.walk)
      const hasActions = (session && space && group && group.id !== target?.id) ||
        (l.state==='permission' && !l.stale && !l.failed) ||
        (!waiting && value!=='done' && !l.stale && !!l.created_ms)
      return <div className="project-session" key={JSON.stringify([l.machine,l.agent_id,l.created_ms])}>
      {session ? <button type="button" className="project-agent" onClick={() => inspectSession(session)}>
        <strong>{terminalName(session.terminal)}</strong>
        <ProjectStatus row={session} stale={stale}/>
        <ProjectActivity row={session} stale={stale}/>
        {!!l.progress && l.state === 'working' && session.status === 'working' && !stale && <code>{l.progress}%</code>}
      </button> :
      <button type="button" disabled={busy} onClick={()=>inspect(row,l)}><code>@{displayIdentity(l.agent_id)}</code><span>{trackingLabel(l)}{!!l.progress && l.state==='working' ? ' ' + l.progress + '%' : ''}</span></button>}
      {hasActions && <div className="project-session-actions">
        {session && space && group && group.id !== target?.id && <button type="button" className="text-button"
          onClick={() => space.enter(group.id, path)}>{groupLabel(group)} ↗</button>}
        {l.state==='permission' && !l.stale && !l.failed && <>
          <PermissionTerminal key={JSON.stringify([l.machine,l.agent_id,l.created_ms])} root={desk.root} link={l} disabled={busy} />
          <TaskPermission root={desk.root} link={l} disabled={busy} /></>}
        {!waiting && value!=='done' && !l.stale && !!l.created_ms && <button type="button" disabled={busy}
          className="text-button" onClick={()=>handover(row,l)}>{tr('交接')}</button>}
      </div>}
    </div>})}
    {space && target && <button type="button" className="project-enter" disabled={busy}
      onClick={() => space.enter(target.id, path)}>
      <span>{tr('进入工作区')}</span><span>{groupLabel(target)} ↗</span>
    </button>}
  </section>
}
