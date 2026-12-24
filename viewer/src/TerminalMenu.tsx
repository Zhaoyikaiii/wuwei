import {useLayoutEffect, useRef, type KeyboardEvent} from 'react'
import {createPortal} from 'react-dom'
import {tr} from './i18n.ts'
import {Icon} from './Icon'

export type MenuPoint = {x: number; y: number}
export type TerminalAction = {
  label: string
  run: () => void
  icon?: string
  hint?: string
  divider?: boolean
  danger?: boolean
  disabled?: boolean
  detail?: string
}

export function TerminalMenu({point, dismiss, actions, nested, label}: {
  label?: string
  nested?: boolean
  point: MenuPoint
  dismiss: (value: null) => void
  actions: TerminalAction[]
}) {
  const menu = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const el = menu.current!
    // 气泡位于浏览器顶层，子菜单也要放在顶层，避免被气泡或滚动区域遮挡。
    if (nested) el.showPopover()
    const {width, height} = el.getBoundingClientRect()
    el.style.left = Math.max(8, Math.min(point.x, window.innerWidth - width - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(point.y, window.innerHeight - height - 8)) + 'px'
    if (document.activeElement instanceof HTMLElement && !el.contains(document.activeElement)) {
      previous.current = document.activeElement
    }
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll: true})
    const close = (e: Event) => {
      if (e.target instanceof Node && el.contains(e.target)) return
      // An unrelated terminal can scroll continuously as output arrives.
      if (e.type === 'scroll' && e.target instanceof Element && !e.target.contains(previous.current)) return
      dismiss(null)
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('scroll', close, true)
    window.addEventListener('wheel', close, {passive: true})
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('wheel', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [point, dismiss, nested])

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault()
      dismiss(null)
      previous.current?.focus({preventScroll: true})
      return
    }
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
      : e.key === 'ArrowDown' ? (index + 1) % items.length
      : e.key === 'ArrowUp' ? (index + items.length - 1) % items.length : -1
    if (next < 0) return
    e.preventDefault()
    items[next].focus()
  }

  const content = (
    <div popover={nested ? 'manual' : undefined} className="file-menu terminal-context-menu" ref={menu} role="menu" aria-label={label || tr('终端操作')}
      onKeyDown={keys} onContextMenu={e => { e.preventDefault(); e.stopPropagation() }}>
      {label && <strong className="group-menu-title" title={label}>{label}</strong>}
      {actions.map(action => (
        <button key={action.label} type="button" role="menuitem" tabIndex={-1} title={action.hint} disabled={action.disabled}
          className={action.danger ? 'danger' : undefined} data-divider={action.divider}
          onClick={() => { dismiss(null); previous.current?.focus({preventScroll: true}); action.run() }}>
          {action.icon && <Icon name={action.icon} />}<span>{action.label}{action.detail && <small>{action.detail}</small>}</span>
        </button>
      ))}
    </div>
  )
  return nested ? content : createPortal(content, document.body)
}
