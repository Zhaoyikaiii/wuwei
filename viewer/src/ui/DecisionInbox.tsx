import {useEffect, useRef, useState} from 'react'
import {tr} from '../i18n'

export type Decision = {id: string; title: string; detail: string}
export interface DecisionInboxProps {
  decisions: Decision[]
  onDecide: (decision: Decision, approved: boolean) => Promise<boolean> | boolean
  disabled?: boolean
}
type Outcome = {decision: Decision; approved: boolean; resolved: boolean}

function Mark({approved}: {approved: boolean}) {
  return <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" data-approved={approved}>
    <path d={approved ? 'M2.5 8.5 6 12 13.5 4' : 'M4 4 12 12M12 4 4 12'}/>
  </svg>
}

export function DecisionInbox({decisions, onDecide, disabled}: DecisionInboxProps) {
  const [records, setRecords] = useState(new Map<string, Outcome>())
  const active = useRef(new Set<string>())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])

  function decide(decision: Decision, approved: boolean) {
    const {id} = decision
    if (disabled || active.current.has(id) || records.has(id)) return
    active.current.add(id)
    const outcome = {decision, approved, resolved: false}
    setRecords(prev => new Map(prev).set(id, outcome))
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setRecords(prev => prev.has(id) ? new Map(prev).set(id, {...outcome, resolved: true}) : prev)
    }, 180)
    timers.current.add(timer)
    void Promise.resolve().then(() => onDecide(decision, approved)).catch(() => false).then(ok => {
      if (ok) return
      clearTimeout(timer)
      timers.current.delete(timer)
      active.current.delete(id)
      setRecords(prev => {const next = new Map(prev); next.delete(id); return next})
    })
  }

  const rows = new Map(decisions.map(d => [d.id, d]))
  for (const [id, record] of records) rows.set(id, record.decision)
  if (!rows.size) return null
  return <section className="decision-inbox" aria-label={tr('待确认')} aria-live="polite">
    <style>{styles}</style>
    {Array.from(rows, ([id, d]) => {
      const record = records.get(id)
      const result = record?.approved ? tr('已批准') : tr('已拒绝')
      return <div key={id} className="decision-row" role="group" aria-label={d.title}
        data-state={record?.resolved ? 'resolved' : record ? 'confirming' : 'pending'}
        tabIndex={record || disabled ? -1 : 0} onKeyDown={e => {
          if (record || disabled || e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return
          if (e.key === 'Enter' && e.target !== e.currentTarget) return
          if (!['Enter', 'Escape', 'Backspace'].includes(e.key)) return
          e.preventDefault()
          e.stopPropagation()
          if (!e.repeat) decide(d, e.key === 'Enter')
        }}>
        {record?.resolved && <Mark approved={record.approved}/>}
        <div className="decision-copy">
          <span title={d.title}>{d.title}</span>
          <div className="decision-fold" aria-hidden={!!record?.resolved}><code title={d.detail}>{d.detail}</code></div>
        </div>
        {record ? <span className="decision-result">{!record.resolved && <Mark approved={record.approved}/>}{result}</span>
          : <div className="decision-buttons">{[true, false].map(approve => {
            const label = approve ? tr('批准') : tr('拒绝')
            return <button key={label} type="button" disabled={disabled} onClick={() => decide(d, approve)}
              aria-label={label} title={label}><Mark approved={approve}/><span>{label}</span></button>
          })}</div>}
      </div>
    })}
  </section>
}

const styles = `
.decision-inbox {
  --ui-line:rgba(0,0,0,.08);--ui-fg:var(--aui-ink,#202023);--ui-muted:var(--aui-fg-muted,var(--aui-muted,#68686b));
  --ui-bg:var(--aui-bg-subtle,var(--aui-subtle,#f6f6f7));container-type:inline-size;
  border:1px solid var(--ui-line);border-radius:9px;overflow:hidden;font:12.5px/1.4 var(--sans,system-ui);
  font-variant-numeric:tabular-nums;color:var(--ui-fg)
}
:is(.dark,[data-theme=dark]) .decision-inbox{--ui-line:rgba(255,255,255,.08);--ui-fg:var(--aui-ink,#eee);--ui-muted:var(--aui-fg-muted,var(--aui-muted,#a4a4ab));--ui-bg:var(--aui-bg-subtle,var(--aui-subtle,#27272a))}
.decision-row{display:flex;align-items:center;gap:8px;padding:0 10px;box-sizing:border-box}
.decision-row{position:relative}
.decision-row+.decision-row:before{content:"";position:absolute;inset:0 0 auto;height:1px;background:var(--ui-line)}
.decision-copy{min-width:0;flex:1}
.decision-copy>span,.decision-fold code{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.decision-copy>span{line-height:34px;font-weight:500}
.decision-fold{display:grid;grid-template-rows:1fr;transition:grid-template-rows 200ms cubic-bezier(.22,1,.36,1)}
.decision-fold code{min-width:0;min-height:0;font:11.5px/20px var(--mono,monospace);font-variant-numeric:tabular-nums;color:var(--ui-muted)}
.decision-fold code:after{content:"";display:block;height:6px}
.decision-buttons,.decision-result{flex:none;display:flex;align-items:center;gap:6px;white-space:nowrap}
.decision-buttons button{display:grid;place-items:center;border:none;height:26px;padding:0 10px;border-radius:7px;background:var(--ui-bg);color:var(--ui-fg);font:inherit;cursor:pointer}
.decision-buttons button:first-child{background:var(--ui-fg);color:var(--aui-on-primary,white)}
.decision-buttons button:enabled:hover{opacity:.8}
.decision-buttons svg{display:none}
.decision-row[data-state=resolved]{color:var(--ui-muted);background:var(--ui-bg)}
.decision-row[data-state=resolved] .decision-fold{grid-template-rows:0fr}
.decision-row[data-state=resolved] .decision-copy>span{font-weight:400}
.decision-row svg{flex:none}
.decision-row svg[data-approved=true]{color:var(--success,#3aa66b)}
.decision-row svg[data-approved=false]{color:var(--danger,#d4534a)}
.decision-inbox :focus-visible{outline:1.5px solid currentColor;outline-offset:-2px}
@container(max-width:319px){
  .decision-buttons button{width:26px;padding:0}
  .decision-buttons svg{display:block;color:inherit!important}
  .decision-buttons span{display:none}
  .decision-row{padding-inline:6px;gap:5px}
}
@media(prefers-reduced-motion:reduce){.decision-fold{transition:none}}
`
