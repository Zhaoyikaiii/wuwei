import {useLayoutEffect, useRef, useState} from 'react'
import {stringify} from 'yaml'
import {useBotMachine} from './machineBot'
import {createDocument, errorText, planGoal, validateProjectPlan} from './api'
import {useDesk} from './desk'
import {tr} from './i18n'
import {Icon} from './Icon'
import type {Draft} from './ProjectHub'
import {propertyRuleFor, templateFolder} from './queryBuilder'
import type {Schema} from './vault'

type Step = {title: string; task: string; after: number; saved?: string}
export type PlanDraft = {goal:string; folder?:string; steps:Step[]; issue:string; saving?:boolean}
export function splitGoal(goal: string): Step[] {
  const lines = goal.split(/[\n；;。]|然后|最后|接着/u).map(s => s.replace(/^\s*(?:[-*]|\d+[.)、])?\s*/u,'').trim()).filter(Boolean)
  if (lines.length > 1) return lines.map(task => ({title:task.slice(0,60), task, after:-1}))
  const subject = goal.trim().slice(0,44)
  return [
    {title:tr('确定验收标准 · {0}',subject), task:tr('列出「{0}」的范围、前置条件和可验证的验收标准。',goal), after:-1},
    {title:subject, task:goal, after:0},
    {title:tr('验证交付结果 · {0}',subject), task:tr('逐项验证「{0}」，记录证据、未通过项和后续工作。',goal), after:1},
  ]
}

