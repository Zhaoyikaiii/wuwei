// 普通配置按最长公共子序列对齐。大文件保留共同前后缀，中间直接并排，限制内存和计算量。
export function agentFileDiff(left: string, right: string) {
  const a = left.split('\n'), b = right.split('\n')
  const rows: {left?: string; right?: string; changed: boolean}[] = []
  let i = 0, j = 0, endA = a.length, endB = b.length
  function same() { rows.push({left: a[i++], right: b[j++], changed: false}) }
  function edits(x: number, y: number) {
    while (i < x || j < y) rows.push({left: i < x ? a[i++] : undefined, right: j < y ? b[j++] : undefined, changed: true})
  }
  while (i < endA && j < endB && a[i] === b[j]) same()
  while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const h = endA - i, w = endB - j
  if (h && w && (h + 1) * (w + 1) <= 1_000_000) {
    const lengths = new Uint32Array((h + 1) * (w + 1))
    const start = i
    const at = (x: number, y: number) => (x - start) * (w + 1) + y - start
    for (let x = endA - 1; x >= i; x--) {
      for (let y = endB - 1; y >= j; y--) {
        lengths[at(x, y)] = a[x] === b[y] ? lengths[at(x + 1, y + 1)] + 1
          : Math.max(lengths[at(x + 1, y)], lengths[at(x, y + 1)])
      }
    }
    let x = i, y = j
    while (x < endA && y < endB) {
      if (a[x] === b[y]) { edits(x, y); same(); x++; y++ }
      else if (lengths[at(x + 1, y)] >= lengths[at(x, y + 1)]) x++
      else y++
    }
  }
  edits(endA, endB)
  while (i < a.length) same()
  return rows
}
