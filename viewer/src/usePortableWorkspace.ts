import {useEffect, useEffectEvent, useRef, useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, native, webPost, type GitStatus} from './api'
import {Library, type PortableFile, type PortableRequest} from './mygo'
import {decodePortable, encodePortable, installPortable, readingKey} from './portableWorkspace'
import {retryDelay} from './gitWorkflow'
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
  const shared = () => JSON.parse(views.getItem(sharedKey) || 'null') as {hash: string; ids: string[]} | null
  function remember(hash: string, ids: string[]) {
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
      const result = await gitApi.sync({root, branch: git.branch, upstream: git.upstream, pull_only: true})
      void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
      if (!result.ok) throw Error(result.error || tr('Git 操作失败'))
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
  function restore(fresh = false) {
    if (!saved || desk.drafts.unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
    // 已同步后从库中移除的组不再带回。第一次导入时保留仅在本机创建的其他组。
    const removed = new Set(fresh ? [walk.group.id] : shared()?.ids || [])
    const groups = installPortable(root, saved, walk.allGroups.filter(g => !removed.has(g.id) ||
      saved.groups.some(next => next.group.id === g.id)), localStorage)
    const cameras = JSON.parse(views.getItem('wuwei.camera.v1.' + root) || '{}')
    for (const {group, camera, reading} of saved.groups) {
      if (camera) {
        walk.importedViews.set(group.id, camera)
        cameras[group.id] = {cam: camera}
      }
      views.setItem(readingKey(root, group.id), JSON.stringify(reading.map(r => [r.path, r.top])))
    }
    views.setItem('wuwei.camera.v1.' + root, JSON.stringify(cameras))
    walk.importGroups(groups, saved.selected, removed)
    remember(file.data!.hash, groups.map(g => g.id))
    if (autoHash && file.data) { views.setItem(autoKey, file.data.hash); bump(v => v + 1) }
  }
  useEffect(() => {
    if (!root) { applied.current = ''; return }
    if (applied.current === root || !file.isSuccess || !pull.isSuccess || pull.isFetching) return
    applied.current = root
    const g = walk.group
    const fresh = walk.allGroups.length === 1 && g.id === 'default' && g.name === '默认' &&
      !g.launch && !g.plan && !g.walk.items.length && !g.scope.trail.length
    try {
      const hash = file.data.hash
      if (saved && (shared()?.hash ?? autoHash) !== hash) restore(fresh)
      if (preference === null && native && git?.push_on_close) {
        views.setItem(autoKey, hash)
        bump(v => v + 1)
      }
    } catch (e) { desk.setIssue(errorText(e)) }
  }, [root, file.isSuccess, saved, walk, desk, pull.isSuccess, pull.isFetching])

  const changedElsewhere = !!autoHash && !!file.data && autoHash !== file.data.hash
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
      remember(result.content_hash, data.groups.map(g => g.group.id))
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
  return {pull, file, saving, saved, save, restore, applyPreferences, toggleAuto, auto: !!autoHash, changedElsewhere, flush}
}
