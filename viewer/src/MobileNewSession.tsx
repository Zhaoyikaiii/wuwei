import {useRef, useState} from 'react'
import {agentApi, errorText, inboxSnapshot, type Engine, type HerdrTerminal} from './api'
import {isLiveTerminal} from './agentLabels'
import {useDesk} from './desk'
import {DirectoryHints} from './DirectoryHints'
import {tr} from './i18n'
import type {useHerdrInbox} from './Inbox'
import {inboxRows, agentKey, type InboxRow} from './inboxModel'
import {machineOption, terminalHost} from './machineModel'
import {useKeyboardViewport} from './MobileSession'
import {Modal} from './Search'
import type {AgentController} from './useAgentCards'
import type {MCPStatusController} from './useMCPStatus'
import {useSessionDrafts} from './WorkspaceDrafts'
import {agentLaunch, cliNames, cliProviders, detectedCLI, modelsFor, sessionEngine} from './machineBot'
import {useSessionApproval} from './useSessionApproval'
import {hostLabel, MachineModelDialog, useMachineConfig} from './shell/MachineBar'
import {Icon} from './Icon'
import {ModelPopover, useModelDisplayName, useWarmAgentModels} from './ModelPopover'

type Props = {
  initial: string; group: string; agents: AgentController; mcp: MCPStatusController
  inbox: ReturnType<typeof useHerdrInbox>; close: () => void; open: (row: InboxRow, agent: boolean) => void
}

