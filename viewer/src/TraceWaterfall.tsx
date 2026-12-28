import {useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode} from 'react'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {WorkflowRecord} from './mygo'
import {formatDuration, liveRun, type Block, type TraceSpan} from './workflows'
import {blockLabel} from './WorkflowCanvas'
import {ConsoleCode} from './ConsoleMarkdown'

interface Props {
  roots: TraceSpan[]
  locate?: (record: WorkflowRecord) => (() => void) | undefined
  controls?: (record: WorkflowRecord) => ReactNode
  details?: (record: WorkflowRecord) => ReactNode
  raw?: boolean
}

function flatten(roots: TraceSpan[]) {
  const rows: {span: TraceSpan; depth: number; key: string; parent?: string}[] = []
  function walk(items: TraceSpan[], depth: number, parent?: string) {
    items.forEach((span, index) => {
      const r = span.record
      const key = r.id || JSON.stringify([parent, r.workflow_id, r.time, index])
      rows.push({span, depth, parent, key})
      walk(span.children, depth + 1, key)
    })
  }
  walk(roots, 0)
  return rows
}

// A terminal transcript has no reliable per-line clock. Only position spans
// with measured times. Keep untimed actions in the tree without invented bars.
export function traceLayout(records: WorkflowRecord[], now: number) {
  let min = Infinity, max = -Infinity
  const samples = records.map(r => {
    const start = Date.parse(r.time)
    const finish = Date.parse(r.finished_at || '')
    const measured = r.duration_ms ?? (Number.isFinite(finish - start) ? finish - start : undefined)
    const duration = liveRun(r) && r.status !== 'paused' && Number.isFinite(start)
      ? Math.max(measured ?? 0, now - start) : measured
    if (Number.isFinite(start)) {
      min = Math.min(min, start)
      max = Math.max(max, start + Math.max(duration ?? 0, 0))
    }
    return {start, duration}
  })
  const range = Math.max(1, max - min)
  return samples.map(({start, duration}) => ({
    duration, bar: Number.isFinite(start) && duration != null && duration >= 0
      ? {left: (start - min) / range * 100 + '%', width: duration / range * 100 + '%'} : undefined,
  }))
}

