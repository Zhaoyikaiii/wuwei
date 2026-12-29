import {useEffect, useEffectEvent, useLayoutEffect, useMemo, useState} from 'react'
import type {Camera} from './graphDrawing'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, native, webPost, type GitStatus} from './api'
import {Library, type PortableFile, type PortableRequest} from './mygo'
import {decodePortable, encodePortable, installPortable, mergePortable, readingKey} from './portableWorkspace'
import {retryDelay} from './gitWorkflow'
import {milestone} from './performanceStats'
import {tr} from './i18n'
import {useView} from './store'
import type {Walk} from './useWalk'
import type {useWorkspace} from './desk'

const request = (req: PortableRequest, keepalive = false) => native ? Library.portableWorkspace(req) : webPost<PortableFile>('workspace/portable', req, undefined, keepalive)

export function usePortableWorkspace(walk: Walk, desk: ReturnType<typeof useWorkspace>, git: GitStatus | undefined) {
  const {root} = walk
  const cache = useQueryClient()
  const [saving, setSaving] = useState(false)
  const sync = useMemo(() => ({
    pending: null as Promise<void> | null, reading: false, dirty: false, importing: false,
    base: '', merged: false, timer: 0, version: 0, groups: walk.allGroups, selected: walk.group.id,
  }), [root])
  const autoKey = 'wuwei.portable.auto.' + root
  const views = native ? localStorage : sessionStorage
  const [, bump] = useState(0)
  const auto = !!root && views.getItem(autoKey) !== 'off'
  const key = ['portable-workspace', root]
  const file = useQuery({
    queryKey: key, enabled: false, gcTime: 0, retry: false, networkMode: 'always', structuralSharing: false,
    queryFn: async () => {
      const f = await request({root})
      return {hash: f.content_hash, content: f.content, data: f.content ? decodePortable(root, f.content) : undefined, fromDisk: true}
    },
  })
  async function pullFromGit() {
    if (!git?.is_repo) return ''
    if (git.error) throw Error(git.error)
    if (!git.branch || !git.upstream) return tr('当前分支没有上游，已跳过拉取')
    if (desk.drafts.unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
    const start = performance.now()
    const result = await gitApi.sync({root, branch: git.branch, upstream: git.upstream, pull_only: true})
    void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
    if (!result.ok) throw Error(result.error || tr('Git 操作失败'))
    milestone(root, 'pull', start)
    if (result.commit) desk.refresh()
    return result.summary
  }
  const pull = useQuery({
    queryKey: ['vault-open', root], enabled: !!root && (!native || !!git), gcTime: 0, staleTime: Infinity, networkMode: 'always',
    retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async ({signal}) => {
      // Remote web clients connect to a single-writer server; opening a tab must not run git pull on it.
      const summary = native ? await pullFromGit() : ''
      if (!signal.aborted) await file.refetch()
      return summary
    },
  })
  const retryPull = useEffectEvent(() => {
    if (!desk.drafts.unsaved() && !sync.pending) void pull.refetch()
  })
  useEffect(() => {
    if (!file.isError || file.isFetching) return
    window.addEventListener('online', retryPull)
    return () => window.removeEventListener('online', retryPull)
  }, [file.isError, file.isFetching])
  useEffect(() => {
    if (!pull.error || pull.isFetching) return
    const seconds = retryDelay(errorText(pull.error), pull.errorUpdateCount - 1)
    if (!seconds) return
    const timer = window.setTimeout(retryPull, seconds * 1000)
    window.addEventListener('online', retryPull)
    return () => { clearTimeout(timer); window.removeEventListener('online', retryPull) }
  }, [pull.error, pull.errorUpdateCount, pull.isFetching])

  const saved = file.data?.data
  const openLayout = useEffectEvent((data: ReturnType<typeof decodePortable>) => {
    window.dispatchEvent(new Event('wuwei:flush-reading'))
    const groups = installPortable(root, data, walk.allGroups, localStorage)
    const cameras = new Map<string, {cam: Camera}>()
    walk.importedViews.clear()
    for (const {group, camera, reading} of data.groups) {
      if (camera) {
        walk.importedViews.set(group.id, camera)
        cameras.set(group.id, {cam: camera})
      }
      views.setItem(readingKey(root, group.id), JSON.stringify(reading.map(r => [r.path, r.top])))
    }
    views.setItem('wuwei.camera.v1.' + root, JSON.stringify(Object.fromEntries(cameras)))
    sync.importing = true
    walk.importGroups(groups, data.selected)
    const prefs = data.preferences
    if (prefs) {
      const view = useView.getState()
      if (view.leaderKey !== prefs.leaderKey || JSON.stringify(view.keybindings) !== JSON.stringify(prefs.keybindings)) {
        view.applyShortcuts({leaderKey: prefs.leaderKey, keybindings: prefs.keybindings})
      }
      view.setTheme(prefs.theme)
      desk.savePrefs(prefs.writing)
    }
    milestone(root, 'workspace')
  })
  const [openError, setOpenError] = useState('')
  const ready = file.isSuccess && !!file.data.hash && !openError && !file.isFetching && !pull.isFetching && pull.isSuccess
  const enabled = auto && ready

  function snapshot(include: boolean) {
    const {theme, leaderKey, keybindings} = useView.getState()
    return encodePortable(walk.allGroups, localStorage, include ? {theme, leaderKey, keybindings, writing: desk.prefs} : undefined,
      walk.group.id, views, walk.camera.current)
  }

  useLayoutEffect(() => {
    if (!file.data?.fromDisk) return
    clearTimeout(sync.timer)
    sync.version++
    sync.dirty = sync.merged = false
    setOpenError('')
    try {
      if (saved) openLayout(saved)
      else sync.base = snapshot(false)
    } catch (e) { setOpenError(errorText(e)) }
  }, [sync, file.data, saved])

  // Serialize saves per vault. Queued edits use the hash returned by the
  // previous save, even if the user closes several cards in quick succession.
  async function save(include: boolean, automatic = false, keepalive = false) {
    if (!ready) throw Error(tr('同步尚未就绪，请稍后重试'))
    if (!automatic) window.dispatchEvent(new Event('wuwei:flush-reading'))
    clearTimeout(sync.timer)
    const local = snapshot(include)
    const version = ++sync.version
    sync.dirty = false
    const write = async () => {
      const previous = cache.getQueryData<typeof file.data>(key)
      if (!previous?.hash) throw Error(tr('同步尚未就绪，请稍后重试'))
      if (automatic && local === sync.base && !sync.merged) return
      let hash = previous.hash
      let content = sync.merged ? mergePortable(sync.base, local, previous.content) : local
      let merged = sync.merged
      for (let attempt = 0; ; attempt++) {
        const data = decodePortable(root, content)
        try {
          const result = await request({root, content, expected_hash: hash}, keepalive)
          sync.base = local
          // After a conflict only install the merged result if no later edit
          // is waiting. Otherwise rebase that edit on this result first.
          const apply = merged && sync.version === version
          sync.merged = merged && !apply
          cache.setQueryData(key, {hash: result.content_hash, data, content, fromDisk: apply})
          void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
          return
        } catch (e) {
          if (attempt || !(native || (e instanceof Error && 'status' in e && e.status === 409))) throw e
          const latest = await request({root})
          if (!latest.content || latest.content_hash === hash) throw e
          decodePortable(root, latest.content)
          content = mergePortable(sync.base, local, latest.content)
          hash = latest.content_hash
          merged = true
        }
      }
    }
    setSaving(true)
    const job = sync.pending ? sync.pending.then(write, write) : write()
    sync.pending = job
    try { await job }
    catch (e) {
      if (version === sync.version && automatic) sync.dirty = true
      throw e
    } finally {
      if (sync.pending === job) { sync.pending = null; setSaving(false) }
    }
  }
  async function toggleAuto(on: boolean, include: boolean) {
    if (on) await save(include)
    views.setItem(autoKey, on ? 'on' : 'off')
    bump(v => v + 1)
  }
  async function flush(keepalive = false) {
    walk.flush()
    if (enabled) window.dispatchEvent(new Event('wuwei:flush-reading'))
    if (enabled && sync.dirty) await save(!!saved?.preferences, true, keepalive)
    else await sync.pending
  }
  const writeChanges = useEffectEvent((keepalive = false) => {
    void flush(keepalive).catch(e => desk.setIssue(errorText(e)))
  })
  const schedule = useEffectEvent((immediate = false) => {
    if (!enabled || sync.importing) return
    sync.dirty = true
    sync.version++
    clearTimeout(sync.timer)
    if (immediate) writeChanges(true)
    else sync.timer = window.setTimeout(writeChanges, 900)
  })
  const theme = useView(s => s.theme)
  const leader = useView(s => s.leaderKey), bindings = useView(s => s.keybindings)
  useLayoutEffect(() => {
    const previous = sync.groups, selected = sync.selected
    sync.groups = walk.allGroups
    sync.selected = walk.group.id
    if (sync.importing) {
      if (previous !== sync.groups) {
        sync.importing = false
        sync.base = snapshot(!!saved?.preferences)
      }
      return
    }
    const structural = selected !== sync.selected || previous.length !== sync.groups.length ||
      previous.some((g, i) => g.id !== sync.groups[i].id || g.walk.items.length !== sync.groups[i].walk.items.length)
    schedule(structural)
  }, [sync, walk.allGroups, walk.group.id, desk.prefs, theme, leader, bindings])

  async function refresh() {
    if (document.hidden || sync.pending || sync.reading || sync.importing || desk.drafts.unsaved()) return
    if (file.isError && !file.isFetching) {
      await file.refetch()
      return
    }
    if (!enabled) return
    if (sync.dirty) {
      await flush()
      return
    }
    const version = sync.version
    sync.reading = true
    try {
      const latest = await request({root})
      if (sync.version !== version || desk.drafts.unsaved() || !latest.content_hash ||
        latest.content_hash === file.data?.hash) return
      const data = latest.content ? decodePortable(root, latest.content) : undefined
      cache.setQueryData(key, {hash: latest.content_hash, data, content: latest.content, fromDisk: true})
    } finally { sync.reading = false }
  }
  const checkForChanges = useEffectEvent(() => { void refresh().catch(e => desk.setIssue(errorText(e))) })
  useEffect(() => {
    if (!enabled) return
    const changed = () => schedule()
    const hide = () => writeChanges(true)
    const visibility = () => document.hidden ? hide() : checkForChanges()
    const timer = window.setInterval(checkForChanges, 4000)
    window.addEventListener('wuwei:layout-changed', changed)
    window.addEventListener('pagehide', hide)
    window.addEventListener('focus', checkForChanges)
    window.addEventListener('online', checkForChanges)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      clearTimeout(sync.timer)
      clearInterval(timer)
      window.removeEventListener('wuwei:layout-changed', changed)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('focus', checkForChanges)
      window.removeEventListener('online', checkForChanges)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [sync, enabled])
  return {pull, file, saving, saved, save, openError, toggleAuto, auto, flush,
    refresh: () => { void refresh().catch(e => desk.setIssue(errorText(e))) }}
}
