import {displayIdentity} from './agentLabels'
import {UsageMeter} from './UsageMeter'
import {getLocale, tr} from './i18n'
import {deviceBytes, deviceUptime} from './machineModel'
import type {AgentActivity} from './mygo'

function duration(ms: number) {
  if (ms < 1000) return ms + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  return deviceUptime(Math.floor(ms / 1000))
}

export function DeviceActivity({activity}: {activity: AgentActivity}) {
  const {details, omitted} = activity
  const processes = activity.processes || []
  const usage = activity.usage || []
  return <details className="device-details">
    <summary>{tr('Agent 进程')}<code className="device-time">{processes.length + omitted}</code></summary>
    <div className="device-activity">
      {processes.length === 0 && <p>{tr('暂未发现运行中的 Agent。')}</p>}
      {processes.map(p => <div key={p.pid + '/' + p.started_sec} className="activity-process">
        <div className="device-bar">
          <strong>{p.kind}</strong>
          <code>PID {p.pid}</code>
          <span>{p.terminal ? <code>{displayIdentity(p.terminal)}</code> : tr('未关联终端')}</span>
        </div>
        <div className="activity-resources">
          <code>CPU {p.cpu.toFixed(1)}%</code>
          <code>{deviceBytes(p.memory)}</code>
          <code>{deviceUptime(p.uptime_sec)}</code>
        </div>
        {details && (p.project || p.repo || p.group_id) && <p>
          {[p.project && tr('目录 {0}', p.project), p.repo && 'Git ' + p.repo, p.group_id && tr('工作组 · {0}', p.group_id)]
            .filter(Boolean).join(' · ')}
        </p>}
      </div>)}
      {omitted > 0 && <p>{tr('按 CPU 和内存占用排序，还有 {0} 个进程未显示。', omitted)}</p>}
      {!details && <p>{tr('在设备本机启用 --agent-details 可查看项目和会话用量。')}</p>}
      {details && <>
        <strong>{tr('会话用量')}</strong>
        {usage.length === 0 && <p>{tr('暂无可读取用量的关联会话。')}</p>}
        {usage.map(u => <div className="activity-process" key={u.terminal}>
          <div className="device-bar">
            <code>{displayIdentity(u.terminal)}</code><span>{u.kind}</span>
            {u.model && <code>{u.model}</code>}
          </div>
          <div className="activity-resources">
            <UsageMeter usage={u}/>
            {u.tokens != null && <code>{u.tokens.toLocaleString(getLocale())} Token</code>}
            {u.last_task_ms != null && <span>{tr('最近任务耗时')} <code>{duration(u.last_task_ms)}</code></span>}
          </div>
        </div>)}
      </>}
    </div>
  </details>
}
