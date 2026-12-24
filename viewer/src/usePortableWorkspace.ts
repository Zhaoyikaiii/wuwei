import {useEffect, useEffectEvent, useRef, useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, native, webPost, type GitStatus} from './api'
import {Library, type PortableFile, type PortableRequest} from './mygo'
import {decodePortable, encodePortable, installPortable, readingKey, layoutIndex, layoutChanges, type LayoutIndex} from './portableWorkspace'
import {retryDelay} from './gitWorkflow'
import {milestone} from './performanceStats'
import {tr} from './i18n'
import {useView} from './store'
import type {Walk} from './useWalk'
import type {useWorkspace} from './desk'

const request = (req: PortableRequest) => native ? Library.portableWorkspace(req) : webPost<PortableFile>('workspace/portable', req)

export function usePortableWorkspace(walk: Walk, desk: ReturnType<typeof useWorkspace>, git: GitStatus | undefined) {
  const {root} = walk
  const cache = useQueryClient()
  const [saving, setSaving] = useState(false)
  const applied = useRef('')
  const pending = useRef<Promise<void> | null>(null)
  const autoKey = 'wuwei.portable.auto.' + root
  const sharedKey = 'wuwei.portable.shared.' + root
  const [autoVersion, bump] = useState(0)
  const views = native ? localStorage : sessionStorage
  // 浏览器标签有各自的画布，不能让后台空白标签沿用另一个标签的写权限。
  const preference = root && views.getItem(autoKey)
  const autoHash = preference === 'off' ? '' : preference
  const localKey = 'wuwei.keep-group.' + root
  const keepGroup = views.getItem(localKey) !== 'off'
  function toggleKeepGroup() {
    views.setItem(localKey, keepGroup ? 'off' : 'on')
    bump(v => v + 1)
  }
  const shared = () => JSON.parse(views.getItem(sharedKey) || 'null') as {hash: string; ids: string[]} | null
  const baseKey = 'wuwei.layout-base.' + root
  function baseline(): LayoutIndex | undefined {
    const base = JSON.parse(views.getItem(baseKey) || 'null')
    return base && base.hash === shared()?.hash ? base.index : undefined
  }
  function remember(hash: string, data: ReturnType<typeof decodePortable>) {
    const ids = data.groups.map(g => g.group.id)
    views.setItem(baseKey, JSON.stringify({hash, index: layoutIndex(data)}))
    views.setItem(sharedKey, JSON.stringify({hash, ids}))
  }
  const pull = useQuery({
    queryKey: ['vault-open', root], enabled: !!root && !!git, gcTime: 0, staleTime: Infinity, networkMode: 'always',
    retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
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
    },
  })
  const retryPull = useEffectEvent(() => {
    if (!desk.drafts.unsaved() && !pending.current) void pull.refetch()
  })
  useEffect(() => {
    if (!pull.error || pull.isFetching) return
    const seconds = retryDelay(errorText(pull.error), pull.errorUpdateCount - 1)
    if (!seconds) return
    const timer = window.setTimeout(retryPull, seconds * 1000)
    window.addEventListener('online', retryPull)
    return () => { clearTimeout(timer); window.removeEventListener('online', retryPull) }
  }, [pull.error, pull.errorUpdateCount, pull.isFetching])
  const key = ['portable-workspace', root, pull.dataUpdatedAt]
  const file = useQuery({
    queryKey: key, enabled: !!root && !pull.isPending && !pull.isFetching, gcTime: 0, staleTime: Infinity, retry: false, networkMode: 'always',
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
      const f = await request({root})
      return {hash: f.content_hash, content: f.content, data: f.content ? decodePortable(root, f.content) : undefined}
    },
  })
  const saved = file.data?.data
  function changes(base = baseline()) {
    if (!saved) return []
    const local = decodePortable(root, encodePortable(walk.allGroups, localStorage, undefined, walk.group.id, views))
    return layoutChanges(layoutIndex(local), layoutIndex(saved), base)
  }
  function restore(fresh = false, merge?: 'local' | 'remote' | 'auto') {
    if (!saved || desk.drafts.unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
    const base = !fresh && merge ? baseline() : undefined
    const diff = base ? changes(base) : []
    if (merge === 'auto' && diff.some(d => d.conflict)) throw Error(tr('两端修改了同一工作组，请在跨设备页面选择要保留的布局'))
    const keep = new Set(diff.filter(d => d.localOnly || (merge === 'local' && d.conflict)).map(d => d.id))
    const incoming = {...saved, groups: saved.groups.filter(g => !keep.has(g.group.id))}
    // 已同步后从库中移除的组不再带回。第一次导入时保留仅在本机创建的其他组。
    const removed = new Set(fresh ? [walk.group.id] : shared()?.ids || [])
    for (const id of keep) removed.delete(id)
    const remaining = walk.allGroups.filter(g => !removed.has(g.id) || incoming.groups.some(next => next.group.id === g.id))
    const available = [...incoming.groups.map(g => g.group), ...remaining.filter(g => !incoming.groups.some(next => next.group.id === g.id))].filter(g => !g.archivedAt)
    const preferred = keepGroup && !fresh ? walk.group.id : saved.selected
    const active = available.find(g => g.id === preferred) || available.find(g => g.id === saved.selected) || available[0]
    if (!active) throw Error(tr('请至少保留一个未归档的工作组'))
    const groups = installPortable(root, incoming, remaining, localStorage)
    const cameras = JSON.parse(views.getItem('wuwei.camera.v1.' + root) || '{}')
    for (const {group, camera, reading} of incoming.groups) {
      if (camera) {
        walk.importedViews.set(group.id, camera)
        cameras[group.id] = {cam: camera}
      }
      views.setItem(readingKey(root, group.id), JSON.stringify(reading.map(r => [r.path, r.top])))
    }
    views.setItem('wuwei.camera.v1.' + root, JSON.stringify(cameras))
    walk.importGroups(groups, active.id, removed)
    remember(file.data!.hash, saved)
    if (autoHash && file.data) { views.setItem(autoKey, file.data.hash); bump(v => v + 1) }
  }
  useEffect(() => {
    if (!root) { applied.current = ''; return }
    if (applied.current === root || !file.isSuccess || !pull.isSuccess || pull.isFetching) return
    applied.current = root
    const g = walk.group
    const fresh = !shared() && walk.allGroups.length === 1 && g.id === 'default' && g.name === '默认' &&
      !g.launch && !g.plan && !g.walk.items.length && !g.scope.trail.length
    try {
      const hash = file.data.hash
      if (saved && (shared()?.hash ?? autoHash) !== hash) restore(fresh, 'auto')
      else if (saved && !baseline()) remember(hash, saved)
      if (preference === null && native && git?.push_on_close) {
        views.setItem(autoKey, hash)
        bump(v => v + 1)
      }
      milestone(root, 'workspace')
    } catch (e) { desk.setIssue(errorText(e)) }
  }, [root, file.isSuccess, saved, walk, desk, pull.isSuccess, pull.isFetching])

  const lastHash = autoHash || shared()?.hash
  const changedElsewhere = !!file.data && !!lastHash && lastHash !== file.data.hash
  async function save(include: boolean, automatic = false, enable = !!autoHash) {
    if (pending.current) await pending.current
    const previous = cache.getQueryData<typeof file.data>(key)
    if (!previous || pull.isFetching || file.isError) throw Error(tr('同步尚未就绪，请稍后重试'))
    if (automatic && previous.hash !== views.getItem(autoKey)) throw Error(tr('工作区版本已变化，请先导入或手动写入'))
    window.dispatchEvent(new Event('wuwei:flush-reading'))
    const {theme, palette, leaderKey, keybindings} = useView.getState()
    const content = encodePortable(walk.allGroups, localStorage, include ? {theme, palette, leaderKey, keybindings, writing: desk.prefs} : undefined, walk.group.id, views, walk.camera.current)
    if (automatic && previous.content === content) return
    const data = decodePortable(root, content)
    setSaving(true)
    pending.current = request({root, content, expected_hash: previous.hash}).then(result => {
      cache.setQueryData(key, {hash: result.content_hash, data, content})
      remember(result.content_hash, data)
      if (enable) views.setItem(autoKey, result.content_hash)
      void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
    })
    try { await pending.current } catch (e) {
      await file.refetch()
      throw e
    } finally { pending.current = null; setSaving(false) }
  }
  async function toggleAuto(enabled: boolean, include: boolean) {
    if (enabled) await save(include, false, true)
    else views.setItem(autoKey, 'off')
    bump(v => v + 1)
  }
  async function flush() {
    walk.flush()
    if (pending.current) await pending.current
    if (autoHash && !pull.isError) await save(!!saved?.preferences, true)
  }
  const writeChanges = useEffectEvent(() => { void flush().catch(e => desk.setIssue(errorText(e))) })
  const theme = useView(s => s.theme), palette = useView(s => s.palette)
  const leader = useView(s => s.leaderKey), bindings = useView(s => s.keybindings)
  const enabled = !!autoHash && !!file.data && !changedElsewhere && !pull.isFetching && !pull.isError && !file.isError
  useEffect(() => {
    if (!enabled) return
    let timer: number
    const schedule = () => { clearTimeout(timer); timer = window.setTimeout(writeChanges, 5000) }
    schedule()
    window.addEventListener('wuwei:layout-changed', schedule)
    return () => { clearTimeout(timer); window.removeEventListener('wuwei:layout-changed', schedule) }
  }, [root, enabled, autoVersion, walk.allGroups, walk.group.id, desk.prefs, theme, palette, leader, bindings])
  function applyPreferences() {
    const p = saved?.preferences
    if (!p) return
    const view = useView.getState()
    view.applyShortcuts({leaderKey: p.leaderKey, keybindings: p.keybindings})
    view.setTheme(p.theme)
    view.setPalette(p.palette)
    desk.savePrefs(p.writing)
  }
  return {pull, file, saving, saved, save, restore, changes, keepGroup, toggleKeepGroup, applyPreferences, toggleAuto, auto: !!autoHash, changedElsewhere, flush}
}
