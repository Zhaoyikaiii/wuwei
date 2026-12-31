import {createContext, useContext, type ReactNode} from 'react'
import {createPortal} from 'react-dom'

export const SidebarSlotContext = createContext<HTMLDivElement | null>(null)

export function useSidebarHost() {
  return useContext(SidebarSlotContext)
}

export function SidebarSlot({active = true, children}: {active?: boolean; children: ReactNode}) {
  const host = useSidebarHost()
  if (active && host) return createPortal(children, host)
  return <>{children}</>
}
