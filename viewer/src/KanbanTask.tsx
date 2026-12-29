import {createContext, useContext, useMemo, type ReactNode} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, getBoardTracking, stopBoardTracking, type BoardTracking, type PersonalChatAgent} from './api'
import type {BoardItem} from './mygo'
import type {BoardNote} from './personalDrafts'
import {sessionState, visibleAddress} from './PersonalSessions'
import {Icon} from './Icon'
import {tr} from './i18n'

type Actions = {open: (board: BoardNote, target?: PersonalChatAgent) => void; links: Map<string, BoardTracking[]>}
const Tasks = createContext<Actions | undefined>(undefined)

export function useBoardTasks() {
  return useContext(Tasks)
}

export function boardStage(link: BoardTracking) {
  if (link.stale) return 'stale'
  if (link.failed) return 'attention'
  const {tone} = sessionState(link.state)
  if (tone === 'blocked' || tone === 'error') return 'attention'
  if (link.state === 'done') return 'done'
  return tone === 'active' ? 'active' : 'other'
}

export function trackingLabel(link: BoardTracking) {
  if (link.stale) return tr('进度未更新')
  return link.failed ? tr('退出异常') : tr(sessionState(link.state).label)
}

export function groupTracking(links: BoardTracking[] = [], stale = false) {
  const byPath = new Map<string, BoardTracking[]>()
  for (const link of links) {
    const rows = byPath.get(link.path) ?? []
    rows.push(stale ? {...link, stale: true} : link)
    byPath.set(link.path, rows)
  }
  return byPath
}

export function boardNote(item: BoardItem, field: string): BoardNote {
  const status = field === 'status' && item.entity === 'task' && ['todo','in_progress','blocked'].includes(item.value) ? item.value : undefined
  return {path: item.path, title: item.title || item.path, status}
}

export function findBoardSession(links: BoardTracking[] | undefined, query: string) {
  if (!query.startsWith('@')) return
  const address = query.slice(1).toLowerCase()
  return links?.find(link => link.agent_id.toLowerCase().includes(address) ||
    visibleAddress(link.agent_id).toLowerCase().includes(address))
}

function useTracking(root: string, enabled: boolean) {
  return useQuery({
    queryKey: ['personal', 'tracking', root],
    queryFn: ({signal}) => getBoardTracking(root, signal),
    enabled: enabled && !!root, retry: false, staleTime: 10000, gcTime: 0,
    // The first link can be added on another device or while chat is closed.
    refetchInterval: query => query.state.data?.links?.length ? 15000 : 45000,
  })
}

// The board reads one local snapshot of existing links. It never asks for
// the machine roster, terminal output or a separate stream for each card.
export function KanbanTasks({root, visible, open, children}: {
  root: string; visible: boolean; open: Actions['open']; children: ReactNode
}) {
  const tracking = useTracking(root, visible)
  const links = useMemo(() => groupTracking(tracking.data?.links, tracking.isError), [tracking.data, tracking.isError])
  return <Tasks value={{links, open}}>{children}</Tasks>
}

export function KanbanTask({item, field, disabled, search, tabIndex, links, inspect}: {
  item: BoardItem; field: string; disabled: boolean; search: string; tabIndex?: number
  links?: BoardTracking[]; inspect: (link?: BoardTracking) => void
}) {
  const tasks = useContext(Tasks)
  if (!tasks) return null
  const note = boardNote(item, field)
  const {title} = note
  const current = findBoardSession(links, search) ?? links?.find(l => boardStage(l) === 'attention') ??
    links?.find(l => !!l.stale) ?? links?.find(l => !!l.sync_status) ?? links?.[0]
  const all = tasks.links.get(item.path)
  const action = tr('用助手跟进「{0}」', title)
  const assign = tr('为「{0}」选择执行会话', title)
  return <>
    {!current && item.entity === 'task' && !(field === 'status' && item.value === 'done') &&
      <button type="button" className="kb-assign row-actions" aria-label={assign} title={assign} aria-haspopup="dialog"
        tabIndex={tabIndex} disabled={disabled} onClick={() => inspect()}>@</button>}
    <button type="button" className="kb-assist icon-button row-actions" tabIndex={tabIndex} disabled={disabled} aria-label={action} title={action}
      onClick={() => tasks.open(note)}><Icon name="message" /></button>
    {current && <button type="button" className="kb-progress" data-stage={boardStage(current)}
      tabIndex={tabIndex} disabled={disabled} aria-haspopup="dialog" onClick={() => inspect(current)}
      title={tr('任务跟进') + ' · ' + all?.map(l => '@' + l.agent_id).join(' · ')}>
      <code>@{visibleAddress(current.agent_id)}</code>
      <span>{trackingLabel(current)}
        {!current.stale && current.state === 'working' && !!current.progress && ' ' + current.progress + '%'}</span>
      {all && all.length > 1 && <b>+{all.length - 1}</b>}
      <Icon name="right" />
    </button>}
  </>
}

