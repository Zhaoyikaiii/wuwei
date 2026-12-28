import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime,
  type AppendMessage, type ThreadAssistantMessagePart, type ThreadMessageLike,
} from '@assistant-ui/react'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {agentApi, inboxSnapshot, type PersonalChatAgent, type PersonalExecution} from './api'
import {isLiveTerminal} from './agentLabels'
import {ConsoleMarkdown} from './ConsoleMarkdown'
import {useDesk} from './desk'
import {activityTime, bareStatus, ConsoleActivity, consoleParts, toolsNotice} from './HerdrActivity'
import {Icon} from './Icon'
import {tr} from './i18n'
import {inboxQueryKey, type useHerdrInbox} from './Inbox'
import type {InboxRow} from './inboxModel'
import {MobileTerminal} from './MobileTerminal'
import {mobileExecutionKey, useExecution} from './PersonalExecution'
import {matchesSession, sessionState} from './PersonalSessions'
import {Modal} from './Search'
import {useSessionDraft} from './WorkspaceDrafts'
import {Avatar} from './ui'

type Props = {
  startInTerminal?: boolean
  session: string; selected: InboxRow; current?: InboxRow; target?: PersonalChatAgent; connected: boolean
  title: string; machine: string; group?: string; inbox: ReturnType<typeof useHerdrInbox>
  refresh: () => void; close: () => void
}
type Sent = {id: string; at: number; text: string; pending: boolean}
type Keys = ['enter' | 'esc' | 'ctrl+c'] | ['y' | 'n', 'enter']
type Delivery = {state: 'sending'} | {state: 'sent'; at: number} | {state: 'error'; key?: {keys: Keys; context: string}}
export type SessionDraft = {text: string; sent: Sent[]; delivery?: Delivery; refreshing?: boolean}
const offlineStates = new Set(['finished', 'removed', 'exited', 'disconnected', 'lost', 'offline'])

// Execution normalizes blocked + permission to permission. Neither a
// generic blocked state nor a free-text question is a yes/no prompt.
function permissionSnapshot(snapshot: ReturnType<typeof inboxSnapshot>, data?: PersonalExecution) {
  if (!snapshot || data?.agent.state !== 'permission') return
  const {status, kind, message, turn, pid, created_ms} = snapshot.instance
  const permission = status === 'permission' && (!kind || kind === 'permission') ||
    status === 'blocked' && kind === 'permission'
  return permission && message?.trim() && data.detail === message && data.turn === turn &&
    data.pid === pid && data.created_ms === created_ms ? snapshot : undefined
}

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

