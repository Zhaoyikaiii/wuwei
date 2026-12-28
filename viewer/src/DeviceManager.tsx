import {useEffect, useState} from 'react'
import {agentApi, errorText, type HerdrMachine} from './api'
import {DeviceTime, useDeviceUpdate} from './DeviceDetails'
import {DeviceActivity} from './DeviceActivity'
import {DeviceFleet} from './DeviceFleet'
import {DeviceMonitor} from './DeviceMonitor'
import {DeviceTrends, metricAlertText} from './DeviceTrends'
import {DevicePairing} from './DevicePairing'
import {Icon} from './Icon'
import {tr} from './i18n'
import {deviceBytes as bytes, deviceUptime as uptime, platformDetails} from './machineModel'
import type {DeviceProfile, HostMetrics, MetricAlert} from './mygo'
import type {MCPStatusController} from './useMCPStatus'

function Metrics({sample, latency, now}: {sample: HostMetrics; latency?: number; now: number}) {
  if (now - sample.sample_ms > 35000) return <p>{tr('监控数据已过期')} · <DeviceTime ms={sample.sample_ms} /></p>
  const {terminals, agents, collector} = sample
  const issues = collector && [
    !collector.herdr && tr('Herdr 暂时无法连接'),
    !collector.mcp && !collector.collect_only && tr('MCP 未监听'),
    !collector.hook && tr('Hook 未监听'),
    !collector.outbox && tr('事件队列不可用'),
  ].filter(Boolean)
  return <>
    <div className="device-stats">
      <span>CPU <code>{sample.cpu.toFixed(1)}%</code></span>
      <span>{tr('内存')} <code>{Math.round(sample.memory_used / sample.memory_total * 100)}%</code></span>
      <span>{tr('磁盘可用')} <code>{sample.disk_total ? bytes(sample.disk_free) : '—'}</code></span>
    </div>
    {!!issues?.length && <p role="status">{issues.join(' · ')}</p>}
    <details className="device-details">
      <summary>{tr('运行详情')}<span className="device-time"><DeviceTime ms={sample.sample_ms} /></span></summary>
      <dl>
        <dt>{tr('系统运行时间')}</dt><dd><code>{uptime(sample.host_uptime)}</code></dd>
        <dt>{tr('逻辑核心')}</dt><dd><code>{sample.cores}</code></dd>
        <dt>{tr('内存')}</dt><dd><code>{bytes(sample.memory_used)} / {bytes(sample.memory_total)}</code></dd>
        <dt>{tr('磁盘可用')}</dt><dd><code>{sample.disk_total ? bytes(sample.disk_free) + ' / ' + bytes(sample.disk_total) : '—'}</code></dd>
        <dt>hostd</dt><dd><code>{uptime(sample.uptime)} · {sample.hostd_cpu.toFixed(1)}% · {bytes(sample.hostd_memory)}</code></dd>
        <dt>{tr('往返 / 断线')}</dt><dd><code>{latency ? latency + ' ms' : '—'} / {sample.disconnects}</code></dd>
        {collector && <>
          <dt>{tr('最近采样')}</dt><dd><DeviceTime ms={collector.last_success_ms} /></dd>
          <dt>Hook</dt><dd>{collector.hook ? tr('正常') : tr('不可用')}</dd>
          <dt>{tr('待确认事件')}</dt><dd>{collector.outbox ? <code>{collector.pending}</code> : tr('不可用')}</dd>
          <dt>{tr('采集失败 / 丢弃事件')}</dt><dd><code>{collector.failures} / {collector.dropped}</code></dd>
          <dt>MCP</dt><dd>{collector.collect_only ? tr('已关闭') : collector.mcp ? tr('正常') : tr('不可用')}</dd>
        </>}
        <dt>Herdr</dt><dd>{terminals ? tr('{0} 个活动终端，{1} 个异常', terminals.live, terminals.errors) :
          collector?.herdr === false ? tr('不可用') : tr('状态未知')}</dd>
        {Object.entries(agents).map(([key, agent]) => <div key={key} className="device-agent">
          <dt>{key}</dt><dd>{agent.version ? <code>{agent.version}</code> : agent.installed ? tr('已安装') : tr('未检测到')}
            {' · '}{tr('{0} 个进程',agent.running)}</dd>
        </div>)}
      </dl>
    </details>
    {sample.activity && <DeviceActivity activity={sample.activity} />}
  </>
}

