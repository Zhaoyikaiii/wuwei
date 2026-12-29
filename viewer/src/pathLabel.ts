// Count wide characters as two mono cells. Keep the original string for opening,
// searching and tooltips, including its drive, separators and trailing slash.
const cells = (char: string) => /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]|\p{Extended_Pictographic}/u.test(char) ? 2 : 1
const width = (text: string) => Array.from(text).reduce((n, char) => n + cells(char), 0)

// Inbox summaries may contain a working directory, a file, or a human message.
export function looksLikePath(text: string) {
  if (/[\r\n]|^[a-z]+:\/\//i.test(text)) return false
  return /^(?:[a-z]:[\\/]|(?:~|\.{1,2})?[\\/]|[^\s\\/]+[\\/](?:\S+$|.*\.[\w-]+$))/i.test(text)
}

export function formatPath(path: string, budget = 44) {
  if (width(path) <= budget) return path
  if (budget <= 1) return '…'
  const parts = [...path.matchAll(/[^\\/]+[\\/]*/g)]
  const first = parts[0]
  const last = parts.at(-1)
  if (first && last && parts.length > 2) {
    const head = path.slice(0, first.index + first[0].length)
    const gap = '…' + head.at(-1)
    const tail = path.slice(parts.at(-2)!.index)
    for (const short of [head + gap + tail, head + gap + last[0], gap + tail, gap + last[0]]) {
      if (width(short) <= budget) return short
    }
  }
  // An unusually long filename still needs a recognizable ending and extension.
  const chars = Array.from(path)
  let left = 0, right = chars.length, room = budget - 1
  while (left < right && room - cells(chars[left]) >= (budget - 1) * 0.65) room -= cells(chars[left++])
  while (right > left && room >= cells(chars[right - 1])) room -= cells(chars[--right])
  return chars.slice(0, left).join('') + '…' + chars.slice(right).join('')
}
