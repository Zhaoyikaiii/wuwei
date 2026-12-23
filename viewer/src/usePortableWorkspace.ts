import {useEffect, useRef, useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, gitApi, native, webPost, type GitStatus} from './api'
import {Library, type PortableFile, type PortableRequest} from './mygo'
import {decodePortable, encodePortable, installPortable} from './portableWorkspace'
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
  const pull = useQuery({
    queryKey: ['vault-open', root], enabled: !!root && !!git, gcTime: 0, staleTime: Infinity, retry: false, networkMode: 'always',
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
      if (!git?.is_repo) return ''
      if (git.error) throw Error(git.error)
      if (!git.branch || !git.upstream) return tr('当前分支没有上游，已跳过拉取')
      if (desk.drafts.unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
      const result = await gitApi.sync({root, branch: git.branch, upstream: git.upstream, pull_only: true})
      if (!result.ok) throw Error(result.error || tr('Git 操作失败'))
      if (result.commit) desk.refresh()
      else void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
      return result.summary
    },
  })
  const key = ['portable-workspace', root, pull.dataUpdatedAt]
  const file = useQuery({
    queryKey: key, enabled: !!root && pull.isSuccess && !pull.isFetching, gcTime: 0, staleTime: Infinity, retry: false, networkMode: 'always',
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
      const f = await request({root})
      return {hash: f.content_hash, data: f.content ? decodePortable(root, f.content) : undefined}
    },
  })
  const saved = file.data?.data
  function restore() {
    if (!saved || desk.drafts.unsaved()) throw Error(tr('同步尚未就绪，请稍后重试'))
    walk.importGroups(installPortable(root, saved, walk.groups, localStorage))
  }
  useEffect(() => {
    if (!root) { applied.current = ''; return }
    if (applied.current === root || !file.isSuccess) return
    applied.current = root
    const g = walk.group
    if (!saved || walk.groups.length !== 1 || g.id !== 'default' || g.name !== '默认' || g.launch || g.walk.items.length || g.scope.trail.length) return
    try {
      const marker = 'wuwei.portable.restored.' + root
      const storage = native ? localStorage : sessionStorage
      if (storage.getItem(marker)) return
      restore()
      storage.setItem(marker, '1')
    } catch (e) { desk.setIssue(errorText(e)) }
  }, [root, file.isSuccess, saved, walk, desk])

  async function save(include: boolean) {
    if (!file.data || saving) return
    setSaving(true)
    try {
      const {theme, palette, leaderKey, keybindings} = useView.getState()
      const content = encodePortable(walk.groups, localStorage, include ? {theme, palette, leaderKey, keybindings, writing: desk.prefs} : undefined)
      const data = decodePortable(root, content)
      const result = await request({root, content, expected_hash: file.data.hash})
      cache.setQueryData(key, {hash: result.content_hash, data})
      void cache.invalidateQueries({queryKey: ['git-status-bar', root]})
    } finally { setSaving(false) }
  }
  function applyPreferences() {
    const p = saved?.preferences
    if (!p) return
    const view = useView.getState()
    view.applyShortcuts({leaderKey: p.leaderKey, keybindings: p.keybindings})
    view.setTheme(p.theme)
    view.setPalette(p.palette)
    desk.savePrefs(p.writing)
  }
  return {pull, file, saving, saved, save, restore, applyPreferences}
}
