import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime,
  type AppendMessage, type ThreadAssistantMessagePart, type ThreadMessageLike,
} from '@assistant-ui/react'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {agentApi, type PersonalChatAgent, type PersonalExecution} from './api'
import {isLiveTerminal} from './agentLabels'
import {ConsoleMarkdown} from './ConsoleMarkdown'
import {useDesk} from './desk'
import {activityTime, bareStatus, ConsoleActivity, consoleParts, toolsNotice} from './HerdrActivity'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {useHerdrInbox} from './Inbox'
import type {InboxRow} from './inboxModel'
import {MobileTerminal} from './MobileTerminal'
import {useExecution} from './PersonalExecution'
import {matchesSession, sessionState} from './PersonalSessions'
import {Modal} from './Search'

type Props = {
  selected: InboxRow; current?: InboxRow; target?: PersonalChatAgent; connected: boolean
  title: string; machine: string; group?: string; inbox: ReturnType<typeof useHerdrInbox>
  refresh: () => void; close: () => void
}
type Sent = {id: string; at: number; text: string; pending: boolean}
type Delivery = {state: 'sending'} | {state: 'sent'; at: number} | {state: 'error'; key?: {keys: string[]; context: string}}
const offlineStates = new Set(['finished', 'removed', 'exited', 'disconnected', 'lost', 'offline'])

function timeline(sent: Sent[], parts: ThreadAssistantMessagePart[], replies?: PersonalExecution['replies']) {
  const messages: ThreadMessageLike[] = sent.map(item => ({
    id: item.id, role: 'user', createdAt: new Date(item.at), content: item.text, metadata: {custom: {pending: item.pending}},
  }))
  for (const [i, reply] of (replies ?? []).entries()) {
    const previous = replies?.[i - 1]
    if (previous?.at === reply.at && previous.text === reply.text) continue
    messages.push({id: 'reply-' + reply.at + '-' + i, role: 'assistant', createdAt: new Date(reply.at), content: reply.text})
  }
  messages.sort((a, b) => a.createdAt!.getTime() - b.createdAt!.getTime())
  // Place paired calls by start time, even if a follow-up preceded completion.
  const result: ThreadMessageLike[] = []
  let start = 0
  function activityBefore(end: number) {
    let i = start
    for (; i < parts.length; ++i) {
      const part = parts[i]
      const time = part.type === 'tool-call' ? part.timing?.startedAt ?? Number(part.artifact)
        : part.type === 'data' ? part.data.at : 0
      if (time >= end) break
    }
    if (i > start) {
      result.push({id: 'activity-' + (result.at(-1)?.id ?? 'start'), role: 'assistant', content: parts.slice(start, i)})
      start = i
    }
  }
  for (const message of messages) {
    activityBefore(message.createdAt!.getTime())
    result.push(message)
  }
  activityBefore(Infinity)
  return result
}

function SessionMessages({activeId, terminal}: {activeId?: string; terminal: () => void}) {
  return <ThreadPrimitive.Messages>{({message}) => {
    if (!message.content.length) return null
    const user = message.role === 'user'
    if (message.role === 'assistant' && message.id.startsWith('activity-')) {
      return <MessagePrimitive.Root>
        <ConsoleActivity parts={message.content} activeId={activeId} terminal={terminal} />
      </MessagePrimitive.Root>
    }
    return <MessagePrimitive.Root className="mobile-message" data-user={user}>
      <div className="console-meta">
        <span>{user ? 'you' : 'agent'}</span>
        <time>{activityTime(message.createdAt.getTime())}</time>
        {user && message.metadata.custom.pending === true && <span>{tr('发送中…')}</span>}
      </div>
      <MessagePrimitive.Content components={{Text: ConsoleMarkdown}} />
    </MessagePrimitive.Root>
  }}</ThreadPrimitive.Messages>
}

