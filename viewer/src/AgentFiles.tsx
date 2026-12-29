import {PathLabel} from './ui/path-label'
import {useEffect, useRef, useState} from 'react'
import {checkEntry} from './agentHealth'
import {FileComparison, FilePreview} from './AgentFilePreview'
import {SkillList} from './SkillList'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {Desktop, type MCPStatusSnapshot, type HerdrMachine} from './mygo'
import {agentApi, copyText, errorText, native} from './api'
import type {Kind} from './capabilities'
import type {Group} from './groupState'
import {tr} from './i18n'
import {Icon} from './Icon'
import {platformDetails} from './machineModel'
import {autoRepair, clients, managedClient, needsRepair, repairKey} from './mcpRepair'

type Client = keyof typeof clients
type Target = {machine: string; client: Client}
type Props = {
  kind: Kind; group?: Group; snapshot?: MCPStatusSnapshot | null; root: string; openVault: () => void
}
type Mode = 'list' | 'sync' | 'history'
type Operation = {action: 'install' | 'pull' | 'restore' | 'remove' | 'enable' | 'disable' | 'connect' | 'repair-wuwei' | 'probe'; name: string; replace?: boolean; backup_id?: string}
  | {action: 'batch'; name: string; items: {name: string; replace: boolean}[]}

function accessLabel(status: string) {
  switch (status) {
    case 'auth': return tr('凭证不匹配')
    case 'address': return tr('地址不匹配')
    case 'both': return tr('地址和凭证不匹配')
    case 'disabled': return tr('已停用')
    case 'missing': return tr('尚未接入 Wuwei')
    case 'custom': return tr('自定义配置，已跳过检测')
    case 'matched': return tr('接入配置一致')
    default: return tr('连接状态未知')
  }
}

