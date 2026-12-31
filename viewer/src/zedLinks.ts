import {createContext, useContext, useSyncExternalStore} from 'react'

export const ZedEnabled = createContext(true)
export const noZed: ZedTarget = {mode: 'disabled'}

// iPadOS can advertise a desktop platform. The remote machine's OS says
// nothing about whether this browser can open desktop editor links.
export function isMobileClient() {
  return typeof navigator !== 'undefined' && (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (/Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1))
}

export type ZedMode = 'local' | 'ssh'

export interface ZedHostConfig {
  mode: ZedMode
  sshHost?: string
}

export interface ZedTarget {
  mode: ZedMode | 'disabled'
  sshHost?: string
  machine?: string
}

const STORAGE_KEY = 'wuwei:zed-hosts'
const EMPTY_MAP: Record<string, ZedHostConfig> = {}
const listeners = new Set<() => void>()
let cachedRaw: string | null | undefined
let cachedMap: Record<string, ZedHostConfig> = {}

function notify() {
  cachedRaw = undefined
  for (const fn of listeners) fn()
}

function readAll(): Record<string, ZedHostConfig> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === cachedRaw) return cachedMap
    cachedRaw = raw
    if (!raw) {
      cachedMap = {}
      return cachedMap
    }
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      cachedMap = parsed as Record<string, ZedHostConfig>
      return cachedMap
    }
  } catch { /* ignore */ }
  cachedMap = {}
  return cachedMap
}

export function setZedHostConfig(machine: string, next: ZedHostConfig | null) {
  if (!machine || typeof localStorage === 'undefined') return
  const all = {...readAll()}
  if (!next) delete all[machine]
  else all[machine] = {mode: next.mode, sshHost: next.sshHost?.trim() || undefined}
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
  } catch { /* ignore */ }
  notify()
}

export function clearZedHostConfigs() {
  if (typeof localStorage === 'undefined') return
  try { localStorage.removeItem(STORAGE_KEY) } catch { /* ignore */ }
  notify()
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY) notify() }
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(cb)
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

export function detectClientOs(): 'windows' | 'macos' | 'linux' | '' {
  if (typeof navigator === 'undefined') return ''
  const ua = (navigator.userAgent || '').toLowerCase()
  const platform = (navigator.platform || '').toLowerCase()
  if (ua.includes('windows') || platform.includes('win')) return 'windows'
  if (ua.includes('mac os') || platform.includes('mac')) return 'macos'
  if (ua.includes('linux') || platform.includes('linux')) return 'linux'
  return ''
}

function normalizeOs(os?: string): 'windows' | 'macos' | 'linux' | '' {
  const v = (os || '').toLowerCase()
  if (v === 'windows' || v === 'win32') return 'windows'
  if (v === 'darwin' || v === 'macos') return 'macos'
  if (v === 'linux' || v === 'wsl') return 'linux'
  return ''
}

export function defaultZedTarget(opts: {
  machine?: string
  machineOs?: string
  samplePath?: string
  clientOs?: 'windows' | 'macos' | 'linux' | ''
}): ZedTarget {
  const machine = opts.machine && opts.machine !== 'local' ? opts.machine : ''
  const client = opts.clientOs ?? detectClientOs()
  const remoteOs = normalizeOs(opts.machineOs) || (
    opts.samplePath ? (/^[A-Za-z]:[/\\]/.test(opts.samplePath) ? 'windows' : opts.samplePath.startsWith('/Users/') ? 'macos' : opts.samplePath.startsWith('/') ? 'linux' : '') : ''
  )
  // Cross-OS paths (e.g. Linux /data/... opened from Windows) must open via Zed SSH remote.
  if (machine && client && remoteOs && client !== remoteOs) {
    return {mode: 'ssh', sshHost: machine, machine}
  }
  // Named remote non-Windows hosts default to SSH unless the viewer shares the same host OS & user overrides to local.
  if (machine && remoteOs !== 'windows' && client === 'windows') {
    return {mode: 'ssh', sshHost: machine, machine}
  }
  if (machine && !remoteOs && client && machine !== 'localhost') {
    return {mode: 'ssh', sshHost: machine, machine}
  }
  return {mode: 'local', machine: machine || undefined}
}

export function resolveZedTarget(opts: {
  machine?: string
  machineOs?: string
  samplePath?: string
  clientOs?: 'windows' | 'macos' | 'linux' | ''
}): ZedTarget {
  const key = opts.machine && opts.machine !== 'local' ? opts.machine : ''
  const saved = key ? readAll()[key] : undefined
  if (saved) {
    return {
      mode: saved.mode,
      sshHost: saved.mode === 'ssh' ? (saved.sshHost || key) : undefined,
      machine: key || undefined,
    }
  }
  return defaultZedTarget(opts)
}

export function useZedTarget(machine?: string, machineOs?: string, samplePath?: string) {
  const enabled = useContext(ZedEnabled)
  const all = useSyncExternalStore(subscribe, readAll, () => EMPTY_MAP)
  const key = machine && machine !== 'local' ? machine : ''
  const saved = key ? all[key] : undefined
  const target: ZedTarget = saved
    ? {mode: saved.mode, sshHost: saved.mode === 'ssh' ? (saved.sshHost || key) : undefined, machine: key || undefined}
    : defaultZedTarget({machine: key, machineOs, samplePath})
  return {
    target: enabled ? target : noZed,
    hasOverride: !!saved,
    machineKey: key,
    update: (next: ZedHostConfig | null) => { if (key) setZedHostConfig(key, next) },
  }
}

function safeSshHost(raw: string) {
  const host = raw.trim()
  if (!host || !/^[a-zA-Z0-9._:@-]+$/.test(host) || host.includes('..')) return ''
  return host
}

function normalizeSlash(path: string) {
  return path.replaceAll('\\', '/').replace(/\/+$/, '')
}

export function buildZedHref(absPath: string, opts?: {line?: string; target?: ZedTarget}) {
  if (opts?.target?.mode === 'disabled') return ''
  const clean = normalizeSlash(absPath)
  if (!clean || /[\0\r\n"<>`]/.test(clean) || !/^(\/|[A-Za-z]:\/)/.test(clean)) return ''
  const encoded = clean.split('/').map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join('/')
  const pathPart = encoded.startsWith('/') ? encoded : '/' + encoded
  const suffix = opts?.line ? ':' + opts.line : ''
  const target = opts?.target
  if (target?.mode === 'ssh') {
    const host = safeSshHost(target.sshHost || target.machine || '')
    if (host) {
      return `zed://ssh/${host}${pathPart}${suffix}`
    }
  }
  return `zed://file${pathPart}${suffix}`
}

export function zedTagLabel(target?: ZedTarget) {
  if (target?.mode === 'ssh') {
    const host = target.sshHost || target.machine
    return host ? `Zed · ${host}` : 'Zed SSH'
  }
  return 'Zed'
}
