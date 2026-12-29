import {useState} from 'react'
import {useMutation, useQuery} from '@tanstack/react-query'
import {skillVersion} from './agentHealth'
import {agentFileDiff} from './agentFileDiff'
import {Desktop, type AgentFileResult} from './mygo'
import {agentApi, errorText} from './api'
import {allowsInGroup, type Kind} from './capabilities'
import {groupLabel, type Group} from './groupState'
import {tr} from './i18n'
import {Icon} from './Icon'
import {Modal} from './Search'
import {Reading} from './Reading'
import {frontmatter} from './vault'
import {clients} from './mcpRepair'

type Target = {machine: string; client: keyof typeof clients}
type Scope = {group?: Group; root: string}

function preview(kind: Kind, machine: string, client: string, name: string): Promise<AgentFileResult> {
  const req = {action:'preview', machine, client, name}
  return kind === 'skill' ? agentApi.skills(req) : Desktop.manageAgentFiles({...req, kind, local:!machine})
}

export function FilePreview({kind, machine, client, name, source, scope, close}: Target & {
  scope: Scope
  kind: Kind; name: string; source: boolean; close: () => void
}) {
  const [raw, setRaw] = useState(false)
  const skill = kind === 'skill'
  const target = machine ? tr('客户端 · {0}', machine) : tr('服务端')
  const file = useQuery({
    queryKey: ['agent-file-preview', kind, machine, client, name],
    queryFn: () => preview(kind, machine, client, name),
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
      file.isSuccess && scope.root && scope.group && !source && client !== 'cursor' && (skill || name.toLowerCase() !== 'wuwei') &&
      <LoadCheck key={scope.group.id} root={scope.root} group={scope.group} machine={machine} kind={kind} client={client} name={name} content={content} />}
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

export function FileComparison({kind, machine, client, name, keys, source = '', close}: Target & {
  source?: string
  kind: Kind; name: string; keys: string[]; close: () => void
}) {
  const title = tr('对比 {0}', name)
  const pair = useQuery({
    queryKey: ['agent-file-comparison', kind, machine, client, name, source],
    queryFn: () => Promise.all([source, machine].map(host => preview(kind, host, client, name))),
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
        <strong className="ui-meta">{(i ? machine : source) || tr('服务端')}</strong>{file.path && <code>{file.path}</code>}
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

function LoadCheck({kind, group, root, machine, client, name, content}: Target & {kind: Kind; root: string; group: Group} & {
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
