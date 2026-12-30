import {useEffect, useId, useRef, useState, type ReactNode} from 'react'
import {copyText, type PersonalToolCall} from './api'
import type {TimedTool} from './agentState'
import {ConsoleCode} from './ConsoleMarkdown'
import {Icon} from './Icon'
import {displayIdentity} from './agentLabels'
import {formatStepToolSummary} from './shell/SessionSteps'
import {executionLabel} from './toolActivity'
import {tr} from './i18n'

function toolArgs(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // A patch, a plain command or a clipped JSON preview is still useful.
  }
  return {preview: text}
}

function consoleToken(name: string) {
  const key = name.toLowerCase().split(/__|[.:]/).at(-1) || 'tool'
  if (/^(bash|exec|exec_command|shell|shell_command|run_command|run_shell_command)$/.test(key)) return '$'
  if (/web|fetch|url|browser/i.test(name)) return 'web'
  if (/grep|glob|find|search|list_dir/.test(key)) return '?'
  if (/task|agent|manage|update_steps|plan/.test(key)) return 'task'
  if (/patch|edit|replace|insert/.test(key)) return 'E'
  if (/write|create_file/.test(key)) return 'W'
  if (/read|view_file|open_file/.test(key)) return 'R'
  return key.slice(0, 4)
}

// Older readers also sent quoted field values and clipped JSON previews.
// Only unwrap string envelopes; leave normal shell quoting and escapes alone.
function unquote(text: string) {
  for (let i = 0; i < 2 && text.startsWith('"'); ++i) {
    const clipped = text.endsWith('…')
    try {
      const value = JSON.parse(clipped ? text.slice(0, -1) + '"' : text)
      if (typeof value !== 'string') break
      text = value + (clipped ? '…' : '')
    } catch { break }
  }
  return text
}

const commandKeys = ['CommandLine', 'cmd', 'command']
const pathKeys = ['Path', 'path', 'file_path', 'filePath', 'AbsolutePath', 'TargetFile']

