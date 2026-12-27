import {useEffect, useState} from 'react'
import {useMutation, useQuery} from '@tanstack/react-query'
import {agentApi, copyText, native, type HerdrInfo, type HerdrMachine} from './api'
import {BatchUpgrade, DeviceDetails, ForgetDevice, UpgradeDevice, VersionSettings} from './DeviceDetails'
import {ServiceDialog, type ServiceSelection} from './DeviceService'
import {hostdEndpoint} from './hostApi'
import {HostMonitorPanel} from './HostMonitorPanel'
import {Icon} from './Icon'
import type {useHerdrInbox} from './Inbox'
import {tr} from './i18n'
import {platformDetails, terminalCounts, upgrading} from './machineModel'
import type {MCPStatusController} from './useMCPStatus'

export type MachineInbox = Pick<ReturnType<typeof useHerdrInbox>, 'rows' | 'query'>
type Props = {
  herdr?: HerdrInfo | null
  mcp: MCPStatusController
  inbox: MachineInbox
  sessions: (machine: string) => void
  configure?: (machine: string) => void
  skills?: (machine: string) => void
}

export function MachineList({herdr, mcp, inbox, sessions, configure, skills}: Props) {
  const {snapshot, connected, error} = mcp
  const [service, setService] = useState<ServiceSelection>()
  const server = herdr?.machines?.find(m => m.local)
  const clients = snapshot?.clients || []
  const offline = snapshot?.offline || []
  const target = snapshot?.target_version || snapshot?.bundled_version || ''
  const counts = inbox?.query.isSuccess && connected ? terminalCounts(inbox.rows, connected) : null

  function row(m: HerdrMachine | undefined, isServer: boolean, missing = false) {
    const id = isServer ? '' : m!.name
    const name = m?.name || herdr?.core_name || tr('服务端')
    const label = isServer ? tr('服务端 · {0}', name) : tr('客户端 · {0}', name)
    const online = !missing && (isServer ? !!server || !!snapshot : m?.state === 'connected')
    const state = error ? tr('连接状态未知') : !snapshot ? tr('正在读取状态…') : online ? tr('已连接') : tr('已断开')
    const port = isServer ? snapshot?.port : m?.mcp_port
    const status = isServer ? state : 'WS · ' + state
    const title = [label, m?.host !== name && m?.host, status, m?.version && 'Herdr ' + m.version].filter(Boolean).join(' · ')
    const info = platformDetails(m)
    const active = !!snapshot && online
    const address = active && port ? '127.0.0.1:' + port : ''
    const access = tr('配置 {0} 的 MCP', name)
    const available = active && counts
    const offer = isServer ? undefined : snapshot?.upgrades?.[id]
    const busy = upgrading(offer?.status)
    return <div key={id} className="machine-row" data-offline={!active || undefined}>
      <button type="button" className="machine-open" title={title} aria-label={tr('查看 {0} 的会话', name)}
        disabled={!available} onClick={() => sessions(id)}>
        <i className="mcp-dot" data-tone={active ? 'ok' : 'off'} />
        <code>{name}</code>
        <span>{available ? tr('{0} 个活动终端', counts.machines.get(id) || 0) : status}</span>
        {available && <Icon name="right" />}
      </button>
      <div className="machine-meta">
        <span>{info || (isServer ? 'Wuwei' : m?.host || 'WebSocket')}</span>
        {missing && !busy && m?.last_seen_ms && <ForgetDevice key={m.last_seen_ms} name={name} lastSeen={m.last_seen_ms} />}
        {active && skills && <button type="button" className="machine-skill" aria-label={tr('管理 {0} 的 Skill',name)}
          onClick={() => skills(id)}>Skill<Icon name="right"/></button>}
        {active && (configure ?
          <button type="button" title={[access, address].filter(Boolean).join(' · ')} aria-label={access} onClick={() => configure(id)}>
            <code>MCP {port || '—'}</code><Icon name="settings" />
          </button> : <code title={address}>MCP {port || '—'}</code>)}
      </div>
      {!isServer && m && <DeviceDetails machine={m} target={target} online={active}>
        {active && m.can_manage && !!m.connected_ms && <div className="device-actions">
          <button type="button" className="text-button" onClick={() => setService({machine:m, restart:false})}>{tr('诊断与日志')}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => setService({machine:m, restart:true})}>{tr('重启 hostd')}</button>
        </div>}
      </DeviceDetails>}
      {offer && m && <UpgradeDevice key={[m.connected_ms, offer.version, offer.sha256].join('/')} machine={m} offer={offer} />}
    </div>
  }
  return <div className="machine-list">
    {counts && <div className="machine-totals">
      <strong>{tr('{0} 个活动终端', counts.live)}</strong><span>{tr('当前知识库 {0} 个', counts.current)}</span>
    </div>}
    {error && <p role="alert">{error}</p>}
    {inbox?.query.isError && <p role="alert">{tr('无法读取 Herdr 终端')}</p>}
    <div className="machine-group"><strong>{tr('服务端')}</strong><span>{tr('知识库在此写入')}</span></div>
    {row(server, true)}
    <div className="machine-group"><strong>{tr('WS 客户端')}</strong>
      {snapshot && <span>{tr('{0} 台在线', clients.length)}{offline.length > 0 && ' · ' + tr('{0} 台离线', offline.length)}</span>}</div>
    {snapshot && <BatchUpgrade snapshot={snapshot} />}
    {clients.map(m => row(m, false))}
    {offline.map(m => row(m, false, true))}
    {!error && !clients.length && !offline.length &&
      <p role="status">{snapshot ? tr('还没有客户端连接') : tr('正在读取状态…')}</p>}
    {snapshot?.device_warning && <p role="alert">{tr('设备记录读写失败，重启后可能丢失变更。')}</p>}
    {service && <ServiceDialog selection={service} snapshot={snapshot} close={() => setService(undefined)} />}
    {snapshot && target && <VersionSettings snapshot={snapshot} target={target} />}
    {snapshot && !snapshot.available && <p role="alert">{tr('服务端 HTTP MCP 未启动')}</p>}
  </div>
}

