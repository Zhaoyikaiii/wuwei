import {useBotMachine} from './machineBot'
import {useContext} from 'react'
import {PersonalSkills} from './PersonalSkills'
import {useQuery} from '@tanstack/react-query'
import {getPersonalOverview, type PersonalConfig, type PersonalOverview} from './api'
import {tr} from './i18n'

type StartProps = {
  overview?: PersonalOverview
  note?: 'note' | 'selection'
  disabled: boolean
  compact?: boolean
  choose: (text: string, readOnly: boolean) => void
}

const starters = ['查看 Herdr 工作区状态', '有哪些待处理草稿', '梳理当前知识库的待办'] as const
const translated = new Map<string, typeof starters[number]>(starters.map(s => [s, s]))

export function usePersonalOverview(vaultRoot: string | undefined, config?: PersonalConfig) {
  const {host} = useBotMachine()
  return useQuery({
    queryKey: ['personal', 'overview', host.id, vaultRoot, config?.memory_root, config?.ignored_paths],
    queryFn: ({signal}) => getPersonalOverview(signal, host.id), enabled: !!config && host.online, retry: false, gcTime: 0, refetchInterval: 15000,
  }).data
}

// Custom skill starters are suggestions only. Only well-known local read
// operations can run on click, never a skill-supplied command or prompt.
export function PersonalStart({disabled, choose, overview, compact, note}: StartProps) {
  const context = useContext(PersonalSkills)
  const selected = context?.selected
  const skill = selected ?? context?.catalog.data?.skills?.find(s => s.collaboration?.mode === 'workspace')
  const suggestions = skill?.collaboration?.starters?.filter(Boolean).slice(0, 4)
  const prompts = suggestions?.length ? suggestions : selected ? [] : starters
  const contextual = note && !selected && (!skill || skill.layer === 'builtin' && skill.id === 'host-awareness')
    ? note === 'selection' ? tr('提炼选文要点，列出待确认的问题') : tr('总结当前笔记，列出待办事项')
    : undefined
  return <div className="personal-examples" data-compact={compact} aria-label={tr('对话建议')}>
    {selected && (!compact || !suggestions?.length) && <p className="personal-skill-summary" title={selected.description}>
      {selected.collaboration?.style || selected.description || selected.name}
    </p>}
    {(contextual ? [contextual, ...prompts] : prompts).map((prompt, i) => {
      const key = translated.get(prompt)
      const text = key ? tr(key) : prompt
      const host = !selected && key === starters[0], drafts = !selected && key === starters[1]
      const status = host && overview?.herdr
        ? [tr('{0} 个会话', overview.sessions), overview.waiting && tr('{0} 个待处理', overview.waiting)].filter(Boolean).join(' · ')
        : drafts && overview?.pending != null ? tr('{0} 条待处理', overview.pending) : undefined
      return <button key={i} type="button" aria-label={text} aria-description={status} title={text} disabled={disabled} onClick={() => choose(text, host || drafts)}>
        <span>{text}</span>
        {status && <small>{status}</small>}
      </button>
    })}
  </div>
}
