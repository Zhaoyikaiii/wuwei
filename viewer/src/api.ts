import type {HostdInstallers, PairCode, PairRequest, DeviceRequest, DirectoryQuery, DirectoryResult, HerdrInboxItem, SkillRequest, SkillResult, ServiceReport, ServiceRequest, UpgradeRequest} from './mygo'
import {tr} from './i18n.ts'
import {hydrateProviderModels, selectedModel} from './agentModels.ts'
import {isMyGo} from 'mygo-runtime'
import {
  Agent, Desktop, Library, events,
  type AgentUsageSnapshot, type BindHerdrRequest, type CanvasNoteRequest, type CapabilityCatalog, type Config, type CreateRequest, type EditRequest, type EditResult, type WorkflowPauseRequest, type WorkflowReviewRequest,
  type Event, type GitSideRequest, type GitSides, type GitActionResult, type GitDiffFile, type GitDiffResult, type GitFileStatus, type GitStatus, type GitSyncTarget, type HerdrFrame, type HerdrMachine, type HerdrStatus, type HerdrTemplate, type HerdrTerminal, type HerdrWatchRequest,
  type IndexEvent, type KillIdleHerdrRequest, type LintIssue, type LintRequest, type MCPInfo, type MCPInstallResult, type MCPStatusSnapshot, type NoteSchemaExplanation,
  type ModelChoice, type PromptRequest, type ProviderInfo, type ProviderUsage, type QueryRequest, type SaveResult,
  type SchemaOverview, type SessionInfo, type SpawnHerdrRequest, type StartRequest, type UsageBucket, type ViewRequest, type ViewRule, type Workspace,
  type VaultReview, type WorkspaceTerminalSnapshot, type WorkflowView, type WorkflowPlan, type WorkflowRunRequest, type WorkflowSave, type WorkflowSimulation,
  type WorkflowFollowUpRequest, type WorkflowFollowUpState, type AnnotationRequest, type AnnotationSet, type PDFChunk, type PDFIndexRequest, type PDFIndexResult,
} from './mygo.ts'

declare const WUWEI_API_ORIGIN: string
export const native = isMyGo()

export type AgentRuntime = 'herdr' | (string & {})
export type {AgentUsageSnapshot, BindHerdrRequest, GitActionResult, GitDiffFile, GitDiffResult, GitFileStatus, GitStatus, HerdrMachine, HerdrTemplate, HerdrTerminal, MCPInfo, MCPInstallResult, MCPStatusSnapshot, ProviderUsage, SpawnHerdrRequest, UsageBucket, WorkspaceTerminalSnapshot}
export type HerdrInfo = HerdrStatus
export type AgentProvider = Omit<ProviderInfo, 'runtime'> & {runtime?: AgentRuntime}
export type AgentStartRequest = Omit<StartRequest, 'terminal'> & {terminal?: string}
export type AgentPromptRequest = Omit<PromptRequest, 'terminal'> & {terminal?: string}
export type AgentSessionInfo = Omit<SessionInfo, 'runtime' | 'terminal'> & {runtime?: AgentRuntime; terminal?: string}
export type AgentStreamEvent = Omit<Event, 'runtime' | 'terminal'> & {runtime?: AgentRuntime; terminal?: string}

export interface Status {
  graph_revision: number
  graph_view_revision: number
  root: string; name: string; indexing: boolean; revision: number; error?: string; watchError?: string
  has_workflows: boolean
  vectors: {enabled: boolean; indexed: number; total: number; busy: boolean; error?: string}
}
export type {QueryItem as SearchItem} from './mygo'
export interface NoteLink { kind: string; raw: string; target?: string; status: string; fragment?: string; fragmentStatus?: string; targetLine?: number }
export interface Document { content_hash: string; entity?: string; path: string; title: string; content: string; links?: NoteLink[]; headings?: {text: string; level: number; line: number}[] }

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const copyText = async (text: string) => { if (native) return Desktop.copyPath(text); await navigator.clipboard.writeText(text) }
export const revealInFinder = (relPath: string) => (native ? Desktop.revealPath(relPath) : webPost<void>('reveal', {path: relPath}))

export function readStorage<T>(key: string, fallback: T, session = false): T {
  try { const raw = (session && !native ? sessionStorage : localStorage).getItem(key); return raw ? (JSON.parse(raw) as T) : fallback }
  catch { return fallback }
}

async function failure(res: Response) {
  const error = (message: string) => Object.assign(Error(message), {status: res.status})
  try {
    const d = await res.json()
    if (d.issues?.length) return error(d.issues.map((i: {path: string; line: number; message: string}) => `${i.path} · ${i.line} · ${i.message}`).join('\n'))
    if (typeof d.error === 'string') {
      const problem = error(d.error)
      if (res.status === 409 && typeof d.path === 'string') return Object.assign(problem, {path: d.path})
      return problem
    }
    if (typeof d.message === 'string') return error(d.message)
  } catch {}
  return error(tr('请求失败（HTTP {0}）', res.status))
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  if (native && path.startsWith('/api/personal/')) {
    const {status, body} = await Library.personal.with({signal: options?.signal ?? undefined})(
      options?.method ?? 'GET', path, typeof options?.body === 'string' ? options.body : '')
    if (status < 200 || status >= 300) throw await failure(new Response(body, {status}))
    return (body ? JSON.parse(body) : undefined) as T
  }
  const res = await fetch(WUWEI_API_ORIGIN + path, options)
  if (!res.ok) throw await failure(res)
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

export const webPost = <T>(action: string, data: object, signal?: AbortSignal, keepalive = false) => {
  const body = JSON.stringify(data)
  return request<T>('/api/' + action, {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-Wuwei-Request': '1'}, body, signal,
    keepalive: keepalive && new TextEncoder().encode(body).byteLength <= 60 * 1024,
  })
}

let lastOpenedRoot: string | undefined
let rootRequest = 0, openingFolder = false

export function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  // Another tab can change the vault. Ignore polls that overlap a local switch.
  if (path === '/api/status') {
    const id = openingFolder ? undefined : ++rootRequest
    const read = native ? Library.status.with({signal})() as Promise<Status> : request<Status>(path, {signal})
    return read.then(status => {
      if (!signal?.aborted && id === rootRequest) lastOpenedRoot = status.root
      return status as T
    })
  }
  if (!native) return request<T>(path, {signal})
  if (path === '/api/graph') return Library.graph.with({signal})() as Promise<T>
  if (path.startsWith('/api/note?')) {
    const note = new URLSearchParams(path.slice('/api/note?'.length)).get('path')
    if (note) return Library.note.with({signal})(note) as Promise<T>
  }
  return Promise.reject(new Error(tr('不支持的读取请求')))
}

