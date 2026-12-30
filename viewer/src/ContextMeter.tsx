import type {PersonalExecutionContext} from './api'
import {getLocale, tr} from './i18n'

export type ContextTone = 'normal' | 'warn' | 'danger'

export interface ContextMeterInfo {
  used: number
  window?: number
  remaining?: number
  pct?: number
  tone: ContextTone
  model?: string
  usedLabel: string
  windowLabel?: string
  remainingLabel?: string
  pairLabel: string
  shortLabel: string
  ariaLabel: string
  detailLabel: string
}

export function formatContextTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0'
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000
    return `${m >= 10 ? Math.round(m) : Number(m.toFixed(1))}M`
  }
  if (tokens >= 100_000) return `${Math.round(tokens / 1000)}k`
  if (tokens >= 1000) return `${Number((tokens / 1000).toFixed(1))}k`
  return String(Math.round(tokens))
}

export function describeContextUsage(
  context?: PersonalExecutionContext | null,
  fallbackTokens?: number | null,
  fallbackModel?: string,
  cost?: number | null,
): ContextMeterInfo | undefined {
  const used = context?.used && context.used > 0
    ? context.used
    : fallbackTokens != null && fallbackTokens > 0 ? fallbackTokens : 0
  if (!used) return undefined
  const window = context?.window && context.window > 0 ? context.window : undefined
  const model = context?.model || fallbackModel || undefined
  const pct = window ? Math.min(100, Math.max(0, Math.round((used / window) * 100))) : undefined
  const remaining = window ? Math.max(0, window - used) : undefined
  const tone: ContextTone = pct != null && pct >= 90 ? 'danger' : pct != null && pct >= 70 ? 'warn' : 'normal'
  const usedLabel = formatContextTokens(used)
  const windowLabel = window ? formatContextTokens(window) : undefined
  const remainingLabel = remaining != null ? formatContextTokens(remaining) : undefined
  const pairLabel = windowLabel ? `${usedLabel} / ${windowLabel}` : usedLabel
  const shortLabel = pct != null ? `${pct}%` : usedLabel
  const locale = getLocale()
  const exactUsed = used.toLocaleString(locale)
  const exactWindow = window?.toLocaleString(locale)
  const detailParts = [
    exactWindow ? `${tr('已用 {0} / 总计 {1}', exactUsed, exactWindow)}${pct != null ? ` (${pct}%)` : ''}` : `${exactUsed} Token`,
    remaining != null ? tr('剩余 {0}', remaining.toLocaleString(locale)) : '',
    model || '',
    cost != null ? `≈ $${cost.toFixed(4)}` : '',
  ].filter(Boolean)
  const ariaLabel = tr('上下文 {0}', pct != null ? `${pairLabel} (${pct}%)` : usedLabel)
  return {
    used,
    window,
    remaining,
    pct,
    tone,
    model,
    usedLabel,
    windowLabel,
    remainingLabel,
    pairLabel,
    shortLabel,
    ariaLabel,
    detailLabel: detailParts.join(' · '),
  }
}

const RING_RADIUS = 7
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export function ContextRing({pct, tone = 'normal', size = 16}: {pct?: number; tone?: ContextTone; size?: number}) {
  const ratio = pct != null ? Math.min(1, Math.max(0, pct / 100)) : 0.68
  const filled = ratio > 0 ? Math.max(2.2, RING_CIRCUMFERENCE * ratio) : 0
  return <svg className="ctx-ring" width={size} height={size} viewBox="0 0 18 18" data-tone={tone} aria-hidden="true">
    <circle cx="9" cy="9" r={RING_RADIUS} fill="none" stroke="currentColor" strokeWidth="1.8" opacity="0.22"/>
    {filled > 0 && <circle cx="9" cy="9" r={RING_RADIUS} fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeDasharray={`${filled.toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`}
      strokeLinecap="round" transform="rotate(-90 9 9)"/>}
  </svg>
}
