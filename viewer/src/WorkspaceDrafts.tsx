import {createContext, useContext, useState, type ReactNode} from 'react'
import type {SessionDraft} from './MobileSession'
import type {AssignmentDraft} from './ProjectAssign'
import type {PlanDraft} from './ProjectPlan'

// One in-memory collection per app. Late replies update the original key
// even after navigation, a vault switch or a change of responsive layout.
export type Draft<T> = {
  draft:T
  update:(change:Partial<T> | ((current:T)=>Partial<T>))=>void
  discard:()=>void
}
function useDrafts<T extends object>(empty:T) {
  const [drafts,setDrafts] = useState<Record<string,T>>({})
  return (key:string):Draft<T> => ({
    draft:drafts[key] ?? empty,
    update:change=>setDrafts(all=>{
      const current = all[key] ?? empty
      return {...all,[key]:{...current,...(typeof change==='function' ? change(current) : change)}}
    }),
    discard:()=>setDrafts(all=>{
      const next = {...all}
      delete next[key]
      return next
    }),
  })
}

type Collection<T> = (key: string) => Draft<T>
const Projects = createContext<{plans: Collection<PlanDraft>; assignments: Collection<AssignmentDraft>} | null>(null)
const Sessions = createContext<Collection<SessionDraft> | null>(null)

function SessionDrafts({children}: {children: ReactNode}) {
  const sessions = useDrafts<SessionDraft>({text:'', sent:[]})
  return <Sessions value={sessions}>{children}</Sessions>
}
export function WorkspaceDrafts({children}: {children: ReactNode}) {
  const plans = useDrafts<PlanDraft>({goal:'',steps:[],issue:''})
  const assignments = useDrafts<AssignmentDraft>({sync:true})
  return <Projects value={{plans, assignments}}><SessionDrafts>{children}</SessionDrafts></Projects>
}
export const useProjectDrafts = () => useContext(Projects)!
export const useSessionDrafts = () => useContext(Sessions)!
export const useSessionDraft = (key: string) => useSessionDrafts()(key)
