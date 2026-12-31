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
  progressSummary?: string
}

export const HANDOFF_SUMMARY_REQUEST = [
  '请用简洁要点总结当前任务进度，供下一个 Agent 接手：',
  '1. 任务目标、必须保留的约束、未完成事项与下一步；',
  '2. 已完成的改动与关键文件；',
  '3. 验证结果、尚未验证的检查与已知风险。',
  '仅输出交接摘要，限 800 字以内。用相对路径，不列长链接或日志。不要修改文件。',
].join('\n')

export function truncatedSummary(text: string) {
  return /<truncated \d+ bytes?>/i.test(text)
}

export function latestAssistantOutput(exec?: {
  messages?: readonly {at: number; role: string; text: string}[]
  replies?: readonly {at: number; text: string}[]
}): {at: number; text: string} | undefined {
  let best: {at: number; text: string} | undefined
  for (const m of exec?.messages ?? []) {
    if (m.role !== 'assistant') continue
    const text = m.text.trim()
    if (!text) continue
    if (!best || m.at >= best.at) best = {at: m.at, text}
  }
  for (const r of exec?.replies ?? []) {
    const text = r.text.trim()
    if (!text) continue
    if (!best || r.at > best.at) best = {at: r.at, text}
  }
  return best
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

export function nextAttemptTag(markdown: string) {
  // CLI 的对话轮次会在换模型时重置，交接轮次以同一篇笔记中的账本和时间线为准。
  let highest = 0
  let section = ''
  for (const line of markdown.split(/\r?\n/)) {
    if (/^#{1,2}\s/.test(line)) {
      section = /^##\s+.*(?:轮次账本|Attempts)/i.test(line) ? 'ledger'
        : /^##\s+.*(?:交接时间线|Handoff Timeline)/i.test(line) ? 'timeline' : ''
    }
    const match = section === 'ledger' ? line.match(/^\s*\|\s*`?R(\d+)`?\s*\|/i)
      : section === 'timeline' ? line.match(/^###\s+[^·]+·\s*R(\d+)\s*·/i) : null
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  return `R${highest + 1}`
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
  const summary = input.progressSummary?.trim()
  if (summary) {
    lines.push('', '## 上一会话进度摘要', summary, '')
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
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim())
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

export interface HandoffTimelineInput {
  at?: number
  attempt: string
  fromEngine: string
  toEngine: string
  mode: HandoffMode
  sourceAddress?: string
  targetAddress?: string
  cwd?: string
  mustKeep?: string
  failureDelta?: string
  summary?: string
}

export interface HandoffTimelineEntry {
  time: string
  attempt?: string
  from: string
  to: string
  mode?: string
  sourceAddress?: string
  targetAddress?: string
  summary?: string
  note?: string
}

function formatStamp(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function handoffNotePath(title: string, now = new Date(), createdMs?: number): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const slug = cleanLine(title)
    .replace(/[\\/:*?"<>|[\]#^]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'session'
  // 同一天多个终端可能都叫 codex，不能把不同任务写入同一篇笔记。
  return `handoffs/${day}-${slug}${createdMs ? '-' + createdMs.toString(36) : ''}.md`
}

export function createHandoffNoteContent(title: string, cwd?: string): string {
  const cleanTitle = cleanLine(title) || 'Agent 交接追踪'
  const lines = [
    `# ${cleanTitle} — 交接时间线`,
    '',
    ...(cwd ? [`- 工作目录：\`${cwd}\``, ''] : []),
    '## 模型迭代轮次账本（Attempts）',
    '',
    '| 轮次 | 模型 | 基线 / 目标 | 切换方式 | 判定 | 说明 |',
    '| --- | --- | --- | --- | --- | --- |',
    '',
    '## 交接时间线（Handoff Timeline）',
    '',
  ]
  return lines.join('\n')
}

export function appendHandoffTimeline(markdown: string, input: HandoffTimelineInput): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const hadTrailingNewline = markdown.endsWith('\n')
  const lines = markdown.length ? markdown.split(/\r?\n/) : []
  if (hadTrailingNewline && lines.at(-1) === '') lines.pop()

  const stamp = formatStamp(input.at ?? Date.now())
  const attempt = cleanLine(input.attempt) || 'R1'
  const from = cleanLine(input.fromEngine) || 'Agent'
  const to = cleanLine(input.toEngine) || 'Agent'
  const block: string[] = [
    `### ${stamp} · ${attempt} · ${from} → ${to}`,
    '',
    `- 模式：\`${input.mode}\`${input.sourceAddress || input.targetAddress ? ` · 会话：\`${input.sourceAddress || '—'}\` → \`${input.targetAddress || '—'}\`` : ''}`,
  ]
  if (input.cwd) block.push(`- 目录：\`${cleanLine(input.cwd)}\``)
  if (input.mustKeep?.trim()) block.push(`- 必须保留：${cleanLine(input.mustKeep)}`)
  if (input.failureDelta?.trim()) block.push(`- 差距与要求：${cleanLine(input.failureDelta)}`)
  if (input.summary?.trim()) {
    block.push('- 进度摘要：')
    for (const line of input.summary.trim().split(/\r?\n/)) {
      block.push(line ? `  > ${line}` : '  >')
    }
  }

  const headingIndex = lines.findIndex(line => /^##\s+.*(?:交接时间线|Handoff Timeline)/i.test(line))
  if (headingIndex === -1) {
    const appended = [
      ...lines,
      ...(lines.length && lines.at(-1) !== '' ? [''] : []),
      '## 交接时间线（Handoff Timeline）',
      '',
      ...block,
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
  while (sectionEnd > headingIndex + 1 && lines[sectionEnd - 1].trim() === '') sectionEnd--
  lines.splice(sectionEnd, 0, '', ...block)
  return lines.join(eol) + eol
}

export function parseHandoffTimeline(markdown: string): HandoffTimelineEntry[] {
  if (!markdown) return []
  const lines = markdown.split(/\r?\n/)
  const headingIndex = lines.findIndex(line => /^##\s+.*(?:交接时间线|Handoff Timeline)/i.test(line))
  if (headingIndex !== -1) {
    let sectionEnd = lines.length
    for (let i = headingIndex + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i])) {
        sectionEnd = i
        break
      }
    }
    const entries: HandoffTimelineEntry[] = []
    let current: HandoffTimelineEntry | null = null
    const summaryLines: string[] = []
    const flush = () => {
      if (!current) return
      if (summaryLines.length) current.summary = summaryLines.join('\n')
      entries.push(current)
      summaryLines.length = 0
      current = null
    }
    for (let i = headingIndex + 1; i < sectionEnd; i++) {
      const line = lines[i]
      const head = line.match(/^###\s+([^·]+?)\s*·\s*([^·]+?)\s*·\s*(.+?)\s*(?:→|->)\s*(.+)$/)
      if (head) {
        flush()
        current = {
          time: head[1].trim(),
          attempt: head[2].trim(),
          from: head[3].trim(),
          to: head[4].trim(),
        }
        continue
      }
      if (!current) continue
      const modeMatch = line.match(/^-\s*模式：`([^`]+)`(?:\s*·\s*会话：`([^`]+)`\s*(?:→|->)\s*`([^`]+)`)?/)
      if (modeMatch) {
        current.mode = modeMatch[1]
        if (modeMatch[2] && modeMatch[2] !== '—') current.sourceAddress = modeMatch[2]
        if (modeMatch[3] && modeMatch[3] !== '—') current.targetAddress = modeMatch[3]
        continue
      }
      const deltaMatch = line.match(/^-\s*差距与要求：(.+)$/)
      if (deltaMatch) {
        current.note = deltaMatch[1].trim()
        continue
      }
      const quote = line.match(/^\s*> ?(.*)$/)
      if (quote) summaryLines.push(quote[1])
    }
    flush()
    if (entries.length) return entries
  }

  // Fallback: extract existing rows from the Attempts ledger table so legacy task notes show a timeline immediately.
  const ledgerIdx = lines.findIndex(line => /^##\s+.*(?:轮次账本|Attempts)/i.test(line))
  if (ledgerIdx === -1) return []
  const fallback: HandoffTimelineEntry[] = []
  let headerPassed = false
  for (let i = ledgerIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break
    const trimmed = lines[i].trim()
    if (!trimmed.startsWith('|')) continue
    const cells = splitTableCells(trimmed)
    if (cells.every(c => /^:?-{2,}:?$/.test(c))) {
      headerPassed = true
      continue
    }
    if (!headerPassed) continue
    const clean = (v?: string) => (v ?? '').replace(/^`|`$/g, '').trim()
    if (cells.length >= 6) {
      const hasStage = cells.length >= 7
      const attempt = clean(cells[0])
      const model = clean(hasStage ? cells[2] : cells[1])
      const mode = clean(hasStage ? cells[4] : cells[3])
      const note = clean(hasStage ? cells[6] : cells[5])
      if (attempt || model) {
        fallback.push({
          time: hasStage ? clean(cells[1]) : attempt,
          attempt,
          from: '',
          to: model || 'Agent',
          mode: mode || undefined,
          note: note && note !== '—' ? note : undefined,
        })
      }
    }
  }
  return fallback
}
