import {useEffect, useRef, useState} from 'react'
import {checkEntry, skillVersion} from './agentHealth'
import {agentFileDiff} from './agentFileDiff'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {Desktop, type MCPStatusSnapshot, type MCPTunnelStatus} from './mygo'
import {agentApi, copyText, errorText, native} from './api'
import {allowsInGroup, type Kind} from './capabilities'
import {groupLabel, type Group} from './groupState'
import {tr} from './i18n'
import {Icon} from './Icon'
import {Modal} from './Search'
import {Reading} from './Reading'
import {frontmatter} from './vault'
import {tunnelStateLabel, tunnelTone} from './useMCPTunnels'
import {autoRepair, clients, managedTunnel, needsRepair, repairKey} from './mcpRepair'

type Client = keyof typeof clients
type Target = {machine: string; client: Client}
type Props = {
  kind: Kind; group: Group; snapshot?: MCPStatusSnapshot | null; root: string; openVault: () => void
}
type Mode = 'list' | 'sync' | 'history'
type Operation = {action: 'install' | 'install-wuwei' | 'pull' | 'restore' | 'remove' | 'enable' | 'disable' | 'connect' | 'repair-wuwei' | 'probe' | 'reconnect'; name: string; replace?: boolean; backup_id?: string}
  | {action: 'batch'; name: string; items: {name: string; replace: boolean}[]}

function accessLabel(status: string) {
  switch (status) {
    case 'auth': return tr('凭证不匹配')
    case 'address': return tr('地址不匹配')
    case 'both': return tr('地址和凭证不匹配')
    case 'disabled': return tr('已停用')
    default: return tr('接入配置一致')
  }
}

