import type {PersonalToolCall} from './api'

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk'
  text: string
}

export interface SessionFileChange {
  path: string
  displayPath: string
  added: number
  removed: number
  edits: number
  at: number
  lines: DiffLine[]
}

const EDIT_TOOL = /(?:^|[.:_])(?:edit_file|edit|multiedit|write_file|write|create_file|apply_patch|replace_file_content|multi_replace_file_content)$/i
const PATH_KEYS = ['Path', 'path', 'file_path', 'filePath', 'AbsolutePath', 'TargetFile']

function unquote(text: string) {
  let value = text
  for (let i = 0; i < 2 && value.startsWith('"'); ++i) {
    const clipped = value.endsWith('…')
    try {
      const parsed = JSON.parse(clipped ? value.slice(0, -1) + '"' : value)
      if (typeof parsed !== 'string') break
      value = parsed + (clipped ? '…' : '')
    } catch { break }
  }
  return value
}

function parseArgs(raw?: string): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* ignore */ }
  return null
}

function buildLineDiff(before: string, after: string): {lines: DiffLine[]; added: number; removed: number} {
  const a = before ? before.replace(/\r\n/g, '\n').split('\n') : []
  const b = after ? after.replace(/\r\n/g, '\n').split('\n') : []
  // Trim common prefix and suffix to keep inline diffs compact and focused.
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let aEnd = a.length
  let bEnd = b.length
  while (aEnd > prefix && bEnd > prefix && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--
    bEnd--
  }
  const lines: DiffLine[] = []
  const ctxBefore = Math.max(0, prefix - 2)
  for (let i = ctxBefore; i < prefix; i++) lines.push({kind: 'ctx', text: a[i]})
  const removed = aEnd - prefix
  const added = bEnd - prefix
  for (let i = prefix; i < aEnd; i++) lines.push({kind: 'del', text: a[i]})
  for (let i = prefix; i < bEnd; i++) lines.push({kind: 'add', text: b[i]})
  const ctxAfter = Math.min(a.length, aEnd + 2)
  for (let i = aEnd; i < ctxAfter; i++) lines.push({kind: 'ctx', text: a[i]})
  return {lines, added, removed}
}

function parsePatch(patch: string): {path: string; lines: DiffLine[]; added: number; removed: number}[] {
  const results: {path: string; lines: DiffLine[]; added: number; removed: number}[] = []
  let current: {path: string; lines: DiffLine[]; added: number; removed: number} | null = null
  for (const raw of patch.replace(/\r\n/g, '\n').split('\n')) {
    const fileHeader = raw.match(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/)
    if (fileHeader) {
      current = {path: fileHeader[1].trim(), lines: [], added: 0, removed: 0}
      results.push(current)
      continue
    }
    if (!current) continue
    if (raw.startsWith('@@')) {
      current.lines.push({kind: 'hunk', text: raw})
    } else if (raw.startsWith('+') && !raw.startsWith('+++')) {
      current.lines.push({kind: 'add', text: raw.slice(1)})
      current.added++
    } else if (raw.startsWith('-') && !raw.startsWith('---')) {
      current.lines.push({kind: 'del', text: raw.slice(1)})
      current.removed++
    } else if (raw.startsWith(' ')) {
      current.lines.push({kind: 'ctx', text: raw.slice(1)})
    }
  }
  return results
}

function displayRel(path: string, cwd?: string) {
  const norm = path.replaceAll('\\', '/')
  if (cwd) {
    const base = cwd.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
    if (norm.startsWith(base)) return norm.slice(base.length)
  }
  return norm
}