// Older hosts accept a root query parameter but don't enforce or echo it.
// Check the active vault around those reads without changing the app's binding.
async function vaultRead<T>(root: string, signal: AbortSignal | undefined, read: () => Promise<T>) {
  const check = async () => {
    const status = native ? await Library.status.with({signal})() as Status : await request<Status>('/api/status', {signal, cache:'no-store'})
    if (status.root !== root) throw Error(tr('无法读取笔记'))
  }
  await check()
  const result = await read()
  const source = (result as {root?:string}).root
  if (source !== undefined && source !== root) throw Error(tr('无法读取笔记'))
  await check()
  signal?.throwIfAborted()
  return result
}

export const readVaultNote = (root: string, path: string, signal?: AbortSignal) => vaultRead(root, signal, () =>
  native ? Library.note.with({signal})(path) as Promise<Document>
    : request<Document>('/api/note?' + new URLSearchParams({path, root}), {signal, cache:'no-store'}))

export const post = <T = unknown>(action: 'reindex' | 'vectors' | 'query', data: QueryRequest = {}, signal?: AbortSignal): Promise<T> =>
  !native ? webPost<T>(action, data, signal) : ((action === 'query' ? Library.query.with({signal})(data) : Library[action].with({signal})()) as Promise<T>)

export const queryVault = (root: string, data: QueryRequest, signal: AbortSignal) => vaultRead(root, signal, () =>
  native ? Library.query.with({signal})(data) : webPost<import('./mygo').QueryResult>('query?' + new URLSearchParams({root}), data, signal))

export async function openFolder(root: string, signal?: AbortSignal) {
  if (native) return Desktop.chooseFolder.with({signal})()
  const id = ++rootRequest
  openingFolder = true
  try {
    const opened = await webPost<{root: string}>('library', {root}, signal)
    if (id === rootRequest && !signal?.aborted) {
      const changed = lastOpenedRoot !== undefined && opened.root !== lastOpenedRoot
      lastOpenedRoot = opened.root
      if (sharedES && (sharedES.readyState === EventSource.CLOSED || changed)) reconnectEvents()
    }
    return opened.root
  } finally {
    if (id === rootRequest) openingFolder = false
  }
}

const canvasRpc = <T>(ep: string, root: string, note: object, desktopCall: () => Promise<T>, signal?: AbortSignal) =>
  native ? desktopCall() : webPost<T>('canvas/' + ep, {root, note}, signal)

export const gitSides = (root: string, note: GitSideRequest) => canvasRpc<GitSides>('git-side', root, note, () => Library.gitSides(root, note))
export const resolveConflict = (root: string, note: EditRequest) => canvasRpc<SaveResult>('resolve', root, note, () => Library.resolveConflict(root, note))
export const pdfIndex = (root: string, req: PDFIndexRequest, signal?: AbortSignal) =>
  canvasRpc<PDFIndexResult>('pdf-index', root, req, () => Library.pdfIndex.with({signal})(root, req), signal)

type PdfProgress = (loaded: number, total: number) => void

async function readPdfResponse(response: Response, signal: AbortSignal, onProgress?: PdfProgress) {
  const size = Number(response.headers.get('Content-Length'))
  // A compressed response's length describes the wire bytes, not the decoded stream.
  if (!response.body?.getReader || !Number.isSafeInteger(size) || size <= 0 || response.headers.has('Content-Encoding')) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    signal.throwIfAborted()
    onProgress?.(bytes.length, bytes.length)
    return bytes
  }
  const bytes = new Uint8Array(size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (offset + value.length > size) throw Error(tr('PDF 版本已变化'))
      bytes.set(value, offset)
      offset += value.length
      onProgress?.(offset, size)
    }
  } finally {
    reader.releaseLock()
  }
  if (offset !== size) throw Error(tr('PDF 版本已变化'))
  return bytes
}

export async function pdfBytes(root: string, path: string, signal: AbortSignal, onVersion?: (value:string) => void, onProgress?: PdfProgress) {
  if (!native) {
    const response = await fetch(WUWEI_API_ORIGIN + '/api/canvas/pdf-file?' + new URLSearchParams({root, path}), {method:'GET', signal})
    signal.throwIfAborted()
    if (response.ok) {
      const bytes = await readPdfResponse(response, signal, onProgress)
      const version = response.headers.get('X-Wuwei-Version')
      if (version) onVersion?.(version)
      return bytes
    }
    // Only older servers without the binary route should need the chunk RPC.
    if (response.status !== 404 && response.status !== 405) throw await failure(response)
  }
  let bytes: Uint8Array | undefined, offset = 0, modified = 0, version = ''
  do {
    const req = {path, offset}
    const part = await canvasRpc<PDFChunk>('pdf-chunk', root, req, () => Library.pdfChunk.with({signal})(root, req), signal)
    signal.throwIfAborted()
    if (!bytes) { bytes = new Uint8Array(part.size); modified = part.modified; version = part.version }
    if (version !== part.version || modified !== part.modified || bytes.length !== part.size || !part.data) throw Error(tr('PDF 版本已变化'))
    // Decode directly into the final buffer on recent WebViews. Older
    // engines still need the binary string returned by atob.
    const target = bytes.subarray(offset) as Uint8Array & {
      setFromBase64?(s: string): {read: number; written: number}
    }
    if (target.setFromBase64) {
      const {read, written} = target.setFromBase64(part.data)
      if (!written || read !== part.data.length) throw Error(tr('PDF 版本已变化'))
      offset += written
    } else {
      const data = atob(part.data)
      if (!data.length || data.length > target.length) throw Error(tr('PDF 版本已变化'))
      for (let i = 0; i < data.length; i++) bytes[offset++] = data.charCodeAt(i)
    }
    onProgress?.(offset, bytes.length)
  } while (offset < bytes.length)
  onVersion?.(version)
  return bytes
}

export const annotations = (root: string, req: AnnotationRequest, signal?: AbortSignal) =>
  canvasRpc<AnnotationSet>('annotations', root, req, () => Library.annotations.with({signal})(root, req), signal)

