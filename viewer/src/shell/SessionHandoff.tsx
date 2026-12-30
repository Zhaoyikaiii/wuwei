import {useEffect, useMemo, useRef, useState} from 'react'
import {copyText, editDocument, errorText, readVaultNote, type Engine} from '../api'
import {terminalName} from '../agentLabels'
import {groupLabel} from '../groupState'
import {tr} from '../i18n'
import type {useHerdrInbox} from '../Inbox'
import {inboxRows, type InboxRow} from '../inboxModel'
import {Icon} from '../Icon'
import {agentLaunch, cliNames, detectedCLI, modelsFor, useBotMachine} from '../machineBot'
import {useProjects} from '../ProjectControls'
import {Button, IconButton, PathLabel, SegmentedControl} from '../ui'
import type {AgentController} from '../useAgentCards'
import {useSessionDrafts} from '../WorkspaceDrafts'
import {agentKey, groupSession} from './agentFeed'
import {hostLabel, useMachineConfig} from './MachineBar'
import {sessionGroup, taskGroup, type ProjectSpace} from './ProjectSessions'
import {buildHandoffPrompt, formatAttemptRow, insertAttemptLedgerRow, nextAttemptTag, type HandoffMode} from './sessionHandoffModel'

const providers = Object.keys(cliNames) as Engine['provider'][]

export interface SessionHandoffProps {
  row: InboxRow
  space: ProjectSpace
  agents: AgentController
  inbox: ReturnType<typeof useHerdrInbox>
  pick: (key: string) => void
  onSelectRow?: (row: InboxRow) => void
  variant?: 'drawer' | 'sheet'
  currentModel?: string
  currentProvider?: string
  turn?: number
  onClose: () => void
}

