import {terminalQuote, type TerminalSelection} from './workspaceTerminal'
import {useQuery} from '@tanstack/react-query'
import {groupTerminals} from './agentLabels'
import {defaultHerdrAgent, herdrAgents} from './agentModels'
import {tr} from './i18n.ts'
import {useView} from './store'
import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {
  agentApi, errorText, onAgentEvent, onHerdrEvent,
  type AddMachineRequest, type AgentProvider, type HerdrInfo, type HerdrTerminal, type SpawnHerdrRequest,
} from './api'
import type {Config, PermissionPolicy} from './mygo'
import {applyAgentEvent, beginAgentTurn, promptContext, type AgentCardState} from './agentState'
export type {AgentCardState, AgentMessage} from './agentState'

export type AssistantMode = 'center' | 'left' | 'right'
const modeKey = 'wuwei.assistant.mode'

export interface AgentController {
  assistantMode: AssistantMode; moveAssistant: (id: string, mode: AssistantMode) => void
  cards: AgentCardState[]; activeId: string | null; providers: AgentProvider[]; herdr: HerdrInfo | null; herdrScope: string; config: Config; configError: string; configLoaded: boolean
  bubbleId?: string; showBubble: (id?: string) => void; collapseBubble: () => void; newBubble: () => void
  panelOpen: boolean; hubOpen: boolean; hubMachine: string
  hide: () => void; togglePanel: (forceNew?: boolean) => void
  openHub: () => void; setHubOpen: (open: boolean) => void; setHubMachine: (machine: string) => void
  shareNote: (path: string, selection?: TerminalSelection) => void
  noteDraft?: string; terminalDraft?: string; dismissDraft: () => void
  askAboutNote: (path: string, selection?: string) => void; activate: (id: string) => void
  askAboutMarks: (prompt: string, path?: string, selection?: string, annotationId?: string) => void
  change: (id: string, patch: Partial<Pick<AgentCardState, 'sendContext' | 'selection' | 'draft'>>) => void
  close: (id: string) => void
  switchProvider: (id: string, provider: string) => void; attachTerminal: (id: string, term: HerdrTerminal) => Promise<void>
  openTerminalInPanel: (term: HerdrTerminal, draft?: string) => Promise<void>
  spawnTerminal: (req: SpawnHerdrRequest) => Promise<HerdrTerminal>
  listExternalTerminals: () => Promise<HerdrTerminal[]>
  bindTerminal: (terminal: string, targetGroupId?: string) => Promise<HerdrTerminal>
  unbindTerminal: (terminal: string) => Promise<void>
  killTerminal: (terminal: string) => Promise<void>
  clearIdleTerminals: (targets: HerdrTerminal[]) => Promise<{ended: string[]; failures: string[]}>
  addMachine: (req: AddMachineRequest) => Promise<void>
  connectMachine: (name: string) => Promise<void>
  removeMachine: (name: string) => Promise<void>
  focusHerdr: (cardId: string, terminal: string, mode: 'focus' | 'peek') => Promise<void>; sendHerdrKeys: (cardId: string, terminal: string, keys: string[]) => Promise<void>
  refreshHerdr: () => Promise<void>
  send: (id: string, text: string, activeNote: string | null, openNotes: string[]) => Promise<void>
  cancel: (id: string) => void
  markSaved: (cardId: string, msgId: string, path: string) => void; reloadConfig: () => Promise<void>
}

// Share the unlinked list with the active header without including it in
// workspace counts, filters or cleanup.
export function useExternalTerminals(controller: AgentController, enabled: boolean) {
  return useQuery({
    queryKey: ['herdr-external', controller.herdrScope],
    queryFn: controller.listExternalTerminals,
    enabled: enabled && !!controller.herdrScope,
    refetchInterval: 4000,
    gcTime: 0,
  })
}

const defaultConfig: Config = {default_provider: '', default_policy: 'ask'}
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

