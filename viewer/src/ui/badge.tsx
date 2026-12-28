import {useLayoutEffect, useRef, type ReactNode} from 'react'

export type BadgeProps = {
  children: ReactNode
  state?: 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'running'
  /** Only the currently inspected running node may breathe. Lists stay still. */
  active?: boolean
}

// A sheet can open over another inspector. Restore the underlying dot when
// the top one closes, independent of React roots and StrictMode remounts.
const activeDots = new WeakMap<Document, Set<HTMLElement>>()

export function Badge({children, state = 'neutral', active = false}: BadgeProps) {
  const dot = useRef<HTMLSpanElement>(null)
  const running = active && state === 'running'
  useLayoutEffect(() => {
    const node = dot.current
    if (!node || !running) return
    const doc = node.ownerDocument
    const dots = activeDots.get(doc) ?? new Set<HTMLElement>()
    activeDots.set(doc, dots)
    for (const other of dots) other.removeAttribute('data-pulse')
    dots.add(node)
    node.setAttribute('data-pulse', '')
    return () => {
      node.removeAttribute('data-pulse')
      dots.delete(node)
      Array.from(dots).at(-1)?.setAttribute('data-pulse', '')
    }
  }, [running])

  return <>
    <style href="wuwei-badge" precedence="default">{css}</style>
    <span className="ui-badge" data-state={state} aria-live={active ? 'polite' : undefined}>
      {state !== 'neutral' && <span className="ui-badge-dot" ref={dot} aria-hidden="true" />}
      <span className="ui-badge-label">{children}</span>
    </span>
  </>
}

const css = `
.ui-badge {
  --ui-badge-dot: var(--aui-info);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: var(--aui-radius-sm);
  background: var(--aui-subtle);
  color: var(--aui-text);
  font: 500 12px/16px var(--aui-font);
  font-variant-numeric: tabular-nums;
  vertical-align: middle;
}
.ui-badge[data-state=success] { --ui-badge-dot: var(--aui-success); }
.ui-badge[data-state=warning] { --ui-badge-dot: var(--aui-warning); }
.ui-badge[data-state=danger] { --ui-badge-dot: var(--aui-danger); }
.ui-badge-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-badge-dot {
  width: 6px; height: 6px; flex: none;
  border-radius: var(--aui-radius-round);
  background: var(--ui-badge-dot);
}
@container (max-width: 280px) {
  .ui-badge { gap: 4px; padding-inline: 4px; }
}
@media (prefers-reduced-motion: no-preference) {
  .ui-badge-dot[data-pulse] { animation: ui-badge-breathe 1800ms var(--aui-ease) infinite; }
  @keyframes ui-badge-breathe { 50% { opacity: 0.4; } }
}
`
