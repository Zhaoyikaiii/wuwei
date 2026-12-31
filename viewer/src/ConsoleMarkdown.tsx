import DOMPurify from 'dompurify'
import highlight from 'highlight.js/lib/common'
import {Marked} from 'marked'
import {memo, useContext, useMemo, type MouseEvent} from 'react'
import {tr} from './i18n'
import {lex} from './markdown'
import {buildZedHref, noZed, ZedEnabled, zedTagLabel, type ZedTarget} from './zedLinks'

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function highlighted(text: string, language: string) {
  const lang = language.toLowerCase().split(/\s/)[0]
  if (text.length > 150000 || !highlight.getLanguage(lang)) return escape(text)
  return highlight.highlight(text, {language: lang, ignoreIllegals: true}).value
}

function normalizeSlash(path: string) {
  return path.replaceAll('\\', '/').replace(/\/+$/, '')
}

function safeFilePath(path: string) {
  if (!path || /[\0\r\n"<>`]/.test(path)) return ''
  return path
}

function parseLineSuffix(raw: string): {path: string; line?: string} {
  const hash = raw.match(/#L(\d+)(?:-L?\d+)?$/i)
  if (hash) return {path: raw.slice(0, hash.index), line: hash[1]}
  const colon = raw.match(/:(\d+)(?::\d+)?$/)
  if (colon && !/^[A-Za-z]:\d+$/.test(raw)) return {path: raw.slice(0, colon.index), line: colon[1]}
  return {path: raw}
}

export function zedFileHref(absPath: string, line?: string, target?: ZedTarget) {
  return buildZedHref(absPath, {line, target})
}

export function classifyConsoleLink(href: string, opts: {
  vaultRoot?: string
  cwd?: string
  canOpenNote?: boolean
  zedTarget?: ZedTarget
}) {
  const raw = href.trim()
  if (!raw || /^(?:javascript|vbscript|data):/i.test(raw)) return null
  if (/^https?:\/\//i.test(raw)) {
    return {kind: 'external' as const, href: raw, tag: '↗'}
  }
  if (/^zed:\/\/(?:file|ssh)\//i.test(raw)) {
    if (opts.zedTarget?.mode === 'disabled') return null
    const clean = safeFilePath(raw)
    if (!clean) return null
    const sshMatch = clean.match(/^zed:\/\/ssh\/([^/]+)(\/.*)$/i)
    return {
      kind: 'zed' as const,
      href: clean,
      tag: sshMatch ? `Zed · ${sshMatch[1]}` : 'Zed',
      title: decodeURIComponent(clean.replace(/^zed:\/\/(?:file|ssh\/[^/]+)/i, '')),
    }
  }
  const tag = zedTagLabel(opts.zedTarget)
  if (/^file:\/\//i.test(raw)) {
    let body = raw.replace(/^file:\/\//i, '')
    try { body = decodeURIComponent(body) } catch { /* keep raw */ }
    const {path: decodedPath, line} = parseLineSuffix(body)
    let path = normalizeSlash(decodedPath)
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1)
    if (!safeFilePath(path)) return null
    const vault = opts.vaultRoot ? normalizeSlash(opts.vaultRoot) : ''
    if (opts.canOpenNote && vault && path.toLowerCase().startsWith(vault.toLowerCase() + '/') && /\.md$/i.test(path)) {
      const rel = path.slice(vault.length + 1)
      return {kind: 'vault' as const, href: '#wuwei-note', notePath: rel, tag: tr('笔记'), title: rel}
    }
    const zed = zedFileHref(path, line, opts.zedTarget)
    if (!zed) return null
    const titlePath = line ? `${path}:${line}` : path
    return {
      kind: 'zed' as const,
      href: zed,
      tag,
      title: opts.zedTarget?.mode === 'ssh' && opts.zedTarget.sshHost ? `${opts.zedTarget.sshHost}:${titlePath}` : titlePath,
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  const {path: relRaw, line} = parseLineSuffix(raw.replace(/^\.\//, ''))
  const rel = safeFilePath(normalizeSlash(relRaw))
  if (!rel || rel.startsWith('..') || rel.includes('/../')) return null
  if (opts.canOpenNote && /\.md$/i.test(rel) && !opts.cwd) {
    return {kind: 'vault' as const, href: '#wuwei-note', notePath: rel, tag: tr('笔记'), title: rel}
  }
  if (opts.canOpenNote && /\.md$/i.test(rel) && /^(?:projects|notes|daily|inbox|areas|resources|archive)\//i.test(rel)) {
    return {kind: 'vault' as const, href: '#wuwei-note', notePath: rel, tag: tr('笔记'), title: rel}
  }
  if (opts.cwd) {
    const abs = normalizeSlash(opts.cwd) + '/' + rel
    const vault = opts.vaultRoot ? normalizeSlash(opts.vaultRoot) : ''
    if (opts.canOpenNote && vault && abs.toLowerCase().startsWith(vault.toLowerCase() + '/') && /\.md$/i.test(abs)) {
      const notePath = abs.slice(vault.length + 1)
      return {kind: 'vault' as const, href: '#wuwei-note', notePath, tag: tr('笔记'), title: notePath}
    }
    const zed = zedFileHref(abs, line, opts.zedTarget)
    if (zed) {
      const titlePath = line ? `${abs}:${line}` : abs
      return {
        kind: 'zed' as const,
        href: zed,
        tag,
        title: opts.zedTarget?.mode === 'ssh' && opts.zedTarget.sshHost ? `${opts.zedTarget.sshHost}:${titlePath}` : titlePath,
      }
    }
  }
  return null
}

function renderConsoleMarkdown(text: string, opts: {
  vaultRoot?: string
  cwd?: string
  canOpenNote?: boolean
  zedTarget?: ZedTarget
}) {
  const noteTag = escape(tr('笔记'))
  const parser = new Marked({
    extensions: [
      {
        name: 'wiki',
        renderer(token) {
          if (!opts.canOpenNote) return escape(token.raw)
          const inner = token.raw.slice(2, -2).trim()
          if (!inner || /[\0\r\n"<>`]/.test(inner)) return escape(token.raw)
          const [target, alias] = inner.split('|')
          const clean = normalizeSlash(target.trim()).replace(/\.md$/i, '') + '.md'
          if (!clean || clean.startsWith('..') || clean.includes('/../')) return escape(token.raw)
          const label = escape((alias || target).trim())
          return `<a href="#wuwei-note" class="cm-link" data-link-kind="vault" data-link-tag="${noteTag}" data-note-path="${escape(clean)}" title="${escape(clean)}">${label}</a>`
        },
      },
      {name: 'formula', renderer: token => escape(token.raw)},
    ],
    renderer: {
      html: token => escape(token.raw),
      image: token => escape(token.text),
      paragraph({raw, tokens}) {
        return '<p>' + (raw.match(/^ +/)?.[0] ?? '') + this.parser.parseInline(tokens) + '</p>'
      },
      link({href, tokens, autolink}) {
        const label = this.parser.parseInline(tokens)
        if (/^https?:\/\//i.test(href)) {
          // GFM bare URLs can absorb the rest of a Chinese sentence.
          const end = autolink ? href.search(/[，。；！？、）]/) : -1
          const url = end < 0 ? href : href.slice(0, end)
          return '<a href="' + escape(url) + '" class="cm-link" data-link-kind="external" data-link-tag="↗" target="_blank" rel="noopener noreferrer">' +
            (end < 0 ? label : escape(url)) + '</a>' + (end < 0 ? '' : escape(href.slice(end)))
        }
        if (autolink) return label
        const typed = classifyConsoleLink(href, opts)
        if (!typed) return label
        if (typed.kind === 'vault' && typed.notePath) {
          return `<a href="#wuwei-note" class="cm-link" data-link-kind="vault" data-link-tag="${escape(typed.tag)}" data-note-path="${escape(typed.notePath)}" title="${escape(typed.title)}">${label}</a>`
        }
        if (typed.kind === 'zed') {
          return `<a href="${escape(typed.href)}" class="cm-link" data-link-kind="zed" data-link-tag="${escape(typed.tag)}" title="${escape(typed.title)}">${label}</a>`
        }
        return label
      },
      code: ({text, lang}) => '<pre><code class="hljs">' + highlighted(text, lang ?? '') + '</code></pre>',
    },
  })
  return DOMPurify.sanitize(parser.parser(lex(text)), {
    ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'blockquote', 'pre',
      'code', 'span', 'a', 'ol', 'ul', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th'],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'start', 'title', 'data-link-kind', 'data-link-tag', 'data-note-path'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|zed):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
  })
}

export const ConsoleMarkdown = memo(function ConsoleMarkdown({
  text,
  vaultRoot,
  cwd,
  zedTarget,
  onOpenNote,
}: {
  text: string
  vaultRoot?: string
  cwd?: string
  zedTarget?: ZedTarget
  onOpenNote?: (path: string) => void
}) {
  const target = useContext(ZedEnabled) ? zedTarget : noZed
  const html = useMemo(
    () => renderConsoleMarkdown(text, {vaultRoot, cwd, zedTarget: target, canOpenNote: !!onOpenNote}),
    [text, vaultRoot, cwd, target, onOpenNote],
  )
  function handleClick(e: MouseEvent<HTMLDivElement>) {
    if (!onOpenNote) return
    const target = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[data-note-path]')
    const path = target?.dataset.notePath
    if (!path) return
    e.preventDefault()
    onOpenNote(path)
  }
  return <div className="console-markdown" onClick={handleClick} dangerouslySetInnerHTML={{__html: html}} />
})

function toolCode(text: string, language?: string) {
  if (!language) return highlight.highlightAuto(text, ['json', 'diff', 'bash', 'javascript', 'python', 'go']).value
  // Bash treats an entire here-document as a string. Give embedded scripts
  // their own grammar, including partial scripts cut off by the provider.
  const script = language === 'bash' && text.match(/^((?:node|python3?)\b[^\n]*<<\s*['"]?(\w+)['"]?\s*\n)/)
  if (!script) return highlighted(text, language)
  const body = text.slice(script[0].length)
  const end = body.split('\n').indexOf(script[2])
  const code = end < 0 ? body : body.split('\n').slice(0, end).join('\n')
  return highlighted(script[0], 'bash') + highlighted(code, text.startsWith('node') ? 'javascript' : 'python') +
    highlighted(body.slice(code.length), 'bash')
}

export function ConsoleCode({text, language, error}: {text: string; language?: string; error?: boolean}) {
  const html = useMemo(() => toolCode(text, language), [text, language])
  return <pre data-error={error}><code className="hljs" dangerouslySetInnerHTML={{__html: html}} /></pre>
}