export function useKeyboardViewport<T extends HTMLElement = HTMLTextAreaElement>() {
  const input = useRef<T>(null)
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

export function MobileSession({session, selected, current, title, target, machine, group, inbox, connected, refresh, close, startInTerminal}: Props) {
  const {root} = useDesk()
  const [details, setDetails] = useState(false)
  const [terminal, setTerminal] = useState(!!startInTerminal)
  const [ended, setEnded] = useState(false)
  const end = useCallback(() => setEnded(true), [])
  const {terminal: t, status, current_vault, message, exit_code, kind} = current ?? selected
  const live = !!current && connected && isLiveTerminal(t) && exit_code == null && !offlineStates.has(t.status || '')
  const cache = useQueryClient()
  const query = useExecution(t.address, {session, live})
  const data = query.data
  const snapshot = current && inboxSnapshot(current)
  const changed = !current || !!(data && (
    (t.machine && data.agent.machine !== t.machine) || (data.agent.group_id && data.agent.group_id !== t.group_id) ||
    (data.pid != null && t.pid !== data.pid) || data.created_ms !== selected.created_ms ||
    (data.agent.created_ms != null && data.agent.created_ms !== selected.created_ms) ||
    (target?.created_ms && !matchesSession(data, target.id, target.machine, target.created_ms))))
  const stopped = data && (!data.agent.herdr || data.exit_code != null || offlineStates.has(data.agent.state))
  // Pausing the same query leaves its last verified history visible offline.
  const preview = !changed && snapshot && data && (!t.turn || !data.turn || data.turn >= t.turn) ? data : undefined
  const available = !!preview && live && !stopped && !query.isError && !query.isPaused && !inbox.query.isError
  const state = preview?.agent.state || kind || t.status || status
  const waiting = available && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const working = available && (state === 'working' || state === 'running' || state === 'pending')
  const turn = preview?.turn ?? t.turn
  const {events, tools, replies} = preview ?? {}
  const provider = preview?.agent.provider
  const active = available && !ended && (working || state === 'live')
  const permission = state === 'permission' || kind === 'permission' || t.status === 'permission'
  const verified = available && !ended ? permissionSnapshot(snapshot, preview) : undefined
  const prompt = verified?.instance.message
  const {parts, activeId, latest} = useMemo(() => {
    const titles = new Set(replies?.map(reply => reply.text.trim()))
    if (prompt) titles.add(prompt)
    const rows = events?.filter(e => e.kind !== 'status' || !e.title || !titles.has(e.title.trim()))
    return consoleParts(rows ?? [], tools ?? [], active, provider)
  }, [events, tools, replies, prompt, active, provider])
  // Inbox messages can be the session's opening prompt, even hours later.
  const step = preview?.detail || (waiting ? message : '')
  const detail = !bareStatus(step) && step !== prompt && !replies?.some(r => r.text.trim() === step?.trim()) &&
    !events?.some(e => e.title === step) ? step : ''
  const toolsIssue = toolsNotice(preview?.tools_issue)
  const notice = changed ? tr('终端已变化，请刷新后重试') : inbox.query.isError || query.isError ? tr('刷新失败，以下为上次结果')
    : !live || stopped ? tr('会话已离线，保留历史供查看') : ended ? tr('终端已断开')
    : query.isPending ? tr('正在读取执行状态…') : !preview || preview.events_unavailable ? tr('暂时无法读取执行记录') : ''
  const input = useKeyboardViewport()
  const {draft: {sent, text, delivery, refreshing}, update} = useSessionDraft(session)
  const sending = useRef(false)
  const unverified = permission && !verified
  const locked = !available || ended || !!refreshing || delivery?.state === 'sending'
  const inputLocked = locked || unverified
  const messages = useMemo(() => timeline(sent, parts, replies), [sent, parts, replies])
  const keyContext = JSON.stringify([snapshot, turn, state, preview?.detail, events?.at(-1)])

  async function send(action: {text: string} | {keys: Keys}) {
    const decision = 'keys' in action && action.keys.length === 2
    const expected = decision ? verified : snapshot
    if (!expected || locked || sending.current) return
    if (unverified && ('text' in action || action.keys[0] !== 'ctrl+c')) return
    const inboxKey = inboxQueryKey(root)
    const executionKey = mobileExecutionKey(t.address, session)
    // Query notifications can arrive after a poll has already updated the cache.
    if (decision) {
      const currentInbox = cache.getQueryState(inboxKey)
      const execution = cache.getQueryState(executionKey)
      if (currentInbox?.status !== 'success' || currentInbox.isInvalidated || currentInbox.data !== inbox.query.data ||
          execution?.status !== 'success' || execution.isInvalidated || execution.data !== data) return
    }
    sending.current = true
    const item = 'text' in action ? {text: action.text, id: 'mobile-' + sent.length, at: Date.now(), pending: true} : undefined
    update({delivery: {state: 'sending'}, sent: item ? [...sent, item] : sent, text: item ? '' : text})
    try {
      const result = await agentApi.sendInboxInput(expected, action)
      if (!result?.ok) throw Error(tr('发送失败，请重试。'))
      update({sent: item ? [...sent, {...item, pending: false}] : sent, delivery: {state: 'sent', at: Date.now()}})
    } catch {
      update({sent, text: item?.text ?? text, delivery: {state: 'error',
        key: 'keys' in action ? {keys: action.keys, context: keyContext} : undefined}})
    } finally {
      // Cancel overlapping polls and wait for both post-send reads, including
      // after a close/reopen. A failed read keeps controls locked via isError.
      update({refreshing: true})
      await Promise.all([inboxKey, executionKey].map(queryKey => cache.invalidateQueries({queryKey, exact: true})))
      update({refreshing: false})
      sending.current = false
    }
  }
  const onNew = (message: AppendMessage) => send({text: message.content.filter(c => c.type === 'text').map(c => c.text).join('\n')})
  const interrupt = () => send({keys: ['ctrl+c']})
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages, convertMessage: row => row, isDisabled: !available || ended, isSendDisabled: inputLocked,
    isRunning: working, onNew, onCancel: interrupt,
    // During a run assistant-ui requires a queue adapter for Send. Herdr
    // accepts follow-ups directly. Keep no backlog to dispatch on reconnect.
    queue: working ? {
      items: [], steerItems: [], enqueue: onNew, steer: onNew, move() {}, edit() {}, remove() {},
    } : undefined,
  })
  useLayoutEffect(() => {
    const composer = runtime.thread.composer
    if (composer.getState().text !== text) composer.setText(text)
  }, [runtime, text])
  const label = sessionState(state).label
  const statusText = !live || stopped || ended ? tr('已断开') : changed ? tr('状态未知')
    : waiting && label === '状态未知' ? tr('等待确认') : working ? tr('运行中') : tr(label)
  const address = t.address.split('/').at(-1)
  const showTerminal = () => setTerminal(true)
  const retry = delivery?.state === 'error' && !delivery.key
  const retryKeys = delivery?.state === 'error' && delivery.key?.context === keyContext && delivery.key.keys
  const badgeTone = !available || ended ? 'neutral' : waiting ? 'warning' : working ? 'info' : status === 'error' ? 'danger' : 'success'
  return <Modal title={tr('会话详情')} close={close} className="mobile-detail mobile-session">
    <header className="mdeck-sheet-header mobile-header">
      <button type="button" className="mobile-back icon-button" aria-label={tr('返回')} onClick={close}><Icon name="left" /></button>
      <div className="mobile-title" data-offline={!connected}>
        <Avatar kind="agent" size={24} seed={t.address} name={title} working={working} />
        <div className="mdeck-session-head">
          <div className="mdeck-session-top">
            <strong title={title}>{title}</strong>
            <span className="mobile-state" data-status={!available || ended ? 'unknown' : waiting ? 'blocked' : working ? 'working' : status}
              role="img" aria-label={statusText} title={statusText}>
              <i className="mobile-state-dot" data-tone={badgeTone}/>{statusText}
            </span>
          </div>
          <code>{address} · <span>{machine}</span>{turn != null && ' · #' + turn}</code>
        </div>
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
            {!messages.length && !detail && !prompt && !notice && !toolsIssue && <p>{tr('暂无执行记录，切换到「终端」查看实时输出。')}</p>}
            {detail && !changed && <div className="mobile-step"><ConsoleMarkdown text={detail} /></div>}
            {notice && <p role="status">{notice}</p>}
          </ThreadPrimitive.Viewport>}
        <footer className="mobile-controls">
          {!terminal && latest && <ThreadPrimitive.ScrollToBottom className="console-latest" behavior="smooth" title={tr('回到最新消息')}>
            <span>{latest}</span>{activeId && <small>{tr('运行中')}</small>}<Icon name="down" />
          </ThreadPrimitive.ScrollToBottom>}
          {prompt && <div className="mobile-prompt" key={prompt}>{prompt}</div>}
          {unverified && available && !ended && <div className="mobile-prompt" role="status">{tr('授权请求尚未核实，请刷新后重试。')}</div>}
          <div className="mobile-keys">
            <button type="button" disabled={inputLocked} onClick={() => void send({keys: ['enter']})}>⏎ enter</button>
            <button type="button" disabled={inputLocked} onClick={() => void send({keys: ['esc']})}>esc</button>
            {working ? <ComposerPrimitive.Cancel disabled={locked} aria-label={tr('中断')} title="Ctrl+C">^C</ComposerPrimitive.Cancel> :
              <button type="button" disabled={locked} aria-label={tr('中断')} title="Ctrl+C" onClick={() => void interrupt()}>^C</button>}
            {permission && <>
              <button type="button" key={'y' + keyContext} disabled={locked || !verified} aria-label={tr('允许 (y)')} onClick={() => void send({keys: ['y','enter']})}>y</button>
              <button type="button" key={'n' + keyContext} disabled={locked || !verified} aria-label={tr('拒绝 (n)')} onClick={() => void send({keys: ['n','enter']})}>n</button>
            </>}
            <div className="console-receipt" role={delivery?.state === 'error' ? 'alert' : 'status'}>
              {delivery?.state === 'sending' && tr('发送中…')}
              {delivery?.state === 'sent' && <>{tr('已发送')} <time>{activityTime(delivery.at).slice(0, 5)}</time></>}
              {delivery?.state === 'error' && <span>{tr('未确认送达，请先核对终端再重试。')}</span>}
              {retry && <ComposerPrimitive.Send disabled={inputLocked}>{tr('重试')}</ComposerPrimitive.Send>}
              {retryKeys && <button type="button" disabled={retryKeys[0] === 'ctrl+c' ? locked : inputLocked} onClick={() => void send({keys: retryKeys})}>
                {tr('重试')} {retryKeys[0]}
              </button>}
            </div>
          </div>
          <ComposerPrimitive.Root className="mobile-compose">
            <ComposerPrimitive.Input ref={input} minRows={1} maxRows={4} submitMode="none" cancelOnEscape={false}
              readOnly={delivery?.state === 'sending'} autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label={tr('发给会话 {0}', t.address)}
              placeholder={available && !ended ? terminal ? tr('输入命令或文本') : tr('发给会话 {0}', t.address) : tr('会话已断开')}
              onChange={e => { if (delivery?.state !== 'sending') update({text: e.target.value, delivery: undefined}) }} />
            <ComposerPrimitive.Send aria-label={tr(retry ? '重试' : '发送')} disabled={inputLocked}><Icon name="arrowUp" /></ComposerPrimitive.Send>
          </ComposerPrimitive.Root>
        </footer>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  </Modal>
}