export function stepPath(folder: string, title: string) {
  const name = title.replace(/[\\/:*?"<>|[\]#^]/gu, ' ').replace(/\s+/g,' ').trim().replace(/^\.+|\.+$/g,'').trim().slice(0,68)
  return name ? [folder.replace(/\/+$/,''), name+'.md'].filter(Boolean).join('/') : ''
}

export function stepNote(schema: Schema, step: Step, path: string, project: string, after?: string) {
  const rule = schema.entities?.find(e => e.entity === 'task' &&
    (!e.scope_dir || path.startsWith(e.scope_dir+'/')) && path.startsWith(templateFolder(e.match?.path)))
  const match = rule?.match?.frontmatter
  const state = propertyRuleFor(schema,'status','task',path)
  const header: Record<string,unknown> = {[match?.key || 'kind']:match?.equals ?? 'task',
    status:state?.values?.includes('todo') ? 'todo' : state?.default || 'todo'}
  if (project) header.belongs_to = '[[/' + project + ']]'
  if (after) header.depends_on = '[[/' + after + ']]'
  const headings = (rule?.required_headings ?? []).map(h => '\n## ' + h + '\n').join('')
  return '---\n' + stringify(header) + '---\n# ' + step.title.trim() + '\n\n' + step.task.trim() + '\n' + headings
}

export function ProjectPlan({project, created, busy, draft, update, discard}: Draft<PlanDraft> & {
  project: string; created: () => void; busy: boolean
}) {
  const desk = useDesk()
  const {host} = useBotMachine()
  const {goal,steps,issue} = draft
  const rule = desk.schema.entities?.find(e => e.entity === 'task')
  const folder = draft.folder ?? (templateFolder(rule?.match?.path).replace(/\/$/,'') ||
    project.slice(0, project.lastIndexOf('/') + 1) + 'tasks')
  const [thinking, setThinking] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; controller.current?.abort() }
  }, [])
  const pending = busy || thinking
  const partial = steps.some(s => s.saved)
  const paths = steps.map(s => s.saved || stepPath(folder.trim(),s.title))
  const duplicates = new Set(paths.map(path=>path.normalize().toLowerCase())).size !== paths.length
  const missingProject = !project && rule?.required_keys?.includes('belongs_to')
  const badFolder = folder.trim().split('/').some(s=>s.startsWith('.')) || /^\/|[\\:[\]#]/u.test(folder.trim())
  const valid = !missingProject && !badFolder && paths.every(Boolean) && !duplicates && steps.every(s=>s.task.trim())
  const change = (i:number, patch: Partial<Step>) => update(prev => ({
    steps:prev.steps.map((s,n) => n === i ? {...s,...patch} : s),
  }))
  async function model() {
    const request = new AbortController()
    controller.current = request
    setThinking(true)
    update({issue:''})
    try {
      const result = await planGoal(desk.root,goal.trim(),request.signal,host.id)
      if (!request.signal.aborted) update({steps:result.steps.map(s => ({...s,after:-1}))})
    } catch(e) { if (!request.signal.aborted) update({issue:errorText(e)}) }
    finally { setThinking(false) }
  }
  async function save() {
    update({saving:true,issue:'',folder})
    try {
      const drafts = steps.flatMap((s,i) => s.saved ? [] : [{i, note:{
        path:paths[i], content:stepNote(desk.schema,s,paths[i],project,paths[s.after]),
      }}])
      const {invalid_path} = await validateProjectPlan(desk.root, drafts.map(d=>d.note))
      if (invalid_path) throw Error(tr('「{0}」无法识别为可用任务，请检查目录和任务模板', invalid_path))
      for (const {i,note} of drafts) {
        if (desk.drafts.hasPending(note.path)) throw Error(tr('请先处理笔记的草稿或冲突'))
        const result = await createDocument(desk.root,note)
        change(i, {saved:result.path})
      }
      discard()
      if (mounted.current) created()
    } catch (e) { update({issue:errorText(e),saving:false}) }
    finally { desk.refresh() }
  }
  return <div className="project-plan">
    <label>{tr('项目目标')}<textarea value={goal} rows={2} disabled={pending || partial}
      placeholder={tr('描述目标，或每行列出一项工作')} onChange={e => update({goal:e.target.value})} /></label>
    <div className="project-inline">
      <button type="button" className="plain-button" disabled={pending || !goal.trim() || partial}
        onClick={() => update({issue:'',steps:splitGoal(goal)})}>{tr('本地拆解')}</button>
      <button type="button" className="plain-button" disabled={!host.online || pending || !goal.trim() || partial}
        onClick={() => void model()}>{thinking ? tr('正在拆解…') : tr('用 Bot 拆解')}</button>
    </div>
    <small>{tr('仅「用 Bot 拆解」会把目标文本发送给 {0}。创建前可以修改每一步。', host.id === 'local' ? tr('本机') : host.id)}</small>
    {!!steps.length && <label>{tr('任务目录')}<input value={folder} disabled={pending || partial} onChange={e => update({folder:e.target.value})} /></label>}
    {steps.map((s,i) => <div key={i} className="project-step">
      <div className="project-inline"><code>{i+1}</code>
        <input value={s.title} aria-label={tr('任务名称')} disabled={pending || !!s.saved} onChange={e => change(i,{title:e.target.value})} />
        <button type="button" className="icon-button" aria-label={tr('移除')} disabled={pending || partial}
          onClick={() => update({steps:steps.filter((_,n)=>n!==i).map(t => ({...t,after:t.after===i ? -1 : t.after>i ? t.after-1:t.after}))})}>
          <Icon name="close" /></button>
      </div>
      <textarea rows={2} value={s.task} aria-label={tr('执行说明')} disabled={pending || !!s.saved} onChange={e => change(i,{task:e.target.value})} />
      {i>0 && <label className="project-inline">{tr('前置任务')}
        <select value={s.after} disabled={pending || !!s.saved} onChange={e => change(i, {after:Number(e.target.value)})}>
          <option value={-1}>{tr('无前置任务')}</option>
          {steps.slice(0,i).map((p,n) => <option key={n} value={n}>{n+1} · {p.title}</option>)}
        </select></label>}
      <code>{s.saved && '✓ '}{paths[i]}</code>
    </div>)}
    <div className="project-inline">
      <button type="button" className="text-button" disabled={pending || partial}
        onClick={() => update({steps:[...steps,{title:'',task:'',after:-1}]})}>{tr('添加任务')}</button>
      {(goal || steps.length > 0 || draft.folder !== undefined) && <button type="button" className="text-button" disabled={pending}
        onClick={() => { if (window.confirm(tr('确认放弃'))) discard() }}>{tr('放弃草稿')}</button>}
      {!!steps.length && <button type="button" className="primary-button" disabled={pending || !valid || !rule}
        onClick={() => void save()}>{tr('创建 {0} 条任务笔记',steps.filter(t=>!t.saved).length)}</button>}
    </div>
    {missingProject && <p role="alert">{tr('请先选择所属项目')}</p>}
    {!rule && <p role="alert">{tr('当前库未定义 task 实体，请先设置任务模板。')}</p>}
    {badFolder && <p role="alert">{tr('请使用库内的相对目录')}</p>}
    {duplicates && <p role="alert">{tr('任务文件名重复，请修改标题')}</p>}
    {issue && <p role="alert">{issue}</p>}
  </div>
}
