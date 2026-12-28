import {useQuery} from '@tanstack/react-query'
import {agentApi, inboxSnapshot, type HerdrTerminal} from './api'
import {isLiveTerminal} from './agentLabels'
import {tr} from './i18n'
import type {PermissionRequest, HerdrInboxItem} from './mygo'
import {DecisionInbox, type Decision} from './ui/DecisionInbox'

export function AgentPermissions({permissions, resolved}: {
  permissions: PermissionRequest[]
  resolved: (id: string) => void
}) {
  const decisions = permissions.map((p): Decision => {
    const canApprove = p.options.some(o => o.kind === 'allow_once' && o.optionId)
    const target = p.input || p.tool_name || p.tool_call_id || p.title
    return {
      id: p.request_id, title: p.title, canApprove,
      detail: canApprove ? target : tr('当前请求不支持单次授权') + ' · ' + target,
      risk: p.kind === 'execute' || p.kind === 'delete' ? 'high' : p.kind === 'edit' ? 'write'
        : p.kind === 'read' ? 'read' : undefined,
    }
  })
  return <DecisionInbox decisions={decisions} onDecide={async ({id}, approved) => {
    const request = permissions.find(p => p.request_id === id)
    if (!request) return false
    const option = request.options.find(o => o.kind === (approved ? 'allow_once' : 'reject_once'))
    // ACP cancellation uses an empty option. Never fall back to a permanent grant.
    if (approved && !option?.optionId) return false
    await agentApi.respondPermission(id, option?.optionId ?? '')
    resolved(id)
    return true
  }}/>
}

export function InboxApprovals({rows, disabled, refresh}: {rows: HerdrInboxItem[]; disabled: boolean; refresh: () => void}) {
  const prompts = new Map<string, NonNullable<ReturnType<typeof inboxSnapshot>>>()
  const decisions = rows.flatMap(row => {
    const t = row.terminal
    if (!row.current_vault || !isLiveTerminal(t) || row.exit_code != null || !row.message?.trim()) return []
    const snapshot = t.status === 'permission' && (!row.kind || row.kind === 'permission') ||
      t.status === 'blocked' && row.kind === 'permission' ? inboxSnapshot(row) : undefined
    if (!snapshot) return []
    const id = JSON.stringify(snapshot)
    prompts.set(id, snapshot)
    return [{id, title:t.title || t.name || t.agent || t.program || t.address, detail:row.message}]
  })
  return <DecisionInbox decisions={decisions} disabled={disabled} onDecide={async ({id}, approved) => {
    const snapshot = prompts.get(id)
    if (!snapshot) return false
    const result = await agentApi.sendInboxInput(snapshot, {keys:[approved ? 'y' : 'n','enter']})
    refresh()
    return result.ok
  }}/>
}

// A blocked terminal may be a menu or an open-ended question. Only
// permission prompts have an approve/deny mapping.
export function HerdrInput({root, terminal, live, blocked, keys, focus}: {
  root: string; terminal: string; blocked: boolean; live?: HerdrTerminal; keys: (input: string[]) => void; focus?: () => void
}) {
  const {data, isError, refetch} = useQuery({
    queryKey:['herdr-inbox', root], queryFn:({signal}) => agentApi.inbox(signal),
    enabled:blocked, retry:false, refetchInterval:4000, gcTime:0,
  })
  const item = data?.find(r => r.terminal.address === terminal && r.current_vault &&
    (!live?.pid || r.terminal.pid === live.pid) && (!live?.turn || r.terminal.turn === live.turn))
  const permission = item?.kind === 'permission' || item?.terminal.status === 'permission' || live?.status === 'permission'
  return <div className="herdr-blocked">
    <InboxApprovals rows={blocked && item ? [item] : []} disabled={isError} refresh={() => void refetch()}/>
    {blocked && (isError || !item || permission && (!inboxSnapshot(item) || !item.message?.trim())) &&
      <span role="status">{tr('授权请求尚未核实，请刷新后重试。')}</span>}
    {blocked && !isError && item?.terminal.status === 'blocked' && !permission && <div className="terminal-choices">
      <span title={item?.message || terminal}>{item?.message || tr('Herdr 终端等待输入 · {0}', terminal)}</span>
      <button type="button" onClick={() => keys(['up'])}>{tr('上一项 ↑')}</button>
      <button type="button" onClick={() => keys(['down'])}>{tr('下一项 ↓')}</button>
      <button type="button" onClick={() => keys(['enter'])}>{tr('确认 Enter')}</button>
      <button type="button" onClick={() => keys(['esc'])}>{tr('取消 Esc')}</button>
      {focus && <button type="button" onClick={focus}>{tr('切到 Herdr 处理')}</button>}
    </div>}
  </div>
}
