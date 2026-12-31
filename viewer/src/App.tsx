import {MachineContext, botHosts, preferredBotHost, readLastSessionMachine, rememberSessionMachine} from './machineBot'
import {isMobileClient, ZedEnabled} from './zedLinks'
import {inboxKey} from './inboxModel'
import type {HerdrInboxItem} from './mygo'
import {milestone, trackVault} from './performanceStats'
import type {MarkTarget} from './Annotations'
import {launchRequest, preferredTerminal} from './workspaceTerminal'
import {useQuery} from '@tanstack/react-query'
import {useShallow} from 'zustand/react/shallow'
import {useView, type SettingsTab, type WorkspaceMode} from './store'
import {terminalActivity} from './agentLabels'
import {useLanguage} from './Language'
import {Appearance} from './Appearance'
import {tr} from './i18n.ts'
import {
  COMMAND_DEFS, buildWhichKeyHints, eventToStroke, expandSequence, formatCombo,
  isModifiedStroke, matchesCombo, resolveShortcut, stepSequence, toAriaKeyShortcuts,
  withShortcutHint, type BoundSequence, type CommandId, type CommandItem,
} from './commands'
import {useCallback, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import GlobalCanvas from './GlobalCanvas'
import {WalkDock, resizeFocusedNote, toggleFullscreenNote, toggleFullscreenTerminal} from './WalkLayer'
import {tileCanvas} from './TileControls'
import {useWalk} from './useWalk'
import type {Placement} from './walkState'
import {ProjectHub, ProjectWorkspace} from './ProjectHub'
import {WorkspaceDrafts} from './WorkspaceDrafts'
import {HerdrInbox, useHerdrInbox} from './Inbox'
import {MobileShell, mobileStatus, useMobileView} from './MobileShell'
import {useInboxNavigation} from './mobileNotifications'
import {readVisits, visitsKey} from './workspaceHistory'
import {quickSnapshot, WorkspaceHistory, type HistoryTab} from './HistoryDialog'
import {sessionTab, TabWorkspace} from './shell/TabWorkspace'
import type {ProjectSpace} from './shell/ProjectSessions'
import {GroupBar, GroupDialog, type GroupAction} from './Groups'
import {nodeTypeLabel, normalizeGraph, type GlobalData} from './globalTypes'
import {api, consumeWorkspaceActions, copyText, errorText, gitApi, native, onIndexEvent, onMenuCommand, onWorkspaceAction, post, revealInFinder, type GitStatus, type Status, type WorkspaceGroupEvent} from './api'
import {Library, SidebarResize} from './Library'
import {Icon} from './Icon'
import {CommandPalette, type PaletteMode, type WorkflowBanner} from './Search'
import {RelationPicker} from './RelationPicker'
import {QuickViewPicker} from './QuickViewPicker'
import {WorkspaceNotePicker} from './WorkspaceNotePicker'
import {AgentUsageModal} from './AgentUsageModal'
import {GitCommitModal} from './GitCommitModal'
import {useGitSync} from './useGitSync'
import {usePortableWorkspace} from './usePortableWorkspace'
import {pdfPath} from './pdf'
import {usePdfIndex} from './usePdfIndex'
import {useBackgroundReview} from './VaultTools'
import {GitDiffModal} from './GitDiffModal'
import {joinVaultPath} from './diffView'
import {focusActiveTerminal, focusCanvasFromTerminal, focusCanvasTerminalById, focusLeftSidebar} from './HerdrScreen'
import {pickSpatialCard, type SpatialDirection} from './cardSpatial'
import {tabPeers} from './walkState'
import type {TextMode} from './queryBuilder'
import {WorkflowDesigner} from './WorkflowDesigner'
import {createWorkflowGuard} from './workflowGuard'
import type {OpenDesignerTarget, WorkflowFocusRequest} from './workflows'
import {useWorkflowSnapshot} from './WorkflowControls'
import {liveWorkflowRuns} from './workflows'
import {Desk, useWorkspace} from './desk'
import {HelpModal, IndexModal, SettingsPanel, WorkspaceDialogs} from './WorkspaceDialogs'
import {ReadingAssistant} from './ReadingAssistant'
import {PersonalAgentPanel} from './PersonalAgentPanel'
import {createPersonalDrafts} from './personalDrafts'
import type {FollowTask} from './KanbanReview'
import {KanbanTasks} from './KanbanTask'
import {PersonalCanvas, usePersonalCanvas} from './PersonalCanvas'
import {selectedText} from './AuxiliaryModel'
import {useAgentCards} from './useAgentCards'
import {useCanvasTerminals} from './useCanvasTerminals'
import {useMCPStatus} from './useMCPStatus'
import {useAutoMCPRepair} from './mcpRepair'
import {Desktop, events, type IndexEvent} from './mygo'
import {requestWorkspacePdf} from './workspaceSearch'
import {changedNotePaths, type NoteUpdate} from './canvasDraft'
import type {SchemaView} from './vault'
import {useKanban} from './KanbanCard'
import {Button, IconButton, Spinner} from './ui'
import {hostLabel, useMachineConfig} from './shell/MachineBar'
import {NavSidebar} from './shell/NavSidebar'
import {SidebarSlot, SidebarSlotContext} from './shell/SidebarSlot'
import {CommandCenterView} from './shell/CommandCenterView'
import {AgentsWorkspace} from './shell/AgentsWorkspace'
import {AgentList} from './shell/AgentList'
import {agentKey, groupSession, workflowFeed, type OpenRun} from './shell/agentFeed'
import {restoreSession, useDismissedSessions} from './shell/dismissedSessions'
import {groupLabel} from './groupState'
import {VaultHeading, VaultViews} from './shell/VaultContext'
import {KnowledgeWorkspace} from './shell/KnowledgeWorkspace'
import {WelcomeView} from './shell/WelcomeView'

const empty: GlobalData = {nodes: [], edges: []}
const resetFilters = {query: '', kind: '', relation: '', connected: false}

const sameGraph = (a: GlobalData, b: GlobalData) =>
  a.nodes.length === b.nodes.length && a.edges.length === b.edges.length &&
  a.nodes.every((n, i) => n.path === b.nodes[i].path && n.title === b.nodes[i].title && n.node_type === b.nodes[i].node_type && n.status === b.nodes[i].status) &&
  a.edges.every((e, i) => e.source === b.edges[i].source && e.target === b.edges[i].target && e.relation === b.edges[i].relation && e.tree_scope === b.edges[i].tree_scope && e.is_hierarchy === b.edges[i].is_hierarchy)

function buildLinks(data: GlobalData) {
  const incoming = new Map<string, Set<string>>(), outgoing = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, p: string, o: string) => { const g = map.get(p); g ? g.add(o) : map.set(p, new Set([o])) }
  for (const e of data.edges) { add(outgoing, e.source, e.target); add(incoming, e.target, e.source) }
  return {incoming: new Map([...incoming].map(([k, v]) => [k, [...v]])), outgoing: new Map([...outgoing].map(([k, v]) => [k, [...v]]))}
}

function CanvasExplorer({children}: {children: React.ReactNode}) {
  const width = useView(state => state.sidebarWidth)
  return <aside className="canvas-explorer" aria-label={tr('快捷视图与目录')}
    style={width ? {'--sidebar-width': width + 'px'} as React.CSSProperties : undefined}>
    {children}
    <SidebarResize />
  </aside>
}

export default function App() {
  return <WorkspaceDrafts><Workspace /></WorkspaceDrafts>
}