// Codex can run apply_patch inside an exec call. Read only complete, literal
// patch arguments from the redacted preview. Never evaluate transcript code.
function wrappedPatches(input: string) {
  const result: string[] = []
  const call = /^(?:[ \t]*)(?:text\(\s*)?await\s+(?:tools\.apply_patch|eval\(load\(["']patch["']\)\))\(\s*`(\*\*\* Begin Patch\r?\n(?:\\[\s\S]|[^`\\])*?\r?\n\*\*\* End Patch)\s*`\s*\)/gm
  for (const [, patch] of input.slice(0, 8192).matchAll(call)) {
    if (/(?:^|[^\\])\$\{/.test(patch)) continue
    result.push(patch.replace(/\\([`$\\])/g, '$1'))
  }
  return result
}

export function extractSessionChanges(tools?: PersonalToolCall[], cwd?: string): SessionFileChange[] {
  if (!tools?.length) return []
  const byPath = new Map<string, SessionFileChange>()

  function record(rawPath: string, diff: {lines: DiffLine[]; added: number; removed: number}, at: number) {
    const path = unquote(rawPath).trim()
    if (!path) return
    const key = path.replaceAll('\\', '/')
    const existing = byPath.get(key)
    const clipped = diff.lines.slice(0, 60)
    if (existing) {
      existing.added += diff.added
      existing.removed += diff.removed
      existing.edits += 1
      if (at > existing.at) existing.at = at
      if (existing.lines.length < 80 && clipped.length) {
        if (existing.lines.length) existing.lines.push({kind: 'hunk', text: '···'})
        existing.lines.push(...clipped.slice(0, 80 - existing.lines.length))
      }
    } else {
      byPath.set(key, {
        path,
        displayPath: displayRel(path, cwd),
        added: diff.added,
        removed: diff.removed,
        edits: 1,
        at,
        lines: clipped,
      })
    }
  }

  for (const tool of tools) {
    if (tool.state !== 'completed') continue
    const at = tool.completed_ms || tool.started_ms || 0
    if (tool.name === 'exec' && tool.args) {
      for (const patch of wrappedPatches(unquote(tool.args))) {
        for (const item of parsePatch(patch)) record(item.path, item, at)
      }
      continue
    }
    if (!EDIT_TOOL.test(tool.name || '')) continue
    const args = parseArgs(tool.args)
    if (!args) {
      if (tool.name === 'apply_patch' && tool.args) {
        for (const item of parsePatch(unquote(tool.args))) {
          record(item.path, item, at)
        }
      }
      continue
    }
    if (typeof args.patch === 'string') {
      for (const item of parsePatch(unquote(args.patch))) {
        record(item.path, item, at)
      }
      continue
    }
    const rawPath = PATH_KEYS.map(k => args[k]).find(v => typeof v === 'string' && v.trim()) as string | undefined
    if (!rawPath) continue
    if (Array.isArray(args.Edits)) {
      for (const entry of args.Edits) {
        if (!entry || typeof entry !== 'object') continue
        const pair = entry as Record<string, unknown>
        const before = typeof pair.Target === 'string' ? unquote(pair.Target) : ''
        const after = typeof pair.Replacement === 'string' ? unquote(pair.Replacement) : ''
        record(rawPath, buildLineDiff(before, after), at)
      }
      continue
    }
    if (Array.isArray(args.edits)) {
      for (const entry of args.edits) {
        if (!entry || typeof entry !== 'object') continue
        const pair = entry as Record<string, unknown>
        const before = typeof pair.old_string === 'string' ? unquote(pair.old_string) : ''
        const after = typeof pair.new_string === 'string' ? unquote(pair.new_string) : ''
        record(rawPath, buildLineDiff(before, after), at)
      }
      continue
    }
    const before = typeof args.Target === 'string' ? unquote(args.Target)
      : typeof args.old_string === 'string' ? unquote(args.old_string)
      : typeof args.TargetContent === 'string' ? unquote(args.TargetContent) : ''
    const after = typeof args.Replacement === 'string' ? unquote(args.Replacement)
      : typeof args.new_string === 'string' ? unquote(args.new_string)
      : typeof args.ReplacementContent === 'string' ? unquote(args.ReplacementContent)
      : typeof args.Content === 'string' ? unquote(args.Content)
      : typeof args.content === 'string' ? unquote(args.content) : ''
    if (before || after) {
      record(rawPath, buildLineDiff(before, after), at)
    } else {
      record(rawPath, {lines: [], added: 0, removed: 0}, at)
    }
  }
  return [...byPath.values()]
}

// Place inline diffs right before a trailing assistant reply so the latest
// assistant message stays visible at the bottom of the conversation stream.
export function inlineChangesInsertBefore(
  messages: readonly {kind: string; at?: number}[],
  changes: readonly SessionFileChange[],
): number {
  if (!changes.length) return -1
  const last = messages.at(-1)
  if (last?.kind === 'assistant') {
    const latestChangeAt = changes.reduce((max, item) => Math.max(max, item.at || 0), 0)
    if (!latestChangeAt || !last.at || last.at >= latestChangeAt) {
      return messages.length - 1
    }
  }
  return messages.length
}
