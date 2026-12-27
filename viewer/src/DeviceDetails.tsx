import {useState} from 'react'
import {useMutation, useQueryClient} from '@tanstack/react-query'
import {agentApi, errorText, type HerdrMachine, type MCPStatusSnapshot} from './api'
import {getLocale, tr} from './i18n'
import type {DeviceUpgrade, DeviceRequest, UpgradeRequest} from './mygo'
import {versionCounts} from './machineModel'
import {Modal} from './Search'

function useDeviceUpdate<T extends DeviceRequest | UpgradeRequest>(mutationFn: (req: T) => Promise<MCPStatusSnapshot>) {
  const cache = useQueryClient()
  const filter = {queryKey: ['mcp-status']}
  return useMutation({
    mutationFn,
    onSuccess: async snapshot => {
      await cache.cancelQueries(filter)
      cache.setQueriesData(filter, snapshot)
    },
    onError: () => cache.invalidateQueries(filter),
  })
}

function DeviceTime({ms, short = false}: {ms?: number; short?: boolean}) {
  if (!ms) return <>—</>
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) return <>—</>
  const text = date.toLocaleString(getLocale(), {
    year: short && date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: short ? undefined : '2-digit', hourCycle: 'h23',
  })
  return <time dateTime={date.toISOString()}>{text}</time>
}

export function DeviceDetails({machine, target, online}: {machine: HerdrMachine; target: string; online: boolean}) {
  const {hostd_version: version, latency_ms: latency, last_seen_ms: seen} = machine
  const mismatch = online && !!version && !!target && version !== target
  return <details className="device-details">
    <summary title={tr('查看 {0} 的连接详情', machine.name)}>
      <code title={version} data-mismatch={mismatch || undefined}>hostd {version || '—'}</code>
      {mismatch && <span className="device-difference">{tr('版本不同')}</span>}
      <span className="device-time">{online
        ? latency ? <>{tr('往返')} <code>{latency} ms</code></> : tr('测量中…')
        : <>{tr('最近在线')} <DeviceTime ms={seen} short /></>}</span>
    </summary>
    <dl>
      {online && <><dt>{tr('本次连接')}</dt><dd><DeviceTime ms={machine.connected_ms} /></dd></>}
      <dt>{tr('最近在线')}</dt><dd><DeviceTime ms={seen} /></dd>
      {machine.host && machine.host !== machine.name && <><dt>{tr('主机名')}</dt><dd><code>{machine.host}</code></dd></>}
      <dt>hostd</dt><dd><code>{version || '—'}</code></dd>
      {machine.version && <><dt>Herdr</dt><dd><code>{machine.version}</code></dd></>}
    </dl>
  </details>
}

export function ForgetDevice({name, lastSeen}: {name: string; lastSeen: number}) {
  const [confirm, setConfirm] = useState(false)
  const update = useDeviceUpdate(agentApi.updateDevice)
  const title = tr('移除 {0} 的离线记录？', name)
  const close = () => { if (!update.isPending) setConfirm(false) }
  return <>
    <button type="button" className="device-forget" aria-label={tr('移除 {0} 的记录', name)}
      onClick={() => {update.reset(); setConfirm(true)}}>{tr('移除记录')}</button>
    {confirm && <Modal className="device-review" title={title} close={close}>
      <header className="modal-head"><h2>{title}</h2></header>
      <p>{tr('仅清除服务端记录。设备文件和接入权限保持不变，下次连接会重新显示。')}</p>
      {update.error && <p role="alert">{errorText(update.error)}</p>}
      <footer>
        <button type="button" className="plain-button" disabled={update.isPending} onClick={close}>{tr('取消')}</button>
        <button type="button" className="primary-button" disabled={update.isPending}
          onClick={() => update.mutate({action:'forget', name, last_seen_ms:lastSeen})}>{tr('移除记录')}</button>
      </footer>
    </Modal>}
  </>
}

