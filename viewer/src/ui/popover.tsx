import {useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode} from 'react'

export type PopoverProps = {
  label: string
  button: ComponentPropsWithoutRef<'button'>
  className?: string
  onShow?: () => void
  children: (close: () => void, open: boolean) => ReactNode
}

export function Popover({label, button, className, onShow, children}: PopoverProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    if (!open) return
    const dialog = panel.current!
    const anchor = trigger.current!
    function position() {
      const rect = anchor.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom
      const above = below < dialog.scrollHeight + 16 && rect.top > below
      dialog.style.maxHeight = Math.max(0, (above ? rect.top : below) - 14) + 'px'
      dialog.style.top = (above ? rect.top - dialog.offsetHeight - 6 : rect.bottom + 6) + 'px'
      dialog.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - dialog.offsetWidth - 8)) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(dialog)
    observer.observe(anchor)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [open])

  // Only an open popover can receive focus. A native toggle can also coalesce
  // an immediate close and reopen, even if the React state remains true.
  function focusPanel(dialog: HTMLDialogElement) {
    const first = dialog.querySelector<HTMLElement>('[autofocus], [aria-pressed=true]:enabled')
      ?? dialog.querySelector<HTMLElement>('input:enabled, textarea:enabled, button:enabled, select:enabled, a[href]')
    if (first) first.focus({preventScroll: true})
    else dialog.focus({preventScroll: true})
  }

  function close() {
    panel.current?.hidePopover()
    trigger.current?.focus({preventScroll: true})
  }

  return <>
    <style href="wuwei-popover" precedence="default">{css}</style>
    <button {...button} className={button.className ?? 'ui-pop-trigger'} ref={trigger} type="button" popoverTarget={id} aria-controls={id}
      aria-expanded={open} aria-haspopup="dialog" aria-label={button['aria-label'] ?? label} />
    <dialog id={id} ref={panel} className={['ui-pop', className].filter(Boolean).join(' ')}
      popover="auto" aria-label={label}
      onBeforeToggle={event => {
        setOpen(event.newState === 'open')
        if (event.newState === 'open') onShow?.()
      }}
      onToggle={event => { if (event.newState === 'open') focusPanel(event.currentTarget) }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        if (event.currentTarget.querySelector(':popover-open')) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
      onBlur={event => {
        const next = event.relatedTarget
        if (next && next !== trigger.current && !event.currentTarget.contains(next)) event.currentTarget.hidePopover()
      }}>
      <div className="ui-pop-body">{children(close, open)}</div>
    </dialog>
  </>
}

const css = `
.ui-pop-trigger {
  display: inline-flex; align-items: center; min-height: 32px; padding: 4px 8px;
  border: 1px solid var(--aui-border); border-radius: var(--aui-radius);
  color: var(--aui-ink); background: var(--aui-panel); font: 500 var(--aui-text-sm)/1.4 var(--aui-font);
}
.ui-pop-trigger:is(:enabled:hover, [aria-expanded=true]) { background: var(--aui-row-hover); }
.ui-pop-trigger:focus-visible { outline: 2px solid var(--aui-muted); outline-offset: 1px; }
.ui-pop {
  --ui-pop-bg: var(--aui-panel);
  container: ui-pop / inline-size;
  position: fixed; inset: auto; margin: 0; padding: 0;
  width: min(320px, 100dvw - 16px);
  max-width: none;
  overflow: auto; overscroll-behavior: contain;
  border: 0; border-radius: var(--aui-radius-lg);
  background: var(--ui-pop-bg); outline: 1px solid var(--aui-border-strong);
  color: var(--aui-ink);
  font: 400 var(--aui-text-sm)/1.5 var(--aui-font);
  text-align: start;
}
.ui-pop:popover-open { display: block; }
.ui-pop-body { padding: 10px; overflow-wrap: anywhere; }
.ui-pop-body :focus-visible { outline: 2px solid var(--aui-muted); outline-offset: 1px; }
@container ui-pop (max-width: 280px) {
  .ui-pop-body { padding: 6px; }
}
`
