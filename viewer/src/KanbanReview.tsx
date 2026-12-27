import {AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessage} from '@assistant-ui/react'
import {useQuery} from '@tanstack/react-query'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {getBoardExecution, type BoardTracking, type PersonalChatAgent, type PersonalExecution} from './api'
import {activityTime, executionStep, HerdrActivity, HerdrActivityUI} from './HerdrActivity'
import {Icon} from './Icon'
import {boardNote, boardStage, trackingLabel} from './KanbanTask'
import {matchesSession, SessionState, SessionTitle, useSessionList} from './PersonalSessions'
import {Modal} from './Search'
import {TaskPermission} from './TaskPermission'
import {TaskReport} from './TaskReport'
import {tr} from './i18n'
import type {BoardItem, BoardReviewSession} from './mygo'
import type {BoardNote} from './personalDrafts'

export type TaskReview = {item: BoardItem; field: string; link?: BoardTracking}
export type FollowTask = (note: BoardNote, agent: PersonalChatAgent) => void
type ReviewProps = {
  root: string; review: TaskReview; close: () => void; openNote: () => void
  links: BoardTracking[]; open: FollowTask
  current: boolean; finish?: (sessions: BoardReviewSession[]) => void; reversible: boolean
}

export function KanbanReview({root, review, links, open, current, close: dismiss, openNote, finish, reversible}: ReviewProps) {
  const panel = useRef<HTMLDivElement>(null)
  const {item, field, link} = review
  const note = boardNote(item, field)
  const [selected, select] = useState(link)
  const title = selected ? tr('任务跟进') : tr('分派任务')
  useEffect(() => {
    if (!window.matchMedia?.('(pointer: coarse)').matches) {
      panel.current?.querySelector<HTMLElement>('input, select')?.focus({preventScroll: true})
    }
  }, [])
  function close() {
    // Return focus to the original card before detaching the dialog.
    panel.current?.closest('dialog')?.close()
    dismiss()
  }
  function choose(agent: PersonalChatAgent) {
    close()
    open(note, agent)
  }
  const match = selected && links.find(row => row.agent_id === selected.agent_id &&
    row.created_ms === selected.created_ms && row.machine === selected.machine)
  const picker = links.length > 1 && <select className="kb-session" aria-label={tr('跟进会话')} value={match?.agent_id ?? ''}
    onChange={e => select(links.find(row => row.agent_id === e.target.value))}>
    {!match && <option value="" disabled>{tr('跟进记录已变化')}</option>}
    {links.map(row => <option key={row.agent_id} value={row.agent_id}>@{row.agent_id}
      {row !== match && ' · ' + trackingLabel(row)}</option>)}
  </select>
  return createPortal(<Modal title={title} className="kb-review" close={close}>
    <div ref={panel} className="kb-review-content" onKeyDown={e => e.stopPropagation()}>
      <header>
        <div><small>{title}</small><h2 title={note.path}>{note.title}</h2></div>
        <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
      </header>
      {!current && <p className="kb-review-hint" role="alert">{tr('卡片已变化，请关闭后重新打开')}</p>}
      {selected ? <>
        {match?.created_ms && match.machine ? <Inspection key={JSON.stringify([match.agent_id, match.machine, match.created_ms])}
          root={root} link={match} current={current} choose={choose} reversible={reversible} picker={picker} title={note.title}
          reviewable={item.entity === 'task' && field === 'status' && item.value !== 'done'}
          links={links}
          finish={finish && (sessions => { close(); finish(sessions) })}
          openNote={() => { close(); openNote() }} /> :
          <div className="kb-review-hint">{picker}<p role="alert">{tr('跟进记录或会话已变化，请刷新看板')}</p>
            {current && <button type="button" className="text-button" onClick={() => { close(); openNote() }}>{tr('查看笔记')}</button>}
          </div>}
      </> : <Assign choose={choose} disabled={!current} />}
    </div>
  </Modal>, document.body)
}

function Assign({choose, disabled}: {choose: (agent: PersonalChatAgent) => void; disabled: boolean}) {
  const [search, setSearch] = useState('')
  const {sessions, loading, error} = useSessionList(true, search)
  return <>
    <div className="personal-skill-search">
      <Icon name="search" />
      <input type="search" value={search} onChange={e => setSearch(e.target.value)} aria-label={tr('搜索 Herdr 会话')}
        placeholder={tr('搜索会话、机器或工作区')} onKeyDown={e => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.currentTarget.closest('dialog')?.querySelector<HTMLButtonElement>('.personal-skill-option:enabled')?.focus()
          }
        }} />
    </div>
    <div className="personal-skill-list">
      {error || !sessions.length ? <p role="status">{error ? tr('Herdr 暂时无法连接') :
        loading ? tr('正在读取…') : tr('没有匹配的 Herdr 会话')}</p> :
        sessions.map(agent => <button key={agent.id} className="personal-skill-option" type="button"
          disabled={disabled || !agent.herdr || !agent.machine || !agent.created_ms} onClick={() => choose(agent)} title={agent.id}>
          <SessionTitle agent={agent} />
        </button>)}
    </div>
    <p className="kb-review-hint">{tr('选择会话后编辑消息，确认发送后才会派发。')}</p>
  </>
}

// Reuse the assistant's structured timeline without opening chat, subscribing
// to its event stream, or giving the read-only inspector a composer.
export function ReadOnlyActivity({data}: {data: PersonalExecution}) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({messages: [], isDisabled: true, onNew: async () => {}})
  return <AssistantRuntimeProvider runtime={runtime}>
    <HerdrActivityUI />
    <HerdrActivity data={data} />
  </AssistantRuntimeProvider>
}

