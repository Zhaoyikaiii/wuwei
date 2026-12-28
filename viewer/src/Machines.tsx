import {useEffect, useState} from 'react'
import {useMutation, useQuery} from '@tanstack/react-query'
import {agentApi, type HerdrInfo, type HerdrMachine} from './api'
import {BatchUpgrade, DeviceDetails, ForgetDevice, UpgradeDevice, VersionSettings} from './DeviceDetails'
import {ServiceDialog, type ServiceSelection} from './DeviceService'
import {DeviceManager} from './DeviceManager'
import {HostMonitorPanel} from './HostMonitorPanel'
import {Icon} from './Icon'
import type {useHerdrInbox} from './Inbox'
import {tr} from './i18n'
import {platformDetails, terminalCounts, terminalHost, upgrading} from './machineModel'
import type {MCPStatusController} from './useMCPStatus'

export type MachineInbox = Pick<ReturnType<typeof useHerdrInbox>, 'rows' | 'query'>
type Props = {
  herdr?: HerdrInfo | null
  mcp: MCPStatusController
  inbox: MachineInbox
  sessions: (machine: string) => void
  startSession?: (machine: string) => void
  configure?: (machine: string) => void
  skills?: (machine: string) => void
}

export function MachineList({herdr, mcp, inbox, sessions, startSession, configure, skills}: Props) {
  const {snapshot, connected, error} = mcp
  const [manage, setManage] = useState(false)
  useEffect(() => {
    if (mcp.notifications?.requested) setManage(true)
  }, [mcp.notifications?.requested])
  const [service, setService] = useState<ServiceSelection>()
  const server = herdr?.machines?.find(m => m.local)
  const clients = snapshot?.clients || []
  const offline = snapshot?.offline || []
  const target = snapshot?.target_version || snapshot?.bundled_version || ''
  const counts = inbox?.query.isSuccess && connected ? terminalCounts(inbox.rows, connected) : null

  function row(m: HerdrMachine | undefined, isServer: boolean, missing = false) {
    const id = isServer ? '' : m!.name
    const name = m?.name || herdr?.core_name || tr('服务端')
    const alias = m?.device_id && snapshot?.devices?.find(d => d.device_id === m.device_id)?.label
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
    const canRun = active && (isServer || !!m && terminalHost(m))
    const available = canRun && counts
    const offer = isServer || m?.collect_only ? undefined : snapshot?.upgrades?.[id]
    const busy = upgrading(offer?.status)
    return <div key={id} className="machine-row" data-offline={!active || undefined}>
      <button type="button" className="machine-open" title={title} aria-label={tr('查看 {0} 的会话', name)}
        disabled={!available} onClick={() => sessions(id)}>
        <i className="mcp-dot" data-tone={active ? 'ok' : 'off'} />
        <code>{alias ? alias + ' · ' + name : name}</code>
        <span>{active && m?.collect_only ? tr('仅采集') : active && !canRun ? tr('Herdr 暂时无法连接') :
          available ? tr('{0} 个活动终端', counts.machines.get(id) || 0) : status}</span>
        {available && <Icon name="right" />}
      </button>
      {canRun && startSession && <button type="button" className="machine-new" aria-label={tr('在 {0} 新建会话', name)}
        aria-haspopup="dialog" onClick={() => startSession(id)}><Icon name="plus" />{tr('新建会话')}</button>}
      <div className="machine-meta">
        <span>{info || (isServer ? 'Wuwei' : m?.host || 'WebSocket')}</span>
        {missing && !busy && m?.last_seen_ms && <ForgetDevice key={m.last_seen_ms} name={name} lastSeen={m.last_seen_ms} />}
        {active && !m?.collect_only && skills && <button type="button" className="machine-skill" aria-label={tr('管理 {0} 的 Skill',name)}
          onClick={() => skills(id)}>Skill<Icon name="right"/></button>}
        {active && !m?.collect_only && (configure ?
          <button type="button" title={[access, address].filter(Boolean).join(' · ')} aria-label={access} onClick={() => configure(id)}>
            <code>MCP {port || '—'}</code><Icon name="settings" />
          </button> : <code title={address}>MCP {port || '—'}</code>)}
      </div>
      {!isServer && m && <DeviceDetails machine={m} target={target} online={active}>
        {active && m.can_manage && !!m.connected_ms && <div className="device-actions">
          <button type="button" className="text-button" onClick={() => setService({machine:m, restart:false})}>{tr('诊断与日志')}</button>
          {!m.collect_only && <button type="button" className="text-button" disabled={busy} onClick={() => setService({machine:m, restart:true})}>{tr('重启 hostd')}</button>}
        </div>}
      </DeviceDetails>}
      {offer && m && <UpgradeDevice key={[m.connected_ms, offer.version, offer.sha256].join('/')} machine={m} offer={offer} />}
    </div>
  }
  if (manage) return <DeviceManager mcp={mcp} close={() => setManage(false)} />
  return <div className="machine-list">
    <div className="machine-totals">
      {counts && <><strong>{tr('{0} 个活动终端', counts.live)}</strong><span>{tr('当前知识库 {0} 个', counts.current)}</span></>}
      <button type="button" className="plain-button" onClick={() => setManage(true)}>{tr('设备管理')}<Icon name="right" /></button>
    </div>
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
    {snapshot?.device_warning && <p role="alert">{tr('服务端无法读写设备记录、监控历史或事件队列，请检查数据目录。')}</p>}
    {service && <ServiceDialog selection={service} snapshot={snapshot} close={() => setService(undefined)} />}
    {snapshot && target && <VersionSettings snapshot={snapshot} target={target} />}
    {snapshot && !snapshot.available && <p role="alert">{tr('服务端 HTTP MCP 未启动')}</p>}
  </div>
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
    <details className="machine-diagnostics" onToggle={e => setDiagnostics(e.currentTarget.open)}>
      <summary>{tr('代理与实时事件')}</summary>
      {diagnostics && <HostMonitorPanel root={root} />}
    </details>
  </div>
}
