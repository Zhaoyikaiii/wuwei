import {useEffect, useRef, useState, type ClipboardEvent, type DragEvent} from 'react'
import {useQueries} from '@tanstack/react-query'
import {getSessionImage, type PersonalExecution} from './api'
import {tr} from './i18n'
import {Icon} from './Icon'
import {Modal} from './Search'

// The in-memory draft owns compressed JPEGs only. Neither camera metadata
// nor user-controlled file names are forwarded to another machine.
export type ImageEdit = (images: string[]) => void

async function photo(file: File) {
  if (file.size > 32 * 1024 * 1024 || !file.type.startsWith('image/') || file.type.includes('svg')) throw Error()
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    const {naturalWidth:w, naturalHeight:h} = image
    if (!w || !h) throw Error()
    const canvas = document.createElement('canvas')
    const brush = canvas.getContext('2d')!
    for (let limit = 2200; limit >= 800; limit -= 350) {
      const scale = Math.min(1, limit / Math.max(w, h))
      canvas.width = Math.max(1, Math.round(w * scale))
      canvas.height = Math.max(1, Math.round(h * scale))
      brush.fillStyle = 'white'
      brush.fillRect(0, 0, canvas.width, canvas.height)
      brush.drawImage(image, 0, 0, canvas.width, canvas.height)
      const encoded = canvas.toDataURL('image/jpeg', .88).split(',')[1]
      if (encoded && encoded.length <= 2 * 1024 * 1024) return encoded
    }
    throw Error()
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

export function ImageLightbox({images, index, onSelect, onClose}: {
  images: string[]
  index: number
  onSelect: (index: number) => void
  onClose: () => void
}) {
  const safeIndex = Math.max(0, Math.min(index, images.length - 1))
  const current = images[safeIndex]
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (images.length < 2) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        onSelect((safeIndex - 1 + images.length) % images.length)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        onSelect((safeIndex + 1) % images.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [images.length, safeIndex, onSelect])
  if (!current) return null
  return <Modal title={tr('预览图片 {0}', safeIndex + 1)} close={onClose} className="photo-lightbox">
    <style href="chat-images" precedence="default">{styles}</style>
    <div className="photo-lightbox-head">
      <span className="ui-meta">{safeIndex + 1} / {images.length}</span>
      <div className="photo-lightbox-actions">
        {images.length > 1 && <>
          <button type="button" className="icon-button" aria-label={tr('上一张')}
            onClick={() => onSelect((safeIndex - 1 + images.length) % images.length)}>
            <Icon name="left"/>
          </button>
          <button type="button" className="icon-button" aria-label={tr('下一张')}
            onClick={() => onSelect((safeIndex + 1) % images.length)}>
            <Icon name="right"/>
          </button>
        </>}
        <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={onClose}>
          <Icon name="close"/>
        </button>
      </div>
    </div>
    <div className="photo-lightbox-stage" onClick={onClose}>
      <img src={'data:image/jpeg;base64,' + current} alt={tr('图片 {0}', safeIndex + 1)}
        onClick={e => e.stopPropagation()}/>
    </div>
  </Modal>
}

export function SessionImages({message, session}: {
  message: {images?: string[]; files?: string[]}; session?: PersonalExecution
}) {
  if (message.images?.length) return <ChatImageGallery images={message.images}/>
  if (!message.files?.length || !session?.created_ms) return null
  return <SavedImages id={session.agent.id} created={session.created_ms} files={message.files}/>
}

function SavedImages({id, created, files}: {id:string; created:number; files:string[]}) {
  const anchor = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (visible || !anchor.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setVisible(true)
    }, {rootMargin:'200px'})
    observer.observe(anchor.current)
    return () => observer.disconnect()
  }, [visible])
  const photos = useQueries({queries:files.map(file => ({
    queryKey:['session-image', id, created, file], enabled:visible, staleTime:Infinity, gcTime:30_000, retry:false,
    queryFn:({signal}: {signal:AbortSignal}) => getSessionImage(id, created, file, signal),
  }))})
  return <div ref={anchor} className="photo-saved">
    <style href="chat-images" precedence="default">{styles}</style>
    {photos.some(p => p.isPending) ? <span role="status">{tr('正在加载图片…')}</span> : <>
      <ChatImageGallery images={photos.flatMap(p => p.data ? [p.data] : [])}/>
      {photos.some(p => p.isError) && <button type="button" className="text-button"
        onClick={() => photos.forEach(p => { if (p.isError) void p.refetch() })}>{tr('图片不可用')} · {tr('重试')}</button>}
    </>}
  </div>
}

export function ChatImageGallery({images}: {images?: string[]}) {
  const [preview, setPreview] = useState<number>()
  if (!images?.length) return null
  return <>
    <style href="chat-images" precedence="default">{styles}</style>
    <div className="photo-gallery">
      {images.map((data, i) => <button key={i} type="button" className="photo-gallery-item"
        aria-label={tr('预览图片 {0}', i + 1)} onClick={() => setPreview(i)}>
        <img src={'data:image/jpeg;base64,' + data} alt={tr('图片 {0}', i + 1)}/>
      </button>)}
    </div>
    {preview != null && <ImageLightbox images={images} index={preview} onSelect={setPreview} onClose={() => setPreview(undefined)}/>}
  </>
}

