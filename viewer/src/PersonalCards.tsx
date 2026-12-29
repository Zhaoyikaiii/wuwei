import {PathLabel} from './ui/path-label'
import {createContext, useContext, useMemo, useState, type CSSProperties, type ReactNode} from 'react'
import DOMPurify from 'dompurify'
import {marked} from 'marked'
import {useQuery} from '@tanstack/react-query'
import {getHerdrSessions, getPersonalAgents, type PersonalChatAgent, type PersonalChatTask} from './api'
import {displayIdentity, sessionName} from './agentLabels'
import {tr} from './i18n'
import {useBotMachine} from './machineBot'
import {PersonalSessions, sessionState} from './PersonalSessions'

export const OpenSession = createContext<((agent: PersonalChatAgent) => void) | undefined>(undefined)

type Phase = 'thinking' | 'notes' | 'memory' | 'writing'

// Old servers supplied arbitrary skill labels, including folder names.
// Never interpolate an activity into text shown to the user.
export function phaseOf(activity: string): Phase {
  switch (activity) {
    case 'notes':
    case '正在检索知识库…': return 'notes'
    case 'memory':
    case '正在查找长期记忆…': return 'memory'
    case 'writing': return 'writing'
    default: return 'thinking'
  }
}

// Keep model output and profile files inert, including embedded remote media.
export function Markdown({text}: {text: string}) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, {async: false}), {
    ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'blockquote', 'pre', 'code',
      'ol', 'ul', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'input'],
    ALLOWED_ATTR: ['type', 'checked', 'disabled'],
  }), [text])
  return <div className="personal-markdown" dangerouslySetInnerHTML={{__html: html}} />
}

export const OpenNote = createContext<((path: string) => void) | undefined>(undefined)

const stagger = (i: number) => ({'--i': Math.min(i, 12)}) as CSSProperties

export const stepLabels = {thinking: '分析请求', notes: '检索笔记', memory: '检索记忆', writing: '生成回复'} as const

// Phases the active turn has entered, in order, as reported by the server.
// Earlier ones read as done, including after reopening the panel mid-turn.
export function PersonalSteps({phases: entered = [], activity}: {phases?: string[]; activity: string}) {
  const phase = phaseOf(activity)
  const phases = [...new Set<Phase>([...entered.map(phaseOf), phase])]
  return <ol className="personal-steps" aria-label={tr('处理步骤')}>
    {phases.map((p, i) => <li key={p} data-state={p === phase ? 'active' : 'done'} style={stagger(i)}
      aria-current={p === phase ? 'step' : undefined}>{tr(stepLabels[p])}</li>)}
  </ol>
}

type Tone = 'active' | 'blocked' | 'idle' | 'done' | 'error'

const taskStatus: Record<string, {label: '进行中' | '受阻' | '待审' | '待办'; tone: Tone; rank: number}> = {
  in_progress: {label: '进行中', tone: 'active', rank: 0}, doing: {label: '进行中', tone: 'active', rank: 0},
  blocked: {label: '受阻', tone: 'blocked', rank: 1}, review: {label: '待审', tone: 'idle', rank: 2},
  todo: {label: '待办', tone: 'idle', rank: 3},
}

function NoteLink({path, children}: {path: string; children: ReactNode}) {
  const open = useContext(OpenNote)
  if (!open) return <span className="personal-link">{children}</span>
  return <button type="button" className="personal-link" title={tr('打开 {0}', path)} onClick={() => open(path)}>{children}</button>
}

