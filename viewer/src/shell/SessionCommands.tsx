import {tr} from '../i18n'

export interface CliCommandEntry {
  id: string
  token: string
  insert: string
  description: string
  kind: 'command' | 'skill'
}

export interface CliTrigger {
  mode: 'slash' | 'skill'
  query: string
  replaceFrom: number
}

type CommandDesc = Parameters<typeof tr>[0]

const PROVIDER_COMMANDS: Record<string, {token: string; desc: CommandDesc}[]> = {
  codex: [
    {token: '/compact', desc: '压缩上下文'},
    {token: '/diff', desc: '查看 Git 改动'},
    {token: '/status', desc: '查看会话状态'},
    {token: '/model', desc: '切换当前模型'},
    {token: '/review', desc: '审查当前改动'},
    {token: '/mcp', desc: '查看 MCP 工具'},
    {token: '/skills', desc: '列出可用 Skill'},
    {token: '/new', desc: '开始新对话'},
    {token: '/clear', desc: '清空当前上下文'},
  ],
  claude: [
    {token: '/compact', desc: '压缩上下文'},
    {token: '/clear', desc: '清空当前上下文'},
    {token: '/status', desc: '查看会话状态'},
    {token: '/model', desc: '切换当前模型'},
    {token: '/review', desc: '审查当前改动'},
    {token: '/cost', desc: '查看用量'},
    {token: '/mcp', desc: '查看 MCP 工具'},
    {token: '/memory', desc: '查看记忆'},
  ],
  agy: [
    {token: '/compact', desc: '压缩上下文'},
    {token: '/plan', desc: '先规划再执行'},
    {token: '/grill-me', desc: '问答确认方案'},
    {token: '/goal', desc: '长程自动推进'},
    {token: '/learn', desc: '沉淀行为规则'},
    {token: '/boost', desc: '深度分析与核验'},
    {token: '/schedule', desc: '设置定时任务'},
  ],
}

const FALLBACK_COMMANDS: {token: string; desc: CommandDesc}[] = [
  {token: '/compact', desc: '压缩上下文'},
  {token: '/status', desc: '查看会话状态'},
  {token: '/model', desc: '切换当前模型'},
  {token: '/clear', desc: '清空当前上下文'},
]

export function normalizeCliProvider(provider?: string): 'codex' | 'claude' | 'agy' | '' {
  const value = (provider || '').trim().toLowerCase()
  if (value.includes('codex')) return 'codex'
  if (value.includes('claude')) return 'claude'
  if (value.includes('agy')) return 'agy'
  return ''
}

export function detectCliTrigger(input: string): CliTrigger | null {
  const slash = input.match(/^\/([^\s]*)$/)
  if (slash) return {mode: 'slash', query: slash[1].toLowerCase(), replaceFrom: 0}
  const skill = input.match(/(^|\s)\$([^\s]*)$/)
  if (skill && skill.index != null) {
    const start = skill.index + skill[1].length
    return {mode: 'skill', query: skill[2].toLowerCase(), replaceFrom: start}
  }
  return null
}

export function skillTokenForProvider(provider: string, skill: string) {
  return normalizeCliProvider(provider) === 'codex' ? '$' + skill : '/' + skill
}

export function buildCliCommandEntries(
  provider: string,
  skills: string[],
  mode: 'slash' | 'skill',
  query: string,
): CliCommandEntry[] {
  const normProvider = normalizeCliProvider(provider)
  const needle = query.trim().toLowerCase()
  const items: CliCommandEntry[] = []
  if (mode === 'slash') {
    const commands = (normProvider ? PROVIDER_COMMANDS[normProvider] : undefined) ?? FALLBACK_COMMANDS
    for (const cmd of commands) {
      const desc = tr(cmd.desc)
      if (!needle || cmd.token.toLowerCase().includes(needle) || desc.toLowerCase().includes(needle)) {
        items.push({
          id: 'cmd:' + cmd.token,
          token: cmd.token,
          insert: cmd.token + ' ',
          description: desc,
          kind: 'command',
        })
      }
    }
  }
  for (const name of skills) {
    const token = skillTokenForProvider(normProvider, name)
    if (!needle || name.toLowerCase().includes(needle) || token.toLowerCase().includes(needle)) {
      items.push({
        id: 'skill:' + name,
        token,
        insert: token + ' ',
        description: 'Skill',
        kind: 'skill',
      })
    }
  }
  return items
}

export function applyCliCommand(input: string, entry: CliCommandEntry, trigger: CliTrigger | null) {
  if (trigger) {
    return input.slice(0, trigger.replaceFrom) + entry.insert
  }
  if (!input.trim()) return entry.insert
  return input.endsWith(' ') ? input + entry.insert : input + ' ' + entry.insert
}

export function SessionCommandMenu({
  items,
  selectedIndex,
  mode,
  loading,
  onHover,
  onSelect,
}: {
  items: CliCommandEntry[]
  selectedIndex: number
  mode: 'slash' | 'skill'
  loading?: boolean
  onHover: (index: number) => void
  onSelect: (entry: CliCommandEntry) => void
}) {
  return <div className="si-cmd-menu" role="listbox" aria-label={mode === 'skill' ? tr('可用 Skill') : tr('常用指令')}>
    <style href="wuwei-session-commands" precedence="default">{styles}</style>
    {items.length ? items.map((entry, idx) => (
      <button
        key={entry.id}
        type="button"
        role="option"
        aria-selected={idx === selectedIndex}
        onMouseEnter={() => onHover(idx)}
        onMouseDown={e => { e.preventDefault(); onSelect(entry) }}
      >
        <code className="ui-meta">{entry.token}</code>
        <span>{entry.description}</span>
      </button>
    )) : <p className="si-cmd-empty">{loading ? tr('正在读取 Skill…') : mode === 'skill' ? tr('当前机器暂无可用 Skill') : tr('没有匹配的指令')}</p>}
  </div>
}

const styles = `
.si-cmd-menu { position:absolute; z-index:8; inset-inline:0; bottom:calc(100% + 6px); max-width:440px; max-height:min(260px,36dvh); overflow:auto; overscroll-behavior:contain; padding:4px; border-radius:var(--aui-radius-lg); background:var(--aui-panel); outline:1px solid var(--aui-border-strong); box-shadow:var(--aui-shadow-popover) }
.si-cmd-menu > button { width:100%; height:32px; padding:0 10px; display:flex; align-items:center; justify-content:space-between; gap:12px; border-radius:var(--aui-radius); text-align:left; font-size:var(--aui-text-sm); color:var(--aui-ink) }
.si-cmd-menu > button[aria-selected=true],.si-cmd-menu > button:hover { background:var(--aui-row-hover) }
.si-cmd-menu > button > code { color:var(--aui-ink); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:56% }
.si-cmd-menu > button > span { color:var(--aui-muted); font-size:var(--aui-text-xs); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.si-cmd-empty { margin:0; padding:8px 10px; font-size:var(--aui-text-xs); color:var(--aui-muted) }
`