function Profile({device, close}: {device: DeviceProfile; close: () => void}) {
  const [label, setLabel] = useState(device.label || '')
  const [group, setGroup] = useState(device.group || '')
  const [note, setNote] = useState(device.note || '')
  const [confirm, setConfirm] = useState<'revoke' | 'disable'>()
  const update = useDeviceUpdate(agentApi.updateDevice)
  function apply(action: string) {
    update.mutate({action, device_id:device.device_id, ...action === 'profile' ? {label, group, note} : {}}, {onSuccess:close})
  }
  return <form className="device-form" onSubmit={e => {e.preventDefault(); if (!confirm && !update.isPending) apply('profile')}}>
    <p>{tr('机器名')} <code>{device.name}</code> · {tr('配对时间')} <DeviceTime ms={device.paired_ms} /></p>
    <code className="device-address">ID {device.device_id}</code>
    {!confirm ? <fieldset disabled={update.isPending}>
      <label>{tr('显示名')}<input maxLength={64} placeholder={device.name} value={label} onChange={e => setLabel(e.target.value)} /></label>
      <p>{tr('修改显示名不会改变终端地址。')}</p>
      <label>{tr('分组')}<input maxLength={48} value={group} onChange={e => setGroup(e.target.value)} /></label>
      <label>{tr('备注')}<input maxLength={256} value={note} onChange={e => setNote(e.target.value)} /></label>
      <div className="device-bar">
        <button className="primary-button" type="submit">{tr('保存')}</button>
        <button className="plain-button" type="button" onClick={close}>{tr('取消')}</button>
      </div>
      <div className="device-bar device-access">
        <button className="plain-button" type="button" onClick={() => device.disabled ? apply('enable') : setConfirm('disable')}>
          {device.disabled ? tr('重新启用') : tr('禁用设备')}
        </button>
        <button className="text-button" type="button" data-danger onClick={() => setConfirm('revoke')}>{tr('撤销授权')}</button>
      </div>
    </fieldset> : <>
      <strong>{confirm === 'disable' ? tr('禁用 {0}？',device.name) : tr('撤销 {0} 的授权？',device.name)}</strong>
      <p>{confirm === 'disable' ? tr('设备会立即断开，重新启用后可自动连接。') : tr('立即断开并使凭据永久失效。再次接入需要重新配对。')}</p>
      <div className="device-bar">
        <button className="plain-button" type="button" disabled={update.isPending} onClick={() => setConfirm(undefined)}>{tr('取消')}</button>
        <button className="plain-button" data-danger type="button" disabled={update.isPending} onClick={() => apply(confirm)}>
          {confirm === 'disable' ? tr('确认禁用') : tr('确认撤销')}
        </button>
      </div>
    </>}
    {update.error && <p role="alert">{errorText(update.error)}</p>}
  </form>
}

function DeviceRow({device, machine, now, edit, history, alerts, delta}: {
  device: DeviceProfile; machine?: HerdrMachine; now: number; edit: () => void; history?: boolean; alerts?: MetricAlert[]; delta:boolean
}) {
  const online = !device.disabled && machine?.state === 'connected'
  return <section className="managed-device">
    <div className="device-bar">
      <i className="mcp-dot" data-tone={online ? 'ok' : 'off'} />
      <strong>{device.label || <code>{device.name}</code>}</strong>
      <span>{device.disabled ? tr('已禁用') : online ? tr('已连接') : machine ? tr('已断开') : tr('等待连接')}</span>
      <button type="button" className="text-button" aria-label={tr('编辑 {0}',device.name)} onClick={edit}>{tr('编辑')}</button>
    </div>
    <p>{device.label && <><code>{device.name}</code>{' · '}</>}{platformDetails(machine) || tr('未知系统')}
      {machine?.collect_only && <> · {tr('仅采集')}</>}
      {machine?.hostd_version && <> · <code>hostd {machine.hostd_version}</code></>}</p>
    {device.note && <p>{device.note}</p>}
    {online && machine.metrics && now - machine.metrics.sample_ms <= 35000 && !!alerts?.length && <p role="status" className="device-warning">{alerts.map(a => metricAlertText(a,delta)).join(' · ')}</p>}
    {online ? machine.metrics ? <Metrics sample={machine.metrics} latency={machine.latency_ms} now={now} /> :
      <p>{tr('等待监控数据…')}</p> : !!machine?.last_seen_ms && <p>{tr('最近在线')} <DeviceTime ms={machine.last_seen_ms} /></p>}
    {history && <DeviceTrends deviceID={device.device_id} />}
  </section>
}

