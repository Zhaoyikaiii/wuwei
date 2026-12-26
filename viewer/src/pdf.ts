// Only canvas keys can have a view suffix. Files, links and annotations always use the vault path.
export const pdfPath = (key: string) => key.replace(/(\.pdf)#view=\d+$/i, '$1')
export const isPdf = (key: string) => /\.pdf$/i.test(pdfPath(key))
export const pdfTitle = (key: string) => key.replace(/(\.pdf)#view=(\d+)$/i, '$1 · $2')

// Keep the vault path as the card identity. Only the reading position changes
// when another citation points at a different page of the same book.
export function pdfLink(origin: string, raw: string, wiki: boolean): string | undefined {
  const [url, fragment] = raw.split('#')
  let name = url.split('?')[0]
  if (!wiki) {
    try { name = decodeURIComponent(name) } catch { return }
  }
  if (!isPdf(name) || /^(?:[a-z][\w+.-]*:|\/\/)|[\\\0\r\n]/i.test(name)) return
  const relative = !name.startsWith('/') && (!wiki || /^\.\.?\//.test(name))
  const parts = relative ? origin.split('/').slice(0, -1) : []
  for (const part of name.split('/')) {
    if (part === '..') { if (!parts.pop()) return }
    else if (part && part !== '.') parts.push(part)
  }
  const page = new URLSearchParams(fragment).get('page')
  const suffix = page && /^[1-9]\d{0,8}$/.test(page) ? '#page=' + page : ''
  return parts.join('/') + suffix
}
