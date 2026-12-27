import {SessionHighlights} from './SessionReports'
import {AuxiliarySettings} from './AuxiliaryModel'
import {AgentFiles} from './AgentFiles'
import {LaunchSettings} from './LaunchSettings'
import {groupLabel} from './groupState'
import type {Walk} from './useWalk'
import {CapabilityPanel} from './CapabilityPanel'
import {HostMonitorPanel} from './HostMonitorPanel'
import {PerformancePanel} from './PerformancePanel'
import {herdrSummary} from './agentLabels'
import {useView, type SettingsTab} from './store'
import {tr} from './i18n.ts'
import {
  COMMAND_DEFS, DEFAULT_LEADER_KEY, LEADER_OPTIONS, LEADER_TOKEN, categoryLabel, eventToStroke,
  expandSequence, planShortcuts, type ShortcutEdit, formatCombo, fuzzyScoreText, isModifiedStroke,
  resolveShortcut, type CommandCategory, type CommandId,
} from './commands'
import {shortcutKeys} from './shortcuts'
import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {Modal} from './Search'
import {Icon} from './Icon'
import {readNote, useDesk, type Job} from './desk'
import {Desktop, Library, type ReplaceResult} from './mygo'
import type {AgentController} from './useAgentCards'
import {VaultTools} from './VaultTools'
import {writingChange, writingLimits, type Preferences} from './writingPreferences'
import {agentApi, errorText, native, openFolder, type HerdrInfo, type Status} from './api'
import {tunnelStateLabel, tunnelTone, type MCPTunnelsController} from './useMCPTunnels'
import {format, type GlobalData} from './globalTypes'
import {markdownPath} from './vault'
import {Field} from './Properties'
import {defaultAIProperties, propertyRuleFor, templateFolder} from './queryBuilder'

function Dialog({title, children, submit, label, wide = false, disabled = false}: {
  title: string; children: ReactNode; submit: () => Promise<void> | void; label: string; wide?: boolean; disabled?: boolean
}) {
  const {dismiss} = useDesk(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const close = () => { if (!busy) dismiss() }
  return (
    <Modal title={title} close={close} className={'vault-modal' + (wide ? ' wide' : '')}>
      <form onSubmit={async (e) => {
        e.preventDefault()
        if (busy || disabled) return
        setBusy(true); setError('')
        try { await submit() } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
      }}>
        <div className="modal-head"><h2>{title}</h2><button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button></div>
        <fieldset disabled={busy}>{children}</fieldset>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="plain-button" disabled={busy} onClick={close}>{tr('取消')}</button>
          <button className="primary-button" disabled={busy || disabled}>{busy ? tr('处理中…') : label}</button>
        </div>
      </form>
    </Modal>
  )
}

const settingsTabs = (): {id: SettingsTab; label: string; icon?: string}[] => [
  {id: 'vault', label: tr('知识库'), icon: 'database'},
  {id: 'writing', label: tr('写作与搜索'), icon: 'edit'},
  {id: 'appearance', label: tr('外观'), icon: 'sun'},
  {id: 'shortcuts', label: tr('快捷键'), icon: 'code'},
  {id: 'machines', label: tr('机器与终端'), icon: 'terminal'},
  ...(native ? [{id: 'auxiliary' as const, label: tr('辅助模型'), icon: 'languages'}] : []),
  {id: 'agent', label: tr('Agent')},
]

type SettingsTarget = SettingsTab | 'git' | 'recovery'

function SettingsFinder({open, close, hasVault}: {
  open: (target: SettingsTarget) => void
  close: () => void
  hasVault: boolean
}) {
  const [query, setQuery] = useState('')
  const rows: [SettingsTarget, string, string, string][] = [
    ['vault', tr('知识库'), tr('索引管理'), 'vault index schema 结构 最近打开 性能诊断 帧率 内存 fps performance'],
    ['writing', tr('写作与搜索'), tr('字号、字体、行宽与行高'), 'font 自动保存 附件 搜索 语义 search autosave attachments'],
    ['appearance', tr('外观'), tr('配色与画布'), 'theme dark 浅色 深色 主题 背景 脑图 language 语言'],
    ['shortcuts', tr('快捷键'), tr('命令与 Leader 键'), 'keybindings keyboard 快捷'],
    ['machines', tr('机器与终端'), tr('SSH 与终端'), 'herdr remote 远端 重连 主机 监控'],
    ['agent', tr('启动设置'), tr('工作组、目录与 YOLO'), 'agent codex claude shell 模型 model'],
    ['mcp', 'MCP', tr('Agent'), '服务 连接 下发 配置 server'],
    ['skill', 'Skill', tr('Agent'), '技能 安装 下发 更新 wuwei'],
    ['agent-rules', tr('加载规则'), 'MCP / Skill', 'agent rules'],
  ]
  if (hasVault) {
    rows.unshift(['git', tr('Git 提交与同步'), tr('自动同步与提交范围'), 'push pull merge commit sync 排除 文件 推送 拉取 冲突'])
    rows.splice(2, 0, ['recovery', tr('恢复与检查'), native ? tr('草稿、历史版本与回收站') : tr('历史版本'), 'draft history review 孤立 重复 失效 草稿 知识库检查'])
  }
  if (native) rows.push(['auxiliary', tr('辅助模型'), tr('翻译、润色与摘要'), 'OpenAI API key base url model translate summary'])
  const results = rows.filter(row => query.trim().toLowerCase().split(/\s+/).every(word => row.join(' ').toLowerCase().includes(word)))
  return <Modal title={tr('搜索设置')} close={close} className="settings-finder">
    <div className="flex-row">
      <Icon name="search" />
      <input type="search" autoFocus placeholder={tr('搜索设置')} aria-label={tr('搜索设置')} value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            // 防止同一次 Enter 触发新页面默认按钮（例如 Git 提交）。
            e.preventDefault()
            if (results.length) open(results[0][0])
          }
        }} />
      <button className="icon-button" type="button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </div>
    <div className="settings-matches">
      {results.map(([id, title, detail]) => <button key={id} type="button" onClick={() => open(id)}>
        <span>{title}</span><small>{detail}</small>
      </button>)}
      {!results.length && <p role="status">{tr('没有匹配的设置')}</p>}
    </div>
  </Modal>
}

type SettingsProps = {
  walk: Walk
  tab: SettingsTab
  setTab: (tab: SettingsTab) => void
  agents: Pick<AgentController, 'herdr' | 'providers' | 'config' | 'configError' | 'configLoaded' | 'reloadConfig' | 'refreshHerdr'>
  mcpTunnels?: MCPTunnelsController
  appearance: ReactNode
  vault: VaultProps
}

export function WorkspaceDialogs({moved}: {moved: (from: string, to: string) => void}) {
  const {job} = useDesk()
  return !job ? null : job.action === 'replace' ? <ReplacePanel find={job.path} /> : <FileDialog job={job} moved={moved} />
}

const titles = () => ({create: tr('新建笔记'), mkdir: tr('新建文件夹'), move: tr('重命名或移动笔记'), folder: tr('重命名或移动文件夹'), archive: tr('归档笔记'), trash: tr('移入回收站'), replace: '', save_ai: tr('保存 AI 解释到知识库')})
const todayISO = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-') }

