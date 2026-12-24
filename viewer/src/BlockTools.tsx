import {useRef, useState, type DragEvent, type MouseEvent} from 'react'
import {tr, type Message} from './i18n.ts'
import {Modal} from './Search'
import {Icon} from './Icon'
import {blockSpans, lex} from './markdown'
import {frontmatter} from './vault'
import {imageLayout, imageSource, moveBlock, parseTable, writeTable, type ImageLayout} from './writingBlocks'
import type {CanvasDraft} from './canvasDraft'
import {useDesk} from './desk'

type TableData = NonNullable<ReturnType<typeof parseTable>>
type BlockEdit = {original: string; from: number; raw: string} & (
  {kind: 'table'; data: TableData; row: number; column: number} |
  {kind: 'image'; src: string; layout: ImageLayout}
)
type Action = {apply: (text: string) => void; close: () => void; stale: boolean}

function UnsavedBlock({value}: {value: string}) {
  return <div className="block-stale" role="alert">
    <span>{tr('原文有变化，请复制这次编辑的 Markdown 后重新打开。')}</span>
    <textarea readOnly value={value} onFocus={e => e.currentTarget.select()} aria-label={tr('本次编辑')} />
  </div>
}

function TableEditor({edit, apply, close, stale}: Action & {edit: BlockEdit & {kind: 'table'}}) {
  const [data, setData] = useState(edit.data)
  const {rows, divider} = data
  const [cell, setCell] = useState([edit.row, edit.column])
  const [row, col] = cell
  const grid = useRef<HTMLTableElement>(null)
  const source = () => writeTable(data, edit.raw.includes('\r\n') ? '\r\n' : '\n')
  function focus(r: number, c: number) {
    setCell([r, c])
    requestAnimationFrame(() => grid.current?.rows[r]?.cells[c]?.querySelector('input')?.focus())
  }
  function change(column: boolean, remove: boolean) {
    const index = (column ? col : row) + (remove ? 0 : 1)
    const next = rows.map(line => [...line]), rules = [...divider]
    if (column) {
      for (const line of next) line.splice(index, Number(remove), ...(remove ? [] : ['']))
      rules.splice(index, Number(remove), ...(remove ? [] : ['---']))
    } else next.splice(index, Number(remove), ...(remove ? [] : [divider.map(() => '')]))
    setData({rows: next, divider: rules})
    focus(Math.min(column ? row : index, next.length - 1), Math.min(column ? index : col, rules.length - 1))
  }
  return <Modal title={tr('编辑表格')} close={close} className="block-dialog table-dialog">
    <header><h2>{tr('编辑表格')}</h2><button className="icon-button" onClick={close} aria-label={tr('关闭')}><Icon name="close" /></button></header>
    <div className="grid-commands">
      <button onClick={() => change(false, false)}>{tr('下方加行')}</button>
      <button onClick={() => change(true, false)}>{tr('右侧加列')}</button>
      <button disabled={!row} onClick={() => change(false, true)}>{tr('删除当前行')}</button>
      <button disabled={divider.length <= 1} onClick={() => change(true, true)}>{tr('删除当前列')}</button>
    </div>
    <div className="grid-scroll"><table ref={grid}><tbody>
      {rows.map((line, r) => <tr key={r}>{line.map((value, c) => <td key={c}>
        <input aria-label={tr('第 {0} 行，第 {1} 列', r + 1, c + 1)} autoFocus={r === edit.row && c === edit.column}
          value={value} onFocus={() => setCell([r, c])}
          onChange={e => setData({divider, rows: rows.map((items, i) => i !== r ? items : items.map((v, j) => j === c ? e.target.value : v))})}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.key !== 'Enter') return
            e.preventDefault()
            if (e.shiftKey) focus(Math.max(0, r - 1), c)
            else if (r + 1 < rows.length) focus(r + 1, c)
            else change(false, false)
          }} />
      </td>)}</tr>)}
    </tbody></table></div>
    {stale && <UnsavedBlock value={source()} />}
    <footer><button className="text-button" onClick={close}>{tr('取消')}</button>
      <button className="primary-button" disabled={stale || JSON.stringify(data) === JSON.stringify(edit.data)}
        onClick={() => apply(source())}>{tr('应用')}</button></footer>
  </Modal>
}

const sides: [ImageLayout['align'], Message][] = [['left', '左对齐'], ['center', '居中'], ['right', '右对齐']]
function ImageEditor({edit, apply, close, stale}: Action & {edit: BlockEdit & {kind: 'image'}}) {
  const [width, setWidth] = useState(edit.layout.width ?? 320)
  const [align, setAlign] = useState(edit.layout.align)
  const [caption, setCaption] = useState(edit.layout.caption)
  const source = imageSource(edit.raw, {width, align, caption})
  const drag = useRef<{x: number; width: number} | null>(null)
  return <Modal title={tr('编辑图片')} close={close} className="block-dialog image-dialog">
    <header><h2>{tr('编辑图片')}</h2><button className="icon-button" onClick={close} aria-label={tr('关闭')}><Icon name="close" /></button></header>
    <div className="image-stage" data-align={align}>
      <span style={{width}}>
        <img src={edit.src} draggable={false} alt={caption} />
        <button className="image-handle" aria-label={tr('拖动调整宽度')} title={tr('拖动调整宽度')}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = {x: e.clientX, width: e.currentTarget.parentElement!.offsetWidth}
          }}
          onPointerMove={e => {
            if (drag.current) setWidth(Math.min(4096, Math.max(24, Math.round(drag.current.width +
              (e.clientX - drag.current.x) * (align === 'center' ? 2 : align === 'right' ? -1 : 1)))))
          }}
          onLostPointerCapture={() => { drag.current = null }} />
      </span>
    </div>
    <div className="grid-commands">{sides.map(([key, name]) => <button key={key} aria-pressed={align === key}
      onClick={() => setAlign(key)}>{tr(name)}</button>)}
      <label>{tr('宽度')} <input type="number" min="24" max="4096" value={width || ''} onChange={e => setWidth(Number(e.target.value))} /> px</label>
    </div>
    {stale && <UnsavedBlock value={source} />}
    <input className="image-caption" placeholder={tr('图片说明')} aria-label={tr('图片说明')} value={caption} onChange={e => setCaption(e.target.value)} />
    {/[|[\]]/.test(caption) && <small>{tr('图片说明请避开方括号和竖线')}</small>}
    <footer><button className="text-button" onClick={close}>{tr('取消')}</button>
      <button className="primary-button" disabled={stale || width < 24 || width > 4096 || !Number.isInteger(width) || /[|[\]]/.test(caption)}
        onClick={() => apply(source)}>{tr('应用')}</button></footer>
  </Modal>
}