export function TaskCards({tasks}: {tasks: PersonalChatTask[]}) {
  const groups = new Map<string, PersonalChatTask[]>()
  for (const task of tasks) groups.set(task.status, [...groups.get(task.status) ?? [], task])
  const ordered = [...groups].sort(([a], [b]) => (taskStatus[a]?.rank ?? 4) - (taskStatus[b]?.rank ?? 4))
  let index = 0
  return <section className="personal-cards" aria-label={tr('待办任务')}>
    {ordered.map(([status, items]) => <div key={status} className="personal-card-group">
      <h4 data-tone={taskStatus[status]?.tone ?? 'idle'}>
        {taskStatus[status] ? tr(taskStatus[status].label) : status}<code>{items.length}</code>
      </h4>
      <ul>{items.map(task => <li key={task.path} style={stagger(index++)} data-tone={taskStatus[status]?.tone ?? 'idle'}>
        <NoteLink path={task.path}>
          <span>{task.title || task.path.split('/').at(-1)?.replace(/\.md$/i, '')}</span>
          <PathLabel path={task.path} />
        </NoteLink>
      </li>)}</ul>
    </div>)}
  </section>
}

const settled = new Set(['done', 'finished', 'error', 'removed'])
const refreshMs = 4000

export function AgentCards({agents: saved, refresh, total, active, detail, actions}: {
  agents: PersonalChatAgent[]; refresh: boolean; total?: number; active?: number; detail?: string; actions?: ReactNode
}) {
  const openSession = useContext(OpenSession)
  const {host} = useBotMachine()
  const sessions = useContext(PersonalSessions)
  const [expanded, setExpanded] = useState(false)
  const ids = saved.map(a => a.id)
  const links = saved.some(a => a.linked_note || a.group_name)
  const herdr = saved.every(a => a.herdr)
  const fullList = !!total && total > saved.length
  const live = useQuery({
    queryKey: ['personal', 'agents', host.id, ids, links, herdr, fullList],
    queryFn: ({signal}) => fullList ? getHerdrSessions(signal, host.id) : getPersonalAgents(ids, signal, links, herdr),
    enabled: expanded && host.online && refresh && !sessions?.target,
    gcTime: 0, retry: false,
    refetchInterval: query => query.state.error ? 15000 : query.state.data?.agents?.some(a => !settled.has(a.state)) ? refreshMs : false,
  })
  const current = new Map(refresh ? live.data?.agents?.map(a => [a.id, a]) : undefined)
  function currentSession(a: PersonalChatAgent) {
    const next = current.get(a.id)
    return next && (!a.created_ms || !next.created_ms || a.created_ms === next.created_ms) ? next : undefined
  }
  const agents = fullList && refresh && live.data?.agents ? live.data.agents : saved.map(a => {
    const next = currentSession(a)
    if (!next) return a
    if (next.state === 'removed') return {...a, state: next.state, progress: undefined, linked_note: undefined}
    return {...a, ...next, progress: next.progress, title: next.title || a.title, linked_note: next.linked_note}
  })
  const running = active ?? saved.filter(a => a.state === 'working').length
  return <section className="personal-sessions" aria-label={tr('Agent 会话')}>
    <button type="button" className="session-disclosure" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <span>{tr('工具调用')} · Herdr ({tr('{0} 工作中 / {1} 会话', running, total ?? saved.length)})</span>
      <span aria-hidden="true">›</span>
    </button>
    {expanded && <>
      {host.online && refresh && live.isError && <p role="status">{tr('工作区状态暂时无法刷新')}</p>}
      <ul>{agents.map(agent => {
        const state = sessionState(agent.state)
        const label = sessionName(agent.title, agent.directory, agent.workspace, agent.provider, agent.id)
        const addressable = host.online && sessions && agent.herdr && !['finished', 'removed'].includes(agent.state)
        return <li key={agent.id} className="personal-agent" data-tone={host.online ? state.tone : 'idle'}
          data-state={host.online && !live.isError ? currentSession(agent)?.state : undefined}>
          <i aria-label={host.online ? tr(state.label) : tr('离线')} role="img" />
          {openSession ? <button type="button" className="bot-open" onClick={() => openSession(agent)}>{label}</button>
            : <span>{label}</span>}
          {addressable && <button type="button" className="row-actions personal-address"
            aria-label={tr('发给会话 {0}', label)} onClick={() => sessions.choose(agent)}>@</button>}
        </li>
      })}</ul>
      {detail && <Markdown text={displayIdentity(detail)} />}
      {actions}
    </>}
  </section>
}
