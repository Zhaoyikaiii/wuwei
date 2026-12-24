import {syntaxTree} from '@codemirror/language'
import {deleteMarkupBackward, insertNewlineContinueMarkupCommand, markdown, markdownLanguage} from '@codemirror/lang-markdown'
import {Prec, type EditorState, type Range, type StateCommand} from '@codemirror/state'
import {Decoration, keymap, ViewPlugin, WidgetType, type EditorView, type ViewUpdate} from '@codemirror/view'
import {tr} from './i18n.ts'
import {liveBlock, previewDocument} from './livePreview.ts'

const nextItem = insertNewlineContinueMarkupCommand({nonTightLists: false})
export const continueList: StateCommand = ({state, dispatch}) => nextItem({
  state,
  dispatch(tr) {
    // A single newline after a list is a lazy continuation of the last item.
    // Separate the new paragraph when Enter removes the final level of markup.
    const at = tr.newSelection.main.head, line = tr.newDoc.lineAt(at)
    if (tr.newSelection.ranges.length === 1 && tr.newDoc.length < state.doc.length &&
        !line.length && line.number > 1 && tr.newDoc.line(line.number - 1).text.trim()) {
      dispatch(state.update({changes: tr.changes}, {
        sequential: true, changes: {from: at, insert: '\n'}, selection: {anchor: at + 1},
        userEvent: 'input', scrollIntoView: true,
      }))
    } else dispatch(tr)
  },
})

export const previewMarkdown = [
  markdown({base: markdownLanguage, addKeymap: false}),
  Prec.high(keymap.of([{key: 'Enter', run: continueList}, {key: 'Backspace', run: deleteMarkupBackward}])),
]

const hidden = Decoration.replace({})
const code = Decoration.mark({class: 'cm-preview-code'})
const link = Decoration.mark({class: 'cm-preview-link'})

class ListMarker extends WidgetType {
  readonly label: string
  constructor(label: string) { super(); this.label = label }
  eq(other: ListMarker) { return this.label === other.label }
  toDOM() {
    const marker = document.createElement('span')
    marker.className = 'cm-preview-marker'
    marker.textContent = this.label
    return marker
  }
  ignoreEvent() { return false }
}

class TaskBox extends WidgetType {
  readonly checked: boolean
  constructor(checked: boolean) { super(); this.checked = checked }
  eq(other: TaskBox) { return this.checked === other.checked }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', tr('切换任务状态'))
    box.addEventListener('mousedown', e => e.preventDefault())
    box.addEventListener('change', () => {
      // The widget can outlive edits earlier in the list. Resolve its position
      // against the current document, keeping the writer's caret in place.
      const start = view.posAtDOM(box)
      if (!/^\[[ xX]\]$/.test(view.state.sliceDoc(start, start + 3))) return
      view.dispatch({changes: {from: start + 1, to: start + 2, insert: box.checked ? 'x' : ' '}, userEvent: 'input'})
    })
    return box
  }
}

