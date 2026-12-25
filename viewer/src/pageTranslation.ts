// Model requests count Unicode characters. MyMemory counts UTF-8 bytes.
// Prefer sentence boundaries, then whitespace, and never split a surrogate pair.
export function pageChunks(text: string, publicService: boolean) {
  const limit = publicService ? 500 : 16000
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let used = 0, end = start, sentence = start, word = start
    while (end < text.length) {
      const cp = text.codePointAt(end)!
      used += !publicService || cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
      if (used > limit) break
      const char = String.fromCodePoint(cp)
      end += char.length
      if (/\s/u.test(char)) word = end
      if (/[。！？\n]/u.test(char) || (/[.!?]/.test(char) && /\s/u.test(text[end]))) sentence = end
    }
    if (end < text.length) {
      const half = (start + end) / 2
      if (sentence >= half) end = sentence
      else if (word >= half) end = word
    }
    const chunk = text.slice(start, end).trim()
    if (chunk) chunks.push(chunk)
    start = end
  }
  return chunks
}
