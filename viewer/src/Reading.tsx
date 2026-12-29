import {getLocale, tr, type Message} from './i18n.ts'
import {useContext, useMemo, useRef, useEffect, useState, type ReactNode} from 'react'
import type {Token} from 'marked'
import katex from 'katex'
import highlight from 'highlight.js/lib/common'
import DOMPurify from 'dompurify'
import {lex, taskOffsets, blockSpans, blankRows, type BlockSpan} from './markdown'
import {useDesk, readNote} from './desk'
import {frontmatter, resolveWiki, section} from './vault'
import {copyText, errorText, native, readAsset, type Document} from './api'
import {MarkRequest} from './Annotations'
import {pdfExcerpt} from './excerpt'
import {useExcerpts} from './ExcerptPicker'
import {pdfLink} from './pdf'
import {Icon} from './Icon'
import {imageLayout} from './writingBlocks'
import {NoteOutline} from './NoteOutline'
import {headingOffset, headingTargets} from './outline'
import {selectedCodeBlock} from './writingViewport'

function Formula({value, block}: {value: string; block: boolean}) {
  try {
    const html = katex.renderToString(value, {displayMode: block, throwOnError: true, trust: false, maxSize: 20, maxExpand: 500})
    return <span className="formula" dangerouslySetInnerHTML={{__html: html}} />
  } catch {
    return <code title={tr('公式解析失败')}>{value}</code>
  }
}

const isDarkTheme = () => {
  const t = typeof document !== 'undefined' ? document.documentElement.dataset.theme : 'system'
  return t === 'dark' || (t !== 'light' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches)
}
let diagramId = 0, mermaidMod: Promise<typeof import('mermaid')['default']> | undefined

function Diagram({code}: {code: string}) {
  const [image, setImage] = useState(''), [failed, setFailed] = useState(false), [dark, setDark] = useState(isDarkTheme)
  useEffect(() => {
    const sync = () => setDark(isDarkTheme())
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']})
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', sync)
    return () => { obs.disconnect(); mq.removeEventListener('change', sync) }
  }, [])
  useEffect(() => {
    let canceled = false
    setImage(''); setFailed(false)
    const timer = setTimeout(async () => {
      try {
        const mermaid = await (mermaidMod ??= import('mermaid').then((m) => m.default))
        if (canceled) return
        mermaid.initialize({startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: dark ? 'dark' : 'neutral'})
        const {svg} = await mermaid.render('wuweiDiagram' + ++diagramId, code)
        const clean = DOMPurify.sanitize(svg, {USE_PROFILES: {svg: true, svgFilters: true}, FORBID_TAGS: ['foreignObject', 'image', 'a', 'script']})
        if (!canceled) setImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(clean))
      } catch { if (!canceled) setFailed(true) }
    }, 220)
    return () => { canceled = true; clearTimeout(timer) }
  }, [code, dark])
  return image ? <img className="diagram" src={image} alt={tr('Mermaid 图表')} /> : <pre>{failed ? tr('图表解析失败\n') : ''}{code}</pre>
}

// 所有代码块共用一个快捷键。优先使用选区，普通复制仍只复制选中的文字。
let copyButtons = 0
function copyCodeKey(event: KeyboardEvent) {
  if (event.code !== 'KeyC' || !event.shiftKey || !(event.metaKey || event.ctrlKey) || event.altKey ||
      event.defaultPrevented || event.isComposing || event.repeat) return
  if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable],.herdr-screen')) return
  const selection = window.getSelection()
  const block = selection?.rangeCount && !selection.isCollapsed ? selectedCodeBlock(selection.getRangeAt(0))
    : document.querySelector('.reading-code:focus-within') ?? document.querySelector('.reading-code:hover')
  const button = block?.querySelector<HTMLButtonElement>('.copy-code')
  if (!button || (document.querySelector('dialog[open]') && !button.closest('dialog[open]'))) return
  event.preventDefault()
  button.click()
}

