import {useEffect, useRef, useState} from 'react'
import {tr} from '../i18n'

export type Decision = {
  id: string; title: string; detail: string
  risk?: 'high' | 'write' | 'read'
  canApprove?: boolean
  disabled?: boolean
  receipt?: {approved: boolean; at: number}
}
export interface DecisionInboxProps {
  decisions: Decision[]
  onDecide: (decision: Decision, approved: boolean) => Promise<boolean> | boolean
  disabled?: boolean
}
type Outcome = {decision: Decision; index?: number; approved: boolean; at?: number; resolved?: boolean}

export function DecisionInbox({decisions, onDecide, disabled}: DecisionInboxProps) {
  const [records, setRecords] = useState(new Map<string, Outcome>())
  const [failed, setFailed] = useState('')
  const active = useRef(new Set<string>())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    const pending = timers.current
    return () => {
      mounted.current = false
      pending.forEach(clearTimeout)
    }
  }, [])

  async function decide(decision: Decision, approved: boolean) {
    const {id} = decision
    if (disabled || decision.disabled || decision.receipt || (approved && decision.canApprove === false) || active.current.has(id)) return
    active.current.add(id)
    setFailed('')
    const pending = {decision, approved, index: rows.findIndex(item => item.id === id)}
    setRecords(prev => new Map(prev).set(id, pending))
    let ok = false
    try { ok = await onDecide(decision, approved) } catch { /* Keep the action available on transport failure. */ }
    if (!mounted.current) return
    if (!ok) {
      active.current.delete(id)
      setRecords(prev => {const next = new Map(prev); next.delete(id); return next})
      setFailed(id)
      return
    }
    const receipt = {...pending, at: Date.now()}
    setRecords(prev => new Map(prev).set(id, receipt))
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setRecords(prev => new Map(prev).set(id, {...receipt, resolved: true}))
    }, 180)
    timers.current.add(timer)
  }

  // Keep the receipt in the same slot even when polling removes the request.
  const current = new Map(decisions.map(d => [d.id, d]))
  const rows = Array.from(current.values())
  const retained = Array.from(records.values()).filter(r => !current.has(r.decision.id))
  for (const r of retained.sort((a,b) => (a.index ?? 0) - (b.index ?? 0))) {
    rows.splice(r.index ?? rows.length, 0, r.decision)
  }
  if (!rows.length) return null
  return <section className="decision-inbox" aria-label={tr('待确认')}>
    <style href="wuwei-decisions" precedence="default">{styles}</style>
    {rows.map(d => <ApprovalRow key={d.id} decision={d} disabled={disabled || d.disabled}
      outcome={records.get(d.id) ?? (d.receipt && {...d.receipt, decision:d, resolved:true})}
      failed={failed === d.id} decide={approved => void decide(d, approved)}/>)}
  </section>
}