export const editDocument = (root: string, note: EditRequest) => canvasRpc<SaveResult>('edit', root, note, () => Library.editNote(root, note))
export const createDocument = (root: string, note: CreateRequest) => canvasRpc<EditResult>('create', root, note, () => Library.createNote(root, note))
export const createCanvasNote = (root: string, note: CanvasNoteRequest) => canvasRpc<EditResult>('new', root, note, () => Library.createCanvasNote(root, note))
export const reviewVault = (root: string) => canvasRpc<VaultReview>('review', root, {}, () => Library.reviewVault(root))
export const workspaceInfo = (root: string, s: AbortSignal) => canvasRpc<Workspace>('workspace', root, {}, () => Library.workspace.with({signal: s})(root), s)
export const boardItems = (root: string, req: import('./mygo').BoardRequest, signal: AbortSignal) =>
  canvasRpc<import('./mygo').BoardItem[]>('board', root, req, () => Library.boardItems.with({signal})(root, req), signal)
export const moveBoardCards = (root: string, req: import('./mygo').BoardMoveRequest) =>
  canvasRpc<import('./mygo').BatchEditResult>('board-move', root, req, () => Library.moveBoardCards(root, req))
export const viewPaths = (root: string, view: ViewRequest, s: AbortSignal) => canvasRpc<string[]>('view-paths', root, view, () => Library.viewPaths.with({signal: s})(root, view), s)
export const saveSharedView = (root: string, view: ViewRule) =>
  native ? Library.saveSharedView(root, view) : webPost<ViewRule[]>('views', {root, view})
export const deleteSharedView = (root: string, name: string) =>
  native ? Library.deleteSharedView(root, name) : webPost<ViewRule[]>('views/delete', {root, name})
export const workflowApi = {
  followUp: (req: WorkflowFollowUpRequest) => native ? Library.workflowFollowUp(req)
    : webPost<WorkflowFollowUpState>('workflows/follow-up', req, undefined, !!req.content),
  load: (root: string, signal: AbortSignal) => native ? Library.workflows.with({signal})(root)
    : request<WorkflowView>('/api/workflows?' + new URLSearchParams({root}), {signal}),
  save: (req: WorkflowSave) => native ? Library.saveWorkflows(req)
    : request<WorkflowView>('/api/workflows', {method: 'PUT', headers: {'Content-Type': 'application/json', 'X-Wuwei-Request': '1'}, body: JSON.stringify(req)}),
  simulate: (req: WorkflowSimulation) => native ? Library.simulateWorkflow(req) : webPost<WorkflowPlan>('workflows/simulate', req),
  run: (req: WorkflowRunRequest) => native ? Library.runWorkflow(req) : webPost<WorkflowPlan>('workflows/run', req),
  setAcknowledged: (req: WorkflowReviewRequest) => native ? Library.setWorkflowAcknowledged(req) : webPost<WorkflowView>('workflows/review', req),
  setPaused: (req: WorkflowPauseRequest) => native ? Library.setWorkflowPaused(req) : webPost<WorkflowView>('workflows/pause', req),
}
export const inspectSchema = (root: string, s: AbortSignal) => canvasRpc<SchemaOverview>('schema', root, {}, () => Library.inspectSchema.with({signal: s})(root), s)
export const explainNoteSchema = (root: string, path: string, s: AbortSignal) => canvasRpc<NoteSchemaExplanation>('explain', root, {path}, () => Library.explainNote.with({signal: s})(root, path), s)
export const lintDocument = (root: string, note: LintRequest, s: AbortSignal) => canvasRpc<LintIssue[]>('lint', root, note, () => Library.lintVault.with({signal: s})(root, note), s)
export const uploadAsset = (root: string, folder: string, name: string, data: string) => canvasRpc<string>('upload', root, {folder, name, data}, () => Library.saveAsset(root, folder, name, data))
export const readAsset = (root: string, origin: string, target: string, wiki: boolean, s: AbortSignal) => canvasRpc<string>('asset', root, {origin, target, wiki}, () => Library.readAsset.with({signal: s})(root, origin, target, wiki), s)

// Copy the wire fields once. The text next to a permission shortcut and
// the instance submitted by it must refer to the very same observation.
export function inboxSnapshot({terminal: t, created_ms, kind, message}: HerdrInboxItem) {
  if (!t.pid || !Number.isSafeInteger(t.pid) || t.pid < 0 ||
      !created_ms || !Number.isSafeInteger(created_ms) || created_ms < 0) return
  return Object.freeze({terminal: t.address, instance: Object.freeze({
    pid: t.pid, created_ms, turn: t.turn, status: t.status, group_id: t.group_id, vault: t.vault, kind, message,
  })})
}

// Execution normalizes blocked + permission to permission. Neither a
// generic blocked state nor a free-text question is a yes/no prompt.
export function permissionSnapshot(snapshot: ReturnType<typeof inboxSnapshot>, data?: PersonalExecution) {
  if (!snapshot || data?.agent.state !== 'permission') return
  const {status, kind, message, turn, pid, created_ms} = snapshot.instance
  const permission = status === 'permission' && (!kind || kind === 'permission') ||
    status === 'blocked' && kind === 'permission'
  const hasMessage = !!message?.trim()
  const sameMessage = hasMessage
    ? data.detail === message
    : !data.detail?.trim() && !!(data.tools?.some(t => t.state === 'started') || data.agent.title?.trim() ||
      data.events?.at(-1)?.kind === 'permission')
  return permission && sameMessage && data.turn === turn &&
    data.pid === pid && data.created_ms === created_ms ? snapshot : undefined
}

