import type {UsageBucket} from './api'

export function quotaProvider(...names: (string | undefined)[]) {
  for (const name of names) {
    const id = name?.toLowerCase().split(/[\\/:]/).pop()?.replace(/\.(exe|cmd)$/, '')
    if (id === 'codex' || id === 'claude' || id === 'gemini') return id
    if (id === 'agy' || id === 'antigravity') return 'agy'
  }
  return 'codex'
}

export function quotaWindows(buckets: UsageBucket[], model: string, now: number) {
  const secondary = /claude|gpt/i.test(model)
  return ['5h', 'weekly'].map(window => {
    const row = buckets.find(b => b.window === window && (!b.group || /claude|gpt/i.test(b.group) === secondary))
    const value = row?.remaining_percent
    const reset = row?.reset_time ? Date.parse(row.reset_time) : undefined
    const percent = value != null && Number.isFinite(value) && (reset == null || reset > now)
      ? Math.min(100, Math.max(0, Math.round(value))) : undefined
    return {window, percent, reset, group: row?.group}
  })
}
