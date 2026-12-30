import {selectedModel} from './agentModels.ts'
import {tr} from './i18n.ts'
import {approvalArgs, approvalProvider, type SessionApproval} from './sessionApproval.ts'
import type {Annotation} from './mygo'
import type {HerdrTerminal, PersonalExecution} from './api'

export const launchers = {shell: 'Shell', codex: 'Codex', claude: 'Claude'}
export type Launcher = keyof typeof launchers
export interface LaunchProfile { machine: string; cwd: string; command: Launcher; yolo?: boolean; repository?: string }
export const localShell: LaunchProfile = {machine: '', cwd: '', command: 'shell'}

export function readProfile(raw?: LaunchProfile): LaunchProfile | undefined {
  if (!raw || typeof raw.machine !== 'string' || typeof raw.cwd !== 'string' ||
      typeof raw.command !== 'string' || !Object.hasOwn(launchers, raw.command)) return
  const repository = typeof raw.repository === 'string' ? raw.repository.trim() : ''
  return {machine: raw.machine.trim(), cwd: raw.cwd.trim(), command: raw.command, ...(raw.yolo === true && {yolo: true}), ...(repository && {repository})}
}

// 只给明确选择的 CLI 传独立参数，不改写 Shell 或用户输入的命令行。
export function yoloArgs(profile: LaunchProfile | undefined, machine: string, command: string) {
  if (profile?.yolo !== true || profile.machine !== machine) return
  if (command === 'codex') return ['--dangerously-bypass-approvals-and-sandbox']
  if (command === 'claude') return ['--dangerously-skip-permissions']
  return undefined
}

// 模型按知识库和实际启动的 CLI 选择，Shell 和自定义命令不附加参数。
export function launchArgs(root: string, profile: LaunchProfile | undefined, machine: string, command: string,
  approval: SessionApproval = 'default') {
  const provider = approvalProvider(command)
  if (!provider) return
  // An explicit session mode replaces any legacy profile bypass, never combine the two.
  const flags = approval === 'default' ? yoloArgs(profile, machine, command) : approvalArgs(provider, approval)
  if (command !== 'codex' && command !== 'claude') return flags
  const model = selectedModel(root, 'herdr:' + command)
  return model ? [...(flags || []), '--model', model] : flags
}

export function launchRequest(root: string, profile = localShell, command = profile.command) {
  const args = launchArgs(root, profile, profile.machine, command)
  return {vault_root: root, machine: profile.machine || undefined, cwd: profile.cwd || profile.repository || undefined,
    command: command === 'shell' ? undefined : command, ...(args && {args})}
}

// Retry a dropped connection, never a new process or a rejected authorization.
export function terminalRetryDelay(message: string, failures: number) {
  if (/permission denied|unauthorized|forbidden|\b(?:401|403)\b|认证失败|权限不足|会话已结束|generation mismatch/i.test(message)) return
  return [2, 4, 8, 16, 30][failures]
}

export function liveTerminal(terms: HerdrTerminal[], group: string, card: {terminal: string; machine: string}) {
  return terms.find(t => t.address === card.terminal && (t.machine || '') === card.machine &&
    t.state !== 'finished' && (!t.group_id || t.group_id === group))
}

export type ResumeAgent = 'codex' | 'claude'

export function resumeAgent(program: string): ResumeAgent | undefined {
  const name = program.split(/[\\/]/).pop()?.toLowerCase().replace(/\.(exe|cmd)$/, '')
  return name === 'codex' || name === 'claude' ? name : undefined
}