export const agentApi = {
  capabilityCatalog: (kind: 'mcp' | 'skill', machine = '') => {
    if (native) return Agent.capabilityCatalog(kind, machine)
    const query = new URLSearchParams({kind})
    if (machine) query.set('machine', machine)
    return request<Record<string, CapabilityCatalog>>('/api/agent/capabilities?' + query)
  },
  herdrModels: (provider: string, refresh = false, machine = '') => {
    const target = machine && machine !== 'local' && machine !== '*' ? machine : ''
    if (native) return refresh ? Agent.refreshHerdrModels(provider, target) : Agent.herdrModels(provider, target)
    const params = new URLSearchParams({provider})
    if (refresh) params.set('refresh', '1')
    if (target) params.set('machine', target)
    return request<ModelChoice[]>('/api/agent/herdr/models?' + params)
  },
  providers: async () => {
    const list = await (native ? (Agent.providers() as Promise<AgentProvider[]>) : request<AgentProvider[]>('/api/agent/providers'))
    hydrateProviderModels(list)
    return list
  },
  config: () => (native ? Agent.config() : request<Config>('/api/agent/config')),
  saveConfig: async (cfg: Config) => {
    await (native ? Agent.saveConfig(cfg) : webPost<void>('agent/config', cfg))
  },
  mcpInfo: () => (native ? Agent.mcpInfo() : request<MCPInfo | null>('/api/mcp')),
  skills: (req: SkillRequest, signal?: AbortSignal) => native ? Desktop.manageSkills.with({signal})(req)
    : webPost<SkillResult>('agent/skills', req, signal),
  mcpStatus: () => native ? Desktop.mcpStatus() : request<MCPStatusSnapshot>('/api/mcp/status'),
  setMonitorRules: (req: import('./mygo').MonitorRules) => native ? Desktop.setMonitorRules(req) : webPost<MCPStatusSnapshot>('hostd/monitor', req),
  hostdMetrics: (id: string, signal?: AbortSignal) => native
    ? Desktop.hostdMetrics.with({signal})(id)
    : request<import('./mygo').DeviceMetrics>('/api/hostd/metrics?' + new URLSearchParams({device_id:id}), {signal, cache:'no-store'}),
  suggestDirectories: (req: DirectoryQuery, signal: AbortSignal) => native ? Desktop.suggestDirectories.with({signal})(req)
    : webPost<DirectoryResult>('hostd/directories', req, signal),
  hostdService: (req: ServiceRequest) => native ? Desktop.hostdService(req) : webPost<ServiceReport>('hostd/service', req),
  upgradeDevices: (req: UpgradeRequest) => native ? Desktop.upgradeDevices(req) : webPost<MCPStatusSnapshot>('hostd/upgrade', req),
  pairDevice: (req: PairRequest) => native ? Desktop.pairDevice(req) : webPost<PairCode>('hostd/pair', req),
  installers: () => native ? Desktop.installers() : request<HostdInstallers>('/api/hostd/installers'),
  installerURL: (platform: string) => WUWEI_API_ORIGIN + '/api/hostd/download/' + encodeURIComponent(platform),
  updateDevice: (req: DeviceRequest) => native ? Desktop.updateDevice(req) : webPost<MCPStatusSnapshot>('hostd/devices', req),
  probeHTTPMCP: (client: string, machine: string) => webPost<{status: string}>('mcp/probe', {client, machine}),
  installHTTPMCP: (client: string, machine = '') =>
    native ? Desktop.installHTTPMCP(client, machine)
      : webPost<MCPInstallResult>('mcp/install', {client, machine}),
  start: async (req: AgentStartRequest) => {
    if (req.group_id) await workspaceSync
    return native ? (Agent.start(req as StartRequest) as Promise<AgentSessionInfo>) : webPost<AgentSessionInfo>('agent/start', req)
  },
  prompt: async (req: AgentPromptRequest) => {
    if (req.group_id) await workspaceSync
    const model = req.model ?? selectedModel(req.vault_root || '', req.provider || '')
    const prompt = model && !req.terminal ? {...req, model} : req
    await (native ? Agent.prompt(prompt as PromptRequest) : webPost('agent/prompt', prompt))
  },
  respondPermission: async (request_id: string, option_id: string) => {
    await (native ? Agent.respondPermission(request_id, option_id) : webPost('agent/permission', {request_id, option_id}))
  },
  cancel: async (card_id: string, turn_id: string) => {
    await (native ? Agent.cancel(card_id, turn_id) : webPost('agent/cancel', {card_id, turn_id}))
  },
  close: async (card_id: string) => {
    await (native ? Agent.close(card_id) : webPost('agent/close', {card_id}))
  },
  herdr: (root: string, group = '') => (native ? Agent.herdr(root, group) : request<HerdrInfo>('/api/agent/herdr?' + new URLSearchParams({root, group}))),
  sessionReports: (group_id: string, highlights: boolean, signal?: AbortSignal) => native
    ? Agent.sessionReports.with({signal})({group_id, highlights})
    : webPost<import('./mygo').SessionReport[]>('agent/session-reports', {group_id, highlights}, signal),
  usage: (signal?: AbortSignal) => (native ? Agent.usage.with({signal})() : request<AgentUsageSnapshot>('/api/agent/usage', {signal})),
  inbox: (signal?: AbortSignal) => native ? Agent.herdrInbox.with({signal})() : request<HerdrInboxItem[]>('/api/agent/herdr/inbox', {signal, cache: 'no-store'}),
  externalHerdr: (root: string, group = '') => (native ? Agent.externalHerdr(root, group) : request<HerdrTerminal[]>('/api/agent/herdr/external?' + new URLSearchParams({root, group}))),
  bindHerdr: (req: BindHerdrRequest) => (native ? Agent.bindHerdr(req) : webPost<HerdrTerminal>('agent/herdr/bind', req)),
  unbindHerdr: async (terminal: string) => {
    await (native ? Agent.unbindHerdr(terminal) : webPost('agent/herdr/unbind', {terminal}))
  },
  watchHerdr: (req: HerdrWatchRequest, signal?: AbortSignal) => (native ? Agent.watchHerdr.with({signal})(req) : webPost<HerdrFrame>('agent/herdr/watch', req, signal)),
  watchInboxShell: ({terminal, instance}: NonNullable<ReturnType<typeof inboxSnapshot>>, req: Omit<HerdrWatchRequest, 'card_id' | 'generation'>, signal?: AbortSignal) => {
    const {pid, created_ms, turn, group_id, vault} = instance
    return webPost<HerdrFrame>('agent/herdr/shell', {terminal, instance:{pid, created_ms, turn, group_id, vault}, ...req}, signal)
  },
  watchInboxTerminal: ({terminal, created_ms}: HerdrInboxItem, receive: (frame: HerdrFrame) => void, end: () => void) => {
    const params = new URLSearchParams({terminal: terminal.address, pid: String(terminal.pid ?? 0), created_ms: String(created_ms ?? 0)})
    const stream = new EventSource(WUWEI_API_ORIGIN + '/api/agent/herdr/watch?' + params)
    function close() {
      if (!stream.onmessage) return
      stream.onmessage = stream.onerror = null
      stream.close()
    }
    // Never let EventSource silently reconnect to a new occupant.
    stream.onerror = () => { close(); end() }
    stream.onmessage = e => {
      try {
        const frame: HerdrFrame = JSON.parse(e.data)
        if (!frame.ended) return receive(frame)
      } catch { /* A malformed stream must be reopened from a fresh snapshot. */ }
      close()
      end()
    }
    return close
  },
  sendInboxInput: async (snapshot: NonNullable<ReturnType<typeof inboxSnapshot>>, input: {text: string; images?: string[]} | {keys: string[]}) => {
    if ('text' in input && input.images?.length) return webPost<{ok: boolean}>('personal/session-images', {...snapshot, ...input})
    if (!native) return webPost<{ok: boolean}>('agent/herdr/keys', {...snapshot, ...input})
    const {terminal, instance} = snapshot
    await Agent.sendInboxInput(terminal, {
      turn: instance.turn ?? 0, status: instance.status ?? '', kind: instance.kind ?? '',
      group_id: instance.group_id ?? '', vault: instance.vault ?? '', message: instance.message ?? '',
      pid: instance.pid, created_ms: instance.created_ms,
    }, 'text' in input ? input.text : '', 'keys' in input ? input.keys : [])
    return {ok:true}
  },
  spawnHerdr: async (req: SpawnHerdrRequest) => {
    await workspaceSync
    return native ? Agent.spawnHerdr(req) : webPost<HerdrTerminal>('agent/herdr/spawn', req)
  },
  killIdleHerdr: (req: KillIdleHerdrRequest) => native ? Agent.killIdleHerdr(req) : webPost<boolean>('agent/herdr/kill-idle', req),
  killHerdr: async (terminal: string) => {
    await (native ? Agent.killHerdr(terminal) : webPost('agent/herdr/kill', {terminal}))
  },
  focusHerdr: async (terminal: string, mode: 'focus' | 'peek'): Promise<void> => {
    if (terminal.includes('/')) {
      const item = (await agentApi.inbox()).find(row => row.terminal.address === terminal)
      if (!item) throw Error(tr('终端已变化，请刷新后重试'))
      window.dispatchEvent(new CustomEvent('wuwei:show-remote-terminal', {detail: item}))
      return
    }
    await (native ? Agent.focusHerdr(terminal, mode) : webPost('agent/herdr/focus', {terminal, mode}))
  },
  sendHerdrKeys: async (terminal: string, keys: string[]) => {
    await (native ? Agent.sendHerdrKeys(terminal, keys) : webPost('agent/herdr/keys', {terminal, keys}))
  },
}

