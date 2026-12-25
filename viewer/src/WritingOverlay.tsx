import {useEffect, useState, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import type {Command, EditorView} from '@codemirror/view'
import {inlineFormats, pasteAddress, webAddress} from './writingCommands'
import {selectionToolbarTops} from './writingViewport'
import {tr} from './i18n.ts'
import {readNote, useDesk} from './desk'
import {frontmatter, resolveWiki} from './vault'
import {Icon} from './Icon'

type Anchor = {x: number; y: number}
type Props = {
  host: RefObject<HTMLDivElement | null>; view: RefObject<EditorView | null>; origin: string
  format: (range: Range, run: Command) => void
}

function centerX(rect: DOMRect, width: number) {
  return Math.max(8, Math.min(innerWidth - width - 8, (rect.left + rect.right - width) / 2))
}

export function WritingOverlay({host, view, origin, format}: Props) {
  const [selection, setSelection] = useState<Anchor & {range: Range}>()
  const [peek, setPeek] = useState<Anchor & {title: string; excerpt: string}>()
  const {nodes, info, drafts} = useDesk()
  useEffect(() => {
    const body = host.current!
    let timer = 0, ctl: AbortController | undefined
    function clearPeek() {
      window.clearTimeout(timer); ctl?.abort(); setPeek(undefined)
    }
    function select() {
      const sel = window.getSelection()
      const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null
      if (!range || !body.contains(range.commonAncestorContainer) || view.current?.composing ||
          !range.toString().trim() || range.toString().includes('\n')) {
        setSelection(undefined)
        return
      }
      const root = range.startContainer.parentElement?.closest('.inline-block,.cm-content')
      if (!root || !root.contains(range.endContainer) || root.closest('.note-embed')) return setSelection(undefined)
      const rect = range.getBoundingClientRect()
      const bounds = body.closest('.card-body-scroll')!.getBoundingClientRect()
      if (!rect.width || rect.bottom < bounds.top || rect.top > bounds.bottom) return setSelection(undefined)
      clearPeek()
      const point = {x: centerX(rect, 166), y: selectionToolbarTops(rect, innerHeight).format}
      if (bounds.width > 182) point.x = Math.max(bounds.left + 8, Math.min(point.x, bounds.right - 174))
      setSelection({...point, range: range.cloneRange()})
    }
    function over(e: PointerEvent) {
      const anchor = (e.target as Element).closest<HTMLElement>('[data-note-path],[data-wiki]')
      if (!anchor || anchor.contains(e.relatedTarget as Node) || !window.getSelection()?.isCollapsed) return
      const path = anchor.dataset.notePath || resolveWiki(anchor.dataset.wiki || '', origin, nodes, info.aliases)
      if (!path || !/\.md$/i.test(path)) return
      clearPeek()
      timer = window.setTimeout(async () => {
        const request = ctl = new AbortController()
        try {
          const note = drafts.peek(path) || await readNote(path, request.signal)
          if (request.signal.aborted || !anchor.isConnected) return
          const title = note.title || path.split('/').pop()!.replace(/\.md$/i, '')
          const excerpt = frontmatter(note.content).body.trim().replace(/^# .*\n/, '').trim().slice(0, 320)
            .replace(/^#+\s*/gm, '').replace(/[*_\x60]/g, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2')
          const rect = anchor.getBoundingClientRect()
          const y = rect.bottom + 155 > innerHeight ? rect.top - 155 : rect.bottom + 7
          setPeek({x: centerX(rect, 310), y: Math.max(8, y), title, excerpt: excerpt || path})
        } catch { /* A missing or inaccessible link still uses its normal click handler. */ }
      }, 340)
    }
    function out(e: PointerEvent) {
      const link = (e.target as Element).closest('[data-note-path],[data-wiki]')
      if (link && !link.contains(e.relatedTarget as Node)) clearPeek()
    }
    function reset() { setSelection(undefined); clearPeek() }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') reset() }
    document.addEventListener('selectionchange', select)
    body.addEventListener('pointerover', over)
    body.addEventListener('pointerout', out)
    window.addEventListener('scroll', reset, true)
    window.addEventListener('resize', reset)
    window.addEventListener('keydown', escape)
    return () => {
      window.clearTimeout(timer); ctl?.abort()
      document.removeEventListener('selectionchange', select)
      body.removeEventListener('pointerover', over)
      body.removeEventListener('pointerout', out)
      window.removeEventListener('scroll', reset, true)
      window.removeEventListener('resize', reset)
      window.removeEventListener('keydown', escape)
    }
  }, [host, view, nodes, origin, info, drafts])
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
  if (!selection && !peek) return null
  return createPortal(selection ? <div className="mark-tools" role="toolbar" aria-label={tr('文字格式')}
    style={{left: selection.x, top: selection.y}} onMouseDown={e => e.preventDefault()}>
    {inlineFormats.map(([title, key, run], i) => <button key={key} aria-label={tr(title)} title={tr(title) + ' · ' + key}
      onClick={() => { format(selection.range, run); setSelection(undefined) }}>
      {[<b>B</b>, <i>I</i>, <s>S</s>, <Icon name="code" />, <Icon name="link" />][i]}
    </button>)}
  </div> : peek && <div className="wiki-peek" role="tooltip" style={{left: peek.x, top: peek.y}}>
    <strong>{peek.title}</strong><div>{peek.excerpt}</div>
  </div>, host.current?.closest('dialog') ?? document.body)
}