export function DeviceManager({mcp, close}: {mcp: MCPStatusController; close: () => void}) {
  const {snapshot, refresh, error, dataUpdatedAt} = mcp
  const [page, setPage] = useState('')
  const [filter, setFilter] = useState('')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => {setNow(Date.now()); void refresh({cancelRefetch:false})}, page === 'add' ? 3000 : 10000)
    return () => clearInterval(timer)
  }, [refresh, page])
  const sampleTime = snapshot?.as_of_ms && dataUpdatedAt ? snapshot.as_of_ms + Math.max(0,now-dataUpdatedAt) : now
  const devices = snapshot?.devices || []
  const editing = devices.find(d => d.device_id === page)
  const machines = new Map([...(snapshot?.offline || []), ...(snapshot?.clients || [])].map(m => [m.device_id, m]))
  const selected = devices.filter(d => [d.name,d.label,d.group,d.note].some(value => value?.toLowerCase().includes(filter.trim().toLowerCase())))
    .sort((a,b) => (a.group || '').localeCompare(b.group || '') || a.name.localeCompare(b.name))
  const back = () => setPage('')
  return <div className="machine-list device-manager">
    <div className="device-bar device-heading">
      <button type="button" className="text-button" onClick={page ? back : close}>
        <Icon name="left" />{page ? tr('设备管理') : tr('返回')}
      </button>
      <strong>{page === 'add' ? tr('添加设备') : page ? tr('编辑设备') : tr('设备管理')}</strong>
      {!page && <button className="primary-button" type="button" onClick={() => {setFilter(''); setPage('add')}}>{tr('添加设备')}</button>}
    </div>
    {snapshot?.device_warning && <p role="alert">{tr('服务端无法读写设备记录、监控历史或事件队列，请检查数据目录。')}</p>}
    {!snapshot ? <p role="status">{error || tr('正在读取状态…')}</p> :
      page === 'add' ? <DevicePairing snapshot={snapshot} done={back} /> :
      editing ? <Profile device={editing} close={back} /> :
      page ? <p>{tr('设备授权已变更，请返回设备列表。')}</p> : <>
        {devices.length > 0 && <input type="search" value={filter} placeholder={tr('搜索设备、分组或备注')} aria-label={tr('搜索设备、分组或备注')}
          onChange={e => setFilter(e.target.value)} />}
        {selected.length > 0 && <DeviceFleet devices={selected} clients={snapshot.clients} now={sampleTime} />}
        {snapshot.monitor && <DeviceMonitor monitor={snapshot.monitor} devices={devices} notifications={mcp.notifications} />}
        {selected.length === 0 && <p role="status">{devices.length ? tr('未找到匹配的设备') : tr('还没有已配对的设备。')}</p>}
        {selected.map((device,i) => <div key={device.device_id}>
          {(!i || device.group !== selected[i-1].group) && <div className="machine-group"><strong>{device.group || tr('未分组')}</strong></div>}
          <DeviceRow device={device} machine={machines.get(device.device_id)} now={sampleTime} edit={() => setPage(device.device_id)}
            history={snapshot.metric_history} delta={!!snapshot.monitor} alerts={snapshot.metric_alerts?.[device.device_id]} />
        </div>)}
      </>}
  </div>
}