export interface Engine {provider: 'codex' | 'claude' | 'gemini' | 'agy'; model: string}
export interface MachineModels {bot: Engine; agent: Engine}
export interface PersonalCompanion {
  name?: string
  call_me?: string
  tone?: 'warm' | 'playful' | 'direct'
  avatar?: 'portrait' | 'robot' | 'none'
}
export interface PersonalConfig {
  companion?: PersonalCompanion
  memory_root: string
  machines?: Record<string, MachineModels>
  auto_sync?: boolean
  ignored_paths?: string[]
}
export interface PersonalConfigResponse {
  config: PersonalConfig & {ignored_paths: string[]}
  local_bot_clis?: Partial<Record<Engine['provider'], boolean>>
  initialized: boolean
  git_status: GitStatus
}
export interface PersonalInitRequest {dir: string; git?: boolean; git_init?: boolean; bind?: boolean}
export interface PersonalInitResult {dir: string; created: string[]; skipped: string[]; git_initialized: boolean}
export interface PersonalSkillTrigger {type: string; command?: string; event?: string; cron?: string}
export interface PersonalSkillRuntime {autonomy: string}
export interface PersonalSkillCollaboration {
  mode?: string
  label?: string
  style?: string
  preferred_skills?: string[]
  starters?: string[]
}
export type PersonalSkillRequires = Record<string, unknown>
export interface PersonalSkill {
  id: string
  name: string
  description: string
  layer: 'vault' | 'personal' | 'user' | 'builtin'
  path: string
  triggers: PersonalSkillTrigger[]
  collaboration?: PersonalSkillCollaboration
  runtime: PersonalSkillRuntime
  requires?: PersonalSkillRequires
  memory_scope?: string
}
export interface PersonalProfileFile {path: string; content: string; truncated?: boolean}
export interface PersonalInboxItem {path: string; title: string; status: string; created_at?: string}
export interface PersonalContextResponse {
  memory_root: string
  initialized: boolean
  profile: PersonalProfileFile[]
  inbox: PersonalInboxItem[]
  active_vault: {name: string; root?: string; group_id?: string; active_note?: string; open_notes?: string[]}
}
interface PersonalInput {
  active_note?: string
  selection?: string
  group_id?: string
  exclude_context?: boolean
}
export interface BoardFollow {
  root: string; path: string; machine: string; created_ms: number; sync_status?: string; project_version?: string
  handoff_from?: string; handoff_version?: string
}
export interface BoardTracking extends Pick<BoardFollow, 'path' | 'machine' | 'created_ms' | 'sync_status'> {
  agent_id: string; state: string; progress?: number; stale?: boolean; failed?: boolean
}
export interface PersonalChatRequest extends PersonalInput {
  images?: string[]
  root?: string
  machine?: string
  created_ms?: number
  request_id: string; message: string; agent_id?: string; skill_id?: string; review_for?: string; mode?: string; vault_only?: boolean
  board_follow?: BoardFollow
  board_recipient?: Pick<BoardFollow, 'root' | 'machine' | 'created_ms'>
}
export interface PersonalTriggeredSkill {
  id: string
  name: string
  source: PersonalSkill['layer']
  reason: string
  draft_path?: string
}
export interface PersonalChatMessage {
  image_count?: number
  bot_machine?: string
  bot_engine?: Engine
  request_id?: string
  tools?: PersonalToolCall[]
  agent_id?: string
  host_snapshot?: boolean
  skill_id?: string
  skill_name?: string
  skill_list?: boolean
  expression?: 'happy' | 'curious' | 'caring'
  id: string
  role: 'user' | 'assistant'
  turn_id?: string
  status?: '' | 'queued' | 'running' | 'done' | 'stopped' | 'error' | 'topic'
  content: string
  time: string
  active_note?: string
  mode?: string
  triggered_skills?: PersonalTriggeredSkill[]
  sources?: {kind: 'vault' | 'memory'; path: string}[]
  lookup_status?: 'disabled' | 'limited' | 'empty' | 'found'
  error?: string
  tasks?: PersonalChatTask[]
  agents?: PersonalChatAgent[]
  draft_list?: boolean
  review_hint?: boolean
  drafts?: PersonalDraftRef[]
  review?: {for: string; index: number; action: DraftAction}
}
export interface PersonalChatTask {path: string; title?: string; status: string}
export interface PersonalDraftRef {path: string; version: string}
export interface PersonalOverview {
  pending?: number; herdr: boolean; sessions: number; waiting: number; working: number
  focus?: Pick<PersonalChatAgent, 'state' | 'workspace' | 'directory'>
}
export interface PersonalChatAgent {
  created_ms?: number
  other_vault?: boolean
  id: string; provider: string; machine: string; state: string; title?: string; progress?: number
  herdr?: boolean; workspace?: string; directory?: string; group_id?: string; group_name?: string; linked_note?: string
}
export interface PersonalExecutionEvent {
  at: number
  call_id?: string
  kind: 'status' | 'tool' | 'permission' | 'lifecycle'
  state: string
  title?: string
  turn?: number
  percent?: number
}
export interface PersonalToolCall {
  call_id?: string
  summary?: string
  args?: string
  output?: string
  name: string
  state: 'started' | 'completed' | 'failed' | 'stopped'
  started_ms: number
  completed_ms?: number
}
export interface SessionControls {
  version: string
  pause?: boolean
  resume?: boolean
  can_receive?: boolean
  fork: 'native' | 'brief'
}
export type SessionOperation = 'pause' | 'resume' | 'fork' | 'handoff'
export interface SessionRequest {
  id: string
  version: string
  action: SessionOperation
  text?: string
  target?: string
  target_version?: string
  provider?: string
}
export interface PersonalExecutionMessage {
  image_files?: string[]
  at: number
  role: 'user' | 'assistant'
  text: string
  delivery?: 'queued' | 'steered'
}
export interface PersonalExecutionContext {
  used: number
  window?: number
  model?: string
}
export interface PersonalExecution {
  agent: PersonalChatAgent
  pid?: number
  replies?: {at: number; text: string}[]
  messages?: PersonalExecutionMessage[]
  context?: PersonalExecutionContext
  controls?: SessionControls
  tools?: PersonalToolCall[]
  turn?: number
  observed_ms: number
  created_ms?: number
  detail?: string
  exit_code?: number
  events: PersonalExecutionEvent[]
  approval_requests?: PersonalExecutionEvent[]
  events_unavailable?: boolean
  tools_issue?: 'unidentified' | 'ambiguous' | 'missing' | 'reader'
}
export interface BoardReport {
  scoped: boolean; limited?: boolean
  completed: number; failed: number; pending: number
  files?: string[]
  tests?: {runner: string; state: 'started' | 'completed' | 'failed'}[]
}
export interface BoardExecution extends PersonalExecution {
  verified?: boolean; pending?: string; waiting?: boolean; report?: BoardReport; handoff_version?: string
  review_sessions?: import('./mygo').BoardReviewSession[]
}
export interface PersonalChatState {
  state: 'idle' | 'working'
  active_turn_id: string
  activity: string
  phases?: string[]
  tools?: PersonalToolCall[]
  queued_count: number
  message_count?: number
  error?: string
}
export interface PersonalChatHistory extends PersonalChatState {
  root?: string
  streaming_text: string
  messages: PersonalChatMessage[]
}
export interface PersonalChatResponse extends PersonalChatState {
  status: 'queued' | 'running' | 'done' | 'error' | 'stopped'
  user_message: PersonalChatMessage
  messages: PersonalChatMessage[]
}
export type PersonalEvent =
  | {type: 'snapshot'; data: PersonalChatHistory}
  | {type: 'state'; data: PersonalChatState}
  | {type: 'message'; data: PersonalChatMessage}
  | {type: 'delta'; data: {turn_id: string; delta: string}}
  | {type: 'activity'; data: {turn_id: string; activity: string; reset?: boolean}}
  | {type: 'cleared'}
