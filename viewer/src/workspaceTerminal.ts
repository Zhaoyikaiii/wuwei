import type {HerdrTerminal} from './api'

export const launchers = {shell: 'Shell', codex: 'Codex', claude: 'Claude'}
export type Launcher = keyof typeof launchers
export interface LaunchProfile { machine: string; cwd: string; command: Launcher; yolo?: boolean }
export const localShell: LaunchProfile = {machine: '', cwd: '', command: 'shell'}

export function readProfile(raw?: LaunchProfile): LaunchProfile | undefined {
  if (!raw || typeof raw.machine !== 'string' || typeof raw.cwd !== 'string' ||
      typeof raw.command !== 'string' || !Object.hasOwn(launchers, raw.command)) return
  return {machine: raw.machine.trim(), cwd: raw.cwd.trim(), command: raw.command, ...(raw.yolo === true && {yolo: true})}
}

// 只给明确选择的 CLI 传独立参数，不改写 Shell 或用户输入的命令行。
export function yoloArgs(profile: LaunchProfile | undefined, machine: string, command: string) {
  if (profile?.yolo !== true || profile.machine !== machine) return
  if (command === 'codex') return ['--dangerously-bypass-approvals-and-sandbox']
  if (command === 'claude') return ['--dangerously-skip-permissions']
  return undefined
}

export function launchRequest(root: string, profile = localShell, command = profile.command) {
  const args = yoloArgs(profile, profile.machine, command)
  return {vault_root: root, machine: profile.machine || undefined, cwd: profile.cwd || undefined,
    command: command === 'shell' ? undefined : command, ...(args && {args})}
}

export function preferredTerminal(terms: HerdrTerminal[], profile?: LaunchProfile, command = profile?.command || 'shell') {
  return terms.find(t => {
    if (profile && ((t.machine || '') !== profile.machine || (profile.cwd && t.cwd !== profile.cwd))) return false
    const program = (t.agent || t.program || '').toLowerCase().replace(/\.exe$/, '')
    return command === 'shell' ? !program || /^(shell|pwsh|powershell|cmd|bash|zsh|sh|fish|nu|nushell)$/.test(program) : program === command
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

// 终端会解释换行和控制字符。引用只作为单行草稿粘贴，保留提交动作给用户。
export function terminalQuote(path: string, selection = '') {
  const compact = (text: string) => text.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  const quote = compact(selection)
  return '[[' + compact(path) + ']]' + (quote ? ' “' + quote + '”' : '')
}
