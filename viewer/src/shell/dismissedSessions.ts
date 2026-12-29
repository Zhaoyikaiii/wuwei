import {useSyncExternalStore} from 'react'

const STORAGE_KEY = 'wuwei.dismissed.sessions.v1'
const listeners = new Set<() => void>()

function readSet(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return new Set()
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? new Set(arr.filter((v): v is string => typeof v === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

let current = readSet()

function emit() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...current].slice(-400)))
  } catch { /* ignore storage quota errors */ }
  for (const fn of listeners) fn()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const getSnapshot = () => current

export function dismissSession(key: string) {
  if (current.has(key)) return
  current = new Set(current)
  current.add(key)
  emit()
}

export function dismissSessions(keys: string[]) {
  let changed = false
  const next = new Set(current)
  for (const k of keys) {
    if (!next.has(k)) {
      next.add(k)
      changed = true
    }
  }
  if (!changed) return
  current = next
  emit()
}

export function restoreSession(key: string) {
  if (!current.has(key)) return
  current = new Set(current)
  current.delete(key)
  emit()
}

export function restoreDismissedSessions() {
  if (!current.size) return
  current = new Set()
  emit()
}

export function useDismissedSessions() {
  const set = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return {
    set,
    count: set.size,
    has: (key: string) => set.has(key),
    dismiss: dismissSession,
    dismissMany: dismissSessions,
    restoreAll: restoreDismissedSessions,
  }
}