export interface PersonalRunRequest extends PersonalInput {
  skill_id: string
  input?: string
  save_draft?: boolean
}
export interface PersonalRunResult {
  skill_id: string
  output?: string
  draft_path?: string
  draft_error?: string
  error?: string
}

export const getPersonalConfig = (signal?: AbortSignal) => request<PersonalConfigResponse>('/api/personal/config', {signal})
export const savePersonalConfig = (cfg: Partial<PersonalConfig>) => webPost<PersonalConfigResponse>('personal/config', cfg)
export const initPersonalRepo = (req: PersonalInitRequest) => webPost<PersonalInitResult>('personal/init', req)
export const getPersonalSkills = (signal?: AbortSignal) => request<{skills: PersonalSkill[]}>('/api/personal/skills', {signal})
export const getPersonalContext = (groupId?: string, signal?: AbortSignal) =>
  request<PersonalContextResponse>('/api/personal/context' + (groupId ? '?' + new URLSearchParams({group_id: groupId}) : ''), {signal})
export type DraftAction = 'fact' | 'decision' | 'dismiss'
export const previewPersonalDraft = (path: string, signal?: AbortSignal) =>
  request<{body: string; version: string; title?: string}>('/api/personal/draft?' + new URLSearchParams({path}), {signal})
export const reviewPersonalDraft = (data: {path: string; version: string; action: DraftAction}) =>
  webPost<{path: string}>('personal/review', data)
// App mounts one timeline keyed by vault. Bind its reads before the stream
// effect starts, independently of status polls from a switching library.
let timeline: {root?: string} | undefined
const personalRoot = () => timeline ? timeline.root : lastOpenedRoot
export function bindPersonalTimeline(root?: string) {
  const current = {root}
  timeline = current
  return () => { if (timeline === current) timeline = undefined }
}
const personalRootQuery = (root?: string) => root === undefined ? '' : '?' + new URLSearchParams({root})
function botPath(path: string, bot: string) {
  return bot === 'local' ? path : path + (path.includes('?') ? '&' : '?') + new URLSearchParams({bot})
}
export const getPersonalChat = (signal?: AbortSignal, root = personalRoot(), bot = 'local') =>
  request<PersonalChatHistory>(botPath('/api/personal/chat' + personalRootQuery(root), bot), {signal})
export const getPersonalOverview = (signal?: AbortSignal, bot = 'local') => request<PersonalOverview>(botPath('/api/personal/overview', bot), {signal})
export const getBoardTracking = (root: string, signal?: AbortSignal) =>
  webPost<{links: BoardTracking[]}>('personal/tracking', {root}, signal)
export type BriefingItem = import('./mygo').BoardItem & {waiting?: boolean}
interface TaskBriefing {
  tasks: BriefingItem[]
  completed?: import('./mygo').BoardItem[]
  links: BoardTracking[]
}
export type ProjectTask = import('./mygo').BoardItem & {
  project?: string; dependencies?: string[]; unresolved?: boolean; modified?: number
}
export interface ProjectFeed {tasks: ProjectTask[]; projects: Record<string, string>; links: BoardTracking[]}
export const projectFeed = (root: string, dates: boolean, signal: AbortSignal) =>
  webPost<ProjectFeed>('personal/tracking', {root, projects: true, dates}, signal)
