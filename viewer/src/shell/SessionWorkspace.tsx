import {useState} from 'react'
import {isLiveTerminal} from '../agentLabels'
import {agentApi, errorText} from '../api'
import {groupLabel} from '../groupState'
import {tr} from '../i18n'
import {canLink, sameCandidate, type InboxRow} from '../inboxModel'
import {useProjects} from '../ProjectControls'
import type {AgentController} from '../useAgentCards'
import {DropdownMenu} from '../ui'
import {sessionGroup, taskGroup, type ProjectSpace} from './ProjectSessions'
import {Glyph} from './MachineBar'

export function SessionWorkspace({space, row, agents, disabled, refresh}: {
  space: ProjectSpace; row: InboxRow; agents: AgentController; disabled: boolean; refresh: () => void
}) {
  const {walk} = space
  const [linking,setLinking] = useState(false)
  const [issue,setIssue] = useState('')
  const t = row.terminal
  const projects = useProjects()
  const task = projects?.taskPaths?.get(row)
  const group = sessionGroup(row,walk)
  const taskTarget = group ?? (!t.group_id && task ? taskGroup(walk,task) ?? walk.group : undefined)
  const known = new Map(walk.allGroups.map(g => [g.id,groupLabel(g)]))
  const editable = isLiveTerminal(t) && row.exit_code == null && (group || canLink(row,known))
  const choices = walk.groups.filter(g => g.id !== group?.id)
  async function link(id: string) {
    if (linking || disabled || !editable) return
    setLinking(true)
    setIssue('')
    try {
      const fresh = (await agentApi.inbox()).find(item => sameCandidate(row,item) && item.created_ms === row.created_ms)
      if (!fresh || !isLiveTerminal(fresh.terminal) || fresh.exit_code != null ||
          (fresh.machine_state && fresh.machine_state !== 'connected')) throw new Error(tr('终端已变化，请刷新后重试'))
      await agents.bindTerminal(t.address,id)
      refresh()
    } catch (error) {setIssue(errorText(error))}
    finally {setLinking(false)}
  }
  return <div className="sw-link">
    <style href="session-workspace" precedence="default">{styles}</style>
    {group && <button type="button" className="sw-open" title={tr('工作区：{0}',groupLabel(group))}
      onClick={() => space.enter(group.id,task)}>
      <span>{tr('工作区')}</span><strong>{groupLabel(group)}</strong><span aria-hidden="true">↗</span>
    </button>}
    {editable && !!choices.length && <DropdownMenu label={group ? tr('更换工作区') : tr('关联工作区')}
      button={{className:'sw-pick', disabled:linking || disabled, children:<>{!group && tr('关联工作区')}<Glyph name="down"/></>}}
      actions={choices.map(g => ({label:groupLabel(g),run:() => void link(g.id)}))}/>}
    {!group && !editable && <span>{t.group_id && row.current_vault && known.has(t.group_id)
      ? tr('已归档') : t.vault && !row.current_vault ? tr('其他知识库') : tr('未关联')}</span>}
    {task && taskTarget && <button type="button" className="sw-task" title={task} onClick={() => space.enter(taskTarget.id,task)}>
      {projects?.taskTitle?.(task) || space.board?.cards.get(task)?.title || task.split('/').at(-1)?.replace(/\.md$/i,'')}
    </button>}
    {issue && <span role="alert">{issue}</span>}
  </div>
}
const styles = `
.sw-link,.sw-link button { display:flex; min-width:0; align-items:center; gap:6px; font-size:var(--aui-text-sm); color:var(--aui-muted) }
.sw-link { flex-wrap:wrap; gap:2px; max-width:100% }
.sw-link button { padding:0 6px; height:32px; max-width:100%; border-radius:var(--aui-radius-sm) }
.sw-link button:enabled:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.sw-link .sw-open strong,.sw-link .sw-task { text-overflow:ellipsis; overflow:hidden; white-space:nowrap; font-weight:500; color:var(--aui-ink) }
.sw-link .sw-task { display:block; margin-inline-start:8px; font-weight:400; color:var(--aui-nav) }
.sw-link .sw-pick { color:var(--aui-nav) }
.sw-link .sw-pick svg { flex:none }
.sw-link [role=alert] { color:var(--aui-danger); overflow-wrap:anywhere }
`
