import {useRef, useState} from 'react'
import {agentApi, errorText, type HerdrTerminal} from '../api'
import {isLiveTerminal} from '../agentLabels'
import {groupLabel} from '../groupState'
import {Icon} from '../Icon'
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
  const modelMeta = `${hostLabel(host)} · ${agent ? [engine.provider, engine.model].filter(Boolean).join(' / ') : 'Shell'}`
  return <form ref={form} className="aw-launch" onSubmit={e => {e.preventDefault(); void start()}}>
    <header className="aw-topbar">
      <div className="aw-top-left">
        {onToggleSidebar && <button type="button" className="icon-button aw-bar-btn"
          aria-label={sidebarCollapsed ? tr('展开导航栏') : tr('收起导航栏')}
          title={sidebarCollapsed ? tr('展开导航栏') : tr('收起导航栏')}
          aria-expanded={!sidebarCollapsed} onClick={onToggleSidebar}>
          <Icon name="panelLeft"/>
        </button>}
        <strong className="aw-heading">{tr('新建会话')}</strong>
        <label className="aw-target">
          <select aria-label={tr('工作区')} value={walk.group.id} disabled={busy || !!created} onChange={e => walk.selectGroup(e.target.value)}>
            {walk.groups.map(group => <option key={group.id} value={group.id}>{groupLabel(group)}</option>)}
          </select>
        </label>
      </div>
      <div className="aw-top-right">
        <MachineBar title={tr('目标机器')}>
          <SegmentedControl aria-label={tr('新建会话')} selected={kind} disabled={busy || !!created} onSelect={pick}
            items={[{id:'agent',label:'Agent'},{id:'terminal',label:tr('终端')}]} />
        </MachineBar>
      </div>
    </header>

    <div className="aw-stage">
      <div className="aw-thread">
        <p className="aw-empty-cue">{agent ? tr('发消息启动新会话') : tr('打开终端')}</p>
        {(error || (agent && config.error)) && <p className="aw-error" role="alert">{error || errorText(config.error)}</p>}
      </div>
    </div>

    <div className="aw-bottom">
      <div className="aw-compose">
        {agent ? <div className="aw-compose-row">
          <textarea rows={2} disabled={busy || !!created} value={tasks[host.id] || ''} placeholder={tr('给 Agent 发消息')} aria-label={tr('输入消息')}
            onChange={e => setTasks({...tasks,[host.id]:e.target.value})}
            onKeyDown={e => {if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); void start()}}}/>
          <button type="submit" className="aw-send" disabled={disabled}
            aria-label={created ? tr('重新查找会话') : tr('打开 Agent')} title={created ? tr('重新查找会话') : tr('打开 Agent')}>
            <Icon name="arrowUp"/>
          </button>
        </div> : <div className="aw-terminal-row">
          <input className="aw-folder ui-meta" value={dir} disabled={busy || !!created} spellCheck={false}
            placeholder={tr('留空沿用当前目录')} aria-label={tr('工作目录（可选）')}
            onChange={e => setDirs({...dirs,[host.id]:e.target.value})}/>
          <Button type="submit" variant="accent" disabled={disabled}>{created ? tr('重新查找会话') : tr('打开终端')}</Button>
        </div>}
      </div>
      <div className="aw-composer-bar">
        {agent && <input className="aw-folder ui-meta" value={dir} disabled={busy || !!created} spellCheck={false}
          placeholder={tr('留空沿用当前目录')} aria-label={tr('工作目录（可选）')}
          onChange={e => setDirs({...dirs,[host.id]:e.target.value})}/>}
        <code className="ui-meta aw-model-meta" title={modelMeta}>{modelMeta}</code>
      </div>
    </div>
  </form>
}

const styles = `
.aw-launch { flex:1; min-height:0; display:flex; flex-direction:column; background:var(--aui-surface); color:var(--aui-ink); overflow:hidden }
.aw-pending { width:min(100%,var(--aui-chat)); margin:var(--aui-masthead) auto 0; text-align:center; color:var(--aui-muted) }
.aw-topbar { display:flex; align-items:center; justify-content:space-between; gap:10px; height:48px; padding:0 12px 0 10px; flex:none; border-bottom:1px solid var(--aui-border); background:var(--aui-surface) }
.aw-top-left,.aw-top-right { display:flex; align-items:center; gap:8px; min-width:0 }
.aw-top-left { flex:1; overflow:hidden }
.aw-top-right { flex:none }
.aw-bar-btn { width:30px; height:30px; color:var(--aui-nav); border-radius:var(--aui-radius-sm); background:transparent }
.aw-bar-btn:hover { background:var(--aui-control); color:var(--aui-ink) }
.aw-bar-btn .icon { width:16px; height:16px }
.aw-heading { font-size:15px; line-height:1.35; font-weight:600; letter-spacing:-.02em; white-space:nowrap }
.aw-target { display:inline-flex; align-items:center; min-width:0 }
.aw-target select { max-width:180px; height:28px; padding:0 6px; font-size:var(--aui-text-xs); color:var(--aui-muted); border:none; border-radius:var(--aui-radius-sm); background:transparent }
.aw-target select:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.aw-launch .mw-bar { padding:0; height:auto; gap:6px; background:none; border:none }
.aw-launch .mw-bar>strong { display:none }
.aw-stage { flex:1; min-height:0; overflow:auto; display:flex; flex-direction:column; justify-content:flex-end }
.aw-thread,.aw-bottom { width:min(700px,100% - 40px); margin-inline:auto }
.aw-thread { padding:24px 0 18px; display:flex; flex-direction:column; gap:10px }
.aw-empty-cue { margin:0; font-size:var(--aui-text-sm); color:var(--aui-muted) }
.aw-error { margin:0; font-size:var(--aui-text-sm); color:var(--aui-danger) }
.aw-bottom { flex:none; display:flex; flex-direction:column; gap:8px; padding:4px 0 18px }
.aw-compose { background:var(--ui-si-compose); border:1px solid transparent; border-radius:var(--aui-radius-lg); padding:12px 14px 10px }
.aw-compose:focus-within { border-color:var(--aui-border-strong) }
.aw-compose-row,.aw-terminal-row { display:flex; align-items:flex-end; gap:10px; min-width:0 }
.aw-terminal-row { align-items:center }
.aw-compose textarea { flex:1; min-width:0; min-height:46px; max-height:180px; field-sizing:content; font:var(--aui-text-base)/1.55 var(--aui-font); color:var(--aui-ink); padding:0; border:0; background:transparent; resize:none; outline:none }
.aw-send { width:30px; height:30px; flex:none; display:grid; place-items:center; border-radius:var(--aui-radius-round); background:var(--aui-primary); color:var(--aui-on-primary); box-shadow:var(--aui-shadow-specular) }
.aw-send:disabled { opacity:.35; cursor:default }
.aw-send .icon { width:15px; height:15px }
.aw-composer-bar { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:0 4px; min-width:0 }
.aw-folder { flex:1; min-width:120px; max-width:340px; height:26px; padding:0 6px; border:0; border-radius:var(--aui-radius-sm); background:transparent; color:var(--aui-ink); outline:none }
.aw-folder:hover,.aw-folder:focus { background:var(--aui-row-hover) }
.aw-model-meta { color:var(--aui-muted); margin-inline-start:auto; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
`