export const planGoal = (root: string, goal: string, signal: AbortSignal, bot: string) =>
  webPost<{steps: {title: string; task: string}[]}>(botPath('personal/plan', bot), {root, goal}, signal)
export const validateProjectPlan = (root: string, notes: CreateRequest[]) =>
  webPost<{invalid_path: string}>('personal/plan/validate', {root, notes})
export async function getTaskBriefing(root: string, previous: string[], signal?: AbortSignal): Promise<TaskBriefing> {
  const body = {root, briefing: true, previous: previous.length ? previous : undefined}
  // Keep completion checks under the assistant API's 256 KiB request limit.
  // Every response contains the whole active list, so retain the latest one.
  if (previous.length < 2 || new TextEncoder().encode(JSON.stringify(body)).byteLength < 256 * 1024) {
    return webPost<TaskBriefing>('personal/tracking', body, signal)
  }
  const mid = Math.floor(previous.length / 2)
  const first = await getTaskBriefing(root, previous.slice(0, mid), signal)
  const last = await getTaskBriefing(root, previous.slice(mid), signal)
  return {...last, completed: [...(first.completed ?? []), ...(last.completed ?? [])]}
}
const trackedSession = (root: string, {path, agent_id, machine, created_ms}: BoardTracking) =>
  ({root, path, agent_id, machine, created_ms})
export const getBoardExecution = (root: string, link: BoardTracking, signal?: AbortSignal, review?: BoardTracking[]) =>
  webPost<BoardExecution>('personal/tracking/execution', {
    ...trackedSession(root, link), review: review?.map(({agent_id, machine, created_ms}) => ({agent_id, machine, created_ms})),
  }, signal)
export const stopBoardTracking = (root: string, link: BoardTracking) =>
  webPost<{ok: boolean}>('personal/tracking/stop', trackedSession(root, link))
export const getHerdrSessions = (signal?: AbortSignal, bot?: string) =>
  request<{agents: PersonalChatAgent[]}>('/api/personal/agents?herdr=1&links=1' + (bot ? '&' + new URLSearchParams({bot}) : ''), {signal})
export const getPersonalExecution = (id: string, signal?: AbortSignal, replies = false) =>
  request<PersonalExecution>('/api/personal/execution?' + new URLSearchParams(replies ? {id, replies: '1'} : {id}), {signal, cache: 'no-store'})
export async function getSessionImage(id: string, created: number, image: string, signal: AbortSignal) {
  const query = new URLSearchParams({id, replies: '1', created_ms: String(created), image})
  const result = await request<unknown>('/api/personal/execution?' + query, {signal, cache:'no-store'})
  if (typeof result !== 'string' || !result) throw Error(tr('图片不可用'))
  return result
}
export const controlSession = (req: SessionRequest) =>
  webPost<{action: SessionOperation; id: string}>('personal/session', req)
export const getPersonalAgents = (ids: string[], signal?: AbortSignal, links = false, herdr = false) =>
  request<{agents: PersonalChatAgent[]}>('/api/personal/agents?' + new URLSearchParams(ids.map(id => ['id', id])) + (links ? '&links=1' : '') + (herdr ? '&herdr=1' : ''), {signal})
export const newPersonalTopic = (root = personalRoot(), bot = 'local') => webPost<PersonalChatHistory>(botPath('personal/topic', bot), {root})
export const stopPersonalChat = (turnId: string, bot = 'local') =>
  webPost<{ok: boolean}>(botPath('personal/stop', bot), {turn_id: turnId, clear_queue: false})
export const cancelPersonalQueueItem = (turnId: string, bot = 'local') =>
  webPost<{ok: boolean; turn_id: string; queued_count: number}>(botPath('personal/queue/cancel', bot), {turn_id: turnId})

function streamRoot(root?: string) {
  return root && /^(?:[a-z]:[\\/]|\\\\)/i.test(root) ? root.replaceAll('\\', '/').toLowerCase() : root
}

export function subscribePersonalEvents(receive: (event: PersonalEvent) => void, disconnected: () => void = () => {}, root = personalRoot(), bot = 'local') {
  if (native) {
    const controller = new AbortController()
    const {signal} = controller
    const key = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
    // The native bridge carries only the stream key. Each connection must
    // start with a snapshot from the displayed vault before forwarding rows.
    let ready = false
    const off = eventsForPersonal(key, event => {
      if (event.type === 'snapshot') {
        ready = root === undefined || streamRoot(event.data.root) === streamRoot(root)
        if (!ready) disconnected()
      }
      if (ready) receive(event)
    })
    const connect = () => {
      ready = false
      void Desktop.watchPersonal.with({signal})(key, bot).catch(() => {
        if (signal.aborted) return
        disconnected()
        setTimeout(() => { if (!signal.aborted) connect() }, 3000)
      })
    }
    connect()
    return () => { off(); controller.abort() }
  }
  if (typeof EventSource === 'undefined') {
    disconnected()
    return () => {}
  }
  const events = new EventSource(WUWEI_API_ORIGIN + botPath('/api/personal/events' + personalRootQuery(root), bot))
  for (const type of ['snapshot', 'message', 'state', 'delta', 'activity', 'cleared'] as const) {
    events.addEventListener(type, event => {
      if (type === 'cleared') return receive({type})
      const data = JSON.parse((event as MessageEvent).data)
      receive({type, data})
    })
  }
  // EventSource reconnects automatically. Every new stream starts with a
  // full snapshot, so a disconnected tab never needs to replay old deltas.
  events.onerror = disconnected
  return () => events.close()
}

function eventsForPersonal(key: string, receive: (event: PersonalEvent) => void) {
  return events.wuweiPersonal.on(frame => {
    if (frame.key !== key) return
    const [name, payload] = frame.frame.split('\n')
    const type = name.slice(7)
    if (type === 'cleared') return receive({type})
    if (type === 'snapshot' || type === 'message' || type === 'state' || type === 'delta' || type === 'activity') {
      receive({type, data: JSON.parse(payload.slice(6))})
    }
  })
}

export const sendPersonalChat = (req: PersonalChatRequest, signal?: AbortSignal, bot = 'local') =>
  webPost<PersonalChatResponse>(botPath(req.images?.length ? 'personal/chat-images' : 'personal/chat', bot), {...req, root: req.root ?? req.board_follow?.root ?? req.board_recipient?.root ?? personalRoot()}, signal)
