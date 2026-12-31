import type {AgentProvider} from './api'
import type {ModelChoice} from './mygo'

export function normalizeAgentKey(agent?: string) {
  const key = (agent || '').trim().toLowerCase().replace(/^herdr:/, '').replace(/\.exe$/, '')
  return key === 'antigravity' ? 'agy' : key
}

export function normalizeModelMachine(machine?: string) {
  const m = (machine || '').trim()
  return !m || m === 'local' || m === '__local__' || m === '*' ? '' : m
}

function catalogCacheKey(agent?: string, machine?: string) {
  return `${normalizeModelMachine(machine) || 'local'}:${normalizeAgentKey(agent)}`
}

export function supportsModelCatalog(agent?: string) {
  const key = normalizeAgentKey(agent)
  return key === 'agy' || key === 'codex'
}

export function catalogCommandLabel(agent?: string) {
  const key = normalizeAgentKey(agent)
  if (key === 'codex') return 'codex debug models'
  if (key === 'agy') return 'agy models'
  return ''
}

export type ModelOption = {value: string; label: string}
export type ModelGroup = {label: string; items: ModelOption[]}

export function groupModelOptions(agent: string, items: readonly ModelOption[]): ModelGroup[] {
  const key = normalizeAgentKey(agent)
  if (key !== 'agy' || items.length <= 6) {
    return items.length ? [{label: '', items: [...items]}] : []
  }
  const buckets = new Map<string, ModelOption[]>()
  for (const item of items) {
    const id = item.value.toLowerCase()
    const family = id.startsWith('claude') ? 'CLAUDE' : id.startsWith('gemini') ? 'GEMINI' : 'OTHER'
    const list = buckets.get(family) ?? []
    list.push(item)
    buckets.set(family, list)
  }
  if (buckets.size < 2) return [{label: '', items: [...items]}]
  const order = ['GEMINI', 'CLAUDE', 'OTHER']
  return order.filter(name => buckets.has(name)).map(label => ({label, items: buckets.get(label)!}))
}

export type ModelCatalogEntry = {
  models?: ModelChoice[]
  syncedAt?: number
  loading: boolean
  error?: string
  source?: 'cli' | 'prewarm'
}

const emptyCatalog: ModelCatalogEntry = Object.freeze({loading: false})
const catalogs = new Map<string, ModelCatalogEntry>()
const inflight = new Map<string, Promise<ModelChoice[]>>()
const catalogListeners = new Set<() => void>()

function emitCatalog() {
  catalogListeners.forEach(fn => fn())
}

export function subscribeModelCatalog(listener: () => void) {
  catalogListeners.add(listener)
  return () => { catalogListeners.delete(listener) }
}

export function getModelCatalog(agent?: string, machine = ''): ModelCatalogEntry {
  return catalogs.get(catalogCacheKey(agent, machine)) ?? emptyCatalog
}

export function hydrateProviderModels(providers: readonly AgentProvider[], machine = '') {
  let changed = false
  for (const p of providers || []) {
    if (!p?.available || !p.models?.length) continue
    const key = normalizeAgentKey(p.id)
    if (!supportsModelCatalog(key)) continue
    const cacheKey = catalogCacheKey(key, machine)
    const prev = catalogs.get(cacheKey)
    const syncedAt = p.models_synced_at || Date.now()
    if (prev?.models?.length && (prev.syncedAt ?? 0) >= syncedAt && prev.source === 'cli') continue
    catalogs.set(cacheKey, {
      models: p.models,
      syncedAt,
      loading: prev?.loading ?? false,
      error: undefined,
      source: 'prewarm',
    })
    changed = true
  }
  if (changed) emitCatalog()
}

export async function loadAgentModels(
  agent: string,
  fetcher: (provider: string, refresh: boolean, machine?: string) => Promise<ModelChoice[]>,
  force = false,
  machine = '',
): Promise<ModelChoice[]> {
  const key = normalizeAgentKey(agent)
  if (!supportsModelCatalog(key)) return []
  const targetMachine = normalizeModelMachine(machine)
  const cacheKey = catalogCacheKey(key, targetMachine)
  const existing = catalogs.get(cacheKey)
  if (!force && existing?.models?.length) return existing.models
  const pending = inflight.get(cacheKey)
  if (pending && !force) return pending

  const provider = 'herdr:' + key
  catalogs.set(cacheKey, {
    ...existing,
    loading: true,
    error: undefined,
  })
  emitCatalog()

  const request = (async () => {
    try {
      const list = await fetcher(provider, force, targetMachine)
      const valid = Array.isArray(list) ? list.filter(m => m && validModelId(m.id)) : []
      if (valid.length > 0) {
        catalogs.set(cacheKey, {
          models: valid,
          syncedAt: Date.now(),
          loading: false,
          error: undefined,
          source: 'cli',
        })
      } else {
        catalogs.set(cacheKey, {
          ...catalogs.get(cacheKey),
          models: existing?.models,
          loading: false,
          error: 'empty',
        })
      }
      emitCatalog()
      return valid
    } catch (err) {
      catalogs.set(cacheKey, {
        ...catalogs.get(cacheKey),
        models: existing?.models,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      })
      emitCatalog()
      return existing?.models ?? []
    }
  })()

  inflight.set(cacheKey, request)
  void request.finally(() => {
    if (inflight.get(cacheKey) === request) inflight.delete(cacheKey)
  })
  return request
}

export function resetModelCatalog() {
  catalogs.clear()
  inflight.clear()
  emitCatalog()
}

export function herdrAgents(list: AgentProvider[]) {
  return (list || []).filter(p => p.available && p.runtime === 'herdr' && p.id.startsWith('herdr:') &&
    !['herdr:shell', 'herdr:terminal'].includes(p.id))
}

// Old traces retain the original name. Resolve only the agent for the next request.
export function herdrAgentId(list: AgentProvider[], preferred?: string) {
  const agents = herdrAgents(list)
  const id = preferred === 'codex' || preferred === 'gemini' ? 'herdr:' + preferred : preferred
  return agents.find(p => p.id === id)?.id ??
    (id === 'herdr:gemini' ? agents.find(p => p.id === 'herdr:agy')?.id : undefined) ?? ''
}

export function defaultHerdrAgent(list: AgentProvider[], preferred?: string) {
  return herdrAgentId(list, preferred) || herdrAgents(list)[0]?.id || ''
}

export const modelKey = (root: string, provider: string) => 'wuwei.herdr.model:' + JSON.stringify([root, provider])
const memory = new Map<string, string>()
const listeners = new Set<() => void>()

export function subscribeModels(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function validModelId(id: string) {
  return typeof id === 'string' && (id === '' || /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/.test(id))
}

export function selectedModel(root: string, provider: string) {
  if (!root || !provider?.startsWith('herdr:') || provider === 'herdr:shell' || provider === 'herdr:terminal') return ''
  const key = modelKey(root, provider)
  let id = memory.get(key)
  try { id ??= localStorage.getItem(key) ?? '' } catch { return '' }
  return validModelId(id) ? id : ''
}

export function chooseModel(key: string, id: string) {
  if (!validModelId(id)) return false
  try {
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
    memory.delete(key)
  } catch { memory.set(key, id) }
  listeners.forEach(fn => fn())
  return !memory.has(key)
}
