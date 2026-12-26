import {useEffect, useRef, useState, type RefObject} from 'react'
import {MarkButtons, MarkPanel, useAnnotations} from './Annotations'
import {findQuote, markColor} from './annotationModel'
import {tr} from './i18n'
import type {Annotation} from './mygo'

type Anchor = Pick<Annotation, 'quote' | 'line' | 'offset' | 'context'>

function blockOf(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.inline-block[data-source-line]')
}

function blocksIn(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('.reading > .inline-block[data-source-line]'))
}

function offsetIn(block: HTMLElement, node: Node, offset: number) {
  const before = document.createRange()
  before.selectNodeContents(block)
  before.setEnd(node, offset)
  return before.toString().length
}

export function selectedAnchor(root: HTMLElement): Anchor | undefined {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const first = blockOf(range.startContainer), last = blockOf(range.endContainer)
  if (!first || !last || !root.contains(first) || !root.contains(last)) return
  const selected = [first]
  if (first !== last) {
    const blocks = blocksIn(root)
    selected.push(...blocks.slice(blocks.indexOf(first) + 1, blocks.indexOf(last) + 1))
  }
  // Embedded notes have separate membership and must not be quoted as the host.
  if (selected.some(b => b.querySelector('.inline-source,.note-embed'))) return
  const offset = offsetIn(first, range.startContainer, range.startOffset)
  const end = offsetIn(last, range.endContainer, range.endOffset)
  const text = selected.map(b => b.textContent).join('\n')
  const quote = text.slice(offset, text.length - last.textContent.length + end)
  const context = text.slice(Math.max(0, offset - 120), offset) + ' […] ' + text.slice(offset + quote.length, offset + quote.length + 120)
  if (quote.trim()) return {quote, context, line: Number(first.dataset.sourceLine), offset}
  return
}

function textPoint(block: HTMLElement, offset: number) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length
    if (offset <= length) return {node, offset}
    offset -= length
  }
  return
}

// After a Markdown edit, accept a moved quote only if the match is unique.
// Never guess between identical passages or edit the source to insert markup.
function locate(blocks: HTMLElement[], text: string, mark: Annotation) {
  let at = 0, start = -1
  for (const b of blocks) {
    if (Number(b.dataset.sourceLine) === mark.line && (mark.offset ?? 0) <= b.textContent.length) {
      start = at + (mark.offset ?? 0)
      break
    }
    at += b.textContent.length + 1
  }
  if (start < 0 || !text.startsWith(mark.quote, start)) {
    start = findQuote(text, mark)
    if (start < 0) return
  }
  const end = start + mark.quote.length
  at = 0
  const r = document.createRange()
  for (const b of blocks) {
    const limit = at + b.textContent.length
    if (start <= limit && end >= at) {
      if (b.querySelector('.inline-source,.note-embed')) return
      if (start >= at) {
        const p = textPoint(b, start - at)
        if (!p) return
        r.setStart(p.node, p.offset)
      }
      if (end <= limit) {
        const p = textPoint(b, end - at)
        if (!p) return
        r.setEnd(p.node, p.offset)
        return r
      }
    }
    at = limit + 1
  }
  return
}

export function NoteAnnotations({path, panel, active}: {path: string; panel: RefObject<HTMLDivElement | null>; active: boolean}) {
  const state = useAnnotations(path, () => window.getSelection()?.removeAllRanges())
  const {marks} = state
  const [locations, setLocations] = useState(new Map<string, {top: number; visible: boolean}>())
  const [anchor, setAnchor] = useState<Anchor>()
  const ranges = useRef(new Map<Annotation, Range>())
  useEffect(() => {
    const root = panel.current!
    const select = () => setAnchor(selectedAnchor(root))
    document.addEventListener('selectionchange', select)
    return () => document.removeEventListener('selectionchange', select)
  }, [panel])

  // 拖入标签区会重新挂载笔记。缓存的标注可能先于后面的正文面板就绪。
  useEffect(() => {
    if (!marks.length || !panel.current) return
    const root = panel.current
    const active = ranges.current
    function clear() {
      for (const [m, r] of active) {
        CSS.highlights.get('mark-' + markColor(m))?.delete(r)
        CSS.highlights.get('mark-flash')?.delete(r)
      }
      active.clear()
    }
    function measure() {
      const bounds = root.getBoundingClientRect()
      if (!bounds.height) return
      const locations = new Map<string, {top: number; visible: boolean}>()
      for (const [m, r] of active) {
        const rect = r.getBoundingClientRect()
        const top = (root.scrollTop + (rect.top - bounds.top) * root.offsetHeight / bounds.height) / root.scrollHeight
        locations.set(m.id, {top, visible: rect.bottom >= bounds.top && rect.top <= bounds.bottom})
      }
      setLocations(locations)
    }
    function paint() {
      clear()
      const blocks = blocksIn(root)
      const text = blocks.map(b => b.textContent).join('\n')
      for (const m of marks) {
        const r = locate(blocks, text, m)
        if (!r) continue
        const name = 'mark-' + markColor(m)
        if (!CSS.highlights.has(name)) CSS.highlights.set(name, new Highlight())
        CSS.highlights.get(name)!.add(r)
        if (state.flash === m.id) {
          if (!CSS.highlights.has('mark-flash')) CSS.highlights.set('mark-flash', new Highlight())
          CSS.highlights.get('mark-flash')!.add(r)
        }
        active.set(m, r)
      }
      measure()
    }
    paint()
    // Inline editing and find-in-note can replace individual text nodes.
    const observer = new MutationObserver(paint)
    observer.observe(root, {childList: true, characterData: true, subtree: true})
    const resize = new ResizeObserver(measure)
    resize.observe(root)
    root.addEventListener('scroll', measure)
    return () => { observer.disconnect(); resize.disconnect(); root.removeEventListener('scroll', measure); clear() }
  }, [panel, marks, state.flash])

  useEffect(() => {
    const root = panel.current!
    function click(e: MouseEvent) {
      if (!window.getSelection()?.isCollapsed || (e.target as Element).closest('button,a,input,textarea')) return
      for (const [mark, range] of ranges.current) {
        if (Array.from(range.getClientRects()).some(r => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) {
          e.stopPropagation()
          state.edit(mark)
          break
        }
      }
    }
    root.addEventListener('click', click, true)
    return () => root.removeEventListener('click', click, true)
  }, [panel, state])

  return <>
    <MarkButtons state={state} active={active} panel={panel} selected={!!anchor} capture={action => state.begin(anchor!, action)} />
    <MarkPanel state={state} active={active} position={m => locations.get(m.id)?.top ?? 0} visible={m => !!locations.get(m.id)?.visible} jump={mark => {
      const range = ranges.current.get(mark)
      if (!range) { state.setIssue(tr('原文已变化，无法定位标注')); return }
      const root = panel.current!
      const bounds = root.getBoundingClientRect()
      root.scrollTop += (range.getBoundingClientRect().top - bounds.top) * root.offsetHeight / bounds.height - 32
    }} />
  </>
}
