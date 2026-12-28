import {useState} from 'react'
import type {WorkflowRecord} from '../mygo'
import {useWorkflowApprovalRecords, WorkflowDecisions} from '../WorkflowControls'
import {InboxApprovals} from '../AgentPermissions'
import {errorText, type HerdrTerminal} from '../api'
import {isLiveTerminal} from '../agentLabels'
import {tr} from '../i18n'
import type {Board} from '../WalkLayer'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, type InboxRow} from '../inboxModel'
import {useExecution} from '../PersonalExecution'
import {activityTime} from '../HerdrActivity'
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
  onOpenUsage: () => void
  onOpenInboxDialog: () => void
}

const keyOf = (row: InboxRow) => inboxKey(row.terminal)
const lane = (row: InboxRow) => !isLiveTerminal(row.terminal) ? 2
  : row.status === 'blocked' || row.status === 'error' ? 0 : row.status === 'working' ? 1 : 2

export function AgentsWorkspace({board, agents, inbox, workflows, refreshWorkflows, initialKey = '', onOpenUsage, onOpenInboxDialog}: AgentsWorkspaceProps) {
  const [selected, setSelected] = useState(initialKey)
  const [external, setExternal] = useState(initialKey)
  useWorkflowApprovalRecords('menu', workflows)
  const [list, setList] = useState(true)
  const [machine, setMachine] = useState('')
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
  const row = inbox.rows.find(r => keyOf(r) === selected) ?? (opened && keyOf(opened.row) === selected ? opened.row : undefined)
  const names = new Set([...hosts.map(h => h.id), ...inbox.rows.map(r => r.terminal.machine || 'local')])
  const visible = inbox.rows.filter(r => {
    const t = r.terminal
    return !dismissed.has(keyOf(r)) && (!machine || (t.machine || 'local') === machine) &&
      (!search || [t.title, t.name, t.agent, t.program, t.address, t.cwd, r.message].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  })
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
  return <MachineWorkspace label={tr('Agent 收件箱')}>
    <style>{styles}</style>
    {issue && <p role="alert">{issue}</p>}
    {selected && <div className="ai-back"><button type="button" onClick={() => open()}><Glyph name="back"/>{tr('Agent 收件箱')}</button></div>}
    {selected === 'agent' || selected === 'terminal' ? <Launcher kind={selected} agents={agents} inbox={inbox} open={open} change={setSelected}/> :
      row ? <SessionInspector key={selected} row={row} initialTab={opened?.tab} board={board} agents={agents} onRefresh={refresh}
        onDismiss={() => {dismissed.dismiss(selected); open()}} onRemove={() => remove([row])}/> :
      <>
        <header className="ai-heading">
          <strong>{tr('Agent 收件箱')}</strong>
          <div className="ai-toggle">
            <button type="button" aria-pressed={!list} title={tr('看板')} aria-label={tr('看板')} onClick={() => setList(false)}><Glyph name="board"/><span>{tr('看板')}</span></button>
            <button type="button" aria-pressed={list} title={tr('列表')} aria-label={tr('列表')} onClick={() => setList(true)}><Glyph name="list"/><span>{tr('列表')}</span></button>
          </div>
          <button type="button" aria-label={tr('新建终端')} title={tr('新建终端')} onClick={() => launch('terminal')}><Glyph name="terminal"/><span>{tr('终端')}</span></button>
          <button type="button" className="mw-primary" aria-label={tr('新建 Agent')} title={tr('新建 Agent')} onClick={() => launch('agent')}><Glyph name="plus"/><span>Agent</span></button>
        </header>
        <div className="ai-filters">
          <select aria-label={tr('目标机器')} value={machine} onChange={e => {setMachine(e.target.value); setBatch(undefined)}}>
            <option value="">{tr('全部机器')}</option>
            {Array.from(names, id => <option key={id} value={id}>{id === 'local' ? tr('本机') : id}</option>)}
          </select>
          <input value={search} type="search" placeholder={tr('搜索会话')} aria-label={tr('搜索会话')} onChange={e => setSearch(e.target.value)}/>
          <button type="button" onClick={onOpenInboxDialog}>{tr('事件日志')}</button>
          <button type="button" onClick={onOpenUsage}>{tr('用量')}</button>
          {dismissed.count > 0 && <button type="button" onClick={dismissed.restoreAll}>{tr('恢复全部')}</button>}
          <button type="button" onClick={() => setBatch(batch ? undefined : new Set())}>{batch ? tr('取消') : tr('批量删除')}</button>
        </div>
        {batch && <div className="ai-filters">
          <button type="button" onClick={() => setBatch(new Set(visible.filter(r => lane(r) === 2 && !sessionOffline(r, hosts)).map(keyOf)))}>{tr('选已完成/空闲')}</button>
          <button type="button" disabled={!picked.length || busy} onClick={() => void remove(picked)}>{tr('删除所选 ({0})', picked.length)}</button>
        </div>}
        <WorkflowDecisions records={workflows} onSent={() => void refreshWorkflows()}/>
        <InboxApprovals rows={visible.filter(row => !sessionOffline(row, hosts) &&
          !workflows.some(r => r.status === 'blocked' && !r.finished_at && r.terminal === row.terminal.address))}
          refresh={refresh} disabled={inbox.query.isError || busy}/>
        <div className="ai-board" data-list={list}>
          {[tr('待处理'),tr('运行中'),tr('已完成')].map((name, index) => {
            const items = visible.filter(r => lane(r) === index)
            return <section className="ai-lane" key={name}>
              <header>{name}<span>{items.length}</span></header>
              {items.map((r, i) => {
                const key = keyOf(r)
                const t = r.terminal
                const status = sessionBadge(r)
                const offline = sessionOffline(r, hosts)
                const title = t.title || t.name || t.agent || t.program || t.address
                const summary = r.message || t.cwd || t.address
                return <div className="ai-row" key={key}>
                  {batch && <input type="checkbox" disabled={offline} aria-label={title} checked={batch.has(key)} onChange={() => {
                    const next = new Set(batch)
                    if (next.has(key)) next.delete(key)
                    else next.add(key)
                    setBatch(next)
                  }}/>}
                  <button type="button" className="ai-open" onClick={() => open(r)}>
                    <strong title={title}>{title}</strong>
                    <span title={summary}>{summary}</span>
                    <small><i className="mw-dot" data-tone={offline ? 'neutral' : status.tone}/>
                      {offline ? tr('离线') : status.label}<code>{[t.machine || tr('本机'), t.agent || t.program].filter(Boolean).join(' · ')}</code>
                    </small>
                    {index === 1 && !i && !list && !batch && !offline && <RunningSteps row={r}/>}
                  </button>
                  {!batch && <button type="button" className="ai-remove" disabled={busy || offline} onClick={() => void remove([r])}
                    title={isLiveTerminal(t) ? tr('结束终端') : tr('忽略')} aria-label={isLiveTerminal(t) ? tr('结束终端') : tr('忽略')}><Glyph name="close"/></button>}
                </div>
              })}
            </section>
          })}
        </div>
      </>}
  </MachineWorkspace>
}

function RunningSteps({row}: {row: InboxRow}) {
  const {data} = useExecution(row.terminal.address, {session: keyOf(row), live: true})
  if (!data || (data.created_ms && row.created_ms && data.created_ms !== row.created_ms) ||
    (data.pid && row.terminal.pid && row.terminal.pid !== data.pid)) return null
  const steps = [
    ...data.events.filter(e => e.kind !== 'tool').map(e => ({at: e.at, text: e.title})),
    ...(data.tools ?? []).map(t => ({at: t.started_ms, text: t.summary || t.name})),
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
      <div className="ai-toggle">
        <button type="button" disabled={busy} aria-pressed={agent} onClick={() => change('agent')}><Glyph name="chat"/>Agent</button>
        <button type="button" disabled={busy} aria-pressed={!agent} onClick={() => change('terminal')}><Glyph name="terminal"/>{tr('终端')}</button>
      </div>
      <div className="ai-compose">
        {agent && <textarea rows={3} value={tasks[host.id] || ''} placeholder={tr('描述任务，或直接打开 Agent')} aria-label={tr('输入消息')}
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
.ai-heading,.ai-filters,.ai-back,.ai-toggle,.ai-lane>header,.ai-row,.ai-open small,.ai-compose :is(footer,label){display:flex;align-items:center;gap:6px;min-width:0}
.ai-heading{padding:12px 16px 7px}
.ai-heading>strong{margin-right:auto;white-space:nowrap}
.ai-toggle{width:max-content;gap:2px;padding:3px;border-radius:var(--aui-radius-lg);background:var(--aui-subtle)}
.ai-toggle button{color:var(--aui-muted)}
.ai-toggle button[aria-pressed=true]{background:var(--aui-subtle);color:var(--aui-ink);box-shadow:var(--aui-shadow-card)}
.ai-filters{padding:4px 16px 10px;color:var(--aui-muted);flex-wrap:wrap}
.ai-filters :is(select,input){height:30px;max-width:160px;background:none;color:inherit;border:none;border-radius:var(--aui-radius);font:inherit;padding:0 6px;min-width:0}
.ai-filters input{flex:1;max-width:none;min-width:90px}
.ai-filters select:hover,.ai-filters input:focus{background:var(--aui-subtle)}
.ai-back{padding:5px 10px;color:var(--aui-muted)}
.ai-board{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:start;padding:0 8px 8px;gap:6px;overflow:auto}
.ai-lane{min-width:0;background:var(--aui-subtle);border-radius:var(--aui-radius-lg)}
.ai-lane>header{justify-content:space-between;padding:0 11px;height:34px;color:var(--aui-muted);font-weight:500}
.ai-row{position:relative;padding-left:11px;background:var(--aui-surface);border:1px solid var(--aui-border);border-radius:var(--aui-radius-lg)}
.ai-row+.ai-row{margin-top:4px}
.ai-row:hover,.ai-row:focus-within{background:var(--aui-subtle)}
.ai-row .ai-open{display:grid;grid-template-columns:minmax(0,1fr);width:100%;min-width:0;text-align:left;gap:3px;align-items:start;padding:5px 11px 5px 0;height:auto}
.ai-row .ai-open:hover{background:none}
.ai-open :is(strong,span,code),.ai-compose code{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.ai-open strong{font-weight:500;font-size:13px;padding-right:22px}
.ai-open span{color:var(--aui-muted);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow-wrap:anywhere}
.ai-open small{font-size:12px;color:var(--aui-muted)}
.ai-open code,.ai-compose code{margin-left:auto;color:var(--aui-muted);font:11.5px var(--aui-font-mono);font-variant-numeric:tabular-nums}
.ai-open .ai-steps{display:grid;gap:3px;border-top:1px solid var(--aui-border);margin-top:4px;padding-top:6px}
.ai-steps small{align-items:baseline;min-height:22px}
.ai-steps small:before{content:"";height:4px;width:4px;flex:none;align-self:center;border-radius:var(--aui-radius-round);background:currentColor;opacity:.5}
.ai-steps small:last-child,.ai-steps small:last-child span{color:var(--aui-ink)}
.ai-steps time{font:11.5px var(--aui-font-mono);font-variant-numeric:tabular-nums;margin-left:auto;color:var(--aui-muted)}
.ai-row .ai-remove{position:absolute;top:6px;right:4px;padding:0 6px;color:var(--aui-muted);opacity:0}
.ai-row:hover .ai-remove,.ai-row:focus-within .ai-remove{opacity:1}
.ai-board[data-list=true]{display:flex;flex-direction:column;align-items:stretch}
.ai-board[data-list=true] .ai-row{border:0;border-bottom:1px solid var(--aui-border);border-radius:0;margin:0}
.ai-board[data-list=true] .ai-open{grid-template-columns:1fr 1.5fr 1fr;height:34px;align-items:center;padding:0 34px 0 0}
.ai-board[data-list=true] .ai-open span{display:block;white-space:nowrap}
.ai-launch{width:min(100% - 32px,600px);margin:auto;min-height:0;overflow:auto}
.ai-compose{margin:10px 0;border-radius:var(--aui-radius-lg);overflow:hidden;border:1px solid var(--aui-border-strong);background:var(--aui-subtle)}
.ai-compose textarea,.ai-compose input{font:inherit;color:inherit;width:100%;padding:12px;border:0;background:none;min-width:0;resize:none}
.ai-compose input{padding:0;height:32px;font:11.5px var(--aui-font-mono)}
.ai-compose label{padding:0 12px;color:var(--aui-muted)}
.ai-compose footer{border-top:1px solid var(--aui-border);background:var(--aui-subtle);padding:6px 9px 6px 12px}
.ai-compose code{margin:0 auto 0 0}
@container(max-width:740px){.ai-board{display:flex;flex-direction:column;align-items:stretch}.ai-heading button>span,.ai-board[data-list=true] .ai-open span{display:none}.ai-board[data-list=true] .ai-open{grid-template-columns:1fr 1fr}.ai-heading button{padding:0 6px}.ai-heading,.ai-filters{padding-inline:8px}}
@container(max-width:390px){.ai-heading{gap:2px}.ai-board[data-list=true] .ai-open code{display:none}.ai-filters button{padding:0 5px}}
`
