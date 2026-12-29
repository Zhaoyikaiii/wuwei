import {useLayoutEffect, useRef, useState} from 'react'
import {formatPath} from '../pathLabel'

// The knowledge list can contain hundreds of labels. Observe their independent
// column widths together and allow a little space beyond a 12px mono cell.
const labels = new WeakMap<Element, (budget: number) => void>()
let columns: ResizeObserver | undefined

export function PathLabel({path, className = ''}: {path: string; className?: string}) {
  const label = useRef<HTMLSpanElement>(null)
  const [budget, setBudget] = useState(44)
  useLayoutEffect(() => {
    const el = label.current
    if (!el || typeof ResizeObserver === 'undefined') return
    columns ??= new ResizeObserver(entries => {
      for (const {target, contentRect: {width}} of entries) {
        if (width) labels.get(target)?.(Math.floor(width / 7.4))
      }
    })
    labels.set(el, setBudget)
    columns.observe(el)
    return () => {
      columns?.unobserve(el)
      labels.delete(el)
    }
  }, [])
  return <>
    <style href="wuwei-path" precedence="default">{css}</style>
    <span ref={label} className={['ui-path', className].filter(Boolean).join(' ')} dir="ltr" title={path} aria-label={path}>
      {formatPath(path, budget)}
    </span>
  </>
}

const css = `
.ui-path {
  display: block;
  width: 100%;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font: 12px/1.5 var(--aui-font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--aui-muted);
}
`
