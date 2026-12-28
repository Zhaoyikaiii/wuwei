import {useLayoutEffect, useRef, type KeyboardEvent, type ReactNode} from 'react'

export type Segment<T extends string> = {
  id: T
  label: ReactNode
  count?: number
  disabled?: boolean
}

export type SegmentedControlProps<T extends string> = {
  'aria-label': string
  items: readonly Segment<T>[]
  selected: T
  onSelect: (id: T) => void
  disabled?: boolean
  className?: string
}

export function SegmentedControl<T extends string>({items, selected, onSelect, disabled, className,
  'aria-label': label}: SegmentedControlProps<T>) {
  const track = useRef<HTMLDivElement>(null)
  const indicator = useRef<HTMLSpanElement>(null)
  const index = items.findIndex(item => item.id === selected)
  const tabStop = index !== -1 && !items[index].disabled ? index : items.findIndex(item => !item.disabled)

  useLayoutEffect(() => {
    const row = track.current!
    const mark = indicator.current!
    const buttons = row.querySelectorAll('button')
    const selectedButton = buttons[index]
    if (!selectedButton) return
    function place() {
      mark.style.width = selectedButton.offsetWidth + 'px'
      mark.style.transform = 'translateX(' + selectedButton.offsetLeft + 'px)'
      const scroller = row.parentElement!
      const bounds = scroller.getBoundingClientRect()
      const item = selectedButton.getBoundingClientRect()
      if (item.left < bounds.left) scroller.scrollLeft += item.left - bounds.left - 3
      else if (item.right > bounds.right) scroller.scrollLeft += item.right - bounds.right + 3
    }
    place()
    const observer = new ResizeObserver(place)
    buttons.forEach(button => observer.observe(button))
    observer.observe(row.parentElement!)
    return () => observer.disconnect()
  }, [index, items])

  function move(event: KeyboardEvent<HTMLButtonElement>, from: number) {
    const {key} = event
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    event.stopPropagation()
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
    const previous = key === 'ArrowUp' || key === 'End' || key === (rtl ? 'ArrowRight' : 'ArrowLeft')
    let i = key === 'Home' ? -1 : key === 'End' ? items.length : from
    for (let step = 0; step < items.length; step++) {
      i = (i + (previous ? -1 : 1) + items.length) % items.length
      if (items[i].disabled) continue
      track.current!.querySelectorAll('button')[i].focus({preventScroll: true})
      if (i !== index) onSelect(items[i].id)
      break
    }
  }

  return <>
    <style href="wuwei-segments" precedence="default">{css}</style>
    <div className={['ui-seg', className].filter(Boolean).join(' ')} role="radiogroup" aria-label={label}>
      <div className="ui-seg-track" ref={track}>
        <span ref={indicator} className="ui-seg-mark" aria-hidden="true" hidden={index < 0} />
        {items.map(({id, label, count, disabled: unavailable}, i) => (
          <button type="button" key={id} role="radio" aria-checked={i === index} disabled={disabled || unavailable}
            tabIndex={i === tabStop ? 0 : -1} onKeyDown={event => move(event, i)}
            onClick={() => { if (i !== index) onSelect(id) }}>
            {label}
            {count !== undefined && <span className="ui-seg-count">{count}</span>}
          </button>
        ))}
      </div>
    </div>
  </>
}

const css = `
.ui-seg {
  --ui-seg-track: var(--aui-subtle);
  --ui-seg-mark: var(--aui-surface);
  display: inline-block;
  min-width: 0;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
  vertical-align: middle;
  border-radius: var(--aui-radius);
  background: var(--ui-seg-track);
}
.ui-seg-track {
  display: flex; position: relative; align-items: stretch; isolation: isolate;
  width: max-content; min-width: 100%; padding: 3px;
}
.ui-seg-mark {
  position: absolute; pointer-events: none; left: 0; inset-block: 3px; z-index: -1;
  background: var(--ui-seg-mark);
  border-radius: var(--aui-radius-sm);
  box-shadow: var(--aui-shadow-popover);
  transition: transform 200ms var(--aui-ease), width 200ms var(--aui-ease);
}
.ui-seg-track > button {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  flex: 1 0 auto; min-height: 28px; padding: 0 10px; border: 0;
  color: var(--aui-secondary); font: 500 13px/1.4 var(--aui-font);
  background: transparent; border-radius: var(--aui-radius-sm);
  transition: color 120ms var(--aui-ease);
}
.ui-seg-track > button:is([aria-checked=true], :enabled:hover) { color: var(--aui-ink); }
.ui-seg-track > button:focus-visible { outline: 2px solid var(--aui-focus); outline-offset: -1px; }
.ui-seg-count {
  font: 500 11.5px/16px var(--aui-font-mono); font-variant-numeric: tabular-nums;
  padding-inline: 4px; background: var(--aui-selected); border-radius: var(--aui-radius-sm);
}
@container (max-width: 400px) {
  .ui-seg-track > button { gap: 3px; padding-inline: 6px; font-size: 12.5px; }
}
@media (pointer: coarse) { .ui-seg-track > button { min-height: 36px; } }
@media (forced-colors: active) { .ui-seg-track > button[aria-checked=true] { text-decoration: underline; } }
`
