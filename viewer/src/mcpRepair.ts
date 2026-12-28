import {useEffect, useRef} from 'react'
import {useQueryClient, type QueryClient} from '@tanstack/react-query'
import {errorText, native, type MCPStatusSnapshot, type HerdrMachine} from './api.ts'
import {Desktop} from './mygo.ts'
import {tr} from './i18n.ts'

export const clients = {codex: 'Codex', 'claude-code': 'Claude Code', agy: 'Antigravity', cursor: 'Cursor'}
type Client = keyof typeof clients

export function repairKey(peer: HerdrMachine, client: string) {
  return 'wuwei.mcp.ws.autoRepair.' + JSON.stringify([peer.name, peer.host, client])
}

export function needsRepair(status?: string) {
  return status === 'auth' || status === 'address' || status === 'both'
}

export function managedClient(peer: HerdrMachine) {
  return peer.transport === 'ws' && !!peer.mcp_port && peer.state === 'connected' && !peer.collect_only
}

// 同一机器和客户端同时被启动检查与设置页发现时共用一次修复。
export function autoRepair(cache: QueryClient, peer: HerdrMachine, client: Client) {
  const key = repairKey(peer, client)
  const request = {machine: peer.name, auto_target: 'http://127.0.0.1:' + peer.mcp_port + '/mcp', client, kind: 'mcp', name: 'wuwei'}
  return cache.fetchQuery({
    queryKey: ['mcp-repair', key, peer.mcp_port], retry: false, gcTime: 0,
    queryFn: async () => {
      const config = await Desktop.manageAgentFiles({...request, action: 'list'})
      if (!needsRepair(config.wuwei_status) || localStorage.getItem(key) !== 'true') return null
      const saved = await Desktop.manageAgentFiles({...request, action: 'repair-wuwei'})
      try {
        await Desktop.manageAgentFiles({...request, action: 'probe'})
        return saved
      } finally {
        await cache.invalidateQueries({queryKey: ['agent-files', 'mcp', peer.name, client]})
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
    for (const peer of snapshot.clients) {
      if (!managedClient(peer)) continue
      for (const client of Object.keys(clients) as Client[]) {
        const key = repairKey(peer, client)
        if (localStorage.getItem(key) !== 'true') continue
        const id = JSON.stringify([key, peer.mcp_port])
        current.add(id)
        if (previous.current.has(id)) continue
        const label = peer.name + ' · ' + clients[client]
        void autoRepair(cache, peer, client).then(saved => {
          if (saved) notify(tr('{0} 的 MCP 已自动修复并验证，请重新打开会话', label))
        }).catch(e => notify(tr('{0} 的 MCP 自动修复失败 · {1}', label, errorText(e))))
      }
    }
    previous.current = current
  }, [snapshot, cache, notify])
}