export function MobileNewSession({initial, group, agents, mcp, inbox, close, open}: Props) {
  const {root, groupId} = useDesk()
  const [machine, setMachine] = useState(initial)
  const [directory, setDirectory] = useState('')
  const [suggest, setSuggest] = useState(false)
  const [command, setCommand] = useState('')
  const [agent, setAgent] = useState(false)
  const [editing, setEditing] = useState(false)
  const config = useMachineConfig()
  const [provider, setProvider] = useState<Engine['provider']>()
  const [modelOverride, setModelOverride] = useState<string>()
  const baseEngine = sessionEngine(modelsFor(config.data?.config, machine || 'local').agent, provider)
  const engine: Engine = modelOverride === undefined ? baseEngine : {...baseEngine, model: modelOverride}
  const modelDisplay = useModelDisplayName(engine.provider, engine.model, machine)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<HerdrTerminal>()
  const submitting = useRef(false)
  const input = useKeyboardViewport<HTMLInputElement>()
  const drafts = useSessionDrafts()
  const server = agents.herdr?.machines?.find(m => m.local)
  const clients = mcp.snapshot?.clients.filter(terminalHost) || []
  const target = machine ? clients.find(m => m.name === machine) : server
  const host = {id: machine || 'local', online: !!target, device: target}
  useWarmAgentModels(!!target)
  const approval = useSessionApproval({provider: agent ? engine.provider : undefined, machine: target,
    scope: [machine, root, groupId], disabled: !target || busy || !!created})
  const cwd = directory.trim()
  const windows = target?.os === 'windows'
  const invalid = cwd && target && !(windows ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i : /^\//).test(cwd)
  const ready = (!agent || !!config.data) && !!target && !!groupId && !invalid && !busy && !mcp.error && agents.herdr?.available && (created || inbox.query.isSuccess)
  const paths = [...new Set(inbox.rows.flatMap(({terminal: t}) =>
    (t.machine || '') === machine && t.cwd ? [t.cwd] : []))].slice(0, 5)

  async function create() {
    if (!ready || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    let term = created
    try {
      if (!term) {
        term = await agents.spawnTerminal({machine: machine || undefined, cwd: cwd || undefined,
          ...agent && agentLaunch(engine, command.trim(), approval.mode)})
        setCreated(term)
      }
      const fresh = await inbox.query.refetch({throwOnError:true})
      if (!input.current) return
      const {address} = term
      const item = fresh.data?.find(({terminal: t}) => t.address === address)
      const t = item?.terminal
      const snapshot = item && inboxSnapshot(item)
      if (!item?.current_vault || !t || !snapshot || t.pid !== term.pid || (t.machine || '') !== machine ||
          (term.machine || '') !== machine || (term.group_id && term.group_id !== groupId) ||
          t.group_id !== groupId || (term.vault && term.vault !== t.vault) ||
          !isLiveTerminal(t) || item.exit_code != null || (machine && item.machine_state !== 'connected')) {
        setError(tr('已创建 {0}，暂时无法确认终端身份。未发送命令。', term.address))
        return
      }
      const [row] = inboxRows([item], groupId, [])
      if (agent && command.trim()) {
        drafts(agentKey(root, row)).update({sent: [{id:'initial', at: item.created_ms || Date.now(), text:command, pending:false}]})
      } else if (command.trim()) {
        const draft = drafts(agentKey(root, row))
        // A delayed lookup or an unexpected prompt requires manual input.
        // Never automatically retry a command, even if its reply was lost.
        if (created || item.kind || t.turn || (t.status && t.status !== 'idle' && t.status !== 'live')) {
          draft.update({shellCommand:command})
        } else {
          const result = await agentApi.sendInboxInput(snapshot, {text:command}).catch(() => undefined)
          draft.update(result?.ok
            ? {delivery:{state:'sent', at:Date.now()}}
            : {shellCommand:command, delivery:{state:'error'}})
        }
      }
      if (input.current) open(row, agent)
    } catch (e) {
      setError(term ? tr('已创建 {0}，暂时无法确认终端身份。未发送命令。', term.address) : errorText(e))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <Modal title={tr('新建会话')} className="mobile-detail mobile-launch" close={() => { if (!busy) close() }}>
    <header className="mdeck-sheet-header mobile-header">
      <button type="button" className="mobile-back" disabled={busy} onClick={close}>{tr('返回')}</button>
      <strong>{tr('新建会话')}</strong>
      <span>{group}</span>
    </header>
    <div className="mobile-scroll">
      <div className="mdeck-form-card">
      <fieldset disabled={busy || !!created}>
        <label>{tr('目标机器')}
          <select value={machine} onChange={event => {
            setMachine(event.target.value); setProvider(undefined); setModelOverride(undefined); setDirectory(''); setSuggest(false); setCommand(''); setError('')
          }}>
            <option value="*" disabled>{tr('选择在线机器')}</option>
            {server && <option value="">{tr('服务端 · {0}', server.name)}</option>}
            {clients.map(m => <option key={m.name} value={m.name}>{machineOption(m)}</option>)}
            {machine !== '*' && !target && <option value={machine} disabled>{machine || tr('服务端')} · {tr('已断开')}</option>}
          </select>
        </label>
        <div className="mobile-kind" role="group" aria-label={tr('新建会话')}>
          <button type="button" aria-pressed={!agent} onClick={() => {setAgent(false); setProvider(undefined); setModelOverride(undefined); setCommand('')}}>{tr('终端')}</button>
          <button type="button" aria-pressed={agent} onClick={() => {setAgent(true); setCommand('')}}>Agent</button>
          {target && <button type="button" onClick={() => setEditing(true)}>{tr('机器模型')}</button>}
        </div>
        {agent && <div className="mobile-launch-options">
          <div className="mobile-launch-field">
            <span>Agent</span>
            <ModelPopover
              label={tr('选择 Agent 与模型')}
              agent={engine.provider}
              model={engine.model}
              agents={cliProviders.map(id => ({
                id,
                label: id,
                installed: detectedCLI(host, config.data, id),
              }))}
              machine={machine}
              machineLabel={hostLabel(host)}
              extraAction={target ? {label: tr('机器模型'), run: () => setEditing(true)} : undefined}
              trigger={{
                className: 'agent-model-button',
                'aria-label': tr('选择 Agent'),
                disabled: !target,
                children: <>
                  <span>{cliNames[engine.provider]}{modelDisplay ? ' · ' + modelDisplay : ''}</span>
                  <Icon name="down" />
                </>,
              }}
              onSelect={(nextProvider, nextModel) => {
                setProvider(nextProvider as Engine['provider'])
                setModelOverride(nextModel)
              }}
            />
          </div>
          {approval.picker}
        </div>}
        <label>{tr('工作目录（可选）')}
          <input ref={input} value={directory} disabled={!target} onFocus={() => setSuggest(true)}
            onChange={event => { setDirectory(event.target.value); setSuggest(true) }}
            aria-invalid={!!invalid && !suggest} spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off"
            placeholder={tr('默认目录')} />
        </label>
        {suggest && target && !busy && !created && <DirectoryHints key={machine} machine={target} value={directory}
          choose={setDirectory} close={() => setSuggest(false)} />}
        {invalid && (suggest
          ? <p>{tr('选择提示中的目录或填写绝对路径。')}</p>
          : <p role="alert">{tr('请输入目标机器上的绝对路径，或在首条命令中使用 cd。')}</p>)}
        {target && paths.length > 0 && <div className="mobile-paths" role="group" aria-label={tr('会话目录')}>
          {paths.map(path => <button type="button" key={path} title={path} aria-pressed={path === cwd}
            onClick={() => { setDirectory(path === cwd ? '' : path); setSuggest(false) }}><code><bdi dir="ltr">{path}</bdi></code></button>)}
        </div>}
        <label>{agent ? tr('输入消息') : tr('首条命令（可选）')}
          <input value={command} disabled={!target} onFocus={() => setSuggest(false)} onChange={event => setCommand(event.target.value)}
            spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" placeholder={agent ? tr('任务（可选）') : windows ? 'cd C:\\work' : 'cd ~/work'} />
        </label>
      </fieldset>
      </div>
      {agent ? engine.model && <p className="ui-meta">{engine.model}</p>
        : <p>{tr('新会话使用目标机器的 Shell。留空即可直接进入终端。')}</p>}
      {(error || mcp.error || inbox.query.isError) && <p role="alert">{error || mcp.error || tr('无法读取 Herdr 终端')}</p>}
      <button type="button" className="primary-button" onClick={() => void create()} disabled={!ready}>
        {busy ? tr('正在连接终端…') : created ? tr('重新查找会话') : agent ? tr('打开 Agent') : command.trim() ? tr('创建并运行') : tr('打开终端')}
      </button>
    </div>
    {editing && <MachineModelDialog machine={host} close={() => setEditing(false)}/>}
  </Modal>
}