export function SessionHandoff({
  row,
  space,
  agents,
  inbox,
  pick,
  onSelectRow,
  variant = 'drawer',
  currentModel,
  currentProvider,
  turn,
  onClose,
}: SessionHandoffProps) {
  const {walk} = space
  const {hosts} = useBotMachine()
  const config = useMachineConfig()
  const projects = useProjects()
  const drafts = useSessionDrafts()
  const t = row.terminal
  const availableHosts = useMemo(() => {
    const map = new Map(hosts.map(item => [item.id, item]))
    for (const device of agents.herdr?.machines ?? []) {
      const id = device.local ? 'local' : device.name
      if (!id || device.collect_only || map.has(id)) continue
      map.set(id, {id, online: device.state === 'connected', device})
    }
    if (t.machine && !map.has(t.machine)) {
      map.set(t.machine, {id: t.machine, online: false})
    }
    return Array.from(map.values())
  }, [hosts, agents.herdr?.machines, t.machine])
  const initialMachine = t.machine || 'local'
  const initialEngine = modelsFor(config.data?.config, initialMachine).agent
  const [mode, setMode] = useState<HandoffMode>('continue')
  const [targetMachine, setTargetMachine] = useState(initialMachine)
  const [provider, setProvider] = useState<Engine['provider']>(() => {
    const raw = (currentProvider || t.agent || '').toLowerCase()
    const match = providers.find(item => item === raw)
    if (match) return providers.find(item => item !== match) ?? match
    return initialEngine.provider
  })
  const [model, setModel] = useState('')
  const [baseRef, setBaseRef] = useState('HEAD')
  const [workDir, setWorkDir] = useState('')
  const [mustKeep, setMustKeep] = useState('')
  const [failureDelta, setFailureDelta] = useState('')
  const [busy, setBusy] = useState(false)
  const [savingLedger, setSavingLedger] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(copyTimer.current)
    }
  }, [])

  const targetHost = availableHosts.find(h => h.id === targetMachine) ?? {id: targetMachine, online: false}
  const installed = detectedCLI(targetHost, config.data, provider)
  const sourceName = terminalName(t)
  const sourceMachine = t.machine && t.machine !== 'local' ? t.machine : tr('本机')
  const sourceEngine = [currentProvider || t.agent || 'Agent', currentModel].filter(Boolean).join(' / ')
  const group = sessionGroup(row, walk)
  const taskPath = projects?.taskPaths?.get(row)
  const taskTarget = group ?? (taskPath ? taskGroup(walk, taskPath) ?? walk.group : undefined)
  const effectiveCwd = (mode === 'clean_retry' && workDir.trim()) || t.cwd || ''
  const attempt = nextAttemptTag(turn)

  const prompt = useMemo(() => buildHandoffPrompt({
    mode,
    sourceName,
    sourceProvider: currentProvider || t.agent || 'Agent',
    sourceModel: currentModel,
    targetProvider: provider,
    targetModel: model.trim() || undefined,
    taskPath,
    groupName: group ? groupLabel(group) : undefined,
    cwd: effectiveCwd || undefined,
    baseRef: mode === 'clean_retry' ? baseRef.trim() || 'HEAD' : undefined,
    mustKeep: mustKeep.trim() || undefined,
    failureDelta: failureDelta.trim() || undefined,
  }), [mode, sourceName, currentProvider, t.agent, currentModel, provider, model, taskPath, group, effectiveCwd, baseRef, mustKeep, failureDelta])

  const attemptInput = useMemo(() => ({
    attempt,
    provider,
    model: model.trim() || undefined,
    target: mode === 'clean_retry' ? (workDir.trim() || baseRef.trim() || 'HEAD') : (effectiveCwd || targetMachine),
    mode,
    verdict: 'pending' as const,
    note: failureDelta.trim() || tr('由 {0} 交接', sourceName),
  }), [attempt, provider, model, mode, workDir, baseRef, effectiveCwd, targetMachine, failureDelta, sourceName])

  const ledgerRow = useMemo(() => formatAttemptRow(attemptInput), [attemptInput])

  async function launchHandoff() {
    if (busy || !targetHost.online) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const at = Date.now()
      const created = await agents.spawnTerminal({
        machine: targetMachine === 'local' ? undefined : targetMachine,
        cwd: effectiveCwd || undefined,
        ...agentLaunch({provider, model: model.trim()}, prompt),
      })
      if (group && created.address) {
        try { await agents.bindTerminal(created.address, group.id) }
        catch { /* Keep the launched session reachable even if group binding lags. */ }
      }
      const fresh = await inbox.query.refetch({throwOnError: true})
      const item = groupSession(fresh.data ?? [], created)
      if (!item) throw new Error(tr('已创建会话，正在等待机器回报。'))
      const nextKey = agentKey(walk.root, item)
      drafts(nextKey).update({sent: [{id: 'handoff', at, text: prompt, pending: false}]})
      if (mounted.current) {
        if (onSelectRow) onSelectRow(inboxRows([item], walk.group.id, [])[0])
        else pick(nextKey)
        onClose()
      }
    } catch (err) {
      if (mounted.current) setError(errorText(err))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function handleCopyLedger() {
    setError('')
    setNotice('')
    try {
      await copyText(ledgerRow)
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => {
        if (mounted.current) setCopied(false)
      }, 2000)
    } catch (err) {
      setError(errorText(err))
    }
  }

  async function handleWriteLedger() {
    if (!taskPath || savingLedger) return
    setSavingLedger(true)
    setError('')
    setNotice('')
    try {
      const doc = await readVaultNote(walk.root, taskPath)
      const nextContent = insertAttemptLedgerRow(doc.content, attemptInput)
      await editDocument(walk.root, {path: taskPath, content: nextContent, expected_hash: doc.content_hash})
      if (mounted.current) setNotice(tr('已写入任务账本'))
    } catch (err) {
      if (mounted.current) setError(errorText(err))
    } finally {
      if (mounted.current) setSavingLedger(false)
    }
  }

  return <aside className="sh-drawer" data-variant={variant} aria-label={tr('换模型接力')}>
    <style href="session-handoff" precedence="default">{styles}</style>
    <div className="sh-head">
      <h2>{tr('换模型接力')}</h2>
      <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={onClose}/>
    </div>
    <dl className="sh-context">
      <div>
        <dt>{tr('来源')}</dt>
        <dd><code className="ui-meta" title={sourceEngine}>{sourceEngine}</code></dd>
      </div>
      <div>
        <dt>{tr('机器')}</dt>
        <dd><code className="ui-meta">{sourceMachine}</code></dd>
      </div>
      {t.cwd && <div>
        <dt>{tr('目录')}</dt>
        <dd><PathLabel path={t.cwd}/></dd>
      </div>}
      {taskPath && taskTarget && <div>
        <dt>{tr('任务')}</dt>
        <dd>
          <button type="button" className="sh-link" onClick={() => space.enter(taskTarget.id, taskPath)}>
            <PathLabel path={taskPath}/>
          </button>
        </dd>
      </div>}
    </dl>
    <form className="sh-form" onSubmit={e => {e.preventDefault(); void launchHandoff()}}>
      <div className="sh-mode">
        <span className="sh-label">{tr('交接方式')}</span>
        <SegmentedControl aria-label={tr('交接方式')} selected={mode} disabled={busy}
          onSelect={value => setMode(value as HandoffMode)}
          items={[
            {id: 'continue', label: tr('接力跟进')},
            {id: 'clean_retry', label: tr('基线重跑')},
          ]}/>
      </div>
      <div className="sh-pair">
        <label className="sh-field">
          <span>{tr('目标机器')}</span>
          <select className="ui-meta" value={targetMachine} disabled={busy} onChange={e => setTargetMachine(e.target.value)}>
            {availableHosts.map(item => <option key={item.id} value={item.id}>
              {hostLabel(item)}{!item.online ? ` (${tr('离线')})` : ''}
            </option>)}
          </select>
        </label>
        <label className="sh-field">
          <span>{tr('目标 CLI')}</span>
          <select className="ui-meta" value={provider} disabled={busy} onChange={e => setProvider(e.target.value as Engine['provider'])}>
            {providers.map(item => <option key={item} value={item}>{cliNames[item]}</option>)}
          </select>
        </label>
      </div>
      {installed === false && <p className="sh-warn" role="status">{tr('未检测到 {0} CLI', cliNames[provider])}</p>}
      <label className="sh-field">
        <span>{tr('目标模型')}</span>
        <input className="ui-meta" value={model} disabled={busy} spellCheck={false}
          placeholder={tr('留空用默认模型')} onChange={e => setModel(e.target.value)}/>
      </label>
      {mode === 'clean_retry' && <div className="sh-pair">
        <label className="sh-field">
          <span>{tr('基准位置')}</span>
          <input className="ui-meta" value={baseRef} disabled={busy} spellCheck={false}
            placeholder={tr('HEAD 或分支名')} onChange={e => setBaseRef(e.target.value)}/>
        </label>
        <label className="sh-field">
          <span>{tr('工作目录')}</span>
          <input className="ui-meta" value={workDir} disabled={busy} spellCheck={false}
            placeholder={tr('留空沿用当前目录')} onChange={e => setWorkDir(e.target.value)}/>
        </label>
      </div>}
      <label className="sh-field">
        <span>{tr('必须保留')}</span>
        <textarea rows={2} value={mustKeep} disabled={busy} placeholder={tr('输入需保留项')}
          onChange={e => setMustKeep(e.target.value)}/>
      </label>
      <label className="sh-field">
        <span>{tr('差距与要求')}</span>
        <textarea rows={3} value={failureDelta} disabled={busy} placeholder={tr('输入差距与要求')}
          onChange={e => setFailureDelta(e.target.value)}/>
      </label>
      {error && <p className="sh-error" role="alert">{error}</p>}
      {notice && <p className="sh-notice" role="status">{notice}</p>}
      <div className="sh-actions">
        <Button type="submit" variant="accent" disabled={busy || !targetHost.online}>
          {busy ? tr('启动中…') : tr('启动新模型会话')}
        </Button>
        {taskPath && <Button type="button" disabled={savingLedger} onClick={() => void handleWriteLedger()}>
          {savingLedger ? tr('写入中…') : tr('写入任务账本')}
        </Button>}
        <Button type="button" onClick={() => void handleCopyLedger()}>
          {copied ? tr('已复制轮次行') : tr('复制轮次行')}
        </Button>
      </div>
    </form>
  </aside>
}

