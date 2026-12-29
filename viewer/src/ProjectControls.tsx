import {createContext, useContext, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {Icon} from './Icon'
import {getLocale, tr} from './i18n'
import {Modal} from './Search'
import type {TaskLog} from './projectTasks'
import type {InboxRow} from './inboxModel'
import type {BoardItem} from './mygo'

export type ProjectTab = '任务清单' | '任务提醒' | '拆解目标' | '批量分派' | '项目复盘'
type Controls = {
  overview: ReactNode
  taskPaths?: Map<InboxRow, string>
  taskTitle?: (path: string) => string | undefined
  log: TaskLog; managed: Set<string>; count: number; tab?: ProjectTab
  show: (tab: ProjectTab) => void
  later: (path: string, until?: number) => void
}
export const ProjectControls = createContext<Controls | undefined>(undefined)
export const useProjects = () => useContext(ProjectControls)

export function ProjectButton() {
  const projects = useProjects()
  if (!projects) return null
  const {count, show, tab} = projects
  return <button type="button" className="icon-button project-trigger" aria-label={tr('项目总览')}
    title={count ? tr('项目总览 · {0} 条提醒', count) : tr('项目总览')} aria-pressed={!!tab}
    onClick={() => show(count ? '任务提醒' : '任务清单')}>
    <Icon name="layers" />{count > 0 && <b className="launcher-count">{count > 99 ? '99+' : count}</b>}
  </button>
}

export function localTime(at: number) {
  return new Date(at).toLocaleString(getLocale(), {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
}

export function DelayTask({item}: {item: BoardItem}) {
  const projects = useProjects()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  if (!projects || item.value === 'done') return null
  const until = projects.log.later[item.path]
  const title = tr('稍后处理')
  const label = item.title || item.path
  const choose = (at?: number) => {
    if (at && at <= Date.now()) return
    projects.later(item.path, at)
    setOpen(false)
    setValue('')
  }
  const next = new Date()
  next.setDate(next.getDate()+1)
  next.setHours(9,0,0,0)
  const at = Date.parse(value)
  return <>
    <button type="button" className="icon-button task-delay" aria-label={title} aria-description={label}
      title={until ? localTime(until) : title} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name={until ? 'clockPause' : 'clock'} />
    </button>
    {open && createPortal(<Modal title={title} close={() => setOpen(false)} className="project-delay">
      <header><h2>{title}</h2>
        <button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label={tr('关闭')}><Icon name="close" /></button>
      </header>
      <p>{label}</p>
      {until && <div><time>{localTime(until)}</time><button type="button" className="text-button" onClick={() => choose()}>{tr('取消推迟')}</button></div>}
      <div>{[30,120].map(minutes => <button type="button" key={minutes} className="plain-button"
        onClick={() => choose(Date.now()+minutes*60000)}>{minutes === 30 ? tr('{0} 分钟后',30) : tr('{0} 小时后',2)}</button>)}
        <button type="button" className="plain-button" onClick={() => choose(next.getTime())}>{tr('明天 {0}','09:00')}</button>
      </div>
      <div><input aria-label={tr('提醒时间')} type="datetime-local" value={value} onChange={e => setValue(e.target.value)} />
        <button type="button" className="primary-button" disabled={!(at > Date.now())} onClick={() => choose(at)}>{tr('设定提醒')}</button></div>
      {value && !(at > Date.now()) && <p role="alert">{tr('请选择未来的时间')}</p>}
    </Modal>, document.body)}
  </>
}
