import type {GitFileStatus, GitSyncScope} from './mygo.ts'

export const allChanges: GitSyncScope = {include: [], exclude: [], max_mib: 0}

export function scopePaths(text: string) {
  return [...new Set(text.split(/\r?\n/).map(p => p.trim().replaceAll('\\', '/').replace(/([^/])\/$/, '$1')).filter(Boolean))]
}

export function validScope(value: unknown): value is GitSyncScope {
  if (!value || typeof value !== 'object') return false
  const scope = value as GitSyncScope
  return Number.isInteger(scope.max_mib) && scope.max_mib >= 0 && scope.max_mib <= 1024 &&
    [scope.include, scope.exclude].every(list => Array.isArray(list) && list.every(p =>
      typeof p === 'string' && p.trim() === p && !/[\\:*?\r\n]/.test(p) && !p.includes('\0') &&
      p.split('/').every(part => part && part !== '.' && part !== '..')))
}

// 预览与后端 GitSyncScope.allows 一致。以完整路径段匹配，避免把 notes-old 当成 notes 的子目录。
export function inScope(scope: GitSyncScope, file: Pick<GitFileStatus, 'path' | 'size'>) {
  const matches = (p: string) => file.path === p || file.path.startsWith(p + '/')
  return (!scope.include.length || scope.include.some(matches)) && !scope.exclude.some(matches) &&
    (!scope.max_mib || (file.size ?? 0) <= scope.max_mib * 1048576)
}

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
