import {useQuery} from '@tanstack/react-query'
import {useState} from 'react'
import {agentApi} from './api'
import {DeviceTime} from './DeviceDetails'
import {eventDescription} from './deviceNotifications'
import {getLocale, tr} from './i18n'
import {metricSeries, type Metric} from './metricSeries'
import type {DeviceMetrics, MetricAlert} from './mygo'

export function metricAlertText(alert: MetricAlert, delta = false) {
  if (alert.kind === 'dropped' && !delta) return tr('本次运行已丢弃 {0} 条事件',alert.value)
  return eventDescription(alert)
}

function TrendChart({report, metric, since, label}: {
  report: DeviceMetrics; metric: Metric; since: number; label: string
}) {
  const [selected, select] = useState<number>()
  const {data, max, path, percent} = metricSeries(report.points, metric, since, report.as_of_ms)
  if (!data.length) return <p>{tr('此时段暂无采样。')}</p>
  const index = selected == null ? -1 : data.findIndex(p => p.time === selected)
  const at = index < 0 ? data.length - 1 : index
  const sample = data[at]
  const display = percent ? sample.value.toFixed(1) + '%' : String(sample.value)
  const time = (ms: number) => new Date(ms).toLocaleTimeString(getLocale(), {hour:'2-digit', minute:'2-digit', hourCycle:'h23'})
  function point(clientX: number, target: HTMLElement) {
    const bounds = target.getBoundingClientRect()
    const x = 100 * (clientX - bounds.left) / bounds.width
    select(data.reduce((near, p) => Math.abs(p.x - x) < Math.abs(near.x - x) ? p : near).time)
  }
  return <>
    <div className="trend-value"><code>{display}</code><DeviceTime ms={sample.time} short /></div>
    <div className="trend-chart" role="slider" tabIndex={0} aria-label={label}
      aria-valuemin={1} aria-valuemax={data.length} aria-valuenow={at + 1} aria-valuetext={time(sample.time) + ' · ' + display}
      onPointerDown={e => point(e.clientX, e.currentTarget)}
      onPointerMove={e => point(e.clientX, e.currentTarget)}
      onPointerLeave={e => {if (e.pointerType === 'mouse') select(undefined)}}
      onBlur={() => select(undefined)}
      onKeyDown={e => {
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? data.length - 1 :
          e.key === 'ArrowRight' || e.key === 'ArrowUp' ? at + 1 :
          e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? at - 1 : null
        if (next == null) return
        e.preventDefault()
        select(data[Math.min(data.length - 1, Math.max(0, next))].time)
      }}>
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d="M0 0H100M0 50H100M0 100H100" stroke="var(--aui-border)" vectorEffect="non-scaling-stroke" />
        <path d={path} stroke="var(--aui-accent)" strokeWidth="1.6" strokeLinecap="round" vectorEffect="non-scaling-stroke" fill="none" />
        <line x1={sample.x} x2={sample.x} y1="0" y2="100" stroke="var(--aui-secondary)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
      </svg>
      <i style={{left:sample.x + '%', top:sample.y + '%'}} />
    </div>
    <div className="trend-axis"><code>{time(since)}</code><code>0 – {max}{percent && '%'}</code><code>{time(report.as_of_ms)}</code></div>
  </>
}

function TrendPanel({deviceID}: {deviceID: string}) {
  const [hours, setHours] = useState(1)
  const [metric, setMetric] = useState<Metric>('cpu')
  const {data, isError, refetch} = useQuery({
    queryKey:['hostd-metrics', deviceID],
    queryFn:({signal}) => agentApi.hostdMetrics(deviceID, signal),
    refetchInterval:60000, staleTime:30000, gcTime:0, retry:false,
  })
  if (isError || data && data.device_id !== deviceID) return <p role="alert">
    {tr('无法读取设备监控历史')} <button type="button" className="text-button" onClick={() => void refetch()}>{tr('重试')}</button>
  </p>
  if (!data) return <p role="status">{tr('正在读取状态…')}</p>
  const labels = {cpu:'CPU', memory:tr('内存'), disk:tr('磁盘可用'), agents:tr('Agent 进程'), pending:tr('待确认事件')}
  const since = data.as_of_ms - hours * 3600000
  const alerts = data.alerts?.filter(a => a.time_ms >= since)
  return <div className="device-trends">
    <div className="trend-controls">
      <select aria-label={tr('监控指标')} value={metric} onChange={e => setMetric(e.target.value as Metric)}>
        {Object.entries(labels).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      {[1,24].map(n => <button type="button" key={n} className="text-button" aria-pressed={n === hours}
        onClick={() => setHours(n)}>{tr('{0} 小时', n)}</button>)}
    </div>
    <TrendChart key={metric + hours} report={data} metric={metric} since={since} label={labels[metric]} />
    {!!alerts?.length && <>
      <strong>{tr('最近告警（每类一条）')}</strong>
      {alerts.map(alert => <div className="trend-notice" key={alert.kind}>
        <span>{metricAlertText(alert, true)}</span><DeviceTime ms={alert.time_ms} short />
      </div>)}
    </>}
  </div>
}

export function DeviceTrends({deviceID}: {deviceID: string}) {
  const [open, setOpen] = useState(false)
  return <details className="device-details" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{tr('监控趋势')}<span className="device-time">{tr('每分钟一条')}</span></summary>
    {open && <TrendPanel deviceID={deviceID} />}
  </details>
}