export function AgentFiles({kind, group, snapshot, root, openVault, machine, setMachine}: Props & {
  machine: string; setMachine: (name: string) => void
}) {
  const [choice, setChoice] = useState<Client>('codex')
  const client = kind === 'skill' && (choice === 'agy' || choice === 'cursor') ? 'codex' : choice
  const peers = snapshot?.clients.filter(m => !m.collect_only) || []
  const peer = peers.find(t => t.name === machine)
  return <section className="agent-files">
    <div className="agent-file-target">
      <div role="group" aria-label={tr('目标机器')} className="agent-machine-switch">
        <button type="button" aria-pressed={!machine} onClick={() => setMachine('')}>{tr('服务端')}</button>
        {peers.map(t => <button type="button" key={t.name} aria-pressed={machine === t.name}
          title={[t.name, platformDetails(t)].filter(Boolean).join(' · ')} onClick={() => setMachine(t.name)}>{t.name}</button>)}
      </div>
      <label>{tr(kind === 'skill' ? '目标应用' : '接入应用')}
        <select value={client} onChange={e => setChoice(e.target.value as Client)}>
          {Object.entries(clients).filter(([id]) => kind === 'mcp' || id === 'codex' || id === 'claude-code')
            .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    </div>
    {machine && !peer ? <p role="alert">{snapshot?.clients.some(m => m.name === machine && m.collect_only)
      ? tr('客户端 {0} 仅采集数据，无法远程配置。', machine) : tr('客户端 {0} 已断开，等待重新连接', machine)}</p> :
      kind === 'skill' ? <SkillList key={JSON.stringify([machine,client,peer?.host])} client={client} machine={machine}
        peers={peers} root={root} group={group} /> :
      <FileList key={JSON.stringify([kind, machine, client, peer?.host, peer ? peer.mcp_port : snapshot?.port])} kind={kind} machine={machine} client={client}
        peer={peer} group={group} snapshot={snapshot} root={root} openVault={openVault} />}
  </section>
}

function FileList({machine, client, peer, snapshot, root, group, openVault}: Props & Target & {peer?: HerdrMachine}) {
  const kind = 'mcp'
  const cache = useQueryClient()
  const autoKey = native && peer ? repairKey(peer, client) : ''
  const [automatic, setAutomatic] = useState(() => !!autoKey && localStorage.getItem(autoKey) === 'true')
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<Mode>('list')
  const [selected, setSelected] = useState<string[]>([])
  const sync = mode === 'sync', history = mode === 'history'
  const [preview, setPreview] = useState('')
  const local = machine === ''
  const target = local ? tr('服务端') : tr('客户端 · {0}', machine)
  const request = {kind, machine, local, client}
  const port = peer ? peer.mcp_port : snapshot?.port
  const files = useQuery({
    queryKey: ['agent-files', kind, machine, client, mode, port], enabled: native,
    queryFn: () => Desktop.manageAgentFiles({...request, action: history ? 'history' : 'list', sources: sync}),
    retry: false, refetchOnWindowFocus: false,
  })
  const scan = useRef(0)
  useEffect(() => () => { scan.current++ }, [])
  const health = useMutation({mutationFn: async (items: string[]) => {
    const token = ++scan.current
    const report = new Map<string, {issue: string}>()
    for (const name of items) {
      if (scan.current !== token) break
      try {
        const item = await Desktop.manageAgentFiles({...request, action: 'preview', name})
        const content = item.preview || ''
        report.set(name, {issue: checkEntry(false, content)})
      } catch { report.set(name, {issue: tr('无法读取配置')}) }
    }
    return report
  }})
  const change = useMutation({
    mutationFn: async (op: Operation) => {
      if (op.action === 'batch') {
        // 逐项写同一配置文件，任一失败立即停止并刷新已完成项。
        for (const [index, item] of op.items.entries()) {
          try { await Desktop.manageAgentFiles({...request, action: 'install', ...item}) }
          catch (e) { throw Error(tr('已完成 {0} 项，{1} 失败 · {2}', index, item.name, errorText(e)), {cause:e}) }
        }
        return {backup: ''}
      }
      if (op.action === 'repair-wuwei') {
        const saved = await Desktop.manageAgentFiles({...request, ...op})
        try {
          await Desktop.manageAgentFiles({...request, action: 'probe', name: op.name})
          return {...saved, verified: true}
        } catch (e) {
          return {...saved, probeError: errorText(e)}
        }
      }
      if (!native && op.action === 'probe') {
        const {status} = await agentApi.probeHTTPMCP(client, machine)
        if (status !== 'verified') throw Error(accessLabel(status))
        return {backup: ''}
      }
      if (op.action !== 'connect') return Desktop.manageAgentFiles({...request, ...op})
      const res = await agentApi.installHTTPMCP(client, machine)
      return {path: res.config_path, backup: res.backup_path}
    },
    onSettled: () => Promise.all([
      cache.invalidateQueries({queryKey: ['agent-files', kind]}),
      cache.invalidateQueries({queryKey: ['agent-catalog']}),
    ]),
  })
  const installed = new Set(local ? files.data?.local : files.data?.remote)
  const disabled = new Set(files.data?.disabled)
  const canToggle = client === 'codex'
  const sources = new Set(files.data?.local)
  const all = sync ? [...new Set([...sources, ...installed])].filter(n => n.toLowerCase() !== 'wuwei').sort() : [...installed]
  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase())
  const names = all.filter(matches)
  const backups = files.data?.history || []
  const changes = (name: string) => files.data?.changes && Object.hasOwn(files.data.changes, name) ? files.data.changes[name] : []
  const canSend = (name: string) => sources.has(name) && !files.data?.unavailable?.includes(name) && (!installed.has(name) || changes(name).length > 0)
  const batch = selected.filter(canSend).map(name => ({name, replace: installed.has(name)}))
  const updates = names.filter(name => installed.has(name) && canSend(name)).map(name => ({name, replace: true}))
  const repair = useMutation({mutationFn: (t: HerdrMachine) => autoRepair(cache, t, client)})
  const busy = files.isFetching || change.isPending || health.isPending || repair.isPending
  const label = (op: Operation) => {
    if (op.action === 'probe') return tr('检测连接')
    if (op.action === 'repair-wuwei') return tr('一键修复')
    if (op.action === 'connect') return tr('一键接入')
    if (op.action === 'pull') return tr('拉取到本机')
    if (op.action === 'restore') return tr('恢复')
    if (op.action === 'batch') return tr('批量下发')
    if (op.action === 'enable') return tr('启用服务')
    if (op.action === 'disable') return tr('停用')
    if (op.action === 'remove') return tr('移除')
    return op.replace ? tr('更新') : tr('下发')
  }
  const run = (op: Operation) => {
    if (busy) return
    setSelected([])
    health.reset()
    repair.reset(); change.mutate(op)
  }
  const switchMode = (next: Mode) => {
    scan.current++; health.reset(); setMode(next); setSearch(''); setSelected([]); change.reset()
  }
  const feedback = change.variables && (!native && change.variables.action === 'probe'
    ? clients[client] : [target, label(change.variables), change.variables.name].filter(Boolean).join(' · '))
  const access = files.data?.wuwei_status
  const mismatch = needsRepair(access)
  const {mutate: fix, isIdle: waiting} = repair
  useEffect(() => {
    if (waiting && automatic && mismatch && mode === 'list' && !busy && change.isIdle && files.isSuccess &&
      peer && managedClient(peer)) fix(peer)
  }, [waiting, automatic, mismatch, mode, busy, change.isIdle, files.isSuccess, peer, fix])
  const ready = !peer || managedClient(peer)
  const connected = snapshot?.available && ready
  return <>
    {mode === 'list' && <div className="agent-mcp-destination">
      <strong>{[target, platformDetails(peer)].filter(Boolean).join(' · ')}</strong>
      <p>{tr('接入时会更新 {0} 上的 {1} 配置。', machine || tr('服务端'), clients[client])}</p>
      {port && <MCPEndpoint key={port} port={port} />}
    </div>}
    {mode === 'list' && <div className="agent-file-connect">
      <div title={port ? '127.0.0.1:' + port : undefined}>
        <i className="mcp-dot" data-tone={connected ? 'ok' : 'off'} />
        <strong>{peer ? 'MCP · WS' : tr('MCP 服务')}</strong>
        <span>{!snapshot ? tr('正在读取状态…') : connected ? tr('运行中') : tr('未启动')}</span>
      </div>
      {!native && root && <button type="button" className="text-button" disabled={!connected || busy}
        title={tr('只进行 MCP 握手，不调用工具')} onClick={() => run({action:'probe', name:clients[client]})}>{tr('检测连接')}</button>}
      {root && access && access !== 'custom' ? <div>
        <span role="status" data-mismatch={mismatch}>{clients[client]} · {accessLabel(access)}</span>
        {autoKey && <label className="mcp-auto-repair">
          <input type="checkbox" checked={automatic} disabled={busy}
            onChange={e => {
              if (e.target.checked) localStorage.setItem(autoKey, 'true')
              else localStorage.removeItem(autoKey)
              repair.reset(); change.reset(); setAutomatic(e.target.checked)
            }} />{tr('自动修复')}
        </label>}
        {access !== 'disabled' && <button type="button" className="text-button" disabled={busy || !connected}
          title={tr('只进行 MCP 握手，不调用工具')} onClick={() => run({action: 'probe', name: 'wuwei'})}>{tr('检测连接')}</button>}
        {mismatch && !repair.isPending && <button type="button" className="primary-button" disabled={busy || !connected || files.isError}
          title={ready ? tr('备份配置，更新 Wuwei 地址和凭证后检测连接') : tr('请先启动客户端 MCP 代理')}
          onClick={() => run({action: 'repair-wuwei', name: 'wuwei'})}>{tr('一键修复')}</button>}
      </div> : root ? <button type="button" className="text-button" disabled={!connected || busy || (native && !files.isSuccess)}
        title={tr('一键接入 · {0} ({1})', target, clients[client])} onClick={() => run({action: 'connect', name: 'Wuwei MCP'})}>
        {installed.has('wuwei') ? tr('更新接入') : tr('接入 Wuwei')}
      </button> : <button type="button" className="text-button" onClick={openVault}>{tr('知识库')}</button>}
    </div>}
    {native && <>
      <div className="agent-file-heading">
        <strong>{sync ? tr('本机 ↔ {0}', machine) : target}</strong>
        <span>{history ? backups.length : all.length}</span>
        {mode === 'list' ? <>
          {!local && <button type="button" className="text-button" disabled={change.isPending} onClick={() => switchMode('sync')}>{tr('对比与同步')}</button>}
          <button type="button" className="text-button" disabled={change.isPending} onClick={() => switchMode('history')}>{tr('备份历史')}</button>
        </> : <button type="button" className="text-button" disabled={change.isPending} onClick={() => switchMode('list')}>{tr('返回列表')}</button>}
        <button type="button" className="icon-button" disabled={busy} aria-label={tr('刷新列表')} title={tr('刷新列表')}
          onClick={() => {health.reset(); change.reset(); repair.reset(); setSelected([]); void files.refetch()}}><Icon name="refresh" /></button>
      </div>
      {mode === 'list' && !!installed.size && <div className="agent-file-feedback">
        <span>{tr('只检查入口配置，不启动服务')}</span>
        <button className="text-button" type="button" disabled={busy}
          onClick={() => health.mutate([...installed])}>{health.isPending ? tr('检查中…') : tr('配置检查')}</button>
      </div>}
      {sync && !!updates.length && <div className="agent-file-feedback">
        <span>{tr('仅覆盖列表中已有且内容不同的项目')}</span>
        <button className="text-button" type="button" disabled={busy || files.isError}
          onClick={() => run({action:'batch', name: String(updates.length), items: updates})}>{tr('更新到 {0}（{1}）', machine, updates.length)}</button>
      </div>}
      {sync && <p>{tr('同步完整服务配置，可能包含凭据。覆盖前自动备份，Wuwei 接入单独管理。')}</p>}
      {history && <p>{tr('仅恢复选中的服务，保留其他配置。')}</p>}
      <input type="search" aria-label={tr('搜索机器上的配置')} placeholder={tr('搜索机器上的配置')} value={search}
        onChange={e => { setSearch(e.target.value); setSelected([]) }} />
      {sync && batch.length > 0 && <div className="agent-file-feedback">
        <button type="button" className="text-button" disabled={busy} onClick={() => setSelected([])}>{tr('取消选择')}</button>
        <button type="button" className="primary-button" disabled={busy}
          onClick={() => run({action:'batch', name: String(batch.length), items:batch})}>{tr('下发所选（{0}）', batch.length)}</button>
      </div>}
    </>}
    {repair.isPending && <p role="status">{tr('正在验证并修复 Wuwei 接入…')}</p>}
    {repair.error && <p role="alert">{errorText(repair.error)}</p>}
    {repair.data && <p role="status">{tr('连接已验证，请重新打开 {0} 会话', clients[client])}</p>}
    {change.error && <p role="alert">{feedback} · {errorText(change.error)}</p>}
    {(change.isPending || change.isSuccess) && <div className="agent-file-feedback" role="status">
      <span>{feedback} · {change.isPending ? tr('处理中…') :
        change.data && 'probeError' in change.data ? tr('配置已更新，验证失败 · {0}', change.data.probeError) :
        change.data && 'verified' in change.data ? tr('连接已验证，请重新打开 {0} 会话', clients[client]) :
        change.variables?.action === 'probe' ? tr('连接已验证') :
        tr('已完成')}</span>
      {change.data?.backup && <button type="button" title={change.data.backup} className="text-button"
        onClick={() => void copyText(change.data!.backup!)}>{tr('复制备份路径')}</button>}
    </div>}
    {native && (files.isError ? <p role="alert">{errorText(files.error)}</p> : files.isPending ? <p role="status">{tr('正在读取设置…')}</p> :
      <div className="agent-files-list" aria-label={target} role="list" aria-busy={busy}>
        {history && backups.filter(b => matches(b.name)).map(b => <div key={b.id} role="listitem">
          <div className="agent-backup-name">
            <strong>{b.name}</strong>
            <time>{new Date(b.time).toLocaleString()}</time>
          </div>
          <button type="button" className="text-button" disabled={busy}
            onClick={() => run({action:'restore', name:b.name, backup_id:b.id})}>{tr('恢复')}</button>
        </div>)}
        {!history && names.map(name => {
          const split = name.lastIndexOf('/')
          const path = split >= 0 ? name.slice(0, split) : ''
          const title = name.slice(split + 1)
          const remove = tr('移除 {0}', target + ' · ' + name)
          const here = sources.has(name), there = installed.has(name)
          const blocked = files.data?.unavailable?.includes(name)
          const different = changes(name).length > 0
          const compare = sync && here && there && !blocked
          const state = blocked ? tr('无法比较') : !here ? tr('仅远端') : !there ? tr('仅本机') : different ? tr('内容不同') : tr('已同步')
          const checked = health.data?.get(name)
          const hint = compare ? tr('对比 {0}', name) : tr('预览 {0}', name)
          return <div key={name} role="listitem">
            {sync && canSend(name) && <input type="checkbox" aria-label={tr('选择下发 {0}', name)} checked={selected.includes(name)}
              disabled={busy} onChange={e => setSelected(e.target.checked ? [...selected, name] : selected.filter(n => n !== name))} />}
            <button className="agent-file-name" type="button" disabled={change.isPending} aria-haspopup="dialog"
              aria-label={hint} title={hint} onClick={() => setPreview(name)}>
              <strong>{title}</strong>
              <Icon name="eye" />
              {path && <PathLabel path={'~/' + path} />}
              {!sync && checked && <small data-changed={!!checked.issue}>
                {[checked.issue || tr('入口配置完整'), disabled.has(name) && tr('已停用')].filter(Boolean).join(' · ')}</small>}
              {sync && <small data-changed={different}>{state}{compare && different && ' · ' + tr('对比')}</small>}
            </button>
            {sync ? <>
              {canSend(name) && <button type="button" className="text-button" disabled={busy} title={tr('下发到 {0}', machine)}
                onClick={() => run({action:'install', name, replace:there})}>{there ? tr('更新') : tr('下发')}</button>}
              {there && !blocked && (!here || different) && <button type="button" className="text-button" disabled={busy} title={tr('拉取到本机')}
                onClick={() => run({action:'pull', name, replace:here})}>{tr('拉取')}</button>}
            </> : <>
              {canToggle && <button className="agent-enable" type="button" role="switch" disabled={busy}
                aria-label={target + ' · ' + name} aria-checked={!disabled.has(name)}
                title={disabled.has(name) ? tr('启用服务') : tr('停用')}
                onClick={() => run({action:disabled.has(name) ? 'enable' : 'disable', name})} />}
              <button type="button" className="icon-button agent-remove row-actions" title={remove} aria-label={remove} disabled={busy}
                onClick={() => run({action:'remove', name})}><Icon name="trash" /></button>
            </>}
          </div>
        })}
        {!(history ? backups.some(b => matches(b.name)) : names.length) && <p>{history && !search ? tr('暂无可恢复的备份') : tr('没有匹配项')}</p>}
      </div>)}
    {preview && (sync && sources.has(preview) && installed.has(preview) && !files.data?.unavailable?.includes(preview)
      ? <FileComparison kind={kind} client={client} machine={machine} name={preview} keys={changes(preview)} close={() => setPreview('')} />
      : <FilePreview kind={kind} client={client} machine={sync && !installed.has(preview) ? '' : machine} name={preview}
          scope={{root, group}} source={sync && !installed.has(preview)} close={() => setPreview('')} />)}
  </>
}

function MCPEndpoint({port}: {port: number}) {
  const copy = useMutation({mutationFn: copyText})
  const address = 'http://127.0.0.1:' + port + '/mcp'
  return <div>
    <code>{address}</code>
    <button type="button" className="text-button" disabled={copy.isPending} onClick={() => copy.mutate(address)}
      onBlur={() => copy.reset()}>{copy.isSuccess ? tr('已复制') : copy.error ? tr('复制失败') : tr('复制')}</button>
  </div>
}