function Workspace() {
  const {locale} = useLanguage()
  const [data, setData] = useState<GlobalData>(empty), [status, setStatus] = useState<Status | null>(null)
  const [loading, setLoading] = useState(true), [loadError, setLoadError] = useState('')
  const [update, setUpdate] = useState<NoteUpdate>({revision: 0})
  const {revision} = update
  const [graphRetry, setGraphRetry] = useState(0)
  const [statusReady, setStatusReady] = useState(false), [statusError, setStatusError] = useState(''), [actionError, setActionError] = useState(''), [submitting, setSubmitting] = useState(false)
  const storeGen = useRef(0), switching = useRef<AbortController | null>(null), actionReq = useRef<AbortController | null>(null)
  const [switchBusy, setSwitchBusy] = useState(false), [libraryError, setLibraryError] = useState('')
  const statusReq = useRef<AbortController | null>(null), statusSnap = useRef<Status | null>(null), pending = useRef<'reindex' | 'vectors' | null>(null)

  const [markTarget, setMarkTarget] = useState<MarkTarget>()
  useEffect(() => setMarkTarget(undefined), [status?.root])
  const walk = useWalk(status?.root || ''), {group, groups, setScope, selectGroup} = walk
  const inboxRequest = useInboxNavigation()
  const {mobile, mobilePending, fullView, narrow, switchView, view} = useMobileView(walk.root, inboxRequest)
  const {folder, query, kind, relation, connected, trail} = group.scope, center = trail.at(-1)?.path ?? null
  const [menu, setMenu] = useState<'filter' | 'notes' | null>(null), [groupAction, setGroupAction] = useState<GroupAction | null>(null)
  const hasFilter = !!(query || kind || relation || connected)
  const clear = useCallback(() => setScope(resetFilters), [setScope]), setKind = useCallback((k: string) => setScope({kind: k}), [setScope])

  const [dialog, setDialog] = useState<'search' | 'index' | 'help' | 'relations' | 'views' | 'workspaceNotes' | 'workspaceHistory' | 'inbox' | 'usage' | 'git' | 'gitDiff' | null>(null)
  const [historyTab, setHistoryTab] = useState<HistoryTab>('opened')
  const openHistory = useCallback((tab: HistoryTab) => {
    setMenu(null)
    setHistoryTab(tab)
    setDialog('workspaceHistory')
  }, [])
  const [relationAnchorOverride, setRelationAnchorOverride] = useState('')
  const [workflowFocusReq, setWorkflowFocusReq] = useState<WorkflowFocusRequest>()
  const workflowGuard = useMemo(() => createWorkflowGuard(), [])
  const [knowledgeTab, setKnowledgeTab] = useState<'explorer' | 'schema'>('explorer')
  const [schemaExplainPath, setSchemaExplainPath] = useState<string | undefined>()

  const {
    mode, setMode, navCollapsed, setNavCollapsed, toggleNavCollapsed, opsRailOpen, setOpsRailOpen,
    canvasExplorer, setCanvasExplorer, canvasDrawer, setCanvasDrawer,
    closeDrawer, theme, setTheme, palette, graph, labels, grid, minimap, setCanvasOption,
    leaderKey, keybindings, noteFind, openNoteFind, stepNoteFind, closeNoteFind, dispatchNoteMotion,
  } = useView(useShallow(({sidebarWidth, ...v}) => v))

  const [phoneNavOpen, setPhoneNavOpen] = useState(false)
  const compactNav = fullView ? !phoneNavOpen : navCollapsed
  const [pendingStrokes, setPendingStrokes] = useState<string[]>([])
  const seqTimer = useRef<number | undefined>(undefined)
  const assistantTrigger = useRef<HTMLButtonElement>(null)
  const closeAssistant = () => {
    setCanvasDrawer(false)
    assistantTrigger.current?.focus()
  }
  const whichKeyHovered = useRef(false)
  const clearPendingSeq = useCallback(() => {
    window.clearTimeout(seqTimer.current)
    seqTimer.current = undefined
    whichKeyHovered.current = false
    setPendingStrokes([])
  }, [])
  const scheduleSeqTimeout = useCallback(() => {
    window.clearTimeout(seqTimer.current)
    seqTimer.current = undefined
    if (whichKeyHovered.current) return
    seqTimer.current = window.setTimeout(() => setPendingStrokes([]), 2400)
  }, [])
  useEffect(() => clearPendingSeq, [clearPendingSeq])
  const [motion, setMotion] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [wideDesktop, setWideDesktop] = useState(() => !matchMedia('(max-width: 959px)').matches)
  const [sidebarHost, setSidebarHost] = useState<HTMLDivElement | null>(null)
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  const isDark = theme === 'dark' || (theme === 'system' && systemDark)
  const filterInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => setSystemDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (!menu) return
    if (menu === 'filter') filterInput.current?.focus()
    const inside = {
      notes: '.group-notes,.group-select[aria-expanded=true]',
      filter: '.filters,.filter-button',
    }[menu]
    const dismiss = (e: PointerEvent) => { if (!(e.target as Element).closest(inside)) setMenu(null) }
    document.addEventListener('pointerdown', dismiss); return () => document.removeEventListener('pointerdown', dismiss)
  }, [menu])

  useEffect(() => {
    document.documentElement.lang = locale
    document.title = 'Wuwei · ' + tr('本地笔记图谱')
  }, [locale])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.classList.toggle('dark', isDark)
    try { localStorage.setItem('wuwei.theme', theme) } catch {}
    if (native) void Desktop.setTheme(theme).catch(e => desk.setIssue(errorText(e)))
  }, [theme, isDark])

  useEffect(() => {
    document.documentElement.dataset.palette = palette
    try { localStorage.setItem('wuwei.palette', palette) } catch {}
  }, [palette])

  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)'), updateMotion = () => setMotion(!mq.matches)
    mq.addEventListener('change', updateMotion)
    return () => mq.removeEventListener('change', updateMotion)
  }, [])
  useEffect(() => {
    const mq = matchMedia('(max-width: 959px)'), updateWide = () => setWideDesktop(!mq.matches)
    mq.addEventListener('change', updateWide)
    return () => mq.removeEventListener('change', updateWide)
  }, [])
  useEffect(() => () => { statusReq.current?.abort(); actionReq.current?.abort(); switching.current?.abort() }, [])

  const checkStatus = useCallback(async (force = false, approvedRevision?: number, event?: IndexEvent) => {
    if (switching.current && !force) return
    statusReq.current?.abort()
    const ctl = (statusReq.current = new AbortController())
    try {
      const next = await api<Status>('/api/status', ctl.signal)
      if (ctl.signal.aborted) return
      const old = statusSnap.current
      const changed = !!old && old.root !== next.root
      if (changed && !workflowGuard.allowRootChange(next.root, approvedRevision)) return
      if (!old || changed) trackVault(next.root, !old)
      if (!next.indexing && !next.error) milestone(next.root, 'index')
      statusSnap.current = next; setStatus(next); setStatusError('')
      if (changed) {
        setWorkflowFocusReq(undefined)
        setSelectedAgentKey('')
        setWorkspaceSession(undefined)
        storeGen.current++; actionReq.current?.abort(); pending.current = null
        setData(empty); setLoading(!!next.root); setLoadError(''); setActionError(''); setLibraryError(''); setGroupAction(null); setMenu(null); setDialog(null)
      }
      const completedScan = !next.indexing && (old?.indexing || pending.current === 'reindex')
      if (!old || changed || old.revision !== next.revision || completedScan) {
        const paths = changedNotePaths(old, next, event)
        setUpdate(prev => ({revision: prev.revision + 1, paths}))
      }
      if (completedScan || (!next.vectors.busy && pending.current === 'vectors')) pending.current = null
    } catch (e) { if (!ctl.signal.aborted) setStatusError(errorText(e)) }
    finally { if (statusReq.current === ctl) statusReq.current = null; if (!ctl.signal.aborted) setStatusReady(true) }
  }, [workflowGuard])

  useEffect(() => {
    void checkStatus()
    return onIndexEvent(event => { void checkStatus(false, undefined, event) })
  }, [checkStatus])
  useEffect(() => {
    const timer = setInterval(() => { if (!statusReq.current) void checkStatus() }, status?.indexing || status?.vectors.busy || submitting ? 900 : 12000)
    return () => clearInterval(timer)
  }, [checkStatus, status?.indexing, status?.vectors.busy, submitting])

  useEffect(() => {
    if (!statusReady || mobile) return
    if (statusSnap.current?.root === '') { setLoading(false); return }
    const ctl = new AbortController(), gen = storeGen.current
    setLoading(true); setLoadError('')
    api<GlobalData>('/api/graph', ctl.signal)
      .then((g) => {
        if (ctl.signal.aborted || gen !== storeGen.current) return
        const next = normalizeGraph(g)
        setData((old) => (sameGraph(old, next) ? old : next))
      })
      .catch((e) => { if (!ctl.signal.aborted && gen === storeGen.current) setLoadError(errorText(e)) })
      .finally(() => { if (!ctl.signal.aborted && gen === storeGen.current) setLoading(false) })
    return () => ctl.abort()
  }, [statusReady, status?.root, status?.graph_view_revision, graphRetry, mobile])

  const cards = useMemo(() => new Map(data.nodes.map((n) => [n.path, n])), [data.nodes])
  const nodeTypes = useMemo(() => [...new Set(data.nodes.flatMap((n) => (n.node_type ? [n.node_type] : [])))].sort((a, b) => nodeTypeLabel(a).localeCompare(nodeTypeLabel(b), locale)), [data.nodes, locale])
  const links = useMemo(() => buildLinks(data), [data]), relations = useMemo(() => [...new Set(data.edges.map((e) => e.relation))].sort(), [data])
  const filter = useMemo(() => ({root: walk.root, id: group.id, text: query.trim().toLowerCase()}), [walk.root, group.id, query])
  const deferred = useDeferredValue(filter), text = deferred.root === filter.root && deferred.id === filter.id ? deferred.text : filter.text

  const visible = useMemo(() => {
    let nodes = data.nodes
    if (center && cards.has(center)) {
      const paths = new Set([center, ...(links.incoming.get(center) || []), ...(links.outgoing.get(center) || [])])
      nodes = [...paths].flatMap((p) => (cards.has(p) ? [cards.get(p)!] : []))
    }
    if (folder || text || kind) nodes = nodes.filter((n) => (!kind || n.node_type === kind) && n.path.startsWith(folder) && (!text || [n.title, n.path].some((v) => v.toLowerCase().includes(text))))
    if (nodes === data.nodes && !relation && !connected) return data
    const paths = new Set(nodes.map((n) => n.path)), edges = data.edges.filter((e) => (!relation || e.relation === relation) && paths.has(e.source) && paths.has(e.target))
    if (connected || relation) { const linked = new Set(edges.flatMap((e) => [e.source, e.target])); nodes = nodes.filter((n) => linked.has(n.path)) }
    return {nodes, edges}
  }, [data, cards, links, center, folder, text, kind, connected, relation])

  const [searchTag, setSearchTag] = useState(''), [searchView, setSearchView] = useState<SchemaView | null>(null), [searchExpand, setSearchExpand] = useState(false)
  const [searchMode, setSearchMode] = useState<PaletteMode>('search')
  const [searchTextMode, setSearchTextMode] = useState<TextMode | undefined>()
  const [sidebarView, setSidebarView] = useState<{name: string; activeNote: string} | null>(), [viewDays, setViewDays] = useState(0)
  useEffect(() => setViewDays(0), [walk.root])
  const selectView = useCallback((name: string | null) => setSidebarView(name === null ? null : {name, activeNote: walk.active || center || ''}), [walk.active, center])
  useEffect(() => setSidebarView(undefined), [walk.root, group.id])

  const [settingsTab, setSettingsTab] = useState<SettingsTab>('vault')
  const [workspaceSession, setWorkspaceSession] = useState<string>()
  const [spotlight, setSpotlight] = useState<DOMRect>()
  useEffect(() => setSpotlight(undefined), [mode,walk.root])
  const [selectedAgentKey, setSelectedAgentKey] = useState('')
  const agents = useAgentCards(walk.root, group.id)
  const personalCombo = resolveShortcut('agent.personal', keybindings)
  const activeNote = walk.active || center || ''
  const [botId, setBotId] = useState('local')
  const botManual = useRef(false)
  const selectBot = useCallback((id: string) => {
    botManual.current = true
    rememberSessionMachine(id)
    setBotId(id)
  }, [])
  const botConfig = useMachineConfig(!!walk.root)
  const draftsByMachine = useMemo(() => new Map<string, ReturnType<typeof createPersonalDrafts>>(), [walk.root])
  function draftsFor(machine: string) {
    if (!draftsByMachine.has(machine)) draftsByMachine.set(machine, createPersonalDrafts())
    return draftsByMachine.get(machine)!
  }
  const [personalSelection, setPersonalSelection] = useState('')
  const followTask: FollowTask = (note, agent) => {
    selectBot(agent.machine)
    setPersonalSelection('')
    draftsFor(agent.machine).openBoardNote(note, '', agent)
  }
  const captureSelection = useCallback(() => {
    const card = activeNote && document.querySelector(`.walk-card[data-note-path="${CSS.escape(activeNote)}"]`)
    setPersonalSelection(card ? selectedText(card.querySelector('.card-body-scroll:not([hidden]),.card-source:not([hidden])')).text : '')
  }, [activeNote])
  useEffect(() => setPersonalSelection(''), [activeNote, group.id, walk.root, botId])
  useEffect(() => {
    if (mode !== 'canvas' || !canvasDrawer) return
    const select = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.walk-card[data-note-path]')) captureSelection()
    }
    document.addEventListener('pointerup', select)
    document.addEventListener('keyup', select)
    return () => {
      document.removeEventListener('pointerup', select)
      document.removeEventListener('keyup', select)
    }
  }, [mode, canvasDrawer, captureSelection])

  const openPersonal = useCallback(() => {
    captureSelection()
    setMenu(null)
    if (mode === 'canvas') setCanvasDrawer(true)
    else setMode('command')
    window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.personal-composer textarea')?.focus())
  }, [captureSelection, mode, setCanvasDrawer, setMode])

  const inbox = useHerdrInbox(
    walk.root,
    group.id,
    agents,
    !!walk.root,
    mobileStatus,
    mobile || mode === 'agents' || mode === 'projects' || mode === 'workspace' || dialog === 'inbox',
  )
  const dismissed = useDismissedSessions()
  const firstSession = inbox.rows.find(row => !dismissed.has(inboxKey(row.terminal)))
  const initialAgentKey = firstSession && agentKey(walk.root, firstSession)
  const selectionRemoved = selectedAgentKey.startsWith('[') && inbox.query.isSuccess &&
    !inbox.rows.some(row => agentKey(walk.root,row) === selectedAgentKey && !dismissed.has(inboxKey(row.terminal)))
  useEffect(() => {
    if (mode === 'agents' && !mobile && (!selectedAgentKey || selectionRemoved)) {
      setSpotlight(undefined)
      setSelectedAgentKey(initialAgentKey ?? '')
    }
  }, [mode, mobile, initialAgentKey, selectedAgentKey, selectionRemoved])
  const mcpStatus = useMCPStatus(walk.root)
  const machines = useMemo(() => {
    const hosts = botHosts(botId, mcpStatus.snapshot, agents.herdr?.machines, !!mcpStatus.error && inbox.query.isError)
    return {host: hosts.find(h => h.id === botId)!, hosts, select: selectBot}
  }, [botId, selectBot, mcpStatus.snapshot, mcpStatus.error, agents.herdr?.machines, inbox.query.isError])
  useEffect(() => {
    if (botManual.current || botId !== 'local') return
    const next = preferredBotHost(machines.hosts, botConfig.data, readLastSessionMachine())
    if (next && next !== botId) setBotId(next)
  }, [botId, machines.hosts, botConfig.data])
  const terminals = terminalActivity(agents.herdr, agents.cards)
  const visibleRef = useRef(walk.visible); visibleRef.current = walk.visible
  const canvasTerminals = useCanvasTerminals(walk.root, group.id, mobile ? null : agents.herdr, agents.herdrScope, () => visibleRef.current, () => walk.viewportCenter.current)
  const replies = usePersonalCanvas(walk, canvasTerminals.visible)
  useEffect(() => {
    if (!walk.root) return
    const liveMap = new Map((agents.herdr?.terminals || []).map((t) => [t.address, t]))
    const activeTerms = canvasTerminals.items.map((c) => {
      const live = liveMap.get(c.terminal)
      return {address: c.terminal, machine: live?.machine || c.machine, title: live?.title || c.title, program: live?.program || c.program, cwd: live?.cwd || c.cwd, status: live?.status || c.status}
    })
    walk.syncRuntimeMeta(agents.herdr?.machines, activeTerms)
  }, [walk.root, agents.herdr?.machines, agents.herdr?.terminals, canvasTerminals.items, walk.syncRuntimeMeta])

  const openSchema = useCallback((explainPath?: string) => {
    setMenu(null)
    setSchemaExplainPath(explainPath)
    setKnowledgeTab('schema')
    setMode('knowledge')
  }, [setMode])

  const search = useCallback((tag = '', expand = false, nextMode: PaletteMode = 'search', textMode?: TextMode) => {
    setSearchTag(tag); setSearchView(null); setSearchExpand(expand); setSearchMode(nextMode); setSearchTextMode(textMode); setMenu(null); setDialog('search')
  }, [])
  const openView = (v: SchemaView) => { setSearchTag(''); setSearchView(v); setSearchExpand(false); setSearchMode('search'); setSearchTextMode(undefined); setMenu(null); setDialog('search'); closeDrawer() }

  const openSettings = useCallback((tab?: SettingsTab) => {
    setMenu(null)
    if (tab) setSettingsTab(tab)
    setMode('settings')
  }, [setMode])

  useEffect(() => {
    if (mcpStatus.notifications.requested && !mobile) openSettings('machines')
  }, [mcpStatus.notifications.requested, mobile, openSettings])

  const refresh = useCallback((path?: string) => {
    const paths = path ? new Set([path]) : undefined
    setUpdate(prev => ({revision: prev.revision + 1, paths}))
  }, [])
  const openCreated = useCallback((path: string, placement: Placement) => {
    setMenu(null); closeDrawer(); setWorkspaceSession(undefined)
    if (mode !== 'canvas') setMode('workspace')
    walk.created(path, placement)
  }, [closeDrawer, mode, setMode, walk.created])
  const addCard = useCallback((path: string) => {
    setMenu(null); setWorkspaceSession(undefined)
    if (mode !== 'canvas') setMode('workspace')
    walk.open(path); closeDrawer()
  }, [walk.open, closeDrawer, setMode, mode])

  const desk = useWorkspace(walk.root, group.id, update, data.nodes, refresh, search, addCard, openCreated, openSchema, openSettings)
  useAutoMCPRepair(mcpStatus.snapshot, desk.setIssue)

  useEffect(() => {
    const views = desk.info.views
    if ((mode !== 'canvas' && mode !== 'knowledge') || sidebarView === null) return
    if (!views.length) setSidebarView(undefined)
    else if (!views.some(v => v.name === sidebarView?.name)) selectView(views[0].name)
  }, [mode, desk.info.views, sidebarView, selectView])

  const {minimizeAll} = walk
  const kanban = useKanban(walk, desk, data, viewDays)
  const panel = kanban.panel
  const chooseFolder = useCallback((f: string) => setScope({...resetFilters, folder: f, trail: []}), [setScope])
  const local = useCallback((path: string) => {
    setMode('canvas')
    setCanvasOption('graph', true)
    kanban.minimize()
    minimizeAll(); setScope({...resetFilters, folder: '', trail: center === path ? trail : [...trail, {path, folder, query, kind, relation, connected}]})
    closeDrawer()
  }, [setMode, setCanvasOption, setScope, minimizeAll, center, trail, folder, query, kind, relation, connected, closeDrawer, kanban.minimize])

  const openBoard = (v: SchemaView) => {
    setMenu(null); setDialog(null)
    setMode('canvas')
    kanban.open(v, walk.active || center || '')
  }
  const openDefaultBoard = () => {
    if (kanban.preferred) openBoard(kanban.preferred)
  }

  const openedFromLink = useRef(false)
  const openLinkedBoard = useEffectEvent(() => {
    if (openedFromLink.current) return
    openedFromLink.current = true
    if (kanban.preferred) openDefaultBoard()
    else desk.setIssue(tr('暂无可用的看板视图'))
  })
  useEffect(() => {
    if (native || openedFromLink.current || !walk.root) return
    const param = new URLSearchParams(location.search).get('view')
    openedFromLink.current = param !== 'kanban'
    if (mobile) return
    if (location.pathname === '/personal') { setMode('command'); return }
    if (param === 'workspace') setMode('workspace')
    if (param === 'canvas' || param === 'kanban') setMode('canvas')
    if (param === 'tasks') setMode('projects')
    if (param !== 'kanban' || !desk.workspaceReady || loading) return
    const frame = requestAnimationFrame(openLinkedBoard)
    return () => cancelAnimationFrame(frame)
  }, [walk.root, desk.workspaceReady, loading, mobile, setMode])

  const {refetch: refreshSessions} = inbox.query
  const openGroupTerminal = useCallback(async (shellOnly: boolean) => {
    if (!desk.root || (mode === 'workflows' && !workflowGuard.canDiscard())) return
    setMenu(null)
    const command = shellOnly ? 'shell' : group.launch?.command
    const terms = agents.herdr?.terminals ?? []
    const active = agents.cards.find(card => card.id === agents.activeId)?.terminal
    const existing = preferredTerminal(terms,group.launch,command) ??
      (!command ? terms.find(t => t.address === active) ?? terms[0] : undefined)
    if (!existing && !agents.herdr?.available) {
      setSelectedAgentKey(shellOnly ? 'terminal' : 'agent')
      setMode('agents')
      return
    }
    try {
      const term = existing ?? await agents.spawnTerminal(launchRequest(desk.root,group.launch,command))
      const fresh = await refreshSessions({throwOnError:true})
      const row = groupSession(fresh.data ?? [],term)
      if (!row) throw new Error(tr('终端已变化，请刷新后重试'))
      restoreSession(inboxKey(row.terminal))
      setSelectedAgentKey(agentKey(desk.root,row))
      setMode('agents')
    } catch (e) {
      desk.setIssue(tr('打开终端失败 · {0}', errorText(e)))
    }
  }, [desk, group.launch, agents, setMode, mode, workflowGuard, refreshSessions])

  const showRemoteTerminal = useEffectEvent((event: Event) => {
    const row = (event as CustomEvent<HerdrInboxItem>).detail
    const {terminal, current_vault} = row
    setMenu(null)
    if (current_vault && terminal.group_id === group.id && terminal.state === 'live') {
      restoreSession(inboxKey(terminal))
      pickAgent(agentKey(walk.root,row))
    } else {
      inbox.setTarget(inboxKey(terminal))
      setDialog('inbox')
    }
  })
  useEffect(() => {
    window.addEventListener('wuwei:show-remote-terminal', showRemoteTerminal)
    return () => window.removeEventListener('wuwei:show-remote-terminal', showRemoteTerminal)
  }, [])

  const openShellTerminal = useCallback(() => openGroupTerminal(true), [openGroupTerminal])

  const openWorkspaceAgent = useCallback(() => {
    if (!desk.root) return
    if (group.launch && group.launch.command !== 'shell') {
      void openGroupTerminal(false)
      return
    }
    if (mode === 'workflows' && !workflowGuard.canDiscard()) return
    const session = inbox.rows.find(r => r.current_vault && r.terminal.group_id === group.id && !dismissed.has(inboxKey(r.terminal)))
    setMenu(null)
    setSelectedAgentKey(session ? agentKey(desk.root,session) : 'agent')
    setMode('agents')
  }, [desk.root, group.launch, group.id, openGroupTerminal, inbox.rows, dismissed, setMode, mode, workflowGuard])

  const toggleWorkspaceTerminal = useCallback(async () => {
    if (!desk.root) return
    setMenu(null)
    if (mode === 'agents') {
      setMode('canvas')
      focusCanvasFromTerminal()
      return
    }
    await openGroupTerminal(false)
  }, [desk.root, mode, setMode, openGroupTerminal])

  const onTerminalToggleEvent = useEffectEvent(() => { void toggleWorkspaceTerminal() })
  useEffect(() => {
    const listener = () => onTerminalToggleEvent()
    window.addEventListener('wuwei:toggle-workspace-terminal', listener)
    return () => window.removeEventListener('wuwei:toggle-workspace-terminal', listener)
  }, [])

  const placeTerminalOnCanvas = useCallback(async () => {
    if (!desk.root) return
    setMenu(null)
    const workspaceTerms = agents.herdr?.terminals || []
    const activeTabTermAddr = agents.cards.find(c => c.id === agents.activeId)?.terminal
    let target = (activeTabTermAddr ? workspaceTerms.find(t => t.address === activeTabTermAddr) : undefined)
      || preferredTerminal(workspaceTerms, group.launch)
      || workspaceTerms[0]
    if (!target) {
      if (!agents.herdr?.available) {
        setMode('agents')
        agents.openHub()
        return
      }
      try {
        target = await agents.spawnTerminal(launchRequest(desk.root, group.launch))
      } catch (e) {
        desk.setIssue(tr('打开终端失败 · {0}', errorText(e)))
        return
      }
    }
    setMode('canvas')
    const placedId = await canvasTerminals.place(target, walk.viewportCenter.current)
    if (placedId) window.requestAnimationFrame(() => focusCanvasTerminalById(placedId))
  }, [desk, group.launch, agents, canvasTerminals, walk.viewportCenter, setMode])

  const spatialFocusCanvas = useCallback((dir: SpatialDirection, from?: {fromTerminalId?: string}) => {
    const noteItems = walk.visible.map(c => ({path: 'note:' + c.path, x: c.x, y: c.y, w: c.w, h: c.h}))
    const termItems = canvasTerminals.visible.map(t => ({path: 'term:' + t.id, x: t.x, y: t.y, w: t.w, h: t.h}))
    const all = [...noteItems, ...termItems]
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fromTermId = from?.fromTerminalId || activeEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId || ''

    const focusPicked = (picked: string) => {
      if (picked.startsWith('term:')) {
        const tid = picked.slice(5)
        canvasTerminals.activate(tid)
        window.requestAnimationFrame(() => focusCanvasTerminalById(tid))
      } else {
        const notePath = picked.slice(5)
        canvasTerminals.deactivate()
        walk.locate(notePath)
        focusCanvasFromTerminal(notePath)
        window.requestAnimationFrame(() => focusCanvasFromTerminal(notePath))
      }
    }

    if (!all.length) {
      if (fromTermId) { canvasTerminals.deactivate(); focusCanvasFromTerminal() }
      return
    }
    const activeNotePath = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path || ''
    const currentKey = fromTermId ? 'term:' + fromTermId : 'note:' + activeNotePath
    if (all.length === 1) {
      if (all[0].path.startsWith('term:')) {
        const tid = all[0].path.slice(5)
        if (fromTermId === tid) { canvasTerminals.deactivate(); focusCanvasFromTerminal() }
        else { canvasTerminals.activate(tid); window.requestAnimationFrame(() => focusCanvasTerminalById(tid)) }
      } else focusPicked(all[0].path)
      return
    }
    const picked = pickSpatialCard(all, currentKey, dir)
    if (picked) focusPicked(picked)
    else if (fromTermId) { canvasTerminals.deactivate(); focusCanvasFromTerminal() }
  }, [walk, canvasTerminals])

  const cycleOpenNotes = useCallback((delta: 1 | -1 = 1, from?: {fromTerminalId?: string}) => {
    type CycleEntry =
      | {key: string; kind: 'note'; path: string; x: number; y: number}
      | {key: string; kind: 'term'; id: string; x: number; y: number}

    const entries: CycleEntry[] = [
      ...walk.items.filter(c => !c.minimized).map(c => ({key: 'note:' + c.path, kind: 'note' as const, path: c.path, x: c.x, y: c.y})),
      ...canvasTerminals.visible.map(t => ({key: 'term:' + t.id, kind: 'term' as const, id: t.id, x: t.x, y: t.y})),
    ].sort((a, b) => a.x - b.x || a.y - b.y || a.key.localeCompare(b.key))
    if (entries.length < 2) return

    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fromTermId =
      from?.fromTerminalId ||
      activeEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId ||
      (canvasTerminals.activeId && canvasTerminals.visible.some(t => t.id === canvasTerminals.activeId) ? canvasTerminals.activeId : '')

    const currentKey = fromTermId ? 'term:' + fromTermId : walk.active ? 'note:' + walk.active : ''
    const idx = Math.max(0, entries.findIndex(e => e.key === currentKey))
    const next = entries[(idx + delta + entries.length) % entries.length]
    if (!next) return

    if (next.kind === 'term') {
      canvasTerminals.activate(next.id)
      window.requestAnimationFrame(() => focusCanvasTerminalById(next.id))
    } else {
      canvasTerminals.deactivate()
      walk.locate(next.path)
      focusCanvasFromTerminal(next.path)
      window.requestAnimationFrame(() => focusCanvasFromTerminal(next.path))
    }
  }, [walk, canvasTerminals])

  const moveTerminalToGroup = useCallback((address: string, targetGroupId: string, sourceGroupId?: string) => {
    if (!address || !targetGroupId || targetGroupId === sourceGroupId) return
    void agents.bindTerminal(address, targetGroupId).then(() => {
      canvasTerminals.transferToGroup(address, targetGroupId, sourceGroupId)
      walk.selectGroup(targetGroupId)
    }).catch(() => {})
  }, [agents, canvasTerminals, walk])

  const moveFocusedToAdjacentGroup = useCallback((delta: -1 | 1, from?: {fromTerminalId?: string}) => {
    if (groups.length < 2) return
    const idx = groups.findIndex(g => g.id === group.id)
    if (idx < 0) return
    const target = groups[(idx + delta + groups.length) % groups.length]
    if (!target || target.id === group.id) return

    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fromTermId =
      from?.fromTerminalId ||
      activeEl?.closest<HTMLElement>('[data-terminal-id]')?.dataset.terminalId ||
      (canvasTerminals.activeId && canvasTerminals.items.some(t => !t.minimized && t.id === canvasTerminals.activeId) ? canvasTerminals.activeId : '')
    if (fromTermId) {
      const term = canvasTerminals.items.find(t => !t.minimized && t.id === fromTermId)
      if (term) {
        moveTerminalToGroup(term.terminal, target.id, group.id)
        window.requestAnimationFrame(() => focusCanvasTerminalById(term.id))
        return
      }
    }

    const focusedNotePath =
      activeEl?.closest<HTMLElement>('.walk-card[data-note-path]')?.dataset.notePath ||
      walk.visible.find(c => c.path === walk.active)?.path ||
      walk.visible[0]?.path
    if (focusedNotePath) {
      walk.transfer([focusedNotePath], target.id, false, group.id)
      window.requestAnimationFrame(() => focusCanvasFromTerminal(focusedNotePath))
    }
  }, [groups, group.id, canvasTerminals.activeId, canvasTerminals.items, walk, moveTerminalToGroup])

  const onSpatialSwitchEvent = useEffectEvent((ev: Event) => {
    const detail = (ev as CustomEvent<{dir: SpatialDirection; fromTerminalId?: string}>).detail
    if (detail?.dir) spatialFocusCanvas(detail.dir, detail)
  })
  const onSwitchOpenNoteEvent = useEffectEvent((ev: Event) => {
    const detail = (ev as CustomEvent<{delta?: 1 | -1; fromTerminalId?: string}>).detail
    cycleOpenNotes(detail?.delta ?? 1, detail)
  })
  const onTerminalFullscreenEvent = useEffectEvent((ev: Event) => {
    const tid = (ev as CustomEvent<{terminalId?: string}>).detail?.terminalId
    if (!tid) return
    const plot = document.querySelector<HTMLElement>('.global-plot')
    if (plot) toggleFullscreenTerminal(plot, walk, canvasTerminals, tid)
  })
  const onSwitchGroupEvent = useEffectEvent((ev: Event) => {
    const idx = (ev as CustomEvent<{index?: number}>).detail?.index
    if (typeof idx === 'number' && idx >= 0 && idx < groups.length) selectGroup(groups[idx].id)
  })
  const onMoveToGroupEvent = useEffectEvent((ev: Event) => {
    const detail = (ev as CustomEvent<{delta?: -1 | 1; fromTerminalId?: string}>).detail
    if (detail?.delta === -1 || detail?.delta === 1) moveFocusedToAdjacentGroup(detail.delta, detail)
  })
  useEffect(() => {
    const s = (ev: Event) => onSpatialSwitchEvent(ev)
    const o = (ev: Event) => onSwitchOpenNoteEvent(ev)
    const tf = (ev: Event) => onTerminalFullscreenEvent(ev)
    const sg = (ev: Event) => onSwitchGroupEvent(ev)
    const mg = (ev: Event) => onMoveToGroupEvent(ev)
    window.addEventListener('wuwei:spatial-switch', s)
    window.addEventListener('wuwei:switch-open-note', o)
    window.addEventListener('wuwei:terminal-fullscreen', tf)
    window.addEventListener('wuwei:switch-group', sg)
    window.addEventListener('wuwei:move-to-group', mg)
    return () => {
      window.removeEventListener('wuwei:spatial-switch', s)
      window.removeEventListener('wuwei:switch-open-note', o)
      window.removeEventListener('wuwei:terminal-fullscreen', tf)
      window.removeEventListener('wuwei:switch-group', sg)
      window.removeEventListener('wuwei:move-to-group', mg)
    }
  }, [])

  const toggleCanvasTerminalFocus = useCallback(() => {
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (activeEl?.closest('.herdr-screen,.terminal-card')) {
      canvasTerminals.deactivate()
      focusCanvasFromTerminal()
      return
    }
    if (activeEl?.closest('.canvas-explorer')) {
      if (!focusActiveTerminal()) focusCanvasFromTerminal()
      return
    }
    if (focusActiveTerminal()) return
    if (focusLeftSidebar()) return
    if (desk.root) void openShellTerminal()
  }, [desk.root, openShellTerminal, canvasTerminals])

  const runGitQuickAction = useCallback(async (action: 'pull' | 'push') => {
    if (!desk.root) return
    setMenu(null)
    desk.setIssue(action === 'pull' ? tr('正在执行 Git Pull…') : tr('正在执行 Git Push…'))
    try {
      const res = action === 'pull' ? await gitApi.pull() : await gitApi.push()
      if (!res.ok) { desk.setIssue(`Git ${action === 'pull' ? 'Pull' : 'Push'} · ${res.error || tr('操作失败')}`); return }
      desk.setIssue(`Git ${action === 'pull' ? 'Pull' : 'Push'} · ${res.summary}`)
      if (action === 'pull') refresh()
    } catch (e) { desk.setIssue(`Git ${action === 'pull' ? 'Pull' : 'Push'} · ${errorText(e)}`) }
  }, [desk, refresh])

  const openWorkflowDesigner = useCallback((target?: OpenDesignerTarget) => {
    setMenu(null); closeDrawer()
    setMode('workflows')
    if (target) setWorkflowFocusReq(prev => ({...target, seq: (prev?.seq || 0) + 1}))
  }, [closeDrawer, setMode])

  const back = () => {
    const prev = trail.at(-1)
    if (prev) setScope({folder: prev.folder, query: prev.query, kind: prev.kind, relation: prev.relation, connected: prev.connected, trail: trail.slice(0, -1)})
  }

  const toggleThemeMode = useCallback(() => setTheme(isDark ? 'light' : 'dark'), [isDark, setTheme])
  const runTileCommand = useCallback(() => {
    const plot = document.querySelector<HTMLElement>('.global-plot')
    if (plot) tileCanvas(plot, walk, canvasTerminals, panel)
  }, [walk, canvasTerminals, panel])

  const runResizeFocused = useCallback((delta: 1 | -1) => {
    const target = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
    if (!target) return
    const plot = document.querySelector<HTMLElement>('.global-plot')
    if (plot) resizeFocusedNote(plot, walk, target, delta)
  }, [walk])

  const runToggleFullscreen = useCallback(() => {
    const plot = document.querySelector<HTMLElement>('.global-plot')
    if (!plot) return
    const focusedTermId = (document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('.terminal-card')?.dataset.terminalId : '') || ''
    const activeTerm = focusedTermId
      ? canvasTerminals.visible.find(t => t.id === focusedTermId)
      : canvasTerminals.activeId
        ? canvasTerminals.visible.find(t => t.id === canvasTerminals.activeId)
        : undefined
    if (activeTerm) { toggleFullscreenTerminal(plot, walk, canvasTerminals, activeTerm.id); return }
    const target = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
    if (target) { toggleFullscreenNote(plot, walk, target); return }
    if (canvasTerminals.visible[0]) toggleFullscreenTerminal(plot, walk, canvasTerminals, canvasTerminals.visible[0].id)
  }, [walk, canvasTerminals])

  const focusMinimizedDock = useCallback(() => {
    if (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked) return
    setMenu(null)
    if (group.dockCollapsed) walk.setDockCollapsed(false)
    window.requestAnimationFrame(() => {
      const btn = document.querySelector<HTMLButtonElement>('.walk-dock .dock-note')
      btn?.focus(); btn?.scrollIntoView({block: 'nearest', inline: 'nearest'})
    })
  }, [walk, canvasTerminals.docked.length, group.dockCollapsed, panel?.docked])

  const restoreFromDock = useCallback(() => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('.walk-dock .dock-note') : null
    if (focused?.dataset.dockPath) { walk.open(focused.dataset.dockPath); window.requestAnimationFrame(() => focusCanvasFromTerminal()); return }
    if (focused?.dataset.dockTerminal) { canvasTerminals.restore(focused.dataset.dockTerminal); return }
    if (panel?.docked && (focused?.dataset.dockBoard || !focused)) { panel.restore(); return }
    const lastNote = walk.docked.at(-1)
    if (lastNote) { walk.open(lastNote.path); return }
    const lastTerm = canvasTerminals.docked.at(-1)
    if (lastTerm) canvasTerminals.restore(lastTerm.id)
  }, [walk, canvasTerminals, panel])

  const cycleGroup = useCallback((delta: number) => {
    if (groups.length < 2) return
    const idx = groups.findIndex(g => g.id === group.id)
    if (idx < 0) return
    const next = groups[(idx + delta + groups.length) % groups.length]
    if (next) selectGroup(next.id)
  }, [groups, group.id, selectGroup])

  const welcome = !!status && !status.root
  const {data: recent = [], error: recentError, refetch: refreshRecent} = useQuery({
    queryKey: ['recent-vaults', desk.root],
    enabled: native && (welcome || dialog === 'search' || (mode === 'settings' && settingsTab === 'vault')),
    queryFn: async () => (await Desktop.preferences()).recent || [],
    gcTime: 0,
  })
  const boundSequencesRef = useRef<BoundSequence[]>([])
  const runByIdRef = useRef<Map<string, () => void>>(new Map())

  const handleGlobalKey = useEffectEvent((e: KeyboardEvent) => {
    if (mobile || e.isComposing || e.defaultPrevented || groupAction || desk.job) return
    const targetEl = e.target instanceof Element ? e.target : null
    if (!dialog && !targetEl?.closest('.herdr-screen[data-control=true]') &&
        matchesCombo(e, resolveShortcut('sidebar.toggle', keybindings))) {
      e.preventDefault()
      clearPendingSeq()
      if (!e.repeat) toggleNavCollapsed()
      return
    }
    if (targetEl?.closest('.personal-settings')) return
    if (!dialog && isModifiedStroke(personalCombo) && matchesCombo(e, personalCombo)) {
      e.preventDefault(); clearPendingSeq()
      if (!e.repeat) {
        if (mode === 'canvas') setCanvasDrawer(!canvasDrawer)
        else setMode(mode === 'command' ? 'workspace' : 'command')
      }
      return
    }
    if (targetEl?.closest('.personal-panel') && !matchesCombo(e, 'Mod+KeyK') && !matchesCombo(e, 'Mod+Shift+KeyP')) return
    if (e.key === 'Escape' && mode === 'settings' && document.querySelector<HTMLElement>('.settings-page .agent-model-menu')?.offsetHeight) return

    const inTerminal = !!targetEl?.closest('.herdr-screen[data-control=true],.terminal-card')
    if (desk.root && !dialog && inTerminal && matchesCombo(e, 'Mod+Shift+ArrowLeft')) {
      e.preventDefault(); clearPendingSeq()
      moveFocusedToAdjacentGroup(-1, {fromTerminalId: targetEl?.closest<HTMLElement>('[data-terminal-id]')?.dataset.terminalId || ''})
      return
    }
    if (desk.root && !dialog && inTerminal && matchesCombo(e, 'Mod+Shift+ArrowRight')) {
      e.preventDefault(); clearPendingSeq()
      moveFocusedToAdjacentGroup(1, {fromTerminalId: targetEl?.closest<HTMLElement>('[data-terminal-id]')?.dataset.terminalId || ''})
      return
    }
    if (desk.root && !dialog && inTerminal && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const dirMap: Record<string, SpatialDirection> = {ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down'}
      const dir = dirMap[e.code] || dirMap[e.key]
      if (dir) {
        e.preventDefault(); clearPendingSeq()
        spatialFocusCanvas(dir, {fromTerminalId: targetEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId || ''})
        return
      }
    }
    if (desk.root && !dialog && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const m = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code)
      const digit = m ? Number(m[1]) : (/^[1-9]$/.test(e.key) ? Number(e.key) : 0)
      if (digit >= 1 && digit <= groups.length) { e.preventDefault(); clearPendingSeq(); selectGroup(groups[digit - 1].id); return }
    }
    if (targetEl?.closest('.herdr-screen[data-control=true]')) return

    const inInput = !!targetEl?.closest('input,textarea,select,[contenteditable]')
    const toggleTermSeq = resolveShortcut('terminal.toggle', keybindings)
    if (!dialog && desk.root && toggleTermSeq && matchesCombo(e, toggleTermSeq)) {
      e.preventDefault(); clearPendingSeq(); void toggleWorkspaceTerminal(); return
    }
    const escSeq = resolveShortcut('terminal.escapeFocus', keybindings)
    if (!dialog && escSeq && matchesCombo(e, escSeq)) {
      e.preventDefault(); clearPendingSeq(); toggleCanvasTerminalFocus(); return
    }

    if (matchesCombo(e, 'Mod+KeyK') && (!dialog || dialog === 'search')) {
      e.preventDefault(); clearPendingSeq()
      dialog === 'search' && searchMode === 'search' ? setDialog(null) : search('', false, 'search')
      return
    }
    if (matchesCombo(e, 'Mod+Shift+KeyP') && (!dialog || dialog === 'search')) {
      e.preventDefault(); clearPendingSeq()
      dialog === 'search' && searchMode === 'commands' ? setDialog(null) : search('', false, 'commands')
      return
    }
    if (dialog) return

    if (e.key === 'Escape') {
      if (document.querySelector('dialog[open]')) return
      if (pendingStrokes.length) { e.preventDefault(); clearPendingSeq(); return }
      if (noteFind) { e.preventDefault(); closeNoteFind(); return }
      if (menu) setMenu(null)
      else if (mode === 'canvas' && canvasDrawer) closeAssistant()
      else if (center) back()
      return
    }

    if (desk.root && matchesCombo(e, 'Mod+KeyJ')) { e.preventDefault(); clearPendingSeq(); setMenu(null); setMode(mode === 'agents' ? 'command' : 'agents'); return }
    if (desk.root && matchesCombo(e, 'Mod+KeyN')) { e.preventDefault(); clearPendingSeq(); setMenu(null); desk.file('create', folder); return }
    if (desk.root && mode === 'workspace' && matchesCombo(e, 'Mod+KeyW')) {
      e.preventDefault(); clearPendingSeq()
      if (workspaceSession) setWorkspaceSession(undefined)
      else {
        const active = walk.items.find(item => item.path === walk.active) ?? walk.items.at(-1)
        if (active) walk.close(active.path)
      }
      return
    }
    if (desk.root && mode === 'canvas' && matchesCombo(e, 'Mod+KeyW')) {
      const activePath = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
      if (activePath) { e.preventDefault(); clearPendingSeq(); walk.close(activePath); return }
    }
    if (desk.root && mode === 'canvas' && matchesCombo(e, 'Mod+Enter')) {
      if (walk.visible.length > 0 || canvasTerminals.visible.length > 0) { e.preventDefault(); clearPendingSeq(); runToggleFullscreen(); return }
    }
    if (desk.root && mode === 'canvas' && matchesCombo(e, 'Mod+ArrowDown')) {
      e.preventDefault(); clearPendingSeq()
      const activePath = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
      if (activePath) walk.minimize(activePath)
      return
    }
    if (desk.root && mode === 'canvas' && matchesCombo(e, 'Mod+ArrowUp')) {
      if (walk.docked.length > 0 || canvasTerminals.docked.length > 0 || panel?.docked) { e.preventDefault(); clearPendingSeq(); restoreFromDock(); return }
    }
    if (desk.root && !inInput && mode === 'canvas' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const dirMap: Record<string, SpatialDirection> = {ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down'}
      const dir = dirMap[e.code] || dirMap[e.key]
      if (dir && (walk.visible.length + canvasTerminals.visible.length > 0)) { e.preventDefault(); clearPendingSeq(); spatialFocusCanvas(dir); return }
    }

    const stroke = eventToStroke(e)
    if (!stroke) return
    if (inInput && !isModifiedStroke(stroke)) return
    // Preserve native activation when the leader key is also Space.
    if (!pendingStrokes.length && e.key === ' ' && !isModifiedStroke(stroke) &&
      targetEl?.closest('summary,button,[role=button],[role=treeitem]')) return

    const res = stepSequence(pendingStrokes, stroke, boundSequencesRef.current)
    if (res.status === 'match') { e.preventDefault(); clearPendingSeq(); runByIdRef.current.get(res.id)?.(); return }
    if (res.status === 'pending') { e.preventDefault(); setPendingStrokes(res.strokes); scheduleSeqTimeout(); return }
    if (pendingStrokes.length) clearPendingSeq()
  })

  useEffect(() => {
    const onBlur = () => clearPendingSeq()
    window.addEventListener('keydown', handleGlobalKey)
    window.addEventListener('blur', onBlur)
    return () => { window.removeEventListener('keydown', handleGlobalKey); window.removeEventListener('blur', onBlur) }
  }, [clearPendingSeq])

  async function submitIndex(action: 'reindex' | 'vectors') {
    if (actionReq.current || switching.current) return
    const ctl = (actionReq.current = new AbortController())
    setSubmitting(true); setActionError('')
    try { await post(action, {}, ctl.signal); if (!ctl.signal.aborted) { pending.current = action; await checkStatus() } }
    catch (e) { if (!ctl.signal.aborted) setActionError(errorText(e)) }
    finally { actionReq.current = null; setSubmitting(false) }
  }
  const showLibrary = () => { setDialog(null); openSettings('vault') }
  const [closing, setClosing] = useState(false)
  async function finishVault() {
    if (!desk.root) return
    await desk.drafts.flush()
    if (gitSync.busy || !gitBar || portable.pull.isFetching) throw Error(tr('同步尚未就绪，请稍后重试'))
    await portable.flush()
    await gitSync.finish()
    if (desk.drafts.unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
  }
  async function closeWindow() {
    if (switching.current || closing || desk.job || !workflowGuard.canDiscard()) { await Desktop.finishClose(false); return }
    setClosing(true)
    let allow = false
    try { await finishVault(); allow = true }
    catch (e) {
      desk.setIssue(errorText(e))
      allow = !desk.drafts.unsaved() && window.confirm(tr('未完成同步 · {0}。仍要关闭窗口吗？取消后可重试。', errorText(e)))
    } finally {
      if (!allow) setClosing(false)
      await Desktop.finishClose(allow)
    }
  }
  async function changeLibrary(pick: (signal: AbortSignal) => Promise<string>, removing?: string) {
    if (switching.current) return
    const changesRoot = removing === undefined || removing === desk.root
    if (closing || (changesRoot && !workflowGuard.canDiscard())) return
    const approvedRevision = changesRoot ? workflowGuard.revision : undefined
    if (changesRoot) statusReq.current?.abort()
    const ctl = (switching.current = new AbortController())
    setSwitchBusy(true); setLibraryError('')
    try {
      if (changesRoot) {
        setClosing(true)
        try { await finishVault() } finally { setClosing(false) }
      }
      const root = await pick(ctl.signal)
      if (!ctl.signal.aborted && (removing === undefined ? root : root !== desk.root)) await checkStatus(true, approvedRevision)
    } catch (e) {
      if (ctl.signal.aborted) return
      if (removing === desk.root) await checkStatus(true, approvedRevision)
      setLibraryError(errorText(e))
      if (desk.root) showLibrary()
    } finally { switching.current = null; setSwitchBusy(false) }
  }

  const handleMenuCommand = useEffectEvent((action: string) => {
    if (action === 'close-vault' && native) { void closeWindow(); return }
    if (switching.current || groupAction || desk.job) return
    if (action === 'open') showLibrary()
    else if (action === 'search') search()
    else if (action === 'sidebar' && !dialog) toggleNavCollapsed()
    else if (action === 'settings' && !dialog) openSettings()
    else if (action === 'new' && desk.root && !dialog) desk.file('create', folder)
    else if (action === 'agent' && desk.root && !dialog) setMode('agents')
  })
  useEffect(() => {
    const off = onMenuCommand(handleMenuCommand)
    if (native) void Desktop.guardClose(true)
    return () => { off?.(); if (native) void Desktop.guardClose(false) }
  }, [])

  const handleWorkspaceAction = useEffectEvent((act: WorkspaceGroupEvent) => {
    if (!walk.root) return
    setMenu(null); setDialog(null)
    walk.applyWorkspaceAction(act)
    if (!act.action || act.action === 'open') { if (mode !== 'canvas') setMode('workspace'); void checkStatus() }
  })
  useEffect(() => onWorkspaceAction(handleWorkspaceAction), [])
  useEffect(() => {
    if (!native) return
    return events.wuweiPdf.on(async req => {
      let result
      try { result = await requestWorkspacePdf(req) }
      catch (e) { return Desktop.answerPDF(req.id, {page: 0, end_page: 0}, errorText(e)) }
      await Desktop.answerPDF(req.id, result, '')
    })
  }, [])
  useEffect(() => {
    if (!walk.root) return
    let active = true
    void consumeWorkspaceActions().then((actions) => {
      if (!active || !actions?.length) return
      for (const act of actions) handleWorkspaceAction(act)
    })
    return () => { active = false }
  }, [walk.root])

  const vectors = status?.vectors, indexBusy = !!(status?.indexing || vectors?.busy)
  const indexIssue = statusError || status?.error || status?.watchError || vectors?.error
  const indexProps = {status, data, submitting, indexBusy, issue: actionError || indexIssue, submit: (act: 'reindex' | 'vectors') => void submitIndex(act)}
  function removeRecent(path: string) {
    changeLibrary(async () => {
      const next = await Desktop.removeRecent(path)
      if (next === desk.root) await refreshRecent({throwOnError: true})
      return next
    }, path)
  }
  const vaultControls = {choose: changeLibrary, busy: switchBusy, recent, removeRecent}
  const vaultError = libraryError || (recentError ? errorText(recentError) : '')
  const shortcutOf = (id: CommandId) => resolveShortcut(id, keybindings)
  const boardCombo = shortcutOf('views.board')
  const filterCombo = shortcutOf('canvas.filter')

  const breadcrumbPath = pdfPath(walk.active || center || folder || '')

  const copyCurrentPath = useCallback((relative: boolean) => {
    if (!desk.root) return
    const target = relative ? (breadcrumbPath || '.') : joinVaultPath(desk.root, breadcrumbPath)
    void copyText(target).then(() => {
      desk.setIssue(relative ? tr('已复制相对路径：{0}', target) : tr('已复制路径：{0}', target))
    }).catch(e => desk.setIssue(tr('复制路径失败 · {0}', errorText(e))))
  }, [desk, breadcrumbPath])

  const revealCurrentPath = useCallback(() => {
    if (!desk.root) return
    void revealInFinder(breadcrumbPath).catch(e => desk.setIssue(tr('打开目录失败 · {0}', errorText(e))))
  }, [desk, breadcrumbPath])

  const workflowSnapshot = useWorkflowSnapshot(desk.workspaceReady ? desk.root : '',
    mode === 'workflows' || mode === 'agents' ? 'open' : 'closed')
  const records = workflowSnapshot.loadError ? [] : workflowSnapshot.view?.recent ?? []
  const feed = useMemo(() => workflowFeed(workflowSnapshot.loadError ? undefined : workflowSnapshot.view),
    [workflowSnapshot.view,workflowSnapshot.loadError])
  const openRun: OpenRun = record => {
    if (mobile) switchView()
    if (mobile && !record) {
      setWorkflowFocusReq(undefined)
      openWorkflowDesigner()
      return
    }
    openWorkflowDesigner({panel:'activity',workflowId:record?.workflow_id,runId:record?.causation_id})
  }
  const activeRuns = liveWorkflowRuns(records)
  const blocked = activeRuns.filter(r => r.status === 'blocked').length
  const workflowBanner: WorkflowBanner | undefined = activeRuns.length ? {
    summary: blocked ? tr('工作流 · {0} 项待确认', blocked) : tr('工作流 · {0} 项活动执行', activeRuns.length),
    tone: blocked ? 'warn' : 'running',
    detail: activeRuns[0].workflow_id,
    onOpen: () => openWorkflowDesigner({panel: 'activity'}),
  } : undefined

  const paletteCommands = useMemo<CommandItem[]>(() => {
    const defMap = new Map(COMMAND_DEFS.map(d => [d.id, d]))
    const make = (id: CommandId, run: () => void, extra?: Partial<CommandItem>): CommandItem => {
      const def = defMap.get(id)!
      return {
        id, commandId: id, category: def.category, title: def.title(), description: def.description?.(),
        keywords: def.keywords, shortcut: resolveShortcut(id, keybindings), run, ...extra,
      }
    }
    const activeOpenNote = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path || ''
    const relationAnchor = activeOpenNote || center || ''
    const focusDirection = (dir: SpatialDirection) => {
      if (walk.visible.length === 1 && (dir === 'left' || dir === 'right')) {
        const only = walk.visible[0]
        const peers = tabPeers(walk.items, only)
        if (peers.length > 1) {
          const curIdx = Math.max(0, peers.findIndex(p => p.path === activeOpenNote))
          const nextTab = peers[(curIdx + (dir === 'right' ? 1 : -1) + peers.length) % peers.length]
          if (nextTab) walk.switchTab(nextTab.path)
          return
        }
      }
      const target = pickSpatialCard(walk.visible, activeOpenNote, dir)
      if (target) walk.locate(target)
    }

    const items: CommandItem[] = [
      make('palette.open', () => search('', false, 'search')),
      make('palette.commands', () => search('', false, 'commands')),
      make('vault.findByName', () => search('', false, 'files'), {disabled: !desk.root}),
      make('vault.grep', () => search('', false, 'search', 'grep'), {disabled: !desk.root}),
      make('note.relations', () => { setMenu(null); setRelationAnchorOverride(''); setDialog('relations') }, {disabled: !desk.root || !relationAnchor}),
      make('views.picker', () => { setMenu(null); setDialog('views') }, {disabled: !desk.root}),
      make('views.board', openDefaultBoard, {disabled: !kanban.preferred}),
      make('note.findForward', () => { if (activeOpenNote) { setMenu(null); openNoteFind(activeOpenNote, 'forward') } else { setMode('canvas'); setMenu('filter') } }, {disabled: !desk.root}),
      make('note.findBackward', () => { if (activeOpenNote) { setMenu(null); openNoteFind(activeOpenNote, 'backward') } }, {disabled: !desk.root || !activeOpenNote}),
      make('note.findNext', () => stepNoteFind(1), {disabled: !noteFind}),
      make('note.findPrev', () => stepNoteFind(-1), {disabled: !noteFind}),
      make('note.scrollDown', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'scrollDown'), {disabled: !activeOpenNote}),
      make('note.scrollUp', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'scrollUp'), {disabled: !activeOpenNote}),
      make('note.halfPageDown', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'halfPageDown'), {disabled: !activeOpenNote}),
      make('note.halfPageUp', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'halfPageUp'), {disabled: !activeOpenNote}),
      make('note.scrollTop', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'scrollTop'), {disabled: !activeOpenNote}),
      make('note.scrollBottom', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'scrollBottom'), {disabled: !activeOpenNote}),
      make('note.prevHeading', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'prevHeading'), {disabled: !activeOpenNote}),
      make('note.nextHeading', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'nextHeading'), {disabled: !activeOpenNote}),
      make('note.toggleSource', () => activeOpenNote && dispatchNoteMotion(activeOpenNote, 'toggleSource'), {disabled: !activeOpenNote}),
      make('card.left', () => focusDirection('left'), {disabled: walk.visible.length < 1}),
      make('card.right', () => focusDirection('right'), {disabled: walk.visible.length < 1}),
      make('card.up', () => focusDirection('up'), {disabled: walk.visible.length < 2}),
      make('card.down', () => focusDirection('down'), {disabled: walk.visible.length < 2}),
      make('card.switchOpen', () => cycleOpenNotes(1), {disabled: walk.items.filter(c => !c.minimized).length + canvasTerminals.visible.length < 2}),
      make('card.grow', () => runResizeFocused(1), {disabled: !activeOpenNote}),
      make('card.shrink', () => runResizeFocused(-1), {disabled: !activeOpenNote}),
      make('card.fullscreen', runToggleFullscreen, {disabled: !activeOpenNote && !canvasTerminals.visible.length}),
      make('card.center', () => activeOpenNote && walk.locate(activeOpenNote), {disabled: !activeOpenNote}),
      make('card.minimize', () => activeOpenNote && walk.minimize(activeOpenNote), {disabled: !activeOpenNote}),
      make('dock.focus', focusMinimizedDock, {disabled: !desk.root || (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked)}),
      make('dock.restore', restoreFromDock, {disabled: !desk.root || (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked)}),
      make('card.close', () => activeOpenNote && walk.close(activeOpenNote), {disabled: !activeOpenNote}),
      make('sidebar.workflows', () => setMode('workflows'), {disabled: !desk.root}),
      make('workflow.designer', () => openWorkflowDesigner(), {disabled: !desk.root}),
      make('workflow.runs', () => openWorkflowDesigner({panel: 'activity'}), {disabled: !desk.root}),
      make('sidebar.schema', () => openSchema(), {disabled: !desk.root}),
      make('sidebar.toggle', toggleNavCollapsed),
      make('sidebar.views', () => { setMode('canvas'); setCanvasExplorer(!canvasExplorer) }, {disabled: !desk.root}),
      make('sidebar.terminal', () => setMode('agents'), {disabled: !desk.root, context: terminals.summary || undefined}),
      make('terminal.toggle', () => void toggleWorkspaceTerminal(), {disabled: !desk.root}),
      make('terminal.open', () => void openShellTerminal(), {disabled: !desk.root}),
      make('terminal.toCanvas', () => void placeTerminalOnCanvas(), {disabled: !desk.root}),
      make('terminal.escapeFocus', toggleCanvasTerminalFocus),
      make('agent.workspace', openWorkspaceAgent, {disabled: !desk.root}),
      make('agent.personal', openPersonal),
      make('agent.usage', () => { setMenu(null); setDialog('usage') }),
      make('git.pull', () => void runGitQuickAction('pull'), {disabled: !desk.root}),
      make('git.commit', () => { setMenu(null); setDialog('git') }, {disabled: !desk.root}),
      make('git.diff', () => { setMenu(null); setDialog('gitDiff') }, {disabled: !desk.root}),
      make('git.push', () => void runGitQuickAction('push'), {disabled: !desk.root}),
      make('canvas.tile', runTileCommand, {disabled: !desk.root || (!walk.visible.length && !canvasTerminals.visible.length && !panel?.rect)}),
      make('canvas.dockAll', () => { walk.minimizeAll(); canvasTerminals.minimizeAll(); panel?.minimize() }, {disabled: !desk.root || (!walk.visible.length && !canvasTerminals.visible.length && !panel?.rect)}),
      make('canvas.restoreAll', () => { walk.restoreAll(); canvasTerminals.restoreAll(); if (panel?.docked) panel.restore() }, {disabled: !desk.root || (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked)}),
      make('canvas.graph', () => { setMode('canvas'); setCanvasOption('graph', !graph) }, {disabled: !desk.root, context: graph ? tr('已开启') : tr('已关闭')}),
      make('canvas.filter', () => { setMode('canvas'); setMenu('filter') }, {disabled: !desk.root}),
      make('note.create', () => desk.file('create', folder), {disabled: !desk.root}),
      make('note.copyPath', () => copyCurrentPath(false), {disabled: !desk.root}),
      make('note.copyRelPath', () => copyCurrentPath(true), {disabled: !desk.root || !breadcrumbPath}),
      make('note.revealInFinder', revealCurrentPath, {disabled: !desk.root}),
      make('folder.create', () => desk.file('mkdir', folder), {disabled: !desk.root || !native}),
      make('canvas.back', () => walk.step(-1), {disabled: !desk.root || walk.index <= 0}),
      make('canvas.forward', () => walk.step(1), {disabled: !desk.root || walk.index >= walk.history.length - 1}),
      make('canvas.searchReplace', () => desk.file('replace', ''), {disabled: !desk.root || !native}),
      make('group.new', () => setGroupAction({type: 'new'}), {disabled: !desk.root}),
      make('workspace.reopen', () => {
        try {
          const entry = readVisits(localStorage.getItem(visitsKey(desk.root))).closed.find(e => cards.has(e.path))
          if (entry) addCard(entry.path)
          else desk.setIssue(tr('没有可重新打开的笔记'))
        } catch (e) { desk.setIssue(errorText(e)) }
      }, {disabled: !desk.root}),
      make('workspace.inbox', () => { setMenu(null); setDialog('inbox') }, {disabled: !desk.root}),
      make('workspace.history', () => openHistory('opened'), {disabled: !desk.root}),
      make('workspace.notes', () => { setMenu(null); setDialog('workspaceNotes') }, {disabled: !desk.root}),
      make('group.prev', () => cycleGroup(-1), {disabled: !desk.root || groups.length < 2}),
      make('group.next', () => cycleGroup(1), {disabled: !desk.root || groups.length < 2}),
      make('group.moveLeft', () => moveFocusedToAdjacentGroup(-1), {disabled: !desk.root || groups.length < 2}),
      make('group.moveRight', () => moveFocusedToAdjacentGroup(1), {disabled: !desk.root || groups.length < 2}),
      make('vault.switch', showLibrary),
      make('vault.reindex', () => void submitIndex('reindex'), {disabled: !desk.root || submitting}),
      make('settings.keybindings', () => openSettings('shortcuts')),
      make('sidebar.settings', () => setMode('settings')),
      make('theme.toggle', toggleThemeMode, {context: theme === 'dark' ? tr('深色') : theme === 'light' ? tr('浅色') : tr('跟随系统')}),
      make('help.shortcuts', () => setDialog('help')),
    ]

    if (desk.root) {
      groups.forEach((g, idx) => {
        const current = g.id === group.id
        const label = g.name || tr('默认')
        items.push({
          id: `group.switch:${g.id}`, category: 'workspace', title: tr('切换工作组：{0}', label),
          description: tr('{0} 张卡片', g.walk.items.length), keywords: ['group', 'workspace', 'switch', label],
          shortcut: idx < 9 ? `Alt+Digit${idx + 1}` : undefined,
          context: current ? tr('当前') : undefined,
          run: () => { selectGroup(g.id); setMode('workspace') },
        })
      })
    }

    if (native && recent.length > 1) {
      for (const p of recent) {
        if (!p || p === desk.root) continue
        const name = p.split(/[\\/]/).filter(Boolean).at(-1) || p
        items.push({
          id: `vault.open:${p}`, category: 'workspace', title: tr('切换知识库：{0}', name), description: p,
          keywords: ['vault', 'workspace', 'switch', name, p],
          run: () => void changeLibrary(() => Desktop.openRecent(p)),
        })
      }
    }

    return items
  }, [
    keybindings, desk, cards, addCard, terminals.summary, toggleNavCollapsed,
    runTileCommand, walk, canvasTerminals, panel, openDefaultBoard, graph, folder, submitting, theme, toggleThemeMode,
    groups, group.id, selectGroup, cycleGroup, moveFocusedToAdjacentGroup, recent, openWorkflowDesigner, openSettings,
    setCanvasOption, search, openHistory, openPersonal, noteFind, openNoteFind, stepNoteFind, dispatchNoteMotion,
    breadcrumbPath, copyCurrentPath, revealCurrentPath, setMode, openSchema, canvasExplorer, setCanvasExplorer,
  ])

  const boundSequences = useMemo<BoundSequence[]>(() => {
    const list: BoundSequence[] = []
    for (const cmd of paletteCommands) {
      if (cmd.disabled || !cmd.shortcut) continue
      const strokes = expandSequence(cmd.shortcut, leaderKey)
      if (strokes.length) list.push({id: cmd.id, strokes, label: cmd.title})
    }
    return list
  }, [paletteCommands, leaderKey])

  boundSequencesRef.current = boundSequences
  runByIdRef.current = useMemo(() => new Map(paletteCommands.map(c => [c.id, c.run])), [paletteCommands])

  const whichKeyHints = useMemo(() => buildWhichKeyHints(pendingStrokes, boundSequences, leaderKey), [pendingStrokes, boundSequences, leaderKey])
  const searchCommands = useMemo(() => paletteCommands.filter(c => c.id !== 'palette.open' && c.id !== 'palette.commands'), [paletteCommands])

  const inboxView = (<HerdrInbox detached={mode !== 'canvas'} inbox={inbox} walk={walk} terminals={canvasTerminals} agents={agents} onUsage={() => setDialog('usage')}
        open={dialog === 'inbox'} onOpenChange={nextOpen => {
          if (!nextOpen) { inbox.setTarget(''); inbox.setTargetMachine(undefined) }
          if (nextOpen) setMenu(null)
          setDialog(current => nextOpen ? 'inbox' : current === 'inbox' ? null : current)
        }} />)
  const canvasControls = (
    <>
      <button className="icon-button" aria-label={tr('打开默认看板')} disabled={!kanban.preferred}
        data-active={!!panel?.rect && panel.name === kanban.preferred?.name} aria-keyshortcuts={toAriaKeyShortcuts(boardCombo, leaderKey)}
        title={kanban.preferred ? withShortcutHint(tr('打开看板 · {0}', kanban.preferred.name), boardCombo, leaderKey) : tr('暂无可用的看板视图')}
        onClick={openDefaultBoard}><Icon name="kanban" /></button>
      <button className="icon-button filter-button" aria-label={tr('筛选')} aria-expanded={menu === 'filter'} data-active={hasFilter}
        aria-keyshortcuts={toAriaKeyShortcuts(filterCombo, leaderKey)}
        title={withShortcutHint(tr('筛选'), filterCombo, leaderKey)} onClick={() => setMenu(menu === 'filter' ? null : 'filter')}><Icon name="funnel" /></button>
      {menu === 'filter' && (
        <div className="popover filters" role="group" aria-label={tr('筛选笔记')}>
          <header><strong>{tr('筛选笔记')}</strong><button className="text-button" disabled={!hasFilter} onClick={clear}>{tr('重置')}</button></header>
          <label className="map-filter"><Icon name="search" /><input ref={filterInput} aria-label={tr('过滤笔记')} placeholder={tr('名称或路径')} value={query} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) setMenu(null) }} onChange={(e) => setScope({query: e.target.value})} /></label>
          {nodeTypes.length > 1 && <label>{tr('笔记类型')}<select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">{tr('全部类型')}</option>{nodeTypes.map((t) => <option key={t} value={t}>{nodeTypeLabel(t)}</option>)}</select></label>}
          <label>{tr('关系')}<select value={relation} onChange={(e) => setScope({relation: e.target.value})}><option value="">{tr('全部关系')}</option>{relations.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
          <label>{tr('隐藏孤立节点')}<input type="checkbox" checked={connected || !!relation} disabled={!!relation} onChange={(e) => setScope({connected: e.target.checked})} /></label>
        </div>
      )}
      {inboxView}
    </>
  )

  const scopeTitle = center ? cards.get(center)?.title || tr('关联笔记') : folder.split('/').at(-2)
  const vaultLabel = useMemo(() => {
    if (status?.name) return status.name
    if (!desk.root) return ''
    return desk.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || desk.root
  }, [status?.name, desk.root])
  const gitBarQuery = useQuery<GitStatus>({
    queryKey: ['git-status-bar', desk.root, revision],
    networkMode: 'always',
    gcTime: 0,
    placeholderData: (previous, q) => q?.queryKey[1] === desk.root ? previous : undefined,
    queryFn: ({signal}) => gitApi.status(signal),
    enabled: !!desk.root,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  })
  const gitBar = gitBarQuery.data
  const portable = usePortableWorkspace(walk, desk, gitBar)
  usePdfIndex(mobile ? '' : desk.root)
  useBackgroundReview(desk.root, revision, !mobile && !indexBusy && portable.pull.isSuccess)
  const afterGit = () => { refresh(); void portable.file.refetch() }
  const gitSync = useGitSync(desk.root, gitBar, desk.drafts.unsaved, closing || portable.pull.isFetching || portable.saving || switchBusy || !!desk.job || dialog === 'git' || dialog === 'gitDiff', afterGit)

  const showGroup = useCallback((action: GroupAction) => { setMenu(null); setGroupAction(action) }, [])
  const organize = useCallback((path: string) => showGroup({type: 'transfer', path}), [showGroup])
  const pulling = portable.pull.isPending && !gitBarQuery.error
  const loadingGraph = (loading || status?.indexing) && !data.nodes.length

  const board = {walk, cards, kanban: panel, links, revision, search, local, create: (point?: {x: number; y: number}) => desk.newNote(folder, {point}), organize, agents, terminals: canvasTerminals, moveTerminalToGroup, replies}

  function pickAgent(key: string, origin?: DOMRect) {
    if (mode === 'workflows' && !workflowGuard.canDiscard()) return
    setPhoneNavOpen(false)
    setMenu(null)
    setSpotlight(origin)
    setSelectedAgentKey(key)
    setMode('agents')
  }
  const openInboxSession = (row: HerdrInboxItem) => {
    restoreSession(inboxKey(row.terminal))
    pickAgent(agentKey(walk.root,row))
  }
  function launchSession(kind: 'agent' | 'terminal') {
    pickAgent(kind)
  }

  const openSourceNote = useCallback((path: string) => {
    setMenu(null)
    closeDrawer()
    if (mode === 'canvas') replies.openSource(path)
    else addCard(path)
  }, [closeDrawer, mode, replies, addCard])

  const makeAssistant = (drawer: boolean, tools: React.ReactNode) => (
    walk.root ? (
      <PersonalCanvas value={{...replies, placeReply: message => { setMode('canvas'); replies.placeReply(message) }}}>
        <PersonalAgentPanel
          key={JSON.stringify([walk.root, botId])}
          vaultRoot={walk.root}
          activeNote={activeNote}
          groupId={group.id}
          selection={personalSelection}
          clearSelection={() => setPersonalSelection('')}
          drafts={draftsFor(botId)}
          tools={tools}
          onNew={launchSession}
          followTask={followTask}
          hasPendingNote={desk.drafts.hasPending}
          close={drawer ? closeAssistant : undefined}
          openNote={openSourceNote}
        />
      </PersonalCanvas>
    ) : (
      <div className="plot-message"><Spinner /></div>
    )
  )

  const botView = (drawer = false) => (
    <CommandCenterView
      assistant={tools => makeAssistant(drawer, tools)}
      opsOpen={!drawer && opsRailOpen && !compactNav}
      onToggleOps={() => {
        if (opsRailOpen && !compactNav) {
          setOpsRailOpen(false)
        } else {
          if (navCollapsed) setNavCollapsed(false)
          setOpsRailOpen(true)
        }
      }}
      close={drawer ? closeAssistant : undefined}
      inbox={inbox}
      onOpenSession={openInboxSession}
      onOpenAgents={() => {setSelectedAgentKey(''); if (fullView) switchView(); setMode('agents')}}
    />
  )

  const vaultHeading = <VaultHeading name={vaultLabel} onManage={() => openSettings('vault')}/>
  const editView = (view: SchemaView) => {openView(view); setSearchExpand(true)}
  const vaultViews = <VaultViews views={desk.info.views} onBoard={openBoard} onEdit={editView}/>
  const browseLibrary = () => {
    setSchemaExplainPath(undefined)
    setKnowledgeTab('explorer')
    setMode('knowledge')
  }
  const groupBar = <GroupBar
    inWorkspace={mode === 'workspace'}
    live={agents.herdr}
    background={inbox.background}
    walk={walk}
    cards={cards}
    show={showGroup}
    history={openHistory}
    saveSnapshot={target => {
      try {
        quickSnapshot(walk, canvasTerminals, target)
        desk.setIssue(tr('已保存工作区快照 · {0}', target.name))
      } catch (e) { desk.setIssue(tr('快照保存失败 · {0}', errorText(e))) }
    }}
    expanded={menu === 'notes'}
    setExpanded={o => setMenu(o ? 'notes' : null)}
    onDropTerminal={moveTerminalToGroup}
  />
  const projectSpace: ProjectSpace = {
    walk, board,
    enter: (id, path, session) => {
      const target = walk.groups.find(g => g.id === id)
      if (!target) return
      setWorkspaceSession(session && sessionTab(session))
      if (path) walk.applyWorkspaceAction({action:'open', name:target.name, paths:[path], focus:path})
      else walk.selectGroup(id)
      if (mobile) switchView()
      setMenu(null)
      setMode('workspace')
    },
    manage: () => { setSelectedAgentKey(''); if (fullView) switchView(); setMode('agents') },
    launch: () => launchSession('agent'),
  }
  if (mobilePending && !welcome && !loadError) {
    return (
      <main className="mobile-shell mdeck-shell" aria-busy="true">
        <div className="plot-message"><Spinner /></div>
      </main>
    )
  }
  if (mobile) {
    return (
      <Desk value={desk}><MachineContext value={machines}><ZedEnabled value={false}>
        <MobileShell
          key={JSON.stringify([walk.root, inboxRequest])}
          view={view}
          vault={vaultLabel}
          walk={walk}
          refreshLayout={portable.refresh}
          projectSpace={projectSpace} feed={feed} openRun={openRun}
          openBot={() => { switchView(); setMode('command') }}
          onOpenMode={next => { switchView(); setMode(next) }}
          onOpenSearch={() => { switchView(); search() }}
          onToggleTheme={() => setTheme(isDark ? 'light' : 'dark')}
          isDark={isDark}
          noteCount={data.nodes.length}
          machineLabel={hostLabel(machines.host)}
          agents={agents}
          inbox={inbox}
          mcp={mcpStatus}
          issue={indexIssue || desk.issue || portable.openError || (portable.file.error && errorText(portable.file.error)) || gitSync.outcome?.error}
          retryPull={gitBarQuery.error || portable.pull.error
            ? () => void (gitBarQuery.error ? gitBarQuery.refetch() : portable.pull.refetch()) : undefined}
        />
      </ZedEnabled></MachineContext></Desk>
    )
  }

  const workbenchSidebar = !!desk.root && !narrow && wideDesktop && !compactNav && (
    mode === 'workspace' ||
    mode === 'canvas' ||
    mode === 'workflows' ||
    mode === 'projects' ||
    mode === 'knowledge' ||
    mode === 'settings' ||
    (mode === 'command' && opsRailOpen)
  )

  return (
    <Desk value={desk}><MachineContext value={machines}><ZedEnabled value={!narrow && !isMobileClient()}>
      <SidebarSlotContext value={workbenchSidebar ? sidebarHost : null}>
      <ProjectHub defaultBoard collapsed={compactNav} space={projectSpace} active={mode === 'projects'} inbox={inbox} navigate={() => setMode('projects')}
        openNote={openSourceNote} follow={(note,agent) => {followTask(note,agent); setMode('command')}}>
      {mode !== 'canvas' && inboxView}
      {closing && <div className="vault-transition" role="status"><span>{tr('正在保存并结束当前工作区…')}</span></div>}

      <div className="app" data-mode={mode} data-welcome={welcome} data-collapsed={!!desk.root && compactNav} inert={closing}>
        <NavSidebar
          phone={narrow}
          workbench={workbenchSidebar}
          onSlotHost={setSidebarHost}
          noteCount={data.nodes.length}
          machineLabel={hostLabel(machines.host)}
          workspace={groupLabel(group)} feed={feed} workflowError={!!workflowSnapshot.loadError}
          mode={mode}
          onSelectMode={(next: WorkspaceMode) => {
            if (mode === 'workflows' && next !== mode && !workflowGuard.canDiscard()) return
            if (fullView && next === 'agents') {
              setPhoneNavOpen(false)
              setMenu(null)
              setWorkspaceSession(undefined)
              switchView()
              setMode('agents')
              return
            }
            setPhoneNavOpen(fullView && next === 'agents')
            setMenu(null)
            setWorkspaceSession(undefined)
            if (next === 'workflows' && feed.first && mode !== 'workflows') {
              openRun(feed.first)
              return
            }
            if (next === 'knowledge') return browseLibrary()
            if (next === 'workflows') setWorkflowFocusReq(undefined)
            setMode(next)
          }}
          collapsed={!!desk.root && compactNav}
          onToggleCollapse={fullView ? () => setPhoneNavOpen(value => !value) : toggleNavCollapsed}
          vaultLabel={vaultLabel}
          hasVault={!!desk.root}
          onOpenSearch={() => search()}
          onOpenVaultSettings={() => { if (mode !== 'workflows' || workflowGuard.canDiscard()) openSettings('vault') }}
          onToggleTheme={toggleThemeMode}
          onMobile={fullView ? () => { if (mode !== 'workflows' || workflowGuard.canDiscard()) switchView() } : undefined}
          isDark={isDark}
          indexIssue={!!indexIssue}
          branch={gitBar?.is_repo ? gitBar.branch : undefined}
          connection={mcpStatus.summary.label}
          connectionDetails={[
            hostLabel(machines.host), machines.host.online ? tr('已连接') : tr('未连接'),
            terminals.summary, mcpStatus.summary.tooltip,
          ].filter(Boolean).join(' · ')}
          onOpenMcp={() => { if (mode !== 'workflows' || workflowGuard.canDiscard()) openSettings('mcp') }}
          coordinator={desk.root ? {
            list: <AgentList key={walk.root} walk={walk} inbox={inbox} agents={agents}
              selected={mode === 'agents' ? selectedAgentKey : ''} collapsed={compactNav} pick={pickAgent}
              feed={feed} onUsage={() => setDialog('usage')} onLog={() => setDialog('inbox')}/>,
            onNewAgent: () => pickAgent('agent'),
            onNewTerminal: () => pickAgent('terminal'),
            onUsage: () => setDialog('usage'),
            onOpenRun: openRun,
          } : undefined}
        />

        <div className="app-shell">
          <div className="app-main-row">
            {welcome && mode !== 'settings' ? (
              <WelcomeView
                vaultError={vaultError}
                indexIssue={indexIssue}
                {...vaultControls}
              />
            ) : mode === 'settings' ? (
              <section className="stage" aria-label={tr('应用设置')}>
                <SettingsPanel
                  key={'settings-' + desk.root}
                  tab={settingsTab}
                  setTab={setSettingsTab}
                  walk={walk}
                  agents={agents}
                  mcpStatus={mcpStatus}
                  inbox={inbox}
                  openSessions={machine => { inbox.setTarget(''); inbox.setTargetMachine(machine); setDialog('inbox') }}
                  vault={{
                    ...indexProps,
                    ...vaultControls,
                    error: vaultError,
                    openGit: () => setDialog('git'),
                    openSchema: () => openSchema(),
                    openHelp: () => setDialog('help'),
                  }}
                  appearance={<Appearance />}
                />
              </section>
            ) : mode === 'command' ? (
              botView()
            ) : mode === 'agents' ? (
              <AgentsWorkspace
                key={desk.root}
                workflows={records}
                refreshWorkflows={workflowSnapshot.refresh}
                space={projectSpace}
                agents={agents}
                inbox={inbox}
                feed={feed}
                openRun={openRun}
                motion={motion}
                spotlight={spotlight} setSpotlight={setSpotlight}
                selected={selectedAgentKey}
                pick={pickAgent}
                sidebarCollapsed={!!desk.root && compactNav}
                onToggleSidebar={fullView ? () => setPhoneNavOpen(value => !value) : toggleNavCollapsed}
              />
            ) : mode === 'projects' ? (
              <section className="stage" aria-label={tr('项目与任务')}>
                <div className="projects-embedded">
                  <ProjectWorkspace />
                </div>
              </section>
            ) : mode === 'workflows' ? (
              <section className="stage" aria-label={tr('工作流')}>
                <div className="workflow-embedded">
                  <WorkflowDesigner
                    key={desk.root}
                    phone={narrow}
                    focusRequest={workflowFocusReq}
                    onOpenNote={addCard}
                    onDirtyChange={workflowGuard.onDirtyChange}
                    close={() => { if (fullView) switchView(); setMode('agents') }}
                  />
                </div>
              </section>
            ) : mode === 'knowledge' ? (
              <KnowledgeWorkspace
                data={data}
                folders={desk.info.folders}
                vaultHeading={vaultHeading} views={vaultViews}
                onEditView={editView} collapsed={compactNav}
                folder={folder}
                kind={kind}
                selectFolder={chooseFolder}
                setKind={setKind}
                onOpenNote={addCard}
                onFocusLocal={local}
                onNewNote={() => desk.file('create', folder)}
                tab={knowledgeTab}
                setTab={next => {
                  setKnowledgeTab(next)
                  setSchemaExplainPath(undefined)
                }}
                explainPath={schemaExplainPath}
              />
            ) : mode === 'workspace' ? (
              <TabWorkspace key={walk.root} board={board} groups={groupBar}
                rows={inbox.rows} stale={inbox.query.isError} session={workspaceSession} setSession={setWorkspaceSession}
                refresh={() => { void agents.refreshHerdr(); void inbox.query.refetch() }}
                markTarget={markTarget} setMarkTarget={setMarkTarget}
                onCanvas={() => { setWorkspaceSession(undefined); setMode('canvas') }}
                vaultHeading={vaultHeading} views={vaultViews} collapsed={compactNav}
                onLibrary={browseLibrary} onProjects={() => setMode('projects')} />
            ) : (
              /* Canvas Mode */
              <main
                className="workspace"
                onDragOverCapture={replies.onDrag}
                onDropCapture={replies.onDrag}
              >
                {workbenchSidebar && !!sidebarHost && <SidebarSlot active>
                  <aside className="canvas-sidebar context-pane" aria-label={tr('画布导航')}>
                    <div className="canvas-sb-group">
                      <label className="canvas-sb-picker">
                        <span>{groupLabel(group)}</span>
                        <Icon name="down" />
                        <select aria-label={tr('所有工作组')} value={group.id} onChange={e => walk.selectGroup(e.target.value)}>
                          {walk.groups.map(g => <option key={g.id} value={g.id}>{groupLabel(g)}</option>)}
                        </select>
                      </label>
                      <Button onClick={() => setMode('workspace')}>{tr('标签视图')}</Button>
                    </div>
                    <div className="canvas-sb-head">
                      <h3><span>{tr('画布卡片')}</span><em className="ui-meta">{walk.items.length + canvasTerminals.items.length}</em></h3>
                      <IconButton size="sm" label={tr('添加笔记')} icon={<Icon name="plus" />} onClick={() => search()} />
                    </div>
                    <div className="canvas-sb-list">
                      {!walk.items.length && !canvasTerminals.items.length && <p className="canvas-sb-empty">{tr('这个工作组还没有打开的卡片')}</p>}
                      {walk.items.map(card => {
                        const title = cards.get(card.path)?.title || card.path.split('/').at(-1)!
                        const active = card.path === walk.active
                        return <div key={card.path} className="canvas-sb-row" data-current={active}>
                          <button type="button" className="canvas-sb-open" title={card.path} aria-current={active || undefined}
                            onClick={() => walk.locate(card.path)}>
                            <span>{title}</span>
                            <small className="ui-meta">{card.path.toLowerCase().endsWith('.pdf') ? 'PDF' : tr('笔记')}</small>
                          </button>
                          <IconButton className="row-actions" size="sm" label={tr('关闭 {0}', title)} icon={<Icon name="close" />}
                            onClick={() => walk.close(card.path)} />
                        </div>
                      })}
                      {canvasTerminals.items.map(term => (
                        <div key={term.id} className="canvas-sb-row" data-current={false}>
                          <button type="button" className="canvas-sb-open" title={term.title || tr('终端')}
                            onClick={() => canvasTerminals.activate(term.id)}>
                            <span>{term.title || tr('终端')}</span>
                            <small className="ui-meta">{tr('会话')}</small>
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="canvas-sb-foot">
                      <Button onClick={() => {
                        try {
                          quickSnapshot(walk, canvasTerminals, group)
                          desk.setIssue(tr('已保存工作区快照 · {0}', groupLabel(group)))
                        } catch (e) { desk.setIssue(tr('快照保存失败 · {0}', errorText(e))) }
                      }}>{tr('保存快照')}</Button>
                    </div>
                  </aside>
                </SidebarSlot>}
                <div className="workspace-body">
                  <div className="canvas-split">
                    {canvasExplorer && (
                      <CanvasExplorer>
                        <Library
                          key={JSON.stringify([walk.root, group.id])}
                          data={data}
                          active={walk.active}
                          openNote={path => {
                            addCard(path)
                            if (walk.items.length) walk.locate(path)
                          }}
                          focus={local}
                          view={sidebarView ?? undefined}
                          viewDays={viewDays}
                          setViewDays={setViewDays}
                          selectView={selectView}
                          folder={folder}
                          selectFolder={chooseFolder}
                          kind={kind}
                          setKind={setKind}
                          onBoard={openBoard}
                          onEditView={v => { openView(v); setSearchExpand(true) }}
                          onNewView={() => search('', true)}
                        />
                      </CanvasExplorer>
                    )}

                    <div className="canvas-stage">
                      <header className="workspace-heading">
                        {breadcrumbPath && <span className="stage-path ui-meta" title={breadcrumbPath}>{breadcrumbPath}</span>}
                        <IconButton
                          size="sm"
                          label={canvasExplorer ? tr('收起目录栏') : tr('展开目录栏')}
                          pressed={canvasExplorer}
                          onClick={() => setCanvasExplorer(!canvasExplorer)}
                          icon={<Icon name="views" />}
                        />
                        {groupBar}
                        <div className="stage-actions">
                          <Button onClick={() => setMode('workspace')}>{tr('标签页')}</Button>
                          <IconButton
                            size="sm"
                            label={graph ? tr('关闭脑图') : tr('开启脑图')}
                            pressed={graph}
                            onClick={() => setCanvasOption('graph', !graph)}
                            icon={<Icon name="network" />}
                          />
                          <Button
                            ref={assistantTrigger}
                            aria-expanded={canvasDrawer}
                            variant={canvasDrawer ? 'subtle' : 'ghost'}
                            onClick={() => {
                              captureSelection()
                              setCanvasDrawer(!canvasDrawer)
                            }}
                          >
                            {tr('助手')}
                          </Button>
                        </div>
                      </header>
                      {!!(walk.docked.length || canvasTerminals.docked.length || panel?.docked) && <WalkDock board={board} />}

                      <section className="map-area"
                        aria-label={tr('无限画布')}
                        data-grid={grid}
                        onPointerDownCapture={e => {
                          if (pendingStrokes.length && !(e.target as HTMLElement).closest('.which-key-hud')) clearPendingSeq()
                        }}
                      >
                        {(center || folder || hasFilter) && (
                          <div className="scope-tools">
                            {(center || folder) && (
                              <button className="scope-pill" title={tr('上一步')} onClick={() => center ? back() : chooseFolder('')}>
                                <span>{scopeTitle}</span>
                              </button>
                            )}
                            {center && <button className="scope-pill" onClick={() => chooseFolder('')}>{tr('返回全局')}</button>}
                            {hasFilter && (
                              <button className="scope-pill" title={tr('清除筛选')} aria-label={tr('清除筛选')} onClick={clear}>
                                <span>{!visible.nodes.length && tr('无匹配 · ')}{[query, kind && nodeTypeLabel(kind), relation, connected && !relation && tr('隐藏孤立节点')].filter(Boolean).join(' · ')}</span>
                                <Icon name="close" />
                              </button>
                            )}
                          </div>
                        )}

                        {loadError ? (
                          <div className="plot-message" role="alert">
                            <Icon name="network" />
                            <p>{loadError}</p>
                            <Button onClick={() => setGraphRetry(v => v + 1)}>{tr('重新读取')}</Button>
                          </div>
                        ) : pulling ? (
                          <div className="plot-message" role="status">{tr('正在拉取…')}</div>
                        ) : loadingGraph ? (
                          <div className="plot-message" role="status">{status?.indexing ? tr('正在索引当前文件夹…') : tr('正在读取图谱…')}</div>
                        ) : (
                          <>
                            <KanbanTasks
                              root={walk.root}
                              visible={!!panel?.rect}
                              open={(task, target) => {
                                if (target) followTask(task, target)
                                else draftsFor(botId).openBoardNote(task, tr('请梳理「{0}」的进展和下一步。', task.title))
                                setPersonalSelection('')
                                setMenu(null)
                                setCanvasDrawer(true)
                                window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.personal-composer textarea')?.focus())
                              }}
                            >
                              <GlobalCanvas
                                key={walk.root}
                                markTarget={markTarget}
                                setMarkTarget={setMarkTarget}
                                {...visible}
                                center={center}
                                board={board}
                                canvasControls={canvasControls}
                                motion={motion}
                                showGraph={graph}
                                labels={labels}
                                minimap={minimap}
                                grid={grid}
                              />
                            </KanbanTasks>
                            {!visible.nodes.length && !walk.items.length && !replies.items.length && (
                              <div className="plot-message">
                                <Icon name="network" />
                                <h2>{data.nodes.length ? tr('没有匹配的笔记') : tr('还没有已索引的笔记')}</h2>
                                {!!data.nodes.length && <Button onClick={() => (hasFilter ? clear() : chooseFolder(''))}>{tr('清除筛选')}</Button>}
                              </div>
                            )}
                          </>
                        )}
                      </section>
                    </div>
                  </div>

                  {canvasDrawer && (
                    <aside className="assistant-drawer" aria-label={tr('个人助手侧边栏')}>
                      {botView(true)}
                    </aside>
                  )}

                  {agents.bubbleId && <ReadingAssistant board={board} controller={agents} />}
                </div>
              </main>
            )}
          </div>

        </div>

        {whichKeyHints.length > 0 && (
          <aside
            className="which-key-hud"
            aria-label={tr('按键序列提示')}
            onMouseEnter={() => {
              whichKeyHovered.current = true
              window.clearTimeout(seqTimer.current)
              seqTimer.current = undefined
            }}
            onMouseLeave={() => {
              whichKeyHovered.current = false
              if (pendingStrokes.length) scheduleSeqTimeout()
            }}
          >
            <header className="which-key-head">
              <div className="which-key-prefix">
                {pendingStrokes.map((s, idx) => (
                  <span className="which-key-crumb" key={`${s}-${idx}`}>
                    {idx > 0 && <i aria-hidden="true">›</i>}
                    <kbd>{formatCombo(s === leaderKey ? '<Leader>' : s, leaderKey)}</kbd>
                  </span>
                ))}
              </div>
              <div className="which-key-meta">
                <button type="button" className="which-key-guide" onClick={() => { clearPendingSeq(); setDialog('help') }}>
                  {tr('g ? 教程')}
                </button>
                <span className="which-key-esc">Esc</span>
              </div>
            </header>
            <div className="which-key-grid">
              {whichKeyHints.map(item => (
                <button
                  key={item.stroke}
                  type="button"
                  className="which-key-item"
                  data-group={item.isGroup || undefined}
                  onClick={() => {
                    const res = stepSequence(pendingStrokes, item.stroke, boundSequences)
                    if (res.status === 'match') { clearPendingSeq(); runByIdRef.current.get(res.id)?.() }
                    else if (res.status === 'pending') { setPendingStrokes(res.strokes); scheduleSeqTimeout() }
                  }}
                >
                  <kbd>{item.keyLabel}</kbd>
                  <i className="which-key-sep" aria-hidden="true">›</i>
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </aside>
        )}

        {groupAction && <GroupDialog action={groupAction} walk={walk} cards={cards} close={() => setGroupAction(null)} />}
        {dialog === 'help' && <HelpModal close={() => setDialog(null)} onCustomize={() => openSettings('shortcuts')} />}
        {dialog === 'relations' && (relationAnchorOverride || walk.active || walk.visible[0]?.path || center) && (
          <RelationPicker
            initialPath={relationAnchorOverride || walk.active || walk.visible[0]?.path || center || ''}
            nodes={cards}
            edges={data.edges}
            openPaths={new Set(walk.items.filter(c => !c.minimized).map(c => c.path))}
            onOpen={(target, from) => { setMenu(null); if (mode !== 'canvas') setMode('workspace'); walk.open(target, from); closeDrawer() }}
            close={() => { setRelationAnchorOverride(''); setDialog(null) }}
          />
        )}
        {dialog === 'views' && desk.root && (
          <QuickViewPicker
            views={desk.info.views}
            nodes={cards}
            nodeList={data.nodes}
            activeNote={walk.active || center || ''}
            openPaths={new Set(walk.items.filter(c => !c.minimized).map(c => c.path))}
            revision={revision}
            onOpen={(target, keepOpen) => {
              setMenu(null); if (mode !== 'canvas') setMode('workspace'); walk.open(target); if (!keepOpen) closeDrawer()
            }}
            onInspectRelations={target => { setRelationAnchorOverride(target); setDialog('relations') }}
            onBoard={openBoard}
            onEditView={v => openView(v)}
            onCreateView={() => search('', true, 'search')}
            close={() => setDialog(null)}
          />
        )}
        {dialog === 'workspaceHistory' && desk.root && (
          <WorkspaceHistory
            key={JSON.stringify([walk.root, group.id])}
            walk={walk}
            terminals={canvasTerminals}
            portable={portable}
            git={gitBar}
            live={agents.herdr}
            initialTab={historyTab}
            remove={groupId => showGroup({type: 'delete', groupId})}
            cards={cards}
            close={() => setDialog(null)}
          />
        )}
        {dialog === 'workspaceNotes' && desk.root && (
          <WorkspaceNotePicker
            groupName={group.name}
            items={walk.items}
            activePath={walk.active || ''}
            nodes={cards}
            onFocus={path => { setMenu(null); if (mode !== 'canvas') setMode('workspace'); walk.locate(path); closeDrawer() }}
            onDelete={path => walk.close(path)}
            onToggleMinimize={card => (card.minimized ? walk.locate(card.path) : walk.minimize(card.path))}
            onInspectRelations={target => { setRelationAnchorOverride(target); setDialog('relations') }}
            close={() => setDialog(null)}
          />
        )}
        {dialog === 'usage' && (
          <AgentUsageModal
            walk={walk}
            close={() => setDialog(null)}
            onOpenWorkspaceAgent={desk.root ? openWorkspaceAgent : undefined}
          />
        )}
        {dialog === 'git' && desk.root && (
          <GitCommitModal
            key={gitSync.key || desk.root}
            sync={gitSync}
            query={gitBarQuery}
            close={() => setDialog(null)}
            onPulled={afterGit}
            onMessage={msg => desk.setIssue(msg)}
            onOpenDiff={() => setDialog('gitDiff')}
          />
        )}
        {dialog === 'gitDiff' && desk.root && (
          <GitDiffModal
            close={() => setDialog(null)}
            onOpenNote={path => addCard(path)}
            onOpenCommit={() => setDialog('git')}
          />
        )}
        {dialog === 'search' && (
          <CommandPalette
            key={searchView ? 'view:' + searchView.name : `tag:${searchTag}:${searchExpand}:${searchMode}:${searchTextMode || ''}`}
            initialTag={searchTag}
            initialView={searchView}
            initialQuickView={sidebarView?.name || ''}
            initialExpanded={searchExpand}
            initialMode={searchMode}
            initialTextMode={searchTextMode}
            activeNote={walk.active || center || ''}
            openPaths={new Set(walk.items.filter(c => !c.minimized).map(c => c.path))}
            commands={searchCommands}
            workflowBanner={workflowBanner}
            board={board}
            chooseWorkspace={hit => {
              if (hit.kind === 'group') { selectGroup(hit.id); setMode('workspace') }
              if (hit.kind === 'terminal') {
                setMode('canvas')
                canvasTerminals.restore(hit.id)
                window.requestAnimationFrame(() => focusCanvasTerminalById(hit.id))
              }
              if (hit.kind === 'pdf' || hit.kind === 'mark') {
                canvasTerminals.deactivate()
                addCard(hit.kind === 'pdf' && hit.page ? hit.path + '#page=' + hit.page : hit.path)
                if (hit.kind === 'mark') setMarkTarget({group: group.id, path: hit.path, id: hit.id})
              }
            }}
            close={() => { setDialog(null); setSearchView(null); setSearchExpand(false); setSearchMode('search'); setSearchTextMode(undefined) }}
            choose={p => { setDialog(null); setSearchView(null); setSearchExpand(false); setSearchMode('search'); setSearchTextMode(undefined); addCard(p) }}
            vectors={vectors}
            nodes={data.nodes}
            nodeTypes={nodeTypes}
            revision={revision}
            openIndex={() => setDialog('index')}
          />
        )}
        {dialog === 'index' && <IndexModal {...indexProps} close={() => setDialog(null)} />}
        {desk.job && <WorkspaceDialogs moved={walk.relocate} />}
        {desk.issue && (
          <div className="workspace-message" role="alert">
            <span>{desk.issue}</span>
            <IconButton size="sm" label={tr('关闭提示')} onClick={() => desk.setIssue('')} icon={<Icon name="close" />} />
          </div>
        )}
      </div>
      </ProjectHub>
      </SidebarSlotContext>
    </ZedEnabled></MachineContext></Desk>
  )
}
