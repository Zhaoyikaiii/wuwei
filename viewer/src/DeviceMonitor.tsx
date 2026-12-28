import {useEffect, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {agentApi} from './api'
import {DeviceTime, useDeviceUpdate} from './DeviceDetails'
import {eventDescription} from './deviceNotifications'
import {tr} from './i18n'
import type {DeviceProfile, MonitorRules, MonitorStatus} from './mygo'
import type {MCPStatusController} from './useMCPStatus'

function RuleEditor({rules, close}: {rules:MonitorRules; close:() => void}) {
  const update = useDeviceUpdate(agentApi.setMonitorRules)
  const cache = useQueryClient()
  const fields = [
    ['cpu',tr('CPU 使用率 ≥ (%)'),0.01,100,0.01],
    ['memory',tr('内存使用率 ≥ (%)'),0.01,100,0.01],
    ['disk',tr('磁盘可用 ≤ (%)'),0.01,100,0.01],
    ['pending',tr('待确认事件 ≥ (条)'),1,8192,1],
    ['offline_sec',tr('离线持续 ≥ (秒)'),10,86400,1],
  ] as const
  return <form className="monitor-editor" onSubmit={e => {
    e.preventDefault()
    const values = new FormData(e.currentTarget)
    const next = {...rules}
    for (const [key] of fields) next[key] = Number(values.get(key))
    update.mutate(next,{onSuccess:() => {
      void cache.invalidateQueries({queryKey:['hostd-metrics']})
      close()
    }})
  }}>
    <p>{tr('规则适用于此服务端的全部设备。历史趋势按当前阈值判断。')}</p>
    <fieldset className="monitor-fields" disabled={update.isPending}>
      {fields.map(([key,label,min,max,step]) => <label key={key}>{label}
        <input type="number" required defaultValue={rules[key]} min={min} max={max} step={step} name={key}
          inputMode={step === 1 ? 'numeric' : 'decimal'} />
      </label>)}
    </fieldset>
    <div className="device-bar">
      <button className="primary-button" disabled={update.isPending} type="submit">{tr('保存规则')}</button>
      <button className="text-button" disabled={update.isPending} type="button" onClick={close}>{tr('取消')}</button>
    </div>
    {update.isError && <p role="alert">{tr('无法保存规则，请检查阈值和服务端数据目录。')}</p>}
  </form>
}

export function DeviceMonitor({monitor, devices, notifications}: {
  monitor:MonitorStatus; devices:DeviceProfile[]; notifications:MCPStatusController['notifications']
}) {
  const [editing,edit] = useState(false)
  const [all,expand] = useState(false)
  const panel = useRef<HTMLDetailsElement>(null)
  const {requested, request, supported, enabled, failed, toggle} = notifications
  useEffect(() => {
    if (!requested || !panel.current) return
    panel.current.open = true
    panel.current.querySelector('summary')?.focus()
    request(false)
  },[requested,request])
  const names = new Map(devices.map(d => [d.device_id,d.label || d.name]))
  const events = (monitor.events || []).filter(e => names.has(e.device_id))
  const r = monitor.rules
  return <details ref={panel} className="device-details fleet-panel monitor-panel">
    <summary>{tr('告警与恢复')}<span className="device-time">
      {events.length ? <DeviceTime short ms={events[0].time_ms} /> : tr('告警规则')}
    </span></summary>
    <div className="fleet-content">
      {monitor.warning && <p role="alert">{tr('无法读取告警规则，请检查服务端数据目录。')}</p>}
      {editing ? <RuleEditor rules={r} close={() => edit(false)} /> : <>
        <p>{tr('CPU ≥ {0}% · 内存 ≥ {1}% · 磁盘可用 ≤ {2}%',r.cpu,r.memory,r.disk)}</p>
        <p>{tr('待确认 ≥ {0} 条 · 离线 ≥ {1} 秒 · 新增丢弃事件',r.pending,r.offline_sec)}</p>
        <div className="device-bar">
          <button className="text-button" type="button" onClick={() => edit(true)}>{tr('编辑告警规则')}</button>
          {supported && <button className="text-button" type="button" onClick={() => void toggle()}>
            {enabled ? tr('关闭设备通知') : tr('开启设备通知')}
          </button>}
        </div>
        {supported && <p>{tr('开启后，在页面运行期间接收本机浏览器通知。')}</p>}
        {failed && <p role="alert">{tr('无法发送设备通知，请检查浏览器权限。')}</p>}
      </>}
      <strong>{tr('本次服务启动以来')}</strong>
      {!events.length ? <p>{tr('暂无告警或恢复记录。')}</p> :
        <ol className="fleet-ranking">
          {events.slice(0,all ? undefined : 5).map(e =>
            <li key={e.id}>
              <div className="fleet-label">
                <strong>{names.get(e.device_id)}</strong>
                <span className={e.recovered ? 'monitor-recovered' : 'device-warning'}>{eventDescription(e)}</span>
              </div>
              <DeviceTime ms={e.time_ms} short />
            </li>)}
        </ol>}
      {events.length > 5 && <button type="button" className="text-button" onClick={() => expand(!all)}>
        {all ? tr('仅显示前 5 项') : tr('查看全部 {0} 项',events.length)}
      </button>}
    </div>
  </details>
}
