// @vitest-environment jsdom
import {act, useRef, useState, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import * as api from '../src/api'
import {Desk, type useDesk} from '../src/desk'
import {setLanguage} from '../src/i18n'
import {Assistant, type PDFIndexResult} from '../src/mygo'
import {PdfCard} from '../src/PdfCard'
import * as runtime from '../src/pdfRuntime'
import {PdfNavigation, type PdfNavigator} from '../src/PdfNavigation'
import {PdfRecognition, usePdfLayers} from '../src/PdfRecognition'
import {usePdfImport} from '../src/PdfImport'
import {useCardDrag} from '../src/WalkLayer'
import type {Walk} from '../src/useWalk'
import {SelectionBubble, TextActions, TranslateSelection} from '../src/AuxiliaryModel'

let root:Root, client:QueryClient
const setIssue = vi.fn()
const render = (ui:ReactNode, vault='one') => act(async () => {
  const desk = {root:vault,prefs:{folder:'assets'},setIssue} as unknown as ReturnType<typeof useDesk>
  root.render(<QueryClientProvider client={client}><Desk value={desk}>{ui}</Desk></QueryClientProvider>)
})
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
const button = (text:string) => Array.from(document.querySelectorAll('button')).find(b=>b.textContent===text)!
const click = (text:string) => act(async () => button(text).click())
const settings = {configured:false,model:'',base_url:''}
function deferred<T>() {
  let resolve!:(value:T)=>void, reject!:(error:Error)=>void
  const promise = new Promise<T>((ok,fail)=>{ resolve=ok; reject=fail })
  return {promise,resolve,reject}
}

beforeEach(() => {
  setLanguage('zh-CN')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  HTMLDialogElement.prototype.showModal = function () { this.open=true }
  HTMLDialogElement.prototype.close = function () { this.open=false }
  client = new QueryClient()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  setIssue.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('PDF and runtime start before iframe load, and backlinks wait for the initialized reader', async () => {
  const file = deferred<Uint8Array>(), engine = deferred<Awaited<ReturnType<typeof runtime.loadPdfRuntime>>>()
  const handle = {set_marks:vi.fn(), set_appearance:vi.fn(), search_quote:vi.fn(), jump:vi.fn()}
  const opened = deferred<typeof handle>()
  const bytes = vi.spyOn(api,'pdfBytes').mockReturnValue(file.promise)
  const compile = vi.spyOn(runtime,'loadPdfRuntime').mockReturnValue(engine.promise)
  const grep = vi.spyOn(api,'post').mockReturnValue(new Promise(() => {}))
  vi.spyOn(api,'annotations').mockResolvedValue({path:'book.pdf', hash:'', items:[]})
  await render(<PdfCard groupId="test" path="book.pdf" active onActivate={vi.fn()} onPage={vi.fn()} />)
  expect(bytes).toHaveBeenCalledTimes(1)
  expect(compile).toHaveBeenCalledTimes(1)
  expect(grep).not.toHaveBeenCalled()
  const status = () => document.querySelector('.pdf-status')?.textContent
  expect(status()).toBe('正在读取 PDF…')
  await act(async () => bytes.mock.calls[0][4]!(2, 5))
  expect(status()).toContain('40%')
  const frame = document.querySelector('iframe')!
  const openPdf = vi.fn<(...args:unknown[]) => typeof opened.promise>().mockReturnValue(opened.promise)
  // jsdom's iframe rejects the parent realm's AbortSignal.
  Object.defineProperty(frame, 'contentWindow', {value:Object.assign(new EventTarget(), {openPdf})})
  await act(async () => { frame.dispatchEvent(new Event('load')) })
  const data = Uint8Array.of(37, 80, 68, 70, 255)
  await act(async () => file.resolve(data))
  expect(status()).toBe('正在加载阅读器…')
  expect(openPdf).not.toHaveBeenCalled()
  await act(async () => engine.resolve({module:new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0)), fonts:new Uint8Array(), cmaps:new Uint8Array()}))
  expect(openPdf).toHaveBeenCalledTimes(1)
  expect(openPdf.mock.calls[0][0]).toBe(data)
  expect((openPdf.mock.calls[0].at(-1) as typeof runtime.loadPdfRuntime)()).toBe(engine.promise)
  expect(status()).toBe('正在打开 PDF…')
  expect(grep).not.toHaveBeenCalled()
  await act(async () => opened.resolve(handle))
  expect(grep).toHaveBeenCalledWith('query', expect.objectContaining({mode:'grep'}), expect.any(AbortSignal))
  expect(handle.set_marks).toHaveBeenCalled()
  expect(handle.set_appearance).toHaveBeenCalledWith(false)
})

test.each([true,false])('two simultaneous bookmarks stay independent with randomUUID available = %s', async available => {
  vi.spyOn(Date, 'now').mockReturnValue(12345)
  if (!available) vi.stubGlobal('crypto', {getRandomValues:crypto.getRandomValues.bind(crypto)})
  const reader = {outline:()=>[]} as unknown as PdfNavigator
  const pane = (page:number,bookmarkKey:string) => <PdfNavigation {...{reader,bookmarkKey,page}} top={0} count={3}
    mode="bookmarks" change={vi.fn()} marks={[]} links={[]} flash={vi.fn()} follow={vi.fn()} />
  await render(<>{pane(1,'book')}{pane(2,'book')}{pane(1,'other')}</>)
  const panes = Array.from(document.querySelectorAll<HTMLElement>('.pdf-nav'))
  const titles = () => panes.map(p=>Array.from(p.querySelectorAll('.pdf-heading-link span'),el=>el.textContent))
  const control = (n:number,selector:string) => panes[n].querySelector<HTMLButtonElement>(selector)!
  await act(async () => { for (const i of [0,1]) control(i,'.pdf-bookmark-add').click() })
  await act(async () => { for (const i of [0,1]) control(i,'[type=submit]').click() })
  await settle()
  expect(titles()).toEqual([['第 1 页','第 2 页'],['第 1 页','第 2 页'],[]])
  await act(async () => control(0,'[aria-label="编辑书签"]').click())
  const input = panes[0].querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'Intro')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await act(async () => control(0,'[type=submit]').click())
  await settle()
  expect(titles()[1][0]).toBe('Intro')
  await act(async () => control(1,'[aria-label="删除书签"]').click())
  await settle()
  expect(titles()).toEqual([['第 2 页'],['第 2 页'],[]])
  expect(JSON.parse(localStorage.getItem('book')!)).toEqual([expect.objectContaining({page:2})])
})

