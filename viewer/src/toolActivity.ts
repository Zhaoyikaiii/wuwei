import {tr} from './i18n.ts'

// Work only from the existing redacted preview. Never run a shell or evaluate
// JavaScript from a transcript. A label describes the operation, not its result.
function fileName(path: string) {
  return path.split(/[/\\]/).at(-1)?.slice(0, 64)
}

function shellStep(words: string[]) {
  const [bin, sub] = words
  const files = words.slice(1).filter(w => !w.startsWith('-') && /^[\w./@-]+\.[\w-]+$/.test(w)).map(fileName)
  if (bin === 'git') {
    if (sub === 'status') return tr('检查 Git 工作区状态')
    if (sub === 'diff') return tr('查看代码差异')
    if (sub === 'log') return tr('查看提交历史')
  }
  if (['cat', 'head', 'tail', 'less', 'wc'].includes(bin) || (bin === 'sed' && sub === '-n')) {
    return files.length ? tr('读取 {0}', files.slice(0, 2).join(', ')) : tr('读取文件内容')
  }
  if (['rg', 'grep', 'git'].includes(bin) && (bin !== 'git' || sub === 'grep')) {
    if (words.includes('--files')) return tr('查找文件')
    const query = words.slice(bin === 'git' ? 2 : 1).find(w => !w.startsWith('-') && !/^\d+$/.test(w))
    const first = query?.split('|', 1)[0]
    if (!first || !/^[\p{L}\p{N}_. :/-]{1,56}$/u.test(first)) return tr('搜索文件内容')
    return first === query ? tr('搜索「{0}」', first) : tr('搜索「{0}」等内容', first)
  }
  if (bin === 'ls' || bin === 'find') return tr('查看目录内容')
  if (bin === 'ssh') {
    // Skip option values so a key path or connection option never becomes the host.
    let i = 1
    while (words[i]?.startsWith('-')) i += /^-[oipFlJ]$/.test(words[i]) ? 2 : 1
    const host = words[i]?.split('@').at(-1)
    const action = /\bsystemctl\s+(?:--user\s+)?(?:status|show|list-units)\b/.test(words.slice(i + 1).join(' '))
      ? tr('检查远程服务状态') : tr('执行远程命令')
    return host && /^[\w.-]{1,64}$/.test(host) ? action + ' · ' + host : action
  }
  if (bin === 'go' && sub === 'test') return tr('运行 Go 测试')
  if (bin === 'cargo' && sub === 'test') return tr('运行 Rust 测试')
  if (['npm', 'pnpm', 'yarn', 'vitest', 'npx', 'node', 'make'].includes(bin)) {
    if (words.includes('test:browser')) return tr('运行浏览器测试')
    if (words.some(w => /^(?:test|vitest|--test)$/.test(w))) return tr('运行自动化测试')
    if (words.some(w => /^(?:lint|eslint|stylelint|ui-slop-lint|.*\/ui-slop-lint\.mjs)$/.test(w))) return tr('检查代码规范')
    if (words.includes('build')) return tr('构建项目')
  }
  if (bin === 'tsc' || bin.endsWith('/tsc')) return tr('检查 TypeScript 类型')
  if (['node', 'python', 'python3'].includes(bin)) return tr('运行 {0} 脚本', bin === 'node' ? 'Node.js' : 'Python')
  if (bin === 'ps' || bin === 'systemctl' && sub === 'status') return tr('检查进程状态')
  return ''
}

function shellActivity(text: string) {
  // Keep quoted search patterns intact. Stop before a heredoc body.
  const tokens = text.split(/<<|\n/, 1)[0].match(/"[^"]*"|'[^']*'|[^\s;&|"']+|&&|\|\||[;|]/g) ?? []
  const steps = new Set<string>()
  let words: string[] = []
  for (const token of [...tokens, ';']) {
    if (![';', '&&', '||', '|'].includes(token)) {
      words.push(token.replace(/^(['"])(.*)\1$/, '$2'))
      continue
    }
    while (/^[A-Za-z_]\w*=/.test(words[0])) words.shift()
    const step = words.length && shellStep(words)
    if (step) steps.add(step)
    if (steps.size === 2) break
    words = []
  }
  return [...steps].join(' · ')
}

export function executionLabel(name: string, input: string, description?: string) {
  if (description && description !== '•••') return description.trim().split('\n', 1)[0].slice(0, 140)
  const text = input.trim().slice(0, 8192)
  if (!text || text === '•••') return ''
  if (name !== 'exec') return shellActivity(text)
  // Codex can wrap a command in a literal tool call, or in a stored shell helper.
  const literal = /(?:\bexec_command\(\s*\{\s*["']?cmd["']?\s*:|\beval\(load\(["']shell["']\)\)\()\s*(["'`])([\s\S]*)/.exec(text)
  if (literal) return shellActivity(literal[2].split(literal[1], 1)[0]) || tr('运行终端命令')
  if (/\btools\.apply_patch\(/.test(text)) {
    const file = /\*\*\* (?:Update|Add|Delete) File: ([\w./-]+)/.exec(text)?.[1]
    return file ? tr('修改 {0}', fileName(file)) : tr('应用代码补丁')
  }
  if (/\btools\.web__run\(/.test(text)) {
    const domains = new Set(Array.from(text.matchAll(/https?:\/\/(?:www\.)?([\w.-]+)(?:[/?'"]|$)/g), m => m[1]))
    if (domains.size) return tr('查阅网页') + ' · ' + [...domains].slice(0, 2).join(', ')
    return /search_query/.test(text) ? tr('搜索网页') : tr('查阅网页')
  }
  if (/\btools\.view_image\(/.test(text)) return tr('查看图片')
  if (/^store\(/.test(text)) return tr('准备脚本')
  const tool = /\btools\.([\w]+)\(/.exec(text)
  if (tool) return tr('调用 {0}', tool[1].split('__').at(-1))
  return shellActivity(text) || tr('运行 JavaScript 脚本')
}
