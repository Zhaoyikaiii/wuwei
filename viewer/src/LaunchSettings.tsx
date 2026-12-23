import {useState} from 'react'
import {groupLabel} from './groupState'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {AgentController} from './useAgentCards'
import type {Walk} from './useWalk'
import {launchers, localShell, type Launcher} from './workspaceTerminal'

export const commands = Object.keys(launchers) as Launcher[]

export function LaunchSettings({walk, agents, back}: {
  walk: Pick<Walk, 'group' | 'root' | 'setLaunch'>; agents: Pick<AgentController, 'herdr'>; back?: () => void
}) {
  const [saved, setSaved] = useState(false)
  const [profile, setProfile] = useState(walk.group.launch || localShell)
  const remotes = agents.herdr?.machines?.filter(m => !m.local) || []
  const missing = profile.machine && !remotes.some(m => m.name === profile.machine)
  return <>
    {back && <div className="terminal-picker-head">
      <button type="button" onClick={back}><Icon name="left" />{tr('返回')}</button>
      <strong>{tr('启动设置')}</strong><span>{groupLabel(walk.group)}</span>
    </div>}
    <form className="terminal-settings" onChange={() => setSaved(false)} onSubmit={e => {
      e.preventDefault()
      walk.setLaunch({...profile, cwd: profile.cwd.trim()})
      if (back) back()
      else setSaved(true)
    }}>
      <label>{tr('目标机器')}
        <select autoFocus={!!back} value={profile.machine} onChange={e => setProfile({...profile, machine: e.target.value, cwd: '', yolo: false})}>
          <option value="">{tr('本机')}</option>
          {missing && <option disabled value={profile.machine}>{profile.machine} · {tr('不可用')}</option>}
          {remotes.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select>
      </label>
      <label>{tr('工作目录')}
        <input value={profile.cwd} placeholder={profile.machine ? tr('留空使用远端默认目录') : walk.root}
          onChange={e => setProfile({...profile, cwd: e.target.value})} />
      </label>
      <label>{tr('默认启动项')}
        <select value={profile.command} onChange={e => setProfile({...profile, command: e.target.value as Launcher})}>
          {commands.map(c => <option key={c} value={c}>{launchers[c]}</option>)}
        </select>
      </label>
      <label className="terminal-yolo">
        <input type="checkbox" checked={!!profile.yolo} onChange={e => setProfile({...profile, yolo: e.target.checked})} />
        <span>{tr('YOLO 启动')}<small>{tr('新建 Codex 和 Claude 时跳过审批，Codex 同时关闭沙箱。')}</small></span>
      </label>
      <button type="submit" className="primary-button" disabled={!!missing}>{tr('保存到当前工作组')}</button>
      {saved && <small role="status">{tr('已保存，新启动的会话生效。')}</small>}
    </form>
  </>
}
