import {useEffect} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, errorText, onHerdrEvent, type MCPStatusSnapshot} from './api.ts'
import {terminalHost, upgrading} from './machineModel.ts'
import {tr} from './i18n.ts'
import {useDeviceNotifications} from './deviceNotifications.ts'

interface MCPSummary {
  tone: 'ok' | 'error' | 'off'
  label: string
  tooltip: string
}

export function summarizeMCPStatus(snapshot: MCPStatusSnapshot | null): MCPSummary {
  if (!snapshot) return {tone: 'off', label: 'MCP', tooltip: tr('正在读取 MCP 状态…')}
  const clients = snapshot.clients.filter(m => !m.collect_only)
  const lines = [snapshot.available ? tr('服务端 HTTP MCP 在线：{0}', snapshot.url || '') : tr('服务端 HTTP MCP 未启动')]
  for (const peer of clients) {
    lines.push([peer.name, 'WS', peer.mcp_port && '127.0.0.1:' + peer.mcp_port].filter(Boolean).join(' · '))
  }
  const count = clients.filter(peer => !peer.state || peer.state === 'connected').length
  const label = count ? count + ' MCP' : 'MCP'
  return {tone: snapshot.available ? 'ok' : 'error', label: snapshot.available ? label : tr('MCP 离线'), tooltip: lines.join('\n')}
}

export type MCPStatusController = ReturnType<typeof useMCPStatus>

export function useMCPStatus(root: string) {
  const notifications = useDeviceNotifications()
  const {data, dataUpdatedAt, error, refetch, isFetching} = useQuery({
    queryKey: ['mcp-status', root],
    queryFn: agentApi.mcpStatus,
    refetchInterval: query => Object.values(query.state.data?.upgrades || {}).some(
      job => upgrading(job.status),
    ) ? 1500 : 15000,
    refetchIntervalInBackground: notifications.enabled,
    retry: false,
  })
  useEffect(() => onHerdrEvent(() => void refetch()), [refetch])
  const snapshot = error ? null : data ?? null
  const observe = notifications.observe
  useEffect(() => { if (snapshot?.monitor) observe(snapshot.monitor) }, [snapshot,observe])
  const connected = snapshot && new Set(snapshot.clients.filter(terminalHost).map(c => c.name))
  return {snapshot, notifications, dataUpdatedAt, connected, isFetching, error: error ? errorText(error) : '', summary: summarizeMCPStatus(snapshot), refresh: refetch}
}
