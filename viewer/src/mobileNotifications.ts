import {useEffect, useRef, useState} from 'react'
import {readStorage} from './api'
import {tr} from './i18n'
import type {InboxEvent} from './inboxModel'

// Android requires persistent notifications. The worker only handles taps,
// and has no fetch handler, cache, or background polling.
async function showAlert(event: InboxEvent, count: number, vault: string) {
  const title = tr('Herdr · {0}', vault)
  const body = count > 1 ? tr('{0} 条新通知', count)
    : [event.machine || tr('本机'), ['done','finished'].includes(event.status) ? tr('已完成') : tr('待处理'), event.title].join(' · ')
  const options = {body, tag: 'wuwei-herdr-' + vault}
  if (navigator.serviceWorker) {
    try {
      const registration = await navigator.serviceWorker.register('./assets/notificationWorker.js')
      if (!registration.active && registration.installing) {
        const worker = registration.installing
        await new Promise<void>((resolve, reject) => worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') resolve()
          if (worker.state === 'redundant') reject()
        }))
      }
      await registration.showNotification(title, options)
      return
    } catch { /* Some browsers support only page notifications. */ }
  }
  const alert = new Notification(title, options)
  alert.onclick = () => { window.focus(); alert.close() }
}

export function useMobileNotifications(root: string, vault: string, events: InboxEvent[]) {
  const supported = window.isSecureContext && typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function'
  const key = 'wuwei.mobile.notifications.' + root
  const [enabled, setEnabled] = useState(() => supported && Notification.permission === 'granted' && readStorage<boolean>(key, false))
  const [failed, setFailed] = useState(false)
  const last = useRef(events[0]?.at ?? 0)
  useEffect(() => {
    const added = events.filter(e => !e.read && e.at > last.current)
    last.current = events[0]?.at ?? 0
    if (enabled && added.length) void showAlert(added[0], added.length, vault).catch(() => setFailed(true))
  }, [events, enabled, vault])

  async function toggle() {
    try {
      const next = !enabled && (Notification.permission === 'granted' || await Notification.requestPermission() === 'granted')
      setEnabled(next)
      setFailed(!enabled && !next)
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Session only. */ }
    } catch { setFailed(true) }
  }
  return {supported, enabled, failed, toggle}
}
