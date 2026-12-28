import {flushSync} from 'react-dom'
import {inboxKey} from './inboxModel'
import type {HerdrInboxItem} from './mygo'
import {milestone, trackVault} from './performanceStats'
import {groupLabel} from './groupState'
import type {MarkTarget} from './Annotations'
import {launchRequest, preferredTerminal} from './workspaceTerminal'
import {useQuery} from '@tanstack/react-query'
import {useShallow} from 'zustand/react/shallow'
import {useView, type SettingsTab, type Sidebar} from './store'
import {terminalActivity} from './agentLabels'
import {LanguageSelect, useLanguage} from './Language'
import {Appearance} from './Appearance'
import {tr} from './i18n.ts'
import {
  COMMAND_DEFS, buildWhichKeyHints, eventToStroke, expandSequence, formatCombo,
  isModifiedStroke, matchesCombo, resolveShortcut, stepSequence, toAriaKeyShortcuts,
  withShortcutHint, type BoundSequence, type CommandId, type CommandItem,
} from './commands'
import {useCallback, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import GlobalCanvas from './GlobalCanvas'
import {resizeFocusedNote, toggleFullscreenNote, toggleFullscreenTerminal} from './WalkLayer'
import {tileCanvas} from './TileControls'
import {useWalk} from './useWalk'
import type {Placement} from './walkState'
import {ProjectHub} from './ProjectHub'
import {WorkspaceDrafts} from './WorkspaceDrafts'
import {ProjectButton} from './ProjectControls'
import {HerdrInbox, useHerdrInbox} from './Inbox'
import {MobileShell, mobileStatus, useMobileView} from './MobileShell'
import {useInboxNavigation} from './mobileNotifications'
import {readVisits, visitsKey} from './workspaceHistory'
import {quickSnapshot, WorkspaceHistory, type HistoryTab} from './HistoryDialog'
import {GroupBar, GroupDialog, type GroupAction} from './Groups'
import {nodeTypeLabel, normalizeGraph, type GlobalData} from './globalTypes'
import {api, consumeWorkspaceActions, copyText, errorText, gitApi, native, onIndexEvent, onMenuCommand, onWorkspaceAction, post, revealInFinder, type GitStatus, type Status, type WorkspaceGroupEvent} from './api'
import {Library, SidebarResize} from './Library'
import {Icon} from './Icon'
import {Search, type PaletteMode, type WorkflowBanner} from './Search'
import {RelationPicker} from './RelationPicker'
import {QuickViewPicker} from './QuickViewPicker'
import {WorkspaceNotePicker} from './WorkspaceNotePicker'
import {AgentUsageModal} from './AgentUsageModal'
import {GitCommitModal} from './GitCommitModal'
import {SyncCountdown} from './SyncCountdown'
import {useGitSync} from './useGitSync'
import {usePortableWorkspace} from './usePortableWorkspace'
import {pdfPath} from './pdf'
import {usePdfIndex} from './usePdfIndex'
import {useBackgroundReview} from './VaultTools'
import {GitDiffModal} from './GitDiffModal'
import {buildBreadcrumbSegments, joinVaultPath} from './diffView'
import {focusActiveTerminal, focusCanvasFromTerminal, focusCanvasTerminalById, focusLeftSidebar} from './HerdrScreen'
import {pickSpatialCard, type SpatialDirection} from './cardSpatial'
import {tabPeers} from './walkState'
import type {TextMode} from './queryBuilder'
import {WorkflowDesigner} from './WorkflowDesigner'
import {createWorkflowGuard} from './workflowGuard'
import type {OpenDesignerTarget, WorkflowFocusRequest} from './workflows'
import {WorkflowStatusMenu, type WorkflowLiveSnapshot} from './WorkflowStatusMenu'
import {SchemaOverview} from './SchemaOverview'
import {Desk, useWorkspace} from './desk'
import {HelpModal, IndexModal, SettingsPanel, VaultControls, WorkspaceDialogs} from './WorkspaceDialogs'
import {ReadingAssistant} from './ReadingAssistant'
import {AgentPanel} from './AgentPanel'
import {PersonalAgentPanel} from './PersonalAgentPanel'
import {createPersonalDrafts} from './personalDrafts'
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

function MapArea(props: React.ComponentProps<'section'>) {
  const width = useView(state => state.sidebarWidth)
  return <section {...props} className="map-area" style={width ? {'--sidebar-width': `clamp(320px, ${width}px, 100cqw - 320px)`} as React.CSSProperties : undefined} />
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
  const {mobile, canvas, switchView, view} = useMobileView(walk.root, inboxRequest)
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
  const [workflowPanel, setWorkflowPanel] = useState<HTMLElement | null>(null)
  const [workflowSnap, setWorkflowSnap] = useState<WorkflowLiveSnapshot | null>(null)
  const [workflowsOpen, setWorkflowsOpen] = useState(false)
  const [workflowsFocused, setWorkflowsFocused] = useState(false)
  const [workflowsMinimized, setWorkflowsMinimized] = useState(false)
  const [workflowFocusReq, setWorkflowFocusReq] = useState<WorkflowFocusRequest>()
  const workflowGuard = useMemo(() => createWorkflowGuard(), [])
  const {sidebar, setSidebar, toggleSidebar, closeDrawer, theme, setTheme, palette, graph, labels, grid, minimap, setCanvasOption, leaderKey, keybindings, noteFind, openNoteFind, stepNoteFind, closeNoteFind, dispatchNoteMotion} =
    useView(useShallow(({sidebarWidth, ...view}) => view))
  const [pendingStrokes, setPendingStrokes] = useState<string[]>([])
  const seqTimer = useRef<number | undefined>(undefined)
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
  const filterInput = useRef<HTMLInputElement>(null)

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
    try { localStorage.setItem('wuwei.theme', theme) } catch {}
    if (native) void Desktop.setTheme(theme).catch(e => desk.setIssue(errorText(e)))
  }, [theme])
  useEffect(() => {
    document.documentElement.dataset.palette = palette
    try { localStorage.setItem('wuwei.palette', palette) } catch {}
  }, [palette])
  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)'), update = () => setMotion(!mq.matches)
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  useEffect(() => () => { statusReq.current?.abort(); actionReq.current?.abort(); switching.current?.abort() }, [])

  const closeWorkflows = useCallback(() => {
    setWorkflowsOpen(false); setWorkflowsFocused(false); setWorkflowsMinimized(false); setWorkflowFocusReq(undefined)
  }, [])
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
        closeWorkflows()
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
  }, [workflowGuard, closeWorkflows])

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
  const [schemaModal, setSchemaModal] = useState<{explainPath?: string} | null>(null)
  const [hoverPeek, setHoverPeek] = useState(false)
  const peekTimer = useRef<number | undefined>(undefined)
  const clearPeekTimer = useCallback(() => { window.clearTimeout(peekTimer.current); peekTimer.current = undefined }, [])
  useEffect(() => clearPeekTimer, [clearPeekTimer])
  const agents = useAgentCards(walk.root, group.id)
  const personalCombo = resolveShortcut('agent.personal', keybindings)
  const activeNote = walk.active || center || ''
  const [personalMode, setPersonalMode] = useState<'bubble' | 'focus' | null>(() => {
    if (native || location.pathname !== '/personal') return null
    return new URLSearchParams(location.search).get('mode') === 'bubble' ? 'bubble' : 'focus'
  })
  const personalOpen = personalMode !== null
  const conversationOnly = personalMode === 'focus'
  const personalDrafts = useMemo(createPersonalDrafts, [walk.root])
  const [personalSelection, setPersonalSelection] = useState('')
  const captureSelection = useCallback(() => {
    const card = activeNote && document.querySelector(`.walk-card[data-note-path="${CSS.escape(activeNote)}"]`)
    setPersonalSelection(card ? selectedText(card.querySelector('.card-body-scroll:not([hidden]),.card-source:not([hidden])')).text : '')
  }, [activeNote])
  useEffect(() => setPersonalSelection(''), [activeNote, group.id, walk.root])
  useEffect(() => {
    if (!personalOpen) return
    const select = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.walk-card[data-note-path]')) captureSelection()
    }
    document.addEventListener('pointerup', select)
    document.addEventListener('keyup', select)
    return () => {
      document.removeEventListener('pointerup', select)
      document.removeEventListener('keyup', select)
    }
  }, [personalOpen, captureSelection])
  const hidePersonal = () => {
    setPersonalMode(null)
    setPersonalSelection('')
  }
  const closePersonal = () => {
    // The launcher is inert until the focused view has been dismissed.
    flushSync(hidePersonal)
    document.querySelector<HTMLElement>('.personal-launch')?.focus({preventScroll: true})
  }
  const openPersonal = useCallback(() => {
    captureSelection()
    setMenu(null)
    setPersonalMode(mode => mode ?? 'bubble')
    document.querySelector<HTMLTextAreaElement>('.personal-composer textarea')?.focus()
  }, [captureSelection])
  const inbox = useHerdrInbox(walk.root, group.id, agents, mobile || dialog === 'inbox', mobile ? mobileStatus : undefined)
  const mcpStatus = useMCPStatus(walk.root)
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
    if (sidebar === 'settings') setSidebar(null)
    setSchemaModal({explainPath})
  }, [sidebar, setSidebar])
  const search = useCallback((tag = '', expand = false, mode: PaletteMode = 'search', textMode?: TextMode) => {
    setSearchTag(tag); setSearchView(null); setSearchExpand(expand); setSearchMode(mode); setSearchTextMode(textMode); setMenu(null); setDialog('search')
  }, [])
  const openView = (view: SchemaView) => { setSearchTag(''); setSearchView(view); setSearchExpand(false); setSearchMode('search'); setSearchTextMode(undefined); setMenu(null); setDialog('search'); closeDrawer() }

  const minimizeWorkflows = useCallback(() => { setWorkflowsMinimized(true); setWorkflowsFocused(false) }, [])
  const openSettings = useCallback((tab?: SettingsTab) => {
    setMenu(null)
    if (workflowsOpen && !workflowsMinimized) minimizeWorkflows()
    if (tab) setSettingsTab(tab)
    setSidebar('settings')
  }, [workflowsOpen, workflowsMinimized, minimizeWorkflows, setSidebar])
  useEffect(() => {
    if (mcpStatus.notifications.requested && !mobile) openSettings('machines')
  }, [mcpStatus.notifications.requested, mobile, openSettings])
  const refresh = useCallback((path?: string) => {
    const paths = path ? new Set([path]) : undefined
    setUpdate(prev => ({revision: prev.revision + 1, paths}))
  }, [])
  const openCreated = useCallback((path: string, placement: Placement) => { setMenu(null); closeDrawer(); walk.created(path, placement) }, [closeDrawer, walk.created])
  const desk = useWorkspace(walk.root, group.id, update, data.nodes, refresh, search, walk.open, openCreated, openSchema, openSettings)
  useAutoMCPRepair(mcpStatus.snapshot, desk.setIssue)

  useEffect(() => {
    const views = desk.info.views
    if ((sidebar !== 'views' && !hoverPeek) || sidebarView === null) return
    if (!views.length) setSidebarView(undefined)
    else if (!views.some(v => v.name === sidebarView?.name)) selectView(views[0].name)
  }, [sidebar, hoverPeek, desk.info.views, sidebarView, selectView])

  const {open, minimizeAll} = walk
  const kanban = useKanban(walk, desk, data, viewDays)
  const panel = kanban.panel
  const chooseFolder = useCallback((f: string) => setScope({...resetFilters, folder: f, trail: []}), [setScope])
  const local = useCallback((path: string) => {
    setCanvasOption('graph', true)
    kanban.minimize()
    minimizeAll(); setScope({...resetFilters, folder: '', trail: center === path ? trail : [...trail, {path, folder, query, kind, relation, connected}]})
    closeDrawer()
  }, [setCanvasOption, setScope, minimizeAll, center, trail, folder, query, kind, relation, connected, closeDrawer, kanban.minimize])
  const openBoard = (view: SchemaView) => {
    setMenu(null); setDialog(null); setWorkflowsFocused(false); clearPeekTimer(); setHoverPeek(false)
    kanban.open(view, walk.active || center || '')
    setSidebar(null)
  }
  const openDefaultBoard = () => {
    if (kanban.preferred) openBoard(kanban.preferred)
  }
  // A bookmark is a one-time navigation request. Refreshing the index,
  // dismissing the board or switching groups must not bring it back.
  const openedFromLink = useRef(false)
  const openLinkedBoard = useEffectEvent(() => {
    if (openedFromLink.current) return
    openedFromLink.current = true
    if (kanban.preferred) openDefaultBoard()
    else desk.setIssue(tr('暂无可用的看板视图'))
  })
  useEffect(() => {
    if (mobile || native || location.pathname === '/personal' || openedFromLink.current || !walk.root || !desk.workspaceReady || loading) return
    if (new URLSearchParams(location.search).get('view') !== 'kanban') return
    const frame = requestAnimationFrame(openLinkedBoard)
    return () => cancelAnimationFrame(frame)
  }, [walk.root, desk.workspaceReady, loading, mobile])
  const addCard = useCallback((path: string) => {
    setMenu(null); setWorkflowsFocused(false); clearPeekTimer(); setHoverPeek(false); open(path); closeDrawer()
  }, [open, closeDrawer, clearPeekTimer])
  const selectSidebar = (mode: Sidebar) => {
    setMenu(null); clearPeekTimer(); setHoverPeek(false)
    if (workflowsOpen && !workflowsMinimized) {
      minimizeWorkflows()
      if (sidebar === mode) return
    }
    if (mode === 'terminal') agents.togglePanel()
    else toggleSidebar(mode)
  }
  const openGroupTerminal = useCallback(async (shellOnly: boolean) => {
    if (!desk.root) return
    setMenu(null); clearPeekTimer(); setHoverPeek(false)
    if (workflowsOpen && !workflowsMinimized) minimizeWorkflows()
    const command = shellOnly ? 'shell' : group.launch?.command
    const existing = preferredTerminal(agents.herdr?.terminals || [], group.launch, command)
    if (existing) {
      await agents.openTerminalInPanel(existing)
      return
    }
    if (!agents.herdr?.available) {
      agents.openHub()
      return
    }
    try {
      const term = await agents.spawnTerminal(launchRequest(desk.root, group.launch, command))
      await agents.openTerminalInPanel(term)
    } catch (e) {
      desk.setIssue(tr('打开终端失败 · {0}', errorText(e)))
    }
  }, [desk, group.launch, clearPeekTimer, workflowsOpen, workflowsMinimized, minimizeWorkflows, agents])

  const showRemoteTerminal = useEffectEvent((event: Event) => {
    const {terminal, current_vault} = (event as CustomEvent<HerdrInboxItem>).detail
    setMenu(null)
    if (workflowsOpen && !workflowsMinimized) minimizeWorkflows()
    if (current_vault && terminal.group_id === group.id && terminal.state === 'live') {
      void agents.openTerminalInPanel(terminal).catch(e => desk.setIssue(errorText(e)))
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
    setMenu(null); clearPeekTimer(); setHoverPeek(false)
    if (workflowsOpen && !workflowsMinimized) minimizeWorkflows()
    if (agents.activeId) {
      agents.activate(agents.activeId)
      return
    }
    const liveTerm = agents.herdr?.terminals?.[0]
    if (liveTerm) {
      void agents.openTerminalInPanel(liveTerm)
      return
    }
    if (agents.cards.length > 0) {
      agents.activate(agents.cards[0].id)
      return
    }
    agents.togglePanel(true)
  }, [desk.root, group.launch, openGroupTerminal, clearPeekTimer, workflowsOpen, workflowsMinimized, minimizeWorkflows, agents])

  const toggleWorkspaceTerminal = useCallback(async () => {
    if (!desk.root) return
    setMenu(null); clearPeekTimer(); setHoverPeek(false)
    if (agents.panelOpen && (!workflowsOpen || workflowsMinimized)) {
      agents.hide()
      focusCanvasFromTerminal()
      return
    }
    if (workflowsOpen && !workflowsMinimized) minimizeWorkflows()
    const workspaceTerms = agents.herdr?.terminals || []
    const preferred = preferredTerminal(workspaceTerms, group.launch) || workspaceTerms[0]
    if (preferred) {
      await agents.openTerminalInPanel(preferred)
      return
    }
    if (agents.activeId) {
      agents.activate(agents.activeId)
      return
    }
    if (agents.cards.length > 0) {
      agents.activate(agents.cards[0].id)
      return
    }
    await openGroupTerminal(false)
  }, [desk.root, group.launch, clearPeekTimer, agents, workflowsOpen, workflowsMinimized, minimizeWorkflows, openGroupTerminal])

  const onTerminalToggleEvent = useEffectEvent(() => { void toggleWorkspaceTerminal() })
  useEffect(() => {
    const listener = () => onTerminalToggleEvent()
    window.addEventListener('wuwei:toggle-workspace-terminal', listener)
    return () => window.removeEventListener('wuwei:toggle-workspace-terminal', listener)
  }, [])

  const placeTerminalOnCanvas = useCallback(async () => {
    if (!desk.root) return
    setMenu(null); clearPeekTimer(); setHoverPeek(false)
    if (workflowsOpen && !workflowsMinimized) minimizeWorkflows()
    const workspaceTerms = agents.herdr?.terminals || []
    const activeTabTermAddr = agents.cards.find(c => c.id === agents.activeId)?.terminal
    let target = (activeTabTermAddr ? workspaceTerms.find(t => t.address === activeTabTermAddr) : undefined)
      || preferredTerminal(workspaceTerms, group.launch)
      || workspaceTerms[0]
    if (!target) {
      if (!agents.herdr?.available) {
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
    const placedId = await canvasTerminals.place(target, walk.viewportCenter.current)
    if (agents.panelOpen) agents.hide()
    if (placedId) {
      window.requestAnimationFrame(() => focusCanvasTerminalById(placedId))
    }
  }, [desk, group.launch, clearPeekTimer, workflowsOpen, workflowsMinimized, minimizeWorkflows, agents, canvasTerminals, walk.viewportCenter])

  const spatialFocusCanvas = useCallback((dir: SpatialDirection, from?: {fromTerminalId?: string; fromSidebar?: boolean}) => {
    const noteItems = walk.visible.map(c => ({path: 'note:' + c.path, x: c.x, y: c.y, w: c.w, h: c.h}))
    const termItems = canvasTerminals.visible.map(t => ({path: 'term:' + t.id, x: t.x, y: t.y, w: t.w, h: t.h}))
    const all = [...noteItems, ...termItems]
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fromSidebar = from?.fromSidebar ?? !!activeEl?.closest('.agent-panel')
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

    if (fromSidebar) {
      if (!all.length) {
        canvasTerminals.deactivate()
        focusCanvasFromTerminal()
        return
      }
      const sortedX = [...all].sort((a, b) => a.x - b.x || a.y - b.y)
      const target = dir === 'left'
        ? sortedX[sortedX.length - 1]
        : dir === 'right'
          ? sortedX[0]
          : (noteItems.find(n => n.path === 'note:' + walk.active) || noteItems[0] || sortedX[0])
      if (target) focusPicked(target.path)
      return
    }

    if (!all.length) {
      if (fromTermId) {
        canvasTerminals.deactivate()
        focusCanvasFromTerminal()
      }
      return
    }
    const activeNotePath = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path || ''
    const currentKey = fromTermId ? 'term:' + fromTermId : 'note:' + activeNotePath

    // Allow Shift+Left from the leftmost canvas card to step into an open left-side terminal panel.
    if (dir === 'left' && agents.panelOpen && !fromTermId) {
      const leftmost = [...all].sort((a, b) => a.x - b.x || a.y - b.y)[0]
      if (leftmost?.path === currentKey && focusActiveTerminal()) return
    }

    if (all.length === 1) {
      if (all[0].path.startsWith('term:')) {
        const tid = all[0].path.slice(5)
        if (fromTermId === tid) {
          // Pressing Shift+Arrow inside the sole terminal card releases focus back to the canvas.
          canvasTerminals.deactivate()
          focusCanvasFromTerminal()
        } else {
          canvasTerminals.activate(tid)
          window.requestAnimationFrame(() => focusCanvasTerminalById(tid))
        }
      } else {
        focusPicked(all[0].path)
      }
      return
    }

    const picked = pickSpatialCard(all, currentKey, dir)
    if (picked) {
      focusPicked(picked)
    } else if (fromTermId) {
      canvasTerminals.deactivate()
      focusCanvasFromTerminal()
    }
  }, [walk, canvasTerminals, agents.panelOpen])

  const cycleOpenNotes = useCallback((delta: 1 | -1 = 1, from?: {fromTerminalId?: string; fromSidebar?: boolean}) => {
    type CycleEntry =
      | {key: string; kind: 'note'; path: string; x: number; y: number}
      | {key: string; kind: 'term'; id: string; x: number; y: number}
      | {key: 'sidebar-term'; kind: 'sidebar-term'; x: number; y: number}

    const canvasEntries: CycleEntry[] = [
      ...walk.items
        .filter(c => !c.minimized)
        .map(c => ({key: 'note:' + c.path, kind: 'note' as const, path: c.path, x: c.x, y: c.y})),
      ...canvasTerminals.visible.map(t => ({key: 'term:' + t.id, kind: 'term' as const, id: t.id, x: t.x, y: t.y})),
    ].sort((a, b) => a.x - b.x || a.y - b.y || a.key.localeCompare(b.key))

    const entries: CycleEntry[] = agents.panelOpen
      ? [{key: 'sidebar-term', kind: 'sidebar-term', x: -Infinity, y: -Infinity}, ...canvasEntries]
      : canvasEntries

    if (entries.length < 2) return

    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fromSidebar = from?.fromSidebar ?? !!activeEl?.closest('.agent-panel')
    const fromTermId =
      from?.fromTerminalId ||
      activeEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId ||
      (canvasTerminals.activeId && canvasTerminals.visible.some(t => t.id === canvasTerminals.activeId) ? canvasTerminals.activeId : '')

    let currentKey = ''
    if (fromSidebar && agents.panelOpen) currentKey = 'sidebar-term'
    else if (fromTermId) currentKey = 'term:' + fromTermId
    else if (walk.active) currentKey = 'note:' + walk.active

    const idx = Math.max(0, entries.findIndex(e => e.key === currentKey))
    const next = entries[(idx + delta + entries.length) % entries.length]
    if (!next) return

    if (next.kind === 'term') {
      canvasTerminals.activate(next.id)
      window.requestAnimationFrame(() => focusCanvasTerminalById(next.id))
    } else if (next.kind === 'sidebar-term') {
      canvasTerminals.deactivate()
      focusActiveTerminal()
    } else {
      canvasTerminals.deactivate()
      walk.locate(next.path)
      focusCanvasFromTerminal(next.path)
      window.requestAnimationFrame(() => focusCanvasFromTerminal(next.path))
    }
  }, [walk, canvasTerminals, agents.panelOpen])

  const moveTerminalToGroup = useCallback((address: string, targetGroupId: string, sourceGroupId?: string) => {
    if (!address || !targetGroupId || targetGroupId === sourceGroupId) return
    void agents.bindTerminal(address, targetGroupId).then(() => {
      canvasTerminals.transferToGroup(address, targetGroupId, sourceGroupId)
      walk.selectGroup(targetGroupId)
    }).catch(() => {})
  }, [agents, canvasTerminals, walk])

  const moveFocusedToAdjacentGroup = useCallback((delta: -1 | 1, from?: {fromTerminalId?: string; fromSidebar?: boolean}) => {
    if (groups.length < 2) return
    const idx = groups.findIndex(g => g.id === group.id)
    if (idx < 0) return
    const target = groups[(idx + delta + groups.length) % groups.length]
    if (!target || target.id === group.id) return

    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fromSidebar = from?.fromSidebar ?? !!activeEl?.closest('.agent-panel')
    if (fromSidebar) {
      const panelTerm = agents.cards.find(c => c.id === agents.activeId)?.terminal
      if (panelTerm) {
        moveTerminalToGroup(panelTerm, target.id, group.id)
        return
      }
    }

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
  }, [groups, group.id, agents.cards, agents.activeId, canvasTerminals.activeId, canvasTerminals.items, walk, moveTerminalToGroup])

  const onSpatialSwitchEvent = useEffectEvent((ev: Event) => {
    const detail = (ev as CustomEvent<{dir: SpatialDirection; fromTerminalId?: string; fromSidebar?: boolean}>).detail
    if (detail?.dir) spatialFocusCanvas(detail.dir, detail)
  })
  const onSwitchOpenNoteEvent = useEffectEvent((ev: Event) => {
    const detail = (ev as CustomEvent<{delta?: 1 | -1; fromTerminalId?: string; fromSidebar?: boolean}>).detail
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
    if (typeof idx === 'number' && idx >= 0 && idx < groups.length) {
      selectGroup(groups[idx].id)
    }
  })
  const onMoveToGroupEvent = useEffectEvent((ev: Event) => {
    const detail = (ev as CustomEvent<{delta?: -1 | 1; fromTerminalId?: string; fromSidebar?: boolean}>).detail
    if (detail?.delta === -1 || detail?.delta === 1) {
      moveFocusedToAdjacentGroup(detail.delta, detail)
    }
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
    if (activeEl?.closest('.herdr-screen,.agent-panel,.terminal-card')) {
      canvasTerminals.deactivate()
      focusCanvasFromTerminal()
      return
    }
    if (activeEl?.closest('.library')) {
      if (!focusActiveTerminal()) focusCanvasFromTerminal()
      return
    }
    if (focusActiveTerminal()) return
    if (focusLeftSidebar()) return
    if (desk.root) {
      void openShellTerminal()
    }
  }, [desk.root, openShellTerminal, canvasTerminals])
  const runGitQuickAction = useCallback(async (action: 'pull' | 'push') => {
    if (!desk.root) return
    setMenu(null)
    desk.setIssue(action === 'pull' ? tr('正在执行 Git Pull…') : tr('正在执行 Git Push…'))
    try {
      const res = action === 'pull' ? await gitApi.pull() : await gitApi.push()
      if (!res.ok) {
        desk.setIssue(`Git ${action === 'pull' ? 'Pull' : 'Push'} · ${res.error || tr('操作失败')}`)
        return
      }
      desk.setIssue(`Git ${action === 'pull' ? 'Pull' : 'Push'} · ${res.summary}`)
      if (action === 'pull') refresh()
    } catch (e) {
      desk.setIssue(`Git ${action === 'pull' ? 'Pull' : 'Push'} · ${errorText(e)}`)
    }
  }, [desk, refresh])
  const openWorkflowDesigner = useCallback((target?: OpenDesignerTarget) => {
    setMenu(null); closeDrawer()
    setWorkflowsOpen(true); setWorkflowsMinimized(false); setWorkflowsFocused(true)
    if (target) setWorkflowFocusReq(prev => ({...target, seq: (prev?.seq || 0) + 1}))
  }, [closeDrawer])
  const back = () => { const prev = trail.at(-1); if (prev) setScope({folder: prev.folder, query: prev.query, kind: prev.kind, relation: prev.relation, connected: prev.connected, trail: trail.slice(0, -1)}) }

  const toggleThemeMode = useCallback(() => {
    const isDark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    setTheme(isDark ? 'light' : 'dark')
  }, [theme, setTheme])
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
    if (activeTerm) {
      toggleFullscreenTerminal(plot, walk, canvasTerminals, activeTerm.id)
      return
    }
    const target = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
    if (target) {
      toggleFullscreenNote(plot, walk, target)
      return
    }
    if (canvasTerminals.visible[0]) {
      toggleFullscreenTerminal(plot, walk, canvasTerminals, canvasTerminals.visible[0].id)
    }
  }, [walk, canvasTerminals])

  const focusMinimizedDock = useCallback(() => {
    if (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked) return
    setMenu(null)
    if (group.dockCollapsed) walk.setDockCollapsed(false)
    window.requestAnimationFrame(() => {
      const btn = document.querySelector<HTMLButtonElement>('.walk-dock .dock-note')
      btn?.focus()
      btn?.scrollIntoView({block: 'nearest', inline: 'nearest'})
    })
  }, [walk, canvasTerminals.docked.length, group.dockCollapsed, panel?.docked])

  const restoreFromDock = useCallback(() => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('.walk-dock .dock-note') : null
    if (focused?.dataset.dockPath) {
      walk.open(focused.dataset.dockPath)
      window.requestAnimationFrame(() => focusCanvasFromTerminal())
      return
    }
    if (focused?.dataset.dockTerminal) {
      canvasTerminals.restore(focused.dataset.dockTerminal)
      return
    }
    if (panel?.docked && (focused?.dataset.dockBoard || !focused)) { panel.restore(); return }
    const lastNote = walk.docked.at(-1)
    if (lastNote) {
      walk.open(lastNote.path)
      return
    }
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
    enabled: native && (welcome || dialog === 'search' || (sidebar === 'settings' && settingsTab === 'vault')),
    queryFn: async () => (await Desktop.preferences()).recent || [],
    gcTime: 0,
  })
  const boundSequencesRef = useRef<BoundSequence[]>([])
  const runByIdRef = useRef<Map<string, () => void>>(new Map())

  const handleGlobalKey = useEffectEvent((e: KeyboardEvent) => {
    if (mobile || e.isComposing || e.defaultPrevented || groupAction || desk.job) return
    const targetEl = e.target instanceof Element ? e.target : null
    if (targetEl?.closest('.personal-settings')) return
    if (!schemaModal && !dialog && isModifiedStroke(personalCombo) && matchesCombo(e, personalCombo)) {
      e.preventDefault(); clearPendingSeq()
      if (!e.repeat) personalOpen ? closePersonal() : openPersonal()
      return
    }
    if (targetEl?.closest('.personal-panel')) return
    if (e.key === 'Escape' && sidebar === 'settings' && document.querySelector<HTMLElement>('.settings-sidebar .agent-model-menu')?.offsetHeight) return
    const inTerminal = !!targetEl?.closest('.herdr-screen[data-control=true],.terminal-card')
    if (desk.root && !schemaModal && !dialog && inTerminal && matchesCombo(e, 'Mod+Shift+ArrowLeft')) {
      e.preventDefault()
      clearPendingSeq()
      moveFocusedToAdjacentGroup(-1, {
        fromTerminalId: targetEl?.closest<HTMLElement>('[data-terminal-id]')?.dataset.terminalId || '',
        fromSidebar: !!targetEl?.closest('.agent-panel'),
      })
      return
    }
    if (desk.root && !schemaModal && !dialog && inTerminal && matchesCombo(e, 'Mod+Shift+ArrowRight')) {
      e.preventDefault()
      clearPendingSeq()
      moveFocusedToAdjacentGroup(1, {
        fromTerminalId: targetEl?.closest<HTMLElement>('[data-terminal-id]')?.dataset.terminalId || '',
        fromSidebar: !!targetEl?.closest('.agent-panel'),
      })
      return
    }
    if (desk.root && !schemaModal && !dialog && inTerminal && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const dirMap: Record<string, SpatialDirection> = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down',
      }
      const dir = dirMap[e.code] || dirMap[e.key]
      if (dir) {
        e.preventDefault()
        clearPendingSeq()
        spatialFocusCanvas(dir, {
          fromTerminalId: targetEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId || '',
          fromSidebar: !!targetEl?.closest('.agent-panel'),
        })
        return
      }
    }
    if (desk.root && !schemaModal && !dialog && inTerminal && matchesCombo(e, 'Mod+Enter')) {
      const tid = targetEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId || ''
      if (tid) {
        e.preventDefault()
        clearPendingSeq()
        const plot = document.querySelector<HTMLElement>('.global-plot')
        if (plot) toggleFullscreenTerminal(plot, walk, canvasTerminals, tid)
        return
      }
    }
    if (desk.root && !schemaModal && !dialog && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const m = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code)
      const digit = m ? Number(m[1]) : (/^[1-9]$/.test(e.key) ? Number(e.key) : 0)
      if (digit >= 1 && digit <= groups.length) {
        e.preventDefault()
        clearPendingSeq()
        selectGroup(groups[digit - 1].id)
        return
      }
    }
    if (desk.root && !schemaModal && !dialog && inTerminal && (e.code === 'Tab' || e.key === 'Tab') && ((e.altKey && !e.ctrlKey && !e.metaKey) || (e.ctrlKey && !e.altKey && !e.metaKey))) {
      const openCount = walk.items.filter(c => !c.minimized).length + canvasTerminals.visible.length + (agents.panelOpen ? 1 : 0)
      if (openCount >= 2) {
        e.preventDefault()
        clearPendingSeq()
        cycleOpenNotes(e.shiftKey ? -1 : 1, {
          fromTerminalId: targetEl?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId || '',
          fromSidebar: !!targetEl?.closest('.agent-panel'),
        })
        return
      }
    }
    if (targetEl?.closest('.herdr-screen[data-control=true]')) return
    const inInput = !!targetEl?.closest('input,textarea,select,[contenteditable]')
    const toggleTermSeq = resolveShortcut('terminal.toggle', keybindings)
    if (!schemaModal && !dialog && desk.root && toggleTermSeq && matchesCombo(e, toggleTermSeq)) {
      e.preventDefault()
      clearPendingSeq()
      void toggleWorkspaceTerminal()
      return
    }
    const escSeq = resolveShortcut('terminal.escapeFocus', keybindings)
    if (!schemaModal && !dialog && escSeq && matchesCombo(e, escSeq)) {
      e.preventDefault()
      clearPendingSeq()
      toggleCanvasTerminalFocus()
      return
    }
    if (!schemaModal && !dialog && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey && e.target instanceof HTMLElement && e.target.closest('.walk-dock')) {
      const dockBtns = [...document.querySelectorAll<HTMLButtonElement>('.walk-dock .dock-note')]
      const curBtn = e.target.closest<HTMLButtonElement>('.dock-note')
      const idx = curBtn ? dockBtns.indexOf(curBtn) : -1
      if (e.key === 'Escape') {
        e.preventDefault(); focusCanvasFromTerminal(); return
      }
      if (dockBtns.length > 0 && (e.key === 'h' || e.key === 'l' || e.key === 'j' || e.key === 'k' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault()
        const delta = (e.key === 'l' || e.key === 'j' || e.key === 'ArrowRight') ? 1 : -1
        const next = dockBtns[((idx < 0 ? 0 : idx) + delta + dockBtns.length) % dockBtns.length]
        next?.focus()
        next?.scrollIntoView({block: 'nearest', inline: 'nearest'})
        return
      }
      if ((e.key === 'd' || e.key === 'Delete' || e.key === 'Backspace') && curBtn) {
        e.preventDefault()
        if (curBtn.dataset.dockPath) walk.close(curBtn.dataset.dockPath)
        else if (curBtn.dataset.dockBoard) panel?.close()
        else if (curBtn.dataset.dockTerminal) canvasTerminals.remove(curBtn.dataset.dockTerminal)
        window.requestAnimationFrame(() => {
          const remaining = [...document.querySelectorAll<HTMLButtonElement>('.walk-dock .dock-note')]
          if (remaining.length) remaining[Math.min(Math.max(0, idx), remaining.length - 1)]?.focus()
          else focusCanvasFromTerminal()
        })
        return
      }
    }
    if (!schemaModal && !dialog && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey && e.target instanceof HTMLElement && e.target.closest('.library[data-open=true]')) {
      if (e.key === 'j' || e.key === 'k') {
        const buttons = [...document.querySelectorAll<HTMLButtonElement>('.library[data-open=true] button:not([disabled])')]
          .filter(btn => btn.offsetParent !== null)
        const idx = buttons.indexOf(e.target.closest('button') as HTMLButtonElement)
        if (buttons.length > 0 && idx >= 0) {
          e.preventDefault()
          const next = buttons[(idx + (e.key === 'j' ? 1 : -1) + buttons.length) % buttons.length]
          next?.focus()
          next?.scrollIntoView({block: 'nearest'})
          return
        }
      }
    }

    // Global chords (e.g. Ctrl+K / Ctrl+Shift+P / Ctrl+J / Ctrl+N) always work even from inputs.
    if (matchesCombo(e, 'Mod+KeyK') && (!dialog || dialog === 'search') && !schemaModal) {
      e.preventDefault(); clearPendingSeq()
      dialog === 'search' && searchMode === 'search' ? setDialog(null) : search('', false, 'search')
      return
    }
    if (matchesCombo(e, 'Mod+Shift+KeyP') && (!dialog || dialog === 'search') && !schemaModal) {
      e.preventDefault(); clearPendingSeq()
      dialog === 'search' && searchMode === 'commands' ? setDialog(null) : search('', false, 'commands')
      return
    }
    if (schemaModal || dialog) return
    const boardFocused = panel?.rect && (targetEl?.closest('.kanban-sheet') ||
      (targetEl === document.body && document.querySelector('.kanban-sheet[data-active=true]')))
    if (boardFocused && (matchesCombo(e, 'Mod+KeyW') || matchesCombo(e, 'Mod+ArrowDown'))) {
      e.preventDefault(); clearPendingSeq()
      if (matchesCombo(e, 'Mod+KeyW')) panel.close()
      else panel.minimize()
      return
    }
    if (e.key === 'Escape') {
      if (pendingStrokes.length) { e.preventDefault(); clearPendingSeq(); return }
      if (boardFocused && !menu && !sidebar && !inInput) { e.preventDefault(); panel.minimize(); return }
      if (noteFind) { e.preventDefault(); closeNoteFind(); return }
      if (menu) setMenu(null); else if (sidebar) setSidebar(null); else if (hoverPeek) { clearPeekTimer(); setHoverPeek(false) } else if (center) back()
      return
    }

    if (desk.root && matchesCombo(e, 'Mod+KeyJ')) { e.preventDefault(); clearPendingSeq(); setMenu(null); agents.togglePanel(false); return }
    if (desk.root && matchesCombo(e, 'Mod+Shift+KeyJ')) { e.preventDefault(); clearPendingSeq(); setMenu(null); agents.togglePanel(true); return }
    if (desk.root && matchesCombo(e, 'Mod+KeyN')) { e.preventDefault(); clearPendingSeq(); setMenu(null); desk.file('create', folder); return }
    if (desk.root && matchesCombo(e, 'Mod+KeyW')) {
      const activePath = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
      if (activePath) {
        e.preventDefault(); clearPendingSeq(); walk.close(activePath)
        return
      }
    }
    if (desk.root && matchesCombo(e, 'Mod+Enter')) {
      if (walk.visible.length > 0 || canvasTerminals.visible.length > 0) {
        e.preventDefault(); clearPendingSeq(); runToggleFullscreen()
        return
      }
    }
    if (desk.root && matchesCombo(e, 'Mod+ArrowDown')) {
      e.preventDefault(); clearPendingSeq()
      if (e.target instanceof HTMLElement && e.target.closest('.walk-dock')) {
        focusCanvasFromTerminal()
      } else {
        const activePath = walk.visible.find(c => c.path === walk.active)?.path || walk.visible[0]?.path
        if (activePath) walk.minimize(activePath)
      }
      return
    }
    if (desk.root && matchesCombo(e, 'Mod+ArrowUp')) {
      if (walk.docked.length > 0 || canvasTerminals.docked.length > 0 || panel?.docked) {
        e.preventDefault(); clearPendingSeq(); restoreFromDock()
        return
      }
    }
    if (desk.root && (e.code === 'Tab' || e.key === 'Tab') && ((e.altKey && !e.ctrlKey && !e.metaKey) || (e.ctrlKey && !e.altKey && !e.metaKey))) {
      const openCount = walk.items.filter(c => !c.minimized).length + canvasTerminals.visible.length + (agents.panelOpen ? 1 : 0)
      if (openCount >= 2) {
        e.preventDefault(); clearPendingSeq(); cycleOpenNotes(e.shiftKey ? -1 : 1)
        return
      }
    }
    if (desk.root && !inInput && matchesCombo(e, 'Mod+Shift+ArrowLeft')) {
      if (groups.length >= 2) {
        e.preventDefault(); clearPendingSeq(); moveFocusedToAdjacentGroup(-1)
        return
      }
    }
    if (desk.root && !inInput && matchesCombo(e, 'Mod+Shift+ArrowRight')) {
      if (groups.length >= 2) {
        e.preventDefault(); clearPendingSeq(); moveFocusedToAdjacentGroup(1)
        return
      }
    }
    if (desk.root && !inInput && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const dirMap: Record<string, SpatialDirection> = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down',
      }
      const dir = dirMap[e.code] || dirMap[e.key]
      if (dir && (walk.visible.length + canvasTerminals.visible.length > 0)) {
        e.preventDefault(); clearPendingSeq(); spatialFocusCanvas(dir)
        return
      }
    }
    if (desk.root && walk.visible.length > 0 && ((e.ctrlKey || e.metaKey) && !e.altKey)) {
      if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+' || e.key === '=') {
        e.preventDefault(); clearPendingSeq(); runResizeFocused(1)
        return
      }
      if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-') {
        e.preventDefault(); clearPendingSeq(); runResizeFocused(-1)
        return
      }
    }

    const stroke = eventToStroke(e)
    if (!stroke) return
    if (inInput && !isModifiedStroke(stroke)) return

    const res = stepSequence(pendingStrokes, stroke, boundSequencesRef.current)
    if (res.status === 'match') {
      e.preventDefault()
      clearPendingSeq()
      runByIdRef.current.get(res.id)?.()
      return
    }
    if (res.status === 'pending') {
      e.preventDefault()
      setPendingStrokes(res.strokes)
      scheduleSeqTimeout()
      return
    }
    if (pendingStrokes.length) {
      clearPendingSeq()
    }
  })
  useEffect(() => {
    const onBlur = () => clearPendingSeq()
    window.addEventListener('keydown', handleGlobalKey)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', handleGlobalKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [clearPendingSeq])

  async function submitIndex(action: 'reindex' | 'vectors') {
    if (actionReq.current || switching.current) return
    const ctl = (actionReq.current = new AbortController())
    setSubmitting(true); setActionError('')
    try { await post(action, {}, ctl.signal); if (!ctl.signal.aborted) { pending.current = action; await checkStatus() } }
    catch (e) { if (!ctl.signal.aborted) setActionError(errorText(e)) }
    finally { actionReq.current = null; setSubmitting(false) }
  }
  const showLibrary = () => {
    setDialog(null)
    openSettings('vault')
  }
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
    if (switching.current || closing || desk.job || !workflowGuard.canDiscard()) {
      await Desktop.finishClose(false)
      return
    }
    setClosing(true)
    let allow = false
    try {
      await finishVault()
      allow = true
    } catch (e) {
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
      // An empty result means cancellation for pickers, but a closed vault for removal.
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
    else if (action === 'sidebar' && !dialog) setSidebar(sidebar ? null : 'views')
    else if (action === 'settings' && !dialog) openSettings()
    else if (action === 'new' && desk.root && !dialog) desk.file('create', folder)
    else if (action === 'agent' && desk.root && !dialog) { agents.togglePanel() }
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
    if (!act.action || act.action === 'open') void checkStatus()
  })
  useEffect(() => onWorkspaceAction(handleWorkspaceAction), [])
  useEffect(() => {
    if (!native) return
    return events.wuweiPdf.on(async req => {
      let result
      try { result = await requestWorkspacePdf(req) }
      catch (e) { return Desktop.answerPDF(req.id, {page:0, end_page:0}, errorText(e)) }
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
  const peekAllowed = !!desk.root && !schemaModal && !dialog
  const effectiveSidebar: Sidebar | null = sidebar ?? (hoverPeek && peekAllowed ? 'views' : null)
  const showSidebar = !!effectiveSidebar && (!!desk.root || effectiveSidebar === 'settings')
  const isPeeking = !sidebar && showSidebar
  const enterLeftEdge = () => {
    if (sidebar || !peekAllowed) return
    clearPeekTimer()
    peekTimer.current = window.setTimeout(() => setHoverPeek(true), 50)
  }
  const keepPeek = () => { if (hoverPeek) clearPeekTimer() }
  const leavePeek = (e: React.PointerEvent<HTMLElement>) => {
    if (!hoverPeek || sidebar) return
    if (e.currentTarget.dataset.resizing === 'true') return
    clearPeekTimer()
    peekTimer.current = window.setTimeout(() => setHoverPeek(false), 260)
  }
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
  const paletteCombo = shortcutOf('palette.open')
  const viewsCombo = shortcutOf('sidebar.views')
  const boardCombo = shortcutOf('views.board')
  const schemaCombo = shortcutOf('sidebar.schema')
  const wfCombo = shortcutOf('sidebar.workflows')
  const settingsCombo = shortcutOf('sidebar.settings')
  const graphCombo = shortcutOf('canvas.graph')
  const filterCombo = shortcutOf('canvas.filter')
  const revealCombo = shortcutOf('note.revealInFinder')
  const copyRelCombo = shortcutOf('note.copyRelPath')

  const breadcrumbPath = pdfPath(walk.active || center || folder || '')
  const breadcrumbIsFolder = !walk.active && !center && !!folder
  const [breadcrumbCopied, setBreadcrumbCopied] = useState(false)
  const breadcrumbCopyTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(breadcrumbCopyTimer.current), [])

  const copyCurrentPath = useCallback((relative: boolean) => {
    if (!desk.root) return
    const target = relative
      ? (breadcrumbPath || '.')
      : joinVaultPath(desk.root, breadcrumbPath)
    void copyText(target).then(() => {
      setBreadcrumbCopied(true)
      window.clearTimeout(breadcrumbCopyTimer.current)
      breadcrumbCopyTimer.current = window.setTimeout(() => setBreadcrumbCopied(false), 1200)
      desk.setIssue(relative ? tr('已复制相对路径：{0}', target) : tr('已复制路径：{0}', target))
    }).catch(e => {
      desk.setIssue(tr('复制路径失败 · {0}', errorText(e)))
    })
  }, [desk, breadcrumbPath])

  const revealCurrentPath = useCallback(() => {
    if (!desk.root) return
    void revealInFinder(breadcrumbPath).catch(e => {
      desk.setIssue(tr('打开目录失败 · {0}', errorText(e)))
    })
  }, [desk, breadcrumbPath])

  const workflowBanner: WorkflowBanner | undefined = desk.root && workflowSnap ? {
    summary: workflowSnap.summary,
    tone: workflowSnap.tone,
    detail: workflowSnap.nextRun,
    onOpen: () => selectSidebar('workflows'),
  } : undefined

  const paletteCommands = useMemo<CommandItem[]>(() => {
    const defMap = new Map(COMMAND_DEFS.map(d => [d.id, d]))
    const make = (id: CommandId, run: () => void, extra?: Partial<CommandItem>): CommandItem => {
      const def = defMap.get(id)!
      return {
        id,
        commandId: id,
        category: def.category,
        title: def.title(),
        description: def.description?.(),
        keywords: def.keywords,
        icon: def.icon,
        shortcut: resolveShortcut(id, keybindings),
        run,
        ...extra,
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
    const openTarget = () => {
      const hovered = [...document.querySelectorAll<HTMLElement>('[data-note-path]:hover')].at(-1)?.dataset.notePath
      const focused = (document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('[data-note-path]') : null)?.dataset.notePath
      const linkedPath = focused || hovered
      if (linkedPath) {
        walk.open(linkedPath, activeOpenNote || undefined)
        return
      }
      if (activeOpenNote) {
        const plot = document.querySelector<HTMLElement>('.global-plot')
        if (plot) walk.toggleSize(activeOpenNote, plot.clientWidth, plot.clientHeight)
        else walk.locate(activeOpenNote)
        return
      }
      if (walk.docked.length > 0) {
        walk.locate(walk.docked[0].path)
        return
      }
      if (desk.root) search('', false, 'files')
    }
    const items: CommandItem[] = [
      make('palette.open', () => search('', false, 'search')),
      make('palette.commands', () => search('', false, 'commands')),
      make('vault.findByName', () => search('', false, 'files'), {disabled: !desk.root}),
      make('vault.grep', () => search('', false, 'search', 'grep'), {disabled: !desk.root}),
      make('note.relations', () => { setMenu(null); setRelationAnchorOverride(''); setDialog('relations') }, {disabled: !desk.root || !relationAnchor}),
      make('views.picker', () => { setMenu(null); setDialog('views') }, {disabled: !desk.root}),
      make('views.board', openDefaultBoard, {disabled: !kanban.preferred}),
      make('note.openTarget', openTarget, {disabled: !desk.root}),
      make('note.findForward', () => {
        if (activeOpenNote) { setMenu(null); openNoteFind(activeOpenNote, 'forward') }
        else { setMenu('filter'); window.setTimeout(() => filterInput.current?.focus(), 0) }
      }, {disabled: !desk.root}),
      make('note.findBackward', () => {
        if (activeOpenNote) { setMenu(null); openNoteFind(activeOpenNote, 'backward') }
      }, {disabled: !desk.root || !activeOpenNote}),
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
      make('card.focusLeft', () => focusDirection('left'), {disabled: walk.visible.length < 1}),
      make('card.focusRight', () => focusDirection('right'), {disabled: walk.visible.length < 1}),
      make('card.up', () => focusDirection('up'), {disabled: walk.visible.length < 2}),
      make('card.down', () => focusDirection('down'), {disabled: walk.visible.length < 2}),
      make('card.prev', () => focusDirection('left'), {disabled: walk.visible.length < 2}),
      make('card.next', () => focusDirection('right'), {disabled: walk.visible.length < 2}),
      make('card.switchOpen', () => cycleOpenNotes(1), {disabled: walk.items.filter(c => !c.minimized).length + canvasTerminals.visible.length + (agents.panelOpen ? 1 : 0) < 2}),
      make('focus.left', () => spatialFocusCanvas('left'), {disabled: walk.visible.length + canvasTerminals.visible.length < 1}),
      make('focus.right', () => spatialFocusCanvas('right'), {disabled: walk.visible.length + canvasTerminals.visible.length < 1}),
      make('focus.up', () => spatialFocusCanvas('up'), {disabled: walk.visible.length + canvasTerminals.visible.length < 2}),
      make('focus.down', () => spatialFocusCanvas('down'), {disabled: walk.visible.length + canvasTerminals.visible.length < 2}),
      make('card.grow', () => runResizeFocused(1), {disabled: !activeOpenNote}),
      make('card.shrink', () => runResizeFocused(-1), {disabled: !activeOpenNote}),
      make('card.fullscreen', runToggleFullscreen, {disabled: !activeOpenNote && !canvasTerminals.visible.length}),
      make('card.center', () => activeOpenNote && walk.locate(activeOpenNote), {disabled: !activeOpenNote}),
      make('card.minimize', () => activeOpenNote && walk.minimize(activeOpenNote), {disabled: !activeOpenNote}),
      make('dock.focus', focusMinimizedDock, {disabled: !desk.root || (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked)}),
      make('dock.restore', restoreFromDock, {disabled: !desk.root || (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked)}),
      make('card.close', () => activeOpenNote && walk.close(activeOpenNote), {disabled: !activeOpenNote}),
      make('sidebar.workflows', () => selectSidebar('workflows'), {
        disabled: !desk.root,
        badge: workflowSnap?.summary,
        badgeTone: workflowSnap?.tone || 'neutral',
        description: workflowSnap?.nextRun || defMap.get('sidebar.workflows')?.description?.(),
      }),
      make('workflow.designer', () => openWorkflowDesigner(), {disabled: !desk.root}),
      make('workflow.runs', () => openWorkflowDesigner({panel: 'activity'}), {disabled: !desk.root}),
      make('sidebar.schema', () => { setMenu(null); setSchemaModal(cur => (cur ? null : {})) }, {disabled: !desk.root}),
      make('sidebar.views', () => selectSidebar('views'), {disabled: !desk.root}),
      make('sidebar.terminal', () => selectSidebar('terminal'), {disabled: !desk.root, badge: terminals.summary || undefined, badgeTone: terminals.running ? 'running' : terminals.pending ? 'warn' : 'neutral'}),
      make('terminal.toggle', () => void toggleWorkspaceTerminal(), {disabled: !desk.root, badge: terminals.summary || undefined, badgeTone: terminals.running ? 'running' : terminals.pending ? 'warn' : 'neutral'}),
      make('terminal.open', () => void openShellTerminal(), {disabled: !desk.root}),
      make('terminal.toCanvas', () => void placeTerminalOnCanvas(), {disabled: !desk.root}),
      make('terminal.escapeFocus', toggleCanvasTerminalFocus),
      make('agent.workspace', openWorkspaceAgent, {disabled: !desk.root, badge: terminals.summary || undefined, badgeTone: terminals.running ? 'running' : terminals.pending ? 'warn' : 'neutral'}),
      make('agent.personal', openPersonal),
      make('agent.usage', () => { setMenu(null); setDialog('usage') }),
      make('git.pull', () => void runGitQuickAction('pull'), {disabled: !desk.root}),
      make('git.commit', () => { setMenu(null); setDialog('git') }, {disabled: !desk.root}),
      make('git.diff', () => { setMenu(null); setDialog('gitDiff') }, {disabled: !desk.root}),
      make('git.push', () => void runGitQuickAction('push'), {disabled: !desk.root}),
      make('canvas.tile', runTileCommand, {disabled: !desk.root || (!walk.visible.length && !canvasTerminals.visible.length && !panel?.rect)}),
      make('canvas.dockAll', () => { walk.minimizeAll(); canvasTerminals.minimizeAll(); panel?.minimize() }, {disabled: !desk.root || (!walk.visible.length && !canvasTerminals.visible.length && !panel?.rect)}),
      make('canvas.restoreAll', () => { walk.restoreAll(); canvasTerminals.restoreAll(); if (panel?.docked) panel.restore() }, {disabled: !desk.root || (!walk.docked.length && !canvasTerminals.docked.length && !panel?.docked)}),
      make('canvas.graph', () => setCanvasOption('graph', !graph), {disabled: !desk.root, badge: graph ? tr('已开启') : tr('已关闭')}),
      make('canvas.filter', () => { setMenu('filter'); window.setTimeout(() => filterInput.current?.focus(), 0) }, {disabled: !desk.root}),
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
      make('sidebar.settings', () => selectSidebar('settings')),
      make('theme.toggle', toggleThemeMode, {badge: theme === 'dark' ? tr('深色') : theme === 'light' ? tr('浅色') : tr('跟随系统')}),
      make('help.shortcuts', () => setDialog('help')),
    ]

    if (desk.root) {
      groups.forEach((g, idx) => {
        const current = g.id === group.id
        const label = g.name || tr('默认')
        items.push({
          id: `group.switch:${g.id}`,
          category: 'workspace',
          title: tr('切换工作组：{0}', label),
          description: tr('{0} 张卡片', g.walk.items.length),
          keywords: ['group', 'workspace', 'switch', '工作组', '工作区', '切换', label],
          icon: 'groups',
          shortcut: idx < 9 ? `Alt+Digit${idx + 1}` : undefined,
          badge: current ? tr('当前') : undefined,
          badgeTone: current ? 'accent' : 'neutral',
          run: () => selectGroup(g.id),
        })
      })
    }

    if (desk.root) {
      const names = new Map(walk.allGroups.map(g => [g.id, groupLabel(g)]))
      for (const g of walk.allGroups) if (g.archivedAt) items.push({
        id: 'archive.restore:' + g.id, category: 'workspace', title: tr('恢复工作组') + ' · ' + groupLabel(g),
        description: tr('已归档'), keywords: ['archive', '归档', '工作区'], icon: 'groups',
        run: () => walk.restoreArchivedGroup(g.id),
      })
      for (const row of inbox.rows) {
        const t = row.terminal
        items.push({
          id: 'inbox.select:' + inboxKey(t), category: 'workspace', icon: 'terminal',
          title: tr('终端') + ' · ' + (t.title || t.name || t.agent || t.program || t.address),
          description: [t.machine || tr('服务端'), row.current_vault && t.group_id ? names.get(t.group_id) : t.vault, t.cwd].filter(Boolean).join(' · '),
          keywords: ['terminal', 'herdr', 'inbox', t.agent || ''],
          run: () => { inbox.setTarget(inboxKey(t)); setDialog('inbox') },
        })
      }
    }

    if (native && recent.length > 1) {
      for (const p of recent) {
        if (!p || p === desk.root) continue
        const name = p.split(/[\\/]/).filter(Boolean).at(-1) || p
        items.push({
          id: `vault.open:${p}`,
          category: 'workspace',
          title: tr('切换知识库：{0}', name),
          description: p,
          keywords: ['vault', 'workspace', 'switch', 'library', '知识库', '工作区', '切换', name, p],
          icon: 'folderOpen',
          run: () => void changeLibrary(() => Desktop.openRecent(p)),
        })
      }
    }

    if (desk.root && workflowSnap) {
      for (const w of workflowSnap.workflows) {
        items.push({
          id: `workflow.inspect:${w.id}`,
          category: 'workflow',
          title: tr('工作流：{0}', w.name),
          description: w.cron ? tr('定时表达式：{0}', w.cron) : w.id,
          keywords: ['workflow', 'status', '工作流', '状态', w.id, w.name, w.cron || ''],
          icon: 'workflow',
          badge: w.statusLabel,
          badgeTone: w.statusTone,
          run: () => openWorkflowDesigner({workflowId: w.id}),
        })
        if (w.canRunNow) {
          items.push({
            id: `workflow.run:${w.id}`,
            category: 'workflow',
            title: tr('立即运行工作流：{0}', w.name),
            description: tr('立即触发一次「{0}」执行', w.name),
            keywords: ['workflow', 'run', 'trigger', '立即运行', '巡检', '工作流', w.id, w.name],
            icon: 'play',
            badge: w.statusLabel,
            badgeTone: w.statusTone,
            run: () => { selectSidebar('workflows'); workflowSnap.runNow(w.id) },
          })
        }
      }
    }

    return items
  }, [
    keybindings, desk, cards, addCard, workflowSnap, terminals.summary, terminals.running, terminals.pending, inbox.rows, inbox.setTarget,
    runTileCommand, walk, canvasTerminals, panel, openDefaultBoard, agents.panelOpen, graph, folder, submitting, theme, toggleThemeMode,
    groups, group.id, selectGroup, cycleGroup, moveFocusedToAdjacentGroup, recent, openWorkflowDesigner, openSettings, setCanvasOption, search, openHistory, openPersonal,
    noteFind, openNoteFind, stepNoteFind, dispatchNoteMotion, breadcrumbPath, copyCurrentPath, revealCurrentPath, locale,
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

  const whichKeyHints = useMemo(
    () => buildWhichKeyHints(pendingStrokes, boundSequences, leaderKey),
    [pendingStrokes, boundSequences, leaderKey],
  )
  const searchCommands = useMemo(
    () => paletteCommands.filter(c => c.id !== 'palette.open' && c.id !== 'palette.commands'),
    [paletteCommands],
  )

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
      <HerdrInbox inbox={inbox} walk={walk} terminals={canvasTerminals} agents={agents} onUsage={() => setDialog('usage')}
        open={dialog === 'inbox'} onOpenChange={open => {
          if (!open) inbox.setTarget('')
          if (open) setMenu(null)
          setDialog(current => open ? 'inbox' : current === 'inbox' ? null : current)
        }} />
      <ProjectButton />
    </>
  )
  const scopeTitle = center ? cards.get(center)?.title || tr('关联笔记') : folder.split('/').at(-2)
  const vaultLabel = useMemo(() => {
    if (status?.name) return status.name
    if (!desk.root) return ''
    return desk.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || desk.root
  }, [status?.name, desk.root])
  const breadcrumbs = useMemo(
    () => (desk.root ? buildBreadcrumbSegments(vaultLabel, breadcrumbPath, breadcrumbIsFolder) : []),
    [desk.root, vaultLabel, breadcrumbPath, breadcrumbIsFolder],
  )

  const gitBarQuery = useQuery<GitStatus>({
    queryKey: ['git-status-bar', desk.root, revision],
    networkMode: 'always',
    gcTime: 0,
    placeholderData: (previous, query) => query?.queryKey[1] === desk.root ? previous : undefined,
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
  const personalLauncher = !!desk.root && (
    <button className="icon-button personal-launch" aria-label={tr('个人助手')} aria-expanded={personalOpen}
      aria-controls={personalOpen ? 'personal-panel' : undefined} aria-haspopup="dialog"
      aria-keyshortcuts={toAriaKeyShortcuts(personalCombo, leaderKey)} title={withShortcutHint(tr('个人助手'), personalCombo, leaderKey)}
      onMouseDown={e => e.preventDefault()} onClick={personalOpen ? closePersonal : openPersonal}>
      <Icon name="message" /><span>{tr('个人助手')}</span>
    </button>
  )
  const board = {walk, cards, kanban: panel, links, revision, search, local, create: (point?: {x: number; y: number}) => desk.newNote(folder, {point}), organize, agents, terminals: canvasTerminals, moveTerminalToGroup, replies}

  if (mobile) return <Desk value={desk}>
    <MobileShell key={JSON.stringify([walk.root, inboxRequest])} view={view} vault={vaultLabel} groups={walk.allGroups} agents={agents} inbox={inbox}
      onCanvas={switchView} mcp={mcpStatus} issue={indexIssue || desk.issue || gitSync.outcome?.error}
      retryPull={gitBarQuery.error || portable.pull.error
        ? () => void (gitBarQuery.error ? gitBarQuery.refetch() : portable.pull.refetch()) : undefined} />
  </Desk>

  return (
    <Desk value={desk}>
      {canvas && <button type="button" className="mobile-return" onClick={switchView}><Icon name="terminal" />{tr('手机视图')}</button>}
      <ProjectHub inbox={inbox} openNote={path=>{
        setMenu(null)
        setWorkflowsFocused(false)
        hidePersonal()
        clearPeekTimer()
        setHoverPeek(false)
        closeDrawer()
        replies.openSource(path)
      }} follow={(note,agent)=>{
        personalDrafts.openBoardNote(note,'',agent)
        setPersonalSelection('')
        setPersonalMode('bubble')
      }}>
      {closing && <div className="vault-transition" role="status"><span>{tr('正在保存并结束当前工作区…')}</span></div>}
      <div className="app" data-sidebar={sidebar || 'closed'} inert={closing}>
        <div className="layout" data-conversation={conversationOnly || undefined}>
          <main className="workspace" inert={conversationOnly}
            onPointerDownCapture={e => {
              // Keep the bubble available while selecting text in a note.
              if (personalMode === 'bubble' && !(e.target as Element).closest('.personal-launch,.walk-card[data-note-path]')) hidePersonal()
            }}
            onDragOverCapture={replies.onDrag} onDropCapture={e => {
              replies.onDrag(e)
              if (e.defaultPrevented) hidePersonal()
            }}>
            <header className="workspace-heading">
              {!!walk.root && <div className="workspace-brand">
                <img src="./assets/wuwei.svg" width="24" height="24" alt="Wuwei" draggable={false} />
                <strong title={vaultLabel}>{vaultLabel}</strong>
              </div>}
              {!!walk.root && <GroupBar live={agents.herdr} background={inbox.background} walk={walk} cards={cards} show={showGroup}
                history={openHistory} saveSnapshot={target => {
                  try {
                    quickSnapshot(walk, canvasTerminals, target)
                    desk.setIssue(tr('已保存工作区快照 · {0}', target.name))
                  } catch (e) { desk.setIssue(tr('快照保存失败 · {0}', errorText(e))) }
                }}
                expanded={menu === 'notes'} setExpanded={(o) => setMenu(o ? 'notes' : null)} onDropTerminal={moveTerminalToGroup} />}
              {!!walk.root && (
                <div className="workspace-heading-actions">
                  <button type="button" className="topbar-search-trigger"
                    aria-keyshortcuts={toAriaKeyShortcuts(paletteCombo, leaderKey)}
                    title={withShortcutHint(tr('搜索笔记或执行命令'), paletteCombo, leaderKey)}
                    onClick={() => search()}>
                    <Icon name="search" />
                    <span>{tr('搜索与命令')}</span>
                    {paletteCombo && <kbd>{formatCombo(paletteCombo, leaderKey)}</kbd>}
                  </button>
                </div>
              )}
              {(loadError || pulling || loadingGraph) && personalLauncher}
            </header>
            <div className="workspace-body">
              <nav className="canvas-actions" aria-label={desk.root ? tr('画布导航') : tr('设置')} onPointerEnter={keepPeek} onPointerLeave={leavePeek}>
                {!!desk.root && <>
                  <button className="icon-button quick-routes" aria-label={tr('快捷视图')} aria-pressed={sidebar === 'views'}
                    aria-keyshortcuts={toAriaKeyShortcuts(viewsCombo, leaderKey)}
                    title={withShortcutHint(tr('快捷视图'), viewsCombo, leaderKey)} onClick={() => selectSidebar('views')}><Icon name="views" /></button>
                  <button className="icon-button schema-launch" aria-label={tr('知识库结构')} aria-pressed={!!schemaModal}
                    aria-keyshortcuts={toAriaKeyShortcuts(schemaCombo, leaderKey)}
                    title={withShortcutHint(tr('知识库结构（Schema）'), schemaCombo, leaderKey)} onClick={() => { setMenu(null); setSchemaModal(cur => (cur ? null : {})) }}><Icon name="layers" /></button>
                  <WorkflowStatusMenu key={desk.root} root={desk.root} revision={revision}
                    panel={workflowPanel} toggle={() => selectSidebar('workflows')} onOpenDesigner={openWorkflowDesigner}
                    shortcutCombo={wfCombo} leaderKey={leaderKey} onSnapshot={setWorkflowSnap} />
                  <button type="button" className="icon-button graph-toggle" aria-pressed={graph}
                    aria-label={graph ? tr('关闭脑图') : tr('开启脑图')}
                    aria-keyshortcuts={toAriaKeyShortcuts(graphCombo, leaderKey)}
                    title={withShortcutHint(graph ? tr('关闭脑图') : tr('开启脑图'), graphCombo, leaderKey)}
                    onClick={() => setCanvasOption('graph', !graph)}><Icon name="network" /></button>
                  <i className="divider" aria-hidden="true" />
                </>}
                <button className="icon-button settings-launch" aria-pressed={sidebar === 'settings'}
                  aria-controls={sidebar === 'settings' ? 'settings-panel' : undefined} data-index={indexIssue ? 'error' : indexBusy ? 'busy' : 'ok'}
                  aria-keyshortcuts={toAriaKeyShortcuts(settingsCombo, leaderKey)}
                  title={withShortcutHint(indexIssue || tr('应用设置'), settingsCombo, leaderKey)} aria-label={tr('设置')} onClick={() => selectSidebar('settings')}><Icon name="settings" /></button>
              </nav>
              <MapArea aria-label={tr('无限画布')} data-grid={grid}
                onPointerDownCapture={(e) => {
                  if (pendingStrokes.length && !(e.target as HTMLElement).closest('.which-key-hud')) clearPendingSeq()
                  if (workflowsOpen && !(e.target as HTMLElement).closest('.wf-window,.wf-minimized,.canvas-toolbar')) setWorkflowsFocused(false)
                }}>
                {showSidebar && !isPeeking && <button aria-label={tr('收起侧栏')} className="side-scrim" onClick={() => setSidebar(null)} />}
                {!showSidebar && peekAllowed && (
                  <div className="sidebar-edge-trigger" aria-hidden="true"
                    onPointerEnter={enterLeftEdge} onPointerLeave={clearPeekTimer} />
                )}
                <div className="library" data-open={showSidebar} data-peek={isPeeking} aria-hidden={!showSidebar}
                  onPointerEnter={keepPeek} onPointerLeave={leavePeek}>
                  {desk.root && effectiveSidebar === 'views' && <>
                    <button className="open-search" aria-keyshortcuts={toAriaKeyShortcuts(paletteCombo, leaderKey)} title={withShortcutHint(tr('搜索笔记或执行命令'), paletteCombo, leaderKey)} onClick={() => search()}>
                      <Icon name="search" /><span>{tr('搜索与命令')}</span>{paletteCombo && <kbd>{formatCombo(paletteCombo, leaderKey)}</kbd>}
                    </button>
                    <Library key={JSON.stringify([walk.root, group.id])} data={data} active={walk.active}
                      openNote={addCard} focus={local} view={sidebarView ?? undefined} viewDays={viewDays} setViewDays={setViewDays} selectView={selectView}
                      folder={folder} selectFolder={chooseFolder} kind={kind} setKind={setKind} onBoard={openBoard} onEditView={v => { openView(v); setSearchExpand(true) }} onNewView={() => search('', true)} />
                  </>}
                  {effectiveSidebar === 'workflows' && (
                    <aside id="workflow-panel" className="wf-sidebar" aria-label={tr('工作流状态与记录')} ref={setWorkflowPanel} />
                  )}
                  {effectiveSidebar === 'settings' && (
                    <SettingsPanel key={'settings-' + desk.root} tab={settingsTab} setTab={setSettingsTab}
                      walk={walk} agents={agents} mcpStatus={mcpStatus} inbox={inbox}
                      openSessions={machine => { inbox.setTarget(''); inbox.setTargetMachine(machine); setDialog('inbox') }}
                      vault={{...indexProps, ...vaultControls, error: vaultError, openGit: () => setDialog('git'),
                        openSchema: () => openSchema(), openHelp: () => setDialog('help')}}
                      appearance={<Appearance />} />
                  )}
                  <AgentPanel key={walk.root} board={board} controller={agents} />
                  <SidebarResize />
                </div>
                {!!desk.root && (center || folder || hasFilter) && (
                  <div className="scope-tools">
                    {(center || folder) && (
                      <button className="scope-pill" title={tr('上一步')} onClick={() => center ? back() : chooseFolder('')}>
                        <Icon name="left" /><span>{scopeTitle}</span>
                      </button>
                    )}
                    {center && <button className="scope-pill" onClick={() => chooseFolder('')}><Icon name="network" />{tr('返回全局')}</button>}
                    {hasFilter && <button className="scope-pill" title={tr('清除筛选')} aria-label={tr('清除筛选')} onClick={clear}><span>{!visible.nodes.length && tr('无匹配 · ')}{[query, kind && nodeTypeLabel(kind), relation, connected && !relation && tr('隐藏孤立节点')].filter(Boolean).join(' · ')}</span><Icon name="close" /></button>}
                  </div>
                )}
                {welcome ? (
                  <div className="vault-welcome">
                    <section aria-labelledby="welcome-title">
                      <header>
                        <h2 id="welcome-title"><img src="./assets/wuwei.svg" width="28" height="28" alt="" />{tr('欢迎使用 Wuwei')}</h2>
                        <LanguageSelect />
                      </header>
                      <p>{tr('笔记 100% 保存在本地，采用标准 Markdown 格式，可直接用 Obsidian 打开。')}</p>
                      {(vaultError || indexIssue) && <p className="inline-error" role="alert">{vaultError || indexIssue}</p>}
                      <VaultControls root="" {...vaultControls} />
                    </section>
                  </div>
                ) : loadError ? (
                  <div className="plot-message" role="alert"><Icon name="network" /><p>{loadError}</p><button className="plain-button" onClick={() => setGraphRetry(v => v + 1)}>{tr('重新读取')}</button></div>
                ) : pulling ? (
                  <div className="plot-message" role="status">{tr('正在拉取…')}</div>
                ) : loadingGraph ? (
                  <div className="plot-message" role="status">{status?.indexing ? tr('正在索引当前文件夹…') : tr('正在读取图谱…')}</div>
                ) : (
                  <>
                    <KanbanTasks root={walk.root} visible={!!panel?.rect && !conversationOnly} open={(task, target) => {
                      if (target) personalDrafts.openBoardNote(task, '', target)
                      else personalDrafts.openBoardNote(task, tr('请梳理「{0}」的进展和下一步。', task.title))
                      setPersonalSelection('')
                      setMenu(null)
                      setPersonalMode('bubble')
                      document.querySelector<HTMLTextAreaElement>('.personal-composer textarea')?.focus()
                    }}>
                      <GlobalCanvas key={walk.root} markTarget={markTarget} setMarkTarget={setMarkTarget} {...visible} center={center} board={board} canvasControls={canvasControls} personalLauncher={personalLauncher} motion={motion} showGraph={graph} labels={labels} minimap={minimap} grid={grid} />
                    </KanbanTasks>
                    {!visible.nodes.length && !walk.items.length && !replies.items.length && (
                      <div className="plot-message">
                        <Icon name="network" /><h2>{data.nodes.length ? tr('没有匹配的笔记') : tr('还没有已索引的笔记')}</h2>
                        {!!data.nodes.length && <button className="plain-button" onClick={() => (hasFilter ? clear() : chooseFolder(''))}>{tr('清除筛选')}</button>}
                      </div>
                    )}
                  </>
                )}
                {workflowsOpen && desk.root && (
                  <div className="workflow-space">
                    <WorkflowDesigner key={desk.root} focused={workflowsFocused} minimized={workflowsMinimized}
                      focusRequest={workflowFocusReq}
                      onFocus={() => { setWorkflowsMinimized(false); setWorkflowsFocused(true) }}
                      onMinimize={minimizeWorkflows}
                      onOpenNote={addCard}
                      onDirtyChange={workflowGuard.onDirtyChange}
                      close={closeWorkflows} />
                  </div>
                )}
                {schemaModal && !!status?.root && (
                  <SchemaOverview explainPath={schemaModal.explainPath} close={() => setSchemaModal(null)}
                    filterEntity={kind => { if (sidebar === 'settings') setSidebar(null); setKind(kind) }}
                    filterFolder={f => { if (sidebar === 'settings') setSidebar(null); chooseFolder(f) }}
                    runView={view => { if (sidebar === 'settings') setSidebar(null); openView(view) }} />
                )}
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
                            if (res.status === 'match') {
                              clearPendingSeq()
                              runByIdRef.current.get(res.id)?.()
                            } else if (res.status === 'pending') {
                              setPendingStrokes(res.strokes)
                              scheduleSeqTimeout()
                            }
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
              </MapArea>
              {agents.bubbleId && <ReadingAssistant board={board} controller={agents} />}
            </div>
            {!!desk.root && (
              <footer className="workspace-statusbar" aria-label={tr('工作区路径与状态栏')}>
                <nav className="path-breadcrumb workspace-breadcrumb" aria-label={tr('当前路径面包屑')}>
                  {breadcrumbs.map((seg, idx) => (
                    <span className="breadcrumb-part" key={`${seg.path}-${idx}`}>
                      {idx > 0 && <span className="breadcrumb-sep" aria-hidden="true">›</span>}
                      <button
                        type="button"
                        className="breadcrumb-btn"
                        data-root={seg.isRoot || undefined}
                        data-current={seg.isFile || undefined}
                        title={
                          seg.isRoot
                            ? tr('查看知识库根目录：{0}', desk.root)
                            : seg.isFile
                              ? tr('聚焦笔记：{0}', seg.path)
                              : tr('筛选文件夹：{0}', seg.path)
                        }
                        onClick={() => {
                          if (seg.isRoot) {
                            chooseFolder('')
                            if (sidebar !== 'views') setSidebar('views')
                          } else if (seg.isFile) {
                            walk.locate(seg.path)
                          } else {
                            chooseFolder(seg.path)
                            if (sidebar !== 'views') setSidebar('views')
                          }
                        }}
                      >
                        {seg.label}
                      </button>
                    </span>
                  ))}
                  {!!breadcrumbPath && (
                    <button
                      type="button"
                      className="breadcrumb-copy"
                      aria-label={tr('复制当前路径')}
                      title={withShortcutHint(tr('复制路径：{0}', breadcrumbPath), copyRelCombo, leaderKey)}
                      onClick={() => copyCurrentPath(true)}
                    >
                      <Icon name={breadcrumbCopied ? 'check' : 'copy'} />
                    </button>
                  )}
                  {native && (
                    <button
                      type="button"
                      className="breadcrumb-copy"
                      aria-label={tr('在访达 / 资源管理器中显示')}
                      title={withShortcutHint(tr('在访达 / 资源管理器中显示'), revealCombo, leaderKey)}
                      onClick={revealCurrentPath}
                    >
                      <Icon name="folderOpen" />
                    </button>
                  )}
                  {breadcrumbCopied && <span className="breadcrumb-copied">{tr('已复制')}</span>}
                </nav>
                <div className="statusbar-right">
                  {!native && (
                    <button
                      type="button"
                      className="statusbar-btn"
                      title={tr('单写者远端服务 · 写入直接落在服务端知识库')}
                      onClick={() => setDialog('git')}
                    >
                      <code>{tr('远端')}</code>
                    </button>
                  )}
                  {mcpStatus.snapshot && (
                    <button
                      type="button"
                      className="statusbar-btn statusbar-mcp"
                      data-tone={mcpStatus.summary.tone}
                      aria-pressed={sidebar === 'settings' && settingsTab === 'mcp'}
                      title={mcpStatus.summary.tooltip}
                      onClick={() => openSettings('mcp')}
                    >
                      <i className="mcp-dot" data-tone={mcpStatus.summary.tone} aria-hidden="true" />
                      <span>{mcpStatus.summary.label}</span>
                    </button>
                  )}
                  {portable.openError && <button className="text-button" title={portable.openError}
                    onClick={() => void portable.file.refetch()}>{tr('跨设备工作区读取失败')}</button>}
                  {portable.file.error && <button className="text-button" title={errorText(portable.file.error)}
                    onClick={() => openHistory('portable')}>{tr('跨设备工作区读取失败')}</button>}
                  {gitBar?.is_repo && portable.pull.isFetching ? <span role="status">{tr('正在拉取…')}</span> : (portable.pull.error || gitBarQuery.error) ?
                    <button className="text-button" title={errorText(portable.pull.error || gitBarQuery.error)}
                      onClick={() => void (gitBarQuery.error ? gitBarQuery.refetch() : portable.pull.refetch())}>{tr('拉取失败 · 重试')}</button> : null}
                  {gitBar?.is_repo && (
                    <button type="button" className="statusbar-btn statusbar-sync" aria-label={native ? tr('Git 提交与同步') : tr('服务端 Git 状态与手动备份')}
                      aria-busy={gitSync.busy} data-error={!!gitSync.outcome?.error}
                      title={[native ? tr('Git 提交与同步') : tr('服务端 Git 状态与手动备份'), gitSync.label,
                        gitSync.outcome?.at, gitSync.outcome?.error || gitSync.outcome?.summary].filter(Boolean).join(' · ')}
                      onClick={() => setDialog('git')}>
                      <Icon name={gitSync.outcome?.error && !gitSync.busy ? 'alert' : 'refresh'} />
                      {gitSync.busy ? tr('同步中…') : gitSync.enabled ? <SyncCountdown plan={gitSync.schedule} paused={gitSync.paused} /> : null}
                    </button>
                  )}
                  {gitBar?.is_repo && gitBar.branch && (
                    <button
                      type="button"
                      className="statusbar-btn"
                      title={withShortcutHint(
                        gitBar.files?.length ? tr('查看 Git 差异（{0} 处变更）', gitBar.files.length) : tr('查看 Git 差异'),
                        resolveShortcut('git.diff', keybindings),
                        leaderKey,
                      )}
                      onClick={() => setDialog('gitDiff')}
                    >
                      <Icon name="gitBranch" />
                      <code>{gitBar.branch}</code>
                      {!!gitBar.ahead && <code title={native ? tr('本地待推送') : tr('待推送')}>↑{gitBar.ahead}</code>}
                      {!!gitBar.behind && <code title={tr('远端待拉取')}>↓{gitBar.behind}</code>}
                      {!!gitBar.files?.length && <span className="statusbar-badge">{gitBar.files.length}</span>}
                    </button>
                  )}
                </div>
              </footer>
            )}
          </main>
          {personalOpen && <PersonalCanvas value={walk.root ? {...replies, placeReply: message => {
            hidePersonal()
            replies.placeReply(message)
          }} : undefined}>
            <PersonalAgentPanel key={walk.root} focused={conversationOnly} toggleCanvas={() => setPersonalMode(conversationOnly ? 'bubble' : 'focus')} vaultRoot={walk.root} activeNote={activeNote} groupId={walk.root ? group.id : ''}
              groupName={groupLabel(group)} openGroup={id => {
                if (!groups.some(g => g.id === id)) return
                hidePersonal()
                selectGroup(id)
              }} selection={personalSelection} clearSelection={() => setPersonalSelection('')}
              drafts={personalDrafts} hasPendingNote={desk.drafts.hasPending} close={closePersonal} openNote={path => {
                setMenu(null)
                setWorkflowsFocused(false)
                hidePersonal()
                clearPeekTimer()
                setHoverPeek(false)
                closeDrawer()
                replies.openSource(path)
              }} />
          </PersonalCanvas>}
        </div>
        {groupAction && <GroupDialog action={groupAction} walk={walk} cards={cards} close={() => setGroupAction(null)} />}
        {dialog === 'help' && <HelpModal close={() => setDialog(null)} onCustomize={() => openSettings('shortcuts')} />}
        {dialog === 'relations' && (relationAnchorOverride || walk.active || walk.visible[0]?.path || center) && (
          <RelationPicker
            initialPath={relationAnchorOverride || walk.active || walk.visible[0]?.path || center || ''}
            nodes={cards}
            edges={data.edges}
            openPaths={new Set(walk.items.filter(c => !c.minimized).map(c => c.path))}
            onOpen={(target, from) => { setMenu(null); setWorkflowsFocused(false); walk.open(target, from); closeDrawer() }}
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
              setMenu(null); setWorkflowsFocused(false); walk.open(target); if (!keepOpen) closeDrawer()
            }}
            onInspectRelations={target => { setRelationAnchorOverride(target); setDialog('relations') }}
            onBoard={openBoard}
            onEditView={view => openView(view)}
            onCreateView={() => search('', true, 'search')}
            close={() => setDialog(null)}
          />
        )}
        {dialog === 'workspaceHistory' && desk.root && (
          <WorkspaceHistory key={JSON.stringify([walk.root, group.id])} walk={walk} terminals={canvasTerminals} portable={portable} git={gitBar} live={agents.herdr}
            initialTab={historyTab} remove={groupId => showGroup({type: 'delete', groupId})}
            cards={cards} close={() => setDialog(null)} />
        )}
        {dialog === 'workspaceNotes' && desk.root && (
          <WorkspaceNotePicker
            groupName={group.name}
            items={walk.items}
            activePath={walk.active || ''}
            nodes={cards}
            onFocus={path => { setMenu(null); setWorkflowsFocused(false); walk.locate(path); closeDrawer() }}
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
            key={gitSync.key || desk.root} sync={gitSync} query={gitBarQuery}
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
          <Search key={searchView ? 'view:' + searchView.name : `tag:${searchTag}:${searchExpand}:${searchMode}:${searchTextMode || ''}`}
            initialTag={searchTag} initialView={searchView} initialQuickView={sidebarView?.name || ''} initialExpanded={searchExpand} initialMode={searchMode} initialTextMode={searchTextMode}
            activeNote={walk.active || center || ''} openPaths={new Set(walk.items.filter(c => !c.minimized).map(c => c.path))}
            commands={searchCommands} workflowBanner={workflowBanner} board={board} chooseWorkspace={hit => {
              if (hit.kind === 'group') selectGroup(hit.id)
              if (hit.kind === 'terminal') {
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
            choose={(p) => { setDialog(null); setSearchView(null); setSearchExpand(false); setSearchMode('search'); setSearchTextMode(undefined); addCard(p) }}
            vectors={vectors} nodes={data.nodes} nodeTypes={nodeTypes} revision={revision} openIndex={() => setDialog('index')} />
        )}
        {dialog === 'index' && <IndexModal {...indexProps} close={() => setDialog(null)} />}
        {desk.job && <WorkspaceDialogs moved={walk.relocate} />}
        {desk.issue && <div className="workspace-message" role="alert">{desk.issue}<button className="icon-button" aria-label={tr('关闭提示')} onClick={() => desk.setIssue('')}><Icon name="close" /></button></div>}
      </div>
      </ProjectHub>
    </Desk>
  )
}
