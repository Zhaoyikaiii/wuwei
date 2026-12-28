import {machineOption} from './machineModel'
import {useMutation} from '@tanstack/react-query'
import {useState} from 'react'
import {providerName} from './agentLabels'
import {AgentModelPicker} from './AgentModelPicker'
import {chooseModel, modelKey} from './agentModels'
import {agentApi, errorText} from './api'
import {DirectoryInput} from './DirectoryHints'
import {groupLabel} from './groupState'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {AgentController} from './useAgentCards'
import type {Walk} from './useWalk'
import {launchers, localShell, type Launcher, type LaunchProfile} from './workspaceTerminal'

export const commands = Object.keys(launchers) as Launcher[]

// Completion leaves a separator for the next segment. Terminal matching
// compares the saved path to the reported cwd, including any trailing slash.
function launchPath(value = '') {
  const path = value.trim()
  if (path.startsWith('/')) return path.replace(/([^/])\/+$/, '$1')
  if (/^[a-z]:[\\/]/i.test(path)) return path.replace(/([^:\\/])[\\/]+$/, '$1')
  return path
}

export function LaunchSettings({walk, agents, back}: {
  walk: Pick<Walk, 'group' | 'root' | 'setLaunch'>
  agents: Pick<AgentController, 'herdr' | 'providers' | 'config' | 'configLoaded' | 'configError' | 'reloadConfig'>
  back?: () => void
}) {
  const [message, setMessage] = useState('')
  const [agent, setAgent] = useState<string>()
  const [model, setModel] = useState<string>()
  const {configLoaded, configError, providers} = agents
  const provider = agent ?? agents.config.default_provider ?? ''
  const modelHint = tr('模型按知识库和智能体保存。留空使用智能体默认模型，已连接的终端保持原配置。')
  const saveAgent = useMutation({
    scope: {id: 'default-agent'},
    networkMode: 'always',
    mutationFn: async (id: string) => {
      const cfg = await agentApi.config()
      await agentApi.saveConfig({...cfg, default_provider: id})
      await agents.reloadConfig()
    },
  })
  const [draft, setProfile] = useState<LaunchProfile>()
  const profile = draft ?? walk.group.launch ?? localShell
  const machines = agents.herdr?.machines || []
  const remotes = machines.filter(m => !m.local)
  // The server can list its directories even without a running Herdr core.
  const server = machines.length ? machines.find(m => m.local) :
    {local:true, transport:'local', name:'', os:/^[a-z]:[\\/]/i.test(walk.root) ? 'windows' : undefined}
  const target = profile.machine ? remotes.find(m => m.name === profile.machine) : server
  const missing = walk.root && profile.machine && !target
  const fallback = profile.repository || (profile.machine ? '' : walk.root)
  function changePath(field: 'repository' | 'cwd', value: string) {
    setProfile({...profile, [field]: value})
    setMessage('')
  }
  return <>
    {back && <div className="terminal-picker-head">
      <button type="button" onClick={back}><Icon name="left" />{tr('返回')}</button>
      <strong>{tr('启动设置')}</strong><span>{groupLabel(walk.group)}</span>
    </div>}
    <form className="terminal-settings" inert={saveAgent.isPending} onChange={() => setMessage('')} onSubmit={async e => {
      e.preventDefault()
      // 工作组终端和 AI 对话共用保存入口，只写入修改过的智能体偏好。
      if (agent && agent !== agents.config.default_provider) {
        try { await saveAgent.mutateAsync(agent) }
        catch (err) { setMessage(tr('设置保存失败 · {0}', errorText(err))); return }
      }
      if (draft || back) walk.setLaunch({...profile, cwd: launchPath(profile.cwd), repository: launchPath(profile.repository) || undefined})
      if (back) { back(); return }
      const stored = model === undefined || chooseModel(modelKey(walk.root, provider), model)
      setProfile(undefined)
      setAgent(undefined)
      setModel(undefined)
      setMessage(stored ? tr('已保存，新启动的会话生效。') : tr('无法保存模型选择，仅在本次会话中生效'))
    }}>
      {walk.root && <>
        <label>{tr('目标机器')}
          <select autoFocus={!!back} value={profile.machine} onChange={e => setProfile({...profile, machine: e.target.value, cwd: '', repository: undefined, yolo: false})}>
            <option value="" disabled={!server}>{tr('服务端')}</option>
            {missing && <option disabled value={profile.machine}>{profile.machine} · {tr('不可用')}</option>}
            {remotes.map(m => <option key={m.name} value={m.name}>{machineOption(m)}</option>)}
          </select>
        </label>
        <DirectoryInput key={'repository:' + profile.machine} machine={target} label={tr('Git 仓库目录（仅本机配置）')}
          value={profile.repository || ''} placeholder={tr('工作目录留空时在此启动，不参与知识库同步')}
          onChange={value => changePath('repository', value)} />
        <DirectoryInput key={'cwd:' + profile.machine} machine={target} label={tr('工作目录')}
          value={profile.cwd} fallback={fallback} placeholder={fallback || tr('留空使用远端默认目录')}
          onChange={value => changePath('cwd', value)} />
        <label>{tr('终端启动项')}
          <select value={profile.command} onChange={e => setProfile({...profile, command: e.target.value as Launcher})}>
            {commands.map(c => <option key={c} value={c}>{launchers[c]}</option>)}
          </select>
        </label>
      </>}
      {!back && (configError || !configLoaded ? <p role="status">{configError || tr('正在读取设置…')}</p>
        : !providers.length ? <p role="status">{tr('未找到可用的 Herdr 智能体')}</p> : <>
          <label>{tr('默认智能体（全局）')}
            <select value={provider} onChange={e => { setAgent(e.target.value); setModel(undefined) }}>
              {providers.map(p => <option key={p.id} value={p.id}>{providerName(p)}</option>)}
            </select>
          </label>
          {walk.root && <div className="herdr-settings-model" title={modelHint}>{tr('当前知识库的模型')}
            <AgentModelPicker root={walk.root} provider={provider} hint={modelHint} value={model}
              onSelect={id => { setModel(id); setMessage('') }} />
          </div>}
        </>)}
      {walk.root && <label className="terminal-yolo">
        <input type="checkbox" checked={!!profile.yolo} onChange={e => setProfile({...profile, yolo: e.target.checked})} />
        <span>{tr('YOLO 启动')}<small>{tr('新建 Codex 和 Claude 时跳过审批，Codex 同时关闭沙箱。')}</small></span>
      </label>}
      <button type="submit" className="primary-button" disabled={!!missing || saveAgent.isPending || (!walk.root && !agent)}>
        {saveAgent.isPending ? tr('保存中…') : back ? tr('保存到当前工作组') : tr('保存启动设置')}
      </button>
      {message && <small role="status">{message}</small>}
    </form>
  </>
}
