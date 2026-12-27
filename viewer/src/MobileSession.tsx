import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime,
  type AppendMessage, type ThreadMessageLike,
} from '@assistant-ui/react'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {agentApi, type PersonalChatAgent, type PersonalExecution} from './api'
import {isLiveTerminal} from './agentLabels'
import {useDesk} from './desk'
import {activityTime, executionStep, HerdrActivityParts, HerdrActivityUI, herdrParts} from './HerdrActivity'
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
const offlineStates = new Set(['finished', 'removed', 'exited', 'disconnected', 'lost', 'offline'])

function timeline(sent: Sent[], events?: PersonalExecution['events'], tools?: PersonalExecution['tools'], replies?: PersonalExecution['replies']) {
  const messages: ThreadMessageLike[] = sent.map(item => ({
    id: item.id, role: 'user', createdAt: new Date(item.at), content: item.text, metadata: {custom: {pending: item.pending}},
  }))
  for (const [i, reply] of (replies ?? []).entries()) {
    messages.push({id: 'reply-' + reply.at + '-' + i, role: 'assistant', createdAt: new Date(reply.at), content: reply.text})
  }
  messages.sort((a, b) => a.createdAt!.getTime() - b.createdAt!.getTime())
  // Pair tool calls before placing them between messages. A call may
  // complete after a follow-up was sent while the agent was working.
  const rows = [...(events ?? []), ...(tools ?? [])]
  const at = (row: typeof rows[number]) => 'at' in row ? row.at : row.started_ms
  const parts = herdrParts(rows.sort((a, b) => at(a) - at(b)))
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

function SessionMessages() {
  return <ThreadPrimitive.Messages>{({message}) => {
    if (!message.content.length) return null
    const user = message.role === 'user'
    return <MessagePrimitive.Root className="mobile-message" data-user={user}>
      {message.id.startsWith('activity-') ? <HerdrActivityParts /> : <>
        <div className="mobile-meta">
          <strong>{tr(user ? '你' : '助手')}</strong>
          <time>{activityTime(message.createdAt.getTime())}</time>
          {user && <span>{tr(message.metadata.custom.pending ? '发送中…' : '已发送')}</span>}
        </div>
        <MessagePrimitive.Content components={{Text: ({text}) => <p>{text}</p>}} />
      </>}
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
      const keyboard = viewport.scale === 1 && viewport.height < innerHeight - 80
      dialog.style.setProperty('--session-height', keyboard ? viewport.height + 'px' : '')
      dialog.style.setProperty('--session-top', keyboard ? viewport.offsetTop + 'px' : '')
    }
    fit()
    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    return () => {
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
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
  const waiting = state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const working = available && (state === 'working' || state === 'running' || state === 'pending')
  const turn = preview?.turn ?? t.turn
  const {events, tools, replies} = preview ?? {}
  const step = (preview && executionStep(preview)) || message
  const detail = step && step !== replies?.at(-1)?.text && step !== events?.at(-1)?.title ? step : ''
  const notice = changed ? tr('终端已变化，请刷新后重试') : inbox.query.isError ? tr('刷新失败，以下为上次结果')
    : !live || stopped ? tr('会话已离线，保留历史供查看') : ended ? tr('终端已断开')
    : query.isPending ? tr('正在读取执行状态…') : !preview || preview.events_unavailable ? tr('暂时无法读取执行记录') : ''
  const input = useKeyboardViewport()
  const [sent, setSent] = useState<Sent[]>([])
  const [delivery, setDelivery] = useState<'sending' | 'sent' | 'error' | 'key-error'>()
  const sending = useRef(false)
  const locked = !available || ended || delivery === 'sending'
  const messages = useMemo(() => timeline(sent, events, tools, replies), [sent, events, tools, replies])

  async function send(action: {text: string} | {keys: string[]}) {
    if (!current || locked || sending.current) return
    sending.current = true
    setDelivery('sending')
    const item = 'text' in action ? {text: action.text, id: 'mobile-' + sent.length, at: Date.now(), pending: true} : undefined
    if (item) setSent(rows => [...rows, item])
    try {
      const result = await agentApi.sendInboxInput(current, action)
      if (!result?.ok) throw Error(tr('发送失败，请重试。'))
      if (item) setSent(rows => rows.map(row => row === item ? {...row, pending: false} : row))
      setDelivery('sent')
    } catch {
      if (item) {
        setSent(rows => rows.filter(row => row !== item))
        if (input.current) runtime.thread.composer.setText(item.text)
      }
      setDelivery(item ? 'error' : 'key-error')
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
  return <Modal title={tr('会话详情')} close={close} className="mobile-detail mobile-session">
    <header className="mobile-header">
      <button type="button" className="mobile-back" onClick={close}><Icon name="left" />{tr('返回')}</button>
      <div className="mobile-title">
        <strong title={title}>{title}</strong>
        <div className="mobile-meta">
          <span className="mobile-state" data-status={!available || ended ? 'unknown' : waiting ? 'blocked' : working ? 'working' : status}>
            <i />{statusText}
            {!!preview?.agent.progress && <code>{preview.agent.progress}%</code>}
          </span>
          {turn != null && <code>{tr('第 {0} 轮', turn)}</code>}
          {exit_code != null && <code>{tr('退出码 {0}', exit_code)}</code>}
        </div>
      </div>
      <button type="button" aria-expanded={details} onClick={() => setDetails(!details)}>{tr('详情')}</button>
      <button type="button" aria-label={tr('刷新')} className="icon-button" disabled={inbox.query.isFetching || query.isFetching}
        onClick={() => { refresh(); if (live) void query.refetch(); setEnded(false) }}><Icon name="refresh" /></button>
    </header>
    {details && <div className="mobile-info">
      <dl>
        <dt>{tr('目标机器')}</dt><dd><code>{machine}</code></dd>
        <dt>{tr('终端地址')}</dt><dd><code>{t.address}</code></dd>
        <dt>{tr('工作目录')}</dt><dd><code>{t.cwd || '—'}</code></dd>
        <dt>{tr('知识库')}</dt><dd><code>{t.vault || (current_vault ? root : tr('未关联'))}</code></dd>
        <dt>{tr('工作组')}</dt><dd>{(current_vault && group) || <code>{t.group_id || tr('未关联')}</code>}</dd>
      </dl>
    </div>}
    <div className="mobile-switch">
      <button type="button" aria-pressed={!terminal} onClick={() => setTerminal(false)}>{tr('动态')}</button>
      <button type="button" aria-pressed={terminal} disabled={!available} onClick={() => setTerminal(true)}>{tr('终端')}</button>
      <span role="status">{delivery === 'sending' ? tr('发送中…') : delivery === 'sent' ? tr('已发送') : ''}</span>
      {preview && <time title={tr('上次刷新')}>{activityTime(preview.observed_ms)}</time>}
    </div>
    <AssistantRuntimeProvider runtime={runtime}>
      <HerdrActivityUI />
      <ThreadPrimitive.Root className="mobile-thread">
        {terminal ? available && !ended ? <MobileTerminal session={selected} end={end} /> :
          <div className="mobile-scroll"><p role="status">{notice}</p></div> :
          <ThreadPrimitive.Viewport className="mobile-scroll" aria-label={tr('动态')} role="log" scrollToBottomOnRunStart={false}>
            <SessionMessages />
            {!messages.length && !detail && !notice && <p>{tr('暂无执行记录，切换到「终端」查看实时输出。')}</p>}
            {detail && !changed && <p className="mobile-step">{detail}</p>}
            {notice && <p role="status">{notice}</p>}
          </ThreadPrimitive.Viewport>}
        <div className="mobile-controls">
          {(delivery === 'error' || delivery === 'key-error') && <p role="alert">{tr('未确认送达，请先核对终端再重试。')}</p>}
          <div className="mobile-keys">
            <button type="button" disabled={locked} onClick={() => void send({keys: ['enter']})}><code>Enter</code></button>
            <button type="button" disabled={locked} onClick={() => void send({keys: ['esc']})}><code>Esc</code></button>
            {working ? <ComposerPrimitive.Cancel disabled={locked} title="Ctrl+C">{tr('中断')}</ComposerPrimitive.Cancel> :
              <button type="button" disabled={locked} title="Ctrl+C" onClick={() => void interrupt()}>{tr('中断')}</button>}
            {waiting && <>
              <button type="button" disabled={locked} onClick={() => void send({keys: ['y','enter']})}><code>{tr('允许 (y)')}</code></button>
              <button type="button" disabled={locked} onClick={() => void send({keys: ['n','enter']})}><code>{tr('拒绝 (n)')}</code></button>
            </>}
          </div>
          <ComposerPrimitive.Root className="mobile-compose">
            <ComposerPrimitive.Input ref={input} minRows={1} maxRows={4} submitMode="none" cancelOnEscape={false}
              readOnly={delivery === 'sending'} aria-label={tr('发给会话 {0}', t.address)}
              placeholder={available && !ended ? tr('发给会话 {0}', t.address) : tr('会话已断开')}
              onChange={() => { if (delivery !== 'sending') setDelivery(undefined) }} />
            <ComposerPrimitive.Send className="primary-button" disabled={locked}>{tr(delivery === 'error' ? '重试' : '发送')}</ComposerPrimitive.Send>
          </ComposerPrimitive.Root>
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  </Modal>
}