const styles = `
.sh-drawer {
  width: clamp(304px, 31cqi, 376px);
  flex: none;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px 18px 20px;
  background: var(--ui-sh-surface);
  border-inline-start: 1px solid var(--aui-border);
  overflow: auto;
  overscroll-behavior: contain;
}
.sh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sh-head h2 {
  margin: 0;
  font-size: var(--aui-text-base);
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--aui-ink);
}
.sh-context {
  margin: 0;
  display: grid;
  gap: 6px;
  font-size: var(--aui-text-xs);
}
.sh-context > div {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
}
.sh-context dt {
  color: var(--aui-muted);
}
.sh-context dd {
  margin: 0;
  min-width: 0;
  color: var(--aui-ink);
}
.sh-context code {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sh-link {
  display: block;
  width: 100%;
  max-width: 100%;
  padding: 2px 4px;
  margin-inline-start: -4px;
  border-radius: var(--aui-radius-sm);
  color: var(--aui-ink);
  text-align: left;
}
.sh-link:hover {
  background: var(--aui-row-hover);
}
.sh-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.sh-mode, .sh-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.sh-label, .sh-field > span {
  font-size: var(--aui-text-xs);
  font-weight: 500;
  color: var(--aui-muted);
}
.sh-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.sh-field :is(input, select, textarea) {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--aui-border);
  border-radius: var(--aui-radius-sm);
  background: var(--aui-surface);
  color: var(--aui-ink);
  padding: 6px 8px;
  font-size: var(--aui-text-sm);
  transition: border-color var(--aui-dur-fast) var(--aui-ease);
}
.sh-field :is(input, select) {
  height: 32px;
  font-size: var(--aui-text-xs);
}
.sh-field textarea {
  resize: vertical;
  line-height: 1.5;
  font-family: var(--aui-font);
}
.sh-field :is(input, select, textarea):focus-visible {
  outline: none;
  border-color: var(--aui-border-strong);
}
.sh-warn {
  margin: 0;
  font-size: var(--aui-text-xs);
  color: var(--ui-al-amber-ink);
}
.sh-error {
  margin: 0;
  font-size: var(--aui-text-xs);
  color: var(--aui-danger);
  overflow-wrap: anywhere;
}
.sh-drawer[data-variant=sheet] {
  width: 100%;
  flex: 1;
  border-inline-start: 0;
  background: var(--aui-surface);
  padding: 16px;
}
.sh-drawer[data-variant=sheet] .sh-head {
  display: none;
}
.sh-drawer[data-variant=sheet] .sh-field :is(input, select) {
  min-height: 40px;
  font-size: var(--aui-text-sm);
}
.sh-drawer[data-variant=sheet] .sh-actions button {
  min-height: 40px;
}
.sh-notice {
  margin: 0;
  font-size: var(--aui-text-xs);
  color: var(--aui-success);
}
.sh-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
.sh-actions button:first-child {
  flex: 1 1 auto;
}
@media (prefers-reduced-motion: reduce) {
  .sh-field :is(input, select, textarea) { transition: none; }
}
`
