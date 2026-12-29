import {displayIdentity} from './agentLabels'
import {UsageMeter} from './UsageMeter'
import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, errorText} from './api'
import {tr} from './i18n'
import type {SessionReport} from './mygo'
import {sessionDigest, sessionPoints} from './sessionDigest'

export function useSessionReports(root: string, group: string, highlights: boolean) {
  return useQuery({
    queryKey: ['session-reports', root, group, highlights],
    enabled: !!root && !!group,
    queryFn: ({signal}) => agentApi.sessionReports(group, highlights, signal),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
}

function issue(item: SessionReport) {
  switch (item.issue) {
    case 'unidentified': return tr('没有可识别的会话 ID')
    case 'missing': return tr('未找到唯一的会话日志')
    case 'invalid': return tr('日志读取失败')
    case 'reader': return tr('请检查机器连接和 Python 3')
    case 'no_usage': return tr('没有 Token 记录')
    default: return tr('没有可提取的答复')
  }
}

export function SessionTotals({report}: {report: ReturnType<typeof useSessionReports>}) {
  if (report.error) return <p className="usage-empty" role="alert">{errorText(report.error)}</p>
  if (!report.data) return <p className="usage-empty" role="status">{tr('正在读取会话用量…')}</p>
  const rows = report.data
  if (!rows.length) return <p className="usage-empty">{tr('当前组没有关联的 Herdr 会话')}</p>
  const counted = rows.filter(r => r.tokens != null)
  const total = counted.reduce((sum, r) => sum + r.tokens!, 0)
  return <section className="session-totals">
    <header>
      <strong>{counted.length ? total.toLocaleString() + ' Token' : tr('暂无用量数据')}</strong>
      <span>{tr('已统计 {0} / {1} 条', counted.length, rows.length)}</span>
    </header>
    <p>{tr('按关联会话的完整日志累计，包含关联前的用量。同一机器上的同一会话只计一次，不含未识别的记录。')}</p>
    {rows.map(r => <div key={r.address}>
      <strong title={r.title}>{r.title}</strong>
      <span>{[r.machine || tr('本机'), r.provider].filter(Boolean).join(' · ')}</span>
      {r.tokens != null && total > 0 ? <UsageMeter label={r.title} percent={100 * r.tokens / total}/> : <span/>}
      {r.tokens != null ? <code>{r.tokens.toLocaleString()}</code> : <small>{issue(r)}</small>}
    </div>)}
  </section>
}

// 摘录只在用户打开面板后请求，加入草稿前可逐条核对来源。
export function SessionHighlights({root, group, append}: {root: string; group: string; append: (s: string) => void}) {
  const [open, show] = useState(false)
  const [selected, select] = useState(new Set<string>())
  const report = useSessionReports(root, open ? group : '', true)
  const rows = report.data || []
  const sections = sessionPoints(rows)
  const texts = sections.flatMap(section => section.lines.map(line => line.text))
  const chosen = texts.filter(text => selected.has(text)).length
  return <div className="session-highlights">
    <button type="button" className="text-button" aria-expanded={open} onClick={() => { show(!open); select(new Set()) }}>
      {open ? tr('收起会话要点') : tr('从关联会话提取要点')}
    </button>
    {open && <>
      <p>{tr('仅提取近期助手答复，不调用模型。加入草稿前请核对内容和隐私。')}</p>
      {report.error ? <p role="alert">{errorText(report.error)}</p> : !report.data ? <p role="status">{tr('正在提取…')}</p>
        : !rows.length && <p>{tr('当前组没有关联的 Herdr 会话')}</p>}
      {texts.length > 0 && <div className="digest-actions">
        <button type="button" className="text-button" onClick={() => select(new Set(chosen === texts.length ? [] : texts))}>
          {chosen === texts.length ? tr('取消全选') : tr('全选')}
        </button>
        <button type="button" className="text-button" disabled={!chosen} onClick={() => {
          append('## ' + tr('会话纪要') + '\n\n' + sessionDigest(sections, selected))
          select(new Set())
          show(false)
        }}>{tr('加入草稿')} · {chosen}</button>
      </div>}
      {sections.map(({title, lines}) => <section key={title}>
        <strong>{title}</strong>
        {lines.map(({text, source}) => <label key={text}>
          <input type="checkbox" checked={selected.has(text)} onChange={e => {
            const next = new Set(selected)
            if (e.target.checked) next.add(text)
            else next.delete(text)
            select(next)
          }} />
          <span>{text}<small>{source}</small></span>
        </label>)}
      </section>)}
      {rows.filter(row => !row.highlights?.length).map(row =>
        <p key={row.address}><span className="ui-meta">{row.machine || tr('本机')}</span> · {displayIdentity(row.title)} · {issue(row)}</p>)}
    </>}
  </div>
}
