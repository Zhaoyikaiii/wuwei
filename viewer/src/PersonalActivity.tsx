import {useContext, useId, useState, type ReactNode} from 'react'
import type {Engine, PersonalChatMessage, PersonalConfigResponse} from './api'
import {tr} from './i18n'
import {cliNames, detectedCLI, modelsFor, useBotMachine} from './machineBot'
import {AgentCards, OpenNote, TaskCards} from './PersonalCards'
import {hostLabel} from './shell/MachineBar'
import {DropdownMenu} from './ui/dropdown-menu'

export function skillProblem(error: string) {
  if (error === '未找到该技能，请刷新技能列表' || error === '所选技能已不可用，请重新选择') return tr('这个技能已不可用，请重新选择。')
  if (error === '技能名称有重复，请用技能 ID 指定') return tr('有同名技能，请从列表选择。')
  if (error === '请补充要交给技能处理的内容') return tr('请补充要交给技能处理的内容。')
  return undefined
}

// Persisted turns can predate CLI detection. Only translate known service errors.
function botProblem(error: string) {
  const missing = /^Herdr 智能体不可用 · herdr:(codex|claude|gemini|agy)$/.exec(error)
  if (missing) {
    const provider = missing[1] as Engine['provider']
    return {provider, text: tr('这台机器未检测到 {0} CLI。请切换机器，或安装并登录后再发。', cliNames[provider])}
  }
  switch (error) {
    case 'cannot start agent on selected machine':
      return {text: tr('无法启动命令行工具。请检查目标机器上的安装和执行权限，或切换机器。')}
    case '目标机器上的 CLI 未登录':
      return {text: tr('发送失败。请在目标机器上登录所选命令行工具后重试。')}
    case 'Herdr 智能体执行失败':
    case 'agent failed on selected machine, check its login and model':
      return {text: tr('智能体运行失败。请检查目标机器上的登录状态和模型 ID。')}
    case 'invalid model':
      return {text: tr('模型 ID 无效。请检查拼写，或留空使用默认模型。')}
    case '未检测到 Herdr (hc)':
      return {text: tr('未检测到 Herdr。请检查服务端的 wuwei-hostd 或切换机器。')}
    case 'hostd disconnected':
      return {text: tr('与目标机器的连接已断开。请等它重新上线，或切换机器。')}
    case '请升级目标机器的 wuwei-hostd 后使用 Personal Bot':
      return {text: tr('此版本不支持 Personal Bot。请升级这台机器的 wuwei-hostd，或切换机器。')}
  }
  return undefined
}

function replyProblem(error: string) {
  switch (error) {
    case 'Herdr 请求超时':
    case 'bot timed out':
    case 'context deadline exceeded':
      return tr('请求超时。请先核对执行结果，再缩小任务范围重试。')
    case 'Herdr 输出超出限制，请缩小跟进范围':
    case 'agent reply too large':
      return tr('回复过长。请缩小范围，或让智能体只返回摘要。')
    case 'Herdr 智能体未返回内容':
    case '目标机器上的智能体没有返回内容':
      return tr('智能体没有返回内容。请先核对任务是否已完成，再决定是否重试。')
  }
  return undefined
}

export function BotRecovery({info, last, openModels, checking, check}: {
  info: PersonalConfigResponse; last?: PersonalChatMessage; openModels: () => void; checking: boolean; check: () => void
}) {
  const {host, hosts, select} = useBotMachine()
  const {provider} = modelsFor(info.config, host.id).bot
  const upgrade = host.device?.bot_upgrade_required
  const detected = detectedCLI(host, info, provider)
  const issue = last?.status === 'error' && last.error ? botProblem(last.error) : undefined
  const failed = issue && (issue.provider ?? last?.bot_engine?.provider ?? provider) === provider
  if (!upgrade && detected !== false && (!failed || (issue.provider && detected))) return null
  const choices = hosts.filter(h => h.online && h.id !== host.id).map(h => {
    if (h.device?.bot_upgrade_required) return {label: hostLabel(h) + ' · ' + tr('需升级 hostd'), disabled: true, run: () => {}}
    const cli = modelsFor(info.config, h.id).bot.provider
    const found = detectedCLI(h, info, cli)
    const label = [hostLabel(h), cliNames[cli], found === false ? tr('未检测到') : found ? tr('已安装') : ''].filter(Boolean).join(' · ')
    return {label, run: () => select(h.id)}
  })
  return <div className="bot-recovery">
    <style href="wuwei-bot-recovery" precedence="default">{recoveryStyles}</style>
    {upgrade ? <span role="status">
      <code className="ui-meta">{hostLabel(host)}</code> · {tr('此版本不支持 Personal Bot。请升级这台机器的 wuwei-hostd，或切换机器。')}
    </span> : detected === false && <span role="status">
      <code className="ui-meta">{hostLabel(host)}</code> · {failed && issue.provider
        ? tr('已安装 {0}？请检查服务的 PATH。', cliNames[provider])
        : tr('未检测到 {0} CLI。请安装并登录，或检查服务的 PATH。', cliNames[provider])}
    </span>}
    {!!choices.length && <DropdownMenu label={tr('切换机器')} actions={choices} note={tr('切换后需手动发送消息。')}
      button={{children: tr('切换机器')}} />}
    {!upgrade && <button type="button" onClick={openModels}>{tr('更换 CLI')}</button>}
    {host.id === 'local' && detected === false &&
      <button type="button" disabled={checking} onClick={check}>{checking ? tr('检测中…') : tr('重新检测')}</button>}
  </div>
}

