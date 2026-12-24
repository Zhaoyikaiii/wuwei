import type {Annotation} from './mygo'
import {colors, markColor, outdated} from './annotationModel.ts'

// Copy only the page-space rectangles and their list indices into WASM.
export function packPdfMarks(marks: Annotation[], flash?: string, hash?: string) {
  const data = new Float32Array(marks.reduce((n, m) => n + (outdated(m, hash) ? 0 : (m.lines?.length ?? 0) / 5 * 7), 0))
  let at = 0
  marks.forEach((mark, index) => {
    if (!mark.lines || outdated(mark, hash)) return
    const {lines} = mark
    const color = colors.findIndex(c => c === markColor(mark))
    for (let i = 0; i < lines.length; i += 5) {
      data[at++] = index
      data[at++] = color + (mark.id === flash ? 4 : 0)
      data.set(lines.slice(i, i + 5), at)
      at += 5
    }
  })
  return data
}