export function AgentFiles({kind, group, snapshot, root, openVault}: Props) {
  const [machine, setMachine] = useState('')
  const [choice, setChoice] = useState<Client>('codex')
  const client = kind === 'skill' && (choice === 'agy' || choice === 'cursor') ? 'codex' : choice
  const tunnels = snapshot?.tunnels || []
  const tunnel = tunnels.find(t => t.name === machine)
  return <section className="agent-files">
    <div className="agent-file-target">
      <div role="group" aria-label={tr('目标机器')} className="agent-machine-switch">
        <button type="button" aria-pressed={!machine} onClick={() => setMachine('')}>{native ? tr('本机') : tr('服务端')}</button>
        {tunnels.map(t => <button type="button" key={t.name} aria-pressed={machine === t.name}
          title={tr('远端 · {0}', t.name)} onClick={() => setMachine(t.name)}>{t.name}</button>)}
      </div>
      <select value={client} aria-label={tr('客户端')} onChange={e => setChoice(e.target.value as Client)}>
        {Object.entries(clients).filter(([id]) => kind === 'mcp' || id === 'codex' || id === 'claude-code')
          .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </div>
    {machine && !tunnel ? <p role="alert">{tr('目标机器不可用，请检查启动设置')}</p> :
      <FileList key={JSON.stringify([kind, machine, client, tunnel?.target])} kind={kind} machine={machine} client={client}
        tunnel={tunnel} group={group} snapshot={snapshot} root={root} openVault={openVault} />}
  </section>
}

function FileList({kind, machine, client, tunnel, snapshot, root, group, openVault}: Props & Target & {tunnel?: MCPTunnelStatus}) {
  const cache = useQueryClient()
  const autoKey = native && tunnel && kind === 'mcp' ? repairKey(tunnel, client) : ''
  const [automatic, setAutomatic] = useState(() => !!autoKey && localStorage.getItem(autoKey) === 'true')
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<Mode>('list')
  const [selected, setSelected] = useState<string[]>([])
  const sync = mode === 'sync', history = mode === 'history'
  const [preview, setPreview] = useState('')
  const local = machine === ''
  const target = local ? (native ? tr('本机') : tr('服务端')) : tr('远端 · {0}', machine)
  const request = {kind, machine, local, client}
  const port = tunnel?.remote_port || snapshot?.port || 4318
  const files = useQuery({
    queryKey: ['agent-files', kind, machine, client, mode, kind === 'mcp' && port], enabled: native,
    queryFn: () => Desktop.manageAgentFiles({...request, action: history ? 'history' : 'list', sources: sync}),
    retry: false, refetchOnWindowFocus: false,
  })
  const scan = useRef(0)
  useEffect(() => () => { scan.current++ }, [])
  const health = useMutation({mutationFn: async (items: string[]) => {
    const token = ++scan.current
    const report = new Map<string, {issue: string; version?: string}>()
    for (const name of items) {
      if (scan.current !== token) break
      try {
        const item = await Desktop.manageAgentFiles({...request, action: 'preview', name})
        const content = item.preview || ''
        report.set(name, {issue: checkEntry(kind === 'skill', content),
          version: kind === 'skill' ? skillVersion(content) || 'SKILL.md ' + item.fingerprint : undefined})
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
      if (op.action === 'reconnect') {
        await agentApi.reconnectMCPTunnel(machine)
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
      if (op.action !== 'connect') return Desktop.manageAgentFiles({...request, ...op})
      const res = await agentApi.installHTTPMCP(client, machine, tunnel?.target || '')
      return {path: res.config_path, backup: res.backup_path}
    },
    onSettled: () => Promise.all([
      cache.invalidateQueries({queryKey: ['agent-files', kind]}),
      cache.invalidateQueries({queryKey: ['agent-catalog']}),
    ]),
  })
  const installed = new Set(local ? files.data?.local : files.data?.remote)
  const hasWuwei = installed.has((client === 'codex' ? '.codex' : '.claude') + '/skills/wuwei-skill')
  const disabled = new Set(files.data?.disabled)
  const canToggle = kind === 'mcp' && client === 'codex'
  const sources = new Set(files.data?.local)
  const all = sync ? [...new Set([...sources, ...installed])].filter(n => kind !== 'mcp' || n.toLowerCase() !== 'wuwei').sort() : [...installed]
  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase())
  const names = all.filter(matches)
  const backups = files.data?.history || []
  const changes = (name: string) => files.data?.changes && Object.hasOwn(files.data.changes, name) ? files.data.changes[name] : []
  const canSend = (name: string) => sources.has(name) && !files.data?.unavailable?.includes(name) && (!installed.has(name) || changes(name).length > 0)
  const batch = selected.filter(canSend).map(name => ({name, replace: installed.has(name)}))
  const updates = names.filter(name => installed.has(name) && canSend(name)).map(name => ({name, replace: true}))
  const repair = useMutation({mutationFn: (t: MCPTunnelStatus) => autoRepair(cache, t, client)})
  const busy = files.isFetching || change.isPending || health.isPending || repair.isPending
  const label = (op: Operation) => {
    if (op.action === 'reconnect') return tr('连接隧道')
    if (op.action === 'probe') return tr('检测连接')
    if (op.action === 'repair-wuwei') return tr('一键修复')
    if (op.action === 'connect') return tr('一键接入')
    if (op.action === 'install-wuwei' && local && !op.replace) return tr('安装到本机')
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
  const feedback = change.variables && [target, label(change.variables), change.variables.action === 'reconnect' ? '' : change.variables.name].filter(Boolean).join(' · ')
  const access = files.data?.wuwei_status
  const mismatch = needsRepair(access)
  const {mutate: fix, isIdle: waiting} = repair
  useEffect(() => {
    if (waiting && automatic && mismatch && mode === 'list' && !busy && change.isIdle && files.isSuccess &&
      tunnel && managedTunnel(tunnel)) fix(tunnel)
  }, [waiting, automatic, mismatch, mode, busy, change.isIdle, files.isSuccess, tunnel, fix])
  const ready = !tunnel || tunnel.state === 'connected'
  const connected = snapshot?.available
  const status = tunnel ? tunnelStateLabel(tunnel) : connected ? tr('运行中') : tr('未启动')
  return <>
    {!native && mode === 'list' && kind === 'mcp' && (
      <p className="agent-file-feedback">{tr('当前为远端服务端：已直连 HTTPS /mcp 的客户端无需点击「接入 Wuwei」，以免覆盖为隧道地址。')}</p>
    )}
    {mode === 'list' && kind === 'mcp' && <div className="agent-file-connect">
      <div title={tunnel?.error || '127.0.0.1:' + port}>
        <i className="mcp-dot" data-tone={tunnel ? tunnelTone(tunnel) : connected ? 'ok' : 'off'} />
        <strong>{tunnel ? (native ? tr('MCP 隧道') : tr('SSH 隧道')) : tr('MCP 服务')}</strong>
        <span>{status} · {port}</span>
        {tunnel && !ready && <button type="button" className="text-button" disabled={busy || !connected || tunnel.state === 'connecting'}
          onClick={() => run({action: 'reconnect', name: machine})}>{tr('连接隧道')}</button>}
      </div>
      {root && access && access !== 'custom' ? <div>
        <span role="status" data-mismatch={mismatch}>{clients[client]} · {accessLabel(access)}</span>
        {autoKey && !tunnel?.external && <label className="mcp-auto-repair">
          <input type="checkbox" checked={automatic} disabled={busy}
            onChange={e => {
              if (e.target.checked) localStorage.setItem(autoKey, 'true')
              else localStorage.removeItem(autoKey)
              repair.reset(); change.reset(); setAutomatic(e.target.checked)
            }} />{tr('自动修复')}
        </label>}
        {access !== 'disabled' && <button type="button" className="text-button" disabled={busy || !connected}
          title={tr('只进行 MCP 握手，不调用工具')} onClick={() => run({action: 'probe', name: 'wuwei'})}>{tr('检测连接')}</button>}
        {mismatch && !repair.isPending && <button type="button" className="primary-button" disabled={busy || !connected || !ready || files.isError}
          title={ready ? tr('备份配置，更新 Wuwei 地址和凭证后检测连接') : tr('请先连接 MCP 隧道')}
          onClick={() => run({action: 'repair-wuwei', name: 'wuwei'})}>{tr('一键修复')}</button>}
      </div> : root ? <button type="button" className="text-button" disabled={!connected || busy || (native && !files.isSuccess)}
        title={tr('一键接入 · {0} ({1})', target, clients[client])} onClick={() => run({action: 'connect', name: 'Wuwei MCP'})}>
        {installed.has('wuwei') ? tr('更新接入') : tr('接入 Wuwei')}
      </button> : <button type="button" className="text-button" onClick={openVault}>{tr('知识库')}</button>}
    </div>}
    {native && <>
      {mode === 'list' && kind === 'skill' && <div className="agent-file-connect">
        <div><strong>wuwei-skill</strong><span>{tr('Wuwei MCP 使用指南')}</span></div>
        <button type="button" className="text-button" disabled={busy || !files.isSuccess}
          title={tr('内置版本 · {0} ({1})', target, clients[client])}
          onClick={() => run({action: 'install-wuwei', name: 'wuwei-skill', replace: hasWuwei})}>
          {hasWuwei ? tr('更新到内置版本') : local ? tr('安装到本机') : tr('下发到 {0}', machine)}
        </button>
      </div>}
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
      {sync && <p>{kind === 'mcp' ? tr('同步完整服务配置，可能包含凭据。覆盖前自动备份，Wuwei 接入单独管理。')
        : tr('同步整个 Skill 目录，跳过 .git。覆盖前自动备份。')}</p>}
      {history && <p>{kind === 'mcp' ? tr('仅恢复选中的服务，保留其他配置。') : tr('恢复整个 Skill 目录。恢复后该版本移出历史，当前版本会先备份。')}</p>}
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
        change.variables?.action === 'reconnect' ? tr('已发起重连') : tr('已完成')}</span>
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
              {path && <code>~/{path}</code>}
              {!sync && checked && <small data-changed={!!checked.issue}>
                {[checked.issue || tr('入口配置完整'), checked.version, disabled.has(name) && tr('已停用')].filter(Boolean).join(' · ')}</small>}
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
              <button type="button" className="icon-button agent-remove" title={remove} aria-label={remove} disabled={busy}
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

function FilePreview({kind, machine, client, name, source, scope, close}: Target & {
  scope: Pick<Props, 'root' | 'group'>
  kind: Kind; name: string; source: boolean; close: () => void
}) {
  const [raw, setRaw] = useState(false)
  const skill = kind === 'skill'
  const target = source ? tr('本机源文件') : machine ? tr('远端 · {0}', machine) : tr('本机')
  const file = useQuery({
    queryKey: ['agent-file-preview', kind, machine, client, name],
    queryFn: () => Desktop.manageAgentFiles({action: 'preview', kind, machine, local: !machine, client, name}),
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
  })
  const probe = useMutation({mutationFn: () => Desktop.manageAgentFiles({
    kind, machine, local: !machine, client, name, action: file.data?.stdio ? 'probe-stdio' : 'probe',
  })})
  const content = file.data?.preview || ''
  const title = name.slice(name.lastIndexOf('/') + 1)
  return <Modal className="agent-file-preview" title={tr('预览 {0}', title)} close={close}>
    <header className="modal-head">
      <h2>{title}</h2>
      {skill && content && <div className="agent-machine-switch" role="group" aria-label={tr('预览')}>
        <button type="button" aria-pressed={!raw} onClick={() => setRaw(false)}>{tr('正文')}</button>
        <button type="button" aria-pressed={raw} onClick={() => setRaw(true)}>{tr('源码')}</button>
      </div>}
      <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="agent-preview-location">
      <span>{target} · {clients[client]} · {skill ? 'Skill' : 'MCP'}</span>
      {skill && file.data && <small>{skillVersion(content) || tr('未声明版本')} · SKILL.md {file.data.fingerprint}</small>}
      {file.data?.path && <code>{file.data.path}</code>}
    </div>
    {file.isPending ? <p role="status">{tr('读取中…')}</p> : file.isError ?
      <div role="alert">{errorText(file.error)} <button className="text-button" type="button" onClick={() => void file.refetch()}>{tr('重试')}</button></div> :
      <div className="agent-preview-body" tabIndex={0} key={String(raw)}>
        {!content ? <p>{tr('文件为空')}</p> : skill && !raw ? <SkillPreview content={content} /> : <pre>{content}</pre>}
      </div>}
    {file.data?.disabled?.includes(name) ? <small>{tr('已停用')}</small> :
      file.isSuccess && scope.root && !source && client !== 'cursor' && (skill || name.toLowerCase() !== 'wuwei') &&
      <LoadCheck key={scope.group.id} {...scope} machine={machine} kind={kind} client={client} name={name} content={content} />}
    {!skill && file.isSuccess && !file.data.disabled?.includes(name) && <div className="agent-file-feedback">
      <button type="button" className="plain-button" disabled={probe.isPending} onClick={() => probe.mutate()}>
        {probe.isPending ? tr('检查中…') : file.data.stdio ? tr('启动进程并检测') : tr('检测连接')}</button>
      {probe.error ? <small role="alert">{errorText(probe.error)}</small>
        : probe.data ? <small role="status">{tr('握手成功 · {0}', probe.data.protocol || '')}</small> : <small>{tr('只进行 MCP 握手，不调用工具')}</small>}
    </div>}
    {!skill && file.isSuccess && <small>{tr('仅显示当前服务。参数、凭据及其他敏感值已隐藏。')}</small>}
  </Modal>
}

function SkillPreview({content}: {content: string}) {
  const {source} = frontmatter(content)
  return <>
    {source && <pre>{source.trim()}</pre>}
    <Reading doc={{path: 'SKILL.md', title: '', content, content_hash: '', links: [], headings: []}}
      messageLink={() => undefined} open={() => {}} />
  </>
}

function FileComparison({kind, machine, client, name, keys, close}: Target & {
  kind: Kind; name: string; keys: string[]; close: () => void
}) {
  const title = tr('对比 {0}', name)
  const pair = useQuery({
    queryKey: ['agent-file-comparison', kind, machine, client, name],
    queryFn: () => Promise.all(['', machine].map(host =>
      Desktop.manageAgentFiles({action: 'preview', kind, machine: host, local: !host, client, name}))),
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
  })
  const left = pair.data?.[0].preview || '', right = pair.data?.[1].preview || ''
  const large = left.split('\n', 5001).length + right.split('\n', 5001).length > 5000
  return <Modal className="agent-file-preview agent-comparison" title={title} close={close}>
    <header className="modal-head">
      <h2>{title}</h2>
      <button className="icon-button" type="button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="agent-change-summary">{clients[client]} · {keys.length
      ? tr(kind === 'mcp' ? '不同字段 · {0}' : '不同文件 · {0}', keys.join('、')) : tr('已同步')}</div>
    {pair.isPending ? <p role="status">{tr('读取中…')}</p> : pair.isError ?
      <div role="alert">{errorText(pair.error)} <button className="text-button" type="button" onClick={() => void pair.refetch()}>{tr('重试')}</button></div> : <>
      <div className="agent-columns">{pair.data.map((file, i) => <div className="agent-preview-location" key={i}>
        <strong>{i ? tr('远端 · {0}', machine) : tr('本机')}</strong><code>{file.path}</code>
        {kind === 'skill' && <small>{skillVersion(file.preview || '') || tr('未声明版本')} · SKILL.md {file.fingerprint}</small>}
      </div>)}</div>
      <div className="agent-diff" tabIndex={0}>
        {large ? <div className="agent-columns"><pre>{left}</pre><pre>{right}</pre></div> :
          agentFileDiff(left, right).map((row, i) => <div className="agent-columns" key={i} data-change={row.changed}>
            <code>{row.left}</code><code>{row.right}</code>
          </div>)}
      </div>
      <small>{kind === 'mcp' ? tr('对比包含敏感字段，预览已隐藏敏感值。') : tr('两栏显示 SKILL.md 原文，其他差异见上方文件列表。')}</small>
    </>}
  </Modal>
}

function LoadCheck({kind, group, root, machine, client, name, content}: Target & Pick<Props, 'kind' | 'root' | 'group'> & {
  name: string; content: string
}) {
  const agent = client === 'claude-code' ? 'claude' : client
  // Codex 按 SKILL.md 中的 name 加载，目录名可能与它不同。
  const skillName = kind === 'skill' && agent === 'codex' && frontmatter(content).source.match(/^name:[ \t]*['"]?([\w.:-]+)/m)?.[1]
  const key = skillName || name.slice(name.lastIndexOf('/') + 1)
  const check = useMutation({mutationFn: async () => {
    const cfg = await agentApi.config()
    const allowed = allowsInGroup(cfg.capabilities || [], {agent, root, group:group.id}, kind, key)
    const catalog = await agentApi.capabilityCatalog(kind, machine)
    const found = (kind === 'mcp' ? catalog[agent]?.servers : catalog[agent]?.skills)?.includes(key)
    return {allowed, found}
  }})
  return <div className="agent-load-check">
    <button type="button" className="text-button" disabled={check.isPending} onClick={() => check.mutate()}>
      {check.isPending ? tr('读取中…') : tr('检查加载状态')}
    </button>
    {check.error && <p role="alert">{errorText(check.error)}</p>}
    {check.data && <p role="status">{groupLabel(group)} · {key} · {!check.data.found ? tr('启动器未发现同名项') : check.data.allowed ? tr('已发现，规则允许加载') : tr('已发现，规则不加载')}
      <br />{tr('只检查目录和当前工作组规则，不运行第三方工具。')}</p>}
  </div>
}
