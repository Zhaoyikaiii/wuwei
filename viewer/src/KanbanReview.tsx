import {AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessage} from '@assistant-ui/react'
import {useQuery} from '@tanstack/react-query'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {getBoardExecution, type BoardTracking, type PersonalChatAgent, type PersonalExecution} from './api'
import {activityTime, executionStep, HerdrActivity, HerdrActivityUI} from './HerdrActivity'
import {Icon} from './Icon'
import {boardNote, boardStage, useBoardTasks} from './KanbanTask'
import {matchesSession, SessionState, SessionTitle, sessionState, useSessionList} from './PersonalSessions'
import {Modal} from './Search'
import {tr} from './i18n'
import type {BoardItem} from './mygo'

export type TaskReview = {item: BoardItem; field: string; link?: BoardTracking}
type ReviewProps = {
  root: string; review: TaskReview; close: () => void; openNote: () => void
  current: boolean; finish?: () => void; reversible: boolean
}

export function KanbanReview({root, review, current, close: dismiss, openNote, finish, reversible}: ReviewProps) {
  const tasks = useBoardTasks()!
  const panel = useRef<HTMLDivElement>(null)
  const {item, field, link} = review
  const note = boardNote(item, field)
  const links = tasks.links.get(item.path) ?? []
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
    tasks.open(note, agent)
  }
  const match = selected && links.find(row => row.agent_id === selected.agent_id &&
    row.created_ms === selected.created_ms && row.machine === selected.machine)
  const picker = links.length > 1 && <select className="kb-session" aria-label={tr('跟进会话')} value={match?.agent_id ?? ''}
    onChange={e => select(links.find(row => row.agent_id === e.target.value))}>
    {!match && <option value="" disabled>{tr('跟进记录已变化')}</option>}
    {links.map(row => <option key={row.agent_id} value={row.agent_id}>@{row.agent_id}
      {row !== match && ' · ' + (row.stale ? tr('进度未更新') : tr(sessionState(row.state).label))}</option>)}
  </select>
  return createPortal(<Modal title={title} className="kb-review" close={close}>
    <div ref={panel} className="kb-review-content" onKeyDown={e => e.stopPropagation()}>
      <header>
        <div><small>{title}</small><h2 title={note.path}>{note.title}</h2></div>
        <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
      </header>
      {!current && <p className="kb-review-hint" role="alert">{tr('卡片已变化，请关闭后重新打开')}</p>}
      {selected ? <>
        {match?.created_ms && match.machine ? <Inspection
          root={root} link={match} current={current} choose={choose} reversible={reversible} picker={picker}
          reviewable={item.entity === 'task' && field === 'status' && item.value !== 'done'}
          otherPending={links.some(row => row !== match && boardStage(row) !== 'done')}
          finish={finish && (() => { close(); finish() })}
          openNote={() => { close(); openNote() }} /> :
          <div className="kb-review-hint">{picker}<p role="alert">{tr('跟进记录或会话已变化，请刷新看板')}</p></div>}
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
function Activity({data}: {data: PersonalExecution}) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({messages: [], isDisabled: true, onNew: async () => {}})
  return <AssistantRuntimeProvider runtime={runtime}>
    <HerdrActivityUI />
    <HerdrActivity data={data} />
  </AssistantRuntimeProvider>
}

type InspectionProps = Pick<ReviewProps, 'root' | 'current' | 'finish' | 'reversible' | 'openNote'> & {
  picker: ReactNode
  link: BoardTracking; choose: (agent: PersonalChatAgent) => void; reviewable: boolean; otherPending: boolean
}
function Inspection({root, link, picker, current, choose, finish, reversible, reviewable, otherPending, openNote}: InspectionProps) {
  const query = useQuery({
    queryKey: ['board-execution', root, link.path, link.agent_id, link.machine, link.created_ms],
    queryFn: async ({signal}) => {
      const result = await getBoardExecution(root, link, signal)
      if (!matchesSession(result, link.agent_id, link.machine, link.created_ms)) {
        throw Object.assign(Error(tr('跟进记录或会话已变化，请刷新看板')), {status: 409})
      }
      return result
    },
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const [changed, setChanged] = useState('')
  const data = query.isError ? undefined : query.data
  const agent = data?.agent
  const identityChanged = query.error && 'status' in query.error && query.error.status === 409
  const canReply = agent?.herdr && !['removed', 'finished'].includes(agent.state)
  const summary = data && (data.detail || executionStep(data))
  const done = data && reviewable && agent?.state === 'done' && !data.exit_code
  const accept = useRef<HTMLButtonElement>(null)
  async function confirm() {
    const button = accept.current
    if (!button || !data || !finish || query.isFetching) return
    const next = await query.refetch({cancelRefetch: false})
    if (accept.current !== button || !button.isConnected || next.isError || !next.data) return
    const latest = next.data
    if (latest.agent.state !== 'done' || latest.exit_code || data.turn !== latest.turn || data.detail !== latest.detail ||
        data.events.at(-1)?.at !== latest.events.at(-1)?.at) {
      setChanged(link.agent_id)
      return
    }
    finish()
  }
  return <>
    <div className="kb-inspection">
      <div className="kb-session-id">
        {picker || <code title={link.agent_id}>@{link.agent_id}</code>}
        {agent && <SessionState agent={agent} />}
        <button className="icon-button" type="button" disabled={query.isFetching} aria-label={tr('刷新执行状态')}
          title={tr('刷新执行状态')} onClick={() => { setChanged(''); void query.refetch() }}><Icon name="refresh" /></button>
      </div>
      {query.isError ? <p role="alert">{identityChanged ? tr('跟进记录或会话已变化，请刷新看板') : tr('无法刷新会话状态')}</p> :
        !data ? <p role="status">{tr('正在读取执行状态…')}</p> : <>
          <div className="kb-observed">
            <span>{link.sync_status ? tr('同步任务状态') : tr('记录进度')}</span>
            {!!data.turn && <span>{tr('第 {0} 轮', data.turn)}</span>}
            <time title={new Date(data.observed_ms).toLocaleString()}>{tr('上次刷新')} {activityTime(data.observed_ms)}</time>
          </div>
          {link.stale && <p role="status">{tr('上次跟进未成功，请检查会话连接和笔记中的进度标记。')}</p>}
          {changed === link.agent_id && <p role="status">{tr('会话有新进展，请重新核对')}</p>}
          {summary && <p className="kb-summary">{summary}</p>}
          {data.detail && data.exit_code != null && <p>{tr('退出码 {0}', data.exit_code)}</p>}
          {!!data.events.length && <Activity data={data} />}
          {data.events_unavailable && <p>{tr('暂时无法读取执行记录')}</p>}
          {done && <p className="kb-verdict">{otherPending ? tr('还有其他会话未完成，请先核对进展') :
            !finish ? tr('当前列不允许直接移至「已完成」') : reversible ? tr('核对结果后可将任务移至「已完成」') :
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
