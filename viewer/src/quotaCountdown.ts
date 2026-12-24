import {tr} from './i18n.ts'

export function formatResetCountdown(iso?: string): string {
  if (!iso) return ''
  const target = Date.parse(iso)
  if (!Number.isFinite(target)) return ''
  const diffSec = Math.round((target - Date.now()) / 1000)
  if (diffSec <= 0) return tr('即将重置')
  const mins = Math.ceil(diffSec / 60)
  if (mins < 60) return tr('{0} 分钟后重置', mins)
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return remMins > 0 ? tr('{0} 小时 {1} 分后重置', hours, remMins) : tr('{0} 小时后重置', hours)
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? tr('{0} 天 {1} 小时后重置', days, remHours) : tr('{0} 天后重置', days)
}
