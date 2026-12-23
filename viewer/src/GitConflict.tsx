import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {errorText, resolveConflict} from './api'
import {remember} from './noteHistory'
import {readNote, useDesk} from './desk'
import {conflictParts} from './gitWorkflow'
import {tr} from './i18n'

export function GitConflict({path, busy, lock, done}: {
  path: string; busy: boolean; lock: (value: boolean) => void; done: () => void
}) {
  const desk = useDesk()
  const [open, setOpen] = useState(false)
  const {data, error, refetch} = useQuery({queryKey: ['conflict', desk.root, path], enabled: open,
    queryFn: ({signal}) => readNote(path, signal), gcTime: 0, refetchOnWindowFocus: false, retry: false})
  const [draft, setDraft] = useState<{text: string; hash: string}>()
  const [issue, setIssue] = useState('')
  const text = draft?.text ?? data?.content ?? ''
  const blocks = conflictParts(text)
  const block = blocks[0]
  const hash = draft?.hash ?? data?.content_hash ?? ''
  const edit = (value: string) => setDraft({hash, text: value})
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
    <summary>{path}</summary>
    {open && data && <>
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
        <button className="text-button" disabled={busy}
          onClick={() => { setDraft(undefined); setIssue(''); void refetch() }}>{tr('重新读取')}</button>
      </div>
    </>}
    {(error || issue) && <p role="alert">{issue || errorText(error)}</p>}
  </details>
}
