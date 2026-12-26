import {useEffect, useRef, useState} from 'react'
import {useQueries, useQueryClient} from '@tanstack/react-query'
import {createPortal} from 'react-dom'
import {errorText, native} from './api'
import {pdfPath} from './pdf'
import {useExcerpts} from './ExcerptPicker'
import {Desktop} from './mygo'
import {markQuery, writeMarks, type MarkTarget} from './Annotations'
import {colors, colorLabel, nextReview, filterMarks, location, markColor, markMarkdown, type MarkFilter, type MarkRow} from './annotationModel'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {Board} from './WalkLayer'

type Props = {board: Board; select: (target: MarkTarget) => void}
const rowKey = ({path, mark}: MarkRow) => path + '\0' + mark.id

export function GroupAnnotations(props: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="icon-button" title={tr('工作组标注')} aria-label={tr('工作组标注')} aria-expanded={open}
      onClick={() => setOpen(!open)}><Icon name="marks" /></button>
    {open && createPortal(<GroupPanel {...props} close={() => setOpen(false)} />, document.body)}
  </>
}

function GroupPanel({board: {walk, cards, agents, terminals}, select, close}: Props & {close: () => void}) {
  const {root, group, items} = walk
  const excerpts = useExcerpts()
  const panel = useRef<HTMLElement>(null)
  const client = useQueryClient()
  const [all, setAll] = useState(false)
  const [options, setOptions] = useState(false)
  const [color, setColor] = useState('')
  const [labels, setLabels] = useState(() => colors.map((_, i) => colorLabel(i)))
  const [reveal, setReveal] = useState('')
  const history: {path: string; page: number; count: number; minutes: number}[] = []
  if (options) for (const key of Object.keys(localStorage)) {
    if (!key.startsWith('wuwei.page.')) continue
    const suffix = key.slice('wuwei.page.'.length)
    const [vault, path] = JSON.parse(suffix)
    if (vault !== root) continue
    const [page, count] = JSON.parse(localStorage.getItem(key)!)
    const minutes = Math.floor(Number(localStorage.getItem('wuwei.reading.' + suffix)) / 60000)
    history.push({path, page, count, minutes})
  }
  const paths = new Set(items.map(c => pdfPath(c.path)))
  const openPaths = [...paths]
  if (all) for (const key of Object.keys(localStorage)) {
    if (!key.startsWith('wuwei.mark.path.')) continue
    const [vault, path] = JSON.parse(key.slice('wuwei.mark.path.'.length))
    if (vault === root) paths.add(path)
  }
  const sources = Array.from(paths)
  const queries = useQueries({queries: sources.map(path => markQuery(root, path))})
  const [filter, setFilter] = useState<MarkFilter>('all')
  const [q, setQ] = useState('')
  const [checked, setChecked] = useState(new Set<string>())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const sets = queries.flatMap(r => r.data ? [r.data] : [])
  const rows = filterMarks(sets, filter, q).filter(row => !color || markColor(row.mark) === color)
  const due = filter === 'review' ? rows.filter(r => r.mark.review_at! <= Date.now()) : []
  const current = due[0]
  const selected = rows.filter(row => checked.has(rowKey(row)))
  const scope = selected.length ? selected : rows
  const failures = queries.flatMap((r, i) => r.error ? [sources[i] + ' · ' + errorText(r.error)] : [])
  const pending = queries.some(r => r.isPending)
  const filters = {all: tr('全部'), highlight: tr('高亮'), comment: tr('批注'), pending: tr('待解决'), review: tr('复习')}
  useEffect(() => {
    const hide = (e: PointerEvent) => {
      if (e.target instanceof Element && !panel.current?.contains(e.target) && !e.target.closest('.canvas-tools')) close()
    }
    window.addEventListener('pointerdown', hide, true)
    return () => window.removeEventListener('pointerdown', hide, true)
  }, [close])

  async function run(action: () => Promise<void>) {
    setError(''); setMessage(''); setBusy(true)
    try { await action() }
    catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  async function resolve(resolved: boolean) {
    for (const set of sets) {
      const ids = new Set(selected.filter(r => r.path === set.path && r.mark.note).map(r => r.mark.id))
      if (!ids.size) continue
      await writeMarks(client, root, set, set.items.map(m => ids.has(m.id) ? {...m, resolved, updated_at: Date.now()} : m))
    }
    setChecked(new Set())
  }
  function locate({path, mark}: MarkRow) {
    terminals?.deactivate()
    const card = items.find(c => c.path === path) ?? items.find(c => pdfPath(c.path) === path)
    if (card) walk.locate(card.path)
    else walk.open(path)
    select({group: group.id, path, id: mark.id})
    close()
  }
  async function exportMarkdown() {
    const text = '# ' + group.name + ' · ' + tr('工作组标注') + '\n\n' + markMarkdown(scope)
    if (native) { await Desktop.exportAnnotations(text); return }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], {type: 'text/markdown;charset=utf-8'}))
    link.download = 'annotations.md'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  async function sync() {
    try {
      if (await Desktop.syncAnnotations(root, openPaths)) setMessage(tr('工作组标注已同步'))
    } finally {
      await Promise.all(openPaths.map(path => client.invalidateQueries({queryKey: markQuery(root, path).queryKey})))
    }
  }
  async function grade(row: MarkRow, known: boolean) {
    const set = sets.find(s => s.path === row.path)!
    await writeMarks(client, root, set, set.items.map(m => m.id === row.mark.id ? nextReview(m, known, Date.now()) : m))
    setReveal('')
  }
  function ask(custom?: string) {
    const prompt = selected.length === 1 && selected[0].mark.note
      ? tr('请回答这条批注中的问题，并结合原文说明依据。')
      : tr('请按主题总结这些标注，引用来源，列出待解决的问题和复习建议。')
    const context = scope.length === 1 ? scope[0].mark.context : ''
    const text = markMarkdown(scope) + (context ? '\n' + context : '')
    agents!.askAboutMarks(custom || prompt, scope.length === 1 ? scope[0].path : undefined, text,
      scope.length === 1 && !custom ? scope[0].mark.id : undefined)
    close()
  }

  return <section ref={panel} className="group-marks" aria-label={tr('工作组标注')} onKeyDown={e => {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) close()
  }}>
    <header><strong>{all ? tr('全库标注') : tr('工作组标注')} · {rows.length}</strong><span>{group.name}</span>
      <button className="text-button" aria-expanded={options} onClick={() => { setOptions(!options); if (options) { setColor(''); setAll(false); setChecked(new Set()) } }}>{tr('更多操作')}</button>
      <button className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    {options && <>
      <button className="plain-button excerpt-settings" onClick={() => { close(); excerpts?.configure() }}>{tr('设置摘录目标')}
        {excerpts?.target && <small title={excerpts.target.path}>{excerpts.target.path.split('/').at(-1)}</small>}</button>
      <div className="mark-options">
        <label><input type="checkbox" checked={all} onChange={e => { setAll(e.currentTarget.checked); setChecked(new Set()) }} /> {tr('含已关闭文档')}</label>
        <select value={color} aria-label={tr('颜色含义')} onChange={e => { setColor(e.currentTarget.value); setChecked(new Set()) }}>
          <option value="">{tr('全部颜色')}</option>
          {colors.map((c, i) => <option key={c} value={c}>{labels[i]}</option>)}
        </select>
      </div>
      {history.length > 0 && <details className="mark-history"><summary>{tr('阅读记录')}</summary>
        {history.map(({path, page, count, minutes}) =>
          <button key={path} type="button" onClick={() => { terminals?.deactivate(); walk.open(path + '#page=' + page); close() }}>
            <span title={path}>{path.split('/').at(-1)}</span>
            <small>{tr('第 {0} 页，共 {1} 页', page, count)} · {tr('累计阅读 {0} 分钟', minutes)}</small>
          </button>)}
      </details>}
      <details><summary>{tr('颜色含义')}</summary>
        <div className="mark-labels">{colors.map((c, i) => <input key={c} data-color={c} value={labels[i]} maxLength={24} onChange={e => {
          localStorage.setItem('wuwei.mark.label.' + c, e.currentTarget.value)
          setLabels(labels.map((label, j) => j === i ? e.currentTarget.value : label))
        }} />)}</div>
      </details>
      {agents && !all && <div className="mark-options">
        <button className="text-button" disabled={!scope.length || pending} onClick={() => ask(tr('请根据这些摘录生成复习题，先列出问题，再给出答案和出处。'))}>{tr('生成复习题')}</button>
        <button className="text-button" disabled={new Set(scope.map(r => r.path)).size < 2 || pending} onClick={() => ask(tr('请找出跨文档的共同概念、差异与可能的关联，逐一附上出处。'))}>{tr('查找关联')}</button>
      </div>}
    </>}
    <input type="search" autoFocus placeholder={tr('搜索摘录、批注或文件路径')} aria-label={tr('搜索标注')} value={q}
      onChange={e => { setQ(e.currentTarget.value); setChecked(new Set()) }} />
    <nav>{(Object.keys(filters) as MarkFilter[]).map(f => <button key={f} aria-pressed={filter === f}
      onClick={() => { setReveal(''); setFilter(f); setChecked(new Set()) }}>{filters[f]}</button>)}
      {!!rows.length && <button onClick={() => setChecked(selected.length === rows.length ? new Set() : new Set(rows.map(rowKey)))}>
        {selected.length === rows.length ? tr('取消全选') : tr('全选')}</button>}
    </nav>
    {filter === 'review' && <div className="mark-review">
      {current ? <>
        <small>{tr('到期 {0} 条', due.length)} · {location(current.mark)}</small>
        <p>{current.mark.note || tr('回忆这段内容的含义') + ' · ' + current.mark.quote.slice(0, 12) + '…'}</p>
        {reveal === rowKey(current) ? <>
          <p>{current.mark.quote || current.mark.context}</p>
          {current.mark.replies?.map(r => <p key={r.id}>{r.answer}</p>)}
          <div className="mark-options">
            <button className="plain-button" disabled={busy} onClick={() => void run(() => grade(current, false))}>{tr('再看一次')}</button>
            <button className="primary-button" disabled={busy} onClick={() => void run(() => grade(current, true))}>{tr('记住了')}</button>
          </div>
        </> : <button className="plain-button" onClick={() => setReveal(rowKey(current))}>{tr('揭示答案')}</button>}
      </> : tr('暂无到期标注')}
    </div>}
    <div className="group-mark-list">
      {failures.map(f => <p key={f} role="alert">{f}</p>)}
      {pending && <p>{tr('读取标注中…')}</p>}
      {!pending && !rows.length && !failures.length && <p>{tr('没有匹配的标注')}</p>}
      {rows.map((row, i) => {
        if (current && reveal !== rowKey(current) && row === current) return null
        const {path, mark: m, stale} = row
        const key = rowKey(row)
        return <div key={key}>
          {rows[i - 1]?.path !== path && <h4 title={path}>{cards.get(path)?.title || path.split('/').at(-1)}</h4>}
          <div className="mark-row">
            <input type="checkbox" aria-label={tr('选择标注 {0}', i + 1)} checked={checked.has(key)} onChange={() => {
              const next = new Set(checked)
              if (next.has(key)) next.delete(key)
              else next.add(key)
              setChecked(next)
            }} />
            <button disabled={stale} onClick={() => locate(row)}>
              <small data-color={markColor(m)}>{location(m)} {stale ? tr('PDF 版本已变化') : m.note && (m.resolved ? tr('已解决') : tr('待解决'))}</small>
              {m.quote && <span>{m.quote}</span>}
              {m.note && <strong>{m.note}</strong>}
            </button>
          </div>
        </div>
      })}
    </div>
    {!!selected.length && <div className="mark-batch"><span>{tr('已选 {0} 条', selected.length)}</span>
      {selected.some(r => r.mark.note) && <>
        <button className="text-button" disabled={busy} onClick={() => void run(() => resolve(true))}>{tr('标为已解决')}</button>
        <button className="text-button" disabled={busy} onClick={() => void run(() => resolve(false))}>{tr('重新打开问题')}</button>
      </>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <footer>
      {native && !all && <button className="icon-button" title={tr('选择同步文件夹，同步本组全部文档的标注')} aria-label={tr('同步工作组标注')}
        disabled={busy || pending || !!failures.length} onClick={() => void run(sync)}><Icon name="refresh" /></button>}
      <button className="plain-button" disabled={!scope.length || pending || busy} onClick={() => void run(exportMarkdown)}>{tr('导出 Markdown')}</button>
      {agents && !all && <button className="primary-button" disabled={!scope.length || pending || busy} onClick={() => ask()}>
        {selected.length === 1 && selected[0].mark.note ? tr('问 AI') : tr('AI 总结')}</button>}
    </footer>
  </section>
}
