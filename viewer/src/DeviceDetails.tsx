import {type ReactNode, useState} from 'react'
import {useMutation, useQueryClient} from '@tanstack/react-query'
import {agentApi, errorText, type HerdrMachine, type MCPStatusSnapshot} from './api'
import {getLocale, tr} from './i18n'
import type {DeviceUpgrade, UpgradeTarget} from './mygo'
import {sameHostdVersion, versionCounts} from './machineModel'
import {Modal} from './Search'

export function useDeviceUpdate<T>(mutationFn: (req: T) => Promise<MCPStatusSnapshot>) {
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

export function DeviceTime({ms, short = false}: {ms?: number; short?: boolean}) {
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

export function DeviceDetails({machine, target, online, upgradeStatus, children}: {
  machine: HerdrMachine; target: string; online: boolean; upgradeStatus?: string; children?: ReactNode
}) {
  const {hostd_version: version, latency_ms: latency, last_seen_ms: seen} = machine
  const mismatch = online && !!version && !!target && upgradeStatus !== 'current' && !sameHostdVersion(version, target)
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
    {children}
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
      <p>{tr('目标版本对所有人可见。保存后可单独或批量更新在线设备。')}</p>
      <div>
        <input aria-label={tr('hostd 目标版本')} value={draft ?? target} maxLength={128} required
          disabled={update.isPending} autoCapitalize="off" spellCheck={false} placeholder="v1.0"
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
    case 'queued': return tr('等待更新…')
    case 'downloading': return tr('正在下载…')
    case 'verifying': return tr('正在校验安装包…')
    case 'restarting': return tr('等待新版 hostd 重连…')
    case 'updated': return tr('更新完成，已重连')
    case 'rolled_back': return tr('新版启动检查失败，已自动回滚并重连')
    case 'failed': return tr('更新失败')
    default: return ''
  }
}

type Candidate = {request: UpgradeTarget; current?: string; size?: number}

function candidate(machine: HerdrMachine, offer?: DeviceUpgrade): Candidate | undefined {
  const {name, connected_ms, hostd_version} = machine
  if (machine.collect_only || !connected_ms || !offer?.sha256 || !['ready','failed','rolled_back'].includes(offer.status)) return
  return {request:{name, connected_ms, version:offer.version, sha256:offer.sha256}, current:hostd_version, size:offer.size}
}

function UpgradeReview({items, close}: {items: Candidate[]; close: () => void}) {
  const upgrade = useDeviceUpdate(agentApi.upgradeDevices)
  const [skip, setSkip] = useState<string[]>([])
  const devices = items.map(i => i.request).filter(r => !skip.includes(r.name))
  const batch = items.length > 1
  const title = batch ? tr('批量更新 hostd') : tr('更新 {0} 的 hostd？', items[0].request.name)
  return <Modal className="device-review upgrade-review" title={title} close={() => {if (!upgrade.isPending) close()}}>
    <header className="modal-head"><h2>{title}</h2></header>
    {batch && <p>{tr('服务端将逐台更新，单台失败后会继续。关闭页面不影响队列。')}</p>}
    <ul className="upgrade-targets">
      {items.map(({current, size, request:{name, version, sha256}}) => <li key={name}>
        {batch && <label><input type="checkbox" checked={!skip.includes(name)} disabled={upgrade.isPending}
          onChange={e => setSkip(e.target.checked ? skip.filter(n => n !== name) : [...skip, name])} /><code>{name}</code></label>}
        <div><code>{current} → {version}</code>{!!size && <code>{(size / 1048576).toFixed(1)} MiB</code>}</div>
        <div className="upgrade-digest"><span>SHA-256</span><code>{sha256}</code></div>
      </li>)}
    </ul>
    <p>{tr('客户端将校验签名并替换程序。WS 和 MCP 会短暂中断，终端进程继续运行。')}</p>
    {upgrade.error && <p role="alert">{errorText(upgrade.error)}</p>}
    <footer>
      <button type="button" className="plain-button" disabled={upgrade.isPending} onClick={close}>{tr('取消')}</button>
      <button type="button" className="primary-button" disabled={!devices.length || upgrade.isPending}
        onClick={() => upgrade.mutate({devices}, {onSuccess:close})}>{batch ? tr('确认更新 {0} 台', devices.length) : tr('确认更新')}</button>
    </footer>
  </Modal>
}

export function BatchUpgrade({snapshot}: {snapshot: MCPStatusSnapshot}) {
  const items = snapshot.clients.flatMap(m => candidate(m, snapshot.upgrades?.[m.name]) ?? [])
  // A reconnect or a new digest invalidates the open confirmation.
  const key = JSON.stringify(items.map(i => i.request))
  const [review, setReview] = useState('')
  if (items.length < 2) return null
  return <div className="device-batch">
    <button type="button" className="text-button" onClick={() => setReview(key)}>{tr('批量更新 {0} 台', items.length)}</button>
    {review === key && <UpgradeReview items={items} close={() => setReview('')} />}
  </div>
}

export function UpgradeDevice({machine, offer}: {machine: HerdrMachine; offer: DeviceUpgrade}) {
  const [confirm, setConfirm] = useState(false)
  const {status, version, percent} = offer
  const item = candidate(machine, offer)
  const label = upgradeLabel(status)
  const retry = status === 'failed' || status === 'rolled_back'
  if (!item && !label) return null
  return <div className="device-upgrade" data-state={status}>
    {label && <span role={retry ? 'alert' : 'status'}>{label}{offer.error && ' · ' + offer.error}</span>}
    {status === 'downloading' && <><progress aria-label={label} max={100} value={percent || undefined} />
      {!!percent && <code>{percent}%</code>}</>}
    {item && <button type="button" className="text-button" aria-label={tr('更新 {0} 的 hostd 到 {1}', machine.name, version)}
      onClick={() => setConfirm(true)}>{retry ? tr('重试') : tr('更新到')} <code>{version}</code></button>}
    {confirm && item && <UpgradeReview items={[item]} close={() => setConfirm(false)} />}
  </div>
}
