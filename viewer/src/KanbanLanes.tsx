import {useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode} from 'react'
import {Icon} from './Icon'
import {tr} from './i18n'

type Lane = {value: string; title: string; count: number; writable: boolean; action?: ReactNode}
type Create = {create?: (value: string) => void; disabled: boolean}

export function AddToLane({lane, create, disabled}: Create & {lane: Lane}) {
  if (!create || !lane.writable) return null
  const label = tr('在「{0}」中新建', lane.title)
  return <button type="button" className="icon-button" title={label} aria-label={label} disabled={disabled}
    onClick={() => create(lane.value)}><Icon name="plus" /></button>
}

type Props = Omit<ComponentPropsWithoutRef<'div'>, 'children'> & {
  lanes: Lane[]; compact: boolean; filter: string; dragging: boolean
  children: (active?: string) => ReactNode
}

// On a narrow board the headers become a single strip. Keep all stacks
// mounted so switching columns preserves their independent scroll positions.
export function KanbanLanes({lanes, compact, filter, dragging, children, ...props}: Props) {
  const list = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<string>()
  const index = lanes.findIndex(lane => lane.value === selected)
  const firstMatch = lanes.findIndex(lane => lane.count > 0)
  const current = index < 0 ? Math.max(firstMatch, 0) : index
  const order = compact ? JSON.stringify(lanes.map(lane => lane.value)) : ''

  function jump(i: number) {
    const el = list.current
    if (!el || !lanes[i]) return
    // Use unscaled layout pixels. scrollIntoView can pan the entire canvas.
    el.scrollLeft = el.clientWidth * i
    setSelected(lanes[i].value)
  }

  useLayoutEffect(() => {
    if (!compact) return
    // A new search should reveal a hit, but deliberately visiting an
    // empty column must remain possible while that search is active.
    jump(filter && !lanes[current]?.count && firstMatch >= 0 ? firstMatch : current)
  }, [compact, order, filter, firstMatch])

  useLayoutEffect(() => {
    const bar = strip.current
    const button = bar?.children[current]
    if (!bar || !(button instanceof HTMLElement)) return
    const reveal = () => {
      const right = button.offsetLeft + button.offsetWidth
      if (button.offsetLeft < bar.scrollLeft) bar.scrollLeft = button.offsetLeft
      else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(bar)
    observer.observe(button)
    return () => observer.disconnect()
  }, [compact, current, order])

  function navigate(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? lanes.length - 1 :
      e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : undefined
    if (next == null) return
    e.preventDefault()
    e.stopPropagation()
    jump(next)
    const button = strip.current?.children[next]
    if (button instanceof HTMLElement) button.focus({preventScroll: true})
  }

  return <>
    {compact && lanes.length > 0 && <div className="kb-switcher">
      <div className="kb-tabs" role="group" aria-label={tr('切换看板列')} ref={strip}>
        {lanes.map((lane, i) => <button key={lane.value} type="button" aria-pressed={current === i}
          title={lane.title} tabIndex={current === i ? 0 : -1} onClick={() => jump(i)}
          onDragEnter={() => { if (dragging) jump(i) }} onKeyDown={e => navigate(e, i)}>
          <span>{lane.title}</span><small>{lane.count}</small>
        </button>)}
      </div>
      {lanes[current].action}
    </div>}
    <div {...props} ref={list} className="kb-lanes" data-compact={compact} onScroll={e => {
      const el = e.currentTarget
      if (!compact || !el.clientWidth) return
      const lane = lanes[Math.round(el.scrollLeft / el.clientWidth)]
      if (lane) setSelected(lane.value)
    }}>{children(compact ? lanes[current]?.value : undefined)}</div>
  </>
}
