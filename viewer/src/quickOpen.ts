import {fuzzyFindNotesByName, type NamedNoteMatch} from './cardSpatial.ts'
import type {GlobalNode} from './globalTypes.ts'
import type {SchemaView} from './vault.ts'

export type FileViewTab =
  | {kind: 'view'; view: SchemaView}
  | {kind: 'all'}

export function buildFileViewTabs(views: readonly SchemaView[]): FileViewTab[] {
  if (!views.length) return [{kind: 'all'}]
  return [...views.map((view) => ({kind: 'view' as const, view})), {kind: 'all' as const}]
}

export function initialFileViewIndex(views: readonly SchemaView[], preferredName?: string): number {
  if (!views.length) return 0
  if (preferredName) {
    const idx = views.findIndex((v) => v.name === preferredName)
    if (idx >= 0) return idx
  }
  return 0
}

export function stepFileViewIndex(current: number, count: number, reverse = false): number {
  if (count <= 1) return 0
  return (current + (reverse ? -1 : 1) + count) % count
}

export function selectFileViewMatches(
  nodes: readonly GlobalNode[],
  nodeByPath: ReadonlyMap<string, GlobalNode>,
  viewPaths: readonly string[] | undefined,
  query: string,
  openPaths: ReadonlySet<string> = new Set(),
  limit = 80,
): NamedNoteMatch[] {
  if (viewPaths === undefined) {
    return fuzzyFindNotesByName(nodes, query, openPaths, limit)
  }
  const seen = new Set<string>()
  const scoped: GlobalNode[] = []
  for (const p of viewPaths) {
    if (seen.has(p)) continue
    const node = nodeByPath.get(p)
    if (!node) continue
    seen.add(p)
    scoped.push(node)
  }
  if (!query.trim()) {
    return scoped.slice(0, limit).map((node) => ({node, isOpen: openPaths.has(node.path), score: 0}))
  }
  return fuzzyFindNotesByName(scoped, query, openPaths, limit)
}

export function quickOpen(nodes: GlobalNode[], term: string, filter: string) {
  const phrase = term.toLowerCase().trim(), words = [...new Set(phrase.split(/\s+/))]
  if (words.length < 2 || words.length > 8) return []
  const groups: GlobalNode[][] = [[], [], []]
  for (const node of nodes) {
    if (filter && node.node_type !== filter) continue
    const title = node.title.toLowerCase()
    if (!words.some((w) => title.includes(w))) continue
    let group = 0
    if (!title.includes(phrase)) {
      group = 1
      const path = node.path.toLowerCase()
      if (!words.every((w) => title.includes(w) || path.includes(w))) continue
      if (!words.every((w) => title.includes(w))) group = 2
    }
    if (groups[group].length < 3) groups[group].push(node)
    if (groups[0].length === 3) break
  }
  return groups.flat().slice(0, 3)
}
