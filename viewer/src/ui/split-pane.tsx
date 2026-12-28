import {useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react'

export type SplitPaneProps = {
  'aria-label': string
  children: [ReactNode, ReactNode]
  initialPercent?: number
  minPercent?: number
  maxPercent?: number
}

export function SplitPane({'aria-label': label, children, initialPercent = 32, minPercent = 20, maxPercent = 70}: SplitPaneProps) {
  const id = useId()
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<{pointer: number; start: number; size: number} | null>(null)
  const [stacked, setStacked] = useState(false)
  const [percent, setPercent] = useState(initialPercent)
  const size = Math.max(minPercent, Math.min(maxPercent, percent))

  // CSS owns the breakpoint. Read the actual direction for ARIA and input.
  useLayoutEffect(() => {
    const el = track.current!
    function measure() {
      setStacked(getComputedStyle(el).flexDirection === 'column')
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  function direction() {
    return !stacked && getComputedStyle(track.current!).direction === 'rtl' ? -1 : 1
  }

  return <>
    <style href="wuwei-split-pane" precedence="default">{css}</style>
    <div className="ui-split">
      <div className="ui-split-track" ref={track}>
        <div className="ui-split-pane" id={id} style={{flexBasis: size + '%'}}>{children[0]}</div>
        <div className="ui-split-handle" role="separator" tabIndex={0} aria-label={label} aria-controls={id}
          aria-orientation={stacked ? 'horizontal' : 'vertical'} aria-valuenow={Math.round(size)}
          aria-valuemin={minPercent} aria-valuemax={maxPercent}
          onKeyDown={event => {
            const step = (event.shiftKey ? 10 : 5) * direction()
            if (event.key === 'Home') setPercent(minPercent)
            else if (event.key === 'End') setPercent(maxPercent)
            else if (event.key === (stacked ? 'ArrowUp' : 'ArrowLeft')) setPercent(size - step)
            else if (event.key === (stacked ? 'ArrowDown' : 'ArrowRight')) setPercent(size + step)
            else return
            event.preventDefault()
            event.stopPropagation()
          }}
          onDoubleClick={() => setPercent(initialPercent)}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = {pointer: event.pointerId, start: stacked ? event.clientY : event.clientX, size}
          }}
          onPointerMove={event => {
            const start = drag.current
            if (start?.pointer !== event.pointerId) return
            const el = track.current!
            const total = stacked ? el.clientHeight : el.clientWidth
            const delta = (stacked ? event.clientY : event.clientX) - start.start
            if (total) setPercent(start.size + direction() * delta * 100 / total)
          }}
          onLostPointerCapture={() => { drag.current = null }}
        />
        <div className="ui-split-pane">{children[1]}</div>
      </div>
    </div>
  </>
}

const css = `
.ui-split {
  --ui-split-line: var(--aui-border);
  container: ui-split / inline-size;
  flex: 1; width: 100%; height: 100%; min-width: 0; min-height: 0;
}
.ui-split-track { display: flex; height: 100%; }
.ui-split-pane {
  display: flex; flex-direction: column; flex: 1; overflow: auto;
  min-width: 0; min-height: 0; container-type: inline-size;
}
.ui-split-pane:first-child { flex: none; }
.ui-split-handle {
  position: relative; flex: 0 0 12px; margin-inline: -6px; z-index: 1;
  cursor: col-resize; touch-action: none; user-select: none;
}
.ui-split-handle::after {
  position: absolute; content: ""; inset: 0 auto 0 50%; width: 1px;
  background: var(--ui-split-line);
}
.ui-split-handle:is(:hover, :active, :focus-visible) { --ui-split-line: var(--aui-focus); }
.ui-split-handle:focus-visible { outline: none; }
.ui-split-handle:focus-visible::after { outline: 1px solid var(--aui-focus); }
@container ui-split (max-width: 560px) {
  .ui-split-track { flex-direction: column; }
  .ui-split-handle { cursor: row-resize; flex-basis: 20px; margin: -10px 0; }
  .ui-split-handle::after { inset: 50% 0 auto; height: 1px; width: auto; }
}
`