export function useChatImages(images: string[] = [], edit?: ImageEdit, disabled = false) {
  const picker = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<number>()
  const latest = useRef(edit)
  useEffect(() => {
    latest.current = edit
    return () => { latest.current = undefined }
  }, [edit])

  async function add(files: File[]) {
    if (!edit || disabled || loading || !files.length) return
    if (images.length + files.length > 3) return setError(tr('每次最多发送 3 张图片'))
    setError('')
    setLoading(true)
    try {
      const next = [...images]
      for (const file of files) next.push(await photo(file))
      latest.current?.(next)
    } catch {
      setError(tr('无法读取图片，请换用 32 MB 以内的照片或截图'))
    } finally {
      setLoading(false)
    }
  }

  const events = !edit ? {} : {
    onPaste(event: ClipboardEvent) {
      const photos = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
      if (photos.length) { event.preventDefault(); void add(photos) }
    },
    onDragOver(event: DragEvent) {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      event.stopPropagation()
      void add(Array.from(event.dataTransfer.files))
    },
  }
  function pick(camera = false) {
    const input = picker.current
    if (!input) return
    input.multiple = !camera
    if (camera) input.setAttribute('capture', 'environment')
    else input.removeAttribute('capture')
    input.click()
  }
  const label = tr('添加图片')
  const locked = loading || disabled || images.length >= 3
  const button = edit && <button type="button" className="photos-add" aria-label={label} title={label} onClick={() => pick()} disabled={locked}>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="1.7"/><path d="m4 18 5-5 3 3 4-5 5 6"/>
    </svg>
  </button>
  const strip = edit && <>
    <style href="chat-images" precedence="default">{styles}</style>
    <input hidden type="file" accept="image/*" multiple ref={picker} disabled={locked} onChange={event => {
      void add(Array.from(event.currentTarget.files ?? []))
      event.currentTarget.value = ''
    }}/>
    {!!images.length && <div className="photos-strip">
      {images.map((data,i) => <div className="photo-thumb" key={i}>
        <button type="button" className="photo-remove" disabled={loading || disabled} aria-label={tr('移除图片 {0}', i+1)}
          onClick={() => { setError(''); if (preview != null) setPreview(undefined); edit(images.filter((_,index) => index !== i)) }}>
          <Icon name="close"/>
        </button>
        <button type="button" className="photo-open" aria-label={tr('预览图片 {0}', i+1)} title={tr('预览图片 {0}', i+1)}
          onClick={() => setPreview(i)}>
          <img src={'data:image/jpeg;base64,'+data} alt={tr('图片 {0}', i+1)}/>
        </button>
      </div>)}
    </div>}
    {preview != null && images.length > 0 && <ImageLightbox images={images} index={preview} onSelect={setPreview} onClose={() => setPreview(undefined)}/>}
    {loading && <span role="status">{tr('正在处理图片…')}</span>}
    {error && <span role="alert">{error}</span>}
  </>
  const camera = edit && window.matchMedia?.('(pointer: coarse)').matches
    ? {label: tr('拍照'), disabled: locked, run: () => pick(true)} : undefined
  return {strip, button, loading, events, camera}
}

const styles = `
.photos-strip { display:flex; gap:10px; padding:4px 0; align-items:center }
.photo-thumb { position:relative; width:60px; height:60px; border-radius:var(--aui-radius); overflow:hidden; background:var(--aui-panel) }
.photo-open { display:block; width:100%; height:100%; padding:0; border-radius:0 }
.photo-open img { display:block; width:60px; height:60px; object-fit:cover }
.photo-remove { position:absolute; top:2px; right:2px; z-index:2; width:20px; height:20px; padding:2px; display:grid; place-items:center; background:var(--aui-panel); color:var(--aui-ink); border-radius:var(--aui-radius) }
.photo-remove:hover:enabled { background:var(--aui-control) }
.photo-remove .icon { width:14px; height:14px }
.photos-add { display:grid; place-items:center; flex:none; width:40px; height:40px; color:var(--aui-nav) }
.photos-add:enabled:hover { background:var(--aui-row-hover); border-radius:var(--aui-radius) }
.photo-saved { min-height:88px; font-size:var(--aui-text-sm); color:var(--aui-nav) }
.photo-gallery { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px }
.photo-gallery-item { padding:0; width:88px; height:88px; border-radius:var(--aui-radius); overflow:hidden; background:var(--aui-panel) }
.photo-gallery-item img { display:block; width:100%; height:100%; object-fit:cover }
.photo-lightbox { width:min(92vw,1080px); max-height:90dvh; padding:0; overflow:hidden; background:var(--aui-surface); border-radius:var(--aui-radius-lg) }
.photo-lightbox[open] { display:flex; flex-direction:column }
.photo-lightbox-head { display:flex; align-items:center; justify-content:space-between; gap:10px; height:44px; padding:0 12px 0 16px; border-bottom:1px solid var(--aui-border); color:var(--aui-muted) }
.photo-lightbox-actions { display:flex; align-items:center; gap:4px }
.photo-lightbox-stage { flex:1; min-height:0; display:grid; place-items:center; padding:16px; overflow:auto; background:var(--aui-shell) }
.photo-lightbox-stage img { display:block; max-width:100%; max-height:calc(90dvh - 76px); object-fit:contain; border-radius:var(--aui-radius) }
`