export const clearPersonalChat = (root = personalRoot(), bot = 'local') =>
  request<{ok: boolean}>(botPath('/api/personal/chat' + personalRootQuery(root), bot), {method: 'DELETE', headers: {'X-Wuwei-Request': '1'}})
export const runPersonalSkill = (req: PersonalRunRequest, signal?: AbortSignal, bot = 'local') => webPost<PersonalRunResult>(botPath('personal/run-skill', bot), req, signal)
export const syncPersonalRepo = ({root, git}: {root: string; git: GitStatus}) =>
  webPost<GitActionResult>('personal/sync', {root, branch: git.branch, upstream: git.upstream ?? '', change_id: git.change_id})

export const gitApi = {
  sync: (target: GitSyncTarget) => native ? Desktop.gitSync(target) : webPost<GitActionResult>('git/sync', target),
  status: (signal?: AbortSignal) => (native ? Desktop.gitStatus.with({signal})() : request<GitStatus>('/api/git/status', {signal})),
  diff: (signal?: AbortSignal) => (native ? Desktop.gitDiff.with({signal})() : request<GitDiffResult>('/api/git/diff', {signal})),
  pull: () => (native ? Desktop.gitPull() : webPost<GitActionResult>('git/pull', {})),
  commit: (message: string, files: string[] = []) => (native ? Desktop.gitCommit(message, files) : webPost<GitActionResult>('git/commit', {message, files})),
  push: () => (native ? Desktop.gitPush() : webPost<GitActionResult>('git/push', {})),
}

let sharedES: EventSource | null = null
const agentSubs = new Set<(ev: AgentStreamEvent) => void>()
const indexSubs = new Set<(ev: IndexEvent) => void>()
const herdrSubs = new Set<() => void>()
const workspaceSubs = new Set<(ev: WorkspaceGroupEvent) => void>()

function ensureWebSSE() {
  if (typeof EventSource === 'undefined') return
  if (sharedES?.readyState === EventSource.CLOSED) sharedES = null
  if (sharedES) return
  const es = (sharedES = new EventSource(WUWEI_API_ORIGIN + '/api/events'))
  es.addEventListener('agent', (e) => { try { const d = JSON.parse((e as MessageEvent).data); agentSubs.forEach((fn) => fn(d)) } catch {} })
  const onIndex = (e: MessageEvent) => { try { const d = JSON.parse(e.data); indexSubs.forEach((fn) => fn(d)) } catch {} }
  es.addEventListener('index', onIndex)
  es.addEventListener('index_error', onIndex)
  es.addEventListener('herdr', () => { herdrSubs.forEach((fn) => fn()) })
  es.addEventListener('workspace', (e) => { try { const d = JSON.parse((e as MessageEvent).data); workspaceSubs.forEach((fn) => fn(d)) } catch {} })
  es.onmessage = (e) => {
    try { const d = JSON.parse(e.data); if (d?.card_id) agentSubs.forEach((fn) => fn(d)); else if (d?.root !== undefined) indexSubs.forEach((fn) => fn(d)) } catch {}
  }
}
// An initial 409 before a vault opens permanently closes the browser's EventSource.
export function reconnectEvents() {
  if (native || !sharedES) return
  sharedES.close()
  sharedES = null
  ensureWebSSE()
}
const releaseWebSSE = () => {
  if (!agentSubs.size && !indexSubs.size && !herdrSubs.size && !workspaceSubs.size && sharedES) {
    sharedES.close(); sharedES = null
  }
}

export interface WorkspaceGroupEvent {
  root: string
  action?: string
  name?: string
  new_name?: string
  color?: number
  focus?: string
  paths?: string[]
  hops?: {from: string; to: string}[]
  replace?: boolean
  include_pinned?: boolean
}

export interface WorkspaceStateSync {
  available: boolean
  root: string
  selected_group: string
  groups: {
    id: string
    name: string
    color: number
    selected: boolean
    active_note: string
    cards: {path: string; pinned: boolean; minimized: boolean}[]
  }[]
  machines?: HerdrMachine[]
  terminals?: WorkspaceTerminalSnapshot[]
}

// Preserve publication order even when a previous bridge call is still in flight.
let workspaceSync = Promise.resolve()
let lastSnapshot = '', lastPublication = 0
export function syncWorkspaceState(snap: WorkspaceStateSync): Promise<void> {
  // Card dragging changes geometry on every frame, but not the context.
  const snapshot = JSON.stringify(snap), now = performance.now()
  if (snapshot === lastSnapshot && now - lastPublication < 10000) return workspaceSync
  lastSnapshot = snapshot
  lastPublication = now
  workspaceSync = workspaceSync.catch(() => {}).then(() =>
    native ? Desktop.syncWorkspaceState(snap) : webPost<void>('workspace/state', snap))
  void workspaceSync.catch(() => { if (snapshot === lastSnapshot) lastSnapshot = '' })
  return workspaceSync
}
export const consumeWorkspaceActions = (): Promise<WorkspaceGroupEvent[]> =>
  native ? Desktop.consumeWorkspaceActions() : request<WorkspaceGroupEvent[]>('/api/workspace/actions').catch(() => [])
export function onWorkspaceAction(fn: (ev: WorkspaceGroupEvent) => void) {
  if (native) return events.wuweiWorkspace.on(fn)
  workspaceSubs.add(fn); ensureWebSSE(); return () => { workspaceSubs.delete(fn); releaseWebSSE() }
}

export const onMenuCommand = (fn: (cmd: string) => void) => (native ? events.wuweiCommand.on(fn) : undefined)
export function onAgentEvent(fn: (ev: AgentStreamEvent) => void) {
  if (native) return events.wuweiAgent.on(fn as (ev: Event) => void)
  agentSubs.add(fn); ensureWebSSE(); return () => { agentSubs.delete(fn); releaseWebSSE() }
}
export function onHerdrEvent(fn: () => void) {
  if (native) return events.wuweiHerdr.on(() => fn())
  herdrSubs.add(fn); ensureWebSSE(); return () => { herdrSubs.delete(fn); releaseWebSSE() }
}
export function onIndexEvent(fn: (ev: IndexEvent) => void) {
  if (native) return events.wuweiIndex.on(fn)
  indexSubs.add(fn); ensureWebSSE(); return () => { indexSubs.delete(fn); releaseWebSSE() }
}
