import {useEffect, useMemo, useRef, useState} from 'react'
import {agentApi, errorText, type Engine, type HerdrMachine, type HerdrTerminal} from '../api'
import {isLiveTerminal} from '../agentLabels'
import {DirectoryInput} from '../DirectoryHints'
import {groupLabel} from '../groupState'
import {Icon} from '../Icon'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, sameCandidate, type InboxRow} from '../inboxModel'
import {tr} from '../i18n'
import {agentLaunch, cliNames, cliProviders, detectedCLI, modelsFor, rememberSessionMachine, useBotMachine} from '../machineBot'
import {useSessionApproval} from '../useSessionApproval'
import type {WorkflowRecord} from '../mygo'
import {normalizeDir, recommendDirsForMachine, recordRecentDir} from '../recentDirs'
import {Button, DropdownMenu, SegmentedControl} from '../ui'
import {ModelPopover, useModelDisplayName, useWarmAgentModels} from '../ModelPopover'
import type {AgentController} from '../useAgentCards'
import {useWorkflowApprovalRecords, WorkflowDecisions} from '../WorkflowControls'
import {useSessionDrafts} from '../WorkspaceDrafts'
import {agentKey, groupSession, type OpenRun, type WorkflowFeed} from './agentFeed'
import {useDismissedSessions} from './dismissedSessions'
import {Glyph, hostLabel, MachineModelDialog, MachinePicker, MachineWorkspace, useMachineConfig} from './MachineBar'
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
  useWarmAgentModels(host.online)
  const configured = modelsFor(config.data?.config, host.id).agent
  const [engines, setEngines] = useState<Record<string, Engine>>({})
  const [modelsOpen, showModels] = useState(false)
  const [dirs, setDirs] = useState<Record<string, string>>({})
  const [tasks, setTasks] = useState<Record<string, string>>({})
  const [created, setCreated] = useState<{terminal: HerdrTerminal; at: number; prompt?: string}>()
  const [recentRev, setRecentRev] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const drafts = useSessionDrafts()
  const agent = kind === 'agent'
  const chosenEngine = engines[host.id]
  const engine = chosenEngine ?? configured
  const modelLabel = useModelDisplayName(engine.provider, engine.model, host.id === 'local' ? '' : host.id)
  const dir = dirs[host.id] || ''
  const prompt = agent ? tasks[host.id]?.trim() : ''
  const {walk} = space
  const disabled = busy || (!created && (!host.online || (agent && !chosenEngine && !config.data)))
  const machines = agents.herdr?.machines || []
  const targetMachine: HerdrMachine | undefined = host.id === 'local'
    ? (host.device ?? machines.find(m => m.local) ?? (host.online
        ? {local: true, transport: 'local', name: '', os: /^[a-z]:[\\/]/i.test(walk.root) ? 'windows' : undefined}
        : undefined))
    : (host.device?.connected_ms ? host.device : (machines.find(m => m.name === host.id && m.connected_ms) ?? host.device ?? machines.find(m => m.name === host.id)))
  const approval = useSessionApproval({provider: agent ? engine.provider : undefined, machine: targetMachine,
    scope: [host.id, walk.root, walk.group.id], disabled: busy || !!created})
  const configuredDir = walk.group.launch && (walk.group.launch.machine || 'local') === host.id
    ? walk.group.launch.cwd : undefined
  const recentDirs = useMemo(() => {
    void recentRev
    return recommendDirsForMachine(host.id, inbox.rows, {
      localAliases: [host.device?.name, host.device?.host, targetMachine?.name, targetMachine?.host],
      extra: [configuredDir],
    })
  }, [host.id, host.device?.name, host.device?.host, targetMachine?.name, targetMachine?.host, inbox.rows, configuredDir, recentRev])

  async function findSession(terminal: HerdrTerminal) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const fresh = await inbox.query.refetch({throwOnError: true})
      const item = groupSession(fresh.data ?? [], terminal)
      if (item) return item
      if (attempt < 3) await new Promise(resolve => window.setTimeout(resolve, 250))
    }
    return undefined
  }

  async function start(mode: 'agent' | 'terminal' = kind) {
    const isAgent = mode === 'agent'
    if (busy || (!created && (!host.online || (isAgent && !chosenEngine && !config.data)))) return
    setBusy(true)
    setError('')
    try {
      const launchDir = normalizeDir(dir)
      const session = created ?? {at: Date.now(), prompt: isAgent ? prompt : '', terminal: await agents.spawnTerminal({
        machine: host.id === 'local' ? undefined : host.id, cwd: launchDir || undefined,
        ...isAgent && agentLaunch(engine, prompt, approval.mode),
      })}
      if (!created && launchDir) {
        recordRecentDir(host.id, launchDir)
        setRecentRev(n => n + 1)
      }
      setCreated(session)
      const item = await findSession(session.terminal)
      if (!item) throw new Error(tr('已创建会话，正在等待机器回报。'))
      const id = agentKey(walk.root, item)
      if (session.prompt) {
        drafts(id).update({sent: [{id: 'initial', at: session.at, text: session.prompt, pending: false}]})
      }
      rememberSessionMachine(host.id)
      if (form.current) pick(id)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const startRef = useRef(start)
  startRef.current = start
  const autoSpawnedKey = useRef('')
  useEffect(() => {
    if (kind !== 'terminal') {
      autoSpawnedKey.current = ''
      return
    }
    setError('')
    setCreated(undefined)
    if (!host.online) return
    const key = `${host.id}:${walk.group.id}`
    if (autoSpawnedKey.current === key) return
    autoSpawnedKey.current = key
    void startRef.current('terminal')
  }, [kind, host.id, host.online, walk.group.id])

  const modelMeta = `${hostLabel(host)} · ${agent ? [cliNames[engine.provider], engine.model].filter(Boolean).join(' / ') : 'Shell'}`
  const providerIcon = (() => {
    if (!agent) return 'terminal' as const
    const p = `${engine.provider || ''} ${engine.model || ''}`.toLowerCase()
    if (p.includes('agy') || p.includes('gemini')) return 'gemini' as const
    if (p.includes('claude')) return 'claude' as const
    if (p.includes('codex') || p.includes('openai') || p.includes('gpt')) return 'codex' as const
    return 'terminal' as const
  })()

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
        <MachinePicker disabled={busy}/>
        <label className="aw-target">
          <select aria-label={tr('工作区')} value={walk.group.id} disabled={busy || !!created} onChange={e => walk.selectGroup(e.target.value)}>
            {walk.groups.map(group => <option key={group.id} value={group.id}>{groupLabel(group)}</option>)}
          </select>
        </label>
      </div>
      <div className="aw-top-right">
        <SegmentedControl aria-label={tr('新建会话')} selected={kind} disabled={busy} onSelect={next => {
          setError('')
          setCreated(undefined)
          pick(next)
        }} items={[{id: 'agent', label: 'Agent'}, {id: 'terminal', label: tr('终端')}]} />
        <DropdownMenu label={tr('更多操作')} button={{className: 'icon-button aw-bar-btn', children: <Icon name="more"/>}}
          actions={[{label: tr('机器模型'), run: () => showModels(true)}]} />
      </div>
    </header>
    {modelsOpen && <MachineModelDialog key={host.id} close={() => showModels(false)}/>}

    <div className="aw-stage" data-mode={kind}>
      <div className="aw-thread">
        {agent ? <>
          <p className="aw-empty-cue">{tr('发消息启动新会话')}</p>
          {(error || config.error) && <p className="aw-error" role="alert">{error || errorText(config.error)}</p>}
        </> : <div className="aw-shell-opening">
          <p className="aw-empty-cue" role="status">
            {busy ? tr('正在打开终端…') : !host.online ? tr('离线') : error ? '' : tr('正在打开终端…')}
          </p>
          {error && <p className="aw-error" role="alert">{error}</p>}
          {(!busy && (error || !host.online || created)) && <Button type="submit" variant="accent" disabled={disabled}>
            {created ? tr('重新查找会话') : tr('打开终端')}
          </Button>}
        </div>}
      </div>
    </div>

    {agent && <div className="aw-bottom">
      <div className="aw-compose">
        <div className="aw-compose-row">
          <textarea rows={2} disabled={busy || !!created} value={tasks[host.id] || ''} placeholder={tr('给 Agent 发消息')} aria-label={tr('输入消息')}
            onChange={e => setTasks({...tasks, [host.id]: e.target.value})}
            onKeyDown={e => {if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); void start()}}}/>
          <button type="submit" className="aw-send" disabled={disabled}
            aria-label={created ? tr('重新查找会话') : tr('打开 Agent')} title={created ? tr('重新查找会话') : tr('打开 Agent')}>
            <Icon name="arrowUp"/>
          </button>
        </div>
      </div>
      <div className="aw-composer-bar">
        <DirectoryInput key={host.id} machine={targetMachine} label={tr('工作目录（可选）')}
          value={dir} placeholder={tr('留空沿用当前目录')} recent={recentDirs}
          placement="above" compact disabled={busy || !!created} inputClassName="aw-folder ui-meta"
          onChange={path => setDirs({...dirs, [host.id]: path})} />
        {approval.picker}
        <div className="aw-meta-right">
          <span className="aw-provider-icon" role="img" aria-label={cliNames[engine.provider]} title={modelMeta} data-provider={providerIcon}>
            <Icon name={providerIcon}/>
          </span>
          <ModelPopover
            label={tr('选择 Agent 与模型')}
            agent={engine.provider}
            model={engine.model}
            agents={cliProviders.map(id => ({
              id,
              label: id,
              installed: detectedCLI(host, config.data, id),
            }))}
            machine={host.id === 'local' ? '' : host.id}
            machineLabel={hostLabel(host)}
            extraAction={{label: tr('机器模型'), run: () => showModels(true)}}
            trigger={{
              className: 'aw-model-btn',
              disabled: busy || !!created,
              title: modelMeta,
              'aria-label': tr('选择 Agent'),
              children: <>
                <span className="ui-meta">{engine.provider}{modelLabel ? ` · ${modelLabel}` : ''}</span>
                <Glyph name="down"/>
              </>,
            }}
            onSelect={(nextProvider, nextModel) => {
              setEngines({
                ...engines,
                [host.id]: {provider: nextProvider as Engine['provider'], model: nextModel},
              })
            }}
          />
        </div>
      </div>
    </div>}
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
.aw-stage { flex:1; min-height:0; overflow:auto; display:flex; flex-direction:column; justify-content:flex-end }
.aw-stage[data-mode=terminal] { justify-content:center }
.aw-thread,.aw-bottom { width:min(700px,100% - 40px); margin-inline:auto }
.aw-thread { padding:24px 0 18px; display:flex; flex-direction:column; gap:10px }
.aw-shell-opening { display:flex; flex-direction:column; align-items:center; gap:12px; text-align:center }
.aw-empty-cue { margin:0; font-size:var(--aui-text-sm); color:var(--aui-muted) }
.aw-error { margin:0; font-size:var(--aui-text-sm); color:var(--aui-danger) }
.aw-bottom { flex:none; display:flex; flex-direction:column; gap:8px; padding:4px 0 18px }
.aw-compose { background:var(--ui-si-compose); border:1px solid transparent; border-radius:var(--aui-radius-lg); padding:12px 14px 10px }
.aw-compose:focus-within { border-color:var(--aui-border-strong) }
.aw-compose-row { display:flex; align-items:flex-end; gap:10px; min-width:0 }
.aw-compose textarea { flex:1; min-width:0; min-height:46px; max-height:180px; field-sizing:content; font:var(--aui-text-base)/1.55 var(--aui-font); color:var(--aui-ink); padding:0; border:0; background:transparent; resize:none; outline:none }
.aw-send { width:30px; height:30px; flex:none; display:grid; place-items:center; border-radius:var(--aui-radius-round); background:var(--aui-primary); color:var(--aui-on-primary); box-shadow:var(--aui-shadow-specular) }
.aw-send:disabled { opacity:.35; cursor:default }
.aw-send .icon { width:15px; height:15px }
.aw-composer-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px 10px; padding:0 4px; min-width:0 }
.aw-composer-bar .session-approval { display:inline-flex; align-items:center; gap:4px; font-size:var(--aui-text-xs); color:var(--aui-muted); max-width:100% }
.aw-composer-bar .session-approval select { min-width:0; height:28px; padding:0 4px; border:0; border-radius:var(--aui-radius-sm); background:transparent; color:var(--aui-ink); font:inherit; cursor:pointer; field-sizing:content }
.aw-composer-bar .session-approval select:hover { background:var(--aui-row-hover) }
.aw-composer-bar .session-approval select:focus-visible { box-shadow:var(--aui-shadow-focus) }
.aw-composer-bar .launch-directory { flex:1; min-width:120px; max-width:340px }
.aw-folder { width:100%; height:26px; padding:0 6px; border:0; border-radius:var(--aui-radius-sm); background:transparent; color:var(--aui-ink); outline:none }
.aw-folder:hover,.aw-folder:focus { background:var(--aui-row-hover) }
.aw-meta-right { display:inline-flex; align-items:center; gap:4px; margin-inline-start:auto; min-width:0; max-width:100% }
.aw-provider-icon { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; flex:none; color:var(--aui-muted) }
.aw-provider-icon .icon { width:15px; height:15px }
.aw-model-btn { display:inline-flex; align-items:center; gap:4px; height:26px; padding:0 7px; border:0; border-radius:var(--aui-radius-sm); background:transparent; color:var(--aui-muted); cursor:pointer; max-width:240px }
.aw-model-btn:is(:enabled:hover, [aria-expanded=true]) { background:var(--aui-row-hover); color:var(--aui-ink) }
.aw-model-btn:focus-visible { box-shadow:var(--aui-shadow-focus); outline:none }
.aw-model-btn > span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.aw-model-btn svg { flex:none }
`
