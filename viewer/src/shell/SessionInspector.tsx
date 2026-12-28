import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import type {ThreadAssistantMessagePart} from '@assistant-ui/react'
import {agentApi, errorText, inboxSnapshot, type PersonalExecution} from '../api'
import {isLiveTerminal} from '../agentLabels'
import {ConsoleMarkdown} from '../ConsoleMarkdown'
import {activityTime, bareStatus, ConsoleActivity, consoleParts, toolsNotice} from '../HerdrActivity'
import {HerdrScreen} from '../HerdrScreen'
import {Glyph} from './MachineBar'
import {sessionOffline, useBotMachine} from '../machineBot'
import {tr} from '../i18n.ts'
import {canLink, canVisit, inboxKey, type InboxRow} from '../inboxModel'
import {MobileTerminal} from '../MobileTerminal'
import {useExecution} from '../PersonalExecution'
import {sessionState} from '../PersonalSessions'
import type {AgentController} from '../useAgentCards'
import type {Board} from '../WalkLayer'
import {groupLabel} from '../groupState'
import {useSessionDraft} from '../WorkspaceDrafts'
import {DecisionInbox} from '../ui/DecisionInbox'

type InspectorTab = 'activity' | 'terminal'

type TimelineItem =
  | {kind: 'user'; id: string; at: number; text: string; pending: boolean}
  | {kind: 'assistant'; id: string; at: number; text: string}
  | {kind: 'activity'; id: string; parts: ThreadAssistantMessagePart[]}

export interface SessionInspectorProps {
  row: InboxRow
  initialTab?: InspectorTab
  board: Board
  agents: AgentController
  onRefresh: () => void
  onDismiss?: () => void
  onRemove?: () => Promise<void>
}

export function sessionBadge(row: InboxRow): {tone: 'warning' | 'danger' | 'info' | 'success' | 'neutral'; label: string; live: boolean} {
  if (!isLiveTerminal(row.terminal)) {
    const code = row.exit_code
    return {
      tone: 'neutral',
      label: code ? `${tr('已退出')} (${code})` : tr('已退出'),
      live: false,
    }
  }
  if (row.status === 'blocked') return {tone: 'warning', label: tr('待确认'), live: false}
  if (row.status === 'error') return {tone: 'danger', label: tr('异常'), live: false}
  if (row.status === 'working') return {tone: 'info', label: tr('运行中'), live: true}
  if (row.status === 'done' || row.status === 'finished') return {tone: 'success', label: tr('已完成'), live: false}
  return {tone: 'neutral', label: tr('空闲'), live: false}
}

function buildTimeline(
  sent: {id: string; at: number; text: string; pending: boolean}[],
  parts: ThreadAssistantMessagePart[],
  replies?: PersonalExecution['replies'],
): TimelineItem[] {
  const messages: Extract<TimelineItem, {kind: 'user' | 'assistant'}>[] = sent.map(item => ({
    kind: 'user',
    id: item.id,
    at: item.at,
    text: item.text,
    pending: item.pending,
  }))
  for (const [i, reply] of (replies ?? []).entries()) {
    const previous = replies?.[i - 1]
    if (previous?.at === reply.at && previous.text === reply.text) continue
    messages.push({
      kind: 'assistant',
      id: `reply-${reply.at}-${i}`,
      at: reply.at,
      text: reply.text,
    })
  }
  messages.sort((a, b) => a.at - b.at)

  const result: TimelineItem[] = []
  let start = 0
  function activityBefore(end: number) {
    let i = start
    for (; i < parts.length; ++i) {
      const part = parts[i]
      const time = part.type === 'tool-call'
        ? part.timing?.startedAt ?? Number(part.artifact)
        : part.type === 'data'
          ? part.data.at
          : 0
      if (time >= end) break
    }
    if (i > start) {
      result.push({
        kind: 'activity',
        id: `activity-${result.at(-1)?.id ?? 'start'}`,
        parts: parts.slice(start, i),
      })
      start = i
    }
  }
  for (const message of messages) {
    activityBefore(message.at)
    result.push(message)
  }
  activityBefore(Infinity)
  return result
}

