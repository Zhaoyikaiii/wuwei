import {useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent} from 'react'

export type MenuAction = {
  label: string
  meta?: string
  current?: boolean
  divider?: boolean
  disabled?: boolean
  checked?: boolean
  run: () => void
}

export type DropdownMenuProps = {
  label: string
  button: ComponentPropsWithoutRef<'button'>
  actions: readonly MenuAction[]
  note?: string
}

export function DropdownMenu({label, button, actions, note}: DropdownMenuProps) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const last = useRef(false)
  const search = useRef({typed: '', at: 0})

  useLayoutEffect(() => {
    if (!open) return
    const menu = panel.current!
    const anchor = trigger.current!
    function place() {
      const rect = anchor.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom
      const above = below < menu.scrollHeight + 16 && rect.top > below
      menu.dataset.side = above ? 'above' : 'below'
      menu.style.maxHeight = Math.max(0, (above ? rect.top : below) - 14) + 'px'
      menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8)) + 'px'
      menu.style.top = (above ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(menu)
    observer.observe(anchor)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  // Only an open popover can receive focus. A native toggle can also coalesce
  // an immediate close and reopen, even if the React state remains true.
  function focusPanel(menu: HTMLDivElement) {
    const options = menu.querySelectorAll<HTMLButtonElement>('button:enabled')
    const picked = menu.querySelector<HTMLButtonElement>('button:enabled[aria-checked=true]')
    const target = last.current ? options[options.length - 1] : picked ?? options[0]
    if (target) target.focus()
    else menu.focus()
    last.current = false
    search.current = {typed: '', at: 0}
  }

  function close() {
    panel.current?.hidePopover()
    trigger.current?.focus({preventScroll: true})
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation()
    const {key} = event
    if (key === 'Escape' || key === 'Tab') {
      if (key === 'Escape') event.preventDefault()
      close()
      return
    }
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const index = rows.findIndex(row => row === document.activeElement)
    if (!rows.length) return
    let next: number
    if (key === 'Home') next = 0
    else if (key === 'End') next = rows.length - 1
    else if (key === 'ArrowDown') next = (index + 1) % rows.length
    else if (key === 'ArrowUp') next = index <= 0 ? rows.length - 1 : index - 1
    else if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const now = performance.now()
      const typed = (now - search.current.at < 600 ? search.current.typed : '') + key.toLocaleLowerCase()
      search.current = {typed, at: now}
      const sorted = [...rows.slice(index + 1), ...rows.slice(0, index + 1)]
      sorted.find(row => row.title.toLocaleLowerCase().startsWith(typed))?.focus()
      return
    } else return
    event.preventDefault()
    rows[next].focus()
  }

  return <>
    <style href="wuwei-menu" precedence="default">{css}</style>
    <button {...button} className={button.className ?? 'ui-dm-trigger'} type="button" ref={trigger} popoverTarget={id} aria-controls={id}
      aria-haspopup="menu" aria-expanded={open} aria-label={button['aria-label'] ?? label}
      onKeyDown={event => {
        button.onKeyDown?.(event)
        if (event.defaultPrevented || !['ArrowDown', 'ArrowUp'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        last.current = event.key === 'ArrowUp'
        event.currentTarget.click()
      }} />
    <div id={id} ref={panel} role="menu" aria-label={label} tabIndex={-1} popover="auto" className="ui-dm"
      onBeforeToggle={event => setOpen(event.newState === 'open')}
      onToggle={event => { if (event.newState === 'open') focusPanel(event.currentTarget) }}
      onKeyDown={navigate}>
      {actions.map(({label, meta, current, divider, checked, disabled, run}) => (
        <button type="button" key={label} title={label} aria-description={meta} role={checked == null ? 'menuitem' : 'menuitemradio'}
          aria-checked={checked} data-current={current || undefined} data-divider={divider || undefined}
          disabled={disabled} tabIndex={-1} onClick={() => { close(); run() }}>
          <span>{label}</span>
          {meta && !checked && <small className="ui-dm-meta ui-meta" aria-hidden="true">{meta}</small>}
          {checked && <span aria-hidden="true">✓</span>}
        </button>
      ))}
      {note && <small>{note}</small>}
    </div>
  </>
}

const css = `
.ui-dm-trigger {
  display: inline-flex; align-items: center; min-height: 40px; padding: 4px 8px;
  border: 0; border-radius: var(--aui-radius);
  color: var(--aui-muted); background: transparent; font: 500 var(--aui-text-sm)/1.4 var(--aui-font);
}
.ui-dm-trigger:is(:enabled:hover, [aria-expanded=true]) { background: var(--aui-row-hover); }
.ui-dm-trigger:focus-visible { outline: 2px solid var(--aui-muted); outline-offset: 1px; }
.ui-dm {
  --ui-dm-bg: var(--aui-panel);
  position: fixed; inset: auto; margin: 0; padding: 8px;
  container: ui-dm / inline-size;
  width: min(248px, 100dvw - 16px);
  background: var(--ui-dm-bg); color: var(--aui-ink);
  border: 0; border-radius: var(--aui-radius-lg); outline: 1px solid var(--aui-border-strong);
  box-shadow: var(--aui-shadow-popover);
  overflow: auto; overscroll-behavior: contain;
  font: 400 var(--aui-text-sm)/1.4 var(--aui-font);
}
@media (prefers-reduced-motion:no-preference) {
  .ui-dm:popover-open { transform-origin:80% top; animation:ui-dm-drop .26s var(--aui-ease) }
  .ui-dm[data-side=above] { transform-origin:20% bottom }
}
@keyframes ui-dm-drop {
  from { opacity:0; transform:scale(.68,.3) }
  70% { opacity:1; transform:scale(.98,1.025) }
  to { transform:none }
}
.ui-dm > button {
  display: flex; justify-content: space-between; align-items: center;
  min-height: 40px; padding: 4px 8px; gap: 8px; width: 100%;
  color: inherit; font: inherit; background: transparent; border: 0;
  border-radius: var(--aui-radius);
  transition: background-color 120ms var(--aui-ease);
}
.ui-dm > button > span:first-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ui-dm > button > .ui-dm-meta { flex: none; font-size: var(--aui-text-xs); color: var(--aui-muted); }
.ui-dm > button[data-current=true] { background: var(--ui-al-selected); font-weight: 500; }
.ui-dm > button[data-divider=true] { margin-top: 8px; }
.ui-dm > button:is(:enabled:hover, :focus-visible) { background: var(--aui-row-hover); }
.ui-dm > button:focus-visible { outline: none; outline: 1px solid var(--aui-muted); outline-offset: -1px; }
.ui-dm > small {
  display: block; padding: 6px 8px; margin-top: 4px;
  font-size: var(--aui-text-xs); color: var(--aui-muted); overflow-wrap: anywhere;
}
@container ui-dm (max-width: 184px) {
  .ui-dm > button, .ui-dm > small { padding-inline: 5px; }
}
`
