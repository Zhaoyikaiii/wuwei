const STORAGE_KEY = 'wuwei:recent-dirs'
const MAX_DIRS = 8

type StoredDirs = Record<string, string[]>

export interface MachineCwdSource {
  terminal: {machine?: string; cwd?: string}
  created_ms?: number
  updated_ms?: number
}

export function normalizeDir(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  if (value.startsWith('/')) return value.replace(/([^/])\/+$/, '$1')
  if (/^[a-z]:[\\/]/i.test(value)) return value.replace(/([^:\\/])[\\/]+$/, '$1')
  return value
}

function sameDir(a: string, b: string): boolean {
  if (/^[a-z]:[\\/]/i.test(a) || /^[a-z]:[\\/]/i.test(b)) {
    return a.replaceAll('/', '\\').toLowerCase() === b.replaceAll('/', '\\').toLowerCase()
  }
  return a === b
}

function isUsefulDir(path: string): boolean {
  if (!path) return false
  return path !== '/' && path !== '~' && path !== '~/' && path !== '~\\'
}

function readAll(): StoredDirs {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: StoredDirs = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) out[k] = v.filter((item): item is string => typeof item === 'string')
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(data: StoredDirs) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function readRecentDirs(machineId: string): string[] {
  const key = machineId || 'local'
  return readAll()[key] ?? []
}

export function recordRecentDir(machineId: string, rawPath: string): string[] {
  const key = machineId || 'local'
  const path = normalizeDir(rawPath)
  if (!isUsefulDir(path)) return readRecentDirs(key)
  const all = readAll()
  const existing = all[key] ?? []
  const next = [path, ...existing.filter(item => !sameDir(item, path))].slice(0, MAX_DIRS)
  all[key] = next
  writeAll(all)
  return next
}

export function clearRecentDirs() {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

export function recommendDirsForMachine(
  machineId: string,
  rows: readonly MachineCwdSource[],
  options?: {localAliases?: readonly (string | undefined)[]; extra?: readonly (string | undefined)[]},
): string[] {
  const key = machineId || 'local'
  const aliases = new Set(
    (options?.localAliases ?? []).filter((value): value is string => !!value).map(v => v.toLowerCase()),
  )
  const result: string[] = []
  const push = (raw?: string) => {
    const dir = normalizeDir(raw || '')
    if (!isUsefulDir(dir)) return
    if (result.some(item => sameDir(item, dir))) return
    result.push(dir)
  }

  for (const dir of readRecentDirs(key)) push(dir)

  const stats = new Map<string, {dir: string; count: number; latest: number}>()
  for (const row of rows) {
    const rowMachine = row.terminal.machine || 'local'
    const matches = key === 'local'
      ? rowMachine === 'local' || aliases.has(rowMachine.toLowerCase())
      : rowMachine === key
    if (!matches) continue
    const dir = normalizeDir(row.terminal.cwd || '')
    if (!isUsefulDir(dir)) continue
    const normKey = /^[a-z]:[\\/]/i.test(dir) ? dir.replaceAll('/', '\\').toLowerCase() : dir
    const stamp = Math.max(row.updated_ms ?? 0, row.created_ms ?? 0)
    const entry = stats.get(normKey)
    if (entry) {
      entry.count += 1
      if (stamp > entry.latest) {
        entry.latest = stamp
        entry.dir = dir
      }
    } else {
      stats.set(normKey, {dir, count: 1, latest: stamp})
    }
  }
  const ranked = [...stats.values()].sort((a, b) => (b.count - a.count) || (b.latest - a.latest))
  for (const item of ranked) push(item.dir)

  for (const dir of options?.extra ?? []) push(dir)

  return result.slice(0, MAX_DIRS)
}