function ConnectClient({mcp}: Pick<Props, 'mcp'>) {
  const endpoint = native ? '' : hostdEndpoint()
  const [name, setName] = useState('devbox')
  const copy = useMutation({mutationFn: copyText})
  const valid = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(name) && !['local', '__local__'].includes(name)
  const taken = mcp.snapshot?.clients.some(c => c.name === name)
  const command = 'wuwei-hostd install --server ' + (endpoint || 'wss://server.example/api/hostd/ws') +
    ' --name ' + (valid ? name : 'devbox') + ' --token-file ./hostd_token'
  return <details className="machine-setup">
    <summary>{tr('接入新客户端')}</summary>
    <div>
      <p>{tr('把服务端的 hostd_token 安全地放到客户端，在该文件所在目录运行命令。')}</p>
      <label>{tr('机器名')}<input value={name} maxLength={64} spellCheck={false}
        onChange={e => {setName(e.target.value); copy.reset()}} /></label>
      {!valid ? <p role="alert">{tr('请使用字母、数字或下划线开头的有效机器名')}</p> :
        taken && <p role="alert">{tr('这台机器已在线，请使用其他名称')}</p>}
      {mcp.snapshot?.offline?.some(m => m.name === name) && <p>{tr('连接后会更新同名设备的离线记录。')}</p>}
      {!endpoint && <p>{tr('请将示例域名替换为服务端的 HTTPS 域名。')}</p>}
      <code>{command}</code>
      <button type="button" className="plain-button" disabled={!valid || taken || copy.isPending}
        onClick={() => copy.mutate(command)}>{copy.isSuccess ? tr('已复制') : copy.error ? tr('复制失败') : tr('复制命令')}</button>
    </div>
  </details>
}

export function MachineSettings({root, refreshHerdr, ...props}: Props & {root: string; refreshHerdr: () => Promise<void>}) {
  const {mcp, inbox} = props
  const [diagnostics, setDiagnostics] = useState(false)
  const empty = useQuery({queryKey:['herdr', '', ''], queryFn: () => agentApi.herdr(''), enabled: !root, retry:false})
  const refresh = useMutation({mutationFn: async () => {
    await Promise.all([mcp.refresh(), root ? refreshHerdr() : empty.refetch(), root && inbox.query.refetch({cancelRefetch:false})])
  }})
  useEffect(() => { if (root) void refreshHerdr() }, [root, refreshHerdr])
  return <div id="settings-content" className="settings-pane machine-settings" role="tabpanel" aria-label={tr('机器与终端')}>
    <div className="machine-heading">
      <h3>{tr('服务端与客户端')}</h3>
      <button type="button" className="text-button" onClick={() => refresh.mutate()} disabled={refresh.isPending || mcp.isFetching}>
        <Icon name="refresh" />{tr('刷新')}
      </button>
    </div>
    <MachineList {...props} herdr={root ? props.herdr : empty.data} />
    <ConnectClient mcp={mcp} />
    <details className="machine-diagnostics" onToggle={e => setDiagnostics(e.currentTarget.open)}>
      <summary>{tr('代理与实时事件')}</summary>
      {diagnostics && <HostMonitorPanel root={root} />}
    </details>
  </div>
}
