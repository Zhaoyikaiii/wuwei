import {EditorSelection, EditorState, StateEffect, StateField, Transaction, findClusterBreak, Text} from '@codemirror/state'
import {Decoration, keymap, type EditorView, type ViewUpdate} from '@codemirror/view'
import {invertedEffects} from '@codemirror/commands'
import {blockSpans, lex} from './markdown.ts'
import {frontmatter} from './vault.ts'

export const normalize = (s: string) => s.replace(/\r\n/g, '\n')
export const cursorKey = (root: string, path: string) => 'wuwei.cursor.v1.' + JSON.stringify([root, path])

function paragraphGap(text: string) {
  return !text.trim() || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'
}

// CodeMirror counts LF as one character. Keep the YAML and BOM outside its undo history.
export function writingBody(content: string, append: boolean) {
  const {body} = frontmatter(content)
  const header = content.slice(0, content.length - body.length)
  const lineBreak = (body.includes('\n') ? body : content).includes('\r\n') ? '\r\n' : '\n'
  const prefix = header && header !== '\uFEFF' && !header.endsWith('\n') ? header + lineBreak : header
  const text = normalize(body)
  const mixed = body.includes('\r\n') && /(^|[^\r])\n/.test(body)
  const gap = append ? paragraphGap(text) : ''
  function full(value: string) {
    if (value === text) return content
    if (!mixed) return prefix + value.replaceAll('\n', lineBreak)
    // Preserve line endings on either side of an edit in mixed LF/CRLF notes.
    const old = body.split('\n'), next = value.split('\n')
    let end = old.length - 1, i = next.length - 1
    while (i >= 0 && end >= 0 && next[i] === old[end].replace(/\r$/, '')) next[i--] = old[end--]
    return prefix + next.map((line, n) => {
      if (n > i || n === next.length - 1) return line
      return n <= end && n < old.length - 1 && !old[n].endsWith('\r') ? line : line + '\r'
    }).join('\n')
  }
  return {
    doc: Text.of((text + gap).split('\n')), gap: gap.length, offset: normalize(prefix).length, prefix: normalize(prefix),
    full,
  }
}

// Keep the final blank paragraph out of the draft until the user writes in it.
const setGap = StateEffect.define<number>()
export const pendingGap = StateField.define<number>({
  create: () => 0,
  update(size, tr) {
    for (const effect of tr.effects) if (effect.is(setGap)) return effect.value
    const end = tr.startState.doc.length
    return size && tr.changes.touchesRange(end - size + 1, end) ? 0 : size
  },
  provide: field => invertedEffects.of(tr => {
    const size = tr.startState.field(field)
    return size && !tr.state.field(field) ? [setGap.of(size)] : []
  }),
})

export function draftBody(state: EditorState) {
  const end = state.doc.length - (state.field(pendingGap, false) || 0)
  const slot = emptySlot(state)
  if (slot) return state.sliceDoc(0, slot.at - slot.before) + state.sliceDoc(slot.at + slot.after, end)
  return state.sliceDoc(0, end)
}

export function appendParagraph(view: EditorView) {
  const {doc} = view.state, insert = paragraphGap(doc.toString())
  view.dispatch({
    changes: insert ? {from: doc.length, insert} : undefined,
    effects: insert ? setGap.of(insert.length) : undefined,
    selection: {anchor: doc.length + insert.length}, scrollIntoView: true,
    annotations: Transaction.addToHistory.of(false),
  })
  view.focus()
}

// Put separators in the editor before typing. Changing the DOM around the
// first composition update would interrupt an IME. Keep an empty slot out
// of the saved draft, including after undo or a cancelled composition.
interface Slot {at: number; before: number; after: number}
const setSlot = StateEffect.define<Slot>({
  map: (slot, changes) => ({...slot, at: changes.mapPos(slot.at)}),
})
function emptySlot(state: EditorState): Slot | undefined {
  const slot = state.field(betweenParagraphs, false)
  if (!slot || slot.at < slot.before || slot.at + slot.after > state.doc.length) return
  if (state.doc.lineAt(slot.at).length) return
  return slot
}

export function draftPosition(state: EditorState) {
  const slot = emptySlot(state)
  return slot ? slot.at - slot.before : state.selection.main.head
}

export const betweenParagraphs = StateField.define<Slot | undefined>({
  create: () => undefined,
  update(slot, tr) {
    for (const effect of tr.effects) if (effect.is(setSlot)) return effect.value
    if (!slot) return
    const at = tr.changes.mapPos(slot.at)
    const line = tr.newDoc.lineAt(tr.newSelection.main.head)
    if (line.from !== at || !tr.newSelection.main.empty) return
    return {...slot, at}
  },
  provide: field => [
    invertedEffects.of(tr => {
      const slot = tr.startState.field(field)
      return slot && tr.docChanged && (emptySlot(tr.startState) || !tr.state.field(field)) ? [setSlot.of(slot)] : []
    }),
    EditorState.transactionFilter.of(tr => {
      const slot = emptySlot(tr.startState)
      if (!slot || !tr.selection || tr.changes.touchesRange(slot.at)) return tr
      const at = tr.changes.mapPos(slot.at)
      if (tr.newSelection.main.empty && tr.newSelection.main.head === at) return tr
      // Moving away without typing should also restore the original source
      // for subsequent edits, selections and copy.
      return [tr, {
        changes: {from: at - slot.before, to: at + slot.after}, sequential: true,
        annotations: Transaction.addToHistory.of(false),
      }]
    }),
  ],
})

