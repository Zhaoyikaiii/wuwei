import {Inspector} from './Inspector'
import {useState} from 'react'
import {DropdownMenu, PathLabel, SegmentedControl} from '../ui'
import {Icon} from '../Icon'
import type {WorkflowRecord} from '../mygo'
import {useWorkflowApprovalRecords, WorkflowDecisions} from '../WorkflowControls'
import {InboxApprovals} from '../AgentPermissions'
import {errorText, type HerdrTerminal} from '../api'
import {displayIdentity, isLiveTerminal, terminalName} from '../agentLabels'
import {looksLikePath} from '../pathLabel'
import {tr} from '../i18n'
import type {Board} from '../WalkLayer'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, type InboxRow} from '../inboxModel'
import {useExecution} from '../PersonalExecution'
import {activityTime} from '../HerdrActivity'
import {consoleTool} from '../ToolCallRow'
import {agentLaunch, modelsFor, sessionOffline, useBotMachine} from '../machineBot'
import type {AgentController} from '../useAgentCards'
import {useSessionDrafts} from '../WorkspaceDrafts'
import {Glyph, hostLabel, MachineBar, MachineWorkspace, useMachineConfig} from './MachineBar'
import {SessionInspector, sessionBadge} from './SessionInspector'
import {useDismissedSessions} from './dismissedSessions'

export interface AgentsWorkspaceProps {
  workflows: WorkflowRecord[]
  refreshWorkflows: () => Promise<void>
  board: Board
  agents: AgentController
  inbox: ReturnType<typeof useHerdrInbox>
  initialKey?: string
  onProjects: () => void
  onOpenUsage: () => void
  onOpenInboxDialog: () => void
}

const keyOf = (row: InboxRow) => inboxKey(row.terminal)
const lane = (row: InboxRow) => !isLiveTerminal(row.terminal) ? 2
  : row.status === 'blocked' || row.status === 'error' ? 0 : row.status === 'working' ? 1 : 2

