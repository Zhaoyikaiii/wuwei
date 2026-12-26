export interface PdfRaster {
  crop(page: number, rect: Float32Array): ImageData
}

export function pngCrop(reader: PdfRaster, page: number, rect: Float32Array = new Float32Array()) {
  const image = reader.crop(page, rect)
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  const url = canvas.toDataURL('image/png')
  if (!url.startsWith('data:image/png;base64,')) throw Error('PNG encoding failed')
  return url
}