function FileDialog({job, moved}: {job: Job; moved: (from: string, to: string) => void}) {
  const desk = useDesk(), {info, schema, root, nodes} = desk, {path, action, aiSave: ai} = job
  const isCreate = action === 'create' || action === 'save_ai', taskFolder = job.preset?.taskFolder
  const entities = schema.entities || [], declared = new Map((schema.relations ?? []).map((r) => [r.name, r]))
  const relations = [...new Set([...declared.keys(), ...(info.relations || [])])].filter((r) => r && r !== 'links_to')

  const [target, setTarget] = useState(() => ai ? ai.suggestedPath ?? (ai.sourcePath ? tr('{0} - AI解释.md', ai.sourcePath.replace(/\.md$/i, '')) : tr('AI 解释 {0}.md', todayISO())) : job.destination ?? (action === 'archive' ? 'Archive/' + path : path))
  const [rule, setRule] = useState(() => (job.preset?.entity ? entities.findIndex((e) => e.entity === job.preset?.entity) : -1))
  const [linkEnabled, setLinkEnabled] = useState(() => (ai ? !!ai.sourcePath : !!(job.placement?.from && !job.missing && !job.preset?.body)))
  const [sourceNote, setSourceNote] = useState(() => (ai ? ai.sourcePath || '' : job.missing ? '' : job.placement?.from || ''))
  const [relation, setRelation] = useState(() => {
    if (ai) for (const p of ['related_to', 'explains', 'ai_explains']) { const r = declared.get(p); if (r && !r.from && !r.to) return p }
    return ai ? 'links_to' : job.preset?.relation || 'links_to'
  })
  const [custom, setCustom] = useState(ai ? 'ai_explains' : ''), [reverse, setReverse] = useState(ai ? true : !!job.preset?.reverse)
  const [values, setValues] = useState<Record<string, unknown>>(job.preset?.values || {}), [editedProps, setMetaProps] = useState<{key: string; value: string}[]>()
  const [body, setBody] = useState(() => (ai ? (ai.provider ? tr('> 由 Wuwei AI（{0}）生成\n\n', ai.provider) : '') + ai.body.trim() : job.preset?.body ?? ''))
  const [hash, setHash] = useState(''), [error, setError] = useState(''), needsHash = ['move', 'archive', 'trash'].includes(action)

  useEffect(() => {
    if (!needsHash) return
    const ctl = new AbortController()
    readNote(path, ctl.signal).then((n) => { if (!ctl.signal.aborted) setHash(n.content_hash) }).catch((e) => { if (!ctl.signal.aborted) setError(errorText(e)) })
    return () => ctl.abort()
  }, [path, needsHash])

  const entity = entities[rule], source = linkEnabled ? sourceNote.trim() : '', name = (relation || custom).trim().toLowerCase()
  const aiDefaults = ai ? defaultAIProperties(schema, entity?.entity || 'note', target, todayISO(), ai.provider) : []
  const keys = [...new Set([...(entity?.required_keys || []), ...Object.keys(job.preset?.entity === entity?.entity ? job.preset?.values || {} : {})])]
    .filter(k => !(source && reverse && name !== 'links_to' && k.toLowerCase() === name) && k !== entity?.match.frontmatter?.key && !(k === 'tags' && entity?.match.tag_prefix && !job.preset?.values?.tags))
  const metaProps = ai ? (editedProps ?? aiDefaults.filter(({key}) => !keys.includes(key) && key !== entity?.match.frontmatter?.key)) : []
  const fullTarget = (taskFolder || '') + target
  const requiredVal = (k: string) => values[k] ?? propertyRuleFor(schema, k, entity?.entity || 'note', fullTarget)?.default ?? aiDefaults.find((p) => p.key === k)?.value ?? (propertyRuleFor(schema, k, entity?.entity || 'note', fullTarget)?.type === 'boolean' ? false : '')
  const wiki = '[[/' + (reverse ? source : !target.trim() || target.endsWith('/') ? tr('新笔记.md') : markdownPath(target.trim())) + ']]'
  const title = ai?.title || job.preset?.title || (!ai && source ? tr('关联新笔记') : titles()[action])

  async function submit() {
    const dest = (taskFolder || '') + target.trim()
    if (taskFolder && /[/\\]/.test(target)) throw Error(tr('任务名称不能包含路径分隔符'))
    if (action !== 'trash' && (!dest || dest.endsWith('/'))) throw Error(tr('请输入有效的路径或名称'))
    if (isCreate) {
      const properties: Record<string, string> = {}
      for (const item of metaProps) {
        const k = item.key.trim(), v = item.value.trim()
        if (k && v && !(source && reverse && name !== 'links_to' && k.toLowerCase() === name) && !(entity?.match.frontmatter?.key && k === entity.match.frontmatter.key)) properties[k] = v
      }
      for (const k of keys) { const v = requiredVal(k); if (String(v) === '') throw Error(tr('请填写 {0}', k)); properties[k] = String(v) }
      if (ai && linkEnabled && !source) throw Error(tr('请选择关联目标笔记'))
      if (source && !/^[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u.test(name)) throw Error(tr('关系名可用文字、数字、下划线和连字符'))
      const createdPath = await desk.create(
        {path: markdownPath(dest), entity: entity?.entity, properties, ...(ai || job.preset?.body ? {body} : {}), ...(source && {source, relation: name, reverse})},
        ai ? (source ? {from: source, reverse} : {}) : {...job.placement, reverse}
      )
      ai?.onSaved?.(createdPath)
    } else if (action === 'mkdir') await Library.createFolder(root, dest)
    else {
      const req = {path, expected_hash: hash, destination: markdownPath(dest)}
      let next = ''
      if (action === 'folder') next = (await Library.renameFolder(root, path, dest)).path
      if (action === 'move') next = (await Library.moveNote(root, req)).path
      if (action === 'archive') next = (await Library.archiveNote(root, req)).path
      if (action === 'trash') await Library.trashNote(root, path, hash)
      moved(path, next)
    }
    desk.dismiss(); if (!isCreate) desk.refresh()
  }

  return (
    <Dialog title={title} wide={!!ai} disabled={needsHash && !hash} submit={submit}
      label={action === 'trash' ? title : isCreate ? tr('创建并打开') : action === 'mkdir' ? tr('创建') : action === 'archive' ? tr('归档') : tr('确认移动')}>
      {isCreate && !taskFolder && entities.length > 0 && (
        <label>{tr('实体类型')}
          <select value={rule} onChange={(e) => {
            const next = Number(e.target.value), folder = templateFolder(entities[next]?.match.path)
            if (folder && !job.missing && !target.startsWith(folder)) setTarget(folder + target.split('/').pop())
            setRule(next); setValues({})
          }}>
            <option value={-1}>{tr('普通笔记')}</option>
            {entities.map((e, i) => <option key={i} value={i}>{e.entity}{e.description ? ' · ' + e.description : e.match.path ? ' · ' + e.match.path : ''}</option>)}
          </select>
        </label>
      )}
      {(needsHash || action === 'folder') && <p className="index-root">{path}</p>}
      {action !== 'trash' && (
        <label>{taskFolder ? tr('任务名称') : ai ? tr('笔记路径') : action === 'create' ? tr('标题或库内路径') : tr('库内路径')}
          <input readOnly={job.missing} autoFocus required value={target} placeholder={taskFolder ? tr('输入任务名称') : tr('文件夹/名称')} onChange={(e) => setTarget(e.target.value)} />
        </label>
      )}
      {taskFolder && <p className="index-root">{tr('所属项目 · {0}', source)}<br />{tr('保存到 · {0}', taskFolder)}</p>}
      {ai && <label className="ai-save-check"><input type="checkbox" checked={linkEnabled} onChange={(e) => setLinkEnabled(e.target.checked)} /><span>{tr('与知识库笔记建立关联（写入图谱关系）')}</span></label>}
      {isCreate && linkEnabled && !taskFolder && (
        <>
          {ai ? (
            <label>{tr('关联目标笔记')}
              <input list="wuwei-ai-save-notes" required value={sourceNote} placeholder={tr('选择或输入库内笔记路径')} onChange={(e) => setSourceNote(e.target.value)} />
              <datalist id="wuwei-ai-save-notes">{nodes.map((n) => <option key={n.path} value={n.path}>{n.title}</option>)}</datalist>
            </label>
          ) : <p className="index-root">{tr('源笔记 · {0}', source)}</p>}
          <div className={ai ? 'settings-grid two' : undefined}>
            <label>{tr('关联方式')}
              <select value={relation} onChange={(e) => {
                const next = e.target.value; setRelation(next)
                if (declared.get(next)?.is_hierarchy || (next && next === schema.supersession_relation)) setReverse(true)
              }}>
                <option value="links_to">{tr('正文双链 · links_to')}</option>
                {relations.map((r) => <option key={r} value={r}>{r}{declared.get(r)?.description ? ' · ' + declared.get(r)!.description : ''}</option>)}
                <option value="">{tr('自定义关系')}</option>
              </select>
            </label>
            <label>{tr('方向')}
              <select value={reverse ? 'reverse' : 'forward'} onChange={(e) => setReverse(e.target.value === 'reverse')}>
                <option value="forward">{ai ? tr('源笔记 → AI 笔记') : tr('源笔记 → 新笔记')}</option>
                <option value="reverse">{ai ? tr('AI 笔记 → 源笔记（不改原笔记）') : tr('新笔记 → 源笔记')}</option>
              </select>
            </label>
          </div>
          {!relation && <label>{tr('关系名称')}<input required value={custom} placeholder={ai ? tr('例如 ai_explains') : tr('例如 depends_on')} onChange={(e) => setCustom(e.target.value)} /></label>}
          {name && source && (
            <p className="link-preview">
              {reverse ? (ai ? tr('AI 笔记') : tr('新笔记')) : tr('源笔记')}{name === 'links_to' ? tr('正文末尾') : reverse ? tr('属性') : tr('行内关系')}
              <code>{name === 'links_to' ? wiki : reverse ? name + ': ' + JSON.stringify(wiki) : name + ':: ' + wiki}</code>
            </p>
          )}
        </>
      )}
      {action === 'trash' && <p>{tr('文件将移入库内的 .trash/，可从知识库设置恢复。其他笔记的链接将保留。')}</p>}
      {action === 'archive' && <p>{tr('归档会保留笔记原文，不重写其他笔记的链接。')}</p>}
      {(action === 'move' || action === 'folder') && <p>{tr('同时更新指向此位置的双链、关系属性和相对链接。')}</p>}
      {!taskFolder && entity?.description && <p>{entity.description}</p>}
      {entity?.protected_blocks && <p>{tr('自动插入受保护区块 · {0}', Object.keys(entity.protected_blocks).join('、'))}</p>}
      {keys.map((k) => (
        <div key={rule + ':' + k} className="required-field">
          {taskFolder && k === 'status' ? tr('任务状态') : k} *
          <Field name={k} entity={entity?.entity} notePath={fullTarget} required value={requiredVal(k)} change={(v) => setValues({...values, [k]: v})} />
        </div>
      ))}
      {job.preset?.body && <label>{tr('笔记正文（可微调后再写入）')}<textarea className="ai-save-body" rows={5} value={body} onChange={e => setBody(e.target.value)} /></label>}
      {ai && (
        <>
          <div className="ai-save-props">
            <div className="ai-save-props-head"><span>{tr('笔记属性（Frontmatter）')}</span><button type="button" className="text-button" onClick={() => setMetaProps([...metaProps, {key: '', value: ''}])}>{tr('＋ 添加属性')}</button></div>
            {metaProps.map((item, idx) => (
              <div className="ai-save-prop-row" key={idx}>
                <input aria-label={tr('属性名')} placeholder={tr('属性名')} value={item.key} onChange={(e) => setMetaProps(metaProps.map((p, i) => (i === idx ? {...p, key: e.target.value} : p)))} />
                <input aria-label={tr('属性值')} placeholder={tr('属性值')} value={item.value} onChange={(e) => setMetaProps(metaProps.map((p, i) => (i === idx ? {...p, value: e.target.value} : p)))} />
                <button type="button" className="icon-button" aria-label={tr('删除属性')} onClick={() => setMetaProps(metaProps.filter((_, i) => i !== idx))}><Icon name="close" /></button>
              </div>
            ))}
          </div>
          {ai.summaryGroup && <SessionHighlights root={root} group={ai.summaryGroup} append={value => setBody(prev => prev.trimEnd() + '\n\n' + value)} />}
          <label>{tr('笔记正文（可微调后再写入）')}<textarea className="ai-save-body" rows={8} value={body} onChange={(e) => setBody(e.target.value)} /></label>
        </>
      )}
      {error && <p className="inline-error">{error}</p>}
    </Dialog>
  )
}

function ReplacePanel({find}: {find: string}) {
  const {root, refresh, dismiss, setIssue} = useDesk()
  const [term, setTerm] = useState(find), [replacement, setReplacement] = useState(''), [preview, setPreview] = useState<ReplaceResult>()
  return (
    <Dialog wide title={tr('全库查找替换')} disabled={!term || term === replacement || preview?.matches.length === 0}
      label={preview ? tr('替换 {0} 篇笔记', preview.matches.length) : tr('预览匹配')}
      submit={async () => {
        const res = await Library.replace(root, term, replacement, preview?.token || '').catch((e) => { setPreview(undefined); throw e })
        if (!preview) return setPreview(res)
        refresh(); dismiss(); setIssue(tr('已替换 {0} 篇笔记', res.matches.length))
      }}>
      <label>{tr('查找')}<input autoFocus required value={term} onChange={(e) => { setTerm(e.target.value); setPreview(undefined) }} /></label>
      <label>{tr('替换为')}<input value={replacement} onChange={(e) => { setReplacement(e.target.value); setPreview(undefined) }} /></label>
      <p>{tr('区分大小写，按字面匹配所有 Markdown 原文，包括属性和代码。替换后无法用编辑器撤销。')}</p>
      {preview && <div className="matches">{preview.matches.length ? preview.matches.map((m) => <div key={m.path}><strong>{tr('{0} · {1} 处', m.path, m.count)}</strong><p>{m.snippet}</p></div>) : tr('没有匹配')}</div>}
    </Dialog>
  )
}

function WritingInput({field, label}: {field: keyof Preferences; label: string}) {
  const {prefs, savePrefs} = useDesk()
  const [draft, setDraft] = useState(String(prefs[field]))
  const pending = useRef<{timer: number; save: () => void} | null>(null)
  const flush = useCallback(() => {
    if (!pending.current) return
    clearTimeout(pending.current.timer)
    pending.current.save()
    pending.current = null
  }, [])
  useEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
  }, [flush])

  function edit(value: string, composing: boolean) {
    setDraft(value)
    clearTimeout(pending.current?.timer)
    const change = writingChange(field, value)
    pending.current = change && !composing ? {timer: window.setTimeout(flush, 350), save: () => savePrefs(change)} : null
  }
  const limits = field === 'folder' || field === 'family' ? undefined : writingLimits[field]
  const invalid = !writingChange(field, draft)
  return <label>{label}
    <input required={field !== 'family'} type={limits ? 'number' : 'text'} min={limits?.[0]} max={limits?.[1]} value={draft}
      aria-invalid={invalid} onChange={e => edit(e.target.value, (e.nativeEvent as InputEvent).isComposing)}
      onCompositionEnd={e => edit(e.currentTarget.value, false)} onBlur={flush}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) flush() }} />
    {invalid && <small role="alert">{limits ? tr('请输入 {0} 到 {1} 之间的整数', ...limits) : field === 'family' ? tr('请输入系统字体名称') : tr('请使用有效的库内附件目录')}</small>}
  </label>
}