export function AgentsWorkspace({board, agents, inbox, workflows, refreshWorkflows, initialKey = '', onProjects, onOpenUsage, onOpenInboxDialog}: AgentsWorkspaceProps) {
  const [selected, setSelected] = useState(initialKey)
  const [external, setExternal] = useState(initialKey)
  useWorkflowApprovalRecords('menu', workflows)
  const [list, setList] = useState(false)
  const [machine, setMachine] = useState('')
  const [stage, setStage] = useState(-1)
  const stages = [tr('待处理'), tr('运行中'), tr('已完成')]
  const [search, setSearch] = useState('')
  const [batch, setBatch] = useState<Set<string>>()
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const dismissed = useDismissedSessions()
  const {hosts, select} = useBotMachine()
  const [opened, setOpened] = useState<{row: InboxRow; tab?: 'activity' | 'terminal'}>()
  if (initialKey !== external) {
    setExternal(initialKey)
    setSelected(initialKey)
    setOpened(undefined)
  }
  const currentRow = inbox.rows.find(r => keyOf(r) === selected)
  const row = currentRow ?? (opened && keyOf(opened.row) === selected ? opened.row : undefined)
  const names = new Set([...hosts.map(h => h.id), ...inbox.rows.map(r => r.terminal.machine || 'local')])
  const matches = inbox.rows.filter(r => {
    const t = r.terminal
    return !dismissed.has(keyOf(r)) &&
      (!search || [t.title, t.name, t.agent, t.program, t.address, t.cwd, r.message].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  })
  const scoped = matches.filter(r => !machine || (r.terminal.machine || 'local') === machine)
  const visible = stage < 0 ? scoped : scoped.filter(r => lane(r) === stage)
  function filterStage(value: number) {
    setStage(value)
    setBatch(undefined)
  }
  function filterMachine(value: string) {
    setMachine(value)
    setBatch(undefined)
  }
  const picked = visible.filter(r => batch?.has(keyOf(r)) && !sessionOffline(r, hosts))
  const refresh = () => {
    void agents.refreshHerdr()
    void inbox.query.refetch({cancelRefetch: false})
  }
  function open(target?: InboxRow) {
    const tab = selected === 'agent' ? 'activity' : selected === 'terminal' ? 'terminal' : undefined
    setOpened(target && {row: target, tab})
    setSelected(target ? keyOf(target) : '')
    setIssue('')
  }
  async function remove(rows: InboxRow[]) {
    if (busy) return
    setBusy(true)
    setIssue('')
    const removed: string[] = []
    for (const r of rows) {
      try {
        if (isLiveTerminal(r.terminal)) await agents.killTerminal(r.terminal.address)
        removed.push(keyOf(r))
      } catch (error) { setIssue(errorText(error)) }
    }
    dismissed.dismissMany(removed)
    if (removed.includes(selected)) {setSelected(''); setOpened(undefined)}
    setBatch(undefined)
    setBusy(false)
    refresh()
  }
  function launch(kind: 'agent' | 'terminal') {
    if (machine) select(machine)
    setSelected(kind)
    setBatch(undefined)
  }
  return <MachineWorkspace label={tr('全部会话')}>
    <style>{styles}</style>
    {issue && <p role="alert">{issue}</p>}
    <div className="agent-workspace">
      <aside className="context-pane context-index" aria-label={tr('会话状态')}>
        <h2>{tr('会话')}</h2>
        {[tr('全部'), ...stages].map((name, i) => <button key={name} type="button" aria-pressed={stage === i - 1}
          onClick={() => filterStage(i - 1)}>
          {name}<span className="ui-meta">{i ? scoped.filter(r => lane(r) === i - 1).length : scoped.length}</span>
        </button>)}
        <h2>{tr('机器')}</h2>
        <button type="button" aria-pressed={!machine} onClick={() => filterMachine('')}>{tr('全部机器')}</button>
        {Array.from(names, id => <button type="button" key={id} aria-pressed={machine === id} onClick={() => filterMachine(id)}>
          <span className="ui-meta">{id === 'local' ? tr('本机') : id}</span>
        </button>)}
      </aside>
      <div className="inspector-layout">
        <div className="ai-content" data-list={list}>
          <header className="editorial-header ai-heading">
            <h1>{tr('全部会话')}</h1>
            <SegmentedControl aria-label={tr('全部会话')} selected={list ? 'list' : 'board'}
              items={[{id: 'board', label: tr('看板')}, {id: 'list', label: tr('列表')}]}
              onSelect={view => setList(view === 'list')} />
            <div className="stage-actions">
              <button type="button" className="text-button" onClick={onProjects}>{tr('项目与任务')}</button>
              <button type="button" className="mw-primary" onClick={() => launch('agent')}>{tr('新建 Agent')}</button>
              <DropdownMenu label={tr('更多操作')} button={{className: 'icon-button', children: <Icon name="more" />}}
                actions={[
                  {label: tr('新建终端'), run: () => launch('terminal')},
                  {label: tr('事件日志'), run: onOpenInboxDialog},
                  {label: tr('用量'), run: onOpenUsage},
                  ...(dismissed.count ? [{label: tr('恢复全部'), run: dismissed.restoreAll}] : []),
                  {label: tr('批量删除'), disabled: busy || !!batch || !visible.length, run: () => setBatch(new Set())},
                ]} />
            </div>
          </header>
          <div className="ai-filters">
            <input value={search} type="search" placeholder={tr('搜索会话')} aria-label={tr('搜索会话')} onChange={e => setSearch(e.target.value)}/>
            <select aria-label={tr('会话状态')} value={stage} onChange={e => filterStage(Number(e.target.value))}>
              <option value={-1}>{tr('全部')}</option>
              {stages.map((name, i) => <option key={name} value={i}>{name}</option>)}
            </select>
            <select aria-label={tr('目标机器')} value={machine} onChange={e => filterMachine(e.target.value)}>
              <option value="">{tr('全部机器')}</option>
              {Array.from(names, id => <option key={id} value={id}>{id === 'local' ? tr('本机') : id}</option>)}
            </select>
            {batch && <>
              <button type="button" disabled={busy} onClick={() => setBatch(new Set(visible.filter(r => lane(r) === 2 && !sessionOffline(r, hosts)).map(keyOf)))}>{tr('选已完成/空闲')}</button>
              <button type="button" className="danger" disabled={!picked.length || busy} onClick={() => void remove(picked)}>{tr('删除所选 ({0})', picked.length)}</button>
              <button type="button" disabled={busy} onClick={() => setBatch(undefined)}>{tr('取消')}</button>
            </>}
          </div>
          <WorkflowDecisions records={workflows} onSent={() => void refreshWorkflows()}/>
          <InboxApprovals rows={visible.filter(row => !sessionOffline(row, hosts) &&
            !workflows.some(r => r.status === 'blocked' && !r.finished_at && r.terminal === row.terminal.address))}
            refresh={refresh} disabled={inbox.query.isError || busy}/>
          {!visible.length && <p className="empty-inline" role="status">
            {inbox.query.isError ? tr('无法读取 Herdr 终端') : inbox.query.isPending ? tr('正在读取终端…') :
              search || machine || stage >= 0 ? tr('没有匹配的会话') : tr('Herdr 暂无终端')}
          </p>}
          <div className="ai-board">
            {stages.map((name, index) => {
              const items = visible.filter(r => lane(r) === index)
              if (!items.length) return null
              return <section className={list ? "ai-lane" : "ai-lane work-lane"} key={name}>
                <header aria-live="polite">{name}<span>{items.length}</span></header>
                {items.map((r, i) => {
                  const key = keyOf(r)
                  const t = r.terminal
                  const status = sessionBadge(r)
                  const offline = sessionOffline(r, hosts)
                  const title = terminalName(t)
                  const message = r.message?.trim()
                  const directory = !message || message === t.cwd || looksLikePath(message)
                  const summary = displayIdentity(message || t.cwd || '')
                  return <div className="ai-row" key={key} data-selected={selected === key}>
                    {batch && <input type="checkbox" disabled={offline} aria-label={title} checked={batch.has(key)} onChange={() => {
                      const next = new Set(batch)
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      setBatch(next)
                    }}/>}
                    <button type="button" className="ai-open" aria-expanded={selected === key} onClick={() => open(r)}>
                      <strong title={title}>
                        {status.live && !offline && !inbox.query.isError && <i className="agent-running" role="img" aria-label={status.label}/>}
                        {title}
                      </strong>
                      {directory ? <PathLabel path={summary}/> : <span className="ai-summary" title={summary}>{summary}</span>}
                      <small>
                        {(offline || index === 0) && (offline ? tr('离线') : status.label)}
                        <code title={t.machine}>{t.machine || tr('本机')}</code>
                      </small>
                      {index === 1 && !i && !list && !batch && !offline && <RunningSteps row={r}/>}
                    </button>
                    {!batch && <button type="button" className="ai-remove row-actions" disabled={busy || offline} onClick={() => void remove([r])}
                      title={isLiveTerminal(t) ? tr('结束终端') : tr('忽略')} aria-label={isLiveTerminal(t) ? tr('结束终端') : tr('忽略')}><Glyph name="close"/></button>}
                  </div>
                })}
              </section>
            })}
          </div>
        </div>
        {(row || selected === 'agent' || selected === 'terminal') && <Inspector title={tr('全部会话')} close={() => open()}>
          {selected === 'agent' || selected === 'terminal'
            ? <Launcher kind={selected} agents={agents} inbox={inbox} open={open} change={setSelected}/>
            : row && <SessionInspector key={selected} row={row} stale={!currentRow || inbox.query.isError} initialTab={opened?.tab} board={board}
                agents={agents} onRefresh={refresh} onDismiss={() => {dismissed.dismiss(selected); open()}} onRemove={() => remove([row])}/>}
        </Inspector>}
      </div>
    </div>
  </MachineWorkspace>
}

function RunningSteps({row}: {row: InboxRow}) {
  const {data} = useExecution(row.terminal.address, {session: keyOf(row), live: true})
  if (!data || (data.created_ms && row.created_ms && data.created_ms !== row.created_ms) ||
    (data.pid && row.terminal.pid && row.terminal.pid !== data.pid)) return null
  const steps = [
    ...data.events.filter(e => e.kind !== 'tool').map(e => ({at: e.at, text: e.title})),
    ...(data.tools ?? []).map(t => ({at: t.started_ms, text: consoleTool(t).activity || t.summary || t.name})),
  ].filter(s => s.text && s.text !== row.message).sort((a,b) => a.at - b.at)
    .filter((s,i,all) => s.text !== all[i-1]?.text).slice(-3)
  if (!steps.length) return null
  return <span className="ai-steps">{steps.map(({at, text}, index) =>
    <small key={index}><span title={text}>{text}</span><time>{activityTime(at)}</time></small>
  )}</span>
}

function Launcher({kind, agents, inbox, open, change}: Pick<AgentsWorkspaceProps, 'agents'|'inbox'> & {
  kind: 'agent' | 'terminal'; open: (row: InboxRow) => void; change: (kind: string) => void
}) {
  const {host} = useBotMachine()
  const config = useMachineConfig()
  const engine = modelsFor(config.data?.config, host.id).agent
  const [dirs, setDirs] = useState<Record<string,string>>({})
  const [tasks, setTasks] = useState<Record<string,string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const drafts = useSessionDrafts()
  const agent = kind === 'agent'
  const dir = dirs[host.id] || ''
  const prompt = agent ? tasks[host.id]?.trim() : ''
  const disabled = busy || !host.online || (agent && !config.data)
  async function start() {
    if (disabled) return
    setBusy(true)
    setError('')
    const at = Date.now()
    try {
      const terminal: HerdrTerminal = await agents.spawnTerminal({
        machine: host.id === 'local' ? undefined : host.id, cwd: dir.trim() || undefined,
        ...agent && agentLaunch(engine, prompt),
      })
      if (prompt) drafts(inboxKey(terminal)).update({sent: [{id: 'initial', at, text: prompt, pending: false}]})
      open({terminal, current_vault: true, status: 'working', filter: 'working'})
      void inbox.query.refetch()
    } catch (err) {setError(errorText(err)); setBusy(false)}
  }
  return <>
    <MachineBar title={tr('新建会话')}/>
    <form className="ai-launch" onSubmit={e => {e.preventDefault(); void start()}}>
      <SegmentedControl aria-label={tr('新建会话')} selected={kind} disabled={busy} onSelect={change}
        items={[{id: 'agent', label: 'Agent'}, {id: 'terminal', label: tr('终端')}]} />
      <div className="ai-compose">
        {agent && <textarea rows={3} value={tasks[host.id] || ''} placeholder={tr('任务（可选）')} aria-label={tr('输入消息')}
          onChange={e => setTasks({...tasks, [host.id]: e.target.value})}
          onKeyDown={e => {if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); void start()}}}/>}
        <label><Glyph name="folder"/><input value={dir} spellCheck={false} placeholder={tr('留空使用机器默认目录')}
          aria-label={tr('工作目录（可选）')} onChange={e => setDirs({...dirs, [host.id]: e.target.value})}/></label>
        <footer><code>{hostLabel(host)} · {agent ? [engine.provider, engine.model].filter(Boolean).join(' / ') : 'Shell'}</code>
          <button className="mw-primary" disabled={disabled}>{agent ? tr('打开 Agent') : tr('打开终端')}<Glyph name="up"/></button>
        </footer>
      </div>
      {host.online && (error || (agent && config.error)) && <p role="alert">{error || errorText(config.error)}</p>}
    </form>
  </>
}

