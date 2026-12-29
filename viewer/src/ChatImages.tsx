import {useEffect, useRef, useState, type ClipboardEvent, type DragEvent} from 'react'
import {tr} from './i18n'
import {Icon} from './Icon'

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

export function useChatImages(images: string[] = [], edit?: ImageEdit, disabled = false) {
  const picker = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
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
      {images.map((data,i) => <button type="button" key={i} disabled={loading || disabled} aria-label={tr('移除图片 {0}', i+1)}
        onClick={() => { setError(''); edit(images.filter((_,index) => index !== i)) }}>
        <img src={'data:image/jpeg;base64,'+data} alt={tr('图片 {0}', i+1)}/><Icon name="close"/>
      </button>)}
    </div>}
    {loading && <span role="status">{tr('正在处理图片…')}</span>}
    {error && <span role="alert">{error}</span>}
  </>
  const camera = edit && window.matchMedia?.('(pointer: coarse)').matches
    ? {label: tr('拍照'), disabled: locked, run: () => pick(true)} : undefined
  return {strip, button, loading, events, camera}
}

const styles = `
.photos-strip { display:flex; gap:10px; padding:4px 0; align-items:center }
.photos-strip button { position:relative; padding:0; border-radius:var(--aui-radius); overflow:hidden }
.photos-strip img { display:block; width:60px; height:60px; object-fit:cover }
.photos-strip .icon { position:absolute; top:2px; right:2px; width:20px; height:20px; padding:2px; background:var(--aui-panel); color:var(--aui-ink); border-radius:var(--aui-radius) }
.photos-add { display:grid; place-items:center; flex:none; width:40px; height:40px; color:var(--aui-nav) }
.photos-add:enabled:hover { background:var(--aui-row-hover); border-radius:var(--aui-radius) }
`
