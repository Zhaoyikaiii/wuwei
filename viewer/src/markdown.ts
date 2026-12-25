import {Lexer, type Token} from 'marked'

const inline = /^(?:!?\[\[[^\]\n]+\]\]|\$\$[\s\S]+?\$\$|\$(?!\s)(?:\\.|[^$\n\\])+?\$)/
export function lex(source: string) {
  const tokens = new Lexer({
    gfm: true,
    extensions: {
      inline: [(src: string) => {
        const raw = src.match(inline)?.[0]
        return raw ? {type: raw.startsWith('$') ? 'formula' : 'wiki', raw} : undefined
      }],
      startInline: [(src: string) => src.search(/!?\[\[|\$/)],
      block: [(src: string) => {
        const raw = src.match(/^\$\$[\s\S]+?\$\$[ \t]*(?:\n|$)/)?.[0]
        return raw ? {type: 'formula', raw} : undefined
      }],
      // Marked asks for the next extension before every paragraph. Avoid scanning
      // the entire remaining document each time when there are no math blocks.
      startBlock: source.includes('$$') ? [(src: string) => src.search(/^\$\$/m)] : [],
      renderers: {},
      childTokens: {},
    },
  }).lex(source)
  // Marked folds a single trailing space after a list into a synthetic LF.
  // Keep the original character so source spans and task offsets still match.
  const last = tokens.at(-1)
  if (last?.type === 'list' && last.raw.endsWith('\n') && /[ \t]$/.test(source)) {
    last.raw = last.raw.slice(0, -1) + source.slice(-1)
  }
  return tokens
}

export function taskOffsets(source: string, tokens: Token[]) {
  const offsets: number[] = [], normalized = source.replace(/\r\n/g, '\n')
  // 词法分析按 LF 计数，写回时只补上实际经过的 CR，混合换行同样适用。
  let cursor = 0, cr = source.indexOf('\r\n'), skipped = 0
  for (const token of tokens) {
    const start = normalized.indexOf(token.raw, cursor)
    if (start < 0) continue
    cursor = start + token.raw.length
    if (token.type !== 'list' && token.type !== 'blockquote') continue
    let at = 0
    function visit(parts: Token[]) {
      for (const t of parts) {
        if (t.type === 'list_item' && t.task) {
          const first = t.raw.split('\n')[0].trimStart(), pos = token.raw.indexOf(first, at), index = first.search(/\[[ xX]\]/)
          if (pos < 0 || index < 0) { offsets.push(-1); continue }
          at = pos + index + 1
          const absolute = start + at
          while (cr >= 0 && cr < absolute + skipped) {
            skipped++
            cr = source.indexOf('\r\n', cr + 2)
          }
          offsets.push(absolute + skipped)
        }
        if (t.type === 'code') { const pos = token.raw.indexOf(t.raw, at); if (pos >= 0) at = pos + t.raw.length }
        if (t.type === 'list') visit(t.items)
        else if ('tokens' in t && t.tokens) visit(t.tokens)
      }
    }
    visit([token])
  }
  return offsets
}

export type BlockSpan = {start: number; end: number; line: number}
export function blockSpans(content: string, body: string, tokens: Token[]) {
  const normalized = body.replace(/\r\n/g, '\n')
  let cursor = 0, absolute = content.length - body.length, line = content.slice(0, absolute).split('\n').length
  function advance(to: number) {
    while (cursor < to) {
      if (normalized[cursor] === '\n') { if (content[absolute] === '\r') absolute++; line++ }
      absolute++; cursor++
    }
  }
  return tokens.map((t) => {
    const start = normalized.indexOf(t.raw, cursor)
    if (start < 0) return null
    advance(start)
    const span = {start: absolute, line, end: absolute}
    advance(start + t.raw.replace(/\n+$/, '').length)
    span.end = absolute
    advance(start + t.raw.length)
    return t.type === 'def' ? null : span
  })
}

// 正文首部的空行全部保留，段间的第一个空行由段距表示，末尾单个换行是行终止符。
export function blankRows(gap: string, leading: boolean, trailing: boolean) {
  const reserved = leading ? 0 : trailing ? 1 : 2
  if (gap.length <= reserved || /[^\r\n\t ]/.test(gap)) return 0
  return Math.max(0, gap.split('\n').length - 1 - reserved)
}