function CopyCode({code}: {code: string}) {
  const [state, setState] = useState<'idle' | 'copying' | 'done' | 'error'>('idle')
  useEffect(() => {
    if (++copyButtons === 1) window.addEventListener('keydown', copyCodeKey)
    return () => { if (--copyButtons === 0) window.removeEventListener('keydown', copyCodeKey) }
  }, [])
  useEffect(() => {
    if (state !== 'done' && state !== 'error') return
    const timer = window.setTimeout(() => setState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [state])
  const label = state === 'done' ? tr('已复制') : state === 'error' ? tr('复制失败') : tr('复制代码')
  const mac = navigator.platform.startsWith('Mac')
  return <button type="button" className="icon-button copy-code" aria-label={label} data-state={state}
    title={label + (mac ? ' (⌘⇧C)' : ' (Ctrl+Shift+C)')} aria-keyshortcuts={mac ? 'Meta+Shift+C' : 'Control+Shift+C'}
    onMouseDown={e => e.preventDefault()} onClick={async e => {
      e.stopPropagation()
      if (state === 'copying') return
      setState('copying')
      try { await copyText(code); setState('done') } catch { setState('error') }
    }}><Icon name={state === 'done' ? 'check' : state === 'error' ? 'alert' : 'copy'} /></button>
}

function CodeBlock({language, code}: {language: string; code: string}) {
  const lang = language.split(/\s/)[0].toLowerCase()
  if (lang === 'mermaid') return <Diagram code={code} />
  const body = !lang || !highlight.getLanguage(lang) || code.length > 150000 ? <code>{code}</code>
    : <code dangerouslySetInnerHTML={{__html: highlight.highlight(code, {language: lang, ignoreIllegals: true}).value}} />
  return <pre className="reading-code">{body}<CopyCode code={code} /></pre>
}

function Asset({origin, target, wiki, label, raw}: {raw?: string; origin: string; target: string; wiki: boolean; label: string}) {
  const {root, revision} = useDesk()
  const [src, setSrc] = useState(''), [error, setError] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    setError('')
    readAsset(root, origin, target, wiki, ctl.signal)
      .then((data) => { if (!ctl.signal.aborted) setSrc(data) })
      .catch((e) => { if (!ctl.signal.aborted) setError(errorText(e)) })
    return () => ctl.abort()
  }, [root, origin, target, wiki, revision])
  if (error) return <span className="unresolved-link" title={error}>{target}</span>
  if (!src) return <span>{label || target}…</span>
  const {caption, width, align} = imageLayout(label)
  const image = <img loading="lazy" src={src} alt={caption || target} width={width} data-image-source={raw} data-image-label={label} />
  if (!width) return image
  return <span className="writing-image" data-align={align}>{image}{caption && <span>{caption}</span>}</span>
}

interface Props {
  doc: Document; properties?: ReactNode; children?: ReactNode; toggleTask?: (at: number, checked: boolean) => void
  live?: {from: number; to: number; tokens: Token[]; editor: ReactNode}
  messageLink?: (target: string) => string | undefined
  ancestors?: string[]; block?: (node: ReactNode, span: BlockSpan, index: number) => ReactNode; open: (path: string) => void
}
const headingTags = ['h2', 'h2', 'h3', 'h4', 'h5', 'h6', 'h6'] as const
const unresolved = new Map<string, Message>([
  ['ambiguous', '有多篇同名笔记，无法确定链接目标'],
  ['missing', '找不到这篇笔记'],
  ['outside', '链接指向当前笔记库以外的位置'],
  ['invalid', '链接格式有误'],
])
function webURL(target: string) {
  if (/^https?:\/\//i.test(target)) try { return new URL(target) } catch {}
  return undefined
}

function Embed({path, line, ancestors, open}: {path: string; line?: number; ancestors: string[]; open: Props['open']}) {
  const {revision} = useDesk()
  const [note, setNote] = useState<Document>(), [error, setError] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    readNote(path, ctl.signal)
      .then((n) => {
        if (!ctl.signal.aborted) setNote({...n, content: line ? section(n.content, n.headings || [], line) : frontmatter(n.content).body, headings: []})
      })
      .catch((e) => { if (!ctl.signal.aborted) setError(errorText(e)) })
    return () => ctl.abort()
  }, [path, line, revision])
  return (
    <span className="note-embed">
      <button className="reading-link" onClick={() => open(path)}>{note?.title || <span className="ui-meta">{path}</span>}</button>
      {error || (note && <Reading doc={note} open={open} ancestors={ancestors} />)}
    </span>
  )
}

// Only links without an indexed target need to follow workspace metadata changes.
function WikiLookup({target, label, origin, parent, resolve, missing}: {
  target: string; label: ReactNode; origin: string; parent?: string
  resolve: (path: string) => ReactNode; missing: boolean
}) {
  const desk = useDesk()
  if (desk) {
    const path = missing ? undefined : resolveWiki(target, origin, desk.nodes, desk.info.aliases)
    if (path) return resolve(path)
    if (path === null) return <span className="unresolved-link" title={tr('有多篇同名笔记，无法确定链接目标')}>{label}</span>
    return <button className="unresolved-link" title={tr('新建 {0}', target)} onClick={() => desk.missing(target, origin, parent)}>{label}</button>
  }
  return <span className="unresolved-link" title={missing ? tr('找不到这篇笔记') : target}>{label}</span>
}

