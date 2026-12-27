import {useQueryClient} from '@tanstack/react-query'
import {useLayoutEffect, useRef, useState, type DragEvent} from 'react'
import {errorText, uploadAsset} from './api'
import {canvasPoint} from './boardGeometry'
import {useDesk} from './desk'
import {Icon} from './Icon'
import {tr} from './i18n'
import {isPdf} from './pdf'
import type {Walk} from './useWalk'

function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function usePdfImport(walk: Walk) {
  const client = useQueryClient()
  const {root, prefs, setIssue} = useDesk()
  const [progress, setProgress] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // The canvas can unmount on a vault switch while an upload is in flight.
  const current = useRef(0)
  useLayoutEffect(() => () => { current.current++ }, [root, walk.group.id])

  async function add(files: FileList, point?: {x:number; y:number}) {
    const pdfs = Array.from(files).filter(f => isPdf(f.name))
    if (progress || !pdfs.length) return
    const scope = current.current
    const errors = []
    let count = 0, uploaded = 0
    for (const file of pdfs) {
      if (scope !== current.current) break
      setProgress(tr('导入 PDF · {0}/{1}', ++count, pdfs.length))
      try {
        if (file.size > 32 * 1024 * 1024) throw Error(tr('附件上限为 32 MiB'))
        const data = await encode(file)
        if (scope !== current.current) break
        const name = file.name.replace(/[\\:?#|[\]\r\n]/g, '_')
        const path = await uploadAsset(root, prefs.folder, name, data)
        uploaded++
        if (scope !== current.current) break
        walk.created(path, {point})
        if (point) point = {x:point.x + 40, y:point.y + 40}
      } catch (e) { errors.push(file.name + ' · ' + errorText(e)) }
    }
    setProgress('')
    if (uploaded) {
      const filter = {queryKey:['pdf-index', root]}
      // An initial scan without cached data would otherwise ignore invalidation.
      await client.cancelQueries(filter)
      void client.invalidateQueries(filter)
    }
    if (scope !== current.current) {
      const summary = tr('已切换工作区 · {0} 已导入 {1}/{2} 个 PDF', root, uploaded, pdfs.length)
      const details = errors.slice(0,3)
      if (errors.length > details.length) details.push('+' + (errors.length - details.length))
      setIssue([summary,...details].join('\n'))
    } else if (errors.length) setIssue(errors.join('\n'))
  }

  return {
    drop: {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = progress ? 'none' : 'copy'
      },
      onDrop: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        const box = e.currentTarget.getBoundingClientRect()
        const cam = walk.camera.current?.cam
        void add(e.dataTransfer.files, cam && canvasPoint(cam, e.clientX - box.left - box.width/2, e.clientY - box.top - box.height/2))
      },
    },
    button: <>
      <input ref={input} hidden type="file" multiple accept=".pdf,application/pdf" onChange={e => {
        if (e.target.files) void add(e.target.files)
        e.target.value = ''
      }} />
      <button className="icon-button" title={tr('导入 PDF')} aria-label={tr('导入 PDF')} disabled={!!progress}
        onClick={() => input.current?.click()}><Icon name="importPdf" /></button>
    </>,
    progress,
  }
}
