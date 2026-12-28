import {useCallback, useEffect, useRef, useState} from 'react'
import {readStorage} from './api.ts'
import {showBrowserAlert} from './browserAlert.ts'
import {tr} from './i18n.ts'
import type {MonitorEvent, MonitorStatus} from './mygo'

const action = 'wuwei:open-monitor'
const key = 'wuwei.hostd.notifications'
const lastKey = key + '.last'

export function eventDescription(e: Pick<MonitorEvent,'kind' | 'value'> & {recovered?:boolean}) {
  if (e.kind === 'offline') return e.recovered ? tr('设备重新上线') : tr('设备离线')
  if (e.kind === 'dropped') return tr('新增丢弃事件 {0} 条',e.value)
  if (e.recovered) {
    switch (e.kind) {
      case 'cpu': return tr('CPU 使用率恢复正常')
      case 'memory': return tr('内存使用率恢复正常')
      case 'disk': return tr('磁盘余量恢复正常')
      case 'pending': return tr('队列积压缓解')
      default: return tr('已恢复')
    }
  }
  switch (e.kind) {
    case 'cpu': return tr('CPU 使用率过高（{0}%）',e.value.toFixed(1))
    case 'memory': return tr('内存使用率过高（{0}%）',e.value.toFixed(1))
    case 'disk': return tr('磁盘仅剩 {0}%',e.value.toFixed(1))
    case 'pending': return tr('积压 {0} 条事件',e.value)
    default: return tr('异常')
  }
}

export function useDeviceNotifications() {
  const supported = typeof window !== 'undefined' && window.isSecureContext && typeof Notification !== 'undefined' &&
    typeof Notification.requestPermission === 'function'
  const [enabled, enable] = useState(() => !!supported && Notification.permission === 'granted' && readStorage<boolean>(key,false) === true)
  const [failed, fail] = useState(false)
  const [requested, request] = useState(false)
  const seen = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (!supported) return
    const url = new URL(location.href)
    if (url.searchParams.get('monitor') === '1') {
      request(true)
      url.searchParams.delete('monitor')
      history.replaceState(history.state,'',url)
    }
    const open = () => request(true)
    const receive = (e:MessageEvent) => { if (e.data === action) open() }
    const sync = (e:StorageEvent) => {
      if (e.key === key || e.key == null) enable(e.newValue === 'true' && Notification.permission === 'granted')
    }
    navigator.serviceWorker?.addEventListener('message',receive)
    window.addEventListener(action,open)
    window.addEventListener('storage',sync)
    return () => {
      navigator.serviceWorker?.removeEventListener('message',receive)
      window.removeEventListener(action,open)
      window.removeEventListener('storage',sync)
    }
  }, [supported])
  const observe = useCallback((monitor:MonitorStatus) => {
    const events = monitor.events || []
    const previous = seen.current
    seen.current = new Set(events.map(e => e.id))
    // Establish the baseline on first load and while notifications are off.
    if (!previous || !enabled) return
    const added = events.filter(e => !previous.has(e.id))
    const id = added[0]?.id
    if (!id) return
    try {
      if (localStorage.getItem(lastKey) === id) return
      localStorage.setItem(lastKey,id)
    } catch { /* In-memory deduplication still applies. */ }
    // Keep machine names and projects off the lock screen.
    const body = added.length === 1 ? eventDescription(added[0]) : tr('设备状态有 {0} 条新变化',added.length)
    void showBrowserAlert(tr('Wuwei 设备监控'), {body,tag:'wuwei-monitor',data:{target:'monitor'}},action)
      .catch(() => fail(true))
  }, [enabled])
  async function toggle() {
    try {
      const next = !enabled && (Notification.permission === 'granted' || await Notification.requestPermission() === 'granted')
      enable(next)
      fail(!enabled && !next)
      try { localStorage.setItem(key,JSON.stringify(next)) } catch { /* Window only. */ }
    } catch { fail(true) }
  }
  return {supported, enabled, failed, toggle, observe, requested, request}
}
