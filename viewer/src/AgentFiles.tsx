import {useState} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {Desktop, type MCPStatusSnapshot, type MCPTunnelStatus} from './mygo'
import {agentApi, copyText, errorText, native} from './api'
import type {Kind} from './capabilities'
import {tr} from './i18n'
import {Icon} from './Icon'
import {Modal} from './Search'
import {Reading} from './Reading'
import {frontmatter} from './vault'
import {tunnelStateLabel, tunnelTone} from './useMCPTunnels'

const clients = {codex: 'Codex', 'claude-code': 'Claude Code', agy: 'Antigravity', cursor: 'Cursor'}
type Client = keyof typeof clients
type Target = {machine: string; client: Client}
type Props = {
  kind: Kind; snapshot?: MCPStatusSnapshot | null; root: string; openVault: () => void
}
type Operation = {action: 'install' | 'remove' | 'enable' | 'disable' | 'connect'; name: string; replace?: boolean}

export function AgentFiles({kind, snapshot, root, openVault}: Props) {
  const [machine, setMachine] = useState('')
  const [choice, setChoice] = useState<Client>('codex')
  const client = kind === 'skill' && (choice === 'agy' || choice === 'cursor') ? 'codex' : choice
  const tunnels = snapshot?.tunnels || []
  const tunnel = tunnels.find(t => t.name === machine)
  return <section className="agent-files">
    <div className="agent-file-target">
      <div role="group" aria-label={tr('目标机器')} className="agent-machine-switch">
        <button type="button" aria-pressed={!machine} onClick={() => setMachine('')}>{tr('本机')}</button>
        {tunnels.map(t => <button type="button" key={t.name} aria-pressed={machine === t.name}
          title={tr('远端 · {0}', t.name)} onClick={() => setMachine(t.name)}>{t.name}</button>)}
      </div>
      <select value={client} aria-label={tr('客户端')} onChange={e => setChoice(e.target.value as Client)}>
        {Object.entries(clients).filter(([id]) => kind === 'mcp' || id === 'codex' || id === 'claude-code')
          .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </div>
    {machine && !tunnel ? <p role="alert">{tr('目标机器不可用，请检查启动设置')}</p> :
      <FileList key={JSON.stringify([kind, machine, client])} kind={kind} machine={machine} client={client}
        tunnel={tunnel} snapshot={snapshot} root={root} openVault={openVault} />}
  </section>
}

function FileList({kind, machine, client, tunnel, snapshot, root, openVault}: Props & Target & {tunnel?: MCPTunnelStatus}) {
  const cache = useQueryClient()
  const [search, setSearch] = useState('')
  const [deploy, setDeploy] = useState(false)
  const [preview, setPreview] = useState('')
  const local = machine === ''
  const target = local ? tr('本机') : tr('远端 · {0}', machine)
  const request = {kind, machine, local, client}
  const files = useQuery({
    queryKey: ['agent-files', kind, machine, client, deploy], enabled: native,
    queryFn: () => Desktop.manageAgentFiles({...request, action: 'list', sources: deploy}),
    retry: false, refetchOnWindowFocus: false,
  })
  const change = useMutation({
    mutationFn: async (op: Operation) => {
      if (op.action !== 'connect') return Desktop.manageAgentFiles({...request, ...op})
      const res = await agentApi.installHTTPMCP(client, machine, tunnel?.target || '')
      return {path: res.config_path, backup: res.backup_path}
    },
    onSuccess: () => Promise.all([
      cache.invalidateQueries({queryKey: ['agent-files', kind]}),
      cache.invalidateQueries({queryKey: ['agent-catalog', machine, kind]}),
    ]),
  })
  const installed = new Set(local ? files.data?.local : files.data?.remote)
  const disabled = new Set(files.data?.disabled)
  const canToggle = kind === 'mcp' && client === 'codex'
  const names = (deploy ? files.data?.local || [] : [...installed]).filter(n => n.toLowerCase().includes(search.trim().toLowerCase()))
  const busy = files.isFetching || change.isPending
  const label = (op: Operation) => {
    if (op.action === 'connect') return tr('一键接入')
    if (op.action === 'enable') return tr('启用服务')
    if (op.action === 'disable') return tr('停用')
    if (op.action === 'remove') return tr('移除')
    return op.replace ? tr('更新') : tr('下发')
  }
  const run = (op: Operation) => {
    if (!busy) change.mutate(op)
  }
  const feedback = change.variables && [target, label(change.variables), change.variables.name].join(' · ')
  const port = tunnel?.remote_port || snapshot?.port || 4318
  const connected = snapshot?.available
  const status = tunnel ? tunnelStateLabel(tunnel) : connected ? tr('运行中') : tr('未启动')
  return <>
    {kind === 'mcp' && <div className="agent-file-connect">
      <div title={tunnel?.error || '127.0.0.1:' + port}>
        <i className="mcp-dot" data-tone={tunnel ? tunnelTone(tunnel) : connected ? 'ok' : 'off'} />
        <strong>{tunnel ? tr('MCP 隧道') : tr('MCP 服务')}</strong>
        <span>{status} · {port}</span>
      </div>
      {root ? <button type="button" className="text-button" disabled={!connected || busy}
        title={tr('一键接入 · {0} ({1})', target, clients[client])} onClick={() => run({action: 'connect', name: 'Wuwei MCP'})}>
        {installed.has('wuwei') ? tr('更新接入') : tr('接入 Wuwei')}
      </button> : <button type="button" className="text-button" onClick={openVault}>{tr('知识库')}</button>}
    </div>}
    {native && <>
      <div className="agent-file-heading">
        <strong>{deploy ? tr('本机 → {0}', machine) : target}</strong>
        <span>{deploy ? files.data?.local?.length || 0 : installed.size}</span>
        {!local && <button type="button" className="text-button" disabled={busy} onClick={() => {
          setDeploy(!deploy); setSearch(''); change.reset()
        }}>{deploy ? tr('返回远端列表') : tr('从本机下发')}</button>}
        <button type="button" className="icon-button" disabled={busy} aria-label={tr('刷新列表')} title={tr('刷新列表')}
          onClick={() => {change.reset(); void files.refetch()}}><Icon name="refresh" /></button>
      </div>
      {deploy && <p className="agent-file-note">{kind === 'mcp'
        ? tr('将完整服务配置发送到该机器，可能包含密钥。依赖程序需在远端安装。')
        : tr('将整个 Skill 目录发送到该机器，请确认目录中没有私密文件。')}</p>}
      <input type="search" aria-label={tr('搜索机器上的配置')} placeholder={tr('搜索机器上的配置')} value={search}
        onChange={e => setSearch(e.target.value)} />
    </>}
    {change.error && <p role="alert">{feedback} · {errorText(change.error)}</p>}
    {(change.isPending || change.isSuccess) && <div className="agent-file-feedback" role="status">
      <span>{feedback} · {change.isPending ? tr('处理中…') : tr('已完成')}</span>
      {change.data?.backup && <button type="button" title={change.data.backup} className="text-button"
        onClick={() => void copyText(change.data!.backup!)}>{tr('复制备份路径')}</button>}
    </div>}
    {native && (files.isError ? <p role="alert">{errorText(files.error)}</p> : files.isPending ? <p role="status">{tr('正在读取设置…')}</p> :
      <div className="agent-files-list" aria-label={target} role="list" aria-busy={busy}>
        {names.map(name => {
          const split = name.lastIndexOf('/')
          const path = split >= 0 ? name.slice(0, split) : ''
          const title = name.slice(split + 1)
          const remove = tr('移除 {0}', target + ' · ' + name)
          const update = installed.has(name)
          return <div key={name} role="listitem">
            <button className="agent-file-name" type="button" disabled={change.isPending} aria-haspopup="dialog"
              aria-label={tr('预览 {0}', name)} title={tr('预览 {0}', name)} onClick={() => setPreview(name)}>
              <strong>{title}</strong>
              <Icon name="eye" />
              {path && <code>~/{path}</code>}
              {deploy && <small>{update ? tr('远端已有同名项，更新时会备份') : tr('仅本机')}</small>}
            </button>
            {deploy ? <button className="text-button" type="button" disabled={busy}
              onClick={() => run({action:'install', name, replace:update})}>{update ? tr('更新') : tr('下发')}</button> : <>
              {canToggle && <button className="agent-enable" type="button" role="switch" disabled={busy}
                aria-label={target + ' · ' + name} aria-checked={!disabled.has(name)}
                title={disabled.has(name) ? tr('启用服务') : tr('停用')}
                onClick={() => run({action:disabled.has(name) ? 'enable' : 'disable', name})} />}
              <button type="button" className="icon-button agent-remove" title={remove} aria-label={remove} disabled={busy}
                onClick={() => run({action:'remove', name})}><Icon name="trash" /></button>
            </>}
          </div>
        })}
        {!names.length && <p>{tr('没有匹配项')}</p>}
      </div>)}
    {preview && <FilePreview kind={kind} client={client} machine={deploy ? '' : machine} name={preview}
      source={deploy} close={() => setPreview('')} />}
  </>
}

function FilePreview({kind, machine, client, name, source, close}: Target & {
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
      {file.data?.path && <code>{file.data.path}</code>}
    </div>
    {file.isPending ? <p role="status">{tr('读取中…')}</p> : file.isError ?
      <div role="alert">{errorText(file.error)} <button className="text-button" type="button" onClick={() => void file.refetch()}>{tr('重试')}</button></div> :
      <div className="agent-preview-body" tabIndex={0} key={String(raw)}>
        {!content ? <p>{tr('文件为空')}</p> : skill && !raw ? <SkillPreview content={content} /> : <pre>{content}</pre>}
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