export function openGap(view: EditorView) {
  const {doc, selection} = view.state, pos = selection.main.head
  if (!pos || pos >= doc.length || doc.lineAt(pos).length) return
  const block = view.state.field(liveBlock)
  if (block.from !== block.to) return
  const before = doc.lineAt(pos - 1).length ? 1 : 0, after = doc.lineAt(pos + 1).length ? 1 : 0
  if (!before && !after) return
  const at = pos + before
  view.dispatch({
    changes: {from: pos, insert: '\n'.repeat(before + after)},
    selection: {anchor: at}, effects: setSlot.of({at, before, after}),
    annotations: Transaction.addToHistory.of(false), scrollIntoView: true,
  })
}

function backFromGap(view: EditorView) {
  const {state} = view, gap = state.field(pendingGap), sel = state.selection.main
  const slot = emptySlot(state)
  if (slot && !view.composing) {
    const prev = adjacentLine(state.doc, slot.at, -1)
    if (prev === undefined) return false
    view.dispatch({selection: {anchor: state.doc.lineAt(prev).to}, userEvent: 'select', scrollIntoView: true})
    return true
  }
  const end = state.doc.length - gap
  if (!gap || view.composing || !sel.empty || sel.head <= end) return false
  const anchor = end && state.sliceDoc(end - 1, end) === '\n' ? end - 1 : end
  view.dispatch({selection: {anchor}, userEvent: 'select', scrollIntoView: true})
  return true
}

export type ActiveBlock = {from: number; to: number; heading?: number}

// A CodeMirror document is immutable. Reuse one parse for navigation and rendering,
// and let it go with the document when the text changes.
function parsePreview(doc: Text) {
  const text = doc.toString(), tokens = lex(text)
  const spans = blockSpans(text, text, tokens)
  const blocks: ActiveBlock[] = []
  spans.forEach((span, i) => {
    if (!span || tokens[i].type === 'space') return
    const block: ActiveBlock = {from: span.start, to: span.end}
    if (tokens[i].type === 'heading') block.heading = tokens[i].depth
    // Marked may put a new item's trailing spaces in a separate space token.
    if (tokens[i].type === 'list') block.to = doc.lineAt(block.to).to
    blocks.push(block)
  })
  return {text, tokens, blocks}
}
const documents = new WeakMap<Text, ReturnType<typeof parsePreview>>()
export function previewDocument(doc: Text) {
  let parsed = documents.get(doc)
  if (!parsed) {
    parsed = parsePreview(doc)
    documents.set(doc, parsed)
  }
  return parsed
}

export function activeBlock(doc: Text, from: number, to: number): ActiveBlock {
  const {blocks} = previewDocument(doc)
  let low = 0, high = blocks.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (blocks[mid].to < from) low = mid + 1
    else high = mid
  }
  const first = blocks[low]
  if (first && from >= first.from && to <= first.to) return first
  for (let i = low; i < blocks.length && blocks[i].from <= to; i++) {
    from = Math.min(from, blocks[i].from)
    to = Math.max(to, blocks[i].to)
  }
  return {from: doc.lineAt(from).from, to: doc.lineAt(to).to}
}

function selectedBlock(state: EditorState) {
  const {from, to} = state.selection.main
  return activeBlock(state.doc, from, to)
}

// Keep off-screen paragraphs out of repeated caret layout measurements. An
// estimated height would shift scroll positions when resuming a long note.
export function deferParagraphs(body: HTMLElement) {
  if (!CSS.supports('contain-intrinsic-height', 'auto 1px')) return
  const paragraphs = Array.from(body.querySelectorAll<HTMLElement>(
    ':scope > .reading > .inline-block > p:not(:has(img,.note-embed,.formula,[aria-description]))',
  ))
  if (paragraphs.length < 100) return
  const width = body.clientWidth
  if (!width) return
  const heights = paragraphs.map(p => getComputedStyle(p).height)
  paragraphs.forEach((p, i) => {
    p.style.containIntrinsicHeight = 'auto ' + heights[i]
    p.style.contentVisibility = 'auto'
  })
  const resize = new ResizeObserver(() => { if (body.clientWidth !== width) reset() })
  resize.observe(body)
  function reset() {
    resize.disconnect()
    for (const p of paragraphs) {
      p.style.contentVisibility = ''
      p.style.containIntrinsicHeight = ''
    }
  }
  return reset
}

const word = /[\p{L}\p{N}，。！？、；：…]/u
const prose = /^[\p{L}\p{N}，。！？、；：… ]*$/u

