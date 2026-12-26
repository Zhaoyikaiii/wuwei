import {createContext, useContext, useState} from 'react'
import type {UseQueryResult} from '@tanstack/react-query'
import type {PersonalSkill} from './api'
import {tr} from './i18n'
import {Icon} from './Icon'

type SkillContext = {
  catalog: UseQueryResult<{skills: PersonalSkill[]}>
  selected?: PersonalSkill
  choose: (skill?: PersonalSkill, text?: string) => void
}
export const PersonalSkills = createContext<SkillContext | undefined>(undefined)

const layerNames = {vault: '当前库', personal: '个人', user: '本机', builtin: '内置'} as const

export function skillLabel(skill: PersonalSkill) {
  return skill.collaboration?.label || skill.name || skill.id
}

// An explicit marker is recognized only at the start of a message.
export function skillPrefix(text: string) {
  const match = /^(?:[$＄]|[／/]skill\s+)([\p{L}\p{N}_.-]*)(\s[\s\S]*)?$/iu.exec(text.trimStart())
  if (!match || !match[1] && match[2] || /^[$＄]\d+(?:[.,]\d*)?(?:\s|$)/u.test(text.trimStart())) return
  return {key: match[1], input: match[2]?.trim() ?? '', editing: !match[2]}
}

export function matchSkills(skills: PersonalSkill[], query: string) {
  const q = query.trim().toLowerCase()
  const rank = (s: PersonalSkill) => {
    const names = [s.id, s.name, skillLabel(s)].map(n => n.toLowerCase())
    if (!q) return s.collaboration ? 0 : s.layer === 'vault' ? 1 : s.layer === 'user' ? 3 : 2
    if (names.includes(q)) return 0
    if (names.some(n => n.startsWith(q))) return 1
    if (names.some(n => n.includes(q))) return 2
    return [s.description, s.layer, tr(layerNames[s.layer]), ...(s.triggers ?? []).map(t => t.command)]
      .some(text => text?.toLowerCase().includes(q)) ? 3 : 4
  }
  return skills.map(skill => ({skill, rank: rank(skill)})).filter(s => s.rank < 4)
    .sort((a, b) => a.rank - b.rank).map(s => s.skill)
}

export function SkillTitle({skill}: {skill: PersonalSkill}) {
  const label = skillLabel(skill)
  return <>
    <span className="personal-skill-info">
      <span><strong>{label}</strong>{label !== skill.id && <code>{skill.id}</code>}</span>
      {skill.description && <small>{skill.description}</small>}
    </span>
    <small className="personal-skill-source">{tr(layerNames[skill.layer])}</small>
  </>
}

export function SkillTag({id, name}: {id: string; name?: string}) {
  const context = useContext(PersonalSkills)
  const skill = context?.catalog.data?.skills?.find(s => s.id === id)
  return <button className="personal-used-skill" disabled={!skill}
    title={skill ? tr('再次使用 {0}', name || id) : id} onClick={() => skill && context?.choose(skill)}>
    <Icon name="workflow" />{name || id}
  </button>
}

// The history stores the list request, not a copy of the user's registry.
// A reopened conversation always points to skills still installed here.
export function SkillList() {
  const context = useContext(PersonalSkills)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(false)
  if (!context) return null
  const {catalog, choose} = context
  const all = catalog.data?.skills ?? []
  const matches = matchSkills(all, query)
  return <section className="personal-skill-list" aria-label={tr('可用技能')}>
    {(expanded || !!query) && <input type="search" value={query} placeholder={tr('搜索名称、用途或来源')}
      aria-label={tr('搜索技能')} onChange={e => setQuery(e.target.value)} />}
    {catalog.isPending ? <p role="status">{tr('正在读取…')}</p>
      : catalog.error ? <button type="button" onClick={() => void catalog.refetch()}>{tr('重新加载技能')}</button>
        : !matches.length && <p>{tr('没有匹配的技能')}</p>}
    {(expanded ? matches : matches.slice(0, 4)).map(skill => <button key={skill.id} type="button"
      className="personal-skill-option" title={skill.description} onClick={() => choose(skill)}>
      <SkillTitle skill={skill} />
    </button>)}
    {all.length > 4 && <button type="button" className="personal-skill-more" aria-expanded={expanded}
      onClick={() => { setExpanded(!expanded); setQuery('') }}>
      {expanded ? tr('收起') : tr('查看全部 {0} 个技能', all.length)}
    </button>}
  </section>
}