export function TraceWaterfall({roots, locate, controls, details, raw}: Props) {
  const rows = flatten(roots)
  const [folded, setFolded] = useState(new Set<string>())
  const [current, setCurrent] = useState('')
  const [clock, setClock] = useState(() => Date.now())
  const live = rows.some(({span}) => liveRun(span.record) && span.record.status !== 'paused')
  const tree = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setClock(Date.now()), 500)
    return () => clearInterval(timer)
  }, [live])
  const times = traceLayout(rows.map(r => r.span.record), clock)
  const hidden = new Set<string>()
  const visible = rows.map((row, i) => ({...row, ...times[i]})).filter(({parent,key}) => {
    if (!parent || !folded.has(parent) && !hidden.has(parent)) return true
    hidden.add(key)
    return false
  })
  const focused = visible.some(r => r.key === current) ? current : visible[0]?.key
  function toggle(key: string) {
    setFolded(old => {
      const next = new Set(old)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
  function navigate(e: KeyboardEvent, i: number) {
    const {span, key, parent} = visible[i]
    let next = i
    switch (e.key) {
      case 'ArrowUp': next--; break
      case 'ArrowDown': next++; break
      case 'Home': next = 0; break
      case 'End': next = visible.length - 1; break
      case 'ArrowLeft':
        if (span.children.length && !folded.has(key)) toggle(key)
        else next = visible.findIndex(row => row.key === parent)
        break
      case 'ArrowRight':
        if (folded.has(key)) toggle(key)
        else if (span.children.length) next++
        break
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
    tree.current?.querySelectorAll<HTMLButtonElement>('.trace-line')[next]?.focus()
  }
  if (!rows.length) return null
  return <div className="trace-waterfall" ref={tree} role="tree" aria-label={tr('执行 Trace')}>
    <style href="wuwei-waterfall" precedence="default">{styles}</style>
    {visible.map(({span, depth, key, duration, bar}, i) =>
      <Span key={JSON.stringify([key, raw])} record={span.record} depth={depth} duration={duration} bar={bar}
        expanded={span.children.length ? !folded.has(key) : undefined} toggle={() => toggle(key)}
        current={key === focused} focus={() => setCurrent(key)} navigate={e => navigate(e,i)}
        controls={controls} locate={locate} details={details} raw={raw}/>)}
  </div>
}

type SpanProps = Omit<Props,'roots'> & {
  record: WorkflowRecord; depth: number; duration?: number; bar?: {left:string; width:string}
  expanded?: boolean; toggle: () => void; current: boolean; focus: () => void; navigate: (e: KeyboardEvent) => void
}

function Span({record:r, depth, duration, bar, expanded, toggle, current, focus, navigate, controls, locate, details, raw}: SpanProps) {
  const [open, setOpen] = useState(raw === true && r.action.type === 'agent_prompt')
  const [mounted, setMounted] = useState(false)
  const header = useRef<HTMLButtonElement>(null)
  const id = useId()
  const a = r.action
  const label = a.type === 'agent_prompt' ? r.target || a.agent || r.workflow_id : blockLabel(a.type as Block) || a.type
  const subject = a.field ? a.field + ' = ' + a.value : a.command || a.title || a.prompt || r.target || r.path
  const jump = locate?.(r)
  const states: Record<string,string> = {running:tr('执行中'), paused:tr('执行已暂停'), applied:tr('已完成'),
    planned:tr('计划执行'), hint:tr('提示'), failed:tr('失败'), blocked:tr('等待确认'), stopped:tr('已停止')}
  const status = states[r.status] || r.status
  const time = duration === 0 ? '0ms' : formatDuration(duration) || '—'
  return <div className="trace-branch" role="treeitem" aria-label={[label,status,time].join(' · ')}
    aria-level={depth+1} aria-expanded={expanded} data-state={r.status}
    onKeyDown={e => {
      if (e.key === 'Escape' && open) {
        e.stopPropagation()
        setOpen(false)
        header.current?.focus()
      }
    }}>
    <div className="trace-main">
      <button ref={header} className="trace-line" type="button" tabIndex={current ? 0 : -1}
        onFocus={focus} onKeyDown={navigate} onClick={() => {setMounted(true); setOpen(!open)}}
        aria-controls={id} aria-expanded={open} title={[r.workflow_id, subject, status, r.time].join(' · ')}>
        <span className="trace-label" style={{paddingInlineStart:Math.min(depth,5)*10}}>
          {depth > 0 && <span aria-hidden="true">↳</span>}<i/>{label}
        </span>
        <span className="trace-track">{bar && <i style={bar}/>}</span>
        <span className="trace-state" aria-live="polite">{status}</span>
        <time className="trace-duration">{time}</time>
      </button>
      {expanded != null && <button className="trace-toggle" type="button" aria-expanded={expanded} onClick={toggle} aria-label={label}>
        <Icon name={expanded ? 'down':'right'}/></button>}
      {controls?.(r)}
    </div>
    <div className="trace-fold" id={id} inert={!open}><div>
      {(open || mounted) && <div className="trace-content">
        <div className="trace-path"><code>{r.workflow_id} · {r.path}</code>
          {jump && <button className="text-button" onClick={jump}>{tr('在画布上定位')}</button>}
        </div>
        {details?.(r) || <>
          {subject && <ConsoleCode text={subject}/>}
          {r.error && <span role="alert">{r.error}</span>}
        </>}
      </div>}
    </div></div>
  </div>
}

const styles = `
.trace-waterfall{--ui-trace-bar:var(--aui-secondary);container-type:inline-size;min-width:0;color:var(--aui-ink);font:13px var(--aui-font);display:grid;grid-template-columns:minmax(0,1fr) auto auto}
.trace-branch,.trace-main{grid-column:1/-1;display:grid;grid-template-columns:subgrid;min-width:0;align-items:center}
.trace-branch{border-bottom:1px solid var(--aui-border)}
.trace-main .trace-toggle{grid-column:2;width:32px}
.trace-main button:not(.trace-line,.trace-toggle){grid-column:3}
.trace-path{display:flex;align-items:center;gap:4px;min-width:0}
.trace-main button{height:34px;border-radius:var(--aui-radius);min-width:0}
.trace-main button:focus-visible{outline:2px solid var(--aui-focus);outline-offset:-2px}
.trace-main button:hover,.trace-line[aria-expanded=true]{background:var(--aui-subtle)}
.trace-line{display:grid;align-items:center;flex:1;grid-template-columns:minmax(0,36%) minmax(0,1fr) 8ch 8ch;gap:8px;padding:0 8px;text-align:left;font-size:13px;font-variant-numeric:tabular-nums}
.trace-label,.trace-state,.trace-path code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.trace-label i{display:inline-block;width:6px;height:6px;border-radius:var(--aui-radius-round);background:var(--aui-muted);margin:0 6px 2px 0}
.trace-branch[data-state=applied] .trace-label i{background:var(--aui-success)}
.trace-branch[data-state=failed] .trace-label i{background:var(--aui-danger)}
.trace-branch:is([data-state=paused],[data-state=blocked]) .trace-label i{background:var(--aui-warning)}
.trace-track{position:relative;height:8px;overflow:hidden;background:var(--aui-subtle);border-radius:var(--aui-radius-sm)}
.trace-track i{position:absolute;height:100%;min-width:2px;background:var(--ui-trace-bar);border-radius:inherit}
.trace-branch[data-state=running] .trace-track i{background:var(--aui-ink)}
.trace-state,.trace-duration,.trace-path{color:var(--aui-secondary);text-align:right;font-size:12.5px}
.trace-duration,.trace-path code{font:11.5px var(--aui-font-mono);font-variant-numeric:tabular-nums}
.trace-main .icon{width:13px;height:13px}
.trace-fold{grid-column:1/-1;display:grid;grid-template-rows:1fr;transition:grid-template-rows 200ms var(--aui-ease)}
.trace-fold[inert]{grid-template-rows:0fr}
.trace-fold>div{min-height:0;overflow:hidden}
.trace-content{padding:4px 8px 8px 16px;user-select:text}
.trace-content pre{overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.trace-path{justify-content:space-between;min-height:32px}
@container(max-width:460px){.trace-line{grid-template-columns:minmax(0,44%) minmax(0,1fr) 7ch;gap:5px;padding:0 4px}.trace-state{display:none}}
@media(prefers-reduced-motion:reduce){.trace-fold{transition:none}}
`