test('OCR retains edits through failed reads and checks the refreshed page before claiming success', async () => {
  const reader = {set_ocr:vi.fn()}
  const line = {text:'Scan',x0:0,y0:0,x1:1,y1:1}
  const initial = deferred<PDFIndexResult>()
  vi.spyOn(Assistant,'settings').mockResolvedValue(settings)
  vi.spyOn(Assistant.recognize,'with').mockReturnValue(async ()=>({text:'Scan',lines:[line]}))
  const index = vi.spyOn(api,'pdfIndex').mockReturnValueOnce(initial.promise).mockResolvedValue({})
  function Scan() {
    const layers = usePdfLayers('one','book.pdf','v1',2,reader)
    return <PdfRecognition root="one" path="book.pdf" layers={layers} close={vi.fn()}
      scan={{whole:true,empty:true,page:1,rect:[],image:'scan.png'}} />
  }
  await render(<Scan />)
  await click('开始识别')
  const text = document.querySelector<HTMLTextAreaElement>('[aria-label="识别结果"]')!
  const repeat = deferred<{text:string;lines:typeof line[]}>()
  vi.mocked(Assistant.recognize.with).mockReturnValueOnce(()=>repeat.promise)
  await click('开始识别')
  expect(text.readOnly).toBe(true)
  await act(async () => repeat.resolve({text:'Scan',lines:[line]}))
  expect(text.readOnly).toBe(false)
  expect(document.body.textContent).toContain('正在读取文字层')
  expect(button('保存文字层').disabled).toBe(true)
  await act(async () => initial.reject(Error('offline')))
  await settle()
  expect(document.body.textContent).toContain('offline')
  await click('重试')
  await settle()
  expect(button('保存文字层').disabled).toBe(false)
  index.mockResolvedValueOnce({}).mockRejectedValueOnce(Error('refresh failed'))
  await click('保存文字层')
  await settle()
  expect(document.body.textContent).toContain('refresh failed')
  expect(document.body.textContent).not.toContain('可搜索')
  await click('重试')
  await settle()
  await click('保存文字层')
  await settle()
  expect(document.body.textContent).toContain('未能确认')
  expect(document.body.textContent).not.toContain('可搜索')
  const saving = deferred<PDFIndexResult>()
  index.mockReturnValueOnce(saving.promise).mockResolvedValueOnce({layers:[{page:1,lines:[line]}]})
  await click('保存文字层')
  expect(text.readOnly).toBe(true)
  await act(async () => saving.resolve({}))
  await settle()
  expect(text.readOnly).toBe(false)
  expect(reader.set_ocr).toHaveBeenCalledWith(1,['Scan'],expect.any(Float32Array))
  expect(document.body.textContent).toContain('可搜索')
})

test('an unmounted import stops after the in-flight upload and reports the original vault and failures', async () => {
  const created = vi.fn()
  const walk = {group:{id:'default'},created} as unknown as Walk
  function Import() { return usePdfImport(walk).button }
  const pending = deferred<string>()
  const upload = vi.spyOn(api,'uploadAsset').mockRejectedValueOnce(Error('bad file')).mockReturnValue(pending.promise)
  const invalidate = vi.spyOn(client,'invalidateQueries')
  await render(<Import key="one" />)
  const input = document.querySelector('input')!
  Object.defineProperty(input,'files',{value:['bad','good','skip'].map(s=>new File(['abc'],s+'.pdf'))})
  await act(async () => {
    input.dispatchEvent(new Event('change',{bubbles:true}))
    await vi.waitFor(()=>expect(upload).toHaveBeenCalledTimes(2))
  })
  await render(<Import key="two" />,'two')
  await act(async () => pending.resolve('assets/good.pdf'))
  expect(upload).toHaveBeenCalledTimes(2)
  expect(created).not.toHaveBeenCalled()
  expect(invalidate).toHaveBeenCalledWith({queryKey:['pdf-index','one']})
  expect(setIssue).toHaveBeenCalledWith(expect.stringMatching(/one.*1\/3.*\nbad.pdf.*bad file/))
})

