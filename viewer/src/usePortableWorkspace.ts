import {useEffect, useEffectEvent, useLayoutEffect, useRef, useState} from 'react'
import type {Camera} from './graphDrawing'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, native, webPost, type GitStatus} from './api'
import {Library, type PortableFile, type PortableRequest} from './mygo'
import {decodePortable, encodePortable, installPortable, readingKey} from './portableWorkspace'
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
  const pending = useRef<Promise<void> | null>(null)
  const autoKey = 'wuwei.portable.auto.' + root
  const views = native ? localStorage : sessionStorage
  const [, bump] = useState(0)
  const preference = root && views.getItem(autoKey)
  const auto = preference === null ? native && !!git?.push_on_close : !!preference && preference !== 'off'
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
    queryKey: ['vault-open', root], enabled: !!root && !!git, gcTime: 0, staleTime: Infinity, networkMode: 'always',
    retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async ({signal}) => {
      // Remote web clients connect to a single-writer server; opening a tab must not run git pull on it.
      const summary = native ? await pullFromGit() : ''
      if (!signal.aborted) await file.refetch()
      return summary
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
    walk.importGroups(groups, data.selected)
    const prefs = data.preferences
    if (prefs) {
      const view = useView.getState()
      if (view.leaderKey !== prefs.leaderKey || JSON.stringify(view.keybindings) !== JSON.stringify(prefs.keybindings)) {
        view.applyShortcuts({leaderKey: prefs.leaderKey, keybindings: prefs.keybindings})
      }
      view.setTheme(prefs.theme)
      view.setPalette(prefs.palette)
      desk.savePrefs(prefs.writing)
    }
    milestone(root, 'workspace')
  })
  const [openError, setOpenError] = useState('')
  useLayoutEffect(() => {
    setOpenError('')
    if (!file.data?.fromDisk || !saved) return
    try { openLayout(saved) }
    catch (e) { setOpenError(errorText(e)) }
  }, [file.data, saved])
  const ready = file.isSuccess && !openError && !file.isFetching && !pull.isFetching && pull.isSuccess

  async function save(include: boolean, automatic = false) {
    if (pending.current) await pending.current
    const previous = cache.getQueryData<typeof file.data>(key)
    if (!previous || !ready) {
      throw Error(tr('同步尚未就绪，请稍后重试'))
    }
    window.dispatchEvent(new Event('wuwei:flush-reading'))
    const {theme, palette, leaderKey, keybindings} = useView.getState()
    const content = encodePortable(walk.allGroups, localStorage, include ? {theme, palette, leaderKey, keybindings, writing: desk.prefs} : undefined, walk.group.id, views, walk.camera.current)
    if (automatic && previous.content === content) return
    const data = decodePortable(root, content)
    setSaving(true)
    pending.current = request({root, content, expected_hash: previous.hash}).then(result => {
      // 自己写入的布局已经打开，不重新加载卡片。
      cache.setQueryData(key, {hash: result.content_hash, data, content, fromDisk: false})
      void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
    })
    try { await pending.current } catch (e) {
      await file.refetch()
      throw e
    } finally { pending.current = null; setSaving(false) }
  }
  async function toggleAuto(enabled: boolean, include: boolean) {
    if (enabled) await save(include)
    views.setItem(autoKey, enabled ? 'on' : 'off')
    bump(v => v + 1)
  }
  async function flush() {
    walk.flush()
    if (pending.current) await pending.current
    else if (auto && ready && !pull.isError && !file.isError) await save(!!saved?.preferences, true)
  }
  const writeChanges = useEffectEvent(() => { void flush().catch(e => desk.setIssue(errorText(e))) })
  const theme = useView(s => s.theme), palette = useView(s => s.palette)
  const leader = useView(s => s.leaderKey), bindings = useView(s => s.keybindings)
  const enabled = auto && ready
  useEffect(() => {
    if (!enabled) return
    let timer: number
    const schedule = () => { clearTimeout(timer); timer = window.setTimeout(writeChanges, 5000) }
    schedule()
    window.addEventListener('wuwei:layout-changed', schedule)
    return () => { clearTimeout(timer); window.removeEventListener('wuwei:layout-changed', schedule) }
  }, [root, enabled, walk.allGroups, walk.group.id, desk.prefs, theme, palette, leader, bindings])
  return {pull, file, saving, saved, save, openError, toggleAuto, auto, flush}
}
