import {useEffect, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, copyText, errorText, native, type MCPStatusSnapshot} from './api'
import {hostdEndpoint} from './hostApi'
import {tr} from './i18n'
import type {PairCode} from './mygo'

const platforms = [
  ['linux-x64', 'Linux / WSL · x64'], ['windows-x64', 'Windows · x64'], ['macos-arm64', 'macOS · Apple Silicon'],
  ['macos-x64', 'macOS · Intel'], ['linux-arm64', 'Linux · arm64'],
]

function installCommand(platform: string, url: string, ca: boolean, port: string, code: string, collectOnly: boolean, details: boolean) {
  // Only allow shell-safe endpoint characters, including for PowerShell.
  if (!/^wss:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?\/api\/hostd\/ws$/.test(url) ||
    !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 || !/^[A-Za-z0-9]{26,128}$/.test(code)) return ''
  const exe = platform === 'windows-x64' ? '.\\wuwei-hostd.exe' : './wuwei-hostd'
  return exe + ' install --server ' + url + (ca ? ' --ca wuwei-hostd-ca.pem' : '') +
    (port === '4318' ? '' : ' --mcp-port ' + port) + (collectOnly ? ' --collect-only' : '') +
    (details ? ' --agent-details' : '') + ' --pair ' + code
}

function OneTimeCommand({pair, command, reset}: {pair: PairCode; command: string; reset: () => void}) {
  const [now, setNow] = useState(Date.now)
  const [copy, setCopy] = useState('')
  const seconds = Math.max(0, Math.ceil((pair.expires_ms - now) / 1000))
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  async function copyCommand() {
    if (Date.now() >= pair.expires_ms) return
    try { await copyText(command); setCopy(tr('已复制')) } catch { setCopy(tr('复制失败')) }
  }
  return <div className="pair-command">
    {seconds > 0 && command ? <>
      <p>{tr('在新机器的解压目录运行。命令仅可用一次，请勿分享。')}</p>
      <code dir="ltr">{command}</code>
      <div className="device-bar">
        <button type="button" className="primary-button" onClick={() => void copyCommand()}>{copy || tr('复制命令')}</button>
        <span>{tr('剩余时间')} <code>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2,'0')}</code></span>
      </div>
    </> : <p role="alert">{tr('命令不可用，请重新生成。')}</p>}
    <button className="text-button" type="button" onClick={reset}>{tr('重新设置')}</button>
  </div>
}