export function VersionSettings({snapshot, target}: {snapshot: MCPStatusSnapshot; target: string}) {
  const {different, unknown, matched} = versionCounts(snapshot.clients, target)
  const [draft, setDraft] = useState<string>()
  const update = useDeviceUpdate(agentApi.updateDevice)
  const version = (draft ?? target).trim()
  const summary = [
    different && tr('{0} 台不同', different),
    unknown && tr('{0} 台未知', unknown),
    !different && !unknown && matched && tr('{0} 台一致', matched),
  ].filter(Boolean).join(' · ')
  function save(value: string) {
    update.mutate({action:'version', version:value}, {onSuccess: () => setDraft(undefined)})
  }
  return <details className="device-versions">
    <summary>
      <span>{tr('hostd 目标版本')}</span>
      <code title={target}>{target}</code>
      {summary && <small data-mismatch={!!different || undefined}>{summary}</small>}
    </summary>
    <form onSubmit={e => { e.preventDefault(); if (version && version !== target && !update.isPending) save(version) }}>
      <p>{tr('目标版本对所有人可见。保存后，可逐台确认安装已签名的更新。')}</p>
      <div>
        <input aria-label={tr('hostd 目标版本')} value={draft ?? target} maxLength={128} required
          disabled={update.isPending} autoCapitalize="off" spellCheck={false} placeholder={snapshot.bundled_version}
          onChange={e => {setDraft(e.target.value); update.reset()}} />
        <button type="submit" className="plain-button" disabled={!version || version === target || update.isPending}>{tr('保存')}</button>
      </div>
      {snapshot.target_version && <button type="button" disabled={update.isPending} className="text-button"
        onClick={() => save('')}>{tr('跟随内置版本 {0}', snapshot.bundled_version)}</button>}
      {update.error && <p role="alert">{errorText(update.error)}</p>}
    </form>
  </details>
}

function upgradeLabel(status: string) {
  switch (status) {
    case 'unconfigured': return tr('请先在设备上配置升级公钥和安全连接')
    case 'newer': return tr('客户端版本更高，已阻止降级')
    case 'unavailable': return tr('此平台尚无已签名的目标版本')
    case 'unknown': return tr('无法确认客户端版本')
    case 'downloading': return tr('正在下载并校验…')
    case 'restarting': return tr('等待新版 hostd 重连…')
    case 'updated': return tr('更新完成，已重连')
    case 'failed': return tr('更新失败')
    default: return ''
  }
}

export function UpgradeDevice({machine, offer}: {machine: HerdrMachine; offer: DeviceUpgrade}) {
  const [confirm, setConfirm] = useState(false)
  const upgrade = useDeviceUpdate(agentApi.upgradeDevice)
  const {name, connected_ms, hostd_version} = machine
  const {sha256, status, version, size} = offer
  const request = (status === 'ready' || status === 'failed') && connected_ms && sha256
    ? {name, connected_ms, version, sha256} : null
  const title = tr('更新 {0} 的 hostd？', name)
  const label = upgradeLabel(status)
  const close = () => { if (!upgrade.isPending) setConfirm(false) }
  if (!request && !label) return null
  return <div className="device-upgrade" data-state={status}>
    {label && <span role={status === 'failed' ? 'alert' : 'status'}>{label}{offer.error && ' · ' + offer.error}</span>}
    {request && <button type="button" className="text-button" aria-label={tr('更新 {0} 的 hostd 到 {1}', name, version)}
      onClick={() => {upgrade.reset(); setConfirm(true)}}>{status === 'failed' ? tr('重试') : tr('更新到')} <code>{version}</code></button>}
    {confirm && request && <Modal className="device-review upgrade-review" title={title} close={close}>
      <header className="modal-head"><h2>{title}</h2></header>
      <div><code>{hostd_version} → {version}</code>{!!size && <code>{(size / 1048576).toFixed(1)} MiB</code>}</div>
      <p>{tr('客户端将校验签名并替换程序。WS 和 MCP 会短暂中断，终端进程继续运行。')}</p>
      <code className="upgrade-digest">SHA-256 {sha256}</code>
      {upgrade.error && <p role="alert">{errorText(upgrade.error)}</p>}
      <footer>
        <button type="button" className="plain-button" disabled={upgrade.isPending} onClick={close}>{tr('取消')}</button>
        <button type="button" className="primary-button" disabled={upgrade.isPending}
          onClick={() => upgrade.mutate(request, {onSuccess: () => setConfirm(false)})}>{tr('确认更新')}</button>
      </footer>
    </Modal>}
  </div>
}
