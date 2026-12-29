import {useEffect, useMemo, useState, useSyncExternalStore, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Modal} from './Search'
import {Icon} from './Icon'
import {restoreVersion, VersionDiff} from './VersionDiff'
import {listHistory, readHistory} from './noteHistory'
import {tr} from './i18n.ts'
import {useDesk} from './desk'
import {useView} from './store'
import {format} from './globalTypes'
import type {CanvasDraft} from './canvasDraft'
import {TextActions} from './AuxiliaryModel'
import {errorText, native, readStorage} from './api'
import {writingStats} from './writingBlocks'

function NoteVersions({session, close}: {session: CanvasDraft; close: () => void}) {
  const {root, refresh} = useDesk()
  const {doc, error, dirty, conflict, busy, recover, uploads} = useSyncExternalStore(session.subscribe, session.snapshot)
  const path = doc!.path
  const list = useQuery({queryKey: ['note-versions', root, path], gcTime: 0, queryFn: async () =>
    (await listHistory(root)).filter(v => v.path === path)})
  const [id, setId] = useState<number>(), [restoring, setRestoring] = useState(false)
  const [failure, setFailure] = useState('')
  const selected = id ?? list.data?.[0]?.id
  const preview = useQuery({queryKey: ['note-snapshot', root, path, selected], enabled: selected !== undefined, gcTime: 0, retry: false,
    queryFn: async () => {
      const content = await readHistory(root, selected!)
      if (content === undefined) throw Error(tr('请刷新列表'))
      return content
    }})
  const blocked = dirty || conflict || busy || recover || uploads || error
  const issue = list.error || preview.error
  async function restore() {
    const previous = preview.data
    if (blocked || previous === undefined || !doc || previous === doc.content || restoring) return
    if (!window.confirm(tr('回滚到此版本？当前内容会保留在本机历史中。'))) return
    setRestoring(true); setFailure('')
    try {
      await restoreVersion(root, doc, previous, () => session.snapshot().doc === doc && !session.pending())
      await session.load()
      refresh()
      close()
    } catch (err) { setFailure(errorText(err)) }
    finally { setRestoring(false) }
  }
  return <Modal className="block-dialog history-dialog" title={tr('笔记版本')} close={() => { if (!restoring) close() }}>
    <header><h2>{tr('笔记版本')}</h2><span className="ui-meta">{path}</span>
      <button className="icon-button" aria-label={tr('关闭')} disabled={restoring} onClick={close}><Icon name="close" /></button>
    </header>
    {list.isPending ? <p>{tr('读取中…')}</p> : list.data?.length === 0 ? <p>{tr('保存修改后，这里会保留之前的版本。')}</p> :
      list.data && <>
        <label>{tr('历史版本')} <select value={selected} disabled={restoring} onChange={e => { setId(Number(e.target.value)); setFailure('') }}>
          {list.data.map(v => <option key={v.id} value={v.id}>{new Date(v.time).toLocaleString()}</option>)}
        </select></label>
        {preview.data !== undefined && <VersionDiff current={doc!.content} previous={preview.data} />}
      </>}
    {(failure || issue || blocked) && <small role="alert">{failure || (issue ? errorText(issue) : tr('请先处理未保存的笔记'))}</small>}
    <footer><small>{tr('本机最多保留 100 版，合计约 16 MiB，每篇最多 15 版。回滚前会备份当前版本。')}</small>
      <button className="plain-button" disabled={restoring || !!blocked || preview.data === undefined || preview.data === doc?.content}
        onClick={() => void restore()}>{tr('回滚到此版本')}</button></footer>
  </Modal>
}

export function WriterStats({content, session}: {content: string; session: CanvasDraft}) {
  const [open, setOpen] = useState(false)
  const [sample, setSample] = useState(content)
  const stats = useMemo(() => writingStats(sample), [sample])
  useEffect(() => {
    if (sample === content) return
    const timer = window.setTimeout(() => setSample(content), 320)
    return () => window.clearTimeout(timer)
  }, [sample, content])
  const message = tr('{0} 字 · 约 {1} 分钟', format(stats.chars), stats.minutes)
  return <>
    <span className="card-chars" title={tr('中英文词数约 {0}', format(stats.words))}>{message}</span>
    <button className="icon-button note-versions" title={tr('笔记版本') + ' · ' + message} aria-label={tr('笔记版本')} onClick={() => setOpen(true)}><Icon name="clock" /></button>
    {open && <NoteVersions session={session} close={() => setOpen(false)} />}
  </>
}

export function TypewriterToggle({compact = false}: {compact?: boolean}) {
  const enabled = useView(s => s.typewriter)
  const set = useView(s => s.setCanvasOption)
  return <button type="button" className={compact ? 'icon-button typewriter-toggle' : 'text-button'}
    aria-label={tr('打字机滚动')} title={tr('打字机滚动')} aria-pressed={enabled}
    onMouseDown={e => e.preventDefault()} onClick={() => set('typewriter', !enabled)}>
    {compact ? <Icon name="focus" /> : tr('打字机滚动')}
  </button>
}

export function FocusWriter({session, content, close, children}: {
  session: CanvasDraft; content: string; close: () => void; children: ReactNode
}) {
  const {root} = useDesk()
  const [prefs, setPrefs] = useState(() => readStorage('wuwei.focusWriter', {dim: false}))
  function toggle(key: keyof typeof prefs) {
    const next = {...prefs, [key]: !prefs[key]}
    setPrefs(next)
    try { localStorage.setItem('wuwei.focusWriter', JSON.stringify(next)) } catch {}
  }
  return <Modal className="focus-reader focus-writer" title={tr('专注写作')} close={close}>
    <header>
      <WriterStats session={session} content={content} />
      <button className="text-button" aria-pressed={prefs.dim} onMouseDown={e => e.preventDefault()}
        onClick={() => toggle('dim')}>{tr('段落聚焦')}</button>
      <TypewriterToggle />
      {native && <TextActions key={root} root={root} />}
      <button className="icon-button" title="Esc" aria-label={tr('退出专注阅读')} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="card-body-scroll note-scroll" tabIndex={0} data-dim={prefs.dim}>{children}</div>
  </Modal>
}
