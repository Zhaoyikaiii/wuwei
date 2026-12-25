import {EditorSelection, findClusterBreak, type EditorState, type SelectionRange} from '@codemirror/state'
import {EditorView} from '@codemirror/view'
import {activeBlock, liveBlock} from './livePreview.ts'

export function textOffset(block: Element, node: Node, offset: number, raw: string) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  let start = 0
  for (let run = walker.nextNode(); run; run = walker.nextNode()) {
    const text = run.textContent || ''
    const at = raw.indexOf(text, start)
    if (run === node) return at < 0 ? undefined : at + offset
    if (at >= 0) start = at + text.length
  }
  return undefined
}

export function clickedOffset(block: Element, x: number, y: number, raw: string) {
  const document = block.ownerDocument
  const point = document.caretPositionFromPoint?.(x, y)
  const range = !point && document.caretRangeFromPoint?.(x, y)
  const node = point?.offsetNode ?? (range ? range.startContainer : null)
  const offset = point?.offset ?? (range ? range.startOffset : 0)
  if (!node || node.nodeType !== Node.TEXT_NODE || !block.contains(node)) return raw.length
  return textOffset(block, node, offset, raw) ?? raw.length
}

function indexAfter(article: Element, y: number) {
  // Avoid forcing layout for every deferred paragraph in a long note.
  const children = article.children
  let low = 0, high = children.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (children[mid].getBoundingClientRect().top <= y) low = mid + 1
    else high = mid
  }
  return low
}

export function blockAfterGap(article: HTMLElement, y: number) {
  const {children} = article, low = indexAfter(article, y)
  const prev = children[low - 1], next = children[low]
  const block = '.inline-block,.inline-source,.reading-gap'
  if (prev?.matches(block) && next?.matches(block) && prev.getBoundingClientRect().bottom <= y) return next
  return undefined
}

// CodeMirror only lays out the active blocks. Outside them posAtCoords would
// return 0 or doc.length, even when the pointer is just one paragraph away.
function pointerPosition(view: EditorView, event: MouseEvent, headerLines: number, anchor?: number) {
  const {state, contentDOM} = view, {doc} = state, block = state.field(liveBlock)
  const rect = contentDOM.getBoundingClientRect()
  const panel = contentDOM.closest('.card-body-scroll')?.getBoundingClientRect()
  const x = Math.max(rect.left, Math.min(rect.right - 1, event.clientX))
  const y = panel ? Math.max(panel.top + 1, Math.min(panel.bottom - 1, event.clientY)) : event.clientY
  if (y >= rect.top && y <= rect.bottom) {
    const hit = view.posAndSideAtCoords({x, y}, false)
    const pos = Math.max(block.from, Math.min(block.to, hit.pos))
    // On the way back, don't turn a paragraph margin into a new editing line.
    if (anchor !== undefined && pos !== anchor && !doc.lineAt(pos).length && activeBlock(doc, pos, pos).to === pos) {
      return EditorSelection.cursor(pos + (pos < anchor ? 1 : -1))
    }
    return EditorSelection.cursor(pos, hit.assoc)
  }

  const above = y < rect.top
  const edge = EditorSelection.cursor(above ? block.from : block.to)
  const article = view.dom.closest('.reading')
  if (!article) return edge
  const index = indexAfter(article, y)
  const prev = article.children[index - 1]
  const target = !prev || (above && prev.getBoundingClientRect().bottom < y) ? article.children[index] : prev
  if (!target?.matches('.inline-block')) return edge
  const line = Number(target.getAttribute('data-source-line')) - headerLines
  if (!(line >= 1 && line <= doc.lines)) return edge
  const start = doc.line(line).from
  const {from, to} = activeBlock(doc, start, start)
  const bounds = target.getBoundingClientRect()
  if (y < bounds.top) return EditorSelection.cursor(from)
  if (y > bounds.bottom) return EditorSelection.cursor(to)
  const offset = clickedOffset(target, x, y, doc.sliceString(from, to))
  return EditorSelection.cursor(from + offset)
}

// Double- and triple-click drags use the same cross-block hit testing, but
// extend by whole words (including whitespace or punctuation runs) or lines.
function clickRange(state: EditorState, hit: SelectionRange, count: number) {
  if (count < 2) return hit
  const line = state.doc.lineAt(hit.head)
  if (count > 2) return EditorSelection.undirectionalRange(line.from, Math.min(line.to + 1, state.doc.length))
  if (!line.length) return hit
  const {text} = line, offset = hit.head - line.from
  const category = state.charCategorizer(hit.head)
  let from = offset && (hit.assoc < 0 || offset === line.length) ? findClusterBreak(text, offset, false) : offset
  let to = findClusterBreak(text, from)
  const kind = category(text.slice(from, to))
  while (from > 0) {
    const prev = findClusterBreak(text, from, false)
    if (category(text.slice(prev, from)) !== kind) break
    from = prev
  }
  while (to < text.length) {
    const next = findClusterBreak(text, to)
    if (category(text.slice(to, next)) !== kind) break
    to = next
  }
  return EditorSelection.undirectionalRange(line.from + from, line.from + to)
}

export function previewSelection(prefix: string) {
  const headerLines = prefix.split('\n').length - 1
  return EditorView.mouseSelectionStyle.of((view, event) => {
    if (event.button !== 0) return null
    let start = clickRange(view.state, pointerPosition(view, event, headerLines), event.detail)
    let original = view.state.selection
    return {
      update(update) {
        if (update.docChanged) {
          start = start.map(update.changes)
          original = original.map(update.changes)
        }
      },
      get(current, extend, multiple) {
        const anchor = extend ? original.main.anchor : start.head
        const hit = current === event ? start
          : clickRange(view.state, pointerPosition(view, current, headerLines, anchor), event.detail)
        if (extend) return original.replaceRange(original.main.extend(hit.from, hit.to, hit.assoc))
        const range = hit.from < start.from ? EditorSelection.range(start.to, hit.from)
          : hit.to > start.to ? EditorSelection.range(start.from, hit.to) : start
        return multiple ? original.addRange(range) : EditorSelection.create([range])
      },
    }
  })
}
