import {useRef, useState} from 'react'
import {agentApi, errorText, type HerdrTerminal} from '../api'
import {isLiveTerminal} from '../agentLabels'
import {groupLabel} from '../groupState'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, sameCandidate, type InboxRow} from '../inboxModel'
import {tr} from '../i18n'
import {agentLaunch, modelsFor, useBotMachine} from '../machineBot'
import type {WorkflowRecord} from '../mygo'
import {Button, SegmentedControl} from '../ui'
import type {AgentController} from '../useAgentCards'
import {useWorkflowApprovalRecords, WorkflowDecisions} from '../WorkflowControls'
import {useSessionDrafts} from '../WorkspaceDrafts'
import {agentKey, groupSession, type OpenRun, type WorkflowFeed} from './agentFeed'
import {useDismissedSessions} from './dismissedSessions'
import {hostLabel, MachineBar, MachineWorkspace, useMachineConfig} from './MachineBar'
import type {ProjectSpace} from './ProjectSessions'
import {SessionInspector} from './SessionInspector'

interface Props {
  workflows: WorkflowRecord[]
  feed: WorkflowFeed
  openRun: OpenRun
  refreshWorkflows: () => Promise<void>
  space: ProjectSpace
  agents: AgentController
  inbox: ReturnType<typeof useHerdrInbox>
  selected: string
  pick: (key: string) => void
  sidebarCollapsed?: boolean
  onToggleSidebar?: () => void
  spotlight?: DOMRect
  setSpotlight?: (from?: DOMRect) => void
  motion: boolean
}

export function AgentsWorkspace({space, agents, inbox, workflows, feed, openRun, refreshWorkflows, selected, pick, sidebarCollapsed, onToggleSidebar, motion, spotlight, setSpotlight}: Props) {
  useWorkflowApprovalRecords('menu', workflows)
  const dismissed = useDismissedSessions()
  const [queuedDrawer, setQueuedDrawer] = useState<{key: string; drawer: 'handoff' | 'compare'}>()
  const {walk,board} = space
  const row = inbox.rows.find(r => agentKey(walk.root,r) === selected)
  const refresh = () => {
    void agents.refreshHerdr()
    void inbox.query.refetch()
  }
  function dismiss(target: InboxRow) {
    dismissed.dismiss(inboxKey(target.terminal))
    pick('')
  }
  async function remove(target: InboxRow) {
    if (isLiveTerminal(target.terminal)) {
      const fresh = await agentApi.inbox()
      if (!fresh.some(r => sameCandidate(target,r) && target.created_ms === r.created_ms && isLiveTerminal(r.terminal)))
        throw new Error(tr('终端已变化，请刷新后重试'))
      await agents.killTerminal(target.terminal.address)
    }
    dismissed.dismiss(inboxKey(target.terminal))
    refresh()
  }
  const run = row && feed.forSession(row)
  const pending = run?.status === 'blocked'
  const creating = selected === 'agent' || selected === 'terminal'
  return <MachineWorkspace label={tr('Agent 会话')}>
    <style>{styles}</style>
    {row && board ? <SessionInspector key={selected} row={row} stale={inbox.query.isError} board={board}
      agents={agents} space={space} inbox={inbox} pick={pick}
      sidebarCollapsed={sidebarCollapsed} onToggleSidebar={onToggleSidebar}
      initialDrawer={queuedDrawer?.key === selected ? queuedDrawer.drawer : undefined}
      onHandoffTarget={nextKey => { setQueuedDrawer({key: nextKey, drawer: 'handoff'}); pick(nextKey) }}
      motion={motion} spotlight={spotlight} setSpotlight={setSpotlight} onRefresh={refresh} onDismiss={() => dismiss(row)} onRemove={() => remove(row)}
      workflow={run && {running:run.status === 'running',label:feed.title(run), status:feed.status(run), open:() => openRun(run),
        approval:pending && <WorkflowDecisions records={[run]} onSent={() => {refresh(); void refreshWorkflows()}}/>}}/>
      : !creating && inbox.query.isPending ? <p role="status" className="aw-pending">{tr('正在读取终端…')}</p>
      : <Launcher kind={selected === 'terminal' ? 'terminal' : 'agent'} agents={agents} space={space}
          inbox={inbox} pick={pick} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={onToggleSidebar}/>}
  </MachineWorkspace>
}