function NoteTag({tag}: {tag: string}) {
  const desk = useDesk()
  return <button className="reading-tag" onClick={() => desk?.searchTag(tag.slice(1))}>{tag}</button>
}

const noAncestors: string[] = []
export function Reading({doc, open, children, properties, toggleTask, block, live, messageLink, ancestors = noAncestors}: Props) {
  const locale = getLocale()
  const desk = useDesk()
  const marks = useContext(MarkRequest)
  const excerpts = useExcerpts()
  const nested = ancestors.length > 0, article = useRef<HTMLElement>(null), outline = useRef<HTMLDetailsElement>(null)
  const headings = doc.headings || []
  const body = useMemo(() => {
    const {body: source} = frontmatter(doc.content), tokens = live?.tokens ?? (source.trim() ? lex(source) : [])
    return {
      start: doc.content.length - source.length, spans: blockSpans(doc.content, source, tokens), tokens,
      tasks: taskOffsets(source, tokens).map((i) => (i < 0 ? -1 : i + doc.content.length - source.length)),
    }
  }, [doc.content, live?.tokens])
  const byRaw = useMemo(() => new Map((doc.links || []).map((l) => [l.kind + '\0' + l.raw.trim(), l])), [doc.links])

  let taskIndex = 0
  function jumpTo(index: number) {
    const target = article.current && headingTargets(article.current, headings)[index]
    if (!target) return
    if (outline.current) outline.current.open = false
    const viewport = target.closest<HTMLElement>('.note-scroll')
    if (viewport) viewport.scrollTop = headingOffset(viewport, target) - 12
    else target.scrollIntoView({block: 'start'})
    target.focus({preventScroll: true})
    return target
  }

  function link(target: string, label: ReactNode, key: number, kind: string, raw?: string) {
    // AI messages may link to indexed notes but must not load local embeds or create notes.
    if (messageLink && !webURL(target)) {
      const path = messageLink(target)
      return path ? <button type="button" className="reading-link" key={key} title={path} onClick={() => open(path)}>{label}</button>
        : <span key={key} title={target}>{label}</span>
    }
    if (target.startsWith('/') && !target.startsWith('//') && target.includes('wuwei-mark=')) {
      const [raw, fragment] = target.split('#')
      const id = new URLSearchParams(fragment).get('wuwei-mark')
      let path = ''
      try { path = decodeURIComponent(raw.slice(1)) } catch { return <span key={key}>{label}</span> }
      if (id && /\.(md|pdf)$/i.test(path) && !path.split('/').some(p => !p || p === '..' || p === '.') && !/[\\:]/.test(path))
        return <button className="reading-link" key={key} onClick={() => {
          open(path)
          marks.select?.({group: desk.groupId, path, id})
        }}>{label}</button>
    }
    if (/\.pdf([?#]|$)/i.test(target) && !webURL(target)) {
      const pdf = pdfLink(doc.path, target, kind === 'embed' || kind === 'wikilink')
      return pdf ? <button className="reading-link" key={key} title={pdf} data-pdf-source={target.includes('&xy=') ? target.split('#')[1] : undefined} onClick={e => {
        const block = e.currentTarget.closest('blockquote')
        open(pdf)
        excerpts?.preview(block ? pdfExcerpt(block) : undefined)
      }}>{label || target}</button>
        : <span className="unresolved-link" key={key} title={target}>{label || target}</span>
    }
    if ((kind === 'image' || kind === 'embed' || kind === 'markdown') && !/^https?:/i.test(target)) {
      if (/\.(png|jpe?g|webp|gif)([?#]|$)/i.test(target))
        return <Asset key={key} origin={doc.path} target={target} wiki={kind === 'embed'} raw={raw} label={typeof label === 'string' && label !== target ? label : ''} />
    }
    const ref = byRaw.get(kind + '\0' + target.trim()) ?? (kind === 'wikilink' ? byRaw.get('property\0' + target.trim()) : undefined)
    const resolved = (path: string) => {
      if (kind === 'embed' && !ancestors.includes(path) && path !== doc.path && ancestors.length < 3 && (!target.includes('#') || ref?.targetLine))
        return <Embed key={path + '#' + key} path={path} line={ref?.targetLine} open={open} ancestors={[...ancestors, doc.path]} />
      const index = path === doc.path && ref?.targetLine ? headings.findIndex((h) => h.line === ref.targetLine) : -1
      return (
        <button className="reading-link" key={key} data-note-path={index < 0 ? path : undefined} title={path + (ref?.fragment ? '#' + ref.fragment : '')}
          aria-description={index >= 0 ? tr('跳至本文 · {0}', headings[index].text) : tr('在画布中打开 · {0}', path.split('/').pop())}
          onClick={() => (index >= 0 ? jumpTo(index) : open(path))}>{label}</button>
      )
    }
    if (ref?.target && ref.status === 'resolved') return resolved(ref.target)
    if ((!ref || ref.status === 'missing') && (kind === 'wikilink' || kind === 'embed'))
      return <WikiLookup key={key} target={target} label={label} origin={doc.path} parent={ancestors[0]} resolve={resolved} missing={!!ref} />
    if (ref) {
      return <span className="unresolved-link" key={key} title={tr(unresolved.get(ref.status) || '当前索引未解析此链接') + ' · ' + target}>{label}</span>
    }
    const url = webURL(target)
    return url ? (
      <a key={key} href={url.href} target="_blank" rel="noopener noreferrer" title={url.href}
        aria-description={(native ? tr('在默认浏览器中打开') : tr('在新标签页中打开')) + ' · ' + url.host}>{label}<Icon name="outgoing" /></a>
    ) : <span key={key}>{label}</span>
  }

  const text = (value: string) => value.split(/((?<![\p{L}\p{N}_/])#[\p{L}\p{N}_/-]+)/gu).map((part, i) =>
    i % 2 && !/^#\p{N}+$/u.test(part) ? <NoteTag key={i} tag={part} /> : part
  )

  function nodes(parts: Token[] | undefined, insideLink = false): ReactNode {
    return parts?.map((t, i): ReactNode => {
      switch (t.type) {
        case 'wiki': {
          if (insideLink) return t.raw
          const embed = t.raw.startsWith('!'), [target, ...alias] = t.raw.slice(embed ? 3 : 2, -2).split('|')
          return link(target, alias.join('|').trim() || target, i, embed ? 'embed' : 'wikilink', t.raw)
        }
        case 'formula': {
          const isBlock = t.raw.startsWith('$$')
          return <Formula key={i} value={t.raw.trim().slice(isBlock ? 2 : 1, isBlock ? -2 : -1)} block={isBlock} />
        }
        case 'def': case 'checkbox': case 'space': return null
        case 'heading': { const Tag = headingTags[t.depth as number] || 'h3'; return <Tag key={i} tabIndex={-1}>{nodes(t.tokens)}</Tag> }
        case 'paragraph': return <p key={i}>{nodes(t.tokens)}</p>
        case 'strong': return <strong key={i}>{nodes(t.tokens, insideLink)}</strong>
        case 'em': return <em key={i}>{nodes(t.tokens, insideLink)}</em>
        case 'del': return <del key={i}>{nodes(t.tokens, insideLink)}</del>
        case 'blockquote': {
          const callout = t.text.match(/^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)\n?/)
          if (!callout) return <blockquote key={i}>{nodes(t.tokens)}</blockquote>
          const [, kind, fold, title] = callout, inner = nodes(lex(t.text.slice(callout[0].length)))
          return (
            <aside key={i} className="callout" data-kind={kind.toLowerCase()}>
              {fold ? <details open={fold === '+'}><summary>{title || kind}</summary>{inner}</details> : <><strong>{title || kind}</strong>{inner}</>}
            </aside>
          )
        }
        case 'code': return <CodeBlock key={i} code={t.text} language={t.lang || ''} />
        case 'codespan': return <code key={i}>{t.text}</code>
        case 'link': return link(t.href, t.text && nodes(t.tokens, true), i, 'markdown')
        case 'image': return insideLink ? t.text : link(t.href, t.text || t.href, i, 'image', t.raw)
        case 'br': return <br key={i} />
        case 'hr': return <hr key={i} />
        case 'list': {
          const list = t.items.map((item: {tokens: Token[]; task?: boolean; checked?: boolean}, j: number) => {
            const at = item.task ? body.tasks[taskIndex++] : -1
            return (
              <li key={j}>
                {item.task && (
                  <input type="checkbox" checked={!!item.checked} disabled={!toggleTask || nested || !(at >= 0)} aria-label={tr('切换任务状态')}
                    onChange={() => toggleTask?.(at, !item.checked)} />
                )}
                {nodes(item.tokens)}
              </li>
            )
          })
          return t.ordered ? <ol key={i} start={Number(t.start) || 1}>{list}</ol> : <ul key={i}>{list}</ul>
        }
        case 'table':
          return (
            <div className="reading-table" key={i}>
              <table>
                <thead><tr>{t.header.map((c: {tokens: Token[]}, j: number) => <th key={j}>{nodes(c.tokens)}</th>)}</tr></thead>
                <tbody>{t.rows.map((row: {tokens: Token[]}[], j: number) => <tr key={j}>{row.map((c, k) => <td key={k}>{nodes(c.tokens)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )
        case 'text': return <span key={i}>{t.tokens ? nodes(t.tokens, insideLink) : insideLink ? t.text : text(t.text)}</span>
        case 'escape': case 'html': return <span key={i}>{t.text}</span>
        default: return <span key={i}>{t.raw}</span>
      }
    })
  }

  // A caret move only changes which blocks surround the editor.
  const rendered = useMemo(() => {
    taskIndex = 0
    const all = nodes(body.tokens) as ReactNode[]
    if (!block) return all
    return all.map((node, i) => {
      const span = body.spans[i]
      return node && span ? block(node, span, i) : node
    })
  }, [body, block, toggleTask, open, byRaw, doc.path, doc.headings, ancestors, marks, excerpts, desk?.groupId, messageLink, locale])

  function renderBody() {
    const receiver = excerpts?.receiver
    const anchor = !live && block && !nested && receiver?.path === doc.path && receiver.point.content === doc.content
      ? receiver.point.at : undefined
    if (!live && !body.tokens.length && (!block || body.start === doc.content.length) && anchor === undefined) return <>{properties}{children}</>
    if (!block) return rendered
    const before: ReactNode[] = [], after: ReactNode[] = []
    const title = body.tokens[0]?.type === 'heading' && body.tokens[0].depth === 1
    if (!title && properties) before.push(properties)
    function space(list: ReactNode[], end?: number, next?: number) {
      const gap = doc.content.slice(end ?? body.start, next)
      const rows = blankRows(gap, end === undefined, next === undefined)
      if (anchor !== undefined && anchor >= (end ?? body.start) && anchor <= (next ?? doc.content.length)) {
        const offset = doc.content.slice(end ?? body.start, anchor).split('\n').length - 1
        const row = Math.min(rows, Math.max(0, offset - (end === undefined ? 0 : 2)))
        list.push(<div key="anchor" className="excerpt-anchor" aria-hidden="true" style={{top:row + 'lh'}} />)
      }
      // 光标和相邻正文只有一个换行时，不再额外增加段距。
      const adjacent = next !== undefined && live && live.from === live.to && (next === live.from || end === live.to) && gap === '\n'
      if (!rows && !adjacent) return
      list.push(<div key={'gap-' + end} className="reading-gap" aria-hidden="true"
        data-gap-start={end} data-rows={rows} style={{height: rows + 'lh'}} />)
    }
    let beforeEnd: number | undefined, afterEnd = live?.to
    rendered.forEach((node, i) => {
      const span = body.spans[i]
      if (!node) return
      if (!live || !span || span.end < live.from) {
        if (span) { space(before, beforeEnd, span.start); beforeEnd = span.end }
        before.push(node)
        if (i === 0 && title && properties) before.push(properties)
      } else if (span.start > live.to) {
        space(after, afterEnd, span.start)
        after.push(node)
        afterEnd = span.end
      }
    })
    space(before, beforeEnd, live?.from)
    if (live) space(after, afterEnd)
    // Keep the same editor DOM node mounted as the caret changes paragraphs.
    return <>{before}{live?.editor}{after}</>
  }

  return (
    <article className="reading" ref={article}>
      {!nested && headings.length > 0 && <NoteOutline article={article} headings={headings} title={doc.title || doc.path} jumpTo={jumpTo} />}
      {headings.length >= 4 && (
        <details className="reading-outline" ref={outline}>
          <summary>{tr('本文目录（{0}）', headings.length)}</summary>
          <ol>{headings.map((h, i) => <li key={h.line}><button className="reading-link" onClick={() => jumpTo(i)}>{h.text || tr('第 {0} 行', h.line)}</button></li>)}</ol>
        </details>
      )}
      {renderBody()}
    </article>
  )
}