const styles = `
.ai-filters,.ai-lane>header,.ai-row,.ai-open small,.ai-compose :is(footer,label){display:flex;align-items:center;gap:8px;min-width:0}
.ai-content{container-type:inline-size;flex:1;min-width:0;min-height:0;overflow:auto;padding:0 var(--aui-gutter) var(--aui-space)}
.ai-content>.ai-heading{width:100%;margin-bottom:var(--aui-gutter)}
.ai-content>*{max-width:var(--aui-list);margin-inline:auto}
.ai-filters{margin-bottom:var(--aui-inset);color:var(--aui-muted);flex-wrap:wrap}
.ai-filters :is(select,input){height:34px;max-width:160px;color:var(--aui-ink);font-size:var(--aui-text-sm);padding-inline:10px;min-width:0}
.ai-filters input{flex:1;max-width:var(--aui-control-width);min-width:min(120px,100%)}
.ai-filters select{max-width:min(44%,180px);font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums}
.ai-filters input:focus,.ai-filters select:focus{border-color:var(--aui-muted);outline:none}
.ai-board{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(250px,100%),1fr));gap:16px}
.ai-content[data-list=false]>:is(.ai-heading,.ai-filters,.ai-board){max-width:none}
.ai-content[data-list=false]>.ai-heading{margin-top:var(--aui-gutter)}
.ai-content[data-list=false]>.ai-board{min-height:calc(100% - 170px)}
.ai-lane{min-width:0}
.ai-lane>header{padding:0 10px;margin-bottom:6px;min-height:32px;color:var(--aui-muted);font-size:var(--aui-text-sm);font-weight:500}
.ai-lane>header span{font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums;color:var(--aui-muted)}
.ai-row{position:relative;padding-left:10px}
.ai-content .ai-row[data-selected=true]{background:var(--aui-selected);border-radius:var(--aui-radius)}
.ai-lane.work-lane>header{padding:0 4px;min-height:38px;color:var(--aui-ink)}
.ai-row .ai-open{flex:1;display:grid;grid-template-columns:minmax(0,1fr);width:100%;min-width:0;text-align:left;gap:3px;align-items:start;padding:12px 11px 12px 0;height:auto}
.ai-row .ai-open:hover{background:none}
.ai-open :is(strong,span,code),.ai-compose code{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ai-open strong{font-weight:500;font-size:var(--aui-text-base);padding-right:22px}
.ai-open .ai-summary{color:var(--aui-muted);font-size:var(--aui-text-sm);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow-wrap:anywhere}
.ai-open small{font-size:var(--aui-text-xs);color:var(--aui-muted)}
.ai-open code,.ai-compose code{margin-left:auto;color:var(--aui-muted);font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums}
.ai-open .ai-steps{display:grid;gap:3px;margin-top:4px;padding-top:6px}
.ai-steps small{align-items:baseline;min-height:22px}
.ai-steps small:before{content:"";height:4px;width:4px;flex:none;align-self:center;border-radius:var(--aui-radius-round);background:currentColor;opacity:.5}
.ai-steps small:last-child,.ai-steps small:last-child span{color:var(--aui-ink)}
.ai-steps time{font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums;margin-left:auto;color:var(--aui-muted)}
.ai-row .ai-remove{position:absolute;top:6px;right:4px;padding:0 6px;color:var(--aui-muted)}
[data-list=true] .ai-board{grid-template-columns:minmax(0,1fr)}
[data-list=true] .ai-open{grid-template-columns:minmax(0,1fr) minmax(0,1.5fr) minmax(0,.75fr);min-height:46px;align-items:center;padding:6px 36px 6px 0;gap:12px}
[data-list=true] .ai-open strong{padding-right:0}
[data-list=true] .ai-open .ai-summary{display:block;white-space:nowrap}
[data-list=true] .ai-row .ai-remove{top:calc(50% - 17px)}
.ai-launch{width:min(100% - 32px,600px);margin:auto;min-height:0;overflow:auto}
.ai-compose{background:var(--aui-row-hover);margin:10px 0;border-radius:var(--aui-radius-lg);overflow:hidden;border:1px solid var(--aui-border)}
.ai-compose textarea,.ai-compose input{font:inherit;color:inherit;width:100%;padding:12px;border:0;background:none;min-width:0;resize:none}
.ai-compose input{padding:0;height:32px;font:var(--aui-text-xs) var(--font-mono)}
.ai-compose label{padding:0 12px;color:var(--aui-muted)}
.ai-compose footer{padding:6px 9px 6px 12px}
.ai-compose code{margin:0 auto 0 0}
@container(max-width:660px){
  .ai-content{padding-inline:var(--aui-inset)}
  [data-list=true] .ai-open{grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);row-gap:2px}
  [data-list=true] .ai-open>span{grid-row:2;grid-column:1/-1;min-height:20px}
  [data-list=true] .ai-open small{grid-row:1;grid-column:2}
}
@container(max-width:460px){.ai-filters{gap:6px}.ai-heading>h1{flex-basis:100%}.ai-heading>.ui-seg{order:0;margin-right:auto}}
@container(max-width:390px){.ai-content{padding-inline:12px}.ai-heading{gap:8px}.ai-heading .mw-primary{padding-inline:8px}}
`
