import {useCallback, useEffect, useMemo, useState} from 'react'
import {agentApi, errorText, native, onMCPTunnelEvent, type MCPStatusSnapshot, type MCPTunnelStatus} from './api.ts'
import {tr} from './i18n.ts'

export type MCPTone = 'ok' | 'warn' | 'error' | 'off'

export interface MCPSummary {
  tone: MCPTone
  label: string
  tooltip: string
  enabledCount: number
  connectedCount: number
  errorCount: number
}

export function tunnelStateLabel(t: Pick<MCPTunnelStatus, 'state' | 'external' | 'enabled'>): string {
  if (!t.enabled || t.state === 'disabled') return tr('已停用')
  switch (t.state) {
    case 'connected': return t.external ? tr('外部隧道在线') : tr('已连接')
    case 'connecting': return tr('连接中…')
    case 'reconnecting': return tr('重连中…')
    case 'error': return tr('连接失败')
    default: return t.state || tr('未知')
  }
}

export function tunnelTone(t: Pick<MCPTunnelStatus, 'state' | 'enabled'>): MCPTone {
  if (!t.enabled || t.state === 'disabled') return 'off'
  if (t.state === 'connected') return 'ok'
  if (t.state === 'connecting' || t.state === 'reconnecting') return 'warn'
  return 'error'
}

export function summarizeMCPStatus(snapshot: MCPStatusSnapshot | null): MCPSummary {
  if (!snapshot) {
    return {tone: 'off', label: 'MCP', tooltip: tr('正在读取 MCP 状态…'), enabledCount: 0, connectedCount: 0, errorCount: 0}
  }
  const tunnels = snapshot.tunnels || []
  const enabled = tunnels.filter((t) => t.enabled)
  const connected = enabled.filter((t) => t.state === 'connected')
  const errored = enabled.filter((t) => t.state === 'error')
  const pending = enabled.filter((t) => t.state === 'connecting' || t.state === 'reconnecting')

  let tone: MCPTone = snapshot.available ? 'ok' : 'error'
  if (snapshot.available && enabled.length > 0) {
    if (errored.length > 0) tone = 'error'
    else if (pending.length > 0 || connected.length < enabled.length) tone = 'warn'
    else tone = 'ok'
  }

  const label = !snapshot.available
    ? tr('MCP 离线')
    : enabled.length > 0
      ? `MCP ${connected.length}/${enabled.length}`
      : 'MCP'

  const lines: string[] = [
    snapshot.available
      ? (native ? tr('本地 HTTP MCP 在线：{0}', snapshot.url || `http://127.0.0.1:${snapshot.port || 4318}/mcp`)
        : tr('服务端 HTTP MCP 在线：{0}', snapshot.url || `http://127.0.0.1:${snapshot.port || 4318}/mcp`))
      : (native ? tr('本地 HTTP MCP 未启动') : tr('服务端 HTTP MCP 未启动')),
  ]
  for (const t of tunnels) {
    const portInfo = t.remote_port ? `127.0.0.1:${t.remote_port}` : ''
    const parts = [`${t.name}${portInfo ? ' (' + portInfo + ')' : ''}: ${tunnelStateLabel(t)}`]
    if (t.enabled && t.error) parts.push(t.error)
    lines.push(parts.join(' · '))
  }
  lines.push(native
    ? tr('数量表示在线隧道。点击检查客户端认证或修复接入。')
    : tr('数量表示已启用的 SSH 反向隧道；直连 HTTPS 的客户端无需开启隧道。'))

  return {
    tone,
    label,
    tooltip: lines.join('\n'),
    enabledCount: enabled.length,
    connectedCount: connected.length,
    errorCount: errored.length,
  }
}

export interface MCPTunnelsController {
  snapshot: MCPStatusSnapshot | null
  summary: MCPSummary
  busyName: string | null
  error: string
  refresh: () => Promise<void>
  setEnabled: (name: string, target: string, enabled: boolean, remotePort?: number) => Promise<void>
  reconnect: (name?: string) => Promise<void>
}

export function useMCPTunnels(root: string): MCPTunnelsController {
  const [snapshot, setSnapshot] = useState<MCPStatusSnapshot | null>(null)
  const [busyName, setBusyName] = useState<string | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const next = await agentApi.mcpTunnels()
      setSnapshot(next)
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [])

  useEffect(() => {
    void refresh()
    const off = onMCPTunnelEvent((next) => {
      setSnapshot(next)
      setError('')
    })
    const timer = window.setInterval(() => { void refresh() }, 15000)
    return () => {
      off?.()
      window.clearInterval(timer)
    }
  }, [root, refresh])

  const setEnabled = useCallback(async (name: string, target: string, enabled: boolean, remotePort = 0) => {
    setBusyName(name)
    setError('')
    try {
      const next = await agentApi.setMCPTunnel(name, target, enabled, remotePort)
      setSnapshot(next)
    } catch (e) {
      setError(errorText(e))
      throw e
    } finally {
      setBusyName(null)
    }
  }, [])

  const reconnect = useCallback(async (name = '') => {
    setBusyName(name || '__all__')
    setError('')
    try {
      const next = await agentApi.reconnectMCPTunnel(name)
      setSnapshot(next)
    } catch (e) {
      setError(errorText(e))
      throw e
    } finally {
      setBusyName(null)
    }
  }, [])

  const summary = useMemo(() => summarizeMCPStatus(snapshot), [snapshot])
  return {snapshot, summary, busyName, error, refresh, setEnabled, reconnect}
}
