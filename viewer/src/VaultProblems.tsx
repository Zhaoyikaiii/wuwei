import {useMemo, useState} from 'react'
import {useMutation} from '@tanstack/react-query'
import {errorText, lintDocument} from './api'
import {readNote, useDesk} from './desk'
import {Icon} from './Icon'
import {tr} from './i18n'
import {fixContent, quickFix, verifiedFix} from './lintFix'
import type {LintIssue, VaultReview} from './mygo'

type Problem = Pick<LintIssue, 'code' | 'path' | 'message' | 'line' | 'warning'> & {issue?: LintIssue}

function findings(issues: LintIssue[], review?: VaultReview) {
  const rows: Problem[] = issues.map(issue => ({...issue, issue}))
  if (!review) return rows
  const known = new Set(issues.map(i => i.code + '\n' + i.path))
  const add = (code: string, path: string, message: string, warning = true) => {
    if (!known.has(code + '\n' + path)) rows.push({code, path, message, warning, line:0})
  }
  for (const b of review.broken) add('link', b.origin, b.status + ' · ' + b.raw, false)
  for (const b of review.stale_links) add('stale_link', b.origin, b.raw)
  for (const chain of review.cycles) {
    for (const path of new Set(chain)) add('cycle', path, chain.join(' → '), false)
  }
  for (const group of review.duplicates) {
    for (const path of group) add('duplicate', path, group.filter(p => p !== path).join(' · '))
  }
  for (const path of review.isolated) add('isolated', path, tr('孤立笔记'))
  for (const item of review.inactive) add('inactive', item.path, item.date + ' · ' + item.source)
  return rows.sort((a,b) => Number(a.warning) - Number(b.warning))
}

const pageSize = 100
export function VaultProblems({issues, review, busy}: {issues: LintIssue[]; review?: VaultReview; busy: boolean}) {
  const desk = useDesk()
  const [text, setText] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const rows = useMemo(() => findings(issues, review), [issues, review])
  const query = text.trim().toLowerCase()
  const matches = query ? rows.filter(i => [i.code,i.path,i.message].join(' ').toLowerCase().includes(query)) : rows
  const fix = useMutation({mutationFn: async (issue: LintIssue) => {
    const {path} = issue
    if (desk.drafts.hasPending(path)) throw Error(tr('目标笔记有未保存的修改或冲突，请先处理后重试'))
    const doc = await readNote(path)
    const content = fixContent(doc.content, issue)
    if (!content || content === doc.content) throw Error(tr('无法唯一定位修改，请打开源码核对'))
    const signal = new AbortController().signal
    const before = await lintDocument(desk.root, {path}, signal)
    const after = await lintDocument(desk.root, {path, content, incremental:true}, signal)
    if (!verifiedFix(issue, before ?? [], after ?? [])) throw Error(tr('诊断已变化或修复引入新问题，请重新检查'))
    await desk.drafts.editSavedNote(path, current => {
      if (current.content_hash !== doc.content_hash) throw Error(tr('文件已变化，请重新读取'))
      return content
    })
    return path
  }})
  function open({path, line}: Problem) {
    desk.setDiagnostic(line ? {root:desk.root, path, line} : undefined)
    desk.canvasOpen(path)
  }
  return <div className="vault-problems">
    <style href="wuwei-vault-problems" precedence="default">{styles}</style>
    <div className="problems-head">
      <input type="search" aria-label={tr('筛选诊断')} placeholder={tr('规则码、路径或消息')} value={text}
        onChange={e => {setText(e.currentTarget.value); setLimit(pageSize)}}/>
      <output>{matches.length} / {rows.length}</output>
    </div>
    {fix.error && <p role="alert">{errorText(fix.error)}</p>}
    {fix.isSuccess && <p role="status">{tr('已修复 · {0}',fix.data)}</p>}
    <ul aria-label={tr('诊断')} aria-busy={busy}>
      {matches.slice(0,limit).map((row, i) => {
        const {issue, path, line, code, message, warning} = row
        const suggestion = issue && quickFix(issue)
        const target = path + (line ? ':' + line : '')
        return <li key={[code,path,line,i].join('/')} data-warning={warning}>
          <span role="img" aria-label={warning ? tr('警告') : tr('错误')}><Icon name="alert"/></span>
          <code title={code}>{code}</code>
          <button type="button" className="problem-anchor" title={target + '\n' + message} onClick={() => open(row)}>{target}</button>
          <span className="problem-description" title={message}>{message}</span>
          {issue && suggestion ? <button type="button" className="row-actions" disabled={busy || fix.isPending} title={suggestion.description}
            aria-label={tr('修复 {0} · {1}', code, target)} onClick={() => fix.mutate(issue)}>
            {fix.isPending && fix.variables === issue ? tr('处理中…') : tr('修复')}
          </button> : <button type="button" className="row-actions" onClick={() => open(row)} title={message}>{tr('打开')}</button>}
        </li>
      })}
    </ul>
    {!busy && !matches.length && <p role="status">{tr('暂无匹配的诊断')}</p>}
    {limit < matches.length && <button type="button" onClick={() => setLimit(limit + pageSize)}>{tr('显示更多')}</button>}
  </div>
}

const styles = `
.vault-problems{--ui-vp-line:var(--aui-border);container-type:inline-size;width:100%;min-width:0;max-width:var(--aui-flow);margin-inline:auto;font-size:var(--aui-text-base)}
.vault-problems ul{list-style:none;padding:0;margin:0;max-height:440px;overflow:auto;}
.problems-head{display:flex;align-items:center;gap:8px;padding:4px 0}
.problems-head input{height:32px;min-width:0;flex:1;background:var(--aui-row-hover);color:var(--aui-ink);border:1px solid var(--ui-vp-line);border-radius:var(--aui-radius);font:var(--aui-text-sm) var(--aui-font);padding:0 8px}
.problems-head input:focus-visible{outline:2px solid var(--aui-muted);outline-offset:-2px}
.problems-head output,.vault-problems li code,.problem-anchor{font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums}
.vault-problems li{display:grid;align-items:center;min-height:44px;margin-top:var(--aui-row-gap);border-radius:var(--aui-radius);grid-template-columns:14px minmax(0,18%) minmax(0,31%) minmax(0,1fr) auto;gap:6px;padding:0 4px}
.vault-problems li:is(:hover,:focus-within){background:var(--aui-row-hover)}
.vault-problems li .icon{width:14px;height:14px;color:var(--aui-danger)}
.vault-problems li[data-warning=true] .icon{color:var(--aui-warning)}
.vault-problems li button{background:transparent;border:0;height:32px;padding:0 4px;border-radius:var(--aui-radius);font-size:var(--aui-text-sm);color:var(--aui-ink)}
.vault-problems li button:hover{background:var(--aui-row-hover);color:var(--aui-ink)}
.vault-problems li :focus-visible{outline:2px solid var(--aui-muted);outline-offset:-2px}
.vault-problems li .problem-anchor{text-align:left;font-size:var(--aui-text-xs)}
.vault-problems li>*{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;min-width:0}
.problem-description,.problems-head output{color:var(--aui-muted)}
@container(max-width:510px){
  .vault-problems li{grid-template-columns:14px minmax(0,34%) minmax(0,1fr) auto;gap:4px}
  .problem-description{display:none}
}
`