export function DevicePairing({snapshot, done}: {snapshot: MCPStatusSnapshot; done: () => void}) {
  const {data, error} = useQuery({queryKey:['hostd-installers'], queryFn:agentApi.installers, retry:false, staleTime:0})
  const [name, setName] = useState('')
  const [platform, setPlatform] = useState('')
  const [port, setPort] = useState('4318')
  const [collectOnly, setCollectOnly] = useState(false)
  const [details, setDetails] = useState(false)
  const [mode, setMode] = useState('')
  const [custom, setCustom] = useState('')
  const [pair, setPair] = useState<PairCode>()
  const [failure, setFailure] = useState('')
  const [pending, setPending] = useState(false)
  const origin = native ? '' : hostdEndpoint()
  const route = mode || (origin ? 'current' : data?.direct_server ? 'direct' : 'custom')
  const server = route === 'direct' ? data?.direct_server || '' : route === 'current' ? origin : custom.trim()
  const ca = route === 'direct' && !!data?.direct_ca
  const available = platforms.filter(([id]) => data?.platforms.includes(id))
  const target = platform || available[0]?.[0] || platforms[0][0]
  const paired = snapshot.devices?.some(d => d.name === name)
  const valid = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(name) && !['local', '__local__'].includes(name)
  const command = (code: string) => installCommand(target, server, ca, port, code, collectOnly, details)
  const ready = command('a'.repeat(26))
  const unsupported = details && !data?.supports_agent_details ? tr('Agent 详情需要 hostd 0.1.8 或更高版本。') :
    collectOnly && !data?.supports_collect_only ? tr('仅采集模式需要 hostd 0.1.7 或更高版本。') : ''
  async function issue() {
    if (pending || !ready || !valid || paired || unsupported) return
    setFailure('')
    setPending(true)
    try { setPair(await agentApi.pairDevice({name})) }
    catch (e) { setFailure(errorText(e)) }
    finally { setPending(false) }
  }
  if (pair && paired) return <div className="device-form">
    <strong role="status">{tr('{0} 已配对', name)}</strong>
    <p>{tr('服务启动后可在设备管理中查看连接状态。')}</p>
    <button type="button" className="plain-button" onClick={done}>{tr('查看设备')}</button>
  </div>
  return <form className="device-form" onSubmit={e => {e.preventDefault(); void issue()}}>
    <fieldset disabled={pending || !!pair}>
      <label>{tr('连接方式')}
        <select value={route} onChange={e => setMode(e.target.value)}>
          {origin && <option value="current">{origin.includes('.ts.net/') ? 'Tailscale' : tr('当前服务地址')}</option>}
          {data?.direct_server && <option value="direct">{tr('直连服务端')}</option>}
          <option value="custom">{tr('自定义 WSS 地址')}</option>
        </select>
      </label>
      {route === 'custom' ? <input aria-label={tr('自定义 WSS 地址')} value={custom} onChange={e => setCustom(e.target.value)}
        spellCheck={false} autoCapitalize="off" placeholder="wss://example.com/api/hostd/ws" /> : <code className="device-address">{server}</code>}
      {route === 'direct' && <p>{tr('无需 Tailscale。请将安装包安全传到新机器。')}</p>}
      <label>{tr('新机器系统')}
        <select value={target} onChange={e => setPlatform(e.target.value)}>
          {(available.length ? available : platforms).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
      </label>
      {!native && data?.platforms.includes(target)
        ? <a download className="plain-button" href={agentApi.installerURL(target)}>{tr('下载安装包')} <code>{data.version}</code></a>
        : <p>{error ? errorText(error) : !data ? tr('正在读取状态…') : tr('请使用管理员提供的安装包。')}</p>}
      <p>{tr('解压到固定可写目录，保留程序和公钥。')}{ca && tr('直连所需的 CA 证书已包含在 ZIP 中。')}</p>
      {(data?.supports_collect_only || collectOnly) && <label>{tr('设备模式')}
        <select value={collectOnly ? 'collect' : 'execute'} onChange={e => setCollectOnly(e.target.value === 'collect')}>
          <option value="execute">{tr('采集与执行')}</option>
          <option value="collect">{tr('仅采集')}</option>
        </select>
      </label>}
      {collectOnly && <p>{tr('上报机器指标和事件摘要，可查看诊断。关闭远程执行、配置修改、MCP 转发和远程更新。')}</p>}
      {(data?.supports_agent_details || details) && <>
        <label>{tr('Agent 采集范围')}
          <select value={details ? 'details' : 'basic'} onChange={e => setDetails(e.target.value === 'details')}>
            <option value="basic">{tr('进程与资源占用')}</option>
            <option value="details">{tr('同时采集项目和会话用量')}</option>
          </select>
        </label>
        {details && <p>{tr('额外上报目录名、Git 仓库名、工作组 ID，以及已关联会话的模型、Token 和最近任务耗时。')}</p>}
      </>}
      {unsupported && <p role="alert">{unsupported}</p>}
      <div className="device-inputs">
        <label>{tr('机器名')}<input value={name} required maxLength={64} placeholder="devbox" autoComplete="off"
          autoCapitalize="off" spellCheck={false} onChange={e => {setName(e.target.value.trim()); setFailure('')}} /></label>
        <label>{collectOnly ? tr('诊断端口') : tr('MCP 端口')}<input value={port} inputMode="numeric" maxLength={5} required onChange={e => setPort(e.target.value)} /></label>
      </div>
      {name && !valid ? <p role="alert">{tr('请使用字母、数字或下划线开头的有效机器名')}</p> :
        paired ? <p role="alert">{tr('该机器名已配对，请使用其他名称。')}</p> :
          <p>{tr('机器名用于终端地址，配对后可另设显示名。')}</p>}
      {name && !paired && snapshot.offline?.some(m => m.name === name) && <p>{tr('连接后会更新同名设备的离线记录。')}</p>}
      {!ready && server && <p role="alert">{tr('请核对 WSS 地址和端口。')}</p>}
      {failure && <p role="alert">{failure}</p>}
      {!pair && <div className="device-bar">
        <button className="primary-button" type="submit" disabled={!ready || !valid || paired || !data || !!unsupported}>{tr('生成安装命令')}</button>
        <span>{tr('5 分钟内有效')}</span>
      </div>}
    </fieldset>
    {pair && <OneTimeCommand pair={pair} command={command(pair.code)} reset={() => setPair(undefined)} />}
  </form>
}