function consoleInput(name: string, args: string | undefined, parsed: Record<string, unknown>) {
  let fields = {...parsed}
  let raw = ''
  if (args && fields.preview === args) {
    const text = unquote(args)
    const clipped = text.match(/^\{"(CommandLine|cmd|command)":(".*…)$/s)
    if (clipped) fields = {[clipped[1]]: clipped[2]}
    else if (text !== args) fields = toolArgs(text)
    if (fields.preview === text) {
      raw = text
      fields = {}
    }
  }
  const sections: {label: string; text: string; language?: string}[] = []
  function take(keys: string[]) {
    for (const key of keys) {
      let value = fields[key]
      if (Array.isArray(value) && value.length === 3 && /^(.+\/)?(zsh|bash|sh|fish)$/.test(value[0]) &&
        ['-c', '-lc'].includes(value[1])) value = value[2]
      if (typeof value !== 'string') continue
      delete fields[key]
      return unquote(value)
    }
    return ''
  }
  const command = take(commandKeys)
  const path = take(pathKeys)
  const description = take(consoleToken(name) === '$' ? ['toolSummary', 'description'] : ['toolSummary'])
  if (command) sections.push({label:tr('命令'), text:command, language:'bash'})
  if (path) sections.push({label:'Path', text:path, language:'plaintext'})
  const extension = path.match(/\.([\w-]+)$/)?.[1]
  for (const key of ['Target', 'Replacement']) {
    const text = take([key])
    if (text) sections.push({label:key, text, language:extension})
  }
  if (raw) {
    const shell = consoleToken(name) === '$'
    const language = name === 'exec' ? 'javascript' : shell ? 'bash' : name === 'apply_patch' ? 'diff' : undefined
    sections.push({label:tr(shell ? '命令' : '参数'), text:raw, language})
  }
  if (Object.keys(fields).length) sections.push({label:tr('参数'), text:JSON.stringify(fields, null, 2), language:'json'})
  return {command, path, description, sections, raw}
}

export function consoleTool(tool: PersonalToolCall) {
  const name = tool.name || 'tool'
  const args = tool.args?.trim() === '{}' ? undefined : tool.args
  const parsed = args ? toolArgs(args) : {}
  const output = tool.output && unquote(tool.output)
  const token = consoleToken(name)
  const {command, path, description, sections, raw} = consoleInput(name, args, parsed)
  let summary = command || path || formatStepToolSummary(args) || unquote(tool.summary?.trim() || '') || description
  if (!summary && args) {
    const value = ['pattern', 'query', 'Query', 'url'].map(key => parsed[key]).find(v => typeof v === 'string' && v)
    const {urls} = parsed
    summary = typeof value === 'string' ? value : Array.isArray(urls) ? urls.length + ' refs' : args
  }
  summary = summary.trim().split(/\r?\n/, 1)[0]
  if (summary.length > 160) summary = summary.slice(0, 159) + '…'
  const short = summary && ['R','W','E'].includes(token) && /^(?:[A-Z]:)?[/\\]/i.test(summary)
    ? summary.split(/[/\\]/).at(-1) : summary
  const activity = token === '$' ? executionLabel(name, command || raw || summary, description) : ''
  if (activity && !sections.length && summary && summary !== description) {
    sections.push({label: tr('命令'), text: summary, language: name === 'exec' ? 'javascript' : 'bash'})
  }
  const {started_ms: started, completed_ms: end} = tool
  return {
    id: tool.call_id, name, token, sections, output, summary: description || summary, short, activity, started, end,
    copy: [command || args || summary, output].filter(Boolean).join('\n\n'),
    failed: tool.state === 'failed', stopped: tool.state === 'stopped',
    bare: !summary && !args && !output,
  }
}

function CopyTool({text}: {text: string}) {
  const [feedback, setFeedback] = useState<'已复制' | '复制失败'>()
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(undefined), 1800)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy(button: HTMLButtonElement) {
    try {
      try { await copyText(text) }
      catch {
        if (!button.isConnected) return
        // Phones on a plain HTTP LAN cannot use the Clipboard API. The
        // selection must be inside the active dialog, outside its inert siblings.
        const field = document.createElement('textarea')
        field.readOnly = true
        field.className = 'console-selection'
        field.value = text
        button.after(field)
        try {
          field.select()
          if (!document.execCommand('copy')) throw Error()
        } finally {
          field.remove()
          button.focus({preventScroll: true})
        }
      }
      setFeedback('已复制')
    } catch { setFeedback('复制失败') }
  }
  return <button type="button" className="console-copy" onClick={e => void copy(e.currentTarget)} aria-live="polite">
    {tr(feedback ?? '复制')}
  </button>
}


type Tool = ReturnType<typeof consoleTool>
type Retry = (text: string) => Promise<boolean>

function elapsed(ms: number) {
  return ms < 1000 ? Math.max(0, ms) + 'ms' : (ms / 1000).toFixed(1) + 's'
}

// Keep ticking local to the timer. Changing a digit must not rerender the
// transcript, rerun syntax highlighting or move the summary.
function LiveDuration({started}: {started: number}) {
  const [now, setNow] = useState<number>()
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [])
  return now && started ? elapsed(now - started) : '…'
}

export function AgentTools({tools, retry, links}: {
  tools?: TimedTool[]; retry?: Retry; links?: (tool: TimedTool) => ReactNode
}) {
  if (!tools?.length) return null
  return <ol className="agent-tools" aria-label={tr('执行记录')}>{tools.map(t => {
    const state = t.status === 'failed' || t.status === 'error' ? 'failed' : t.status === 'cancelled' ? 'stopped'
      : t.status === 'completed' ? 'completed' : 'started'
    const tool = consoleTool({
      call_id: t.id, name: t.name || t.kind || t.title || t.id, state, args: t.input, output: t.output,
      summary: t.title !== t.name ? t.title : t.locations?.[0], started_ms: t.started ?? 0, completed_ms: t.finished,
    })
    return <ToolCallRow key={t.id} tool={tool} active={state === 'started'} retry={retry}
      extra={links && (() => links(t))}/>
  })}</ol>
}

export function ToolCallRow({tool, active, terminal, retry, extra}: {
  tool: Tool; active: boolean; terminal?: () => void; retry?: Retry; extra?: () => ReactNode
}) {
  const [mode, setMode] = useState<'closed' | 'watching' | 'open' | 'folding'>('closed')
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState('')
  const open = mode === 'watching' || mode === 'open'
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const {name, summary, sections, copy, output, failed, stopped, started, end, activity} = tool
  const status = failed ? tr('失败') : stopped ? tr('已停止') : active ? tr('执行中…') : tr('完成')
  const error = failed && output?.trim().split(/\r?\n/, 1)[0]
  useEffect(() => {
    const finished = mode === 'watching' && !active
    if (!finished && mode !== 'folding') return
    const timer = setTimeout(() => {
      const header = trigger.current
      if (finished && header?.parentElement?.contains(document.activeElement)) header.focus({preventScroll: true})
      setMode(finished ? 'folding' : 'closed')
    }, finished ? 180 : 210)
    return () => clearTimeout(timer)
  }, [mode, active])
  async function requestRetry() {
    if (!retry || sending) return
    setSending(true)
    setReceipt('')
    try {
      // Send an identifier, never replay arbitrary shell text from a transcript.
      const key = tool.id || (started ? new Date(started).toISOString() : name)
      const ok = await retry(tr('请核对上次失败的工具调用 {0}，确认尚未生效后只重试这一步。', JSON.stringify([name, key])))
      if (!ok) throw Error()
      setReceipt(tr('已发送'))
    } catch { setReceipt(tr('发送失败，请重试。')) }
    finally { setSending(false) }
  }
  return <li className="console-call" data-tone={failed ? 'error' : stopped ? 'stopped' : active ? 'active' : 'done'}
    onKeyDown={e => {
      if (e.key === 'Escape' && open) {
        e.preventDefault()
        e.stopPropagation()
        setMode('folding')
        trigger.current?.focus({preventScroll: true})
      }
    }}>
    <style href="wuwei-tool-call" precedence="default">{styles}</style>
    <button type="button" ref={trigger} className="console-toggle" aria-expanded={open} aria-controls={id}
      onClick={() => setMode(open ? 'folding' : active ? 'watching' : 'open')}>
      {activity ? <span className="console-action">
        {active && <span>{tr('执行中…')} </span>}{displayIdentity(activity)}
      </span> : <>
        <span className="call-name" title={status}>{displayIdentity(name)}</span>
        {summary && summary !== name && <span className="console-summary">{displayIdentity((open ? summary : tool.short) || '')}</span>}
      </>}
      {error && !open && <span className="console-error">{displayIdentity(error)}</span>}
      <span className="console-duration">
        {(failed || stopped) && <span>{status} </span>}
        {active ? <LiveDuration started={started}/> : started && end != null && end >= started ? elapsed(end - started) : ''}
      </span>
      {activity && <Icon name={open ? 'down' : 'right'}/>}
    </button>
    <div className="console-tool-fold" id={id} inert={!open}>
      <div>{mode !== 'closed' && <div className="console-detail">
        <div className="call-actions">
          {activity && <span>{displayIdentity(name)}</span>}
          {started > 0 && <time title={new Date(started).toLocaleString()}>{new Date(started).toTimeString().slice(0, 8)}</time>}
          {copy && <CopyTool text={copy}/>}
          {failed && retry && <button type="button" disabled={sending || receipt === tr('已发送')}
            title={tr('请当前 Agent 重试这一步')} onClick={() => void requestRetry()}>{tr('重试')}</button>}
        </div>
        <span role="status" aria-live="polite">{receipt}</span>
        {sections.map(({label, text, language}) => <div key={label}>
          <div>{label}</div><ConsoleCode text={text} language={language}/>
        </div>)}
        {output && <><div>{tr(failed ? '错误' : '结果')}</div><ConsoleCode text={output} error={failed}/></>}
        {!sections.length && !output && (terminal
          ? <button className="console-terminal-link" type="button" onClick={terminal}>{tr('无详情记录 — 可切换到「终端」查看实时画面')} →</button>
          : <span>{active ? tr('执行中…') : tr('暂无详情')}</span>)}
        {extra?.()}
      </div>}</div>
    </div>
  </li>
}

const styles = `
.console-call{min-width:0;container-type:inline-size;color:var(--aui-muted)}
.console-call[data-tone=error] .console-duration{color:var(--aui-danger)}
.console-call[data-tone=stopped] .console-duration{color:var(--aui-warning)}
.console-call .console-toggle{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 4px;text-align:left;background:transparent;color:inherit;font:var(--aui-text-xs)/1.5 var(--font-mono);border:0;border-radius:var(--aui-radius);font-variant-numeric:tabular-nums}
.console-call .console-toggle:is(:hover,[aria-expanded=true]){color:var(--aui-ink)}
.console-call .console-toggle:has(.console-action){height:auto;min-height:34px;white-space:normal;padding-block:6px}
.console-action{min-width:0;overflow-wrap:anywhere;font:var(--aui-text-sm)/1.55 var(--aui-font);color:var(--aui-nav)}
.console-call[data-tone=active] .console-action,.console-toggle:is(:hover,[aria-expanded=true]) .console-action{color:var(--aui-ink)}
.console-action>span{font-weight:500}
.console-toggle>.icon{flex:none;width:14px;height:14px}
.console-detail button:hover{background:var(--aui-row-hover)}
.console-call button:focus-visible{outline:2px solid var(--aui-muted);outline-offset:-2px}
.console-duration,.call-actions{font:12px/1.5 var(--font-mono);font-variant-numeric:tabular-nums;color:var(--aui-muted);white-space:nowrap}
.console-duration{flex:none;margin-inline-start:auto}
.console-call .call-name,.console-summary,.console-error{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.console-call .call-name{flex-shrink:0;max-width:55%}
.console-summary{flex:1}
.console-error{flex:0 1 32%;color:var(--aui-danger)}
.console-tool-fold{display:grid;grid-template-rows:1fr;transition:grid-template-rows 200ms var(--aui-ease)}
.console-tool-fold[inert]{grid-template-rows:0fr}
.console-tool-fold>div{min-height:0;overflow:hidden}
.console-detail{padding:12px 0 var(--aui-inset);color:var(--aui-muted);font:var(--aui-text-sm)/20px var(--aui-font);user-select:text}
.console-detail pre{margin:4px 0 8px;white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere;padding:var(--aui-inset);background:var(--aui-row-hover);border-radius:var(--aui-radius-sm);font:var(--aui-text-xs)/1.55 var(--font-mono);color:var(--aui-ink);max-height:min(288px,36dvh);overscroll-behavior:contain}
.call-actions,.console-detail button{display:flex;gap:8px;align-items:center}
.console-detail button{height:32px;padding:0 8px;border-radius:var(--aui-radius);flex:none;font:var(--aui-text-sm) var(--aui-font);color:var(--aui-ink)}
.console-copy{margin-left:auto}
.console-selection{position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none}
@container(max-width:460px){.console-call .console-error{display:none}.console-call .console-toggle{gap:5px;padding:0 4px}}
@media(pointer:coarse){.console-call .console-toggle{min-height:40px}}
@media(prefers-reduced-motion:reduce){.console-tool-fold{transition:none}}
`