export function SessionInspector({row, initialTab, board, agents, onRefresh, onDismiss, onRemove}: SessionInspectorProps) {
  const t = row.terminal
  const sessionKey = inboxKey(t)
  const {hosts} = useBotMachine()
  const offline = sessionOffline(row, hosts)
  const live = isLiveTerminal(t) && row.exit_code == null
  const isAgentSession = !live || !!t.agent || !!t.turn ||
    /^(codex|claude|agy|gemini|cursor|aider|opencode)/i.test(t.program || '')
  const [tab, setTab] = useState<InspectorTab>(initialTab ?? (isAgentSession ? 'activity' : 'terminal'))
  const [ended, setEnded] = useState(false)
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<{text: string; error?: boolean}>()
  const [linking, setLinking] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [pinnedBottom, setPinnedBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const end = useCallback(() => setEnded(true), [])

  const {draft: {text: input, sent}, update: updateDraft} = useSessionDraft(sessionKey)
  const exec = useExecution(t.address, {session: sessionKey, live: !offline && live && !ended, fetchOnce: !offline})
  const data = exec.data
  const snapshot = useMemo(() => (live && !offline && !ended ? inboxSnapshot(row) : undefined), [live, offline, ended, row])
  const groups = useMemo(() => new Map(board.walk.groups.map(g => [g.id, groupLabel(g)])), [board.walk.groups])
  const allGroupNames = useMemo(() => new Map(board.walk.allGroups.map(g => [g.id, groupLabel(g)])), [board.walk.allGroups])

  const badge = sessionBadge(row)
  const title = t.title || t.name || t.agent || t.program || t.address
  const machineLabel = t.machine ? tr('客户端 · {0}', t.machine) : tr('服务端')
  const linkable = live && canLink(row, allGroupNames)
  const visitableOtherGroup = live && canVisit(row, groups) && t.group_id !== board.walk.group.id
  const canAttach = live && !offline && !ended && row.current_vault && !!t.group_id

  const state = data?.agent.state || row.kind || t.status || row.status
  const working = live && !ended && (state === 'working' || state === 'running' || state === 'pending')
  const waiting = live && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const permission = !!snapshot && (row.kind === 'permission' || t.status === 'permission')
  const prompt = permission ? (row.message || data?.detail || '') : ''

  const {parts, activeId} = useMemo(() => {
    const titles = new Set((data?.replies ?? []).map(reply => reply.text.trim()))
    if (prompt) titles.add(prompt.trim())
    const rows = (data?.events ?? []).filter(e => e.kind !== 'status' || !e.title || !titles.has(e.title.trim()))
    return consoleParts(rows, data?.tools ?? [], live && !ended && (working || state === 'live'), data?.agent.provider)
  }, [data?.events, data?.tools, data?.replies, data?.agent.provider, prompt, live, ended, working, state])

  const timeline = useMemo(
    () => buildTimeline(sent, parts, data?.replies),
    [sent, parts, data?.replies],
  )

  const step = data?.detail || (waiting ? row.message : '')
  const detail = !bareStatus(step) && step !== prompt &&
    !(data?.replies ?? []).some(r => r.text.trim() === step?.trim()) &&
    !(data?.events ?? []).some(e => e.title === step)
    ? step
    : ''
  const fallbackMessage = row.message &&
    row.message !== prompt &&
    row.message !== detail &&
    !(data?.replies ?? []).some(r => r.text.trim() === row.message?.trim())
    ? row.message
    : ''
  const toolsIssue = toolsNotice(data?.tools_issue)
  const hasTimelineContent = timeline.length > 0 || !!detail || !!fallbackMessage || !!prompt

  // Auto-resize composer textarea cleanly up to 5 lines
  useLayoutEffect(() => {
    const el = composerRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(120, Math.max(32, el.scrollHeight)) + 'px'
  }, [input])

  // Follow new messages when already pinned to the bottom
  useLayoutEffect(() => {
    if (tab !== 'activity') return
    const el = scrollRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [tab, timeline.length, detail, fallbackMessage, prompt])

  useEffect(() => {
    followRef.current = true
    setPinnedBottom(true)
  }, [sessionKey])

  function scrollToBottom() {
    const el = scrollRef.current
    if (!el) return
    followRef.current = true
    setPinnedBottom(true)
    el.scrollTo({top: el.scrollHeight, behavior: 'instant'})
  }

  async function send(action: {text: string} | {keys: string[]}) {
    if (!snapshot || sending) return false
    setSending(true)
    setReceipt(undefined)
    const sentItem = 'text' in action
      ? {id: `desktop-${Date.now()}-${sent.length}`, at: Date.now(), text: action.text, pending: true}
      : undefined
    if (sentItem) {
      updateDraft(cur => ({text: '', sent: [...cur.sent, sentItem]}))
    }
    try {
      const res = await agentApi.sendInboxInput(snapshot, action)
      if (!res?.ok) throw new Error(tr('发送失败，请重试。'))
      if (sentItem) {
        updateDraft(cur => ({
          sent: cur.sent.map(item => item.id === sentItem.id ? {...item, pending: false} : item),
        }))
      }
      setReceipt({text: `${tr('已发送')} ${activityTime(Date.now()).slice(0, 5)}`})
      onRefresh()
      void exec.refetch()
      return true
    } catch (e) {
      if (sentItem) {
        updateDraft(cur => ({
          text: sentItem.text,
          sent: cur.sent.filter(item => item.id !== sentItem.id),
        }))
      }
      setReceipt({text: errorText(e), error: true})
      return false
    } finally {
      setSending(false)
    }
  }

  function submitText() {
    const trimmed = input.trim()
    if (!trimmed || sending || !snapshot) return
    void send({text: trimmed})
  }

  async function handleLink() {
    if (!linkable || linking) return
    setLinking(true)
    setReceipt(undefined)
    try {
      await agents.bindTerminal(t.address, board.walk.group.id)
      await agents.refreshHerdr()
      onRefresh()
    } catch (e) {
      setReceipt({text: errorText(e), error: true})
    } finally {
      setLinking(false)
    }
  }

  async function handleRemove() {
    if (!onRemove || removing) return
    setRemoving(true)
    setReceipt(undefined)
    try {
      await onRemove()
    } catch (e) {
      setReceipt({text: errorText(e), error: true})
    } finally {
      setRemoving(false)
    }
  }

  const terminal = tab === 'terminal' && live && !ended && !offline
  const decision = {
    id: JSON.stringify([sessionKey, row.created_ms, t.turn, row.message]),
    title: t.title || t.name || tr('需要授权'),
    detail: prompt || t.address,
  }
  return <div className="session-inspector">
    <style>{styles}</style>
    <header className="si-head">
      <div className="si-name">
        <strong title={title}>{title}</strong>
        <span role="status"><i className="mw-dot" data-tone={offline ? 'neutral' : badge.tone}/>{offline ? tr('离线') : badge.label}</span>
        <code title={t.cwd}>{[machineLabel, t.cwd || t.address].join('  /  ')}</code>
      </div>
      <div className="si-actions">
        <div className="ai-toggle">
          <button type="button" aria-pressed={!terminal} onClick={() => setTab('activity')}><Glyph name="chat"/>{tr('消息')}</button>
          <button type="button" aria-pressed={terminal} disabled={!live || ended || offline} onClick={() => setTab('terminal')}><Glyph name="terminal"/>{tr('终端')}</button>
        </div>
        {linkable && <button type="button" disabled={linking || offline} onClick={() => void handleLink()}>{tr('关联到当前组')}</button>}
        {visitableOtherGroup && <button type="button" onClick={() => board.walk.selectGroup(t.group_id!)}>{tr('切换到所属组')}</button>}
        {onDismiss && <button type="button" onClick={onDismiss}>{tr('忽略')}</button>}
        {onRemove && <button type="button" disabled={removing || offline} onClick={() => void handleRemove()}>{live ? tr('结束终端') : tr('移除记录')}</button>}
      </div>
    </header>
    {terminal ? <div className="si-pty">
      {canAttach ? <AttachedTerminal row={row} root={board.walk.root}/> : <WatchTerminal row={row} end={end}/>}
    </div> :
      <div className="si-scroll" ref={scrollRef} role="log" aria-label={tr('消息')} onScroll={e => {
        const el = e.currentTarget
        followRef.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 36
        setPinnedBottom(followRef.current)
      }}>
        <div className="si-log">
          {timeline.map(item => item.kind === 'activity'
            ? <ConsoleActivity key={item.id} parts={item.parts} activeId={activeId} terminal={() => setTab('terminal')}/>
            : <article key={item.id} data-role={item.kind}>
              <div className="si-meta">{item.kind === 'user' ? tr('你') : data?.agent.provider || t.agent || 'Agent'}
                <time>{activityTime(item.at)}</time>
                {item.kind === 'user' && item.pending && tr('发送中…')}
              </div>
              {item.kind === 'user' ? <div className="si-user">{item.text}</div> : <ConsoleMarkdown text={item.text}/>}
            </article>)}
          {fallbackMessage && !data?.replies?.length && <ConsoleMarkdown text={fallbackMessage}/>}
          {detail && <ConsoleMarkdown text={detail}/>}
          {!offline && toolsIssue && <p>{toolsIssue}</p>}
          {!hasTimelineContent && <p>{offline ? tr('离线') : exec.isPending ? tr('正在读取执行状态…') : tr('等待第一条消息')}</p>}
          {ended && <p role="status">{tr('终端已断开')}</p>}
          {!pinnedBottom && <button className="si-jump" type="button" onClick={scrollToBottom}>{tr('回到最新消息')}</button>}
        </div>
      </div>}
    <div className="si-bottom">
      <DecisionInbox decisions={permission ? [decision] : []} disabled={sending || offline}
        onDecide={(_, approve) => send({keys: [approve ? 'y' : 'n', 'enter']})}/>
      {!offline && receipt?.error && <span role="alert">{receipt.text}</span>}
      {live && !ended && !(terminal && canAttach) && <form className="si-compose" onSubmit={e => {e.preventDefault(); submitText()}}>
        <textarea ref={composerRef} rows={1} aria-label={tr('输入消息')} spellCheck={false}
          placeholder={terminal ? tr('输入命令') : tr('给 Agent 发消息')} value={input} disabled={sending}
          onChange={e => updateDraft({text: e.target.value})} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (!e.repeat && !permission) submitText()
            }
          }}/>
        <footer>
          {['esc','ctrl+c','enter'].map(key => <button key={key} type="button" disabled={!snapshot || sending}
            onClick={() => void send({keys:[key]})}>{key === 'esc' ? 'Esc' : key === 'enter' ? 'Enter' : 'Ctrl+C'}</button>)}
          <span>{offline ? tr('连接恢复后可发送草稿') : t.agent || t.program}</span>
          <button className="mw-primary" aria-label={tr('发送')} disabled={permission || sending || !input.trim() || !snapshot}><Glyph name="up"/></button>
        </footer>
      </form>}
    </div>
  </div>
}

