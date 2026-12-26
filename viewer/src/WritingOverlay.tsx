import {useEffect, useState, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import type {Command, EditorView} from '@codemirror/view'
import {inlineFormats, pasteAddress, webAddress} from './writingCommands'
import {selectedCodeBlock, selectionToolbarTops} from './writingViewport'
import {tr} from './i18n.ts'
import {Icon} from './Icon'

type Anchor = {x: number; y: number}
type Props = {
  host: RefObject<HTMLDivElement | null>; view: RefObject<EditorView | null>
  format: (range: Range, run: Command) => void
}

function centerX(rect: DOMRect, width: number) {
  return Math.max(8, Math.min(innerWidth - width - 8, (rect.left + rect.right - width) / 2))
}

export function WritingOverlay({host, view, format}: Props) {
  const [selection, setSelection] = useState<Anchor & {range: Range}>()
  useEffect(() => {
    const body = host.current!
    function select() {
      const sel = window.getSelection()
      const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null
      if (!range || !body.contains(range.commonAncestorContainer) || view.current?.composing || selectedCodeBlock(range) ||
          !range.toString().trim() || range.toString().includes('\n')) {
        setSelection(undefined)
        return
      }
      const root = range.startContainer.parentElement?.closest('.inline-block,.cm-content')
      if (!root || !root.contains(range.endContainer) || root.closest('.note-embed')) return setSelection(undefined)
      const rect = range.getBoundingClientRect()
      const bounds = body.closest('.card-body-scroll')!.getBoundingClientRect()
      if (!rect.width || rect.bottom < bounds.top || rect.top > bounds.bottom) return setSelection(undefined)
      const point = {x: centerX(rect, 166), y: selectionToolbarTops(rect, innerHeight).format}
      if (bounds.width > 182) point.x = Math.max(bounds.left + 8, Math.min(point.x, bounds.right - 174))
      setSelection({...point, range: range.cloneRange()})
    }
    function reset() { setSelection(undefined) }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') reset() }
    document.addEventListener('selectionchange', select)
    window.addEventListener('scroll', reset, true)
    window.addEventListener('resize', reset)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('selectionchange', select)
      window.removeEventListener('scroll', reset, true)
      window.removeEventListener('resize', reset)
      window.removeEventListener('keydown', escape)
    }
  }, [host, view])
  useEffect(() => {
    if (!selection || !selection.range.startContainer.parentElement?.closest('.inline-block')) return
    const {range} = selection
    function active() {
      const current = window.getSelection()
      return current?.rangeCount && !current.isCollapsed && current.toString() === range.toString() &&
        host.current?.contains(current.anchorNode) && !document.activeElement?.matches('input,textarea,[contenteditable=true]')
    }
    function paste(e: ClipboardEvent) {
      const url = e.clipboardData?.getData('text/plain').trim() || ''
      if (!active() || !webAddress(url)) return
      e.preventDefault()
      format(range, pasteAddress(url))
    }
    function keydown(e: KeyboardEvent) {
      if (!active() || e.isComposing || !(e.metaKey || e.ctrlKey)) return
      const key = 'Mod-' + (e.altKey ? 'Alt-' : '') + (e.shiftKey ? 'Shift-' : '') + e.key.toLowerCase()
      const command = inlineFormats.find(([,binding]) => key === binding)
      if (command) { e.preventDefault(); format(range, command[2]) }
    }
    document.addEventListener('paste', paste)
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('paste', paste)
      document.removeEventListener('keydown', keydown)
    }
  }, [selection, host, format])
  if (!selection) return null
  return createPortal(<div className="mark-tools" role="toolbar" aria-label={tr('文字格式')}
    style={{left: selection.x, top: selection.y}} onMouseDown={e => e.preventDefault()}>
    {inlineFormats.map(([title, key, run], i) => <button key={key} aria-label={tr(title)} title={tr(title) + ' · ' + key}
      onClick={() => { format(selection.range, run); setSelection(undefined) }}>
      {[<b>B</b>, <i>I</i>, <s>S</s>, <Icon name="code" />, <Icon name="link" />][i]}
    </button>)}
  </div>, host.current?.closest('dialog') ?? document.body)
}