function Launcher({kind, agents, space, inbox, pick, sidebarCollapsed, onToggleSidebar}: Pick<Props,'agents'|'space'|'inbox'|'pick'|'sidebarCollapsed'|'onToggleSidebar'> & {
  kind:'agent'|'terminal'
}) {
  const {host} = useBotMachine()
  const config = useMachineConfig()
  const engine = modelsFor(config.data?.config,host.id).agent
  const [dirs,setDirs] = useState<Record<string,string>>({})
  const [tasks,setTasks] = useState<Record<string,string>>({})
  const [created,setCreated] = useState<{terminal: HerdrTerminal; at: number; prompt?:string}>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const drafts = useSessionDrafts()
  const agent = kind === 'agent'
  const dir = dirs[host.id] || ''
  const prompt = agent ? tasks[host.id]?.trim() : ''
  const {walk} = space
  const disabled = busy || (!created && (!host.online || (agent && !config.data)))
  async function start() {
    if (disabled) return
    setBusy(true)
    setError('')
    try {
      const session = created ?? {at:Date.now(), prompt, terminal:await agents.spawnTerminal({
        machine:host.id === 'local' ? undefined : host.id, cwd:dir.trim() || undefined,
        ...agent && agentLaunch(engine,prompt),
      })}
      setCreated(session)
      const fresh = await inbox.query.refetch({throwOnError:true})
      const item = groupSession(fresh.data ?? [],session.terminal)
      if (!item) throw new Error(tr('已创建会话，正在等待机器回报。'))
      const id = agentKey(walk.root,item)
      if (session.prompt) drafts(id).update({sent:[{id:'initial',at:session.at,text:session.prompt,pending:false}]})
      if (form.current) pick(id)
    } catch (err) {setError(errorText(err))}
    finally {setBusy(false)}
  }
  return <div className="aw-start">
    {onToggleSidebar && sidebarCollapsed && <div className="aw-topbar">
      <button type="button" className="icon-button" aria-label={tr('展开导航栏')} title={tr('展开导航栏')} onClick={onToggleSidebar}>
        <span>☰</span>
      </button>
    </div>}
    <form ref={form} className="aw-launch" onSubmit={e => {e.preventDefault(); void start()}}>
      <h1>{tr('新建会话')}</h1>
      <MachineBar title={tr('目标机器')}>
        <SegmentedControl aria-label={tr('新建会话')} selected={kind} disabled={busy || !!created} onSelect={pick}
          items={[{id:'agent',label:'Agent'},{id:'terminal',label:tr('终端')}]} />
      </MachineBar>
      <div className="aw-compose">
        {agent && <textarea rows={3} disabled={busy || !!created} value={tasks[host.id] || ''} placeholder={tr('任务（可选）')} aria-label={tr('输入消息')}
          onChange={e => setTasks({...tasks,[host.id]:e.target.value})}
          onKeyDown={e => {if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); void start()}}}/>}
        <input value={dir} disabled={busy || !!created} spellCheck={false} placeholder={tr('留空使用机器默认目录')}
          aria-label={tr('工作目录（可选）')} onChange={e => setDirs({...dirs,[host.id]:e.target.value})}/>
        <footer><code className="ui-meta">{hostLabel(host)} · {agent ? [engine.provider,engine.model].filter(Boolean).join(' / ') : 'Shell'}</code>
          <Button type="submit" variant="accent" disabled={disabled}>{created ? tr('重新查找会话') : agent ? tr('打开 Agent') : tr('打开终端')}</Button>
        </footer>
      </div>
      <label className="aw-target">{tr('工作区')}
        <select aria-label={tr('工作区')} value={walk.group.id} disabled={busy || !!created} onChange={e => walk.selectGroup(e.target.value)}>
          {walk.groups.map(group => <option key={group.id} value={group.id}>{groupLabel(group)}</option>)}
        </select>
      </label>
      {(error || (agent && config.error)) && <p role="alert">{error || errorText(config.error)}</p>}
    </form>
  </div>
}

const styles = `
.aw-start { flex:1; min-height:0; display:flex; flex-direction:column; overflow:auto; padding:0 var(--aui-inset) var(--aui-inset) }
.aw-topbar { display:flex; align-items:center; height:48px; flex:none }
.aw-launch,.aw-pending { width:min(100%,var(--aui-chat)); margin:var(--aui-masthead) auto 0 }
.aw-pending { text-align:center; color:var(--aui-muted) }
.aw-launch h1 { font-size:26px; line-height:1.35; font-weight:600; letter-spacing:-.025em; margin:0 0 var(--aui-gutter); text-align:start }
.aw-launch .mw-bar { padding-inline:0; flex-wrap:wrap; height:auto; gap:6px; background:none }
.aw-launch .mw-bar>strong { display:none }
.aw-compose { background:var(--aui-compose); padding:16px 20px; margin:16px 0; border-radius:var(--aui-radius-lg); border:1px solid var(--aui-border); box-shadow:var(--aui-shadow-specular) }
.aw-compose:focus-within { border-color:var(--aui-border-strong) }
.aw-compose textarea,.aw-compose input { font:inherit; color:inherit; width:100%; padding:0; border:0; background:none; min-width:0; resize:none }
.aw-compose input { height:32px; font:var(--aui-text-xs) var(--font-mono) }
.aw-compose footer,.aw-target { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:8px }
.aw-compose code { min-width:0; overflow-wrap:anywhere; margin-right:auto; color:var(--aui-muted) }
.aw-target { font-size:var(--aui-text-sm); color:var(--aui-muted) }
.aw-target select { max-width:75%; font:inherit; padding:6px; color:var(--aui-ink); border:none; background:transparent }
.aw-launch p { margin-top:16px; color:var(--aui-danger) }
`
