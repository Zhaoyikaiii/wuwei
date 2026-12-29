import {useState} from 'react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {agentApi, errorText, native, type HerdrMachine} from './api'
import {FileComparison, FilePreview} from './AgentFilePreview'
import {checkEntry, skillVersion} from './agentHealth'
import type {Group} from './groupState'
import {tr} from './i18n'
import {Icon} from './Icon'
import {machineOption} from './machineModel'
import {clients} from './mcpRepair'
import type {SkillRequest} from './mygo'
import {Modal} from './Search'

type Props = {
  machine: string; client: keyof typeof clients; peers: HerdrMachine[]; group?: Group; root: string
}
type Mode = 'list' | 'sync' | 'history'
type Edit = SkillRequest & {action: 'install-wuwei' | 'sync' | 'remove' | 'restore'; name: string; expected: string}
const titleOf = (name: string) => name.slice(name.lastIndexOf('/') + 1)
const machineName = (id: string) => id || tr('服务端')
const revision = (hash: string) => hash.slice(0, 10)

function verb(edit: Edit) {
  if (edit.action === 'remove') return tr('移除')
  if (edit.action === 'restore') return tr('恢复')
  if (edit.action === 'sync') return tr('同步')
  return edit.expected === 'missing' ? tr('安装') : tr('更新到内置版本')
}

function Review({edits, apply, close}: {edits: Edit[]; apply: () => void; close: () => void}) {
  const first = edits[0]
  const label = verb(first)
  const title = tr('确认{0} Skill', label)
  const source = first.source === undefined ? '' : machineName(first.source)
  return <Modal className="skill-review" title={title} close={close}>
    <header className="modal-head"><h2>{title}</h2></header>
    <p>{clients[first.client as keyof typeof clients]} · {source && source + ' → '}{machineName(first.machine || '')}</p>
    <ul>{edits.map(item => <li key={item.name}>
      <code>{item.name}</code>
      <span>{item.expected === 'missing' ? tr('未安装') : revision(item.expected)}{item.source_version && ' → ' + revision(item.source_version)}</span>
    </li>)}</ul>
    {edits.some(e => e.expected !== 'missing') && <p>{tr('操作前会备份目标目录，可在版本历史中恢复。')}</p>}
    {first.action === 'sync' && <p>{tr('将复制完整 Skill 目录，跳过 .git。请确认来源可信。')}</p>}
    <footer>
      <button type="button" className="plain-button" onClick={close}>{tr('取消')}</button>
      <button type="button" className="primary-button" onClick={apply}>{label}</button>
    </footer>
  </Modal>
}