test('overlapping headers ignore clicks and jitter, including a drop before the next paint', async () => {
  const frame = vi.fn((callback:FrameRequestCallback)=>{callback(0);return 1})
  vi.stubGlobal('requestAnimationFrame',frame)
  vi.stubGlobal('cancelAnimationFrame',vi.fn())
  const el = document.createElement('div')
  const drop = {find:vi.fn(()=>({el,attr:'data-tab-drop-target' as const})),commit:vi.fn()}
  function Card() {
    const ref = useRef<HTMLDivElement>(null)
    const frame = useCardDrag(ref,{x:0,y:0,w:100,h:100},{minW:1,minH:1,maxW:500,maxH:500},vi.fn(),undefined,drop)
    return <div id="card" ref={ref} onPointerDown={e=>frame.down(e)} {...frame.bind} />
  }
  await render(<Card />)
  const card = document.querySelector<HTMLElement>('#card')!
  card.setPointerCapture = vi.fn()
  Object.defineProperty(card,'offsetWidth',{value:100})
  vi.spyOn(card,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,100,100))
  const pointer = (type:string,x:number) => card.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:x,pointerId:1}))
  pointer('pointerdown',10)
  pointer('pointerup',10)
  pointer('pointerdown',10)
  pointer('pointermove',15)
  pointer('pointerup',15)
  expect(drop.find).not.toHaveBeenCalled()
  expect(drop.commit).not.toHaveBeenCalled()
  pointer('pointerdown',10)
  pointer('pointerup',16)
  expect(drop.commit).toHaveBeenCalledWith(el)
  pointer('pointerdown',10)
  pointer('pointermove',16)
  expect(el.hasAttribute('data-tab-drop-target')).toBe(true)
  pointer('pointercancel',16)
  expect(el.hasAttribute('data-tab-drop-target')).toBe(false)
  expect(drop.commit).toHaveBeenCalledTimes(1)
})

test('translation waits for settings and requires an accessible first-send acknowledgement per vault', async () => {
  const config = deferred<typeof settings>()
  vi.spyOn(Assistant,'settings').mockReturnValueOnce(config.promise).mockResolvedValue(settings)
  const send = vi.fn(async ()=>'translated')
  vi.spyOn(Assistant.translatePublic,'with').mockReturnValue(send)
  function Toolbar({vault}:{vault:string}) {
    const [open,set] = useState(false)
    return <>
      <TranslateSelection root={vault} selected open={open} toggle={()=>set(!open)} />
      {open && <SelectionBubble root={vault} source="sample" close={()=>set(false)} />}
    </>
  }
  const translate = () => document.querySelector<HTMLButtonElement>('.translate-selection')!
  await render(<Toolbar vault="one" />)
  expect(translate().disabled).toBe(true)
  await act(async () => config.resolve(settings))
  await settle()
  const toggle = async () => { await act(async () => translate().click()); await settle() }
  await toggle()
  const confirm = '发送至 MyMemory'
  expect(document.getElementById(button(confirm).getAttribute('aria-describedby')!)?.textContent).toContain('MyMemory 可能长期保存选文')
  await click('取消')
  await toggle()
  expect(send).not.toHaveBeenCalled()
  await click(confirm)
  await settle()
  expect(send).toHaveBeenCalledTimes(1)
  await toggle()
  await toggle()
  expect(send).toHaveBeenCalledTimes(2)
  await render(<Toolbar key="two" vault="two" />,'two')
  await settle()
  await toggle()
  expect(button(confirm)).toBeDefined()
  expect(send).toHaveBeenCalledTimes(2)
})

test('a failed settings lookup cannot turn an editor action into a public send',async()=>{
  vi.spyOn(Assistant,'settings').mockRejectedValueOnce(Error('settings unavailable'))
    .mockResolvedValueOnce({...settings,configured:true,model:'private',base_url:'local'})
  const send = vi.spyOn(Assistant.translatePublic,'with')
  await render(<TextActions root="editor" />)
  await act(async()=>document.querySelector('button')!.click())
  expect(document.querySelector('[role=alert]')?.textContent).toContain('settings unavailable')
  expect(document.querySelector('.auxiliary-submit')).toBeNull()
  await click('重试')
  expect(document.querySelector('.auxiliary-submit')?.textContent).toContain('private')
  expect(send).not.toHaveBeenCalled()
})