// The read-only stream stays attached across status polls for this instance.
function WatchTerminal({row, end}: {row: InboxRow; end: () => void}) {
  const [session] = useState(row)
  return <MobileTerminal session={session} end={end}/>
}

// This view owns the attachment only. Switching tabs must leave the PTY alive.
function AttachedTerminal({row, root}: {row: InboxRow; root: string}) {
  const {address, group_id} = row.terminal
  const [session, setSession] = useState<{id: string; generation: number}>()
  const [error, setError] = useState('')
  useEffect(() => {
    const id = 'cterm-' + Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
    let disposed = false
    let attached = false
    const detach = () => {void agentApi.close(id).catch(() => {})}
    void agentApi.start({card_id: id, provider: 'herdr:terminal', vault_root: root, group_id, terminal: address}).then(info => {
      if (disposed) return detach()
      if (info.terminal !== address || !info.generation) {
        detach()
        setError(tr('终端连接失败'))
        return
      }
      attached = true
      setSession({id, generation: info.generation})
    }).catch(err => {if (!disposed) setError(errorText(err))})
    return () => {disposed = true; if (attached) detach()}
  }, [root, group_id, address])
  return session ? <HerdrScreen id={session.id} generation={session.generation} live={row.terminal}/>
    : <p role={error ? 'alert' : 'status'}>{error || tr('正在连接终端…')}</p>
}

