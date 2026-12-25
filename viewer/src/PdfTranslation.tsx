import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {Assistant, type ModelSettings} from './mygo'
import {copyText, errorText} from './api'
import {getLocale, tr} from './i18n'
import {Icon} from './Icon'
import {targets, useSettings} from './AuxiliaryModel'
import {pageChunks} from './pageTranslation'

interface Props {
  root: string
  reader: {page_text(page: number): string}
  page: number
  active: boolean
  close: () => void
}

export function PdfTranslation({root, reader, page, active, close}: Props) {
  const {settings, issue} = useSettings(root)
  const [target, setTarget] = useState<string>(getLocale())
  const [from, setFrom] = useState('')
  const [usePublic, setPublic] = useState(false)
  const external = usePublic || !settings?.configured
  const source = external ? from || (target === 'en' ? 'zh-CN' : 'en') : ''
  const [continuous, setContinuous] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  const [cache] = useState(() => new Map<string, string[]>())
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  const id = JSON.stringify([source, target, page])
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => { panel.current!.scrollTop = 0 }, [id])
  return <aside ref={panel} className="pdf-translation" aria-label={tr('整页翻译')}>
    <header>
      <strong>{tr('整页翻译')}</strong><span>{tr('第 {0} 页', page)}</span>
      {continuous && <button className="text-button" onClick={() => setContinuous(false)}>{tr('停止连续翻译')}</button>}
      <button className="icon-button" aria-label={tr('关闭翻译')} onClick={close}><Icon name="close" /></button>
    </header>
    {issue ? <div role="alert" className="inline-error">{issue}</div> : !settings ? <p>{tr('正在处理…')}</p> : <>
      <div className="page-languages" onChange={() => setContinuous(false)}>
        {settings.configured && <select aria-label={tr('翻译服务')} value={external ? 'public' : 'model'}
          onChange={e => setPublic(e.target.value === 'public')}>
          <option value="model">{tr('辅助模型')}</option><option value="public">MyMemory</option>
        </select>}
        {external && <><select aria-label={tr('原文语言')} value={source} onChange={e => setFrom(e.target.value)}>
          {targets.map(([id, language]) => <option key={id} value={id} disabled={id === target}>{language}</option>)}
        </select><span>→</span></>}
        <select aria-label={tr('目标语言')} value={target}
          onChange={e => { setTarget(e.target.value); if (from === e.target.value) setFrom('') }}>
          {targets.map(([id, language]) => <option key={id} value={id}>{language}</option>)}
        </select>
      </div>
      <p>{external ? tr('MyMemory 可能长期保存选文，仅用于公开文本。') : tr('发送至 {0}', settings.base_url + ' · ' + settings.model)}</p>
      <TranslationPage key={id} {...{root, reader, page, source, target, settings, continuous, setContinuous, cache, id}}
        active={active && visible} />
    </>}
  </aside>
}

type PageProps = Omit<Props,'close'> & {
  settings: ModelSettings; source: string; target: string
  continuous: boolean; setContinuous: (value: boolean) => void
  cache: Map<string, string[]>; id: string
}

function TranslationPage({reader, root, settings, source, target, page, active, continuous, setContinuous, cache, id}: PageProps) {
  const [{chunks, issue}] = useState(() => {
    try { return {chunks: pageChunks(reader.page_text(page), !!source), issue: ''} }
    catch (e) { return {chunks: [], issue: errorText(e)} }
  })
  const [manual, setManual] = useState(false)
  const [translated, setTranslated] = useState(() => cache.get(id) ?? [])
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const complete = translated.length === chunks.length
  const running = !complete && (manual || (continuous && active))
  useEffect(() => {
    if (!running) return
    const controller = new AbortController()
    const {signal} = controller
    // Keep successful chunks on failure. A retry starts at the first missing one.
    async function translate() {
      let results = cache.get(id) ?? []
      try {
        for (const chunk of chunks.slice(results.length)) {
          const value = source
            ? await Assistant.translatePublic.with({signal})(root, source, target, chunk)
            : await Assistant.run.with({signal})(root, settings, 'translate', target, chunk)
          if (signal.aborted) return
          results = [...results, value]
          cache.set(id, results)
          if (cache.size > 16) cache.delete(cache.keys().next().value!)
          setTranslated(results)
        }
      } catch (e) {
        if (signal.aborted) return
        setError(errorText(e))
        setContinuous(false)
      } finally {
        if (!signal.aborted) setManual(false)
      }
    }
    const timer = window.setTimeout(() => void translate(), manual ? 0 : 750)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [running, manual, chunks, source, target, root, settings, cache, id, setContinuous])
  const result = translated.join('\n\n')
  return <>
    <div className="page-actions">
      {manual
        ? <button className="plain-button" onClick={() => setManual(false)}>{tr('停止')}</button>
        : !continuous && <>
          {!complete && <button className="primary-button" onClick={() => { setError(''); setManual(true) }}>
            {error ? tr('重试') : tr('翻译本页')}</button>}
          <button className="plain-button" onClick={() => { setError(''); setContinuous(true) }}>{tr('连续翻译')}</button>
        </>}
      {complete && result && <button className="text-button" onClick={async () => {
        try { await copyText(result); setCopied(true) }
        catch (e) { setError(errorText(e)) }
      }}>{copied ? tr('已复制') : tr('复制')}</button>}
    </div>
    {!chunks.length && !issue && <p>{tr('本页没有可提取的文字，请使用带文本层的 PDF。')}</p>}
    {!!chunks.length && <p role="status">{continuous && !active ? tr('已暂停，回到此卡片后继续') :
      running ? tr('正在翻译 · {0}/{1}', translated.length + 1, chunks.length) :
      complete ? tr('本页已翻译') : tr('本页还需 {0} 次请求', chunks.length - translated.length)}</p>}
    {(issue || error) && <div className="inline-error" role="alert">{issue || error}</div>}
    {!result && !continuous && !manual && <p>{tr('连续翻译会随翻页发送当前页文字，关闭面板后停止。')}</p>}
    {result && <div className="page-result" dir="auto">{result}</div>}
  </>
}