export function SettingsPanel({walk, tab, setTab, agents, mcpTunnels, appearance, vault}: SettingsProps) {
  const desk = useDesk()
  const [finding, setFinding] = useState(false)
  const tabs = settingsTabs()
  const active = tab === 'mcp' || tab === 'skill' || tab === 'agent-rules' ? 'agent' : tab
  const [ruleKind, setRuleKind] = useState<'mcp' | 'skill'>('mcp')
  const files = tab === 'mcp' || tab === 'skill'
  const {groups, group} = walk
  const bgeHint = tr('下载 tokenizer.json 和 onnx/model.onnx，选择模型目录后，在「索引管理」中建立向量。')
  const machineHint = tr('安装并启动 Herdr（hc）后，可管理本机和远端 SSH 终端。')
  const {reloadConfig} = agents
  const [model, setModel] = useState(''), [message, setMessage] = useState('')
  const [herdrInfo, setHerdrInfo] = useState<HerdrInfo | null>(null)
  const [herdrError, setHerdrError] = useState('')
  const [mTarget, setMTarget] = useState(''), [mName, setMName] = useState(''), [mVia, setMVia] = useState(''), [mBusy, setMBusy] = useState(false)

  useEffect(() => { setMessage('') }, [tab])

  const refreshHerdrSettings = async () => {
    const hd = await agentApi.herdr(desk.root || '')
    setHerdrInfo(hd); setHerdrError('')
    await Promise.all([reloadConfig(), agents.refreshHerdr(), mcpTunnels?.refresh()])
  }

  useEffect(() => {
    if (!native || tab !== 'writing') return
    Desktop.preferences().then(p => setModel(p.model || '')).catch((e) => setMessage(errorText(e)))
  }, [tab])

  useEffect(() => {
    if (tab !== 'machines') return
    let alive = true
    void agentApi.herdr(desk.root || '').then(hd => { if (alive) setHerdrInfo(hd) })
      .catch(e => { if (alive) setHerdrError(tr('读取 Herdr 设置失败 · {0}', errorText(e))) })
    void reloadConfig()
    return () => { alive = false }
  }, [desk.root, reloadConfig, tab])

  return (
    <aside id="settings-panel" className="settings-sidebar" aria-label={tr('设置')}>
      <div className="settings-form" onKeyDown={e => { if (finding) e.stopPropagation() }}>
        <div key={files ? 'agent-files' : tab} className="settings-body" data-files={files || undefined}>
          {tab === 'vault' && <VaultSettings {...vault} />}
          {tab === 'appearance' && appearance}
          {native && tab === 'auxiliary' && <AuxiliarySettings key={desk.root} root={desk.root} />}
          {tab === 'shortcuts' && <ShortcutsSettings />}
          {tab === 'writing' && (
            <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('写作与搜索')}>
              <section className="settings-section">
                <h3>{tr('写作与阅读')}</h3>
                <WritingInput field="folder" label={tr('附件目录')} />
                <WritingInput field="family" label={tr('正文字体 · 留空使用默认字体')} />
                <div className="settings-grid two">
                  <WritingInput field="leading" label={tr('行高 · %')} />
                  <WritingInput field="font" label={tr('字号 · px')} />
                  <WritingInput field="width" label={tr('行宽 · px')} />
                  <WritingInput field="delay" label={tr('自动保存 · ms')} />
                </div>
              </section>
              {native && (
                <section className="settings-section">
                  <h3>{tr('本地语义搜索')}</h3>
                  <div className="flex-row">
                    <button className="plain-button" type="button" title={[model || tr('使用默认模型目录'), bgeHint].join('\n')}
                      onClick={async () => { try { const p = await Desktop.chooseModel(); if (p) setModel(p) } catch (e) { setMessage(errorText(e)) } }}>{tr('选择模型目录')}</button>
                    <a href="https://huggingface.co/BAAI/bge-small-zh-v1.5/tree/main" target="_blank" rel="noopener noreferrer"
                      title={bgeHint} aria-description={bgeHint}>{tr('BGE 中文模型')}</a>
                  </div>
                </section>
              )}
            </div>
          )}

          {tab === 'machines' && (
            <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('机器与终端')}>
              <HostMonitorPanel root={desk.root || ''} />
              <section className="settings-section">
                <h3 title={machineHint}>{native ? tr('远端机器与 Herdr 终端') : tr('服务端与客户端')}</h3>
                {!herdrInfo ? <p role="status">{herdrError || tr('正在读取状态…')}</p> : (
                  <div className="agent-provider-note" title={machineHint} data-ok={herdrInfo.available}>
                    <Icon name="terminal" />
                    <span>{herdrSummary(herdrInfo)}</span>
                  </div>
                )}
                {herdrInfo?.available && (
                  <div className="settings-machines">
                    <div className="settings-machine-list">
                      {(herdrInfo.machines || []).map((m) => {
                        const tunnel = !m.local ? mcpTunnels?.snapshot?.tunnels?.find((t) => t.name === m.name) : undefined
                        const tTone = tunnel ? tunnelTone(tunnel) : undefined
                        return (
                        <div className="settings-machine-row" key={m.local ? '__local__' : m.name}>
                          <div className="settings-machine-info">
                            <strong>{m.local ? (native ? tr('本机 · {0}', m.name) : tr('服务端 · {0}', m.name)) : m.name}</strong>
                            <small>{[m.host && m.host !== m.name ? m.host : '', m.target, m.state || 'connected', m.version && 'hc ' + m.version].filter(Boolean).join(' · ')}</small>
                            {m.local && !native && (
                              <small className="settings-machine-mcp" data-tone="ok">
                                <i className="mcp-dot" data-tone="ok" aria-hidden="true" />
                                <span>{tr('单写者 · MCP 源节点')}</span>
                              </small>
                            )}
                            {tunnel && (
                              <small className="settings-machine-mcp" data-tone={tTone}
                                title={(!tunnel.enabled || tunnel.state === 'disabled')
                                  ? tr('未启用反向 SSH MCP 隧道；若客户端已直连远端 HTTPS /mcp，无需开启。')
                                  : tunnel.error || undefined}>
                                <i className="mcp-dot" data-tone={tTone} aria-hidden="true" />
                                <span>{(!tunnel.enabled || tunnel.state === 'disabled')
                                  ? tr('SSH 隧道未启用')
                                  : `${tr('SSH 隧道')} :${tunnel.remote_port || 4318} · ${tunnelStateLabel(tunnel)}${tunnel.error ? ' · ' + tunnel.error : ''}`}</span>
                              </small>
                            )}
                          </div>
                          {!m.local && (
                            <div className="settings-machine-ops">
                              <button type="button" className="plain-button" disabled={mBusy} onClick={async () => {
                                setMBusy(true); setMessage('')
                                try { await agentApi.connectHerdrMachine(m.name); await refreshHerdrSettings(); setMessage(tr('已重新连接 {0}', m.name)) }
                                catch (e) { setMessage(errorText(e)) }
                                finally { setMBusy(false) }
                              }}>{tr('重连')}</button>
                              <button type="button" className="plain-button" disabled={mBusy} onClick={async () => {
                                setMBusy(true); setMessage('')
                                try { await agentApi.removeHerdrMachine(m.name); await refreshHerdrSettings(); setMessage(tr('已移除 {0}', m.name)) }
                                catch (e) { setMessage(errorText(e)) }
                                finally { setMBusy(false) }
                              }}>{tr('移除')}</button>
                            </div>
                          )}
                        </div>
                      )})}
                    </div>
                    <div className="settings-grid two">
                      <label>{tr('SSH 目标')}<input title={tr('如 workspace 或 user@10.0.0.7')} value={mTarget} onChange={(e) => setMTarget(e.target.value)} /></label>
                      <label>{tr('显示名称（可选）')}<input title={tr('留空默认主机名')} value={mName} onChange={(e) => setMName(e.target.value)} /></label>
                    </div>
                    <div className="flex-row">
                      <input aria-label={tr('自定义连接命令')} placeholder={tr('自定义连接命令')} title={tr('--via 自定义连接命令（可选，如 wsl.exe -d Ubuntu -e sh -c）')} value={mVia} onChange={(e) => setMVia(e.target.value)} />
                      <button type="button" className="plain-button" disabled={mBusy || (!mTarget.trim() && !mVia.trim())} onClick={async () => {
                        setMBusy(true); setMessage('')
                        try {
                          const added = await agentApi.addHerdrMachine({target: mTarget.trim() || undefined, name: mName.trim() || undefined, via: mVia.trim() || undefined})
                          setMTarget(''); setMName(''); setMVia('')
                          await refreshHerdrSettings()
                          setMessage(tr('已接入机器 {0}', added.name))
                        } catch (e) { setMessage(errorText(e)) }
                        finally { setMBusy(false) }
                      }}>{tr('添加机器')}</button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {active === 'agent' && (
            <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('Agent')}>
              <div className="agent-settings-nav" role="group" aria-label={tr('Agent')}>
                {(['agent', 'mcp', 'skill', 'agent-rules'] as const).map(id =>
                  <button type="button" key={id} aria-pressed={tab === id} onClick={() => {
                    if (id === 'agent-rules' && (tab === 'skill' || tab === 'mcp')) setRuleKind(tab)
                    setTab(id)
                  }}>
                    {id === 'agent' ? tr('启动设置') : id === 'mcp' ? 'MCP' : id === 'skill' ? 'Skill' : tr('加载规则')}
                  </button>)}
              </div>
              {tab === 'agent' && <section className="settings-section">
                {walk.root && <h3>{tr('工作组 · {0}', groupLabel(group))}</h3>}
                <LaunchSettings key={group.id} walk={walk} agents={agents} />
              </section>}
              {files && (native || tab === 'mcp') && <AgentFiles kind={tab} group={group} snapshot={mcpTunnels?.snapshot}
                root={desk.root || ''} openVault={() => setTab('vault')} />}
              {tab === 'agent-rules' && <>
                <div className="agent-machine-switch" role="group" aria-label={tr('加载规则')}>
                  {(['mcp','skill'] as const).map(k => <button type="button" key={k} aria-pressed={ruleKind === k}
                    onClick={() => setRuleKind(k)}>{k === 'mcp' ? 'MCP' : 'Skill'}</button>)}
                </div>
                <CapabilityPanel key={ruleKind} kind={ruleKind} root={desk.root || ''} groups={groups} />
              </>}
              {!native && tab === 'skill' && <CapabilityPanel kind="skill" root={desk.root || ''} groups={groups} />}
            </div>
          )}
        </div>
        {tab === 'vault' && vault.error && <p className="inline-error" role="alert">{vault.error}</p>}
        {message && <div className="settings-status" role="status">{message}</div>}
        {finding && <SettingsFinder close={() => setFinding(false)} hasVault={!!desk.root} open={id => {
          setFinding(false)
          if (id === 'git') return vault.openGit()
          setTab(id === 'recovery' ? 'vault' : id)
          requestAnimationFrame(() => {
            const body = document.querySelector('#settings-panel .settings-body')
            if (id === 'recovery') body?.querySelector('.vault-tools')?.scrollIntoView({block:'start'})
            else body?.scrollTo(0, 0)
          })
        }} />}
        <div className="settings-footer">
          <button type="button" className="icon-button" title={tr('搜索设置')} aria-label={tr('搜索设置')}
            onClick={() => setFinding(true)}><Icon name="search" /></button>
          <div className="settings-tabs" role="tablist" aria-label={tr('设置分组')}
            onKeyDown={e => {
              const index = tabs.findIndex(item => item.id === active)
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
                : e.key === 'ArrowRight' ? (index + 1) % tabs.length
                : e.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1
              if (next < 0) return
              e.preventDefault()
              setTab(tabs[next].id)
              e.currentTarget.querySelectorAll('button')[next].focus()
            }}>
            {tabs.map(item => (
              <button key={item.id} type="button" role="tab" aria-selected={active === item.id}
                className="settings-tab" title={item.label} aria-label={item.label}
                aria-controls="settings-content" tabIndex={active === item.id ? 0 : -1} onClick={() => setTab(item.id)}>
                {item.icon ? <><Icon name={item.icon} /><span>{item.label}</span></> : item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </aside>
  )
}

type VaultControlProps = {
  choose: (open: (signal: AbortSignal) => Promise<string>, removing?: string) => void
  busy: boolean
  recent: string[]
  removeRecent: (path: string) => void
}

type VaultProps = IndexProps & VaultControlProps & {
  error: string
  openGit: () => void
  openSchema: () => void
  openHelp: () => void
}

export function VaultControls({root, recent, removeRecent, busy, choose}: VaultControlProps & {root: string}) {
  const [path, setPath] = useState(root)
  const [name, setName] = useState('')
  const folderName = (r: string) => r.split(/[\\/]/).at(-1) || r
  return (
    <fieldset className="vault-controls" disabled={busy} aria-busy={busy}>
      {native ? <>
        <div className="flex-row">
          <button type="button" className="plain-button" onClick={() => choose(() => Desktop.chooseFolder())}>{tr('打开 Markdown 或 Obsidian 文件夹…')}</button>
          <button type="button" className="text-button" onClick={() => choose(() => Desktop.tryDemo())}>{tr('体验 CS329Z 示例库')}</button>
        </div>
        <form className="vault-create" onSubmit={e => {
          e.preventDefault()
          if (name.trim()) choose(() => Desktop.createVault(name.trim(), 'blank'))
        }}>
          <h3>{tr('新建知识库')}</h3>
          <div className="flex-row">
            <input required aria-label={tr('知识库名称')} placeholder={tr('知识库名称')} value={name} onChange={e => setName(e.target.value)} />
            <button className="primary-button" disabled={!name.trim()}>{tr('选择位置并创建…')}</button>
          </div>
        </form>
        {recent.length > 0 && <section>
          <h3>{tr('最近打开')}</h3>
          <div className="vault-recent">
            {recent.map(r => (
              <div key={r} className="vault-recent-row">
                <button type="button" className="vault-recent-open" title={r} aria-description={r} aria-current={r === root}
                  onClick={() => choose(() => Desktop.openRecent(r))}>
                  <span>{recent.some(other => other !== r && folderName(other) === folderName(r)) ? <code>{r}</code> : folderName(r)}</span>
                  {r === root && <Icon name="check" />}
                </button>
                <button type="button" className="icon-button vault-recent-remove" title={tr('从列表移除（不删除本地文件）')}
                  aria-label={tr('从最近打开移除 {0}', folderName(r))} aria-description={r} onClick={() => removeRecent(r)}>
                  <Icon name="close" />
                </button>
              </div>
            ))}
          </div>
        </section>}
      </> : (
        <form className="vault-open" onSubmit={e => {
          e.preventDefault()
          if (path.trim()) choose(signal => openFolder(path.trim(), signal))
        }}>
          <label>{tr('Markdown 或 Obsidian 文件夹路径')}
            <input required spellCheck={false} title={path || tr('输入本机文件夹的绝对路径')} placeholder={tr('输入本机文件夹的绝对路径')}
              value={path} onChange={e => setPath(e.target.value)} />
          </label>
          <button className="primary-button" disabled={!path.trim()}>{busy ? tr('正在打开…') : tr('打开并索引')}</button>
        </form>
      )}
    </fieldset>
  )
}

interface IndexProps {
  status: Status | null; data: GlobalData; submitting: boolean; indexBusy: boolean; issue?: string; submit: (action: 'reindex' | 'vectors') => void
}

function IndexControls({status, data, submitting, indexBusy, issue, submit}: IndexProps) {
  const vectors = status?.vectors
  return (
    <>
      <div className="index-row">
        <div><h3>{tr('笔记与链接')}</h3><p>{status?.indexing ? tr('正在更新索引…') : tr('{0} 篇笔记 · {1} 条链接', format(data.nodes.length), format(data.edges.length))}</p></div>
        <button type="button" className="plain-button" disabled={!status?.root || submitting || indexBusy} onClick={() => submit('reindex')}><Icon name="refresh" />{tr('刷新索引')}</button>
      </div>
      <div className="index-row">
        <div><h3>{tr('语义搜索')}</h3><p>{!vectors ? tr('正在读取状态…') : !vectors.enabled ? tr('尚未配置向量模型') : vectors.busy ? tr('正在建立向量索引…') : !vectors.indexed ? tr('模型已配置，尚未建立向量索引') : tr('{0} / {1} 已索引', format(vectors.indexed), format(vectors.total))}</p></div>
        <button type="button" className="plain-button" disabled={!vectors?.enabled || submitting || indexBusy} onClick={() => submit('vectors')}>{vectors?.indexed ? tr('更新向量') : tr('建立向量')}</button>
      </div>
      {issue && <p className="inline-error" role="alert">{issue}</p>}
    </>
  )
}

function VaultSettings({openGit, openSchema, openHelp, choose, busy, recent, removeRecent, ...index}: VaultProps) {
  const root = index.status?.root || ''
  return (
    <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('知识库')}>
      <VaultControls root={root} recent={recent} removeRecent={removeRecent} choose={choose} busy={busy} />
      {root && <section>
        <h3 title={root}>{tr('索引管理')}</h3>
        <IndexControls {...index} />
      </section>}
      {root && <PerformancePanel />}
      {root && <VaultTools key={root} />}
      {!root && index.issue && <p className="inline-error" role="alert">{index.issue}</p>}
      <section className="vault-links">
        {root && <button type="button" onClick={openGit}>{tr('Git 提交与同步')}<Icon name="right" /></button>}
        <button type="button" disabled={!index.status?.root} onClick={openSchema}>{tr('知识库结构（Schema）')}<Icon name="right" /></button>
        <button type="button" onClick={openHelp}>{tr('操作指南')}<kbd>?</kbd></button>
      </section>
    </div>
  )
}

export function IndexModal({close, ...index}: IndexProps & {close: () => void}) {
  return (
    <Modal title={tr('索引管理')} close={close}>
      <div className="modal-head"><h2>{tr('索引管理')}</h2><button autoFocus className="icon-button" aria-label={tr('关闭索引管理')} onClick={close}><Icon name="close" /></button></div>
      {index.status?.root && <p className="index-root">{index.status.root}</p>}
      <IndexControls {...index} />
    </Modal>
  )
}

const CATEGORY_ORDER: readonly CommandCategory[] = ['ui', 'canvas', 'workspace', 'workflow', 'settings']

function ShortcutsSettings() {
  const leaderKey = useView(s => s.leaderKey)
  const keybindings = useView(s => s.keybindings)
  const applyShortcuts = useView(s => s.applyShortcuts)
  const previous = useView(s => s.previousShortcuts)
  const [query, setQuery] = useState('')
  const [showDescriptions, setShowDescriptions] = useState(false)
  const [recording, setRecording] = useState<CommandId | null>(null)
  const [draft, setDraft] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  const hasCustom = leaderKey !== DEFAULT_LEADER_KEY || Object.keys(keybindings).length > 0

  const [pending, setPending] = useState<(ReturnType<typeof planShortcuts> & {label: string})>()
  const change = useCallback((edit: ShortcutEdit) => {
    setRecording(null)
    setDraft([])
    const plan = planShortcuts({keybindings, leaderKey}, edit)
    const seq = 'id' in edit ? resolveShortcut(edit.id, plan.settings.keybindings) : ''
    const label = 'id' in edit
      ? COMMAND_DEFS.find(d => d.id === edit.id)!.title() + ' · ' + (formatCombo(seq, leaderKey) || tr('未设置'))
      : tr('Leader 键') + ' · ' + LEADER_OPTIONS.find(o => o.id === edit.leader)!.label
    if (plan.conflicts.length) {
      setPending({...plan, label})
      return
    }
    applyShortcuts(plan.settings)
    setNotice('leader' in edit ? label : seq ? tr('已绑定 {0}', formatCombo(seq, leaderKey)) : tr('已清空快捷键'))
  }, [applyShortcuts, keybindings, leaderKey])
  const commitSequence = useCallback((id: CommandId, strokes: string[]) => {
    change({id, sequence: strokes.join(' ')})
  }, [change])

  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setRecording(null)
        setDraft([])
        return
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (draft.length > 0) commitSequence(recording, draft)
        return
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (draft.length > 0) setDraft(prev => prev.slice(0, -1))
        else commitSequence(recording, [])
        return
      }
      const rawStroke = eventToStroke(e)
      if (!rawStroke) return
      const stroke = draft.length === 0 && rawStroke === leaderKey ? LEADER_TOKEN : rawStroke
      if (draft.length === 0 && isModifiedStroke(stroke)) {
        commitSequence(recording, [stroke])
        return
      }
      const next = [...draft, stroke]
      if (next.length >= 3) {
        commitSequence(recording, next)
      } else {
        setDraft(next)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, draft, leaderKey, commitSequence])

  const grouped = useMemo(() => {
    const q = query.trim()
    return CATEGORY_ORDER.map(cat => {
      const items = COMMAND_DEFS.filter(def => {
        if (def.category !== cat) return false
        if (!q) return true
        const current = formatCombo(resolveShortcut(def.id, keybindings), leaderKey)
        return [def.title(), def.description?.() || '', current, def.id, ...def.keywords]
          .some(field => fuzzyScoreText(field, q) !== null)
      })
      return {category: cat, items}
    }).filter(g => g.items.length > 0)
  }, [query, keybindings, leaderKey])

  if (pending) return (
    <div id="settings-content" className="settings-pane kb-pane" role="tabpanel" aria-label={tr('快捷键')}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          setPending(undefined)
        }
      }}>
      <header className="kb-tools">
        <h3>{pending.label}</h3>
        <p role="alert">{tr('应用后，以下 {0} 个命令将失去快捷键。', pending.conflicts.length)}</p>
        <div className="flex-row">
          <button type="button" autoFocus className="plain-button" onClick={() => setPending(undefined)}>{tr('取消')}</button>
          <button type="button" className="primary-button" onClick={() => {
            applyShortcuts(pending.settings)
            setNotice(tr('已解除 {0} 个冲突绑定', pending.conflicts.length))
            setPending(undefined)
          }}>{tr('替换冲突绑定')}</button>
        </div>
      </header>
      <div className="kb-results">
        {COMMAND_DEFS.filter(d => pending.conflicts.includes(d.id)).map(d =>
          <div className="kb-row" key={d.id}>
            <strong>{d.title()}</strong>
            <kbd>{formatCombo(resolveShortcut(d.id, keybindings), leaderKey)}</kbd>
          </div>)}
      </div>
    </div>
  )

  return (
    <div id="settings-content" className="settings-pane kb-pane" role="tabpanel" aria-label={tr('快捷键')}>
      <header className="kb-tools">
        <div className="kb-head">
          <h3>{tr('命令与快捷键')}</h3>
          <div className="flex-row">
            {previous && <button type="button" className="text-button" onClick={() => {
              applyShortcuts(previous, true)
              setNotice(tr('已撤销上次修改'))
            }}>{tr('撤销')}</button>}
            {hasCustom && (
              <button type="button" className="text-button" onClick={() => {
                applyShortcuts({leaderKey: DEFAULT_LEADER_KEY, keybindings: {}})
                setNotice(tr('已恢复全部默认快捷键'))
              }}>{tr('恢复全部默认')}</button>
            )}
          </div>
        </div>
        <div className="kb-leader-row" role="group" aria-label={tr('Leader 引导键')}>
          <span>{tr('Leader 键')}</span>
          <div className="kb-leader-pills">
            {LEADER_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                title={opt.label}
                aria-label={opt.label}
                aria-pressed={leaderKey === opt.id}
                onClick={() => { if (opt.id !== leaderKey) change({leader: opt.id}) }}
              >
                {opt.short}
              </button>
            ))}
          </div>
        </div>
        <div className="kb-search">
          <input
            type="search"
            aria-label={tr('筛选命令')}
            placeholder={tr('搜索命令或快捷键…')}
            value={query}
            onChange={e => { setQuery(e.target.value); setNotice('') }}
          />
          <label>
            <input type="checkbox" checked={showDescriptions} onChange={e => setShowDescriptions(e.target.checked)} />
            {tr('显示说明')}
          </label>
        </div>
        <div className="kb-hint" role="status" data-active={!!notice || !!recording}>
          {recording
            ? tr('录制 1–3 键，Enter 保存，Backspace 回退或清空，Esc 取消')
            : notice || tr('点击命令右侧的按键即可修改快捷键。')}
        </div>
      </header>

      <div className="kb-results" key={query.trim()}>
        {grouped.length === 0 && <p className="kb-empty" role="status">{tr('没有匹配的命令。')}</p>}
        {grouped.map(({category, items}) => (
          <details className="kb-group" key={category} open>
            <summary>
              <Icon name="right" />
              {categoryLabel(category)}
              <span>{items.length}</span>
            </summary>
            <div className="kb-list">
              {items.map(def => {
                const seq = resolveShortcut(def.id, keybindings)
                const formatted = formatCombo(seq, leaderKey)
                const isCustom = Object.prototype.hasOwnProperty.call(keybindings, def.id)
                const isRec = recording === def.id
                const draftText = isRec && draft.length > 0 ? formatCombo(draft.join(' '), leaderKey) : ''
                const shortcut = isRec ? draftText : formatted
                return (
                  <div className="kb-row" key={def.id} data-recording={isRec || undefined}>
                    <strong title={showDescriptions ? undefined : def.description?.()}>{def.title()}</strong>
                    <div className="kb-actions" onBlur={e => {
                      if (isRec && !e.currentTarget.contains(e.relatedTarget)) {
                        setRecording(null)
                        setDraft([])
                      }
                    }}>
                      <button
                        type="button"
                        className="kb-bind-btn"
                        data-recording={isRec || undefined}
                        aria-pressed={isRec}
                        aria-label={tr('修改「{0}」的快捷键，当前为 {1}', def.title(), draftText || formatted || tr('未设置'))}
                        onClick={() => {
                          setNotice('')
                          if (isRec) { setRecording(null); setDraft([]) }
                          else { setRecording(def.id); setDraft([]) }
                        }}
                        title={isRec ? tr('按 1–3 键序列，Enter 确认，Esc 取消') : tr('点击重新录制快捷键')}
                      >
                        {shortcut ? (
                          <kbd>
                            {shortcut.split(/(?<=\+)/).map((part, index) => <span key={index}>{index > 0 && <wbr />}{part}</span>)}
                            {isRec && ' …'}
                          </kbd>
                        ) : isRec ? tr('请按键…') : <span className="kb-unset">{tr('未设置')}</span>}
                      </button>
                      {isRec && draft.length > 0 && (
                        <button
                          type="button"
                          className="icon-button kb-reset-btn"
                          title={tr('确认保存')}
                          aria-label={tr('确认保存')}
                          onClick={() => commitSequence(def.id, draft)}
                        >
                          <Icon name="check" />
                        </button>
                      )}
                      {!isRec && isCustom && (
                        <button
                          type="button"
                          className="icon-button kb-reset-btn"
                          title={tr('恢复默认快捷键')}
                          aria-label={tr('恢复「{0}」的默认快捷键', def.title())}
                          onClick={() => change({id: def.id})}
                        >
                          <Icon name="refresh" />
                        </button>
                      )}
                    </div>
                    {showDescriptions && def.description && <small>{def.description()}</small>}
                  </div>
                )
              })}
            </div>
          </details>
        ))}
      </div>
    </div>
  )
}