// Reading renders everything outside this range. The editor keeps the entire body
// so selection, deletion, completion, paste and undo all cross block boundaries.
export const liveBlock = StateField.define<ActiveBlock>({
  create: selectedBlock,
  update(prev, tr) {
    const {from, to} = tr.newSelection.main
    if (!tr.docChanged && !tr.selection) return prev
    if (!tr.docChanged && from >= prev.from && to <= prev.to && tr.startState.selection.main.empty) return prev
    if (tr.docChanged && tr.startState.selection.main.empty) {
      // Ordinary typing inside a word cannot change Markdown block boundaries.
      let simple = true
      tr.changes.iterChanges((a, b, _c, _d, inserted) => {
        if (a <= prev.from || b > prev.to || !word.test(tr.startState.sliceDoc(a - 1, a)) ||
            !prose.test(inserted.toString()) ||
            !prose.test(tr.startState.sliceDoc(a, b))) simple = false
      })
      const end = prev.to + tr.newDoc.length - tr.startState.doc.length
      if (simple && from >= prev.from && to <= end) return {...prev, to: end}
    }
    return selectedBlock(tr.state)
  },
})

export function previewChanged(update: ViewUpdate) {
  const {startState, state, changes} = update
  const before = startState.field(liveBlock), after = state.field(liveBlock)
  if (before.heading !== after.heading || before.from !== after.from || before.to - startState.doc.length !== after.to - state.doc.length) return true
  return startState.doc.lines !== state.doc.lines ||
    (before.from > 0 && changes.touchesRange(0, before.from - 1)) ||
    (before.to < startState.doc.length && changes.touchesRange(before.to + 1, startState.doc.length))
}

const hidden = Decoration.replace({block: true})
export function previewDecorations(state: EditorState) {
  const {from, to} = state.field(liveBlock)
  const ranges = []
  if (from) ranges.push(hidden.range(0, from - 1))
  if (to < state.doc.length) ranges.push(hidden.range(to + 1, state.doc.length))
  return Decoration.set(ranges)
}

export function adjacentLine(doc: Text, pos: number, step: -1 | 1) {
  const line = doc.lineAt(pos)
  let number = line.number + step
  if (number < 1 || number > doc.lines) return
  while (!doc.line(number).text.trim() && number + step >= 1 && number + step <= doc.lines) number += step
  const next = doc.line(number)
  const column = Math.min(pos - line.from, next.length)
  if (!column || column === next.length) return next.from + column
  return next.from + findClusterBreak(next.text, findClusterBreak(next.text, column, false))
}

function vertical(step: -1 | 1, extend: boolean) {
  return (view: EditorView) => {
    const {state} = view, sel = state.selection.main
    if (view.composing || (!sel.empty && !extend)) return false
    const block = state.field(liveBlock)
    const edge = step < 0 ? block.from : block.to
    const line = state.doc.lineAt(sel.head)
    if (edge < line.from || edge > line.to) return false
    const caret = view.coordsAtPos(sel.head, sel.assoc || 1), boundary = view.coordsAtPos(edge, step < 0 ? 1 : -1)
    // Inline code and links may have different font metrics on the same row.
    if (caret && boundary && (caret.bottom <= boundary.top || boundary.bottom <= caret.top)) return false
    const pos = adjacentLine(state.doc, sel.head, step)
    if (pos === undefined) return false
    const goal = sel.goalColumn ?? (caret && caret.left - view.contentDOM.getBoundingClientRect().left)
    const target = state.doc.lineAt(pos)
    const head = goal == null ? pos : step < 0 ? target.to : target.from
    const range = extend ? EditorSelection.range(sel.anchor, head, goal ?? undefined, undefined, step)
      : EditorSelection.cursor(head, step, undefined, goal ?? undefined)
    view.dispatch({selection: EditorSelection.create([range]), userEvent: 'select', scrollIntoView: true})
    return true
  }
}

// The adjacent paragraph only has screen coordinates after React has placed
// the editor in it. Hit-test its nearest wrapped row at the original column.
export function revealCaret(view: EditorView) {
  const sel = view.state.selection.main, line = view.state.doc.lineAt(sel.head)
  const goal = sel.goalColumn
  if (goal !== undefined && sel.assoc && sel.head === (sel.assoc < 0 ? line.to : line.from)) {
    const row = view.coordsAtPos(sel.head, sel.assoc)
    const hit = row && view.posAndSideAtCoords({
      x: view.contentDOM.getBoundingClientRect().left + goal, y: (row.top + row.bottom) / 2,
    })
    if (hit && hit.pos >= line.from && hit.pos <= line.to && hit.pos !== sel.head) {
      const range = sel.empty ? EditorSelection.cursor(hit.pos, hit.assoc, undefined, goal)
        : EditorSelection.range(sel.anchor, hit.pos, goal, undefined, hit.assoc)
      view.dispatch({selection: EditorSelection.create([range]), userEvent: 'select', scrollIntoView: true})
      return
    }
  }
  view.dispatch({scrollIntoView: true})
}

export const previewKeys = keymap.of([
  {key: 'Backspace', run: backFromGap},
  {key: 'ArrowUp', run: vertical(-1, false), shift: vertical(-1, true)},
  {key: 'ArrowDown', run: vertical(1, false), shift: vertical(1, true)},
])
