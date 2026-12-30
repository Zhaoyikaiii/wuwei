import {createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react'
import {flushSync} from 'react-dom'
import {useBotMachine} from './machineBot'
import {SessionActions} from './SessionActions'
import {useQuery} from '@tanstack/react-query'
import {getPersonalExecution, type PersonalChatAgent, type PersonalChatMessage, type PersonalExecution} from './api'
import {activityTime, executionStep, HerdrActivity} from './HerdrActivity'
import {trackToolRead, type ExecutionView} from './executionTools'
import {Icon} from './Icon'
import {displayIdentity, sessionName} from './agentLabels'
import {tr} from './i18n'
import {matchesSession, PersonalSessions, SessionState, sessionRef, sessionContext, visibleAddress} from './PersonalSessions'

const desktopQuery = '(min-width: 800px) and (hover: hover) and (pointer: fine)'
function observeLayout(notify: () => void) {
  const query = window.matchMedia?.(desktopQuery)
  query?.addEventListener('change', notify)
  return () => query?.removeEventListener('change', notify)
}
export function useDesktopLayout() {
  return useSyncExternalStore(observeLayout, () => !!window.matchMedia?.(desktopQuery).matches)
}

// The event ring is bounded. During a long run it can fill with redraws of
// the same status. Keep the first observation and real transitions while this
// particular session is open.
function withRecentEvents(previous: PersonalExecution | undefined, next: PersonalExecution) {
  if (!previous || !next.created_ms || previous.created_ms !== next.created_ms ||
      previous.agent.id !== next.agent.id || previous.agent.machine !== next.agent.machine ||
      previous.pid !== next.pid || !previous.events.length || next.events_unavailable) return next
  const events = previous.events.slice()
  const since = events[events.length - 1].at
  let status = events.slice().reverse().find(e => e.kind === 'status')
  for (const row of next.events) {
    if (row.at < since || (row.at === since && events.some(e => e.at === since && e.kind === row.kind &&
      e.call_id === row.call_id && e.state === row.state && e.title === row.title && e.turn === row.turn && e.percent === row.percent))) continue
    if (row.kind === 'status') {
      if (status && row.state === status.state && row.title === status.title && row.turn === status.turn && row.percent === status.percent) continue
      status = row
    }
    events.push(row)
  }
  return {...next, events: events.slice(-12)}
}

export const executionKey = (id: string) => ['personal', 'agents', 'execution', id]

export const mobileExecutionKey = (id: string, session: string) => [...executionKey(id), 'replies', session]

export function useExecution(id: string, mobile?: {session: string; live: boolean; fetchOnce?: boolean}) {
  const replies = !!mobile
  return useQuery({
    queryKey: mobile ? mobileExecutionKey(id, mobile.session) : executionKey(id),
    queryFn: async ({signal, queryKey, client}) => {
      const next = await getPersonalExecution(id, signal, replies)
      if (next.agent.id !== id) throw new Error(tr('无法刷新会话状态'))
      const previous = client.getQueryData<ExecutionView>(queryKey)
      return trackToolRead(previous, withRecentEvents(previous, next), Date.now())
    },
    enabled: !!id && (!mobile || mobile.live || !!mobile.fetchOnce), retry: false, gcTime: 0, staleTime: mobile ? 0 : 1000,
    refetchInterval: q => {
      if (mobile && !mobile.live) return false
      if (q.state.error) return 8000
      const state = q.state.data?.agent.state
      if (state === 'finished' || state === 'removed') return false
      if (replies) return 2500
      if (state === 'idle' || state === 'done') return 5000
      return 1500
    },
  })
}

type ExecQuery = ReturnType<typeof useExecution>
const Receipt = createContext<{request: PersonalChatMessage; query: ExecQuery; hide: () => void} | undefined>(undefined)

// Only an explicit @ starts following a session. Dismissing the status stops polling.
export function ExecutionProvider({request, children}: {request?: PersonalChatMessage; children: ReactNode}) {
  const [hidden, setHidden] = useState('')
  const {host} = useBotMachine()
  const active = host.online && request?.agent_id && request.id !== hidden ? request : undefined
  const query = useExecution(active?.agent_id ?? '')
  const {refetch} = query
  useEffect(() => {
    if (active?.status === 'done') void refetch({cancelRefetch: false})
  }, [active?.id, active?.status, refetch])
  return <Receipt value={active && {request: active, query, hide: () => setHidden(active.id)}}>
    {children}
  </Receipt>
}

export function ExecutionReceipt({turn}: {turn: string}) {
  const live = useContext(Receipt)
  if (!live || live.request.id !== turn) return null
  const {data, isError} = live.query
  if (isError || !data) return null
  // Herdr returns the session's recent history. An earlier task in the same
  // session must not appear to have run on behalf of this chat turn.
  const since = Date.parse(live.request.time)
  if (data.observed_ms < since) return null
  return <div className="execution-receipt">
    <HerdrActivity key={data.agent.id} data={data} since={since} />
  </div>
}

function ExecutionDetail({query, follow}: {query: ExecQuery; follow?: (id: string) => void}) {
  const {data, isError} = query
  const notice = <div className="execution-empty" role="status">
    {isError ? tr('无法刷新会话状态') : tr('正在读取执行状态…')}
    {isError && <button type="button" onClick={() => void query.refetch()}>{tr('重试')}</button>}
  </div>
  if (!data) return notice
  const {agent, turn, observed_ms: observed} = data
  const title = [sessionName(agent.title, agent.provider), sessionContext(agent)].filter(Boolean).join(' · ') || tr('执行动态')
  return <div className="execution-detail">
    {isError ? notice : <div className="execution-head">
      <strong title={title}>{title}</strong>
      <span className="execution-refresh">{tr('上次刷新')}<time dateTime={new Date(observed).toISOString()}>{activityTime(observed)}</time></span>
    </div>}
    <div className="execution-identity">
      <code>{visibleAddress(agent.id)}</code>
      {!isError && !!turn && <span>{tr('第 {0} 轮', turn)}</span>}
      {!isError && <SessionState agent={agent} />}
    </div>
    {!isError && data.detail && <p className="execution-message">{data.detail}</p>}
    {!isError && data.exit_code != null && <code className="execution-exit">{tr('退出码 {0}', data.exit_code)}</code>}
    <SessionActions data={data} unavailable={isError} follow={follow} />
    {!isError && <HerdrActivity key={agent.id} data={data} />}
    {!isError && data.events_unavailable && <p className="execution-empty">{tr('暂时无法读取执行记录')}</p>}
  </div>
}

export function useExecutionBar(inline?: PersonalChatAgent) {
  const {target, choose} = useContext(PersonalSessions)!
  const selected = target ?? inline
  const receipt = useContext(Receipt)
  const latest = receipt?.request
  const id = selected?.id || latest?.agent_id || ''
  const same = !!receipt && id === latest?.agent_id
  const {host} = useBotMachine()
  const inspected = useExecution(!host.online || same ? '' : id)
  const query = same ? receipt.query : inspected
  const data = query.data
  const replaced = !!(selected && data && ((selected.machine && selected.machine !== data.agent.machine) ||
    (selected.created_ms && !matchesSession(data, id, selected.machine, selected.created_ms))))
  // History tags and fork results contain just an address. Resolve once,
  // then keep that identity in the draft, including across panel dismissal.
  useLayoutEffect(() => {
    if (target && !target.created_ms && !replaced && !query.isError && data?.agent.herdr &&
        data.created_ms && data.agent.machine && matchesSession(data, id, data.agent.machine, data.created_ms)) {
      choose({...data.agent, created_ms: data.created_ms})
    }
  }, [target, replaced, query.isError, data, id, choose])
  const blocked = !!selected && (replaced || query.isError || !selected.created_ms || !selected.machine ||
    ['removed', 'finished'].includes(data?.agent.state ?? selected.state))
  return {selected, inline, choose, receipt, latest, id, same, query, replaced, blocked}
}

type ExecutionProps = {
  bar: ReturnType<typeof useExecutionBar>
  input?: string
  show: () => void
  disabled: boolean
}

export function ExecutionBar({bar, input, show, disabled}: ExecutionProps) {
  const {selected, inline, choose, receipt, latest, id, same, query, replaced} = bar
  const [expanded, setExpanded] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const hide = () => {setExpanded(''); trigger.current?.focus({preventScroll:true})}
  useEffect(() => {
    if (expanded && expanded !== id) setExpanded('')
  }, [expanded, id])
  if (!id) return null
  const snapshot = !query.isError && !replaced ? query.data : undefined
  const agent = snapshot?.agent ?? selected ?? sessionRef(id)
  const delivery = !selected ? latest?.status : undefined
  const clear = selected ? tr('移除会话') : tr('收起会话状态')
  const blocked = agent.state === 'finished' || agent.state === 'removed'
  const line = delivery === 'queued' ? tr('任务排队中，尚未送达') : delivery === 'running' ? tr('正在发送到 Herdr…')
    : replaced ? tr('会话状态已变化，请取消后重新选择。') : query.isError ? tr('无法刷新会话状态') : snapshot ? executionStep(snapshot) : tr('正在读取执行状态…')
  const description = [sessionName(agent.title, selected?.title, agent.provider), sessionContext(agent)].filter(Boolean).join(' · ')
  return <>
    <div className="personal-session-bar execution-bar" data-target={!!selected}>
      <button type="button" className="personal-session-focus" aria-label={selected ? tr('更换会话 {0}', visibleAddress(id)) : tr('发给会话 {0}', visibleAddress(id))}
        title={description} disabled={disabled || (!selected && blocked)}
        aria-haspopup={selected ? 'listbox' : undefined}
        onClick={() => selected ? show() : choose({...agent, created_ms: snapshot?.created_ms ?? agent.created_ms})}>
        <span>{selected ? tr('发给') : tr('跟进')}</span><code>{visibleAddress(id)}</code>
        {selected && <Icon name="down" />}<small>{description}</small>
      </button>
      <button type="button" ref={trigger} className="execution-line" aria-label={tr('查看执行详情')} aria-expanded={expanded === id} disabled={replaced}
        title={line || tr('查看执行详情')} onClick={() => setExpanded(expanded === id ? '' : id)}
        onKeyDown={e => {if (e.key === 'Escape' && expanded) {e.stopPropagation(); hide()}}}>
        {line && <span className="execution-step">{displayIdentity(line)}</span>}
        {!!snapshot?.turn && <code>{tr('第 {0} 轮', snapshot.turn)}</code>}
        <span className="personal-session-live" role="status" aria-live="polite">
          {delivery === 'queued' ? tr('排队中') : delivery === 'running' ? tr('发送中…')
          : replaced || query.isError ? tr('状态不可用') : !snapshot && agent.state === 'unknown' ? tr('连接中…') : <SessionState agent={agent} />}
        </span>
        <Icon name="right" />
      </button>
      <button type="button" className="personal-session-clear" title={clear} aria-label={clear} onClick={() => {
        receipt?.hide()
        if (selected) choose(undefined, inline ? input : undefined)
      }}><Icon name="close" /></button>
    </div>
    {!replaced && expanded === id && <section aria-label={tr('执行详情')} className="execution-panel"
      onKeyDown={e => {if (e.key === 'Escape') {e.stopPropagation(); hide()}}}>
      <div className="execution-head">
        <strong>{tr('执行详情')}</strong>
        <button type="button" className="icon-button" title={tr('关闭')} aria-label={tr('关闭')} onClick={hide}><Icon name="close" /></button>
      </div>
      <ExecutionDetail query={query} follow={disabled ? undefined : destination => {
        // Changing the recipient is explicit and never sends the draft.
        flushSync(() => setExpanded(''))
        if (same) receipt?.hide()
        choose(sessionRef(destination), inline ? input : undefined)
      }} />
    </section>}
  </>
}
