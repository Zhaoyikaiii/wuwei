import {EditorState, Prec, type StateCommand} from '@codemirror/state'
import {syntaxTree} from '@codemirror/language'
import {keymap, type Command} from '@codemirror/view'
import {acceptCompletion, closeBrackets, closeBracketsKeymap, completionStatus, type CompletionContext, type Completion, type CompletionSection} from '@codemirror/autocomplete'
import {undo, redo} from '@codemirror/commands'
import {tr, type Message} from './i18n.ts'

export function toggleMark(mark: string): StateCommand {
  return ({state, dispatch}) => {
    const {from, to} = state.selection.main, size = mark.length
    const kind = mark === '**' ? 'StrongEmphasis' : mark === '*' ? 'Emphasis' : mark === '~~' ? 'Strikethrough' : 'InlineCode'
    // Use parsed delimiter pairs so toggling italics inside **bold** adds
    // emphasis instead of stripping one star from the bold markers.
    let node = syntaxTree(state).resolveInner(from, 1)
    while (node.parent) {
      if (node.name === kind && node.to >= to && node.firstChild && node.lastChild) {
        const changes = state.changes([{from: node.from, to: node.firstChild.to}, {from: node.lastChild.from, to: node.to}])
        dispatch(state.update({changes, selection: state.selection.map(changes), scrollIntoView: true, userEvent: 'input.format'}))
        return true
      }
      node = node.parent
    }
    const emptyPair = from === to && from >= size && state.sliceDoc(from - size, from + size) === mark + mark
    const changes = emptyPair ? {from: from - size, to: from + size} : {from, to, insert: mark + state.sliceDoc(from, to) + mark}
    const delta = emptyPair ? -size : size
    dispatch(state.update({changes, selection: {anchor: from + delta, head: to + delta}, scrollIntoView: true, userEvent: 'input.format'}))
    return true
  }
}

export function insertLink(href = ''): StateCommand {
  return ({state, dispatch}) => {
    const {from, to} = state.selection.main
    const text = state.sliceDoc(from, to)
    if (text.includes('\n')) return false
    const label = text.replace(/([[\]\\])/g, '\\$1')
    const address = href.replaceAll('(', '%28').replaceAll(')', '%29')
    const insert = '[' + label + '](' + address + ')'
    const anchor = from + (href ? insert.length : label ? insert.length - 1 : 1)
    dispatch(state.update({changes: {from, to, insert}, selection: {anchor}, scrollIntoView: true, userEvent: 'input.format'}))
    return true
  }
}

function literal(state: EditorState, pos: number) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; ) {
    if (/^(FencedCode|CodeBlock|InlineCode|Link|Image|HTMLBlock|Frontmatter)$/.test(node.name)) return true
    if (!node.parent) break
    node = node.parent
  }
  return false
}

export function webAddress(text: string) {
  if (!/^https?:\/\/[^\s<>]+$/i.test(text)) return false
  try { new URL(text); return true } catch { return false }
}

export function pasteAddress(text: string): StateCommand {
  return target => {
    const {state} = target, {from, to} = state.selection.main
    const address = text.trim()
    if (from === to || literal(state, from + 1) || literal(state, to) || !webAddress(address)) return false
    return insertLink(address)(target)
  }
}

const heading: StateCommand = ({state, dispatch}) => {
  const line = state.doc.lineAt(state.selection.main.from), old = line.text.match(/^#{1,6} /)?.[0] || ''
  dispatch(state.update({changes: {from: line.from, to: line.from + old.length, insert: old === '## ' ? '' : '## '}}))
  return true
}
const fence = '\x60'.repeat(3)
const fenced: StateCommand = ({state, dispatch}) => {
  const {from, to} = state.selection.main, text = state.sliceDoc(from, to)
  const start = (from === state.doc.lineAt(from).from ? '' : '\n') + fence + '\n'
  const end = '\n' + fence + (to === state.doc.lineAt(to).to ? '' : '\n')
  const anchor = from + start.length
  dispatch(state.update({changes: {from, to, insert: start + text + end}, selection: {anchor, head: anchor + text.length}, scrollIntoView: true}))
  return true
}

export const inlineFormats: [Message, string, Command][] = [
  ['粗体', 'Mod-b', toggleMark('**')], ['斜体', 'Mod-i', toggleMark('*')],
  ['删除线', 'Mod-Shift-x', toggleMark('~~')], ['行内代码', 'Mod-e', toggleMark('\x60')],
  ['插入链接', 'Mod-Alt-k', insertLink()],
]
export const formats: [Message, string, Command][] = [
  ...inlineFormats, ['标题', 'Mod-Shift-h', heading], ['代码块', 'Mod-Alt-c', fenced], ['撤销', 'Mod-z', undo], ['重做', 'Mod-Shift-z', redo],
]

export function indentList(out: boolean): StateCommand {
  return ({state, dispatch}) => {
    const {from, to} = state.selection.main, {doc} = state
    const first = doc.lineAt(from), last = doc.lineAt(to > from && doc.lineAt(to).from === to ? to - 1 : to)
    const marker = /^([ \t]*)(?:[-+*]|\d+[.)])([ \t]+)/
    const prefix = first.text.match(marker)
    if (!prefix) return false
    const tree = syntaxTree(state)
    const itemAt = (pos: number) => {
      let node = tree.resolveInner(pos, 1)
      while (node.name !== 'ListItem' && node.parent) node = node.parent
      return node.name === 'ListItem' ? node : undefined
    }
    const item = itemAt(first.from + prefix[1].length)
    if (!item) return false
    const parent = item.parent?.parent, sibling = item.prevSibling
    if (!out && sibling?.name !== 'ListItem') return false
    const outer = out ? parent : sibling
    const line = outer && doc.lineAt(outer.from)
    const width = out ? prefix[1].length - (line?.text.match(marker)?.[1].length ?? 0)
      : (line?.text.match(marker)?.[0].length ?? 0) - prefix[1].length
    if (width < 1) return false
    const changes = []
    let through = last.number
    for (let i = first.number; i <= through; i++) {
      const row = doc.line(i)
      if (!row.length) continue
      const match = row.text.match(marker)
      if (match && i <= last.number && match[1].length === prefix[1].length) {
        const node = itemAt(row.from + match[1].length)
        if (!node || node.parent?.from !== item.parent?.from) return false
        through = Math.max(through, doc.lineAt(node.to).number)
      } else if (i <= last.number && row.text.search(/\S/) <= prefix[1].length) return false
      if (out && row.text.slice(0, width).trim()) return false
      changes.push({from: row.from, to: out ? Math.min(row.to, row.from + width) : row.from, insert: out ? '' : ' '.repeat(width)})
    }
    dispatch(state.update({changes, userEvent: 'input.indent', scrollIntoView: true}))
    return true
  }
}

