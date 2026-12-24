import {useLayoutEffect, useRef, useState} from 'react'
import {agentApi, errorText} from './api'
import {canRemove, type InboxRow} from './inboxModel'
import {tr} from './i18n.ts'

type Action = 'rename' | 'move' | 'end' | 'unlink' | 'remove'

export function InboxActions({row, groups, busy, run, resume, openPanel}: {
  row: InboxRow; groups: Map<string,string>; busy: boolean
  run: (action: Action, value?: string) => void
  resume: () => void; openPanel: () => void
}) {
  const t = row.terminal
  const [mode, setMode] = useState<Action | 'reply'>()
  const [title, setTitle] = useState(t.title || t.name || '')
  const [reply, setReply] = useState('')
  const [dest, setDest] = useState('')
  const controls = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    controls.current?.scrollIntoView({block: 'nearest'})
  }, [mode, reply])
  const finished = canRemove(row)
  const canResume = finished && row.resume_id && groups.has(t.group_id!)
  const label = {end: tr('结束进程'), remove: tr('清理记录'), unlink: tr('取消关联'), rename: tr('重命名'), move: tr('移动工作组')}
  const warning = mode === 'end' ? tr('终端内运行的程序也会停止。')
    : mode === 'unlink' ? tr('保留进程，撤销当前工作组授权。')
    : mode === 'remove' ? tr('移除 Herdr 已退出记录，保留 CLI 会话日志。') : ''
  async function preview() {
    setMode('reply')
    setReply('')
    try { setReply(await agentApi.inboxAction(t, 'reply')) }
    catch (e) { setReply(errorText(e)) }
  }
  return <div className="inbox-link inbox-controls" ref={controls} onKeyDown={e => {
    if (e.key === 'Escape' && mode && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); setMode(undefined) }
  }}>
    {!mode ? <>
      {!finished && groups.has(t.group_id!) && <button disabled={busy} onClick={openPanel}>{tr('侧栏打开')}</button>}
      {canResume && <button disabled={busy} className="text-button" onClick={resume}>{tr('恢复会话')}</button>}
      {row.resume_id && <button disabled={busy} onClick={() => void preview()}>{tr('最近回复')}</button>}
      {!finished && <>
        <button disabled={busy} onClick={() => setMode('rename')}>{label.rename}</button>
        <button disabled={busy || ![...groups.keys()].some(id => id !== t.group_id)} onClick={() => setMode('move')}>{label.move}</button>
        <button disabled={busy} onClick={() => setMode('unlink')}>{label.unlink}</button>
      </>}
      <button className="inbox-danger" disabled={busy} onClick={() => setMode(finished ? 'remove' : 'end')}>{finished ? label.remove : label.end}</button>
    </> : <>
      {mode === 'reply' ? <div className="inbox-preview" role="status">{reply || tr('正在读取…')}</div>
        : mode === 'rename' ? <input autoFocus aria-label={label.rename} value={title} maxLength={80}
          placeholder={tr('留空恢复原名')} disabled={busy} onChange={e => setTitle(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) run('rename', title.trim()) }} />
        : mode === 'move' ? <>
          <div>{tr('移动后原工作组授权将失效，终端仍在原机器运行。')}</div>
          <select autoFocus aria-label={label.move} disabled={busy} value={dest} onChange={e => setDest(e.target.value)}>
            <option value="" disabled>{tr('选择工作组')}</option>
            {[...groups].map(([id, name]) => id !== t.group_id && <option key={id} value={id}>{name}</option>)}
          </select>
        </> : <div>{warning}</div>}
      <button disabled={busy} onClick={() => setMode(undefined)}>{tr('返回')}</button>
      {mode !== 'reply' && <button className={mode === 'end' || mode === 'remove' ? 'inbox-danger' : 'text-button'}
        disabled={busy || (mode === 'move' && (!groups.has(dest) || dest === t.group_id))}
        onClick={() => run(mode, mode === 'rename' ? title.trim() : mode === 'move' ? dest : undefined)}>
        {mode === 'rename' ? tr('保存') : label[mode]}
      </button>}
    </>}
  </div>
}