export function SkillList({machine, client, peers, group, root}: Props) {
  const cache = useQueryClient()
  const [mode, setMode] = useState<Mode>('list')
  const [source, setSource] = useState<string>()
  const [search, setSearch] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [preview, setPreview] = useState('')
  const [review, setReview] = useState<Edit[]>([])
  const sync = mode === 'sync'
  const history = mode === 'history'
  const from = sync ? source : undefined
  const offline = !!from && !peers.some(m => m.name === from)
  const ready = !sync || (from !== undefined && !offline)
  const target = machineName(machine)
  const builtin = (client === 'codex' ? '.codex' : '.claude') + '/skills/wuwei-skill'
  const files = useQuery({
    queryKey: ['skills', machine, client, mode, from],
    queryFn: ({signal}) => agentApi.skills({machine, client, action:history ? 'history' : 'list', source:from}, signal),
    enabled:ready, retry:false, refetchOnWindowFocus:false, gcTime:0,
  })
  const {items = {}, sources = {}, changes = {}, history: backups = []} = files.data || {}
  const unavailable = (name: string) => items[name] === '' || sources[name] === ''
  const transferable = (name: string) => sync && !!sources[name] && !unavailable(name) && sources[name] !== items[name]
  const rank = (name: string) => transferable(name) ? 0 : unavailable(name) ? 2 : 1
  const names = [...new Set([...Object.keys(sources), ...Object.keys(items)])]
    .sort((a,b) => rank(a)-rank(b) || a.localeCompare(b))
  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase())
  const visible = names.filter(matches)
  const versions = useMutation({mutationFn: async () => {
    const result = new Map<string, string>()
    for (const name of names) {
      try {
        const file = await agentApi.skills({machine, client, name, action:'preview'})
        const body = file.preview || ''
        result.set(name, [skillVersion(body), checkEntry(true, body) || tr('入口配置完整')].filter(Boolean).join(' · '))
      } catch { result.set(name, tr('无法读取配置')) }
    }
    return result
  }})
  const edit = useMutation({
    mutationFn: async (edits: Edit[]) => {
      let backup = false
      for (const [i, request] of edits.entries()) {
        try {
          const result = await agentApi.skills(request)
          backup ||= !!result.backed_up
        } catch (error) {
          throw Error(tr('已完成 {0} 项，{1} 失败 · {2}', i, titleOf(request.name), errorText(error)), {cause:error})
        }
      }
      return {backup, label:verb(edits[0]), count:edits.length}
    },
    onSettled: async () => {
      setChecked([])
      versions.reset()
      await Promise.all(['skills','agent-catalog','agent-file-preview','agent-file-comparison'].map(key =>
        cache.invalidateQueries({queryKey:[key]})))
    },
  })
  const busy = files.isFetching || edit.isPending || versions.isPending
  const blocked = busy || !files.isSuccess || !ready
  const batch = checked.filter(transferable)
  function change(action: Edit['action'], name: string, backup_id?: string): Edit {
    return {action, machine, client, name, expected:items[name] ?? 'missing', backup_id,
      ...(action === 'sync' ? {source:from, source_version:sources[name]} : {})}
  }
  function reset() {
    setReview([]); setPreview(''); setSearch(''); setChecked([]); versions.reset(); edit.reset()
  }
  function status(name: string) {
    if (unavailable(name)) return tr('无法同步')
    if (!sync) return versions.data?.get(name)
    if (!sources[name]) return tr('仅在目标设备')
    if (!items[name]) return tr('仅在来源设备')
    return sources[name] === items[name] ? tr('已同步') : tr('{0} 个文件不同', changes[name]?.length || 0)
  }
  const compare = sync && !!items[preview] && !!sources[preview]
  const sourceOnly = sync && !Object.hasOwn(items,preview)
  return <>
    <div className="skill-modes" role="group" aria-label={tr('Skill 管理')}>
      {(['list','sync','history'] as const).map(id => <button key={id} type="button" disabled={edit.isPending}
        aria-pressed={mode===id} onClick={() => {reset(); setMode(id)}}>
        {id === 'list' ? tr('已安装') : id === 'sync' ? tr('对比与同步') : tr('版本历史')}
      </button>)}
      <button type="button" className="icon-button" disabled={busy || !ready} aria-label={tr('刷新列表')}
        onClick={() => {reset(); void files.refetch()}}><Icon name="refresh" /></button>
    </div>
    {mode === 'list' && <div className="agent-file-connect">
      <div><strong>wuwei-skill</strong><span>{tr('Wuwei MCP 使用指南')}</span></div>
      <button className="text-button" type="button" disabled={blocked || unavailable(builtin)}
        onClick={() => setReview([change('install-wuwei', builtin)])}>
        {items[builtin] ? tr('更新到内置版本') : !machine && native ? tr('安装到本机') : tr('安装')}
      </button>
    </div>}
    {sync && <label className="skill-source">{tr('来源设备')}
      <select disabled={edit.isPending} value={from ?? '*'} onChange={e => {reset(); setSource(e.target.value)}}>
        <option disabled value="*">{tr('请选择来源设备')}</option>
        {machine && <option value="">{tr('服务端')}</option>}
        {peers.filter(p => p.name !== machine).map(p => <option value={p.name} key={p.name}>{machineOption(p)}</option>)}
        {offline && <option disabled value={from}>{from}</option>}
      </select>
    </label>}
    {offline && <p role="alert">{tr('客户端 {0} 已断开，等待重新连接',from || '')}</p>}
    {sync && ready && <div className="skill-direction"><code>{machineName(from || '')}</code> → <code>{target}</code></div>}
    {history && <p>{tr('恢复整个 Skill 目录。恢复后该版本移出历史，当前版本会先备份。')}</p>}
    {ready && files.isError && <p role="alert">{errorText(files.error)}</p>}
    {ready && files.isPending && <p role="status">{tr('读取中…')}</p>}
    {edit.error && <p role="alert">{errorText(edit.error)}</p>}
    {edit.isPending && <p role="status">{tr('处理中…')}</p>}
    {edit.data && <p role="status">{tr('已完成{0} · {1} 项',edit.data.label,edit.data.count)}{edit.data.backup && ' · ' + tr('已备份')}</p>}
    {ready && files.isSuccess && <>
      {!history && !!names.length && <>
        <div className="agent-file-heading">
          <strong>{sync ? tr('可同步 {0} 项',names.filter(transferable).length) : target}</strong>
          <span>{search ? visible.length + ' / ' + names.length : tr('共 {0} 项',names.length)}</span>
          {!sync && <button className="text-button" type="button" disabled={busy} onClick={() => versions.mutate()}>
            {versions.isPending ? tr('检查中…') : tr('检查版本')}
          </button>}
          {!!batch.length && <button className="text-button" type="button" disabled={blocked}
            onClick={() => setReview(batch.map(name => change('sync', name)))}>{tr('同步所选（{0}）',batch.length)}</button>}
        </div>
        <input type="search" aria-label={tr('搜索 Skill')} placeholder={tr('搜索 Skill')} value={search}
          onChange={e => {setSearch(e.target.value); setChecked([])}} />
      </>}
      <div className="agent-files-list skill-items" role="list" aria-label={target} aria-busy={busy}>
        {history && backups.map(item => <div key={item.id} role="listitem">
          <div className="agent-backup-name"><strong>{titleOf(item.name)}</strong>
            <code>{item.name}</code><time>{new Date(item.time).toLocaleString()}</time>
          </div>
          <button type="button" className="text-button" disabled={blocked || unavailable(item.name)}
            onClick={() => setReview([change('restore',item.name,item.id)])}>{tr('恢复')}</button>
        </div>)}
        {!history && visible.map(name => {
          const canSend = transferable(name), note = status(name)
          const version = items[name] || sources[name]
          return <div key={name} role="listitem">
            {canSend && <input type="checkbox" aria-label={tr('选择 {0}',name)} checked={checked.includes(name)}
              disabled={blocked} onChange={e => setChecked(e.target.checked ? [...checked,name] : checked.filter(n => n!==name))}/>}
            <button type="button" className="agent-file-name" disabled={edit.isPending} aria-haspopup="dialog"
              title={sync && items[name] && sources[name] ? tr('对比 {0}',name) : tr('预览 {0}',name)}
              onClick={() => setPreview(name)}>
              <strong>{titleOf(name)}</strong>
              <code>{name.slice(0,name.lastIndexOf('/'))}{version && ' · ' + revision(version)}</code>
              {note && <small data-changed={canSend}>{note}</small>}
              <Icon name="eye"/>
            </button>
            {canSend && <button type="button" className="text-button" disabled={blocked}
              onClick={() => setReview([change('sync',name)])}>{items[name] ? tr('同步') : tr('安装')}</button>}
            {!sync && !unavailable(name) && <button type="button" className="icon-button agent-remove row-actions" title={tr('移除 {0}',name)}
              aria-label={tr('移除 {0}',name)} disabled={blocked} onClick={() => setReview([change('remove',name)])}><Icon name="trash"/></button>}
          </div>
        })}
        {(history ? !backups.length : !visible.length) && <p>{history ? tr('暂无可恢复的备份') :
          search ? tr('没有匹配项') : sync ? tr('两台设备均未安装 Skill') : tr('此设备尚未安装 Skill')}</p>}
      </div>
      {!history && visible.some(unavailable) && <p className="skill-note">{tr('含链接、特殊文件、超过 16 MiB 或 2048 个文件的目录无法同步。')}</p>}
    </>}
    {review.length > 0 && ready && <Review edits={review} close={() => setReview([])} apply={() => {
      setReview([]); edit.mutate(review)
    }} />}
    {preview && ready && (compare
      ? <FileComparison kind="skill" client={client} name={preview} machine={machine} source={from} keys={changes[preview] || []} close={() => setPreview('')} />
      : <FilePreview kind="skill" client={client} name={preview} machine={sourceOnly ? from! : machine}
          source={sourceOnly} scope={{group,root}} close={() => setPreview('')} />)}
  </>
}
