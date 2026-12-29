import {useLayoutEffect, useRef} from 'react'

// Both native popover buttons and command shortcuts can open the same panel.
export function useToolbarBubble(open: boolean) {
  const anchor = useRef<HTMLButtonElement>(null)
  const bubble = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = bubble.current!, button = anchor.current!
    if (!open) { panel.hidePopover(); return }
    const opener = document.activeElement
    if (!panel.matches(':popover-open')) panel.showPopover()
    // The inbox is also opened by workspace commands outside the canvas.
    const toolbar = button.closest('.canvas-toolbar')
    const position = () => {
      const rect = button.getBoundingClientRect()
      const anchored = !!toolbar && rect.width > 0
      panel.toggleAttribute('data-anchored', anchored)
      if (!anchored) {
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
    observer.observe(panel)
    if (toolbar) {
      observer.observe(toolbar)
      observer.observe(button)
    }
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      if (!toolbar && opener instanceof HTMLElement &&
        (panel.contains(document.activeElement) || document.activeElement === document.body)) {
        opener.focus({preventScroll: true})
      }
    }
  }, [open])
  return {anchor, bubble}
}
