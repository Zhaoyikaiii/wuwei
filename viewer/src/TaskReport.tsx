import {useState} from 'react'
import {copyText, type BoardExecution} from './api'
import {tr} from './i18n'
import {sessionState} from './PersonalSessions'

export function reportRows(data: BoardExecution, otherPending: boolean) {
  const {agent, report, turn, detail, exit_code: exit} = data
  const last = turn && [...data.events].reverse().find(row =>
    row.kind === 'status' && row.turn === turn && row.state === agent.state && row.title)
  const result = [detail || (last && last.title) || tr('本轮未上报摘要')]
  if (exit === 0) result.push(tr('退出码 {0}', exit))
  if (report?.completed) result.push(tr('已完成 {0} 次工具调用', report.completed))
  const tests = report?.tests?.map(({runner, state}) => runner + ' · ' +
    (state === 'completed' ? tr('命令成功') : state === 'failed' ? tr('失败') : tr('结果未知')))
  const issues: string[] = []
  if (exit) issues.push(tr('退出码 {0}', exit))
  if (agent.state !== 'done') issues.push(tr(sessionState(agent.state).label))
  if (report?.failed) issues.push(tr('{0} 次调用失败，需核对是否已解决', report.failed))
  if (report?.pending) issues.push(tr('{0} 次调用未记录结果', report.pending))
  if (otherPending || data.pending) issues.push(tr('还有其他会话未完成，请先核对进展'))
  if (data.events_unavailable) issues.push(tr('暂时无法读取执行记录'))
  else if (!report?.scoped) issues.push(tr('未能确认本轮的执行记录'))
  if (report?.limited) issues.push(tr('部分记录未显示'))
  if (!issues.length) issues.push(report?.completed ? tr('记录中未见失败项') : tr('请核对本轮产出'))
  return [
    {label: tr('本轮结果'), lines: result},
    {label: tr('修改文件'), lines: report?.files?.length ? report.files : [tr('未记录文件变更')], mono: !!report?.files?.length},
    {label: tr('测试命令'), lines: tests?.length ? tests : [tr('未记录测试结果')], mono: !!tests?.length},
    {label: tr('遗留问题'), lines: issues, warn: !!(exit || report?.failed || report?.pending || agent.state === 'error')},
  ]
}

export function TaskReport({data, title, otherPending}: {data: BoardExecution; title: string; otherPending: boolean}) {
  const [copied, setCopied] = useState<'已复制' | '复制失败'>()
  const rows = reportRows(data, otherPending)
  const scope = tr('仅汇总所选会话本轮的近期记录')
  async function copy() {
    const header = [tr('验收报告'), title, '@' + data.agent.id, data.turn && tr('第 {0} 轮', data.turn)].filter(Boolean)
    const text = [header.join(' · '), scope, ...rows.map(({label, lines}) => [label, ...lines].join('\n'))].join('\n\n')
    try {
      await copyText(text)
      setCopied('已复制')
    } catch { setCopied('复制失败') }
  }
  return <section className="kb-report" aria-label={tr('验收报告')}>
    <div><h3>{tr('验收报告')}</h3>
      <button type="button" className="text-button" aria-label={tr('复制报告')} onClick={() => void copy()}>
        {tr(copied || '复制报告')}</button>
    </div>
    <dl>{rows.map(({label, lines, mono, warn}) => <div key={label}>
      <dt>{label}</dt>
      <dd data-warning={warn || undefined}>
        {lines.map((line, index) => mono ? <code key={index}>{line}</code> : <span key={index}>{line}</span>)}
      </dd>
    </div>)}</dl>
    <small>{scope}</small>
  </section>
}
