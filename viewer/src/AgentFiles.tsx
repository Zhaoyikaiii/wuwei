import {useState} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {Desktop, type AgentFileRequest, type MCPTunnelStatus} from './mygo'
import {errorText} from './api'
import type {Kind} from './capabilities'
import {tr} from './i18n'

const clients = {'codex': 'Codex', 'claude-code': 'Claude Code', agy: 'Antigravity', cursor: 'Cursor'}

export function AgentFiles({kind, tunnels, preferred}: {kind: Kind; tunnels: MCPTunnelStatus[]; preferred?: string}) {
  const [selected, setSelected] = useState('')
  const [client, setClient] = useState('codex')
  const machine = tunnels.find(t => t.name === (selected || preferred))?.name || (selected ? '' : tunnels[0]?.name || '')
  return <section className="settings-section agent-files">
    <h3>{tr('远端机器管理')}</h3>
    {!tunnels.length ? <p>{tr('请先在「机器与终端」中添加 SSH 机器。')}</p> : <>
      <div className="settings-grid two">
        <label>{tr('目标机器')}
          <select value={machine} onChange={e => setSelected(e.target.value)}>
            {!machine && <option value="" disabled>{tr('目标机器不可用，请检查启动设置')}</option>}
            {tunnels.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
          </select>
        </label>
        <label>{tr('客户端')}
          <select value={client} onChange={e => setClient(e.target.value)}>
            {Object.entries(clients).filter(([id]) => kind === 'mcp' || id === 'codex' || id === 'claude-code')
              .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      {tunnels.some(t => t.name === machine) && <RemoteList key={[kind, machine, client].join('/')} machine={machine} kind={kind} client={client} />}
    </>}
  </section>
}

type Operation = Pick<AgentFileRequest, 'action' | 'name' | 'replace'>

function RemoteList({kind, machine, client}: {kind: Kind; machine: string; client: string}) {
  const cache = useQueryClient()
  const [confirm, setConfirm] = useState<Operation>()
  const [search, setSearch] = useState('')
  const queryKey = ['agent-files', kind, machine, client]
  const request = (op: Operation) => Desktop.manageAgentFiles({kind, machine, client, ...op})
  const files = useQuery({queryKey, queryFn: () => request({action: 'list'}), retry: false, refetchOnWindowFocus: false})
  const change = useMutation({
    mutationFn: request,
    onSuccess: async () => {
      setConfirm(undefined)
      await Promise.all([cache.invalidateQueries({queryKey}), cache.invalidateQueries({queryKey: ['agent-catalog', machine, kind]})])
    },
  })
  const local = new Set(files.data?.local)
  const remote = new Set(files.data?.remote)
  const disabled = new Set(files.data?.disabled)
  const canToggle = kind === 'mcp' && client === 'codex'
  const names = [...new Set([...remote, ...local])].filter(n => n.toLowerCase().includes(search.trim().toLowerCase()))
  const busy = files.isFetching || change.isPending
  const ask = (action: string, name: string) => {
    change.reset()
    setConfirm({action, name, replace: action === 'install' && remote.has(name)})
  }
  const label = (op: Operation) => {
    if (op.action === 'enable') return tr('启用服务')
    if (op.action === 'disable') return tr('停用')
    if (op.action === 'remove') return tr('移除')
    return op.replace ? tr('更新') : tr('下发')
  }
  return <>
    <div className="cap-head">
      <span>{tr('本机 {0} · 远端 {1}', local.size, remote.size)}</span>
      <button type="button" className="text-button" disabled={busy} onClick={() => {setConfirm(undefined); void files.refetch()}}>{tr('刷新列表')}</button>
    </div>
    {files.isError ? <p role="alert">{errorText(files.error)}</p> : files.isPending ? <p role="status">{tr('正在读取设置…')}</p> : <>
      <input type="search" aria-label={tr('搜索机器上的配置')} placeholder={tr('搜索机器上的配置')} value={search} onChange={e => setSearch(e.target.value)} />
      <div className="agent-files-list">
        {names.map(name => <div key={name}>
          <div><code>{name}</code><small>{remote.has(name) ? local.has(name) ? tr('本机和远端') : tr('仅远端') : tr('仅本机')}</small>
            {canToggle && remote.has(name) && <small> · {disabled.has(name) ? tr('已停用') : tr('已启用')}</small>}
          </div>
          {canToggle && remote.has(name) && <button type="button" disabled={busy} onClick={() => ask(disabled.has(name) ? 'enable' : 'disable', name)}>
            {disabled.has(name) ? tr('启用服务') : tr('停用')}
          </button>}
          {local.has(name) && <button type="button" disabled={busy} onClick={() => ask('install', name)}>{remote.has(name) ? tr('更新') : tr('下发')}</button>}
          {remote.has(name) && <button type="button" disabled={busy} data-remove="true" onClick={() => ask('remove', name)}>{tr('移除')}</button>}
        </div>)}
        {!names.length && <p>{tr('没有匹配项')}</p>}
      </div>
      {confirm && <div className="agent-file-confirm" role="group">
        <strong>{label(confirm)} · {machine} · {clients[client as keyof typeof clients]}</strong>
        <code>{confirm.name}</code>
        <p>{confirm.action === 'remove' ? tr('只从目标机器移除，保留备份。')
          : confirm.action !== 'install' ? tr('只修改远端 Codex 的启用状态，新会话生效。') : kind === 'mcp'
          ? tr('将完整服务配置发送到该机器，可能包含密钥。依赖程序需在远端安装。')
          : tr('将整个 Skill 目录发送到该机器，请确认目录中没有私密文件。')}</p>
        {confirm.replace && <p>{tr('备份并替换远端同名项。')}</p>}
        <div className="flex-row">
          <button type="button" className="plain-button" disabled={busy} onClick={() => {change.reset(); setConfirm(undefined)}}>{tr('取消')}</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => change.mutate(confirm)}>
            {busy ? tr('处理中…') : tr('确认{0}', label(confirm))}
          </button>
        </div>
      </div>}
    </>}
    {change.error && <p role="alert">{errorText(change.error)}</p>}
    {change.data && <div role="status">
      {tr('已验证远端文件 · {0}', change.data.path || machine)}
      {change.data.backup && <p>{tr('备份 · {0}', change.data.backup)}</p>}
    </div>}
  </>
}