type InspectionProps = Pick<ReviewProps, 'root' | 'current' | 'finish' | 'reversible' | 'openNote'> & {
  picker: ReactNode
  title: string
  link: BoardTracking; choose: (agent: PersonalChatAgent) => void; reviewable: boolean; links: BoardTracking[]
}
function Inspection({root, link, picker, title, current, choose, finish, reversible, reviewable, links, openNote}: InspectionProps) {
  const otherPending = links.some(row => row !== link && boardStage(row) !== 'done')
  const verifying = useRef<BoardTracking[] | undefined>(undefined)
  const query = useQuery({
    queryKey: ['board-execution', root, link.path, link.agent_id, link.machine, link.created_ms],
    queryFn: async ({signal}) => {
      const result = await getBoardExecution(root, link, signal, verifying.current)
      if (!matchesSession(result, link.agent_id, link.machine, link.created_ms)) {
        throw Object.assign(Error(tr('跟进记录或会话已变化，请刷新看板')), {status: 409})
      }
      return result
    },
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const [changed, setChanged] = useState(false)
  const data = query.isError ? undefined : query.data
  const agent = data?.agent
  const identityChanged = query.error && 'status' in query.error && query.error.status === 409
  const canReply = agent?.herdr && !['removed', 'finished'].includes(agent.state)
  const summary = data && (data.detail || executionStep(data))
  const done = data && !data.waiting && reviewable && !link.stale && agent?.state === 'done' && !data.exit_code
  const report = data && ['done', 'finished', 'error'].includes(data.agent.state)
  const accept = useRef<HTMLButtonElement>(null)
  async function confirm() {
    const button = accept.current
    if (!button || !data || !finish || query.isFetching || verifying.current) return
    verifying.current = links
    const next = await query.refetch({cancelRefetch: false})
    verifying.current = undefined
    if (accept.current !== button || !button.isConnected || next.isError || !next.data) return
    const latest = next.data
    if (latest.waiting) return
    if (latest.agent.state !== 'done' || latest.exit_code || data.turn !== latest.turn || data.detail !== latest.detail ||
        data.events.at(-1)?.at !== latest.events.at(-1)?.at || data.events_unavailable !== latest.events_unavailable ||
        JSON.stringify(data.report) !== JSON.stringify(latest.report)) {
      setChanged(true)
      return
    }
    // A successful read is not enough. Require the host to confirm the
    // complete set and echo its exact session versions back on move.
    if (latest.verified && !latest.pending && latest.review_sessions?.length) finish(latest.review_sessions)
    else if (!latest.pending) setChanged(true)
  }
  return <>
    <div className="kb-inspection">
      <div className="kb-session-id">
        {picker || <code title={link.agent_id}>@{link.agent_id}</code>}
        {agent && <SessionState agent={agent} />}
        <button className="icon-button" type="button" disabled={query.isFetching} aria-label={tr('刷新执行状态')}
          title={tr('刷新执行状态')} onClick={() => { setChanged(false); void query.refetch() }}><Icon name="refresh" /></button>
      </div>
      {query.isError ? <p role="alert">{identityChanged ? tr('跟进记录或会话已变化，请刷新看板') : tr('无法刷新会话状态')}</p> :
        !data ? <p role="status">{tr('正在读取执行状态…')}</p> : <>
          <div className="kb-observed">
            <span>{link.sync_status ? tr('同步任务状态') : tr('记录进度')}</span>
            {!!data.turn && <span>{tr('第 {0} 轮', data.turn)}</span>}
            <time title={new Date(data.observed_ms).toLocaleString()}>{tr('上次刷新')} {activityTime(data.observed_ms)}</time>
          </div>
          {link.stale && <p role="status">{tr('上次跟进未成功，请检查会话连接和笔记中的进度标记。')}</p>}
          {data.waiting && <p role="status">{tr('等待前置')}</p>}
          {data.pending && <p role="alert"><code>@{data.pending}</code> · {tr('会话尚未成功完成，请切换会话核对进展')}</p>}
          {changed && <p role="status">{tr('会话有新进展，请重新核对')}</p>}
          {report ? <TaskReport key={data.observed_ms} data={data} title={title} otherPending={otherPending} /> :
            summary && <p className="kb-summary">{summary}</p>}
          {current && agent?.herdr && agent.state === 'permission' && !link.stale && data.exit_code == null &&
            <TaskPermission root={root} link={link} turn={data.turn} disabled={query.isFetching} />}
          {!report && data.detail && data.exit_code != null && <p>{tr('退出码 {0}', data.exit_code)}</p>}
          {!!data.events.length && <ReadOnlyActivity data={data} />}
          {!report && data.events_unavailable && <p>{tr('暂时无法读取执行记录')}</p>}
          {done && !otherPending && !data.pending && <p className="kb-verdict">{!finish ? tr('当前列不允许直接移至「已完成」') :
            reversible ? tr('核对结果后可将任务移至「已完成」') :
              tr('验收将移至「已完成」，此操作无法撤销')}</p>}
        </>}
    </div>
    <footer>
      <button type="button" className="text-button" onClick={openNote}>{tr('查看笔记')}</button>
      {canReply && <button type="button" disabled={!current || query.isFetching} className="plain-button"
        onClick={() => choose({...agent, created_ms: link.created_ms, linked_note: link.path})}>{tr('继续跟进')}</button>}
      {current && done && finish && !otherPending && <button type="button" className="primary-button" ref={accept}
        disabled={query.isFetching} onClick={() => void confirm()}>{tr('验收并完成')}</button>}
    </footer>
  </>
}
