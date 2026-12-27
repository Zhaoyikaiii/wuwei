import {useEffect, useEffectEvent, useMemo, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, native, readStorage, type GitStatus} from './api'
import {tr} from './i18n'
import type {GitSyncScope} from './mygo'
import {allChanges, inScope, retryDelay, validScope} from './gitWorkflow'

export const syncMinutes = [1, 5, 15, 30, 60]
export type GitMode = 'off' | 'local' | 'idle' | 'periodic'
type Outcome = {key: string; at: string; summary: string; error?: string}
type Schedule = {mode: GitMode; minutes: number; scope: GitSyncScope; invalid?: boolean; onClose?: boolean}

function readSchedule(key: string): Schedule {
  const saved = key && readStorage<unknown>(key, null)
  // 已经设置固定间隔的知识库继续沿用原计划。
  if (typeof saved === 'number' && syncMinutes.includes(saved)) return {mode: 'periodic', minutes: saved, scope: allChanges}
  if (saved && typeof saved === 'object' && 'mode' in saved && 'minutes' in saved &&
    (saved.mode === 'off' || saved.mode === 'local' || saved.mode === 'idle' || saved.mode === 'periodic') &&
    typeof saved.minutes === 'number' && syncMinutes.includes(saved.minutes)) {
    const scope = 'scope' in saved ? saved.scope : allChanges
    if (!validScope(scope)) return {mode:'off', minutes: saved.minutes, scope: allChanges, invalid: true}
    return {mode: saved.mode, minutes: saved.minutes, scope,
      onClose: 'onClose' in saved && typeof saved.onClose === 'boolean' ? saved.onClose : undefined}
  }
  return {mode: 'off', minutes: 5, scope: allChanges}
}