export function useAgentCards(root: string, groupId: string): AgentController {
  const [allCards, setCards] = useState<AgentCardState[]>([]), [selectedId, setActiveId] = useState<string | null>(null)
  const scope = `${root}\0${groupId}`
  const cards = useMemo(() => allCards.filter(card => card.workspaceScope === scope), [allCards, scope])
  const activeId = cards.some(card => card.id === selectedId) ? selectedId : null
  const [assistantMode, setAssistantMode] = useState<AssistantMode>(() => {
    const saved = localStorage.getItem(modeKey)
    return saved === 'right' || saved === 'left' ? saved : 'center'
  })
  const [bubble, setBubble] = useState<{id: string; open: boolean}>()
  const recent = cards.find(c => c.id === bubble?.id && c.conversation)
  const bubbleId = bubble?.open ? recent?.id : undefined
  const collapseBubble = useCallback(() => setBubble(b => b?.open ? {...b, open: false} : b), [])
  useEffect(() => { setBubble(undefined) }, [scope])
  const panelOpen = useView(state => state.sidebar === 'terminal')
  const setSidebar = useView(state => state.setSidebar)
  const hide = useCallback(() => {
    if (useView.getState().sidebar === 'terminal') setSidebar(null)
  }, [setSidebar])
  const [hubOpen, setHubOpen] = useState(false), [hubMachine, setHubMachine] = useState('')
  const [draft, setDraft] = useState<{scope: string; text: string; target?: string}>()
  const shareNote = useCallback<AgentController['shareNote']>((path, selection) => {
    setDraft({scope, text: terminalQuote(path, selection)})
    setHubOpen(true)
  }, [scope])
  const noteDraft = draft?.scope === scope && !draft.target && hubOpen ? draft.text : undefined
  const terminalDraft = draft?.scope === scope && draft.target === activeId && panelOpen ? draft.text : undefined
  useEffect(() => {
    if (draft && !noteDraft && !terminalDraft) setDraft(undefined)
  }, [draft, noteDraft, terminalDraft])
  const [providers, setProviders] = useState<AgentProvider[] | null>(null)
  const configRequest = useRef(0)
  const {data: herdr = null, refetch} = useQuery({
    queryKey: ['herdr', root, groupId],
    queryFn: () => agentApi.herdr(root, groupId),
    enabled: !!root,
    gcTime: 0,
    // Herdr events normally update the badge immediately. Poll as a fallback
    // even when the user is looking at another sidebar.
    refetchInterval: query => {
      if (panelOpen || query.state.data?.terminals?.length) return 4000
      return query.state.data?.available || query.state.error ? 15000 : false
    },
  })
  const herdrScope = herdr ? `${root}\0${groupId}` : ''
  const [config, setConfig] = useState<Config>(defaultConfig), [configError, setConfigError] = useState('')
  const submissions = useRef(new Map<string, Promise<unknown>>()), prevRoot = useRef(root)
  const workspace = useRef({scope, herdrScope, herdr})
  workspace.current = {scope, herdrScope, herdr}
  const cardsRef = useRef(cards); cardsRef.current = cards
  const configRef = useRef(config); configRef.current = config

  const refreshHerdr = useCallback(async () => {
    if (root) await refetch()
  }, [root, refetch])
  const reloadConfig = useCallback(async () => {
    const request = ++configRequest.current
    try {
      const [list, cfg] = await Promise.all([agentApi.providers(), agentApi.config()])
      if (root !== prevRoot.current || request !== configRequest.current) return
      const provider = defaultHerdrAgent(list, cfg?.default_provider)
      setConfigError(''); setProviders(herdrAgents(list))
      setConfig({...cfg, default_provider: provider, default_policy: 'ask'})
      setCards(prev => prev.map(c => c.provider || c.terminal ? c : {...c, provider}))
    } catch (e) {
      if (root !== prevRoot.current || request !== configRequest.current) return
      setConfigError(tr('读取 Herdr 设置失败 · {0}', errorText(e))); setConfig(defaultConfig)
    }
  }, [root])

  useEffect(() => { void reloadConfig() }, [reloadConfig])
  useEffect(() => {
    if (prevRoot.current !== root) {
      prevRoot.current = root
      setCards([]); setActiveId(null); hide(); setHubOpen(false); setHubMachine('')
    }
  }, [root, hide])
  useEffect(() => onHerdrEvent(() => { void refreshHerdr() }), [refreshHerdr])
  useEffect(() => onAgentEvent((ev) => {
    setCards((prev) => prev.map((card) => applyAgentEvent(card, ev)))
    if (ev.terminal && (ev.type === 'turn_done' || ev.status === 'blocked' || ev.status === 'running' || ev.status === 'ready')) void refreshHerdr()
  }), [refreshHerdr])

  useEffect(() => { if (panelOpen || hubOpen) void refreshHerdr() }, [panelOpen, hubOpen, refreshHerdr])

  const makeCard = useCallback((extra: Partial<AgentCardState> = {}): AgentCardState => {
    const cfg = configRef.current, provider = extra.provider || cfg.default_provider || '', id = uid('ai')
    return {id, workspaceScope: scope, conversation: !extra.terminal, tabId: id, provider, runtime: 'herdr', agentName: '', policy: cfg.default_policy || 'mcp', sendContext: true, status: 'idle', error: '', messages: [], permissions: [], ...extra}
  }, [scope])
  const activate = useCallback((id: string) => {
    collapseBubble(); setHubOpen(false); setActiveId(id); setSidebar('terminal')
  }, [collapseBubble, setSidebar])
  const openHub = useCallback(() => { if (root) setHubOpen(true) }, [root])
  useEffect(() => { if (panelOpen && !activeId) hide() }, [panelOpen, activeId, hide])
  const add = useCallback((card: AgentCardState) => {
    setCards((prev) => [...prev, card]); activate(card.id)
  }, [activate])
  const togglePanel = useCallback((forceNew = false) => {
    if (!root) return
    if (forceNew) add(makeCard())
    else setHubOpen(open => !open)
  }, [root, add, makeCard])
  const change = useCallback<AgentController['change']>((id, patch) =>
    setCards((prev) => prev.map((c) => c.id === id ? {...c, ...patch} : c)), [])
  const moveAssistant = useCallback((id: string, mode: AssistantMode) => {
    if (mode !== assistantMode) {
      localStorage.setItem(modeKey, mode)
      setAssistantMode(mode)
    }
    setBubble({id, open: mode !== 'left'})
    if (mode === 'left') activate(id)
    else if (panelOpen && activeId === id && !hubOpen) hide()
  }, [assistantMode, activate, activeId, panelOpen, hubOpen, hide])
  const floatCard = useCallback((card: AgentCardState) => {
    setCards(prev => [...prev, card])
    moveAssistant(card.id, assistantMode)
  }, [moveAssistant, assistantMode])
  const newBubble = useCallback(() => floatCard(makeCard()), [makeCard, floatCard])
  const showBubble = useCallback((id?: string) => {
    const target = id ?? recent?.id
    if (!target) { newBubble(); return }
    if (!id && assistantMode === 'left' && panelOpen && activeId === target && !hubOpen) { hide(); return }
    moveAssistant(target, assistantMode)
  }, [recent?.id, activeId, panelOpen, hubOpen, hide, newBubble, assistantMode, moveAssistant])
  const askAboutMarks = useCallback((prompt: string, sourcePath?: string, selection?: string, annotationId?: string) => {
    const existing = cardsRef.current.find(c => c.conversation && c.sourcePath === sourcePath &&
      (annotationId ? c.annotationId === annotationId : !c.annotationId && c.selection === selection && c.initialPrompt === prompt))
    if (existing) { showBubble(existing.id); return }
    floatCard(makeCard({initialPrompt: prompt, sourcePath, selection, annotationId}))
  }, [makeCard, floatCard, showBubble])
  const askAboutNote = useCallback((path: string, selection?: string) => {
    const existing = cardsRef.current.find((c) => c.id === activeId && c.sourcePath === path) ||
      [...cardsRef.current].reverse().find((c) => c.sourcePath === path)
    const quote = selection && selection.length > 1500 ? selection.slice(0, 1500) + '…' : selection
    if (!existing) return add(makeCard({sourcePath: path, selection: quote}))
    setCards((prev) => prev.map((c) => c.id === existing.id
      ? {...c, sendContext: true, selection: quote || c.selection, focusNonce: (c.focusNonce || 0) + 1} : c))
    activate(existing.id)
  }, [activeId, activate, add, makeCard])

  const closeSession = useCallback(async (id: string) => { await submissions.current.get(id)?.catch(() => {}); await agentApi.close(id) }, [])
  const close = useCallback((id: string) => {
    const remaining = cardsRef.current.filter((c) => c.id !== id)
    setCards((prev) => prev.filter((c) => c.id !== id))
    setActiveId((cur) => cur === id ? remaining.at(-1)?.id || null : cur)
    if (!remaining.length) hide()
    void closeSession(id).catch(() => {})
  }, [closeSession, hide])

  // Keep completed conversations available when switching providers or terminals.
  const replaceOrAdd = useCallback((cur: AgentCardState, next: AgentCardState) => {
    if (bubbleId === cur.id && next.conversation) {
      const conversation = {...next, initialPrompt: cur.initialPrompt, selection: cur.selection, annotationId: cur.annotationId, draft: cur.draft}
      if (cur.messages.length || cur.sessionId) { floatCard(conversation); return }
      setCards(prev => prev.map(c => c.id === cur.id ? {...conversation, tabId: cur.tabId} : c))
      setBubble({id: next.id, open: true})
      void closeSession(cur.id).catch(() => {})
      return
    }
    if (cur.messages.length || cur.sessionId) return add(next)
    setCards((prev) => prev.map((c) => c.id === cur.id ? {...next, tabId: cur.tabId, selection: cur.selection, annotationId: cur.annotationId, draft: cur.draft, initialPrompt: cur.initialPrompt} : c))
    activate(next.id)
    void closeSession(cur.id).catch(() => {})
  }, [add, activate, closeSession, bubbleId, floatCard])
  const switchProvider = useCallback((id: string, provider: string) => {
    const cur = cardsRef.current.find((c) => c.id === id)
    if (cur) replaceOrAdd(cur, makeCard({provider, policy: cur.policy, sourcePath: cur.sourcePath, sendContext: cur.sendContext}))
  }, [makeCard, replaceOrAdd])

  const startHerdrTab = useCallback(async (cardId: string, prov: string, policy: PermissionPolicy, term: HerdrTerminal, fallback?: {provider: string; runtime?: string}) => {
    try {
      const starting = agentApi.start({vault_root: root, group_id: groupId, card_id: cardId, provider: prov, policy, terminal: term.address})
      submissions.current.set(cardId, starting)
      const info = await starting
      setCards((prev) => prev.map((c) => (c.id === cardId ? {...c, sessionId: info.session_id, generation: info.generation, capabilities: info.capabilities, agentName: info.agent_name || c.agentName, runtime: info.runtime || 'herdr', terminal: info.terminal || term.address, status: 'ready', error: ''} : c)))
      void refreshHerdr()
    } catch (e) {
      setCards((prev) => prev.map((c) => c.id === cardId ? {
        ...c,
        provider: fallback ? fallback.provider : c.provider,
        runtime: fallback ? fallback.runtime : c.runtime,
        conversation: !!fallback || c.conversation,
        terminal: fallback ? undefined : c.terminal,
        agentName: fallback ? '' : c.agentName,
        status: 'error',
        error: tr('接入 Herdr 终端失败 · {0}', errorText(e)),
      } : c))
    } finally { submissions.current.delete(cardId) }
  }, [root, groupId, refreshHerdr])

  const attachTerminal = useCallback(async (id: string, term: HerdrTerminal) => {
    const cur = cardsRef.current.find((c) => c.id === id)
    if (!cur || !root) return
    const existing = cardsRef.current.find((c) => c.terminal === term.address && c.sessionId)
    if (existing) return activate(existing.id)
    const prov = 'herdr:' + (term.agent || term.program || 'terminal')
    const next = makeCard({provider: prov, policy: cur.policy, sourcePath: cur.sourcePath, sendContext: cur.sendContext,
      runtime: 'herdr', terminal: term.address, agentName: term.title || term.name || term.program || term.address, status: 'connecting'})
    replaceOrAdd(cur, next)
    await startHerdrTab(next.id, prov, cur.policy, term, {provider: cur.provider, runtime: cur.runtime})
  }, [root, makeCard, activate, replaceOrAdd, startHerdrTab])

  const openTerminalInPanel = useCallback(async (term: HerdrTerminal, text?: string) => {
    if (!root) return
    const existing = cardsRef.current.find((c) => c.terminal === term.address)
    if (existing) {
      if (text) setDraft({scope, text, target: existing.id})
      activate(existing.id)
      if (!existing.sessionId) {
        await startHerdrTab(existing.id, existing.provider, existing.policy, term)
      }
      return
    }
    const prov = 'herdr:' + (term.agent || term.program || 'terminal')
    const next = makeCard({
      provider: prov,
      runtime: 'herdr',
      terminal: term.address,
      agentName: term.title || term.name || term.program || term.address,
      status: 'connecting',
    })
    if (text) setDraft({scope, text, target: next.id})
    add(next)
    await startHerdrTab(next.id, prov, next.policy, term)
  }, [root, scope, makeCard, add, activate, startHerdrTab])

  const spawnTerminal = useCallback(async (req: SpawnHerdrRequest) => {
    const term = await agentApi.spawnHerdr({...req, vault_root: root, group_id: groupId})
    await refreshHerdr()
    if (workspace.current.scope !== scope) throw new Error(tr('工作组已切换'))
    return term
  }, [root, groupId, scope, refreshHerdr])

  const listExternalTerminals = useCallback(async () => {
    if (!root) return []
    return (await agentApi.externalHerdr(root, groupId)) || []
  }, [root, groupId])

  const bindTerminal = useCallback(async (terminal: string, targetGroupId?: string) => {
    const dest = targetGroupId || groupId
    const term = await agentApi.bindHerdr({terminal, vault_root: root, group_id: dest})
    const destScope = `${root}\0${dest}`
    setCards((prev) => prev.map((c) => (c.terminal === terminal ? {...c, workspaceScope: destScope} : c)))
    await refreshHerdr()
    return term
  }, [root, groupId, refreshHerdr])

  const unbindTerminal = useCallback(async (terminal: string) => {
    await agentApi.unbindHerdr(terminal)
    await refreshHerdr()
  }, [refreshHerdr])

  const closeEndedTabs = useCallback((ended: string[]) => {
    const closed = cardsRef.current.filter(c => c.terminal && ended.includes(c.terminal))
    if (closed.length) {
      const ids = new Set(closed.map(c => c.id))
      const remaining = cardsRef.current.filter(c => !ids.has(c.id))
      setCards(prev => prev.filter(c => !ids.has(c.id)))
      setActiveId(id => id && ids.has(id) ? remaining.at(-1)?.id || null : id)
      for (const id of ids) void closeSession(id).catch(() => {})
    }
  }, [closeSession])

  const killTerminal = useCallback(async (terminal: string) => {
    await agentApi.killHerdr(terminal)
    if (workspace.current.herdrScope === herdrScope) {
      closeEndedTabs([terminal])
      await refreshHerdr()
    }
  }, [herdrScope, closeEndedTabs, refreshHerdr])

  const clearIdleTerminals = useCallback(async (targets: HerdrTerminal[]) => {
    const ended: string[] = [], failures: string[] = []
    for (const terminal of targets) {
      if (!herdrScope || workspace.current.herdrScope !== herdrScope) break
      const current = workspace.current.herdr?.terminals || []
      const matches = current.filter(t => t.address === terminal.address)
      if (!groupTerminals(matches, cardsRef.current).idle.length) continue
      try {
        if (await agentApi.killIdleHerdr({vault_root: root, group_id: groupId, terminal})) ended.push(terminal.address)
      } catch (e) {
        failures.push(terminal.address + ' · ' + errorText(e))
      }
    }
    if (workspace.current.herdrScope === herdrScope) {
      closeEndedTabs(ended)
      await refreshHerdr()
    }
    return {ended, failures}
  }, [root, groupId, herdrScope, closeEndedTabs, refreshHerdr])

  const addMachine = useCallback(async (req: AddMachineRequest) => {
    await agentApi.addHerdrMachine(req)
    await refreshHerdr()
  }, [refreshHerdr])

  const connectMachine = useCallback(async (name: string) => {
    await agentApi.connectHerdrMachine(name)
    await refreshHerdr()
  }, [refreshHerdr])

  const removeMachine = useCallback(async (name: string) => {
    await agentApi.removeHerdrMachine(name)
    setHubMachine((cur) => (cur === name ? '' : cur))
    await refreshHerdr()
  }, [refreshHerdr])

  const focusHerdr = useCallback(async (cardId: string, terminal: string, mode: 'focus' | 'peek') => {
    try { await agentApi.focusHerdr(terminal, mode) } catch (e) { setCards((prev) => prev.map((c) => (c.id === cardId ? {...c, error: errorText(e)} : c))) }
  }, [])
  const sendHerdrKeys = useCallback(async (cardId: string, terminal: string, keys: string[]) => {
    try { await agentApi.sendHerdrKeys(terminal, keys); setTimeout(() => void refreshHerdr(), 300) }
    catch (e) { setCards((prev) => prev.map((c) => (c.id === cardId ? {...c, error: errorText(e)} : c))) }
  }, [refreshHerdr])

  const send = useCallback<AgentController['send']>(async (id, text, activeNote, openNotes) => {
    const card = cardsRef.current.find((c) => c.id === id), trimmed = text.trim()
    if (!card || card.status === 'connecting') return
    if (!trimmed || !root || !card.provider || submissions.current.has(id) || card.turnId || card.policyPending) return
    const request = promptContext(card, trimmed, activeNote, openNotes), turn = uid('turn')
    setCards((prev) => prev.map((c) => (c.id === id ? beginAgentTurn(c, turn, c.annotationId ? trimmed : request.text, request.active_note) : c)))
    try {
      const accepted = agentApi.prompt({card_id: id, vault_root: root, group_id: groupId, turn_id: turn, provider: card.provider, policy: card.policy, terminal: card.terminal, ...request})
      submissions.current.set(id, accepted); await accepted
    } catch (e) { setCards((prev) => prev.map((c) => applyAgentEvent(c, {card_id: id, turn_id: turn, generation: c.generation || 0, session_id: c.sessionId, type: 'error', error: errorText(e)}))) }
    finally { submissions.current.delete(id) }
  }, [root, groupId])

  const cancel = useCallback(async (id: string) => {
    const turnId = cardsRef.current.find((c) => c.id === id)?.turnId
    if (!turnId) return
    try { await submissions.current.get(id); await agentApi.cancel(id, turnId) }
    catch (e) { setCards((prev) => prev.map((c) => (c.id === id ? {...c, error: errorText(e)} : c))) }
  }, [])
  const markSaved = useCallback((cardId: string, msgId: string, path: string) =>
    setCards((prev) => prev.map((c) => (c.id === cardId ? {...c, messages: c.messages.map((m) => (m.id === msgId ? {...m, savedPath: path} : m))} : c))), [])

  return {
    cards, activeId, providers: providers ?? [], herdr, herdrScope, config, configError, configLoaded: providers !== null, panelOpen, hubOpen, hubMachine,
    shareNote, noteDraft, terminalDraft, dismissDraft: () => setDraft(undefined),
    assistantMode, moveAssistant, bubbleId, showBubble, newBubble, collapseBubble, askAboutMarks,
    hide, togglePanel, openHub, setHubOpen, setHubMachine, askAboutNote, activate, change, close,
    switchProvider, attachTerminal, openTerminalInPanel, spawnTerminal, listExternalTerminals, bindTerminal, unbindTerminal, killTerminal, clearIdleTerminals,
    addMachine, connectMachine, removeMachine,
    focusHerdr, sendHerdrKeys, refreshHerdr, send, cancel, markSaved, reloadConfig,
  }
}
