import {useEffect, useMemo, useRef, useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {agentApi, copyText, createDocument, editDocument, errorText, getPersonalExecution, inboxSnapshot, queryVault, readStorage, readVaultNote, type Engine, type HerdrTerminal} from '../api'
import {isLiveTerminal, terminalName} from '../agentLabels'
import {groupLabel} from '../groupState'
import {tr} from '../i18n'
import type {useHerdrInbox} from '../Inbox'
import {inboxRows, type InboxRow} from '../inboxModel'
import {Icon} from '../Icon'
import {agentLaunch, cliNames, cliProviders, detectedCLI, modelsFor, useBotMachine} from '../machineBot'
import {useSessionApproval} from '../useSessionApproval'
import {sessionState} from '../PersonalSessions'
import {useProjects} from '../ProjectControls'
import {Button, IconButton, PathLabel, SegmentedControl} from '../ui'
import {ModelPopover, useModelDisplayName, useWarmAgentModels} from '../ModelPopover'
import type {AgentController} from '../useAgentCards'
import {useSessionDrafts} from '../WorkspaceDrafts'
import {isShellSession} from '../workspaceTerminal'
import {agentKey, groupSession} from './agentFeed'
import {hostLabel, useMachineConfig} from './MachineBar'
import {sessionGroup, taskGroup, type ProjectSpace} from './ProjectSessions'
import {
  appendHandoffTimeline,
  buildHandoffPrompt,
  createHandoffNoteContent,
  formatAttemptRow,
  HANDOFF_SUMMARY_REQUEST,
  handoffNotePath,
  insertAttemptLedgerRow,
  latestAssistantOutput,
  nextAttemptTag,
  parseHandoffTimeline,
  truncatedSummary,
  type HandoffMode,
} from './sessionHandoffModel'

// Only keep paths. agentKey scopes them to the vault, machine and terminal instance.
const recordKey = 'wuwei.handoff.paths.v1'
const recordPaths = () => readStorage<Record<string, string>>(recordKey, {})
function rememberPath(key: string, path: string) {
  const paths = recordPaths()
  delete paths[key]
  paths[key] = path
  try { localStorage.setItem(recordKey, JSON.stringify(Object.fromEntries(Object.entries(paths).slice(-100)))) }
  catch { /* The note is already saved even if this browser blocks storage. */ }
}

type LaunchedSession = {terminal: HerdrTerminal; at: number; prompt: string; notePath: string}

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
  const cache = useQueryClient()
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
    const match = cliProviders.find(item => item === raw)
    if (match) return cliProviders.find(item => item !== match) ?? match
    return initialEngine.provider
  })
  const [model, setModel] = useState('')
  const [baseRef, setBaseRef] = useState('HEAD')
  const [workDir, setWorkDir] = useState('')
  const [mustKeep, setMustKeep] = useState('')
  const [failureDelta, setFailureDelta] = useState('')
  const [progressSummary, setProgressSummary] = useState('')
  const [busy, setBusy] = useState(false)
  const [launched, setLaunched] = useState<LaunchedSession>()
  const [summarizing, setSummarizing] = useState(false)
  const [summaryElapsed, setSummaryElapsed] = useState(0)
  const [savingLedger, setSavingLedger] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mounted = useRef(true)
  const cancelSummary = useRef(false)
  const skipWait = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      cancelSummary.current = true
      clearTimeout(copyTimer.current)
    }
  }, [])

  const targetHost = availableHosts.find(h => h.id === targetMachine) ?? {id: targetMachine, online: false}
  useWarmAgentModels(targetHost.online)
  const modelLabel = useModelDisplayName(provider, model, targetMachine)
  const sourceHost = availableHosts.find(h => h.id === initialMachine)
  const sourceSnapshot = useMemo(() => inboxSnapshot(row), [row])
  const canAskSource = isLiveTerminal(t) && row.exit_code == null && !isShellSession(t) &&
    !!sourceSnapshot && (sourceHost ? sourceHost.online : row.machine_state !== 'disconnected')
  const installed = detectedCLI(targetHost, config.data, provider)
  const approval = useSessionApproval({provider, machine: targetHost.device, className: 'sh-field',
    scope: [targetMachine, walk.root, t.address], disabled: busy || summarizing})
  const sourceName = terminalName(t)
  const sourceMachine = t.machine && t.machine !== 'local' ? t.machine : tr('本机')
  const sourceEngine = [currentProvider || t.agent || 'Agent', currentModel].filter(Boolean).join(' / ')
  const group = sessionGroup(row, walk)
  const sourceKey = agentKey(walk.root, row)
  const taskPath = projects?.taskPaths?.get(row)
  const [recordPath, setRecordPath] = useState(() => {
    const path = row.created_ms && recordPaths()?.[sourceKey]
    return typeof path === 'string' ? path : taskPath || ''
  })
  const [recordSearch, setRecordSearch] = useState('')
  const [recordPickerOpen, setRecordPickerOpen] = useState(false)
  const [autoRecord, setAutoRecord] = useState(true)
  const [autoSummarize, setAutoSummarize] = useState(true)
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => {
    if (taskPath && !recordPath) setRecordPath(taskPath)
  }, [taskPath, recordPath])
  const defaultNotePath = useMemo(() => handoffNotePath(sourceName, new Date(), row.created_ms), [sourceName, row.created_ms])
  const effectiveNotePath = recordPath.trim()
  const targetNotePath = walk.root && autoRecord ? (effectiveNotePath || defaultNotePath) : ''
  const taskTarget = group ?? (effectiveNotePath ? taskGroup(walk, effectiveNotePath) ?? walk.group : walk.group)
  const effectiveCwd = (mode === 'clean_retry' && workDir.trim()) || t.cwd || ''
  const cwdLeaf = t.cwd ? (t.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || t.cwd) : ''

  const timelineQuery = useQuery({
    queryKey: ['handoff-timeline', walk.root, effectiveNotePath],
    enabled: !!walk.root && !!effectiveNotePath,
    retry: false,
    staleTime: 10_000,
    queryFn: async ({signal}) => (await readVaultNote(walk.root, effectiveNotePath, signal)).content,
  })
  const timelineEntries = useMemo(
    () => parseHandoffTimeline(timelineQuery.data ?? ''),
    [timelineQuery.data],
  )
  const vaultMatches = useQuery({
    queryKey: ['handoff-vault-notes', walk.root, recordSearch.trim()],
    enabled: !!walk.root && recordPickerOpen,
    retry: false,
    queryFn: ({signal}) => queryVault(walk.root, {q: recordSearch.trim() || undefined, limit: 8}, signal),
  })
  const noteChoices = useMemo(() => {
    const out: {path: string; title: string}[] = []
    const seen = new Set<string>()
    const add = (path?: string, title?: string) => {
      if (!path || seen.has(path)) return
      seen.add(path)
      out.push({path, title: title || path.split('/').at(-1) || path})
    }
    if (taskPath) add(taskPath, projects?.taskTitle?.(taskPath))
    for (const item of vaultMatches.data?.items ?? []) add(item.path, item.title)
    return out
  }, [taskPath, projects, vaultMatches.data?.items])

  const buildPrompt = (summaryText = progressSummary, notePath = effectiveNotePath) => buildHandoffPrompt({
    mode,
    sourceName,
    sourceProvider: currentProvider || t.agent || 'Agent',
    sourceModel: currentModel,
    targetProvider: provider,
    targetModel: model.trim() || undefined,
    taskPath: notePath || undefined,
    groupName: group ? groupLabel(group) : undefined,
    cwd: effectiveCwd || undefined,
    baseRef: mode === 'clean_retry' ? baseRef.trim() || 'HEAD' : undefined,
    mustKeep: mustKeep.trim() || undefined,
    failureDelta: failureDelta.trim() || undefined,
    progressSummary: summaryText.trim() || undefined,
  })

  const attemptInput = useMemo(() => ({
    provider,
    model: model.trim() || undefined,
    target: mode === 'clean_retry' ? (workDir.trim() || baseRef.trim() || 'HEAD') : (effectiveCwd || targetMachine),
    mode,
    verdict: 'pending' as const,
    note: failureDelta.trim() || tr('由 {0} 交接', sourceName),
  }), [provider, model, mode, workDir, baseRef, effectiveCwd, targetMachine, failureDelta, sourceName])

  async function recordTimelineInVault(notePath: string, summaryText: string, targetAddress?: string) {
    // Re-read before assigning a number. A second client may have appended a hop since preview.
    const doc = effectiveNotePath ? await readVaultNote(walk.root, notePath) : undefined
    const base = doc?.content ?? createHandoffNoteContent(sourceName, effectiveCwd || undefined)
    const attempt = nextAttemptTag(base)
    const targetEngine = [provider, model.trim()].filter(Boolean).join(' / ')
    const timelineInput = {
      at: Date.now(),
      attempt,
      fromEngine: sourceEngine,
      toEngine: targetEngine || provider,
      mode,
      sourceAddress: t.address,
      targetAddress,
      cwd: effectiveCwd || undefined,
      mustKeep: mustKeep.trim() || undefined,
      failureDelta: failureDelta.trim() || undefined,
      summary: summaryText.trim() || undefined,
    }
    const content = appendHandoffTimeline(insertAttemptLedgerRow(base, {...attemptInput, attempt}), timelineInput)
    if (doc) {
      const saved = await editDocument(walk.root, {path: notePath, content, expected_hash: doc.content_hash})
      if (saved.conflict) throw Error(tr('文件已变化，请重新读取'))
    } else {
      await createDocument(walk.root, {path: notePath, content})
    }
    cache.setQueryData(['handoff-timeline', walk.root, notePath], content)
    if (row.created_ms) rememberPath(sourceKey, notePath)
  }

  async function openSession({terminal, notePath, at, prompt}: LaunchedSession) {
    const fresh = await inbox.query.refetch({throwOnError: true})
    const item = groupSession(fresh.data ?? [], terminal)
    if (!item) throw new Error(tr('已创建会话，正在等待机器回报。'))
    const nextKey = agentKey(walk.root, item)
    if (notePath && item.created_ms) rememberPath(nextKey, notePath)
    drafts(nextKey).update({sent: [{id: 'handoff', at, text: prompt, pending: false}]})
    if (!mounted.current) return
    if (onSelectRow) onSelectRow(inboxRows([item], walk.group.id, [])[0])
    else pick(nextKey)
    onClose()
  }

  async function launchHandoff(summaryOverride?: string) {
    if (busy || savingLedger || !targetHost.online && !launched) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (launched) return await openSession(launched)
      const finalSummary = summaryOverride ?? progressSummary
      const notePath = targetNotePath
      const prompt = buildPrompt(finalSummary, notePath)
      const at = Date.now()
      let created = await agents.spawnTerminal({
        machine: targetMachine === 'local' ? undefined : targetMachine,
        cwd: effectiveCwd || undefined,
        ...agentLaunch({provider, model: model.trim()}, prompt, approval.mode),
      })
      if (group && created.address && group.id !== created.group_id) {
        try { created = await agents.bindTerminal(created.address, group.id) }
        catch (err) {
          setLaunched({terminal: created, at, prompt, notePath: ''})
          throw Error(tr('新会话已启动，关联工作组失败。{0}', errorText(err)), {cause: err})
        }
      }
      if (notePath) {
        try {
          await recordTimelineInVault(notePath, finalSummary, created.address)
        } catch (err) {
          setLaunched({terminal: created, at, prompt, notePath: effectiveNotePath})
          throw Error(tr('新会话已启动，时间线未写入。{0}', errorText(err)), {cause: err})
        }
      }
      const session = {terminal: created, at, prompt, notePath}
      setLaunched(session)
      await openSession(session)
    } catch (err) {
      if (mounted.current) setError(errorText(err))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function requestAgentSummary(autoLaunch: boolean) {
    if (!sourceSnapshot || busy || summarizing) return
    if (autoLaunch && !targetHost.online) return
    cancelSummary.current = false
    skipWait.current = false
    setSummarizing(true)
    setSummaryElapsed(0)
    setError('')
    setNotice('')
    const started = Date.now()
    const ticker = window.setInterval(() => {
      if (mounted.current) setSummaryElapsed(Math.max(1, Math.round((Date.now() - started) / 1000)))
    }, 1000)
    try {
      const readSource = async () => {
        const data = await getPersonalExecution(t.address, undefined, true)
        if (data.agent.id !== t.address || data.created_ms !== row.created_ms ||
            data.pid !== t.pid || (t.machine && t.machine !== 'local' && data.agent.machine !== t.machine)) {
          throw Error(tr('终端已变化，请刷新后重试'))
        }
        return data
      }
      const baseline = await readSource()
      if (!mounted.current || cancelSummary.current) return
      const prev = latestAssistantOutput(baseline)
      const prevTurn = baseline.turn ?? turn ?? 0

      const res = await agentApi.sendInboxInput(sourceSnapshot, {text: HANDOFF_SUMMARY_REQUEST})
      if (!res?.ok) throw new Error(tr('发送失败，请重试。'))

      let captured = ''
      const deadline = started + 90_000
      while (Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 1800))
        if (!mounted.current || cancelSummary.current) return
        if (skipWait.current) break
        const exec = await readSource()
        if (!mounted.current || cancelSummary.current) return
        const tone = sessionState(exec.agent.state).tone
        if (tone !== 'idle' && tone !== 'done') continue
        // A turn change can arrive before its transcript. Never launch with a progress update.
        const latest = latestAssistantOutput(exec)
        if (!latest || prev && (latest.at < prev.at || latest.at === prev.at && latest.text === prev.text)) continue
        if (exec.turn != null && exec.turn < prevTurn) continue
        captured = latest.text
        break
      }
      if (!mounted.current || cancelSummary.current) return
      if (skipWait.current) {
        setSummarizing(false)
        await launchHandoff(captured || progressSummary)
        return
      }
      if (captured) {
        setProgressSummary(captured)
        if (truncatedSummary(captured)) {
          setMoreOpen(true)
          setError(tr('来源摘要已截断，请补充缺失内容或重新总结。'))
          return
        }
        if (autoLaunch) {
          setSummarizing(false)
          await launchHandoff(captured)
          return
        }
        setNotice(tr('已获取当前进度摘要，确认后可启动新会话'))
      } else {
        setAutoSummarize(false)
        setMoreOpen(true)
        setNotice(tr('等待摘要超时，可直接启动新会话或手动补充进度'))
      }
    } catch (err) {
      if (mounted.current) setError(errorText(err))
    } finally {
      window.clearInterval(ticker)
      if (mounted.current) setSummarizing(false)
    }
  }

  async function handleCopyLedger() {
    setError('')
    setNotice('')
    try {
      await copyText(formatAttemptRow({...attemptInput, attempt: nextAttemptTag(timelineQuery.data ?? '')}))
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
    const notePath = effectiveNotePath || defaultNotePath
    if (!walk.root || !notePath || savingLedger) return
    setSavingLedger(true)
    setError('')
    setNotice('')
    try {
      await recordTimelineInVault(notePath, progressSummary)
      if (!effectiveNotePath) setRecordPath(notePath)
      if (mounted.current) setNotice(tr('已写入任务账本'))
    } catch (err) {
      if (mounted.current) setError(errorText(err))
    } finally {
      if (mounted.current) setSavingLedger(false)
    }
  }

  function handleSubmit() {
    if (!launched && canAskSource && autoSummarize && !progressSummary.trim()) {
      void requestAgentSummary(true)
    } else {
      void launchHandoff()
    }
  }

  return <aside className="sh-drawer" data-variant={variant} aria-label={tr('换模型接力')}>
    <style href="session-handoff" precedence="default">{styles}</style>
    <div className="sh-head">
      <h2>{tr('换模型接力')}</h2>
      <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={onClose}/>
    </div>
    <div className="sh-source-bar ui-meta" title={[sourceEngine, sourceMachine, t.cwd].filter(Boolean).join(' · ')}>
      <span>{sourceEngine}</span>
      <span>·</span>
      <span>{sourceMachine}</span>
      {cwdLeaf && <><span>·</span><span>{cwdLeaf}</span></>}
    </div>
    <form className="sh-form" onSubmit={e => { e.preventDefault(); handleSubmit() }}>
      {!launched && <><div className="sh-mode">
        <SegmentedControl aria-label={tr('交接方式')} selected={mode} disabled={busy || summarizing}
          onSelect={value => {
            const next = value as HandoffMode
            setMode(next)
            if (next === 'clean_retry') {
              setAutoSummarize(false)
              setMoreOpen(true)
            } else {
              setAutoSummarize(true)
            }
          }}
          items={[
            {id: 'continue', label: tr('接力跟进')},
            {id: 'clean_retry', label: tr('基线重跑')},
          ]}/>
      </div>
      <div className="sh-pair">
        <label className="sh-field">
          <span>{tr('目标机器')}</span>
          <select className="ui-meta" value={targetMachine} disabled={busy || summarizing} onChange={e => setTargetMachine(e.target.value)}>
            {availableHosts.map(item => <option key={item.id} value={item.id}>
              {hostLabel(item)}{!item.online ? ` (${tr('离线')})` : ''}
            </option>)}
          </select>
        </label>
        <div className="sh-field">
          <span>{tr('目标 Agent')}</span>
          <ModelPopover
            label={tr('选择 Agent 与模型')}
            agent={provider}
            model={model}
            agents={cliProviders.map(item => ({
              id: item,
              label: item,
              installed: detectedCLI(targetHost, config.data, item),
            }))}
            machine={targetMachine}
            machineLabel={hostLabel(targetHost)}
            trigger={{
              className: 'agent-model-button sh-model-trigger',
              'aria-label': tr('选择 Agent'),
              disabled: busy || summarizing,
              children: <>
                <span>{cliNames[provider]}{modelLabel ? ' · ' + modelLabel : ''}</span>
                <Icon name="down"/>
              </>,
            }}
            onSelect={(nextProvider, nextModel) => {
              setProvider(nextProvider as Engine['provider'])
              setModel(nextModel)
            }}
          />
        </div>
      </div>
      {approval.picker}
      {installed === false && <p className="sh-warn" role="status">{tr('未检测到 {0} CLI', cliNames[provider])}</p>}

      <div className="sh-auto-box">
        {canAskSource && <label className="sh-check">
          <input type="checkbox" checked={autoSummarize} disabled={busy || summarizing}
            onChange={e => setAutoSummarize(e.target.checked)}/>
          <span>{tr('先让当前 Agent 总结进度')}</span>
        </label>}
        {walk.root && <div className="sh-auto-vault">
          <label className="sh-check">
            <input type="checkbox" checked={autoRecord} disabled={busy || summarizing}
              onChange={e => setAutoRecord(e.target.checked)}/>
            <span>{tr('自动记录到知识库时间线')}</span>
          </label>
          {autoRecord && <div className="sh-note-chip">
            {effectiveNotePath && taskTarget ? <button type="button" className="sh-link ui-meta"
              onClick={() => space.enter(taskTarget.id, effectiveNotePath)}>
              <PathLabel path={effectiveNotePath}/>
            </button> : <span className="sh-note-auto ui-meta"><PathLabel path={defaultNotePath}/></span>}
            <button type="button" className="sh-inline-btn" disabled={busy || summarizing}
              aria-expanded={recordPickerOpen} onClick={() => setRecordPickerOpen(v => !v)}>
              {tr('更换')}
            </button>
          </div>}
          {autoRecord && recordPickerOpen && <div className="sh-note-picker">
            <input type="search" value={recordSearch} placeholder={tr('搜索知识库笔记')} aria-label={tr('搜索知识库笔记')}
              onChange={e => setRecordSearch(e.target.value)}/>
            {noteChoices.length > 0 && <ul className="sh-note-list">
              {noteChoices.map(choice => <li key={choice.path}>
                <button type="button" onClick={() => {
                  setRecordPath(choice.path)
                  setRecordPickerOpen(false)
                }}>
                  <span>{choice.title}</span>
                  <PathLabel path={choice.path}/>
                </button>
              </li>)}
            </ul>}
          </div>}
        </div>}
      </div></>}

      {summarizing && <div className="sh-wait" role="status">
        <span>{tr('正在让当前 Agent 输出进度… {0}s', summaryElapsed)}</span>
        <div className="sh-wait-actions">
          {targetHost.online && <button type="button" className="sh-inline-btn"
            onClick={() => { skipWait.current = true }}>{tr('跳过并直接交接')}</button>}
          <button type="button" className="sh-inline-btn"
            onClick={() => { cancelSummary.current = true }}>{tr('取消')}</button>
        </div>
      </div>}

      {error && <p className="sh-error" role="alert">{error}</p>}
      {notice && <p className="sh-notice" role="status">{notice}</p>}

      <div className="sh-actions">
        <Button type="submit" variant="accent" disabled={busy || savingLedger || summarizing || (!launched && !targetHost.online)}>
          {launched ? tr('打开新会话') : summarizing ? tr('总结进度中…') : busy ? tr('启动中…') : tr('一键交接')}
        </Button>
      </div>

      {!launched && <details className="sh-more" open={moreOpen} onToggle={e => setMoreOpen(e.currentTarget.open)}>
        <summary>{tr('更多选项')}</summary>
        <div className="sh-more-body">
          <label className="sh-field">
            <span>{tr('目标模型')}</span>
            <input className="ui-meta" value={model} disabled={busy || summarizing} spellCheck={false}
              placeholder={tr('留空用默认模型')} onChange={e => setModel(e.target.value)}/>
          </label>
          {mode === 'clean_retry' && <div className="sh-pair">
            <label className="sh-field">
              <span>{tr('基准位置')}</span>
              <input className="ui-meta" value={baseRef} disabled={busy || summarizing} spellCheck={false}
                placeholder={tr('HEAD 或分支名')} onChange={e => setBaseRef(e.target.value)}/>
            </label>
            <label className="sh-field">
              <span>{tr('工作目录')}</span>
              <input className="ui-meta" value={workDir} disabled={busy || summarizing} spellCheck={false}
                placeholder={tr('留空沿用当前目录')} onChange={e => setWorkDir(e.target.value)}/>
            </label>
          </div>}
          <label className="sh-field">
            <span className="sh-field-head">
              <span>{tr('交接进度摘要')}</span>
              {canAskSource && <button type="button" className="sh-inline-btn" disabled={busy || summarizing}
                onClick={() => void requestAgentSummary(false)}>{tr('让当前 Agent 总结')}</button>}
            </span>
            <textarea rows={3} value={progressSummary} disabled={busy || summarizing} placeholder={tr('留空或让 Agent 总结')}
              onChange={e => setProgressSummary(e.target.value)}/>
          </label>
          <label className="sh-field">
            <span>{tr('必须保留')}</span>
            <textarea rows={2} value={mustKeep} disabled={busy || summarizing} placeholder={tr('输入需保留项')}
              onChange={e => setMustKeep(e.target.value)}/>
          </label>
          <label className="sh-field">
            <span>{tr('差距与要求')}</span>
            <textarea rows={2} value={failureDelta} disabled={busy || summarizing} placeholder={tr('输入差距与要求')}
              onChange={e => setFailureDelta(e.target.value)}/>
          </label>
          <div className="sh-more-actions">
            {walk.root && <Button type="button" disabled={busy || savingLedger || summarizing} onClick={() => void handleWriteLedger()}>
              {savingLedger ? tr('写入中…') : tr('写入任务账本')}
            </Button>}
            <Button type="button" disabled={busy || savingLedger || summarizing || timelineQuery.isFetching || timelineQuery.isError} onClick={() => void handleCopyLedger()}>
              {copied ? tr('已复制轮次行') : tr('复制轮次行')}
            </Button>
          </div>
        </div>
      </details>}
    </form>
    {effectiveNotePath && timelineEntries.length > 0 && <section className="sh-vault-track" aria-label={tr('交接时间线')}>
      <span className="sh-label">{tr('交接时间线')}</span>
      <ol className="sh-timeline">
        {timelineEntries.slice(-5).map((entry, idx) => <li key={`${entry.time}-${entry.attempt}-${idx}`} className="sh-timeline-item">
          <div className="sh-timeline-head ui-meta">
            {entry.attempt && <strong>{entry.attempt}</strong>}
            <span>{entry.from ? `${entry.from} → ${entry.to}` : entry.to}</span>
            <time>{entry.time}</time>
          </div>
          {(entry.sourceAddress || entry.targetAddress) && <div className="sh-timeline-meta ui-meta">
            {entry.sourceAddress || '—'} → {entry.targetAddress || '—'}
          </div>}
          {entry.note && <p className="sh-timeline-note">{entry.note}</p>}
          {entry.summary && <details className="sh-summary">
            <summary>{tr('交接进度摘要')}</summary>
            <p className="sh-timeline-note">{entry.summary}</p>
          </details>}
        </li>)}
      </ol>
    </section>}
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
  min-width: 0;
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
.sh-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sh-inline-btn {
  padding: 2px 6px;
  border-radius: var(--aui-radius-sm);
  font-size: var(--aui-text-xs);
  font-weight: 500;
  color: var(--aui-ink);
  white-space: nowrap;
}
.sh-inline-btn:enabled:hover {
  background: var(--aui-row-hover);
}
.sh-inline-btn:disabled {
  opacity: 0.45;
}
.sh-wait {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: var(--aui-radius);
  background: var(--aui-panel);
  font-size: var(--aui-text-xs);
  color: var(--aui-ink);
}
.sh-wait-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sh-source-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--aui-muted);
}
.sh-model-trigger {
  width: 100%;
  max-width: none;
  justify-content: space-between;
}
.sh-auto-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 0;
}
.sh-auto-vault {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sh-note-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-inline-start: 20px;
  min-width: 0;
}
.sh-note-auto {
  flex: 1;
  min-width: 0;
  color: var(--aui-muted);
}
.sh-more {
  border-top: 1px solid var(--aui-border);
  padding-top: 10px;
}
.sh-more > summary, .sh-summary > summary {
  cursor: pointer;
  font-size: var(--aui-text-xs);
  font-weight: 500;
  color: var(--aui-muted);
  user-select: none;
}
.sh-more > summary:hover, .sh-summary > summary:hover {
  color: var(--aui-ink);
}
.sh-more-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
}
.sh-more-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.sh-vault-track {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.sh-track-btns {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.sh-note-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sh-note-picker input {
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--aui-border);
  border-radius: var(--aui-radius-sm);
  background: var(--aui-surface);
  color: var(--aui-ink);
  font-size: var(--aui-text-xs);
}
.sh-note-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 160px;
  overflow: auto;
}
.sh-note-list button {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--aui-radius-sm);
  text-align: left;
  font-size: var(--aui-text-xs);
  color: var(--aui-ink);
}
.sh-note-list button:hover {
  background: var(--aui-row-hover);
}
.sh-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--aui-text-xs);
  color: var(--aui-muted);
  cursor: pointer;
}
.sh-check input {
  margin: 0;
  accent-color: var(--aui-ink);
}
.sh-timeline {
  margin: 0;
  padding: 2px 0 2px 12px;
  list-style: none;
  border-inline-start: 1px solid var(--aui-border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sh-timeline-item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.sh-timeline-item::before {
  content: "";
  position: absolute;
  left: -15.5px;
  top: 6px;
  width: 6px;
  height: 6px;
  border-radius: var(--aui-radius-round);
  background: var(--aui-muted);
}
.sh-timeline-item:last-child::before {
  background: var(--aui-ink);
}
.sh-timeline-head {
  display: flex;
  overflow-wrap: anywhere;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--aui-ink);
}
.sh-timeline-head time {
  margin-inline-start: auto;
  color: var(--aui-muted);
}
.sh-timeline-meta {
  color: var(--aui-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sh-timeline-note {
  margin: 0;
  font-size: var(--aui-text-xs);
  color: var(--aui-muted);
  line-height: 1.45;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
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
