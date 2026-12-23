export const unmerged = (code: string) => /^(UU|AA|DD|AU|UA|UD|DU)$/.test(code)

// 只识别完整、非嵌套的 Git 标记。保留未冲突段落的换行符以及 diff3 的原文。
export function conflictParts(text: string) {
  const blocks: {start: number; end: number; left: string; right: string}[] = []
  const pattern = /^<<<<<<< [^\n]*\n([\s\S]*?)^=======\r?\n([\s\S]*?)^>>>>>>> [^\n]*(?:\n|$)/gm
  for (const match of text.matchAll(pattern)) {
    if (/^(<<<<<<< |>>>>>>> )/m.test(match[1] + match[2])) return []
    blocks.push({start: match.index, end: match.index + match[0].length,
      left: match[1].split(/^\|{7} /m)[0], right: match[2]})
  }
  return blocks
}

export function retryDelay(error: string, attempts: number) {
  if (!/^(拉取失败|推送失败)/.test(error) ||
      !/timed out|timeout|超时|network is unreachable|connection (reset|refused|closed)|could not resolve|failed to connect|early eof|temporary failure|error: 5\d\d/i.test(error)) return 0
  return [15, 30, 60][attempts] || 0
}