export function useBlockTools(session: CanvasDraft, blocked: boolean) {
  const [edit, setEdit] = useState<BlockEdit>()
  const {setIssue} = useDesk()
  const close = () => setEdit(undefined)
  const drag = useRef<{line: number; original: string; target?: HTMLElement} | null>(null)
  function update(original: string, content: string) {
    if (blocked || session.snapshot().doc?.content !== original) {
      setIssue(tr('文件已变化，请重新读取'))
      return
    }
    session.replace(content)
    close()
  }
  function apply(text: string) {
    if (edit) update(edit.original, edit.original.slice(0, edit.from) + text + edit.original.slice(edit.from + edit.raw.length))
  }
  function onClickCapture(e: MouseEvent) {
    const el = e.target as HTMLElement
    if (blocked || !window.getSelection()?.isCollapsed || el.closest('button,a,.note-embed,.inline-source')) return
    const block = el.closest<HTMLElement>('.inline-block'), original = session.snapshot().doc?.content
    const image = el.closest<HTMLImageElement>('img[data-image-source]'), cell = el.closest<HTMLTableCellElement>('td,th')
    if (!block || !original || (!image && !cell)) return
    const {body} = frontmatter(original), tokens = lex(body)
    const spans = blockSpans(original, body, tokens)
    const index = spans.findIndex((s, i) => s?.line === Number(block.dataset.sourceLine) && s.end > s.start && tokens[i].type !== 'space')
    const span = spans[index]
    if (!span) return
    const raw = original.slice(span.start, span.end)
    if (image) {
      const source = image.dataset.imageSource!
      if (!source.startsWith('![[') && !/^!\[[^\]]*\]\(/.test(source)) return
      // An identical string may also occur in a code span. Only edit a
      // reference when every occurrence maps unambiguously to an image.
      const siblings = [...block.querySelectorAll<HTMLImageElement>('img[data-image-source]')].filter(el => el.dataset.imageSource === source)
      const pieces = raw.split(source)
      if (pieces.length !== siblings.length + 1) return
      const offset = pieces.slice(0, siblings.indexOf(image) + 1).join(source).length
      setEdit({kind: 'image', original, from: span.start + offset, raw: source, src: image.src, layout: imageLayout(image.dataset.imageLabel || '')})
    } else if (cell && tokens[index].type === 'table') {
      const data = parseTable(raw)
      if (!data) return
      setEdit({kind: 'table', data, original, from: span.start, raw, row: cell.closest('tr')!.rowIndex, column: cell.cellIndex})
    } else return
    e.stopPropagation()
  }
  function onDragEnd() {
    if (drag.current?.target) delete drag.current.target.dataset.insert
    drag.current = null
  }
  const events = {
    onClickCapture,
    onDragStart(e: DragEvent) {
      const handle = (e.target as Element).closest('.block-handle')
      const block = handle?.closest<HTMLElement>('.inline-block'), original = session.snapshot().doc?.content
      if (!block || !original || blocked) return
      e.stopPropagation()
      drag.current = {line: Number(block.dataset.sourceLine), original}
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('application/x-wuwei-block', block.dataset.sourceLine!)
      e.dataTransfer.setDragImage(block, 0, 10)
    },
    onDragOver(e: DragEvent) {
      if (!drag.current) return
      e.preventDefault(); e.stopPropagation()
      const block = (e.target as Element).closest<HTMLElement>('.inline-block')
      if (drag.current.target) delete drag.current.target.dataset.insert
      if (!block || !e.currentTarget.contains(block)) return
      const rect = block.getBoundingClientRect()
      block.dataset.insert = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      drag.current.target = block
    },
    onDrop(e: DragEvent) {
      if (!drag.current) return
      e.preventDefault(); e.stopPropagation()
      const {line, original, target} = drag.current
      if (target?.dataset.insert && target.contains(e.target as Node)) {
        update(original, moveBlock(original, line, Number(target.dataset.sourceLine), target.dataset.insert === 'after'))
      }
      onDragEnd()
    },
    onDragEnd,
  }
  const stale = blocked || edit?.original !== session.snapshot().doc?.content
  const dialog = edit?.kind === 'table' ? <TableEditor edit={edit} apply={apply} close={close} stale={stale} />
    : edit && <ImageEditor edit={edit} apply={apply} close={close} stale={stale} />
  return {events, dialog}
}
