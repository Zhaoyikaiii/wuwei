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

function Mark({approved}: {approved: boolean}) {
  return <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" data-approved={approved}>
    <path d={approved ? 'M2.5 8.5 6 12 13.5 4' : 'M4 4 12 12M12 4 4 12'}/>
  </svg>
}

// Only classify explicit actions. A free-form question is not evidence of low risk.
function riskLevel(d: Decision) {
  if (d.risk) return d.risk
  const action = d.title + ' ' + d.detail
  if (/\b(delete|remove|rm|sudo|push|publish|deploy|trust|drop)\b|删除|发布|部署|信任/i.test(action)) return 'high'
  if (/\b(write|edit|patch|overwrite|update)\b|修改|写入|覆盖/i.test(action)) return 'write'
  return undefined
}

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
  const risk = riskLevel(d)
  const label = risk === 'high' ? tr('高风险') : risk === 'write' ? tr('写入') : risk === 'read' ? tr('只读') : tr('风险待核')
  const result = outcome?.approved ? tr('已批准') : tr('已拒绝')
  const resolved = !!outcome?.resolved
  const date = outcome?.at != null ? new Date(outcome.at) : undefined
  return <div ref={row} className="decision-row" role="group" aria-label={d.title}
    data-state={resolved ? 'resolved' : outcome ? 'confirming' : 'pending'}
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
    {resolved && <Mark approved={!!outcome?.approved}/>}
    <div className="decision-copy">
      <span title={d.title + '\n' + d.detail}>
        {!resolved && <small data-risk={risk}>{label}</small>}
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
          <Mark approved={approve}/><span>{text}</span><kbd>{key}</kbd>
        </button>
      })}
    </div>
  </div>
}

const styles = `
.decision-inbox{--ui-decision-fill:var(--aui-subtle);min-width:0;container-type:inline-size;border:1px solid var(--aui-border);border-radius:var(--aui-radius-lg);overflow:hidden;font:12.5px/1.4 var(--aui-font);font-variant-numeric:tabular-nums;color:var(--aui-ink);max-height:40dvh;overflow-y:auto}
.decision-row{display:flex;align-items:center;gap:8px;padding:0 10px;transition:background-color 200ms var(--aui-ease)}
.decision-row+.decision-row{border-top:1px solid var(--aui-border)}
.decision-copy{min-width:0;flex:1}
.decision-copy>span,.decision-copy summary{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.decision-copy>span{line-height:34px;font-weight:500}
.decision-copy small{font:12px var(--aui-font);margin-right:8px;color:var(--aui-secondary)}
.decision-copy small:before{content:"";display:inline-block;width:6px;height:6px;margin:0 4px 2px 0;border-radius:var(--aui-radius-round);background:var(--aui-warning)}
.decision-copy [data-risk=high]:before{background:var(--aui-danger)}
.decision-copy [data-risk=read]:before{background:var(--aui-success)}
.decision-fold{display:grid;grid-template-rows:1fr;transition:grid-template-rows 200ms var(--aui-ease)}
.decision-fold>div{min-width:0;min-height:0;overflow:hidden}
.decision-copy details{margin:0 0 6px;padding:0;border:0}
.decision-copy summary,.decision-copy pre,.decision-buttons time,.decision-buttons kbd{font:11.5px/20px var(--aui-font-mono);font-variant-numeric:tabular-nums;color:var(--aui-secondary)}
.decision-copy summary{cursor:pointer}
.decision-copy summary:before{content:"▸ ";color:var(--aui-caption)}
.decision-copy details[open] summary:before{content:"▾ "}
.decision-copy pre{white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;max-height:160px;overflow:auto;margin:4px 0}
.decision-copy [data-delta="+"]{color:var(--aui-success)}
.decision-copy [data-delta="-"]{color:var(--aui-danger)}
.decision-buttons{display:flex;align-items:center;gap:6px;white-space:nowrap}
.decision-buttons button{display:flex;gap:6px;align-items:center;justify-content:center;border:0;height:32px;padding:0 10px;border-radius:var(--aui-radius);background:var(--ui-decision-fill);color:var(--aui-ink);font:inherit;cursor:pointer}
.decision-buttons button:first-child{background:var(--aui-primary);color:var(--aui-on-primary)}
.decision-buttons kbd{color:inherit;opacity:.8}
.decision-buttons button:enabled:hover{opacity:.8}
.decision-buttons svg{display:none}
.decision-row[data-state=resolved]{color:var(--aui-secondary);background:var(--ui-decision-fill)}
.decision-row[data-state=resolved] .decision-fold{grid-template-rows:0fr}
.decision-row[data-state=resolved] .decision-copy>span{font-weight:400}
.decision-row>svg{flex:none;color:var(--aui-danger)}
.decision-row>svg[data-approved=true]{color:var(--aui-success)}
.decision-inbox :focus-visible{outline:2px solid var(--aui-focus);outline-offset:-2px}
@container(max-width:420px){.decision-buttons kbd{display:none}}
@container(max-width:340px){.decision-buttons button{width:32px;padding:0}.decision-buttons svg{display:block}.decision-buttons button span{display:none}.decision-row{padding-inline:6px;gap:5px}}
@media(prefers-reduced-motion:reduce){.decision-fold,.decision-row{transition:none}}
`
