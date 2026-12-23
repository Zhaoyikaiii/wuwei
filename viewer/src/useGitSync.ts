import {useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, readStorage, type GitStatus} from './api'
import {tr} from './i18n'

export const syncMinutes = [1, 5, 15, 30, 60]
type Outcome = {key: string; at: string; summary: string; error?: string}

export function useGitSync(root: string, status: GitStatus | undefined, unsaved: () => string | undefined, paused: boolean, refresh: () => void) {
  const cache = useQueryClient()
  const {branch, upstream} = status || {}
  const key = root && branch && upstream ? 'wuwei.gitSync.' + JSON.stringify([root, branch, upstream]) : ''
  const [version, setVersion] = useState(0)
  const minutes = useMemo(() => {
    const saved = key ? readStorage(key, 0) : 0
    return syncMinutes.includes(saved) ? saved : 0
  }, [key, version])
  const [last, setLast] = useState<Outcome>()
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const outcome = last?.key === key ? last : undefined

  function configure(value: number) {
    if (!key) return
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value))
      else localStorage.removeItem(key)
      setVersion(n => n + 1)
    } catch (e) {
      setLast({key, at: '', summary: '', error: tr('设置保存失败 · {0}', errorText(e))})
    }
  }

  async function run() {
    if (!key || !branch || !upstream || running.current) return
    const dirty = unsaved()
    if (dirty) {
      setLast({key, at: '', summary: '', error: tr('请先保存或处理未保存的笔记 · {0}', dirty)})
      return
    }
    running.current = true
    setBusy(true)
    try {
      const result = await gitApi.sync({root, branch, upstream})
      setLast({key, at: new Date().toLocaleTimeString(), summary: result.summary,
        error: result.ok ? undefined : result.error || tr('Git 操作失败')})
    } catch (e) {
      setLast({key, at: new Date().toLocaleTimeString(), summary: '', error: errorText(e)})
    } finally {
      running.current = false
      setBusy(false)
      // 即使推送失败，合并也可能已改变磁盘内容。
      refresh()
      void cache.invalidateQueries({queryKey: ['git-diff']})
    }
  }

  const tick = useEffectEvent(() => {
    if (!paused && !unsaved()) void run()
  })
  useEffect(() => {
    if (!minutes) return
    const timer = window.setInterval(tick, minutes * 60_000)
    return () => window.clearInterval(timer)
  }, [key, minutes])

  return {minutes, configure, busy, outcome, run}
}