function dateLabel() {
  const now = new Date()
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}

type WritingCommand = [label: string, aliases: string, template: string, section: CompletionSection]

// A single caret marker keeps the first editable position independent of locale.
export function writingCommands(): WritingCommand[] {
  const date = dateLabel()
  const blocks = {name: tr('基础内容'), rank: 0}, templates = {name: tr('写作模板'), rank: 1}
  return [
    [tr('标题'), 'heading h2', '## \0', blocks],
    [tr('待办列表'), 'todo task', '- [ ] \0', blocks],
    [tr('无序列表'), 'bullet', '- \0', blocks],
    [tr('有序列表'), 'number', '1. \0', blocks],
    [tr('引用'), 'quote', '> \0', blocks],
    [tr('代码块'), 'code', fence + '\n\0\n' + fence, blocks],
    [tr('表格'), 'table', '| \0' + tr('项目') + ' | ' + tr('说明') + ' |\n| --- | --- |\n|  |  |', blocks],
    [tr('分隔线'), 'divider', '---\n\n\0', blocks],
    [tr('会议记录'), 'meeting', '## ' + tr('会议记录') + ' · ' + date + '\n\n' + tr('议题') + ' · \0\n\n### ' + tr('结论') + '\n\n- \n\n### ' + tr('下一步') + '\n\n- [ ] ', templates],
    [tr('日记'), 'journal', '## ' + date + '\n\n### ' + tr('今天的记录') + '\n\n\0\n\n### ' + tr('明天的计划') + '\n\n- [ ] ', templates],
    [tr('复盘'), 'review', '## ' + tr('复盘') + ' · ' + date + '\n\n### ' + tr('进展') + '\n\n\0\n\n### ' + tr('遇到的问题') + '\n\n- \n\n### ' + tr('下一步') + '\n\n- [ ] ', templates],
  ]
}

export function slashCommands(ctx: CompletionContext) {
  const line = ctx.state.doc.lineAt(ctx.pos)
  const input = ctx.state.sliceDoc(line.from, ctx.pos)
  if (!/^\/[\p{L}\p{N}]*$/u.test(input) || ctx.pos !== line.to || literal(ctx.state, ctx.pos)) return null
  const query = input.slice(1).toLowerCase()
  const starts = ([label, alias]: WritingCommand) => Number(label.toLowerCase().startsWith(query) || alias.startsWith(query))
  const options = writingCommands().filter(([label, alias]) => (label + ' ' + alias).toLowerCase().includes(query))
    .sort((a, b) => starts(b) - starts(a))
  return {
    from: line.from, filter: false,
    options: options.map(([label, aliases, template, section]) => ({
      label, type: 'slash', detail: aliases.split(' ')[0],
      section: query ? undefined : section,
      apply(view: Parameters<Command>[0], _option: Completion, from: number, to: number) {
        const {state} = view
        if (!/^\/[\p{L}\p{N}]*$/u.test(state.sliceDoc(from, to))) return
        const anchor = from + template.indexOf('\0')
        const insert = template.replace('\0', '')
        view.dispatch({changes: {from, to, insert}, selection: {anchor}, scrollIntoView: true, userEvent: 'input.complete'})
      },
    })),
  }
}

export const writingKeys = [
  EditorState.languageData.of(() => [{closeBrackets: {brackets: ['(', '[', '{', '"', "'", '\x60', '（', '【', '《', '“', '‘']}}]),
  closeBrackets(),
  Prec.highest(keymap.of([
    {key: 'Enter', run: view => !view.composing && completionStatus(view.state) === 'active' && acceptCompletion(view)},
    {key: 'Tab', run: view => !view.composing && (completionStatus(view.state) === 'active' ? acceptCompletion(view) : indentList(false)(view))},
    {key: 'Shift-Tab', run: view => !view.composing && indentList(true)(view)},
    ...closeBracketsKeymap, ...formats.map(([, key, run]) => ({key, run})),
  ])),
]
