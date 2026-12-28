import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {agentApi, errorText, type HerdrMachine, type MCPStatusSnapshot} from './api'
import {DeviceTime} from './DeviceDetails'
import {tr, type Message} from './i18n'
import {upgrading} from './machineModel'
import {Modal} from './Search'

export type ServiceSelection = {machine: HerdrMachine; restart: boolean}

const events: Record<string, Message> = {
  started:'连接进程启动', listening:'本地端口开始监听', herdr_unavailable:'无法连接 Herdr',
  mcp_unavailable:'本地端口监听失败', hook_unavailable:'Hook 未监听', outbox_unavailable:'事件队列不可用',
  connected:'WS 已连接', disconnected:'WS 已断开', authentication_failed:'WS 认证失败',
  connect_failed:'WS 连接失败', restart:'重启连接进程', updating:'开始下载更新',
  update_confirmed:'新版启动检查通过', rolled_back:'已恢复上一版 hostd',
  background_ready:'已配置 Windows 无窗口启动', background_failed:'无窗口启动配置失败，请在安装目录重新运行 wuwei-hostd.exe install',
  update_failed:'更新失败', installed:'已安装更新', startup_failed:'连接进程启动失败',
}

function elapsed(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}

export function ServiceDialog({selection, snapshot, close}: {
  selection: ServiceSelection; snapshot: MCPStatusSnapshot | null; close: () => void
}) {
  const {machine:{name, connected_ms, hostd_version}, restart} = selection
  const title = restart ? tr('重启 {0} 的 hostd？', name) : tr('{0} 的诊断与日志', name)
  const current = snapshot?.clients.find(m => m.name === name)
  const valid = !!connected_ms && current?.connected_ms === connected_ms && !(restart && current.collect_only)
  const request = (action: string) => agentApi.hostdService({name, connected_ms:connected_ms!, action})
  const cache = useQueryClient()
  const reboot = useMutation({
    mutationFn: () => request('restart'),
    onSettled: () => cache.invalidateQueries({queryKey:['mcp-status']}),
  })
  const check = useQuery({
    queryKey:['hostd-service', name, connected_ms],
    enabled: !restart && valid,
    queryFn: async () => {
      const [report, log] = await Promise.all([request('doctor'), request('logs')])
      return {report, entries:log.events?.slice().reverse() || []}
    },
    retry:false, refetchInterval:10000,
  })
  const report = check.data?.report
  const details = report && [
    ['WS', report.ws], ['Herdr', report.herdr], ['MCP', current?.collect_only ? null : report.mcp],
    ...(report.collector ? [['Hook', report.collector.hook], [tr('事件队列'), report.collector.outbox]] as const : []),
    [tr('升级公钥'), report.release_key],
  ] as const
  const tools = Object.entries(report?.tools || {})
  const state = reboot.isPending ? tr('等待 hostd 重连…') : reboot.data?.restarted ? tr('已重启，心跳正常')
    : !valid ? tr('设备连接已变化，请关闭后重试。') : ''
  const error = reboot.error || check.error
  return <Modal className="device-review service-review" title={title} close={close}>
    <header className="modal-head">
      <h2>{title}</h2>
      {!restart && <button type="button" className="text-button" disabled={check.isFetching || !valid}
        onClick={() => void check.refetch()}>{tr('刷新')}</button>}
    </header>
    {state && <p role="status">{state}</p>}
    {error && <p role="alert">{errorText(error)}</p>}
    {restart && !state && <p>{tr('WS 和 MCP 会短暂中断，正在运行的终端将保留。')}</p>}
    {!restart && valid && check.isPending && <p role="status">{tr('检查中…')}</p>}
    {!restart && valid && report && <>
      <div className="service-summary">
        <code>hostd {hostd_version}</code><code>PID {report.pid}</code>
        <span>{tr('已运行')} <code>{elapsed(report.uptime_sec)}</code></span>
      </div>
      <ul className="service-checks">
        {details?.map(([label, ok]) => <li key={label}><span>{label}</span>
          <span data-failed={ok === false || undefined}>{ok === null ? tr('已关闭') : ok ? tr('正常') : tr('异常')}</span></li>)}
      </ul>
      {!!tools.length && <section>
        <h3>{tr('可用工具')}</h3>
        <div className="service-tools">{tools.map(([tool, found]) =>
          <code key={tool} data-missing={!found || undefined}>{tool}{!found && ' · ' + tr('未检测到')}</code>)}</div>
      </section>}
      <section>
        <h3>{tr('连接日志')}</h3>
        {check.data?.entries.length ? <ol className="service-log">
          {check.data.entries.map(({event, time_ms}, i) => <li key={i}>
            <DeviceTime ms={time_ms} /><span>{Object.hasOwn(events, event) ? tr(events[event]) : tr('未知事件')}</span>
          </li>)}
        </ol> : <p>{tr('暂无记录')}</p>}
      </section>
    </>}
    <footer>
      <button type="button" className="plain-button" onClick={close}>{restart && !state ? tr('取消') : tr('关闭')}</button>
      {restart && !state && <button type="button" className="primary-button" disabled={upgrading(snapshot?.upgrades?.[name]?.status)}
        onClick={() => reboot.mutate()}>{tr('确认重启')}</button>}
    </footer>
  </Modal>
}
