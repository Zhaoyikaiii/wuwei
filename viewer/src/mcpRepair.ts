import {useEffect, useRef} from 'react'
import {useQueryClient, type QueryClient} from '@tanstack/react-query'
import {errorText, native, type MCPStatusSnapshot, type MCPTunnelStatus} from './api.ts'
import {Desktop} from './mygo.ts'
import {tr} from './i18n.ts'

export const clients = {codex: 'Codex', 'claude-code': 'Claude Code', agy: 'Antigravity', cursor: 'Cursor'}
type Client = keyof typeof clients

export function repairKey(tunnel: MCPTunnelStatus, client: string) {
  return 'wuwei.mcp.autoRepair.' + JSON.stringify([tunnel.name, tunnel.target, client])
}

export function needsRepair(status?: string) {
  return status === 'auth' || status === 'address' || status === 'both'
}

export function managedTunnel(tunnel: MCPTunnelStatus) {
  return tunnel.enabled && !tunnel.external && !!tunnel.target && tunnel.state === 'connected'
}

// 同一机器和客户端同时被启动检查与设置页发现时共用一次修复。
export function autoRepair(cache: QueryClient, tunnel: MCPTunnelStatus, client: Client) {
  const key = repairKey(tunnel, client)
  const request = {machine: tunnel.name, auto_target: tunnel.target, client, kind: 'mcp', name: 'wuwei'}
  return cache.fetchQuery({
    queryKey: ['mcp-repair', key, tunnel.remote_port, tunnel.connected_at], retry: false, gcTime: 0,
    queryFn: async () => {
      const config = await Desktop.manageAgentFiles({...request, action: 'list'})
      if (!needsRepair(config.wuwei_status) || localStorage.getItem(key) !== 'true') return null
      const saved = await Desktop.manageAgentFiles({...request, action: 'repair-wuwei'})
      try {
        await Desktop.manageAgentFiles({...request, action: 'probe'})
        return saved
      } finally {
        await cache.invalidateQueries({queryKey: ['agent-files', 'mcp', tunnel.name, client]})
      }
    },
  })
}

export function useAutoMCPRepair(snapshot: MCPStatusSnapshot | null, notify: (message: string) => void) {
  const cache = useQueryClient()
  const previous = useRef(new Set<string>())
  useEffect(() => {
    if (!native || !snapshot?.available) return
    const current = new Set<string>()
    for (const tunnel of snapshot.tunnels || []) {
      if (!managedTunnel(tunnel)) continue
      for (const client of Object.keys(clients) as Client[]) {
        const key = repairKey(tunnel, client)
        if (localStorage.getItem(key) !== 'true') continue
        const id = JSON.stringify([key, tunnel.remote_port, tunnel.connected_at])
        current.add(id)
        if (previous.current.has(id)) continue
        const label = tunnel.name + ' · ' + clients[client]
        void autoRepair(cache, tunnel, client).then(saved => {
          if (saved) notify(tr('{0} 的 MCP 已自动修复并验证，请重新打开会话', label))
        }).catch(e => notify(tr('{0} 的 MCP 自动修复失败 · {1}', label, errorText(e))))
      }
    }
    previous.current = current
  }, [snapshot, cache, notify])
}
