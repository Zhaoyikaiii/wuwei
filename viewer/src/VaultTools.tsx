import {useState} from 'react'
import {useQuery, useMutation} from '@tanstack/react-query'
import {createDocument, editDocument, errorText, native, reviewVault} from './api'
import {readNote, useDesk} from './desk'
import {Library} from './mygo'
import {tr} from './i18n'
import {agentFileDiff} from './agentFileDiff'
import {listHistory, readHistory, recoveryDrafts, remember} from './noteHistory'

type Source = 'draft' | 'history' | 'trash'
type Entry = {path: string; time?: number; read: () => Promise<string | undefined>}

async function entries(root: string, source: Source): Promise<Entry[]> {
  if (source === 'draft') return recoveryDrafts(root).map(d => ({path: d.path, read: async () => d.content}))
  if (source === 'trash') return (await Library.trashList(root)).sort((a, b) => b.modified - a.modified)
    .map(t => ({path: t.path, time: t.modified, read: () => Library.trashPreview(root, t.id)}))
  return (await listHistory(root)).map(v => ({path: v.path, time: v.time, read: () => readHistory(root, v.id)}))
}

function VersionDiff({current, previous}: {current: string; previous: string}) {
  const large = current.split('\n', 5001).length + previous.split('\n', 5001).length > 5000
  return <>
    <div className="agent-columns"><strong>{tr('当前版本')}</strong><strong>{tr('历史版本')}</strong></div>
    <div className="agent-diff version-diff" tabIndex={0}>
      {large ? <div className="agent-columns"><pre>{current}</pre><pre>{previous}</pre></div> :
        agentFileDiff(current, previous).map((row, i) => <div className="agent-columns" key={i} data-change={row.changed}>
          <code>{row.left}</code><code>{row.right}</code></div>)}
    </div>
  </>
}

function Recover({source}: {source: Source}) {
  const desk = useDesk()
  const {root} = desk
  const list = useQuery({queryKey: ['versions', root, source], queryFn: () => entries(root, source), gcTime: 0, retry: false})
  const [search, setSearch] = useState('')
  const preview = useMutation({mutationFn: async (entry: Entry) => {
    const content = await entry.read()
    if (content === undefined) throw Error(tr('请刷新列表'))
    if (source === 'history') {
      try { return {path: entry.path, content, current: await readNote(entry.path)} }
      catch (e) { return {path: entry.path, content, issue: errorText(e)} }
    }
    return {path: entry.path, content}
  }})
  const restore = useMutation({mutationFn: async (copy: boolean) => {
    const {path, content, current} = preview.data!
    if (!copy && source === 'history') {
      if (!current || !desk.clean()) throw Error(tr('请先处理未保存的笔记'))
      // 先保留可撤回的版本，基于预览时的哈希写回，避免覆盖预览后的外部修改。
      try { await remember(root, path, current.content) }
      catch { throw Error(tr('本机未能保存笔记历史版本')) }
      if (!desk.clean()) throw Error(tr('请先处理未保存的笔记'))
      const res = await editDocument(root, {path, content, expected_hash: current.content_hash})
      if (res.conflict) throw Error(tr('文件已变化，请重新读取'))
      return {path}
    }
    const dest = copy ? tr('{0} 副本 {1}.md', path.replace(/\.md$/i, ''), Date.now()) : path
    return createDocument(root, {path: dest, content})
  }, onSuccess: result => { desk.refresh(); desk.canvasOpen(result.path); void list.refetch() }})
  const error = list.error || preview.error || restore.error
  const busy = preview.isPending || restore.isPending
  return <>
    <p>{source === 'history' ? tr('本机最多保留 100 版，合计约 16 MiB，每篇最多 15 版。回滚前会备份当前版本。')
      : source === 'draft' ? tr('包含未保存和异常退出的草稿。打开原笔记可以继续编辑。')
      : tr('恢复时保留回收站原件，不覆盖同名笔记。')}</p>
    <input type="search" placeholder={tr('搜索笔记路径')} value={search} onChange={e => setSearch(e.target.value)} />
    <div className="vault-results">
      {list.isPending ? tr('读取中…') : list.data?.length === 0 ? tr('暂无记录') : list.data?.filter(e => e.path.includes(search)).map((e, i) =>
        <button key={i} type="button" disabled={busy} aria-pressed={preview.variables === e}
          onClick={() => { restore.reset(); preview.mutate(e) }}>{e.path} {e.time && <small>{new Date(e.time).toLocaleString()}</small>}</button>)}
    </div>
    {preview.data && <>
      <strong>{preview.data.path}</strong>
      {preview.data.current && !restore.isSuccess
        ? <VersionDiff current={preview.data.current.content} previous={preview.data.content} />
        : <pre>{preview.data.content}</pre>}
      {preview.data.issue && <p role="alert">{preview.data.issue}</p>}
      <div className="git-sync-row">
        {preview.data.current && <button disabled={busy || restore.isSuccess || preview.data.current.content === preview.data.content}
          onClick={() => restore.mutate(false)}>{tr('回滚到此版本')}</button>}
        {source === 'trash' ? <button disabled={busy || restore.isSuccess} onClick={() => restore.mutate(false)}>{tr('恢复到原路径')}</button>
          : <button onClick={() => desk.canvasOpen(preview.data.path)}>{tr('打开原笔记')}</button>}
        <button disabled={busy || restore.isSuccess} onClick={() => restore.mutate(true)}>{tr('恢复为副本')}</button>
      </div>
    </>}
    {restore.data && <p role="status">{tr('已恢复 · {0}', restore.data.path)}</p>}
    {error && <p role="alert">{errorText(error)}</p>}
  </>
}