const recoveryStyles = `
.bot-recovery{display:flex;align-items:center;flex-wrap:wrap;gap:0 6px;margin-bottom:8px;color:var(--aui-nav);font:var(--aui-text-sm)/1.6 var(--aui-font)}
.bot-recovery>span{padding-inline:6px;overflow-wrap:anywhere}
.bot-recovery>button{min-height:34px;padding:0 6px;font:inherit;color:var(--aui-ink);background:none;border:0;border-radius:var(--aui-radius)}
.bot-recovery>button:enabled:hover{background:var(--aui-row-hover)}
.bot-recovery>button:focus-visible{outline:2px solid var(--aui-muted);outline-offset:-2px}
@media(pointer:coarse){.bot-recovery>button{min-height:40px}}
`

export function PersonalProblem({error, message}: {error: string; message: string}) {
  const [inspect, setInspect] = useState(false)
  const id = useId()
  return <div className="personal-problem">
    <span role="alert">{skillProblem(error) ?? botProblem(error)?.text ?? replyProblem(error) ?? message}</span>
    <button type="button" aria-expanded={inspect} aria-controls={id} onClick={() => setInspect(!inspect)}>
      {inspect ? tr('收起详情') : tr('查看详情')}
    </button>
    <pre id={id} hidden={!inspect}>{inspect && error}</pre>
  </div>
}

// A host snapshot stores at most 12 rows. Keep its original count, including for older turns.
export function workspaceResult(message: PersonalChatMessage) {
  if (!message.agents?.length) return
  const [headline, ...rest] = message.content.split('\n')
  const count = /^(?:\*\*.*?\*\* · )?(?:Herdr 有|找到)\s*(\d+) 个会话/.exec(headline)
  if (!count) return
  const active = /(\d+) 个工作中/.exec(headline)
  const detail = [headline.includes('部分机器状态不可用') && '部分机器状态不可用', ...rest].filter(Boolean).join('\n')
  return {total: Number(count[1]), active: active ? Number(active[1]) : undefined, detail}
}

// Only surface things the reader may want to act on or verify. A skill
// selection alone produces no UI, and provider-supplied reasons stay private.
export function PersonalActivity({message, live = false, actions}: {message: PersonalChatMessage; live?: boolean; actions?: ReactNode}) {
  const open = useContext(OpenNote)
  const sources = message.sources ?? []
  const tasks = message.tasks ?? []
  const agents = message.agents ?? []
  const draft = !message.drafts?.length && message.triggered_skills?.find(s => s.draft_path)?.draft_path
  const incomplete = message.lookup_status === 'limited'
  const notice = message.lookup_status === 'disabled' ? tr('这次没查笔记和记忆。')
    : message.lookup_status === 'empty' ? tr('未找到相关记录。')
    : incomplete ? tr('这次只查到部分资料，可能有遗漏。') : null
  if (!message.error && !notice && !sources.length && !draft && !tasks.length && !agents.length) return null
  return <div className="personal-evidence">
    {!!tasks.length && <TaskCards tasks={tasks} />}
    {!!agents.length && <AgentCards agents={agents} refresh={live} actions={actions} {...workspaceResult(message)} />}
    {message.error && <PersonalProblem error={message.error} message={message.status === 'error'
      ? tr('这次没能回复。请查看详情，核对执行结果后再试。') : tr('草稿没存下来，回复还在。')}/>}
    {notice && <p>{notice}</p>}
    {(!!sources.length || draft) && <details className="personal-activity">
      <summary>{draft ? tr('已生成记忆草稿') : tr('查看来源（{0}）', sources.length)}</summary>
      {draft && <p>{tr('发送「查看待处理草稿」可在对话中确认。')} <code>{draft}</code></p>}
      {sources.map(s => <p key={s.kind + '/' + s.path}>{s.kind === 'memory' ? tr('长期记忆') : tr('知识库')} · {s.kind === 'vault' && open
        ? <button type="button" className="personal-link" title={tr('打开 {0}', s.path)} onClick={() => open(s.path)}><code>{s.path}</code></button>
        : <code>{s.path}</code>}</p>)}
    </details>}
  </div>
}