export function BoardFollowControls({root, board, target, choose, update, disabled, accessible}: {
  root: string; board: BoardNote; target?: PersonalChatAgent; disabled: boolean; accessible: boolean
  choose: (target: PersonalChatAgent) => void; update: (board?: BoardNote) => void
}) {
  const cache = useQueryClient()
  const tracking = useTracking(root, true)
  const links = tracking.data?.links?.filter(l => l.path === board.path) ?? []
  const stop = useMutation({
    mutationFn: (link: BoardTracking) => stopBoardTracking(root, link),
    networkMode: 'always', retry: false, gcTime: 0,
    onSettled: () => cache.invalidateQueries({queryKey: ['personal', 'tracking', root]}),
  })
  const existing = tracking.data?.links?.find(l => l.agent_id === target?.id)
  const linked = existing?.path === board.path && existing.machine === target?.machine && existing.created_ms === target?.created_ms
  const allowed = accessible && !!tracking.data && !tracking.isError && !existing && target?.herdr && !!target.created_ms && !!target.machine
  const syncing = links.some(l => !!l.sync_status)
  return <div className="board-follow">
    <div className="board-follow-note">
      <Icon name="kanban" /><strong title={board.path}>{board.title}</strong>
      <button type="button" disabled={disabled} className="icon-button" aria-label={tr('移除看板任务')} title={tr('移除看板任务')} onClick={() => update()}><Icon name="close" /></button>
    </div>
    {links.map(link => <div className="board-follow-link" key={link.agent_id}>
      <button type="button" className="text-button" disabled={disabled || !link.created_ms || !link.machine || ['removed','finished'].includes(link.state)} title={tr('继续跟进')}
        onClick={() => choose({id: link.agent_id, state: link.state, created_ms: link.created_ms, machine: link.machine, herdr: true, provider: '', linked_note: link.path})}>
        <code>@{visibleAddress(link.agent_id)}</code> · {trackingLabel(link)}
      </button>
      <span>{link.sync_status ? tr('同步任务状态') : tr('记录进度')}</span>
      <button type="button" className="text-button" disabled={disabled || stop.isPending}
        title={tr('仅停止写回，保留笔记和运行中的会话')}
        onClick={() => stop.mutate(link)}>{tr('停止跟进')}</button>
    </div>)}
    {stop.error && <span role="alert">{errorText(stop.error)}</span>}
    {links.some(l => l.stale) && <small>{tr('上次跟进未成功，请检查会话连接和笔记中的进度标记。')}</small>}
    {tracking.isError && <span role="alert">{tr('无法读取跟进状态')}</span>}
    {!target && !links.length && <small>{tr('可以先问助手，或用 @ 选择执行会话')}</small>}
    {target && !linked && (allowed ? <div className="board-follow-options">
      <label><input type="checkbox" checked={!!board.follow} disabled={disabled}
        onChange={e => update({...board, follow: e.target.checked, sync: false})} />{tr('将执行进度写回笔记')}</label>
      {board.follow && board.status && (!syncing || board.sync) && <label title={tr('只同步进行中和阻塞，完成需手动确认')}>
        <input type="checkbox" checked={!!board.sync} disabled={disabled}
          onChange={e => update({...board, sync: e.target.checked})} />{tr('同步任务状态')}</label>}
      {board.follow && board.status && syncing && <small>{tr('已有其他会话在同步状态')}</small>}
      {board.follow && board.sync && !syncing && <small>{tr('只同步进行中和阻塞，完成需手动确认')}</small>}
    </div> : board.follow
      ? <button type="button" className="text-button" disabled={disabled}
          onClick={() => update({...board, follow: false, sync: false})}>{tr('取消写回笔记')}</button>
      : <small>{existing ? tr('该会话已有其他跟进记录，本次仅发送正文') :
        tracking.isPending ? tr('正在读取…') : tr('当前无法启用自动跟进，仅发送正文')}</small>)}
  </div>
}