function ApprovalRow({decision: d, outcome, disabled, failed, decide}: {
  decision: Decision; outcome?: Outcome; disabled?: boolean; failed: boolean; decide: (approved: boolean) => void
}) {
  const row = useRef<HTMLDivElement>(null)
  const result = outcome?.approved ? tr('已批准') : tr('已拒绝')
  const resolved = !!outcome?.resolved
  const date = outcome?.at != null ? new Date(outcome.at) : undefined
  return <div ref={row} className="decision-row" role="group" aria-label={d.title}
    data-approved={resolved ? outcome?.approved : undefined} data-state={resolved ? 'resolved' : outcome ? 'confirming' : 'pending'}
    tabIndex={outcome || disabled ? -1 : 0} onKeyDown={e => {
      if (outcome || disabled || e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
      if (e.target !== e.currentTarget && !['y','n'].includes(e.key)) return
      if (!['Enter','Escape','Backspace','y','n'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        row.current?.focus({preventScroll:true})
        decide(e.key === 'Enter' || e.key === 'y')
      }
    }}>
    <div className="decision-copy">
      <span title={d.title + '\n' + d.detail}>
        {d.title}
      </span>
      <div className="decision-fold" inert={resolved}><div>
        <details>
          <summary title={d.detail}>{d.detail.split(/\r?\n/)[0]}</summary>
          <pre>{d.detail.split(/\r?\n/).map((line, i) =>
            <span key={i} data-delta={/^[+-]/.test(line) ? line[0] : undefined}>{line}{'\n'}</span>)}</pre>
        </details>
        {failed && <span role="alert">{tr('审批失败，请重试')}</span>}
      </div></div>
    </div>
    <div className="decision-buttons" aria-live="polite">
      {outcome ? <>
        <span>{date ? result : tr('发送中…')}</span>
        {date && <time dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toTimeString().slice(0,8)}</time>}
      </> : [true,false].map(approve => {
        const text = approve ? tr('批准') : tr('拒绝')
        const key = approve ? 'Y' : 'N'
        return <button key={key} type="button" disabled={disabled || (approve && d.canApprove === false)}
          aria-label={text} title={text+' ('+key+')'} aria-keyshortcuts={key}
          onClick={() => {row.current?.focus({preventScroll:true}); decide(approve)}}>
          {text}
        </button>
      })}
    </div>
  </div>
}

const styles = `
.decision-inbox{min-width:0;container-type:inline-size;display:grid;gap:var(--aui-row-gap);font:var(--aui-text-base)/1.6 var(--aui-font);font-variant-numeric:tabular-nums;color:var(--aui-ink);max-height:40dvh;overflow-y:auto}
.decision-row{display:flex;align-items:center;gap:12px;padding:var(--aui-inset);background:var(--ui-al-amber-soft);border-radius:var(--aui-radius-lg);transition:background-color 200ms var(--aui-ease)}
.decision-copy{min-width:0;flex:1;display:flex;align-items:baseline;gap:8px}
.decision-copy>span{font-weight:500;overflow-wrap:anywhere}
.decision-copy:has(details[open]){display:block}
.decision-fold{flex:1;min-width:0;display:grid;grid-template-rows:1fr;transition:grid-template-rows 200ms var(--aui-ease)}
.decision-fold>div{min-width:0;min-height:0;overflow:hidden}
.decision-copy details{margin:0;padding:0;border:0}
.decision-copy summary,.decision-copy pre,.decision-buttons time{font:var(--aui-text-xs)/20px var(--font-mono);font-variant-numeric:tabular-nums;color:var(--aui-muted)}
.decision-copy summary{display:block;cursor:pointer;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.decision-copy summary:hover{color:var(--aui-ink)}
.decision-copy pre{white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;max-height:160px;overflow:auto;margin:8px 0}
.decision-copy [data-delta="+"]{color:var(--aui-success)}
.decision-copy [data-delta="-"]{color:var(--aui-danger)}
.decision-buttons{display:flex;align-items:center;gap:8px;white-space:nowrap}
.decision-buttons button{height:32px;padding:0 12px;border-radius:var(--aui-radius);background:transparent;color:var(--aui-ink);font:inherit;font-size:var(--aui-text-sm);cursor:pointer}
.decision-buttons button:first-child{font-weight:500;background:var(--aui-primary);color:var(--aui-on-primary);box-shadow:var(--aui-shadow-specular)}
.decision-buttons button:enabled:hover{background:var(--aui-row-hover)}
.decision-buttons button:first-child:enabled:hover{opacity:0.9;background:var(--aui-primary)}
.decision-row[data-state=resolved]{color:var(--aui-muted);background:transparent;padding-block:6px}
.decision-row[data-state=resolved] .decision-fold{grid-template-rows:0fr}
.decision-row[data-state=resolved] .decision-copy>span{font-weight:400}
.decision-inbox :focus-visible{outline:2px solid var(--aui-muted);outline-offset:-2px}
@container(max-width:520px){
  .decision-copy{display:block;width:100%}
  .decision-row{flex-direction:column;align-items:flex-start;gap:8px}
  .decision-buttons{align-self:flex-end}
}
@media(prefers-reduced-motion:reduce){.decision-fold,.decision-row{transition:none}}
`
