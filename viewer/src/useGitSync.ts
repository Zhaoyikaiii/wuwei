import {useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, readStorage, type GitStatus} from './api'
import {tr} from './i18n'

export const syncMinutes = [1, 5, 15, 30, 60]
export type GitMode = 'off' | 'local' | 'idle' | 'periodic'
type Outcome = {key: string; at: string; summary: string; error?: string}
type Schedule = {mode: GitMode; minutes: number}

function readSchedule(key: string): Schedule {
  const saved = key && readStorage<unknown>(key, null)
  // 已经设置固定间隔的知识库继续沿用原计划。
  if (typeof saved === 'number' && syncMinutes.includes(saved)) return {mode: 'periodic', minutes: saved}
  if (saved && typeof saved === 'object' && 'mode' in saved && 'minutes' in saved &&
    (saved.mode === 'local' || saved.mode === 'idle' || saved.mode === 'periodic') &&
    typeof saved.minutes === 'number' && syncMinutes.includes(saved.minutes)) {
    return {mode: saved.mode, minutes: saved.minutes}
  }
  return {mode: 'off', minutes: 5}
}

export function useGitSync(root: string, status: GitStatus | undefined, unsaved: () => string | undefined, paused: boolean, refresh: () => void) {
  const cache = useQueryClient()
  const {branch, upstream, change_id: changeID} = status || {}
  const key = root && branch && !branch.startsWith('HEAD (') ? 'wuwei.gitSync.' + JSON.stringify([root, branch, upstream]) : ''
  const [version, setVersion] = useState(0)
  const {mode, minutes} = useMemo(() => readSchedule(key), [key, version])
  const idle = mode === 'local' || mode === 'idle'
  const enabled = mode !== 'off'
  const [last, setLast] = useState<Outcome>()
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const outcome = last?.key === key ? last : undefined

  function configure(nextMode: GitMode, value = minutes) {
    if (!key) return
    try {
      if (nextMode === 'off') localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify({mode: nextMode, minutes: value}))
      setVersion(n => n + 1)
    } catch (e) {
      setLast({key, at: '', summary: '', error: tr('设置保存失败 · {0}', errorText(e))})
    }
  }

  async function run(automatic = false) {
    const localOnly = automatic && mode === 'local'
    if (!key || !branch || (!localOnly && !upstream) || running.current) return
    const dirty = unsaved()
    if (dirty) {
      setLast({key, at: '', summary: '', error: tr('请先保存或处理未保存的笔记 · {0}', dirty)})
      return
    }
    running.current = true
    setBusy(true)
    try {
      const result = await gitApi.sync({root, branch, upstream: upstream || '', local_only: localOnly,
        expected_changes: automatic && idle ? changeID : undefined})
      setLast({key, at: new Date().toLocaleTimeString(), summary: result.summary,
        error: result.ok ? undefined : result.error || tr('Git 操作失败')})
    } catch (e) {
      setLast({key, at: new Date().toLocaleTimeString(), summary: '', error: errorText(e)})
    } finally {
      running.current = false
      setBusy(false)
      // 本地提交只改变 Git 状态。远端同步即使推送失败，合并也可能已改变磁盘内容。
      if (localOnly) void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
      else refresh()
      void cache.invalidateQueries({queryKey: ['git-diff']})
    }
  }

  // 未被索引的附件或外部编辑器的保存也需要重置倒计时。
  useEffect(() => {
    if (!idle) return
    const timer = window.setInterval(() => {
      void cache.invalidateQueries({queryKey: ['git-status-bar', root], refetchType: 'active'})
    }, 12_000)
    return () => window.clearInterval(timer)
  }, [cache, idle, root])

  const tick = useEffectEvent(() => {
    if (!enabled || paused || status?.has_staged || unsaved() || running.current) return false
    void run(true)
    return true
  })
  const revision = idle ? changeID : 'periodic'
  const waiting = idle && !!status?.files?.length
  useEffect(() => {
    if (!key || !enabled || !revision || (mode === 'local' && !waiting)) return
    const delay = minutes * 60_000
    function attempt() {
      timer = window.setTimeout(attempt, tick() ? delay : 5000)
    }
    let timer = window.setTimeout(attempt, delay)
    return () => window.clearTimeout(timer)
  }, [key, enabled, mode, minutes, revision, waiting])

  const label = mode === 'local' ? tr('静置 {0} 分钟后提交', minutes)
    : mode === 'idle' ? tr('静置 {0} 分钟后同步', minutes) : enabled ? tr('每 {0} 分钟', minutes) : ''
  return {mode, minutes, enabled, label, available: !!key, configure, busy, outcome, run}
}
