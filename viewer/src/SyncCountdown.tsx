import {useState, useEffect} from 'react'
import {tr} from './i18n'

export function SyncCountdown({plan, paused}: {plan?: {at: number; attempt: number}; paused?: boolean}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!plan || paused) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [plan, paused])
  if (paused) return tr('已暂停')
  if (!plan) return null
  const left = Math.max(0, Math.ceil((plan.at - now) / 1000))
  return <span>{plan.attempt > 0 && tr('重试 {0} · ', plan.attempt)}{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
}
