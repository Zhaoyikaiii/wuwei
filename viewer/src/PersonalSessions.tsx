import {createContext, useContext} from 'react'
import {useQuery} from '@tanstack/react-query'
import {getHerdrSessions, type PersonalChatAgent, type PersonalExecution} from './api'
import {displayIdentity, sessionName} from './agentLabels'
import {tr} from './i18n'

type SessionContext = {
  target?: PersonalChatAgent
  choose: (agent?: PersonalChatAgent, text?: string) => void
}
export const PersonalSessions = createContext<SessionContext | undefined>(undefined)
type Tone = 'active' | 'blocked' | 'idle' | 'done' | 'error'
const agentState: Record<string, {label: Parameters<typeof tr>[0]; tone: Tone}> = {
  pending: {label: '等待新一轮', tone: 'active'},
  working: {label: '工作中', tone: 'active'}, live: {label: '进程在运行', tone: 'active'},
  running: {label: '运行中', tone: 'active'},
  blocked: {label: '等待处理', tone: 'blocked'}, permission: {label: '等待授权', tone: 'blocked'},
  question: {label: '等待回答', tone: 'blocked'}, auth: {label: '等待登录', tone: 'blocked'}, needs_login: {label: '需要登录', tone: 'blocked'},
  idle: {label: '空闲', tone: 'idle'}, done: {label: '本轮完成', tone: 'done'}, finished: {label: '会话已结束', tone: 'done'},
  error: {label: '出错', tone: 'error'}, removed: {label: '已移除', tone: 'done'},
}

export function sessionState(state: string) {
  return agentState[state] ?? {label: '状态未知' as const, tone: 'idle' as const}
}

// A short address can be reused after a restart. Check the selected
// instance before showing activity or offering controls for that address.
export function matchesSession(data: PersonalExecution, id: string, machine: string, created: number) {
  return data.agent.id === id && data.agent.machine === machine && data.created_ms === created &&
    (data.agent.created_ms == null || data.agent.created_ms === created)
}

// Support both a leading address and a mention after an existing draft.
// An @ inside a word (including an email address) is ordinary text.
export function sessionPrefix(text: string) {
  const leading = /^[@＠]([^\s@＠]*)(\s[\s\S]*)?$/u.exec(text.trimStart())
  if (leading && (leading[1] || !leading[2])) {
    return {key: leading[1], input: leading[2]?.trim() ?? '', editing: !leading[2]}
  }
  const trailing = /^(.*\s)[@＠]([^\s@＠]*)$/su.exec(text)
  if (trailing) return {key: trailing[2], input: trailing[1].trimEnd(), editing: true}
  return undefined
}

function machine(agent: PersonalChatAgent) {
  return agent.machine === 'local' || (!agent.machine && agent.provider) ? tr('本机') : agent.machine
}
export function sessionContext(agent: PersonalChatAgent) {
  const name = machine(agent)
  const location = agent.id.startsWith(name + '/') ? '' : name
  return [...new Set([agent.provider, agent.workspace || agent.directory, agent.group_name, location].filter(Boolean).map(value => displayIdentity(value!)))].join(' · ')
}

export function useSessionList(enabled: boolean, query: string, bot?: string) {
  const list = useQuery({
    queryKey: bot ? ['personal', 'agents', 'roster', bot] : ['personal', 'agents', 'roster'],
    queryFn: ({signal}) => getHerdrSessions(signal, bot), enabled, retry: false, gcTime: 0,
    refetchInterval: enabled ? 5000 : false,
  })
  const key = query.trim().toLowerCase()
  const rank = (a: PersonalChatAgent) => {
    if (a.id === query) return 0
    if (key && a.id.toLowerCase().startsWith(key)) return 1
    if (['blocked', 'permission', 'question', 'working'].includes(a.state)) return 2
    return a.state === 'live' ? 4 : 3
  }
  const sessions = (list.data?.agents ?? []).filter(agent => !['finished', 'removed'].includes(agent.state) && (!key ||
    [agent.id, agent.title, agent.directory, agent.machine, sessionContext(agent), tr(sessionState(agent.state).label)]
      .some(value => value?.toLowerCase().includes(key))))
    .sort((a, b) => rank(a) - rank(b))
  return {sessions, loading: list.isPending, error: list.isError}
}

export function SessionTitle({agent}: {agent: PersonalChatAgent}) {
  const state = sessionState(agent.state)
  return <>
    <span className="personal-skill-info">
      <span><strong>{sessionName(agent.title, agent.workspace, agent.directory, agent.provider, agent.id)}</strong>
        <code>@{visibleAddress(agent.id)}</code></span>
      <small>{sessionContext(agent)}</small>
    </span>
    <SessionState agent={agent} state={state} />
  </>
}

export function SessionState({agent, state = sessionState(agent.state)}: {agent: PersonalChatAgent; state?: ReturnType<typeof sessionState>}) {
  return <small className="personal-session-state" data-tone={state.tone} data-state={agent.state}>
    {tr(state.label)}{state.tone === 'active' && !!agent.progress && <code>{agent.progress}%</code>}
  </small>
}

export function visibleAddress(id: string) {
  id = displayIdentity(id)
  return id.length > 16 ? id.slice(0, 7) + '…' + id.slice(-5) : id
}

export function sessionRef(id: string): PersonalChatAgent {
  return {id, state: 'unknown', provider: '', machine: '', herdr: true}
}

export function SessionTag({id}: {id: string}) {
  const sessions = useContext(PersonalSessions)
  return <button type="button" className="personal-used-skill" title={tr('发给会话 {0}', visibleAddress(id))}
    onClick={() => sessions?.choose(sessionRef(id))}>@{visibleAddress(id)}</button>
}
