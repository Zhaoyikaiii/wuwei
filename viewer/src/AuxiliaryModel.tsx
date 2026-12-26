import {useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {EditorView} from '@codemirror/view'
import {Assistant, type ModelSettings} from './mygo'
import {copyText, errorText} from './api'
import {getLocale, tr} from './i18n.ts'
import {Icon} from './Icon'

const defaults: ModelSettings = {base_url: 'https://api.openai.com/v1', model: '', configured: false}
export const targets = [
  ['zh-CN', '简体中文'], ['zh-TW', '繁體中文'], ['en', 'English'], ['ja', '日本語'],
  ['ko', '한국어'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'],
]

export function useSettings(root: string) {
  const [settings, setSettings] = useState<ModelSettings>()
  const [issue, setIssue] = useState('')
  useEffect(() => {
    let open = true
    if (!root) return
    void Assistant.settings(root).then(value => { if (open) setSettings(value) })
      .catch(error => { if (open) setIssue(errorText(error)) })
    return () => { open = false }
  }, [root])
  return {settings, setSettings, issue: root ? issue : tr('请先打开知识库，再设置辅助模型。')}
}

function useRequestSignal() {
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  return () => {
    request.current?.abort()
    request.current = new AbortController()
    return request.current.signal
  }
}

function ModelForm({root, settings, onSave}: {root: string; settings: ModelSettings; onSave: (next: ModelSettings) => void}) {
  const key = useRef<HTMLInputElement>(null)
  const signal = useRequestSignal()
  const [base, setBase] = useState(settings.base_url || defaults.base_url)
  const [model, setModel] = useState(settings.model)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [notice, setNotice] = useState(''), [issue, setIssue] = useState('')
  const reusable = settings.configured && base.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '') === settings.base_url
  const [revision, refresh] = useState(0)
  const [models, setModels] = useState<string[]>([])
  const [manual, setManual] = useState(false)
  const [loading, setLoading] = useState(false)
  const [listError, setListError] = useState('')
  const canList = !!base.trim() && (reusable || !!key.current?.value.trim())
  useEffect(() => {
    setModels([]); setListError(''); setLoading(false)
    if (settings.locked || !base.trim() || (!reusable && !key.current?.value.trim())) return
    const ctl = new AbortController()
    setLoading(true)
    // 输入暂停后再读取密钥，避免将其放入 React 状态或查询缓存。
    const timer = window.setTimeout(async () => {
      try {
        const ids = await Assistant.listModels.with({signal: ctl.signal})(root, base, key.current!.value)
        if (ctl.signal.aborted) return
        setModels(ids)
        if (ids.length === 1) setModel(current => current || ids[0])
      } catch (e) {
        if (!ctl.signal.aborted) setListError(errorText(e))
      } finally {
        if (!ctl.signal.aborted) setLoading(false)
      }
    }, 550)
    return () => { window.clearTimeout(timer); ctl.abort() }
  }, [root, settings, base, reusable, revision])
  const reset = () => { setIssue(''); setNotice(''); setConfirm(false) }
  const submit = async (action: 'save' | 'test' | 'clear' | 'import') => {
    if (busy || (settings.locked && action !== 'clear')) return
    reset()
    setBusy(true)
    try {
      if (action === 'test') {
        await Assistant.testConnection.with({signal: signal()})(root, base, model, key.current!.value)
        setNotice(tr('连接成功，模型已返回文本'))
        return
      }
      const next = action === 'save' ? await Assistant.save(root, base, model, key.current!.value)
        : action === 'import' ? await Assistant.importLegacy(root)
        : await Assistant.clear(root).then(() => Assistant.settings(root))
      if (key.current) key.current.value = ''
      setBase(next.base_url || defaults.base_url)
      setModel(next.model); setManual(false)
      setNotice(next.configured ? tr('辅助模型已保存到当前知识库') : tr('已移除当前知识库的辅助模型和密钥'))
      onSave(next)
    } catch (e) { setIssue(errorText(e)) }
    finally { setBusy(false) }
  }
  return <form className="settings-section auxiliary-form" autoComplete="off"
    onChange={reset} onSubmit={e => { e.preventDefault(); void submit('save') }}>
    <p>{tr('使用 OpenAI 兼容的 Chat Completions 接口。只发送你确认的文本或图片，独立于 Agent。')}</p>
    <p>{tr('配置加密保存在当前知识库的 .wuwei/auxiliary/model.enc，解密凭据留在本机。')}</p>
    {settings.legacy && <div className="flex-row">
      <button type="button" className="plain-button" disabled={busy} onClick={() => void submit('import')}>
        {tr('复制旧版配置到当前知识库')}
      </button>
    </div>}
    {settings.locked && <div className="inline-error" role="alert">{tr('无法解密此库的旧配置。移除后可重新设置。')}</div>}
    {!settings.locked && <>
      <label>{tr('服务地址（Base URL）')}
        <input type="url" required spellCheck={false} value={base} placeholder={defaults.base_url}
          disabled={busy} onChange={e => {
            // 切换服务时，未保存的密钥也不能跟着发给新地址。
            key.current!.value = ''
            setBase(e.target.value); setManual(false)
            setModel(e.target.value.trim() === settings.base_url ? settings.model : '')
          }} />
      </label>
      <label>API Key
        <input type="password" ref={key} required={!reusable} autoComplete="new-password" disabled={busy}
          onChange={() => { refresh(n => n + 1); setManual(false) }}
          placeholder={reusable ? tr('已保存，留空保留原密钥') : tr('输入 API Key')} />
      </label>
      <div className="auxiliary-model">
        <label>{tr('模型名称')}
          {manual || listError ? <input required spellCheck={false} value={model} disabled={busy}
            placeholder={tr('填写服务商提供的模型 ID')} onChange={e => setModel(e.target.value)} />
            : <select required value={model} disabled={busy || !models.length} aria-busy={loading}
              onChange={e => setModel(e.target.value)}>
              <option value="" disabled>{loading ? tr('正在获取模型…') : canList ? tr('选择模型') : tr('请先填写服务地址和 API Key')}</option>
              {model && !models.includes(model) && <option value={model}>{model}</option>}
              {models.map(id => <option key={id} value={id}>{id}</option>)}
            </select>}
        </label>
        <button type="button" className="icon-button" disabled={busy || !canList || loading}
          title={tr('刷新模型列表')} aria-label={tr('刷新模型列表')} onClick={() => { setManual(false); refresh(n => n + 1) }}>
          <Icon name="refresh" />
        </button>
        {!listError && <button type="button" className="text-button" disabled={busy}
          onClick={() => setManual(!manual)}>{manual ? tr('选择模型') : tr('自定义模型 ID')}</button>}
      </div>
      {listError && <p role="alert">{tr('获取模型列表失败，可手动输入模型 ID · {0}', listError)}</p>}
      <p>{tr('更换地址时需重新输入密钥。测试连接会发送一条简短的测试消息。')}</p>
    </>}
    <div className="flex-row">
      {!settings.locked && <button type="submit" className="primary-button" disabled={busy || !model.trim()}>{tr('保存')}</button>}
      {!settings.locked && <button type="button" className="plain-button" disabled={busy || !model.trim()} onClick={() => void submit('test')}>{tr('测试连接')}</button>}
      {(settings.configured || settings.locked) && <button type="button" className="text-button" disabled={busy}
        onClick={() => confirm ? void submit('clear') : setConfirm(true)}>{confirm ? tr('确认移除密钥') : tr('移除')}</button>}
      {confirm && <button type="button" className="text-button" onClick={reset}>{tr('取消')}</button>}
    </div>
    {busy && <p role="status">{tr('正在处理…')}</p>}
    {notice && <p role="status">{notice}</p>}
    {issue && <div className="inline-error" role="alert">{issue}</div>}
  </form>
}

export function AuxiliarySettings({root}: {root: string}) {
  const {settings, setSettings, issue} = useSettings(root)
  return <div id="settings-content" className="settings-pane" role="tabpanel" aria-label={tr('辅助模型')}>
    <h3>{tr('辅助模型')}</h3>
    {issue ? <div className="inline-error" role="alert">{issue}</div>
      : settings ? <ModelForm root={root} settings={settings} onSave={setSettings} /> : <p>{tr('正在处理…')}</p>}
  </div>
}

function selectedText(scope: Element | null) {
  if (!scope) return {text: ''}
  const editor = scope.querySelector('.cm-editor.cm-focused')
  const view = editor && EditorView.findFromDOM(editor as HTMLElement)
  if (view) {
    const {from, to} = view.state.selection.main
    const doc = view.state.doc
    const replace = (insert: string) => {
      if (!view.dom.isConnected || view.state.doc !== doc) throw Error(tr('原文已更改，请重新选中文字'))
      view.dispatch({changes: {from, to, insert}, userEvent: 'input.replace', scrollIntoView: true})
    }
    return {text: view.state.sliceDoc(from, to), view, replace: from < to ? replace : undefined}
  }
  const sel = window.getSelection()
  return {text: sel && !sel.isCollapsed && scope.contains(sel.anchorNode) && scope.contains(sel.focusNode) ? sel.toString() : ''}
}

export function TextActions({root, panel}: {root: string; panel?: RefObject<HTMLDivElement | null>}) {
  const [source, setSource] = useState<(ReturnType<typeof selectedText> & {host:Element}) | null>(null)
  const label = tr('翻译、润色与摘要')
  return <>
    <button type="button" className="icon-button auxiliary-open" aria-label={label} title={label} aria-expanded={!!source}
      onMouseDown={e => e.preventDefault()} onClick={e => {
        if (source) { setSource(null); return }
        const focus = e.currentTarget.closest('.focus-reader')
        const scope = panel ? panel.current : focus?.querySelector('.reading')
        setSource({...selectedText(scope ?? null), host:focus ?? document.body})
      }}><Icon name="languages" /></button>
    {source && createPortal(<TextBubble root={root} source={source.text} replace={source.replace} close={(restore = true) => {
      setSource(null)
      const view = source.view
      if (restore && view) requestAnimationFrame(() => { if (view.dom.isConnected) view.focus() })
    }} />, source.host)}
  </>
}

type TextBubbleProps = {
  root: string; source: string; close: (restore?:boolean) => void; frame?: Window
  annotate?: (result: string) => void
  append?: (label: string, result: string) => void
  replace?: (result: string) => void
}

export function TextBubble({root, source, close, annotate, append, replace, frame}: TextBubbleProps) {
  const bubble = useRef<HTMLElement>(null)
  const dismiss = useEffectEvent((restore:boolean) => close(restore))
  useLayoutEffect(() => {
    const el = bubble.current!
    el.focus({preventScroll:true})
    const ctl = new AbortController()
    const outside = (e: Event) => {
      if (e.target instanceof Element && (el.contains(e.target) ||
        e.target.closest('.auxiliary-open[aria-expanded=true],dialog[open]:not(.focus-reader)'))) return
      dismiss(false)
    }
    // Switching to the result or comparison view can unmount the focused button.
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented ||
        (e.target !== document.body && (!(e.target instanceof Node) || !el.contains(e.target)))) return
      e.preventDefault()
      e.stopPropagation()
      dismiss(true)
    }, {capture:true,signal:ctl.signal})
    // A PDF receives pointer events in its own document.
    for (const host of [window,frame]) host?.addEventListener('pointerdown', outside, {capture:true, signal:ctl.signal})
    return () => ctl.abort()
  }, [frame])
  const {settings, setSettings, issue} = useSettings(root)
  const signal = useRequestSignal()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(source)
  const [task, setTask] = useState('translate')
  const [target, setTarget] = useState<string>(getLocale())
  const [usePublic, setUsePublic] = useState(false)
  const [from, setFrom] = useState('')
  const [fallback, setFallback] = useState(false)
  const [web, setWeb] = useState(false)
  const [compare, setCompare] = useState(false)
  const [via, setVia] = useState('')
  const [result, setResult] = useState(''), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [copied, setCopied] = useState(false)
  const count = Array.from(text).length
  const action = task === 'translate' ? tr('翻译') : task === 'polish' ? tr('润色') : tr('摘要')
  const translating = task === 'translate'
  const external = translating && (usePublic || !settings?.configured)
  const sourceLang = from || (target === 'en' ? 'zh-CN' : 'en')
  const bytes = new TextEncoder().encode(text).length
  const publicReady = bytes <= 500 && sourceLang !== target
  const canFallback = translating && settings?.configured && publicReady
  const model = settings?.configured ? settings.base_url + ' · ' + settings.model : ''
  const provider = external ? 'MyMemory' : model
  const backup = external ? model : 'MyMemory'
  const reset = () => {
    setResult(''); setError(''); setCopied(false); setVia(''); setWeb(false); setFallback(false)
  }
  const run = async () => {
    if (busy || !text.trim() || count > 16000 || (external ? !publicReady : !model)) return
    setResult(''); setError(''); setCopied(false); setWeb(false); setVia(provider)
    setBusy(true)
    const request = signal()
    const translate = (useMemory: boolean) => useMemory
      ? Assistant.translatePublic.with({signal: request})(root, sourceLang, target, text)
      : Assistant.run.with({signal: request})(root, settings!, task, target, text)
    try {
      setResult(await translate(external))
    } catch (e) {
      if (request.aborted) return
      if (!canFallback || !fallback) {
        setError(errorText(e))
        return
      }
      setVia(backup)
      try { setResult(await translate(!external)) }
      catch (second) {
        if (!request.aborted) setError(errorText(e) + ' · ' + errorText(second))
      }
    } finally { setFallback(false); setBusy(false) }
  }
  const title = editing ? tr('辅助模型') : tr('翻译、润色与摘要')
  const resultLabel = web ? tr('Google 翻译') : via === 'MyMemory' ? 'MyMemory' : 'AI · ' + action
  const google = translating && !busy && text.trim() && count <= 5000
    ? 'https://translate.google.com/?' + new URLSearchParams({sl:'auto', tl:target, text, op:'translate'}) : ''
  const exit = <button type="button" className="icon-button" title="Esc" aria-label={tr('关闭翻译')} onClick={() => close()}><Icon name="close" /></button>
  return <section ref={bubble} aria-label={title} tabIndex={-1} className={'translation-bubble' + (compare ? ' comparing' : '')}
    onPointerDown={e => e.stopPropagation()} onKeyDown={e => {
      e.stopPropagation()
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && settings && !editing && !compare) {
        e.preventDefault()
        void run()
      }
    }}>
    {(editing || compare || (!settings && !issue)) && <header>
      <strong>{compare ? tr('对照阅读') : title}</strong>{exit}
    </header>}
    {issue && <div role="alert" className="inline-error">{issue}</div>}
    {!settings && !issue ? <p>{tr('正在处理…')}</p>
      : settings && editing ? <>
        <ModelForm root={root} settings={settings} onSave={next => { setSettings(next); setEditing(false); setUsePublic(false); reset() }} />
        <button className="text-button" onClick={() => setEditing(false)}>{tr('取消')}</button>
      </> : <>
        {compare ? <div className="translation-pair">
          <div dir="auto"><p>{tr('选中原文')}</p>{text}</div>
          <div dir="auto"><p>{tr('结果来自 {0}', web ? tr('Google 翻译') : via)}</p>{result}</div>
        </div> : <>
        <div className="translation-controls">
          <select disabled={busy} aria-label={tr('文本操作')} value={task} onChange={e => { reset(); setTask(e.target.value) }}>
            <option value="translate">{tr('翻译')}</option>
            <option value="polish">{tr('润色')}</option>
            <option value="summarize">{tr('摘要')}</option>
          </select>
          {translating && <select disabled={busy} aria-label={tr('翻译服务')} value={external ? 'public' : 'model'}
            onChange={e => { reset(); setUsePublic(e.target.value === 'public') }}>
            {settings?.configured && <option value="model">{tr('辅助模型')}</option>}
            <option value="public">{tr('MyMemory · 免密钥')}</option>
          </select>}
          {translating && <select disabled={busy} aria-label={tr('目标语言')} value={target}
            onChange={e => { reset(); setTarget(e.target.value); if (from === e.target.value) setFrom('') }}>
            {targets.map(([id, language]) => <option key={id} value={id} lang={id}>{language}</option>)}
          </select>}
          <button className="icon-button" aria-label={tr('辅助模型')} disabled={busy || !settings} onClick={() => setEditing(true)}>
            <Icon name="settings" /></button>
          {exit}
        </div>
        {translating && (external || fallback) && <div className="flex-row auxiliary-language">
          <label>{tr('原文语言')} <select disabled={busy} aria-label={tr('原文语言')} value={sourceLang}
            onChange={e => { setFrom(e.target.value); setResult(''); setError(''); setWeb(false) }}>
            {targets.map(([id, language]) => <option key={id} value={id} disabled={id === target}>{language}</option>)}
          </select></label>
          <p>{tr('MyMemory 可能长期保存选文，仅用于公开文本。')}</p>
        </div>}
        <textarea rows={3} autoFocus={!source} aria-label={tr('待处理文本')} placeholder={tr('选中文字后打开，或直接在此输入')} value={text}
          readOnly={busy} onChange={e => { reset(); setText(e.target.value) }} />
        {canFallback && <label className="auxiliary-backup">
          <input type="checkbox" checked={fallback} disabled={busy} onChange={e => setFallback(e.target.checked)} />
          {tr('本次失败时，将选文发给 {0} 重试一次', backup)}
        </label>}
        <div className="auxiliary-submit">
          {provider ? <p>{tr('发送至 {0}', busy ? via : provider)}</p> : <p>{tr('润色和摘要需要先配置辅助模型')}</p>}
          {external ? <small data-over={!publicReady}>{tr('{0} / 500 字节', bytes)}</small>
            : <small data-over={count > 16000}>{count} / 16000</small>}
          {provider ? <button className="primary-button" title={action + (navigator.platform.startsWith('Mac') ? ' (⌘Enter)' : ' (Ctrl+Enter)')} disabled={busy || !text.trim() || count > 16000 || (external && !publicReady)}
            onClick={() => void run()}>{busy ? tr('正在处理…') : action}</button>
            : <button className="plain-button" disabled={!settings} onClick={() => setEditing(true)}>{tr('辅助模型')}</button>}
        </div>
        {external && bytes > 500 && <p>{tr('选文超过 MyMemory 限制，请缩短或换用其他服务。')}</p>}
        {error && <div role="alert" className="inline-error">{error}</div>}
        {translating && count > 5000 && <p>{tr('Google 翻译网页版每次最多 5,000 个字符。')}</p>}
        {google && <div className="auxiliary-web">
          <a href={google} target="_blank" rel="noopener noreferrer" onClick={() => {
            reset(); setWeb(true)
          }}>{tr('用 Google 翻译打开')} ↗</a>
          <p>{tr('浏览器会在网址中包含选文，可将译文粘贴回来。')}</p>
        </div>}
        {web && <textarea aria-label={tr('粘贴译文')} placeholder={tr('粘贴译文')} value={result}
          onChange={e => { setResult(e.target.value); setCopied(false) }} />}
        </>}
        {compare && error && <div role="alert" className="inline-error">{error}</div>}
        {result.trim() && <>
          {!compare && !web && <div className="auxiliary-result" role="status" dir="auto"><p>{tr('结果来自 {0}', via)}</p>{result}</div>}
          <div className="auxiliary-actions">
            {translating && <button className="text-button" onClick={() => setCompare(!compare)}>
              {compare ? tr('返回翻译') : tr('对照阅读')}</button>}
            {text === source && annotate && <button className="plain-button" onClick={() => annotate(result)}>{tr('添加批注')}</button>}
            {text === source && append && <button className="plain-button" onClick={() => append(resultLabel, result)}>{tr('追加到笔记')}</button>}
            {text === source && replace && <button className="plain-button" onClick={() => {
              try { replace(result); close() }
              catch (e) { setError(errorText(e)) }
            }}>{tr('替换选文')}</button>}
            <button className="plain-button" onClick={async () => {
              try { await copyText(result); setCopied(true) }
              catch (e) { setError(errorText(e)) }
            }}><Icon name={copied ? 'check' : 'copy'} />{copied ? tr('已复制') : tr('复制')}</button>
          </div>
        </>}
      </>}
  </section>
}