const styles = `
.session-inspector,.si-pty,.si-log,.si-bottom{display:flex;flex-direction:column;min-width:0;min-height:0}
.session-inspector,.si-pty,.si-scroll{flex:1;min-height:0}
.si-head,.si-name,.si-actions,.si-compose footer,.si-name span,.si-meta{display:flex;align-items:center;gap:6px;min-width:0;color:var(--ui-dim)}
.si-head{padding:0 16px 10px;gap:10px;justify-content:space-between;border-bottom:1px solid var(--ui-line);flex-wrap:wrap}
.si-name{flex:1;flex-wrap:wrap;gap:3px 10px}
.si-name strong,.si-name code,.si-compose footer span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.si-name strong{font-size:13.5px;font-weight:500;color:var(--ui-text);max-width:100%}
.si-name code{width:100%;font:11.5px var(--mono)}
.si-actions{flex-wrap:wrap;gap:3px}
.si-actions button{padding-inline:7px}
.si-scroll{overflow:auto;overscroll-behavior:contain}
.si-log,.si-bottom{width:min(100% - 32px,680px);margin:0 auto;gap:12px}
.si-log{padding:16px 0;user-select:text;font:12.5px/1.65 var(--sans);overflow-wrap:anywhere}
.si-meta{font-size:11.5px;font-variant-numeric:tabular-nums;margin-bottom:4px}
.si-meta time{font-family:var(--mono)}
.si-log article[data-role=user]{align-self:flex-end;max-width:86%}
.si-log article[data-role=user] .si-meta{justify-content:flex-end}
.si-user{padding:8px 12px;white-space:pre-wrap;border-radius:10px;background:var(--ui-soft)}
.si-log :is(h1,h2,h3,h4,h5,h6,b,strong){font-size:13.5px;font-weight:500}
.si-log :is(code,pre){font-size:11.5px;overflow:auto;border:none;box-shadow:none}
.si-log .console-activity{margin:0}
.si-log .console-toggle{display:grid;min-height:34px;height:auto;justify-content:stretch;align-items:center;gap:6px;padding:4px 10px;font:11.5px/1.5 var(--mono);font-variant-numeric:tabular-nums}
.si-log .console-call::before{width:6px;height:6px;inset:14px auto auto 0;border-radius:50%}
.si-log>p{color:var(--ui-dim)}
.si-jump{position:sticky;bottom:8px;align-self:center;background:var(--aui-overlay)}
.si-bottom:not(:empty){padding:8px 0 14px;max-height:55%;overflow:auto}
.si-compose{border-radius:10px;background:var(--aui-overlay);border:1px solid var(--aui-border-strong);padding:8px}
.si-compose textarea{width:100%;display:block;min-height:44px;resize:none;color:inherit;border:0;background:transparent;padding:4px;font:12.5px/1.55 var(--sans)}
.si-compose:focus-within{border-color:var(--faint)}
.si-compose footer{gap:3px}
.si-compose footer button{padding:0 6px;font:11.5px var(--mono)}
.si-compose footer span{margin-left:auto;padding-right:6px}
.si-pty .herdr-info{height:34px;font-variant-numeric:tabular-nums}
.si-pty .herdr-info button{border-radius:6px}
.si-pty .herdr-info button[aria-pressed=true]{color:inherit;background:rgba(255,255,255,.07)}
.si-pty .herdr-info button[data-pending=true]::before{width:6px;height:6px;background:var(--success)}
.si-pty .mobile-screen{flex:1;min-height:0;overflow:auto;background:#18181a;color:#ececef}
@container(max-width:720px){.si-head{display:block}.si-actions{margin-top:6px}.si-actions button{padding-inline:5px}.si-name strong{max-width:68%}}
`
