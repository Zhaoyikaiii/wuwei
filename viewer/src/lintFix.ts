import {isMap, isScalar} from 'yaml'
import type {LintIssue} from './mygo'
import {frontPattern, yamlDoc} from './vault.ts'

// Only apply a single, concrete edit. Example values for required properties
// are scaffolding, not facts about an existing note.
export function quickFix(issue: LintIssue) {
  if (issue.suggestions?.length !== 1) return
  const suggestion = issue.suggestions[0]
  const {value, action, field} = suggestion
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) return
  switch (issue.code) {
    case 'unknown_key': return action === 'replace_key' && field && field === issue.actual ? suggestion : undefined
    case 'required_heading': return action === 'add_heading' && value.startsWith('## ') ? suggestion : undefined
    case 'fragment': return action === 'replace' && /^#[^[\]|#]+$/.test(value) ? suggestion : undefined
    case 'stale_link': return action === 'update_link' && value === '[[' + issue.expected + ']]' &&
      /^\[\[[^[\]|#]+\]\]$/.test(value) ? suggestion : undefined
  }
  return undefined
}

export function fixContent(text: string, issue: LintIssue): string | undefined {
  const fix = quickFix(issue)
  if (!fix || typeof fix.value !== 'string') return
  const value = fix.value
  if (fix.action === 'add_heading') {
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    return text + (text.endsWith('\n') ? '' : eol) + eol + value + eol
  }
  if (fix.action === 'replace_key') {
    const match = text.match(frontPattern)
    if (!match || match.index !== 0) return
    const map = yamlDoc(match[1]).contents
    if (!isMap(map) || map.has(value)) return
    const key = map.items.find(pair => isScalar(pair.key) && pair.key.value === fix.field)?.key
    if (!isScalar(key) || !key.range) return
    const start = match[0].indexOf('\n') + 1
    const offset = start + key.range[0]
    if (text.slice(0, offset).split('\n').length !== issue.line) return
    // Preserve comments, key order, quoting of unrelated values and line endings.
    return text.slice(0, offset) + JSON.stringify(value) + text.slice(start + key.range[1])
  }
  const lines = text.split('\n')
  const line = lines[issue.line - 1]
  if (!line || typeof issue.actual !== 'string') return
  const old = issue.actual
  let count = 0
  lines[issue.line - 1] = line.replace(/\[\[([^[\]|#]*)(#[^[\]|]*)?(\|[^[\]]*)?\]\]/g,
    (whole, path: string, fragment = '', alias = '') => {
      if (fix.action === 'replace' && fragment === '#' + old) fragment = value
      else if (fix.action === 'update_link' && (path === old || path + '.md' === old)) path = value.slice(2, -2)
      else return whole
      count++
      return '[[' + path + fragment + alias + ']]'
    })
  return count === 1 ? lines.join('\n') : undefined
}

// Incremental lint reports all findings for the edited file and only new
// findings elsewhere. Ignore shifts in line numbers after an insertion.
export function verifiedFix(issue: LintIssue, before: LintIssue[], after: LintIssue[]) {
  const key = (i: LintIssue) => JSON.stringify([i.path, i.code, i.field, i.message, i.warning, i.rule_source])
  const same = (i: LintIssue) => key(i) === key(issue) && i.line === issue.line && i.column === issue.column &&
    i.actual === issue.actual && JSON.stringify(quickFix(i)) === JSON.stringify(quickFix(issue))
  const target = before.find(same)
  if (!target || !quickFix(target)) return false
  const rest = new Map<string, number>()
  for (const item of before) {
    if (item !== target) rest.set(key(item), (rest.get(key(item)) ?? 0) + 1)
  }
  for (const item of after) {
    const available = rest.get(key(item))
    if (!available) return false
    rest.set(key(item), available - 1)
  }
  return true
}