function useKeyboardViewport() {
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    const dialog = input.current?.closest('dialog')
    if (!viewport || !dialog) return
    function fit() {
      if (!viewport || !dialog) return
      const fitViewport = viewport.scale === 1 && viewport.height > 0
      dialog.style.setProperty('--vv-height', fitViewport ? viewport.height + 'px' : '')
      dialog.style.setProperty('--vv-top', fitViewport ? viewport.offsetTop + 'px' : '')
    }
    fit()
    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    return () => {
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
      dialog.style.removeProperty('--vv-height')
      dialog.style.removeProperty('--vv-top')
    }
  }, [])
  return input
}

export function MobileSession({selected, current, title, target, machine, group, inbox, connected, refresh, close}: Props) {
  const {root} = useDesk()
  const [details, setDetails] = useState(false)
  const [terminal, setTerminal] = useState(false)
  const [ended, setEnded] = useState(false)
  const end = useCallback(() => setEnded(true), [])
  const {terminal: t, status, current_vault, message, exit_code, kind} = current ?? selected
  const live = !!current && connected && isLiveTerminal(t) && exit_code == null && !offlineStates.has(t.status || '')
  const query = useExecution(live ? t.address : '', true)
  const data = query.data
  const changed = !current || !!(data && (
    (t.machine && data.agent.machine !== t.machine) || (data.agent.group_id && data.agent.group_id !== t.group_id) ||
    (t.pid && data.pid && t.pid !== data.pid) || (selected.created_ms && data.created_ms && selected.created_ms !== data.created_ms) ||
    (target?.created_ms && !matchesSession(data, target.id, target.machine, target.created_ms))))
  const stopped = data && (!data.agent.herdr || data.exit_code != null || offlineStates.has(data.agent.state))
  const available = live && !changed && !stopped && (!target?.created_ms || !!data && !query.isError)
  const preview = available && !query.isError && data && (!t.turn || !data.turn || data.turn >= t.turn) ? data : undefined
  const state = preview?.agent.state || kind || t.status || status
  const waiting = available && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const working = available && (state === 'working' || state === 'running' || state === 'pending')
  const turn = preview?.turn ?? t.turn
  const {events, tools, replies} = preview ?? {}
  const provider = preview?.agent.provider
  const active = !ended && (working || state === 'live')
  const {parts, activeId, latest} = useMemo(() => consoleParts(events ?? [], tools ?? [], active, provider),
    [events, tools, active, provider])
  // Inbox messages can be the session's opening prompt, even hours later.
  const step = preview?.detail || (waiting ? message : '')
  const detail = !bareStatus(step) && step !== replies?.at(-1)?.text && step !== events?.at(-1)?.title ? step : ''
  const toolsIssue = toolsNotice(preview?.tools_issue)
  const notice = changed ? tr('终端已变化，请刷新后重试') : inbox.query.isError ? tr('刷新失败，以下为上次结果')
    : !live || stopped ? tr('会话已离线，保留历史供查看') : ended ? tr('终端已断开')
    : query.isPending ? tr('正在读取执行状态…') : !preview || preview.events_unavailable ? tr('暂时无法读取执行记录') : ''
  const input = useKeyboardViewport()
  const [sent, setSent] = useState<Sent[]>([])
  const [delivery, setDelivery] = useState<Delivery>()
  const sending = useRef(false)
  const locked = !available || ended || delivery?.state === 'sending'
  const messages = useMemo(() => timeline(sent, parts, replies), [sent, parts, replies])
  // A retry must not apply a key (especially y + enter) to a different prompt.
  const keyContext = JSON.stringify([turn, state, message, preview?.detail, events?.at(-1)])

  async function send(action: {text: string} | {keys: string[]}) {
    if (!current || locked || sending.current) return
    sending.current = true
    setDelivery({state: 'sending'})
    const item = 'text' in action ? {text: action.text, id: 'mobile-' + sent.length, at: Date.now(), pending: true} : undefined
    if (item) setSent(rows => [...rows, item])
    try {
      const result = await agentApi.sendInboxInput(current, action)
      if (!result?.ok) throw Error(tr('发送失败，请重试。'))
      if (item) setSent(rows => rows.map(row => row === item ? {...row, pending: false} : row))
      setDelivery({state: 'sent', at: Date.now()})
    } catch {
      if (item) {
        setSent(rows => rows.filter(row => row !== item))
        if (input.current) runtime.thread.composer.setText(item.text)
      }
      setDelivery({state: 'error', key: 'keys' in action ? {keys: action.keys, context: keyContext} : undefined})
    } finally {
      sending.current = false
      if (input.current) {
        void inbox.query.refetch({cancelRefetch: false})
        void query.refetch({cancelRefetch: false})
      }
    }
  }
  const onNew = (message: AppendMessage) => send({text: message.content.filter(c => c.type === 'text').map(c => c.text).join('\n')})
  const interrupt = () => send({keys: ['ctrl+c']})
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages, convertMessage: row => row, isDisabled: !available || ended, isSendDisabled: locked,
    isRunning: working, onNew, onCancel: interrupt,
    // During a run assistant-ui requires a queue adapter for Send. Herdr
    // accepts follow-ups directly. Keep no backlog to dispatch on reconnect.
    queue: working ? {
      items: [], steerItems: [], enqueue: onNew, steer: onNew, move() {}, edit() {}, remove() {},
    } : undefined,
  })
  const label = sessionState(state).label
  const statusText = !live || stopped || ended ? tr('已断开') : changed ? tr('状态未知')
    : waiting && label === '状态未知' ? tr('等待确认') : working ? tr('运行中') : tr(label)
  const address = t.address.split('/').at(-1)
  const showTerminal = () => setTerminal(true)
  const retry = delivery?.state === 'error' && !delivery.key
  const retryKeys = delivery?.state === 'error' && delivery.key?.context === keyContext && delivery.key.keys
  return <Modal title={tr('会话详情')} close={close} className="mobile-detail mobile-session">
    <header className="mobile-header">
      <button type="button" className="mobile-back icon-button" aria-label={tr('返回')} onClick={close}><Icon name="left" /></button>
      <div className="mobile-title">
        <strong title={title}>{title}</strong>
        <span className="mobile-state" data-status={!available || ended ? 'unknown' : waiting ? 'blocked' : working ? 'working' : status}
          role="img" aria-label={statusText} title={statusText}><i /></span>
        <code>{address} · <span>{machine}</span>{turn != null && ' · #' + turn}</code>
      </div>
      <button type="button" className="icon-button" aria-label={tr('详情')} aria-expanded={details} onClick={() => setDetails(!details)}>
        <Icon name="more" />
      </button>
      <button type="button" aria-label={tr('刷新')} className="icon-button" disabled={inbox.query.isFetching || query.isFetching}
        onClick={() => { refresh(); if (live) void query.refetch(); setEnded(false) }}><Icon name="refresh" /></button>
    </header>
    {details && <div className="mobile-info">
      <dl>
        <dt>{tr('会话详情')}</dt><dd>{title}</dd>
        <dt>{tr('会话状态')}</dt><dd>{statusText}
          {!!preview?.agent.progress && <code> · {preview.agent.progress}%</code>}
          {turn != null && <code> · {tr('第 {0} 轮', turn)}</code>}
          {exit_code != null && <code> · {tr('退出码 {0}', exit_code)}</code>}
        </dd>
        <dt>{tr('目标机器')}</dt><dd><code>{machine}</code></dd>
        <dt>{tr('终端地址')}</dt><dd><code>{t.address}</code></dd>
        <dt>{tr('工作目录')}</dt><dd><code>{t.cwd || '—'}</code></dd>
        <dt>{tr('知识库')}</dt><dd><code>{t.vault || (current_vault ? root : tr('未关联'))}</code></dd>
        <dt>{tr('工作组')}</dt><dd>{(current_vault && group) || <code>{t.group_id || tr('未关联')}</code>}</dd>
      </dl>
    </div>}
    <div className="mobile-switch">
      <button type="button" aria-pressed={!terminal} onClick={() => setTerminal(false)}>{tr('动态')}</button>
      <button type="button" aria-pressed={terminal} disabled={!available} onClick={showTerminal}>{tr('终端')}</button>
      {waiting && <span>{statusText}</span>}
      {preview && <time title={tr('上次刷新')}>{activityTime(preview.observed_ms)}</time>}
    </div>
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="mobile-thread">
        {terminal ? available && !ended ? <MobileTerminal session={selected} end={end} /> :
          <div className="mobile-scroll"><p role="status">{notice}</p></div> :
          <ThreadPrimitive.Viewport className="mobile-scroll" aria-label={tr('动态')} role="log" scrollToBottomOnRunStart={false}>
            <SessionMessages activeId={activeId} terminal={showTerminal} />
            {toolsIssue && <p>{toolsIssue}</p>}
            {!messages.length && !detail && !notice && !toolsIssue && <p>{tr('暂无执行记录，切换到「终端」查看实时输出。')}</p>}
            {detail && !changed && <div className="mobile-step"><ConsoleMarkdown text={detail} /></div>}
            {notice && <p role="status">{notice}</p>}
          </ThreadPrimitive.Viewport>}
        <footer className="mobile-controls">
          {!terminal && latest && <ThreadPrimitive.ScrollToBottom className="console-latest" behavior="smooth" title={tr('回到最新消息')}>
            <span>{latest}</span>{activeId && <small>{tr('运行中')}</small>}<Icon name="down" />
          </ThreadPrimitive.ScrollToBottom>}
          <div className="mobile-keys">
            <button type="button" disabled={locked} onClick={() => void send({keys: ['enter']})}>⏎ enter</button>
            <button type="button" disabled={locked} onClick={() => void send({keys: ['esc']})}>esc</button>
            {working ? <ComposerPrimitive.Cancel disabled={locked} aria-label={tr('中断')} title="Ctrl+C">^C</ComposerPrimitive.Cancel> :
              <button type="button" disabled={locked} aria-label={tr('中断')} title="Ctrl+C" onClick={() => void interrupt()}>^C</button>}
            {waiting && <>
              <button type="button" disabled={locked} aria-label={tr('允许 (y)')} onClick={() => void send({keys: ['y','enter']})}>y</button>
              <button type="button" disabled={locked} aria-label={tr('拒绝 (n)')} onClick={() => void send({keys: ['n','enter']})}>n</button>
            </>}
            <div className="console-receipt" role={delivery?.state === 'error' ? 'alert' : 'status'}>
              {delivery?.state === 'sending' && tr('发送中…')}
              {delivery?.state === 'sent' && <>{tr('已发送')} <time>{activityTime(delivery.at).slice(0, 5)}</time></>}
              {delivery?.state === 'error' && <span title={tr('未确认送达，请先核对终端再重试。')}>{tr('未确认送达')}</span>}
              {retry && <ComposerPrimitive.Send disabled={locked}>{tr('重试')}</ComposerPrimitive.Send>}
              {retryKeys && <button type="button" disabled={locked} onClick={() => void send({keys: retryKeys})}>
                {tr('重试')} {retryKeys[0]}
              </button>}
            </div>
          </div>
          <ComposerPrimitive.Root className="mobile-compose">
            <ComposerPrimitive.Input ref={input} minRows={1} maxRows={4} submitMode="none" cancelOnEscape={false}
              readOnly={delivery?.state === 'sending'} aria-label={tr('发给会话 {0}', t.address)}
              placeholder={available && !ended ? tr('发给会话 {0}', t.address) : tr('会话已断开')}
              onChange={() => { if (delivery?.state !== 'sending') setDelivery(undefined) }} />
            <ComposerPrimitive.Send aria-label={tr(retry ? '重试' : '发送')} disabled={locked}><Icon name="arrowUp" /></ComposerPrimitive.Send>
          </ComposerPrimitive.Root>
        </footer>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  </Modal>
}