const TOUR_STORAGE_KEY = 'wuwei.nvimTour.v1'

function readTourDone(): Set<string> {
  try {
    const raw = localStorage.getItem(TOUR_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export function HelpModal({close, onCustomize}: {close: () => void; onCustomize?: () => void}) {
  const leaderKey = useView(s => s.leaderKey)
  const keybindings = useView(s => s.keybindings)
  const {command} = shortcutKeys()
  const [tab, setTab] = useState<'tutorial' | 'cheatsheet'>('tutorial')
  const [done, setDone] = useState<Set<string>>(readTourDone)
  const [typed, setTyped] = useState<string[]>([])
  const keyOf = (id: CommandId) => formatCombo(resolveShortcut(id, keybindings), leaderKey) || tr('未设置')
  const leaderLabel = LEADER_OPTIONS.find(o => o.id === leaderKey)?.short ?? 'SPC'

  const markDone = useCallback((id: string) => {
    setDone(prev => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      try { localStorage.setItem(TOUR_STORAGE_KEY, JSON.stringify([...next])) } catch {}
      return next
    })
  }, [])

  const resetTour = () => {
    setDone(new Set())
    setTyped([])
    try { localStorage.removeItem(TOUR_STORAGE_KEY) } catch {}
  }

  useEffect(() => {
    if (tab !== 'tutorial') return
    const seqOf = (id: CommandId) => expandSequence(resolveShortcut(id, keybindings), leaderKey).join(' ')
    const matchesAny = (seq: string, ids: CommandId[]) => ids.some(id => {
      const target = seqOf(id)
      return !!target && (seq === target || seq.endsWith(` ${target}`))
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.key === 'Escape' || e.key === 'Tab' || e.key === 'Enter') return
      const stroke = eventToStroke(e)
      if (!stroke) return
      e.preventDefault()
      e.stopPropagation()
      const next = [...typed, stroke].slice(-3)
      setTyped(next)
      const seq = next.join(' ')

      if (stroke === leaderKey) markDone('leader')
      if (matchesAny(seq, ['note.scrollDown', 'note.scrollUp', 'note.halfPageDown', 'note.halfPageUp', 'note.scrollTop', 'note.scrollBottom'])) {
        markDone('scroll')
      }
      if (matchesAny(seq, ['note.prevHeading', 'note.nextHeading', 'card.left', 'card.right', 'card.up', 'card.down', 'card.prev', 'card.next'])) {
        markDone('motion')
      }
      if (matchesAny(seq, ['note.relations', 'note.openTarget'])) {
        markDone('relation-tree')
      }
      if (matchesAny(seq, ['note.findForward', 'note.findBackward', 'note.findNext', 'note.findPrev'])) {
        markDone('local-find')
      }
      if (stroke === 'Mod+KeyK' || matchesAny(seq, ['vault.findByName', 'vault.grep', 'palette.open', 'palette.commands'])) {
        markDone('global-grep')
      }
      if (matchesAny(seq, ['canvas.tile', 'sidebar.workflows', 'agent.usage', 'agent.workspace'])) {
        markDone('workflow-tile')
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [tab, typed, leaderKey, keybindings, markDone])

  const missions = [
    {
      id: 'leader',
      keys: leaderLabel,
      title: tr('唤出 Which-Key 引导面板'),
      desc: tr('在 Normal 模式下按 Leader 键，底部会列出全部命令分组。'),
    },
    {
      id: 'scroll',
      keys: `${keyOf('note.scrollDown')} / ${keyOf('note.scrollUp')} · ${keyOf('note.scrollTop')} / ${keyOf('note.scrollBottom')}`,
      title: tr('笔记内流畅滚动与跳顶/底'),
      desc: tr('阅读当前笔记时无需伸手摸鼠标，配合 {0} / {1} 半页翻动。', keyOf('note.halfPageDown'), keyOf('note.halfPageUp')),
    },
    {
      id: 'motion',
      keys: `${keyOf('card.left')} / ${keyOf('card.right')} · ${keyOf('card.prev')}/${keyOf('card.down')}/${keyOf('card.up')}/${keyOf('card.next')}`,
      title: tr('用 hjkl 在卡片与标签间快捷切换'),
      desc: tr('小写 h/l 切左右卡片或标签，大写 H/J/K/L 沿上下左右四个方向跨卡片跳转。'),
    },
    {
      id: 'relation-tree',
      keys: `${keyOf('note.relations')} · ${keyOf('note.openTarget')}`,
      title: tr('关系树浮窗（gr）与 Zed 式直达打开（g SPC）'),
      desc: tr('按 {0} 以 Treesitter 树形浮窗浏览出入链与预览，支持 l 下钻、h 返回，按 {1} 直接打开笔记。', keyOf('note.relations'), keyOf('note.openTarget')),
    },
    {
      id: 'local-find',
      keys: `${keyOf('note.findForward')} · ${keyOf('note.findBackward')} → ${keyOf('note.findNext')} / ${keyOf('note.findPrev')}`,
      title: tr('当前笔记内正向 / 倒序高亮查找'),
      desc: tr('实时高亮所有匹配并自动滚到匹配行号，支持智能大小写（smartcase）。'),
    },
    {
      id: 'global-grep',
      keys: `${keyOf('vault.findByName')} · ${keyOf('vault.grep')} · ${command.trim()}+K`,
      title: tr('按名称快搜（SPC SPC）、全局搜索与命令面板'),
      desc: tr('按 {0} 瞬间按名称模糊找笔记，{1} 全库逐行搜索正文，{2}+K 模糊执行命令。', keyOf('vault.findByName'), keyOf('vault.grep'), command.trim()),
    },
    {
      id: 'workflow-tile',
      keys: `${keyOf('agent.usage')} · ${keyOf('agent.workspace')} · ${keyOf('canvas.tile')}`,
      title: tr('查看 Agent 剩余额度、直达工作区 Agent 或平铺画布'),
      desc: tr('按 {0} 查看各 Agent 剩余额度，按 {1} 直达当前工作区 Agent，或按 {2} 平铺卡片。', keyOf('agent.usage'), keyOf('agent.workspace'), keyOf('canvas.tile')),
    },
  ]

  const groups: {title: string; rows: [string, string][]}[] = [
    {
      title: tr('查找与命令'),
      rows: [
        [tr('按名称查找笔记'), keyOf('vault.findByName')],
        [tr('打开搜索与命令面板'), `${keyOf('palette.open')} / ${command.trim()}+K`],
        [tr('打开快捷命令面板'), keyOf('palette.commands')],
        [tr('全局全文搜索'), keyOf('vault.grep')],
        [tr('当前笔记关系树（Relation）'), keyOf('note.relations')],
        [tr('快捷视图树（Quick Views）'), keyOf('views.picker')],
        [tr('打开默认看板'), keyOf('views.board')],
        [tr('快速打开目标笔记 / 链接'), keyOf('note.openTarget')],
        [tr('当前笔记内查找（正向 / 倒序）'), `${keyOf('note.findForward')} · ${keyOf('note.findBackward')}`],
        [tr('笔记内查找：下一个 / 上一个'), `${keyOf('note.findNext')} · ${keyOf('note.findPrev')}`],
        [tr('全库查找与替换'), keyOf('canvas.searchReplace')],
        [tr('筛选画布脑图节点'), keyOf('canvas.filter')],
      ],
    },
    {
      title: tr('笔记阅读与 Motion'),
      rows: [
        [tr('当前笔记向下 / 向上滚动'), `${keyOf('note.scrollDown')} · ${keyOf('note.scrollUp')}`],
        [tr('当前笔记向下 / 向上翻半页'), `${keyOf('note.halfPageDown')} · ${keyOf('note.halfPageUp')}`],
        [tr('跳转到顶部 / 底部'), `${keyOf('note.scrollTop')} · ${keyOf('note.scrollBottom')}`],
        [tr('跳转到上一个 / 下一个标题'), `${keyOf('note.prevHeading')} · ${keyOf('note.nextHeading')}`],
        [tr('切换当前笔记源码编辑模式'), keyOf('note.toggleSource')],
        [tr('复制代码'), `${command.trim()}+Shift+C`],
        [tr('沿链接展开 / 后退前进'), tr('点正文双链 / {0} · {1}', keyOf('canvas.back'), keyOf('canvas.forward'))],
      ],
    },
    {
      title: tr('卡片与画布'),
      rows: [
        [tr('切换左右卡片 / 标签'), `${keyOf('card.focusLeft')} · ${keyOf('card.focusRight')} / ${keyOf('card.left')} · ${keyOf('card.right')}`],
        [tr('四方向切换画布卡片与终端'), `Shift+←/↓/↑/→ / ${keyOf('card.prev')} / ${keyOf('card.down')} / ${keyOf('card.up')} / ${keyOf('card.next')}`],
        [tr('在已打开的笔记间切换'), `${keyOf('card.switchOpen')} / Ctrl+Tab`],
        [tr('放大 / 缩小当前笔记（直至铺满）'), `${keyOf('card.grow')} · ${keyOf('card.shrink')}`],
        [tr('全屏 / 还原当前笔记'), keyOf('card.fullscreen')],
        [tr('工作区笔记列表（聚焦 / 移除）'), keyOf('workspace.notes')],
        [tr('居中当前卡片 / 最小化当前笔记'), `${keyOf('card.center')} · ${command.trim()}+↓ / ${keyOf('card.minimize')}`],
        [tr('切换到最小化区 / 恢复笔记'), `${keyOf('dock.focus')} · ${keyOf('dock.restore')}`],
        [tr('关闭当前笔记卡片'), `${command.trim()}+W / ${keyOf('card.close')}`],
        [tr('平铺卡片'), keyOf('canvas.tile')],
        [tr('全部卡片收起 / 展开 Dock'), `${keyOf('canvas.dockAll')} · ${keyOf('canvas.restoreAll')}`],
        [tr('新建笔记'), tr('双击空白处 / {0}', keyOf('note.create'))],
        ...(native ? [[tr('新建文件夹'), keyOf('folder.create')] as [string, string]] : []),
      ],
    },
    {
      title: tr('界面、工作区与工作流'),
      rows: [
        [tr('切换快捷视图侧栏'), keyOf('sidebar.views')],
        [tr('知识库结构（Schema）'), keyOf('sidebar.schema')],
        [tr('查看工作流实时状态'), keyOf('sidebar.workflows')],
        [tr('打开工作流设计器 / 执行历史'), `${keyOf('workflow.designer')} · ${keyOf('workflow.runs')}`],
        [tr('查看 Agent 用量与剩余额度'), keyOf('agent.usage')],
        [tr('打开当前工作区 Agent'), keyOf('agent.workspace')],
        [tr('切换当前工作区终端 / 切换焦点'), `${keyOf('terminal.toggle')} · ${keyOf('terminal.escapeFocus')}`],
        [tr('打开终端 / 放到画布上'), `${keyOf('terminal.open')} · ${keyOf('terminal.toCanvas')}`],
        [tr('Git 拉取 / 差异 / 提交 / 推送'), `${keyOf('git.pull')} · ${keyOf('git.diff')} · ${keyOf('git.commit')} · ${keyOf('git.push')}`],
        [tr('切换终端与 AI 面板'), keyOf('sidebar.terminal')],
        [tr('切换工作组'), `${formatCombo('Alt+Digit1', leaderKey).replace('1', '1–9')} / ${keyOf('group.prev')} · ${keyOf('group.next')}`],
        [tr('新建工作组 / 切换知识库'), `${keyOf('group.new')} · ${keyOf('vault.switch')}`],
        [tr('显示脑图 / 切换明暗外观'), `${keyOf('canvas.graph')} · ${keyOf('theme.toggle')}`],
        [tr('打开应用设置 / 退出或取消'), `${keyOf('sidebar.settings')} · Esc`],
      ],
    },
  ]

  return (
    <Modal title={tr('Neovim 快捷键教程')} close={close} className="help-modal">
      <div className="modal-head">
        <div className="help-head-left">
          <h2>{tr('Neovim 快捷键指南')}</h2>
          <div className="query-kind-tabs" role="tablist" aria-label={tr('指南视图')}>
            <button type="button" role="tab" aria-selected={tab === 'tutorial'} onClick={() => setTab('tutorial')}>{tr('交互教程')}</button>
            <button type="button" role="tab" aria-selected={tab === 'cheatsheet'} onClick={() => setTab('cheatsheet')}>{tr('完整速查')}</button>
          </div>
        </div>
        <div className="flex-row">
          {onCustomize && (
            <button type="button" className="plain-button" onClick={() => { close(); onCustomize() }}>
              {tr('自定义快捷键')}
            </button>
          )}
          <button className="icon-button" aria-label={tr('关闭操作指南')} onClick={close}><Icon name="close" /></button>
        </div>
      </div>

      {tab === 'tutorial' ? (
        <div className="nvim-tour">
          <div className="nvim-tour-concepts">
            <div>
              <strong>{tr('1. Normal 浏览 vs 编辑输入')}</strong>
              <p>{tr('不在输入框打字时即处于 Normal 模式，单键与序列直接控制滚动、查找与切卡；按 {0} 进入源码编辑，按 Esc 返回。', keyOf('note.toggleSource'))}</p>
            </div>
            <div>
              <strong>{tr('2. Leader 引导 + Which-Key')}</strong>
              <p>{tr('当前 Leader 键为 {0}。按下后底部会弹出 Which-Key 引导栏，按语义分组（f 查找 / a 工作流 / c 画布 / w 工作区）操作，无需死记。', leaderLabel)}</p>
            </div>
            <div>
              <strong>{tr('3. 局部查找 vs 全局搜索')}</strong>
              <p>{tr('当前笔记内用 {0} 正向或 {1} 倒序查找（{2}/{3} 跳转匹配行）；全库逐行搜索用 {4}；模糊执行命令用 {5}+K。', keyOf('note.findForward'), keyOf('note.findBackward'), keyOf('note.findNext'), keyOf('note.findPrev'), keyOf('vault.grep'), command.trim())}</p>
            </div>
          </div>

          <div className="nvim-tour-practice">
            <div className="nvim-tour-bar">
              <strong>{tr('按键实战练习（{0} / {1}）', done.size, missions.length)}</strong>
              <div className="nvim-tour-status">
                {typed.length > 0 && (
                  <kbd className="nvim-tour-echo">{formatCombo(typed.map(s => (s === leaderKey ? LEADER_TOKEN : s)).join(' '), leaderKey)}</kbd>
                )}
                {done.size > 0 && (
                  <button type="button" className="text-button" onClick={resetTour}>{tr('重置练习')}</button>
                )}
              </div>
            </div>
            <p className="nvim-tour-sub">{tr('直接在此窗口敲击键盘体验，命中后自动勾选通关。')}</p>
            <ul className="nvim-tour-list">
              {missions.map(m => {
                const ok = done.has(m.id)
                return (
                  <li key={m.id} data-done={ok || undefined}>
                    <span className="nvim-tour-check" aria-hidden="true">{ok ? <Icon name="check" /> : <i />}</span>
                    <div className="nvim-tour-copy">
                      <strong>{m.title}</strong>
                      <small>{m.desc}</small>
                    </div>
                    <kbd>{m.keys}</kbd>
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      ) : (
        <div className="nvim-cheatsheet">
          {groups.map(g => (
            <section className="nvim-cheat-group" key={g.title}>
              <h3>{g.title}</h3>
              <div className="shortcuts">
                {g.rows.map(([label, key]) => (
                  <div key={label}><span>{label}</span><kbd>{key}</kbd></div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </Modal>
  )
}