// 保持 CLI 自己的会话选择和授权行为，不猜测最近一条记录，也不重放启动参数。
export function resumeArgs(agent: ResumeAgent, session = '') {
  const id = session.trim()
  if (id && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return
  const flag = agent === 'codex' ? 'resume' : '--resume'
  return id ? [flag, id] : [flag]
}

const shellProgram = /^(shell|pwsh|powershell|cmd|bash|zsh|sh|fish|nu|nushell)$/
const agentPrograms: Record<string, string> = {
  codex:'Codex', claude:'Claude', 'claude-code':'Claude Code', agy:'Antigravity', gemini:'Gemini',
  cursor:'Cursor', 'cursor-agent':'Cursor', aider:'Aider', opencode:'OpenCode', copilot:'Copilot',
}
function programName(value = '') {
  const name = value.trim().toLowerCase().split(/[\\/]/).at(-1) || ''
  return name.replace(/^(?:herdr:|-)/, '').replace(/\.(exe|cmd|bat)$/, '')
}

// A title or lifecycle event can just describe the last command in a shell.
export function terminalAgent(t: HerdrTerminal, execution?: PersonalExecution) {
  for (const value of [execution?.agent.provider, t.program, t.agent]) {
    const provider = programName(value)
    if (Object.hasOwn(agentPrograms, provider)) return {provider, name:agentPrograms[provider]}
  }
  return undefined
}

export function isShellSession(t: HerdrTerminal, execution?: PersonalExecution) {
  const prompts = ['blocked', 'permission', 'question', 'waiting', 'attention', 'auth', 'needs_login']
  if (prompts.includes(t.status || '') || prompts.includes(execution?.agent.state || '')) return false
  const agent = programName(t.agent)
  const program = programName(t.program)
  const provider = programName(execution?.agent.provider)
  if (terminalAgent(t, execution)) return false
  if (agent && agent !== 'terminal') return shellProgram.test(agent)
  if (shellProgram.test(program) || shellProgram.test(provider)) return true
  // Older hosts sometimes identify only the turn or report Agent events.
  const state = execution?.agent.state || t.status || ''
  return !['working','running'].includes(state) &&
    !t.turn && !execution?.turn && !execution?.replies?.length && !execution?.tools?.length &&
    !execution?.events.some(e => e.kind === 'tool' || e.kind === 'permission')
}

export function preferredTerminal(terms: HerdrTerminal[], profile?: LaunchProfile, command = profile?.command || 'shell') {
  return terms.find(t => {
    const cwd = profile?.cwd || profile?.repository
    if (profile && ((t.machine || '') !== profile.machine || (cwd && t.cwd !== cwd))) return false
    const program = (t.agent || t.program || '').toLowerCase().replace(/\.exe$/, '')
    return command === 'shell' ? !program || shellProgram.test(program) : program === command
  })
}

const priority = ['blocked', 'error', 'working', 'done'] as const
type Activity = typeof priority[number]

// 每个工作组只展示最需要处理的状态，空闲 Shell 不代表任务已经完成。
export function groupActivity(terms: HerdrTerminal[]) {
  const result = new Map<string, Activity>()
  for (const term of terms) {
    const id = term.group_id
    if (!id) continue
    const status = term.status === 'running' ? 'working' : term.status
    const next = priority.find(s => s === status)
    const prev = result.get(id)
    if (next && (!prev || priority.indexOf(next) < priority.indexOf(prev))) result.set(id, next)
  }
  return result
}

export type TerminalSelection = Pick<Annotation, 'quote' | 'page' | 'lines' | 'line'>

// 终端会解释换行和控制字符。引用只作为单行草稿粘贴，保留提交动作给用户。
export function terminalQuote(path: string, selection?: TerminalSelection) {
  const compact = (text: string) => text.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  const source = '[[' + path.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ') + ']]'
  if (!selection) return source
  const {page, lines, line} = selection
  // PDF 每五项记录一行的页码与矩形，末行可能已跨页。
  const end = lines?.at(-5)
  let position = ''
  if (page) position = end && end > page ? tr('第 {0}–{1} 页', page, end) : tr('第 {0} 页', page)
  else if (line) position = tr('段落起始行 {0}', line)
  const quote = compact(selection.quote)
  return [source, position, quote && '“' + quote + '”'].filter(Boolean).join(' ')
}