export function useGitSync(root: string, status: GitStatus | undefined, unsaved: () => string | undefined, paused: boolean, refresh: () => void) {
  const cache = useQueryClient()
  const {branch, upstream, change_id: changeID} = status || {}
  const key = root && branch && !branch.startsWith('HEAD (') ? 'wuwei.gitSync.' + JSON.stringify([root, branch, upstream]) : ''
  const [version, setVersion] = useState(0)
  const {mode: savedMode, minutes, scope, invalid, onClose} = useMemo(() => readSchedule(key), [key, version])
  const mode: GitMode = native ? savedMode : 'off'
  const closePush = native && !!key && !!upstream && mode !== 'local' && (onClose ?? (status?.push_on_close || mode === 'periodic' || mode === 'idle'))
  const idle = native && (mode === 'local' || mode === 'idle')
  const enabled = native && mode !== 'off'
  const [last, setLast] = useState<Outcome>()
  const [plan, setPlan] = useState<{at: number; attempt: number; key: string}>()
  const history = useMemo(() => {
    const items = readStorage<Outcome[]>(key + '.history', [])
    return Array.isArray(items) ? items.filter(x => x?.key === key).slice(0, 20) : []
  }, [key, last])
  function record(summary: string, error = '') {
    const item = {key, at: new Date().toLocaleString(), summary, error}
    // 不在历史中保存 Git 原始错误，避免写入远端地址及认证信息。
    const saved = {...item, error: error ? error.match(/^[\p{Script=Han}，。]{1,32}(?= · )/u)?.[0] || tr('Git 操作失败') : ''}
    try { localStorage.setItem(key + '.history', JSON.stringify([saved, ...history.slice(0, 19)])) } catch {}
    setLast(item)
  }
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const outcome = last?.key === key ? last : history[0]

  function configure(nextMode: GitMode, value = minutes, nextScope = scope, close = nextMode === mode ? onClose : undefined) {
    if (!native || !key || !validScope(nextScope)) return false
    try {
      localStorage.setItem(key, JSON.stringify({mode: nextMode, minutes: value, scope: nextScope, onClose: close}))
      setVersion(n => n + 1)
      return true
    } catch (e) {
      setLast({key, at: '', summary: '', error: tr('设置保存失败 · {0}', errorText(e))})
      return false
    }
  }

  const retryKey = key + '.pendingPush'
  async function finish(retryHead?: string) {
    if (!closePush || !branch || !upstream) return
    if (running.current || invalid || unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
    running.current = true
    setBusy(true)
    try {
      const result = await gitApi.sync({root, branch, scope, upstream, commit_and_push: true, retry_head: retryHead})
      // 只记下瞬时网络故障的原提交，重试不暂存后来编辑的文件。
      if (result.commit && retryDelay(result.error || '', 0)) localStorage.setItem(retryKey, result.commit)
      else localStorage.removeItem(retryKey)
      if (!result.ok) throw Error(result.error || tr('Git 操作失败'))
      record(result.summary)
    } catch (e) {
      record('', errorText(e))
      throw e
    } finally {
      running.current = false
      setBusy(false)
      void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
    }
  }

  const resumePush = useEffectEvent(() => {
    const head = localStorage.getItem(retryKey)
    if (!head || !closePush || paused || running.current || unsaved()) return
    void finish(head).catch(() => { /* finish records the failure for the Git panel */ })
  })
  useEffect(() => {
    if (!closePush || paused || status?.has_staged || status?.merging || status?.behind || !status?.ahead || !localStorage.getItem(retryKey)) return
    const timer = window.setTimeout(resumePush, 3000)
    window.addEventListener('online', resumePush)
    return () => { clearTimeout(timer); window.removeEventListener('online', resumePush) }
  }, [retryKey, closePush, paused, status?.has_staged, status?.merging, status?.ahead, status?.behind])

  async function run(automatic = false) {
    const localOnly = automatic && mode === 'local'
    if (invalid || !key || !branch || (!localOnly && !upstream) || running.current) return
    const dirty = unsaved()
    if (dirty) {
      setLast({key, at: '', summary: '', error: tr('请先保存或处理未保存的笔记 · {0}', dirty)})
      return
    }
    running.current = true
    setBusy(true)
    let failure = ''
    try {
      const result = await gitApi.sync({root, branch, scope, upstream: upstream || '', local_only: localOnly,
        expected_changes: automatic && idle ? changeID : undefined})
      failure = result.ok ? '' : result.error || tr('Git 操作失败')
      if (result.ok && !localOnly) localStorage.removeItem(retryKey)
      record(result.summary, failure)
    } catch (e) {
      failure = errorText(e)
      record('', failure)
    } finally {
      const count = automatic ? plan?.attempt || 0 : 0
      const retry = automatic ? retryDelay(failure, count) : 0
      setPlan(prev => prev?.key !== key ? prev : {key, at: Date.now() + (retry || minutes * 60) * 1000, attempt: retry ? count + 1 : 0})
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
    if (!enabled || paused || status?.has_staged || status?.merging || unsaved() || running.current) {
      setPlan(prev => prev && {...prev, at: Date.now() + 5000})
      return
    }
    void run(true)
  })
  const revision = idle ? changeID : 'periodic'
  const waiting = idle && !!status?.files?.some(file => inScope(scope, file))
  useEffect(() => {
    setPlan(prev => {
      if (!key || !enabled || !revision || (mode === 'local' && !waiting)) return
      // 提交成功而推送中断后工作树已干净，仍按短间隔重试。
      if (prev?.key === key && prev.attempt && mode === 'idle' && !waiting) return prev
      return {key, at: Date.now() + minutes * 60_000, attempt: 0}
    })
  }, [key, enabled, mode, minutes, revision, waiting, version])
  const schedule = enabled && plan?.key === key ? plan : undefined
  useEffect(() => {
    if (!schedule || busy) return
    const timer = window.setTimeout(() => tick(), Math.max(0, schedule.at - Date.now()))
    return () => window.clearTimeout(timer)
  }, [schedule, busy])

  const label = mode === 'local' ? tr('静置 {0} 分钟后提交', minutes)
    : mode === 'idle' ? tr('静置 {0} 分钟后同步', minutes) : enabled ? tr('每 {0} 分钟', minutes) : ''
  return {key, scope, invalid: native && invalid, mode, minutes, enabled, label, history, schedule, paused: paused || status?.has_staged || status?.merging, available: native && !!key, configure, busy, outcome, run, closePush, finish}
}
