export type HandoffMode = 'continue' | 'clean_retry'

export interface HandoffInput {
  mode: HandoffMode
  sourceName: string
  sourceProvider: string
  sourceModel?: string
  targetProvider: string
  targetModel?: string
  taskPath?: string
  groupName?: string
  cwd?: string
  baseRef?: string
  mustKeep?: string
  failureDelta?: string
}

export interface AttemptLedgerInput {
  attempt: string
  stage?: string
  provider: string
  model?: string
  target: string
  mode: HandoffMode
  verdict?: 'pass' | 'rework' | 'switch' | 'pending'
  note?: string
}

function cleanLine(value?: string) {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function escapeCell(value: string) {
  return value.replace(/\|/g, '\\|')
}

export function nextAttemptTag(currentTurn?: number) {
  const n = typeof currentTurn === 'number' && Number.isFinite(currentTurn) && currentTurn > 0
    ? Math.floor(currentTurn) + 1
    : 1
  return `R${n}`
}

export function buildHandoffPrompt(input: HandoffInput): string {
  const sourceEngine = [cleanLine(input.sourceProvider), cleanLine(input.sourceModel)].filter(Boolean).join(' / ')
  const targetEngine = [cleanLine(input.targetProvider), cleanLine(input.targetModel)].filter(Boolean).join(' / ')
  const lines: string[] = [
    input.mode === 'clean_retry'
      ? '请从干净基线重新开始本次任务，不要沿用上一模型留下的中间修改。'
      : '请从当前工作区继续推进任务，保持已完成部分与既有约束。',
    input.mode === 'clean_retry'
      ? '- 交接模式：基线重跑 (clean_retry)'
      : '- 交接模式：接力跟进 (continue)',
  ]
  if (input.mode === 'clean_retry') {
    lines.push(`- 基准位置：${cleanLine(input.baseRef) || 'HEAD'}`)
  }
  const source = cleanLine(input.sourceName)
  if (source || sourceEngine) {
    lines.push(`- 来源会话：${source || 'Agent'}${sourceEngine ? ` (${sourceEngine})` : ''}`)
  }
  if (targetEngine) lines.push(`- 接手模型：${targetEngine}`)
  const taskPath = cleanLine(input.taskPath)
  if (taskPath) lines.push(`- 任务记录：${taskPath}`)
  const groupName = cleanLine(input.groupName)
  if (groupName) lines.push(`- 工作区：${groupName}`)
  const cwd = cleanLine(input.cwd)
  if (cwd) lines.push(`- 工作目录：${cwd}`)
  const mustKeep = input.mustKeep?.trim()
  if (mustKeep) lines.push(`- 必须保留：${mustKeep}`)
  const delta = input.failureDelta?.trim()
  if (delta) {
    lines.push(input.mode === 'clean_retry' ? `- 上轮问题与本轮要求：${delta}` : `- 本轮差距与要求：${delta}`)
  }
  lines.push('完成后请执行全部验证检查，并汇报改动范围与检查结果。')
  return lines.join('\n')
}

export function formatAttemptRow(input: AttemptLedgerInput): string {
  const attempt = escapeCell(cleanLine(input.attempt) || 'R1')
  const model = escapeCell([cleanLine(input.provider), cleanLine(input.model)].filter(Boolean).join(' / ') || 'default')
  const target = escapeCell(cleanLine(input.target) || 'workspace')
  const verdict = input.verdict ?? 'pending'
  const note = escapeCell(cleanLine(input.note) || '—')
  return `| ${attempt} | ${model} | ${target} | ${input.mode} | ${verdict} | ${note} |`
}

function splitTableCells(line: string) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function formatAttemptRowForHeader(headerLine: string, input: AttemptLedgerInput): string {
  const headers = splitTableCells(headerLine)
  if (headers.length === 7 && headers.some(h => /阶段|stage/i.test(h))) {
    const attempt = escapeCell(cleanLine(input.attempt) || 'R1')
    const stage = escapeCell(cleanLine(input.stage) || '迭代跟进')
    const model = escapeCell([cleanLine(input.provider), cleanLine(input.model)].filter(Boolean).join(' / ') || 'default')
    const target = escapeCell(cleanLine(input.target) || 'workspace')
    const verdict = input.verdict ?? 'pending'
    const note = escapeCell(cleanLine(input.note) || '—')
    return `| \`${attempt}\` | ${stage} | ${model} | ${target} | \`${input.mode}\` | ${verdict} | ${note} |`
  }
  const base = splitTableCells(formatAttemptRow(input))
  if (headers.length > 0 && headers.length !== base.length) {
    const sized = headers.length > base.length
      ? [...base, ...Array<string>(headers.length - base.length).fill('—')]
      : base.slice(0, headers.length)
    return `| ${sized.join(' | ')} |`
  }
  return formatAttemptRow(input)
}

export function insertAttemptLedgerRow(markdown: string, input: AttemptLedgerInput): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const hadTrailingNewline = markdown.endsWith('\n')
  const lines = markdown.length ? markdown.split(/\r?\n/) : []
  if (hadTrailingNewline && lines.at(-1) === '') lines.pop()

  const headingIndex = lines.findIndex(line => /^##\s+.*(?:轮次账本|Attempts)/i.test(line))
  if (headingIndex === -1) {
    const row = formatAttemptRow(input)
    const appended = [
      ...lines,
      ...(lines.length && lines.at(-1) !== '' ? [''] : []),
      '## 模型迭代轮次账本（Attempts）',
      '',
      '| 轮次 | 模型 | 基线 / 目标 | 切换方式 | 判定 | 说明 |',
      '| --- | --- | --- | --- | --- | --- |',
      row,
    ]
    return appended.join(eol) + eol
  }

  let sectionEnd = lines.length
  for (let i = headingIndex + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      sectionEnd = i
      break
    }
  }

  let tableStart = -1
  let tableEnd = -1
  for (let i = headingIndex + 1; i < sectionEnd; i++) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('|')) {
      if (tableStart === -1) tableStart = i
      tableEnd = i
    } else if (tableStart !== -1 && trimmed !== '') {
      break
    }
  }

  if (tableStart !== -1 && tableEnd >= tableStart) {
    const row = formatAttemptRowForHeader(lines[tableStart], input)
    for (let i = tableStart; i <= tableEnd; i++) {
      if (lines[i].trim() === row.trim()) return markdown
    }
    lines.splice(tableEnd + 1, 0, row)
  } else {
    const row = formatAttemptRow(input)
    const block = [
      '',
      '| 轮次 | 模型 | 基线 / 目标 | 切换方式 | 判定 | 说明 |',
      '| --- | --- | --- | --- | --- | --- |',
      row,
    ]
    lines.splice(headingIndex + 1, 0, ...block)
  }

  return lines.join(eol) + (hadTrailingNewline ? eol : '')
}

export function rankPeerSessions<
  T extends {terminal: {address: string; machine?: string; cwd?: string; group_id?: string}},
>(current: T, rows: readonly T[], keyOf: (row: T) => string): T[] {
  const currentKey = keyOf(current)
  const sameCwd: T[] = []
  const sameGroup: T[] = []
  const other: T[] = []
  for (const row of rows) {
    if (keyOf(row) === currentKey) continue
    if (current.terminal.cwd && row.terminal.cwd === current.terminal.cwd) {
      sameCwd.push(row)
    } else if (current.terminal.group_id && row.terminal.group_id === current.terminal.group_id) {
      sameGroup.push(row)
    } else {
      other.push(row)
    }
  }
  return [...sameCwd, ...sameGroup, ...other]
}
