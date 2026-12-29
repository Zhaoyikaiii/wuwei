import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {errorText, gitSides, resolveConflict} from './api'
import {remember} from './noteHistory'
import {readNote, useDesk} from './desk'
import {conflictParts} from './gitWorkflow'
import {tr} from './i18n'

export function GitConflict({path, editable, busy, lock, done}: {
  path: string; editable: boolean; busy: boolean; lock: (value: boolean) => void; done: () => void
}) {
  const desk = useDesk()
  const [open, setOpen] = useState(false)
  const sides = useQuery({queryKey: ['git-sides', desk.root, path], enabled: open,
    queryFn: () => gitSides(desk.root, {path}), gcTime: 0, retry: false, refetchOnWindowFocus: false})
  const {data, error, refetch} = useQuery({queryKey: ['conflict', desk.root, path], enabled: open && editable,
    queryFn: ({signal}) => readNote(path, signal), gcTime: 0, refetchOnWindowFocus: false, retry: false})
  const [draft, setDraft] = useState<{text: string; hash: string}>()
  const [issue, setIssue] = useState('')
  const text = draft?.text ?? data?.content ?? ''
  const blocks = conflictParts(text)
  const block = blocks[0]
  const hash = draft?.hash ?? data?.content_hash ?? ''
  const edit = (value: string) => setDraft({hash, text: value})
  async function choose(side: 'ours' | 'theirs') {
    if (!sides.data || !desk.clean()) return
    lock(true)
    setIssue('')
    try {
      await gitSides(desk.root, {path, side, expected: sides.data.version})
      desk.refresh()
      done()
    } catch (e) { setIssue(errorText(e)) }
    finally { lock(false) }
  }
  async function apply() {
    if (!desk.clean()) return
    lock(true)
    setIssue('')
    try {
      const res = await resolveConflict(desk.root, {path, content: text, expected_hash: hash})
      if (res.conflict) setIssue(tr('文件已变化，请重新读取'))
      else {
        if (data) void remember(desk.root, path, data.content).catch(() => desk.setIssue(tr('本机未能保存笔记历史版本')))
        desk.refresh()
        done()
      }
    } catch (e) { setIssue(errorText(e)) }
    finally { lock(false) }
  }
  return <details className="merge-note" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="ui-meta">{path}</summary>
    {open && sides.data && <>
      <p>{tr('整文件选择会替换工作区内容并暂存')}</p>
      <div className="git-sync-row">
        <button className="plain-button" disabled={busy || sides.isFetching || !!draft} onClick={() => void choose('ours')}>
          {sides.data.current ? tr('保留当前文件') + ' · ' + sides.data.current.slice(0, 7) : tr('接受当前侧删除')}</button>
        <button className="plain-button" disabled={busy || sides.isFetching || !!draft} onClick={() => void choose('theirs')}>
          {sides.data.incoming ? tr('保留传入文件') + ' · ' + sides.data.incoming.slice(0, 7) : tr('接受传入侧删除')}</button>
      </div>
    </>}
    {open && editable && data && !data.content.includes('\0') && <>
      {block && <>
        <p>{tr('剩余 {0} 处冲突', blocks.length)}</p>
        <div className="merge-sides">{[block.left, block.right].map((value, i) =>
          <div key={i}><button className="text-button" disabled={busy}
            onClick={() => edit(text.slice(0, block.start) + value + text.slice(block.end))}>
            {i ? tr('采用传入内容') : tr('采用当前内容')}</button><pre>{value}</pre></div>)}</div>
        <button className="text-button" disabled={busy}
          onClick={() => edit(text.slice(0, block.start) + block.left + block.right + text.slice(block.end))}>{tr('保留双方')}</button>
      </>}
      <textarea value={text} aria-label={tr('合并结果')} disabled={busy}
        onChange={e => edit(e.target.value)} />
      <div className="git-sync-row">
        <button className="plain-button" disabled={busy || !hash || /^(<<<<<<< |>>>>>>> )/m.test(text)}
          onClick={() => void apply()}>{tr('保存并暂存')}</button>
      </div>
    </>}
    <button className="text-button" disabled={busy}
      onClick={() => { setDraft(undefined); setIssue(''); void sides.refetch(); if (editable) void refetch() }}>{tr('重新读取')}</button>
    {(error || issue || sides.error) && <p role="alert">{issue || errorText(error || sides.error)}</p>}
  </details>
}