export function inlineDecorations(state: EditorState) {
  const tree = syntaxTree(state), block = state.field(liveBlock)
  const selection = state.selection.main
  const touches = (from: number, to: number) => selection.from <= to && selection.to >= from
  const ranges: Range<Decoration>[] = []
  const numbers = new Map<number, number>()
  if (block.from === block.to && selection.empty && !state.doc.lineAt(block.from).length) {
    ranges.push(Decoration.line({attributes: {'data-write-hint': tr('输入 / 插入内容或模板')}}).range(block.from))
  }
  // Match the reader's paragraph margin while the selection crosses blocks.
  // Blank lines inside a list or fenced code block keep their normal height.
  if (selection.to > state.doc.lineAt(selection.from).to) {
    const {blocks} = previewDocument(state.doc)
    for (let i = 1; i < blocks.length && blocks[i].from <= block.to; i++) {
      const gap = blocks[i - 1].to + 1
      if (gap > block.from && gap + 1 === blocks[i].from) {
        ranges.push(Decoration.line({class: 'cm-preview-gap'}).range(gap))
      }
    }
  }

  // Keep replacements out of the selection. Markdown stays intact for keyboard
  // navigation, copy, undo and IME, including when a selection crosses blocks.
  tree.iterate({from: block.from, to: block.to, enter(n): false | void {
    const {name, from, to} = n
    if (name === 'FencedCode' || name === 'CodeBlock' || name === 'Image' || name === 'HTMLBlock') return false
    if (from < block.from || to > block.to) return
    if (name === 'ListItem') {
      const item = n.node, marker = item.getChild('ListMark')
      if (!marker) return
      const line = state.doc.lineAt(marker.from), parent = item.parent
      let label = '•'
      if (parent?.name === 'OrderedList') {
        const ordinal = numbers.get(parent.from) ?? parseInt(state.sliceDoc(marker.from, marker.to), 10)
        numbers.set(parent.from, ordinal + 1)
        label = ordinal + '.'
      }
      if (touches(line.from, line.to)) return
      const task = item.getChild('Task')?.getChild('TaskMarker')
      const plain = !state.sliceDoc(line.from, marker.from).trim()
      if (plain) {
        let depth = 1
        for (let ancestor = parent?.parent; ancestor; ancestor = ancestor.parent) {
          if (ancestor.name === 'ListItem') depth++
        }
        ranges.push(Decoration.line({
          class: 'cm-preview-item', attributes: {style: '--item-indent:' + 1.45 * depth + 'em'},
        }).range(line.from))
      }
      const after = (end: number) => end + (/^[ \t]/.test(state.sliceDoc(end, end + 1)) ? 1 : 0)
      ranges.push(Decoration.replace({widget: new ListMarker(label)}).range(plain ? line.from : marker.from, after(marker.to)))
      if (task && task.to <= line.to) {
        const checked = state.sliceDoc(task.from + 1, task.from + 2) !== ' '
        ranges.push(Decoration.replace({widget: new TaskBox(checked)}).range(task.from, after(task.to)))
      }
      return
    }
    if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough' || name === 'InlineCode') {
      if (touches(from, to)) return
      const first = n.node.firstChild, last = n.node.lastChild
      if (!first || !last || first.to >= last.from) return
      ranges.push(hidden.range(from, first.to), hidden.range(last.from, to))
      if (name === 'InlineCode') ranges.push(code.range(first.to, last.from))
      return
    }
    if (name === 'Link' || name === 'Autolink') {
      // Lezer parses the inner [target|alias] of a Wuwei wikilink as a Link.
      const wiki = from > block.from && to < block.to && state.sliceDoc(from - 1, from) === '[' &&
        state.sliceDoc(to, to + 1) === ']' && state.sliceDoc(Math.max(0, from - 2), from - 1) !== '\\'
      const start = wiki ? from - 1 : from, end = wiki ? to + 1 : to
      if (touches(start, end) || state.doc.lineAt(start).to < end) return
      const marks = n.node.getChildren('LinkMark')
      if (marks.length < 2 || (!wiki && name === 'Link' && marks.length < 4)) return
      const labelEnd = marks[1].from
      const bar = wiki ? state.sliceDoc(from + 1, labelEnd).indexOf('|') : -1
      const labelStart = bar < 0 ? from + 1 : from + bar + 2
      if (labelStart >= labelEnd) return
      const style = wiki ? Decoration.mark({class: 'cm-preview-link', attributes: {
        'data-wiki': state.sliceDoc(from + 1, labelEnd).split('|')[0],
      }}) : link
      ranges.push(hidden.range(start, labelStart), style.range(labelStart, labelEnd), hidden.range(labelEnd, end))
    }
  }})
  return Decoration.set(ranges, true)
}

export const inlinePreview = ViewPlugin.fromClass(class {
  decorations: ReturnType<typeof inlineDecorations>
  constructor(view: EditorView) { this.decorations = inlineDecorations(view.state) }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = inlineDecorations(update.state)
    }
  }
}, {decorations: plugin => plugin.decorations})
