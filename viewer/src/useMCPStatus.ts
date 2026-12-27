import {useEffect} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, errorText, onHerdrEvent, type MCPStatusSnapshot} from './api.ts'
import {upgrading} from './machineModel.ts'
import {tr} from './i18n.ts'

interface MCPSummary {
  tone: 'ok' | 'error' | 'off'
  label: string
  tooltip: string
}

export function summarizeMCPStatus(snapshot: MCPStatusSnapshot | null): MCPSummary {
  if (!snapshot) return {tone: 'off', label: 'MCP', tooltip: tr('正在读取 MCP 状态…')}
  const {clients} = snapshot
  const lines = [snapshot.available ? tr('服务端 HTTP MCP 在线：{0}', snapshot.url || '') : tr('服务端 HTTP MCP 未启动')]
  for (const peer of clients) {
    lines.push([peer.name, 'WS', peer.mcp_port && '127.0.0.1:' + peer.mcp_port].filter(Boolean).join(' · '))
  }
  const label = clients.length ? 'MCP · ' + tr('{0} 台客户端', clients.length) : 'MCP'
  return {tone: snapshot.available ? 'ok' : 'error', label: snapshot.available ? label : tr('MCP 离线'), tooltip: lines.join('\n')}
}

export type MCPStatusController = ReturnType<typeof useMCPStatus>

export function useMCPStatus(root: string) {
  const {data, error, refetch, isFetching} = useQuery({
    queryKey: ['mcp-status', root],
    queryFn: agentApi.mcpStatus,
    refetchInterval: query => Object.values(query.state.data?.upgrades || {}).some(
      job => upgrading(job.status),
    ) ? 1500 : 15000,
    retry: false,
  })
  useEffect(() => onHerdrEvent(() => void refetch()), [refetch])
  const snapshot = error ? null : data ?? null
  const connected = snapshot && new Set(snapshot.clients.map(c => c.name))
  return {snapshot, connected, isFetching, error: error ? errorText(error) : '', summary: summarizeMCPStatus(snapshot), refresh: refetch}
}