function Review() {
  const desk = useDesk()
  const {data, error, isFetching, refetch} = useQuery({queryKey: ['vault-review', desk.root], queryFn: () => reviewVault(desk.root),
    gcTime: 0, retry: false, refetchOnWindowFocus: false})
  const link = (path: string, label = path) => <button type="button" key={path} onClick={() => desk.canvasOpen(path)}>{label}</button>
  return <>
    <button disabled={isFetching} onClick={() => void refetch()}>{isFetching ? tr('检查中…') : tr('重新检查')}</button>
    {error && <p role="alert">{errorText(error)}</p>}
    {data && <>
      <p>{tr('每类最多展示 500 项。重复内容按文件全文完全相同分组。')}</p>
      <details><summary>{tr('失效或歧义链接 · {0}', data.broken_total)}</summary>
        <div className="vault-results">{data.broken.map((b, i) => <div key={i}>{link(b.origin, b.origin + ' → ' + b.raw)}</div>)}</div></details>
      <details><summary>{tr('孤立笔记 · {0}', data.isolated_total)}</summary>
        <div className="vault-results">{data.isolated.map(p => link(p))}</div></details>
      <details><summary>{tr('重复内容 · {0} 组', data.duplicate_total)}</summary>
        <div className="vault-results">{data.duplicates.map(group => <div key={group[0]}>{group.map(p => link(p))}</div>)}</div></details>
    </>}
  </>
}

export function VaultTools() {
  const [mode, setMode] = useState<Source | 'check'>()
  const tabs = {draft: tr('本地草稿'), history: tr('历史版本'), trash: tr('回收站'), check: tr('知识库检查')}
  return <section className="vault-tools">
    <h3>{tr('恢复与检查')}</h3>
    <div className="git-sync-row">{(Object.keys(tabs) as (keyof typeof tabs)[]).map(tab =>
      (native || tab !== 'trash') && <button key={tab} aria-pressed={tab === mode}
        onClick={() => setMode(mode === tab ? undefined : tab)}>{tabs[tab]}</button>)}</div>
    {mode === 'check' ? <Review /> : mode && <Recover key={mode} source={mode} />}
  </section>
}
