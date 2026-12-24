import {frontmatter} from './vault.ts'
import {lex, blockSpans} from './markdown.ts'

export function writingStats(content: string) {
  const text = frontmatter(content).body
    .replace(/^\s*(?:#{1,6}|>|[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/gm, '')
    .replace(/!?\[([^\]\n]*)\]\([^)]+\)/g, '$1')
    .replace(/!?\[\[([^\]\n]+)\]\]/g, (_, value: string) => value.split('|').at(-1) || '')
    .replace(/[*~_\x60|]/g, '')
  const ideographs = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length || 0
  const words = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ')
    .match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length || 0
  return {chars: Array.from(text.replace(/\s/g, '')).length, words: words + ideographs, minutes: Math.ceil(ideographs / 400 + words / 220)}
}

// Reorder complete source blocks, preserving intervening gaps, invisible
// reference definitions, frontmatter and original line endings.
export function moveBlock(content: string, source: number, target: number, after: boolean) {
  const {body} = frontmatter(content), tokens = lex(body)
  const spans = blockSpans(content, body, tokens).filter((s, i) => s && tokens[i].type !== 'space' && s.end > s.start)
    .flatMap(s => s ? [s] : [])
  const start = spans.findIndex(s => s.line === source)
  const dest = spans.findIndex(s => s.line === target)
  if (start < 0 || dest < 0) return content
  const at = dest + Number(after) - Number(start < dest + Number(after))
  if (at === start) return content
  const blocks = spans.map(s => content.slice(s.start, s.end))
  blocks.splice(at, 0, blocks.splice(start, 1)[0])
  let result = '', cursor = 0
  const newline = body.includes('\r\n') ? '\r\n' : '\n'
  spans.forEach((span, i) => {
    let gap = content.slice(cursor, span.start)
    if (i && i >= Math.min(at, start) && i <= Math.max(at, start) + 1 && !gap.trim() && !/\n[ \t\r]*\n/.test(gap)) {
      gap = gap.includes('\n') ? gap + newline : newline + newline
    }
    result += gap + blocks[i]
    cursor = span.end
  })
  return result + content.slice(cursor)
}

function splitRow(line: string) {
  const cells = ['']
  for (const ch of line.trim()) {
    const prev = cells[cells.length - 1]
    if (ch === '|' && (prev.match(/\\+$/)?.[0].length || 0) % 2 === 0) cells.push('')
    else cells[cells.length - 1] += ch
  }
  if (cells[0] === '') cells.shift()
  if (cells.at(-1) === '') cells.pop()
  return cells.map(c => c.trim())
}

export function parseTable(raw: string) {
  const lines = raw.split(/\r?\n/).map(splitRow)
  const [divider] = lines.splice(1, 1)
  if (!divider?.length || divider.some(cell => !/^:?-+:?$/.test(cell)) ||
      lines[0].length !== divider.length || lines.some(row => row.length > divider.length)) return
  return {divider, rows: lines.map(row => divider.map((_, i) => row[i] ?? ''))}
}

export function writeTable({divider, rows}: {divider: string[]; rows: string[][]}, newline: string) {
  const escape = (cell: string) => cell.trim().replace(/\r?\n/g, ' ').replace(/(\\*)\|/g, (_, slashes: string) =>
    slashes + (slashes.length % 2 ? '|' : '\\|'))
  return [rows[0], divider, ...rows.slice(1)].map(row => '| ' + row.map(escape).join(' | ') + ' |').join(newline)
}

export interface ImageLayout {caption: string; align: 'left' | 'center' | 'right'; width?: number}

export function imageLayout(label: string): ImageLayout {
  const parts = label.split('|')
  const width = /^\d{1,5}$/.test(parts.at(-1) || '') ? Number(parts.pop()) : undefined
  const side = parts.at(-1)
  const align = width && (side === 'center' || side === 'right' || side === 'left') ? side : 'left'
  if (width && side === align) parts.pop()
  return {caption: parts.join('|'), align, width}
}

export function imageSource(raw: string, layout: ImageLayout) {
  const caption = layout.caption.trim().replace(/[\r\n]/g, ' ')
  const label = [caption, layout.align === 'left' ? '' : layout.align, layout.width ? String(layout.width) : ''].filter(Boolean).join('|')
  if (raw.startsWith('![[')) {
    const target = raw.slice(3, -2).split('|')[0]
    return '![[' + target + (label ? '|' + label : '') + ']]'
  }
  return '![' + label + raw.slice(raw.indexOf(']('))
}
