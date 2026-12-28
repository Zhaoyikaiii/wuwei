import {useLayoutEffect, useRef} from 'react'

// Both native popover buttons and command shortcuts can open the same panel.
export function useToolbarBubble(open: boolean) {
  const anchor = useRef<HTMLButtonElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = bubble.current!, button = anchor.current!
    if (!open) { panel.hidePopover(); return }
    if (!panel.matches(':popover-open')) panel.showPopover()
    const position = () => {
      const rect = button.getBoundingClientRect()
      if (button.hidden) {
        panel.style.left = Math.max(8, innerWidth - panel.offsetWidth - 12) + 'px'
        panel.style.bottom = '12px'
        return
      }
      const center = rect.left + rect.width / 2
      const left = Math.round(Math.max(8, Math.min(center - panel.offsetWidth / 2, innerWidth - panel.offsetWidth - 8)))
      panel.style.left = left + 'px'
      panel.style.bottom = Math.round(innerHeight - rect.top + 13) + 'px'
      panel.style.setProperty('--tip', center - left + 'px')
    }
    position()
    panel.querySelector('input')?.focus({preventScroll: true})
    const observer = new ResizeObserver(position)
    observer.observe(button.closest('.canvas-toolbar')!)
    window.addEventListener('resize', position)
    return () => { observer.disconnect(); window.removeEventListener('resize', position) }
  }, [open])
  return {anchor, bubble}
}
