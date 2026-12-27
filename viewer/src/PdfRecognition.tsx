import {useEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {Assistant, type Line, type Recognition} from './mygo'
import {copyText, errorText, pdfIndex} from './api'
import {useSettings} from './AuxiliaryModel'
import {tr} from './i18n'
import {Icon} from './Icon'
import {Modal} from './Search'
import {useExcerpts} from './ExcerptPicker'

type LayerReader = {set_ocr(page:number, texts:string[], boxes:Float32Array):void}
export function usePdfLayers(root:string, path:string, version:string, count:number, reader?:LayerReader) {
  const client = useQueryClient()
  const key = ['pdf-layers',root,path,version]
  const {data,isFetching,isSuccess,error,refetch} = useQuery({
    queryKey:key, enabled:!!reader && !!version, retry:false, staleTime:Infinity,
    queryFn:({signal}) => pdfIndex(root,{action:'read-ocr',path,version},signal),
  })
  const applied = useRef<{reader:LayerReader; pages:Map<number,Line[]>} | null>(null)
  useEffect(() => {
    if (!reader || !data || !count) return
    // The iframe owns the WASM reader and may already have freed it at unmount.
    const previous = applied.current?.reader === reader ? applied.current.pages : new Map<number,Line[]>()
    const pages = new Map<number,Line[]>()
    for (const {page,lines} of data.layers ?? []) {
      if (page < 1 || page > count) continue
      pages.set(page,lines)
      if (previous.get(page) === lines) continue
      reader.set_ocr(page, lines.map(l => l.text), new Float32Array(lines.flatMap(l => [l.x0,l.y0,l.x1,l.y1])))
    }
    for (const page of previous.keys()) {
      if (!pages.has(page) && page <= count) reader.set_ocr(page,[],new Float32Array())
    }
    applied.current = {reader,pages}
  }, [reader,data,count])
  return {
    ready:isSuccess && !isFetching,
    loading:isFetching,
    issue:!version ? tr('PDF 版本已变化') : error && errorText(error),
    retry:version ? () => void refetch() : undefined,
    has:(page:number) => data?.layers?.some(l => l.page === page && l.lines.length > 0),
    save:async (page:number, lines:Line[]) => {
      await pdfIndex(root,{action:'save-ocr', path, version, from:page, lines})
      void client.invalidateQueries({queryKey:['pdf-search',root]})
      const refreshed = await refetch()
      if (!refreshed.isSuccess) return false
      const saved = refreshed.data.layers?.find(l => l.page === page)?.lines ?? []
      if (saved.length !== lines.length || lines.some((line,i) => line.text !== saved[i].text)) {
        throw Error(tr('未能确认本页文字层已更新，请重试。'))
      }
      return true
    },
  }
}

export type Scan = {page:number; image:string; rect:number[]; whole:boolean; empty:boolean}

export function PdfRecognition({root,path,scan,layers,close}:{
  root:string; path:string; scan:Scan; layers:ReturnType<typeof usePdfLayers>; close:()=>void
}) {
  const {settings,issue,retry} = useSettings(root)
  const [mode,setMode] = useState('local')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [result,setResult] = useState<Recognition>()
  const [text,setText] = useState('')
  const [notice,setNotice] = useState('')
  const pending = useRef<AbortController | null>(null)
  const excerpts = useExcerpts()
  const local = mode === 'local', formula = mode === 'formula'
  const {page,rect,image,whole} = scan
  const title = tr('文字与公式识别')
  const layer = whole && layers.has(page)
  const canSave = local && whole && (!layers.ready || scan.empty || layer) && result?.lines
  useEffect(() => () => pending.current?.abort(), [])
  async function run(task: (signal:AbortSignal)=>Promise<void>) {
    const ctl = new AbortController()
    pending.current = ctl
    setBusy(true); setError(''); setNotice('')
    try { await task(ctl.signal) }
    catch (e) { if (!ctl.signal.aborted) setError(errorText(e)) }
    finally { if (!ctl.signal.aborted) setBusy(false) }
  }
  function recognize() {
    void run(async signal => {
      const next = await Assistant.recognize.with({signal})(root, settings ?? {configured:false,model:'',base_url:''}, mode, image)
      if (signal.aborted) return
      setResult(next)
      const raw = next.text.trim()
      setText(formula ? raw.replace(/^```(?:latex|tex)?\s*|\s*```$/gi,'').replace(/^\$\$?|\$\$?$/g,'').trim() : raw)
    })
  }
  function append() {
    if (!excerpts) return
    const mark = {id:crypto.randomUUID?.() ?? String(Date.now()),page,lines:[page,...rect],area:true,note:'',
      quote:formula ? tr('公式') : text.trim()}
    excerpts.capture({path,mark,formula:formula ? text.trim() : undefined},false,()=>{})
    close()
  }
  return createPortal(<Modal title={title} close={close} className="pdf-recognition">
    <div className="modal-head"><h2>{title} · {tr('第 {0} 页',page)}</h2>
      <button className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </div>
    <img src={image} alt={whole ? tr('当前页') : tr('框选区域')} />
    <div className="page-actions">
      <select value={mode} aria-label={tr('识别方式')} disabled={busy} onChange={e => {
        setMode(e.target.value); setResult(undefined); setText(''); setError(''); setNotice('')
      }}>
        <option value="local">{tr('本机文字识别')}</option>
        <option value="ocr">{tr('模型文字识别')}</option>
        <option value="formula">{tr('公式转 LaTeX')}</option>
      </select>
      <button className="primary-button" disabled={busy || (!local && !settings?.configured)} onClick={recognize}>
        {busy ? tr('正在处理…') : local ? tr('开始识别') : tr('发送图片并识别')}
      </button>
    </div>
    {local ? <p>{tr('仅在本机处理图片。扫描页可保存文字层，原文件保持不变。')}</p> :
      issue ? <p role="alert">{issue} <button className="text-button" onClick={retry}>{tr('重试')}</button></p> :
      !settings ? <p role="status">{tr('正在读取…')}</p> : <p>{settings.configured
        ? tr('仅发送上方图片至 {0}，请确认模型支持图片。',settings.base_url + ' · ' + settings.model)
        : tr('请在设置中配置支持图片的辅助模型。')}</p>}
    {result && <textarea rows={6} spellCheck={false} readOnly={busy} aria-label={tr('识别结果')} value={text} onChange={e => { setText(e.target.value); setNotice('') }} />}
    {whole && (layers.loading ? <p role="status">{tr('正在读取文字层…')}</p> : layers.issue &&
      <p role="alert">{tr('读取文字层失败 · {0}',layers.issue)}
        {layers.retry && <button className="text-button" disabled={busy} onClick={layers.retry}>{tr('重试')}</button>}
      </p>)}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
    <div className="modal-actions">
      {layer && <button className="text-button" disabled={busy || !layers.ready} onClick={() => void run(async () => {
        if (await layers.save(page,[])) setNotice(tr('已移除本页文字层'))
      })}>{tr('移除本机文字层')}</button>}
      {canSave && <button className="plain-button" disabled={busy || !layers.ready || !text.trim()} onClick={() => void run(async () => {
        const rows = text.trim().split('\n')
        if (rows.length !== canSave.length || rows.some(row => !row.trim())) throw Error(tr('请保留识别结果的行数，以便定位原文。'))
        if (await layers.save(page,canSave.map((line,i) => ({...line,text:rows[i]})))) {
          setNotice(tr('已保存，可搜索、划选和翻译本页。'))
        }
      })}>{tr('保存文字层')}</button>}
      {result && <>
        <button className="plain-button" disabled={busy || !text.trim()} onClick={() => void run(async () => {
          await copyText(text); setNotice(tr('已复制'))
        })}>{tr('复制')}</button>
        <button className="primary-button" disabled={busy || !text.trim() || !excerpts || excerpts.busy || (formula && text.includes('$$'))}
          onClick={append}>{tr('追加到笔记')}</button>
      </>}
    </div>
  </Modal>, document.body)
}
