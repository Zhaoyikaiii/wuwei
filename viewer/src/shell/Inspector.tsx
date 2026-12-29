import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {Icon} from '../Icon'
import {tr} from '../i18n'
import {IconButton} from '../ui'

interface InspectorProps {
  title: string
  actions?: ReactNode
  close: () => void
  children: ReactNode
}

/** A non-modal peer of the list. Keep the originating row mounted for the return trip. */
export function Inspector({title, actions, close, children}: InspectorProps) {
  const panel = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    const origin = document.activeElement
    const element = panel.current!
    if (!element.contains(origin)) element.focus({preventScroll: true})
    return () => {
      if (element.contains(document.activeElement) && origin instanceof HTMLElement) {
        requestAnimationFrame(() => origin.focus({preventScroll: true}))
      }
    }
  }, [])

  return <aside className="workspace-inspector" aria-label={title} data-expanded={expanded} ref={panel} tabIndex={-1}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
      event.stopPropagation()
      event.preventDefault()
      close()
    }}>
    <header className="inspector-heading">
      <strong>{title}</strong>
      {actions}
      <IconButton label={expanded ? tr('还原大小') : tr('展开面板')} pressed={expanded}
        icon={<Icon name={expanded ? 'panelRight' : 'expand'}/>} onClick={() => setExpanded(!expanded)}/>
      <IconButton label={tr('关闭')} icon={<Icon name="close"/>} onClick={close}/>
    </header>
    {children}
  </aside>
}
