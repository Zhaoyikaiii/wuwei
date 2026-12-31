import {useId, useState} from 'react'
import type {PersonalExecution} from './api'
import {activityTime} from './HerdrActivity'
import {Icon} from './Icon'
import {tr} from './i18n'
import {approvalHistory, permissionTool, type ApprovalRecord} from './permissionPrompt'
import {consoleTool, ToolCallRow} from './ToolCallRow'

export function MobileApprovalHistory({data, sent = [], current}: {
  data?: PersonalExecution; sent?: ApprovalRecord[]; current: string
}) {
  const requests = approvalHistory(data, sent, current)
  const tools = data?.tools?.filter(tool => tool.state === 'completed').slice(-6).reverse() ?? []
  return <>
    <style href="wuwei-mobile-approvals" precedence="default">{styles}</style>
    {!!requests.length && <section className="mah-section" aria-label={tr('审批记录')}>
      <h3>{tr('审批记录')}</h3>
      <ol>{requests.map(row => <RequestRow key={JSON.stringify([row.at, row.prompt])} row={row}/>)}</ol>
    </section>}
    {!!tools.length && <section className="mah-section" aria-label={tr('最近工具调用')}>
      <h3>{tr('最近工具调用')}</h3>
      <ol className="mdeck-completed-rail">{tools.map(call => {
        const tool = consoleTool(call)
        const activity = permissionTool(call)?.reason || (call.name === 'wait' ? tr('等待执行结果') : tool.activity)
          || call.summary || tool.short || call.name
        return <ToolCallRow key={call.call_id || call.name + call.started_ms} tool={{...tool, activity}} active={false}/>
      })}</ol>
    </section>}
  </>
}

function RequestRow({row}: {row: ApprovalRecord}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return <li className="mah-row" onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
    event.currentTarget.querySelector('button')?.focus()
  }}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <span className="mah-caption">
        {row.approved == null ? tr('审批请求') : row.approved ? tr('已发送允许') : tr('已发送拒绝')}
        <time className="ui-meta" title={new Date(row.at).toLocaleString()}>{activityTime(row.at)}</time>
        <Icon name={open ? 'down' : 'right'}/>
      </span>
      <span className="mah-summary">{row.prompt}</span>
    </button>
    <div className="mah-fold" id={id} inert={!open}><div>
      <pre>{row.prompt}</pre>
      {row.input && <>{tr('工具参数')}<pre>{row.input}</pre></>}
    </div></div>
  </li>
}

const styles = `
.mah-section { min-width:0; color:var(--aui-ink) }
.mah-section h3 { font-size:var(--aui-text-sm); font-weight:500; margin:0 0 8px }
.mah-section ol { margin:0; padding:0; list-style:none; display:grid; gap:6px; grid-template-columns:minmax(0,1fr) }
.mah-row > button { width:100%; padding:8px 4px; text-align:left; border-radius:var(--aui-radius); color:inherit }
.mah-row > button:enabled:hover { background:var(--aui-row-hover) }
.mah-row > button:focus-visible { outline:2px solid var(--aui-nav); outline-offset:-2px }
.mah-caption { display:flex; align-items:center; gap:8px; font-size:var(--aui-text-xs); color:var(--aui-nav) }
.mah-caption time { margin-inline-start:auto }
.mah-summary { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; margin-top:6px; font:var(--aui-text-sm)/1.55 var(--aui-font); overflow-wrap:anywhere }
.mah-row [aria-expanded=true] .mah-summary { position:absolute; width:1px; height:1px; clip-path:inset(50%) }
.mah-fold { display:grid; grid-template-rows:1fr; transition:grid-template-rows 200ms var(--aui-ease) }
.mah-fold[inert] { grid-template-rows:0fr }
.mah-fold > div { min-height:0; overflow:hidden; color:var(--aui-nav); font-size:var(--aui-text-xs) }
.mah-fold pre { margin:4px 0 10px; padding:10px; white-space:pre-wrap; overflow-wrap:anywhere; background:var(--aui-row-hover); border-radius:var(--aui-radius); color:var(--aui-ink); font:var(--aui-text-xs)/1.6 var(--font-mono); user-select:text }
.mah-section .console-call .console-toggle { min-height:44px }
@media(prefers-reduced-motion:reduce) { .mah-fold { transition:none } }
`
