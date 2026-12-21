import type {SchemaOverview, SchemaPropertyInfo} from './mygo'

export interface SchemaSelfRelation {
  relation: string
  declared: boolean
  count: number
  isHierarchy: boolean
  acyclic: boolean
  isSupersession: boolean
  exclusiveGroup?: string
  treeScope?: string
  description?: string
}

export interface SchemaGraphNode {
  id: string
  noteCount: number
  ruleCount: number
  declared: boolean
  wildcard?: boolean
  isFolder?: boolean
  directories: string[]
  namingSummary: string[]
  layoutSummary: string[]
  requiredKeys: string[]
  requiredHeadings: string[]
  properties: SchemaPropertyInfo[]
  constraintCount: number
  selfRelations: SchemaSelfRelation[]
  hasNaming: boolean
  hasLayout: boolean
  hasConstraints: boolean
  hasRequiredHeadings: boolean
  x: number
  y: number
  w: number
  h: number
}

export interface SchemaGraphEdge {
  id: string
  from: string
  to: string
  relation: string
  declared: boolean
  count: number
  isHierarchy: boolean
  acyclic: boolean
  isSupersession: boolean
  exclusiveGroup?: string
  treeScope?: string
  description?: string
  path: string
  labelX: number
  labelY: number
}

export interface SchemaGraphLayout {
  mode: 'declared' | 'inferred'
  nodes: SchemaGraphNode[]
  edges: SchemaGraphEdge[]
  width: number
  height: number
}

export const NODE_W = 264
const GAP_X = 240
const GAP_Y = 56
const PAD = 56
const LANE_STEP = 28
const CORRIDOR_STEP = 30
const RAIL_BASE_OFFSET = 34
const RAIL_RADIUS = 12
const LABEL_H = 24
export const WILDCARD_ID = '*'

interface RawEdge {
  from: string
  to: string
  relation: string
  declared: boolean
  count: number
  isHierarchy: boolean
  acyclic: boolean
  isSupersession: boolean
  exclusiveGroup?: string
  treeScope?: string
  description?: string
}

function addUnique(list: string[], value?: string) {
  const trimmed = value?.trim()
  if (trimmed && !list.includes(trimmed)) list.push(trimmed)
}

function estimateCardHeight(node: SchemaGraphNode): number {
  if (node.wildcard) return 82
  let h = 42 // header
  h += 28 // directory bar
  let rows = 0
  if (node.namingSummary.length) rows++
  if (node.layoutSummary.length) rows++
  if (node.requiredKeys.length || node.requiredHeadings.length) rows++
  if (node.properties.length) rows += Math.min(3, node.properties.length)
  if (node.constraintCount > 0) rows++
  h += Math.max(1, rows) * 23 + 16
  if (node.selfRelations.length) h += 28 + Math.max(0, node.selfRelations.length - 1) * 20
  return Math.max(108, h)
}

function addNodeMeta(map: Map<string, SchemaGraphNode>, id: string, declared: boolean, wildcard = false) {
  let node = map.get(id)
  if (!node) {
    node = {
      id,
      noteCount: 0,
      ruleCount: 0,
      declared,
      wildcard,
      directories: [],
      namingSummary: [],
      layoutSummary: [],
      requiredKeys: [],
      requiredHeadings: [],
      properties: [],
      constraintCount: 0,
      selfRelations: [],
      hasNaming: false,
      hasLayout: false,
      hasConstraints: false,
      hasRequiredHeadings: false,
      x: 0,
      y: 0,
      w: NODE_W,
      h: 108,
    }
    map.set(id, node)
  } else if (declared) {
    node.declared = true
  }
  return node
}

export function buildSchemaGraph(overview: SchemaOverview): SchemaGraphLayout {
  const hasDeclared = overview.entities.length > 0 || overview.relations.length > 0
  const folderEntries = Object.entries(overview.folder_counts || {}).filter(([, c]) => c > 0)
  const inferredMode = !hasDeclared && folderEntries.length > 0

  const nodeMap = new Map<string, SchemaGraphNode>()
  const propSeen = new Map<string, Set<string>>()

  if (inferredMode) {
    const topFolders = folderEntries
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
    for (const [dir, count] of topFolders) {
      const node = addNodeMeta(nodeMap, dir, false)
      node.isFolder = true
      node.noteCount = count
      node.directories.push(dir === '.' ? '.' : dir + '/**')
      for (const sub of (overview.folder_subdirs?.[dir] ?? []).slice(0, 4)) {
        addUnique(node.layoutSummary, sub)
      }
    }
  } else {
    for (const rule of overview.entities) {
      const node = addNodeMeta(nodeMap, rule.entity, true)
      node.ruleCount += 1
      if (rule.layout?.directories) addUnique(node.directories, rule.layout.directories)
      else if (rule.match_path) addUnique(node.directories, rule.match_path)
      else if (rule.scope_dir) addUnique(node.directories, rule.scope_dir + '/**')

      if (rule.naming) {
        node.hasNaming = true
        if (rule.naming.filename) addUnique(node.namingSummary, rule.naming.filename)
        if (rule.naming.filename_regex) addUnique(node.namingSummary, rule.naming.filename_regex)
        if (rule.naming.parent_dir_regex) addUnique(node.namingSummary, rule.naming.parent_dir_regex)
        if (rule.naming.unique_parent_prefix_regex) addUnique(node.namingSummary, rule.naming.unique_parent_prefix_regex)
      }
      if (rule.layout) {
        node.hasLayout = true
        for (const f of rule.layout.optional_files ?? []) addUnique(node.layoutSummary, f)
        for (const d of rule.layout.allowed_directories ?? []) addUnique(node.layoutSummary, d + '/')
      }
      if (rule.constraints?.length) {
        node.hasConstraints = true
        node.constraintCount += rule.constraints.length
      }
      if (rule.required_headings?.length) {
        node.hasRequiredHeadings = true
        for (const h of rule.required_headings) addUnique(node.requiredHeadings, h)
      }
      for (const k of rule.required_keys ?? []) addUnique(node.requiredKeys, k)

      const seen = propSeen.get(rule.entity) ?? new Set<string>()
      for (const p of rule.properties ?? []) {
        if (!seen.has(p.name)) {
          seen.add(p.name)
          node.properties.push(p)
        }
      }
      propSeen.set(rule.entity, seen)
    }

    for (const [entity, count] of Object.entries(overview.entity_counts || {})) {
      // Only surface fallback "note" in the ER blueprint if it's declared, has no other declared entities, or is referenced.
      if (entity === 'note' && !nodeMap.has('note') && nodeMap.size > 0) continue
      const node = addNodeMeta(nodeMap, entity, false)
      node.noteCount = count
    }

    // Attach note counts for declared entities.
    for (const node of nodeMap.values()) {
      if (node.id in (overview.entity_counts || {})) {
        node.noteCount = overview.entity_counts[node.id]
      }
    }
  }

  const observed = overview.observed_edges ?? []
  const observedByTriple = new Map<string, number>()
  const observedByRel = new Map<string, typeof observed>()
  for (const e of observed) {
    observedByTriple.set(`${e.from}\0${e.to}\0${e.relation}`, e.count)
    const list = observedByRel.get(e.relation)
    if (list) list.push(e)
    else observedByRel.set(e.relation, [e])
  }

  const edgeMap = new Map<string, RawEdge>()
  const addRelation = (edge: RawEdge) => {
    if (edge.from === edge.to) {
      const node = addNodeMeta(nodeMap, edge.from, edge.declared, edge.from === WILDCARD_ID)
      const existing = node.selfRelations.find(r => r.relation === edge.relation)
      if (!existing) {
        node.selfRelations.push({
          relation: edge.relation,
          declared: edge.declared,
          count: edge.count,
          isHierarchy: edge.isHierarchy,
          acyclic: edge.acyclic,
          isSupersession: edge.isSupersession,
          exclusiveGroup: edge.exclusiveGroup,
          treeScope: edge.treeScope,
          description: edge.description,
        })
      } else {
        existing.count = Math.max(existing.count, edge.count)
        existing.declared = existing.declared || edge.declared
      }
      return
    }

    const key = `${edge.from}\0${edge.to}\0${edge.relation}`
    const prev = edgeMap.get(key)
    if (!prev) {
      edgeMap.set(key, edge)
    } else {
      prev.declared = prev.declared || edge.declared
      prev.count = Math.max(prev.count, edge.count)
      prev.isHierarchy = prev.isHierarchy || edge.isHierarchy
      prev.acyclic = prev.acyclic || edge.acyclic
      prev.isSupersession = prev.isSupersession || edge.isSupersession
      if (edge.exclusiveGroup) prev.exclusiveGroup = edge.exclusiveGroup
      if (edge.treeScope) prev.treeScope = edge.treeScope
      if (edge.description) prev.description = edge.description
    }
  }

  if (inferredMode) {
    const folderEdges = overview.folder_edges ?? []
    const typedPairs = new Set<string>()
    for (const fe of folderEdges) {
      if (!nodeMap.has(fe.from) || !nodeMap.has(fe.to)) continue
      if (fe.from === fe.to) {
        addRelation({
          from: fe.from,
          to: fe.to,
          relation: fe.relation,
          declared: false,
          count: fe.count,
          isHierarchy: false,
          acyclic: false,
          isSupersession: false,
        })
        continue
      }
      if (fe.relation !== 'links_to') {
        typedPairs.add(`${fe.from}\0${fe.to}`)
      }
    }
    const crossCandidates = folderEdges
      .filter(fe => fe.from !== fe.to && nodeMap.has(fe.from) && nodeMap.has(fe.to))
      .filter(fe => fe.relation !== 'links_to' || !typedPairs.has(`${fe.from}\0${fe.to}`))
      .sort((a, b) => Number(a.relation === 'links_to') - Number(b.relation === 'links_to') || b.count - a.count)
      .slice(0, 18)
    for (const fe of crossCandidates) {
      addRelation({
        from: fe.from,
        to: fe.to,
        relation: fe.relation,
        declared: false,
        count: fe.count,
        isHierarchy: false,
        acyclic: false,
        isSupersession: false,
      })
    }
    for (const node of nodeMap.values()) {
      node.selfRelations.sort((a, b) => Number(a.relation === 'links_to') - Number(b.relation === 'links_to') || b.count - a.count)
      if (node.selfRelations.length > 3) node.selfRelations = node.selfRelations.slice(0, 3)
    }
  } else {
    const declaredRelNames = new Set<string>()
    for (const rel of overview.relations) {
      declaredRelNames.add(rel.name)
      const froms = rel.from?.length ? rel.from : null
      const tos = rel.to?.length ? rel.to : null
      if (froms && tos) {
        for (const f of froms) {
          addNodeMeta(nodeMap, f, true)
          for (const t of tos) {
            addNodeMeta(nodeMap, t, true)
            addRelation({
              from: f,
              to: t,
              relation: rel.name,
              declared: true,
              count: observedByTriple.get(`${f}\0${t}\0${rel.name}`) ?? 0,
              isHierarchy: !!rel.is_hierarchy,
              acyclic: !!rel.acyclic,
              isSupersession: !!rel.is_supersession,
              exclusiveGroup: rel.exclusive_group,
              treeScope: rel.tree_scope,
              description: rel.description,
            })
          }
        }
        continue
      }

      const matches = (observedByRel.get(rel.name) ?? []).filter(
        e => (!froms || froms.includes(e.from)) && (!tos || tos.includes(e.to)),
      )
      if (matches.length) {
        for (const m of matches) {
          addNodeMeta(nodeMap, m.from, false)
          addNodeMeta(nodeMap, m.to, false)
          addRelation({
            from: m.from,
            to: m.to,
            relation: rel.name,
            declared: true,
            count: m.count,
            isHierarchy: !!rel.is_hierarchy,
            acyclic: !!rel.acyclic,
            isSupersession: !!rel.is_supersession,
            exclusiveGroup: rel.exclusive_group,
            treeScope: rel.tree_scope,
            description: rel.description,
          })
        }
      } else {
        const fList = froms ?? [WILDCARD_ID]
        const tList = tos ?? [WILDCARD_ID]
        for (const f of fList) {
          addNodeMeta(nodeMap, f, f !== WILDCARD_ID, f === WILDCARD_ID)
          for (const t of tList) {
            addNodeMeta(nodeMap, t, t !== WILDCARD_ID, t === WILDCARD_ID)
            addRelation({
              from: f,
              to: t,
              relation: rel.name,
              declared: true,
              count: overview.relation_counts?.[rel.name] ?? 0,
              isHierarchy: !!rel.is_hierarchy,
              acyclic: !!rel.acyclic,
              isSupersession: !!rel.is_supersession,
              exclusiveGroup: rel.exclusive_group,
              treeScope: rel.tree_scope,
              description: rel.description,
            })
          }
        }
      }
    }

    // Only include observed undeclared inter-entity relations (excluding plain body links_to) when entities exist.
    for (const obs of observed) {
      if (declaredRelNames.has(obs.relation) || obs.relation === 'links_to' || obs.from === obs.to) continue
      if (!nodeMap.has(obs.from) || !nodeMap.has(obs.to)) continue
      addRelation({
        from: obs.from,
        to: obs.to,
        relation: obs.relation,
        declared: false,
        count: obs.count,
        isHierarchy: false,
        acyclic: false,
        isSupersession: false,
      })
    }
  }

  const nodes = [...nodeMap.values()]
  for (const n of nodes) {
    if (!inferredMode && n.id in (overview.entity_counts || {})) n.noteCount = overview.entity_counts[n.id]
    n.h = estimateCardHeight(n)
  }

  const rawEdges = [...edgeMap.values()]

  // Deterministic left-to-right layered placement: hierarchy parents on the left, children to the right.
  const rank = new Map<string, number>()
  const parentsOf = new Map<string, Set<string>>()
  const childrenOf = new Map<string, Set<string>>()
  for (const e of rawEdges) {
    if (!e.isHierarchy) continue
    const ps = parentsOf.get(e.from) ?? new Set<string>()
    ps.add(e.to)
    parentsOf.set(e.from, ps)
    const cs = childrenOf.get(e.to) ?? new Set<string>()
    cs.add(e.from)
    childrenOf.set(e.to, cs)
  }

  if (parentsOf.size > 0) {
    let roots = nodes.filter(n => !parentsOf.get(n.id)?.size && childrenOf.get(n.id)?.size)
    if (!roots.length) {
      // Cycle-safe fallback: seed rank 0 with the most parent-heavy hierarchy node(s).
      const hierNodes = nodes.filter(n => childrenOf.get(n.id)?.size)
      hierNodes.sort((a, b) =>
        ((childrenOf.get(b.id)?.size ?? 0) - (parentsOf.get(b.id)?.size ?? 0)) -
        ((childrenOf.get(a.id)?.size ?? 0) - (parentsOf.get(a.id)?.size ?? 0)) ||
        b.noteCount - a.noteCount ||
        a.id.localeCompare(b.id),
      )
      if (hierNodes.length) roots = [hierNodes[0]]
    }
    const queue = roots.map(r => r.id)
    for (const r of queue) rank.set(r, 0)
    const maxAllowedRank = Math.min(3, Math.max(1, nodes.length - 1))
    let steps = 0
    while (queue.length && steps < nodes.length * nodes.length + 16) {
      steps++
      const cur = queue.shift()!
      const curRank = rank.get(cur) ?? 0
      for (const child of childrenOf.get(cur) ?? []) {
        if (roots.some(r => r.id === child)) continue
        const nextRank = Math.min(curRank + 1, maxAllowedRank)
        if ((rank.get(child) ?? -1) < nextRank) {
          rank.set(child, nextRank)
          queue.push(child)
        }
      }
    }
    const maxRank = Math.max(0, ...rank.values())
    for (const n of nodes) {
      if (rank.has(n.id)) continue
      if (n.wildcard) {
        rank.set(n.id, maxRank + 1)
      } else {
        const linked = rawEdges.find(e => (e.from === n.id && rank.has(e.to)) || (e.to === n.id && rank.has(e.from)))
        if (linked) {
          const peer = linked.from === n.id ? linked.to : linked.from
          rank.set(n.id, Math.min(maxRank + 1, (rank.get(peer) ?? 0) + 1))
        } else {
          rank.set(n.id, 0)
        }
      }
    }
  } else {
    const degree = new Map<string, number>()
    for (const e of rawEdges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
    }
    const sorted = [...nodes].sort((a, b) =>
      Number(b.declared) - Number(a.declared) ||
      Number(!!a.wildcard) - Number(!!b.wildcard) ||
      (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) ||
      b.noteCount - a.noteCount ||
      a.id.localeCompare(b.id),
    )
    const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(sorted.length))))
    sorted.forEach((n, idx) => rank.set(n.id, idx % cols))
  }

  const columns = new Map<number, SchemaGraphNode[]>()
  for (const n of nodes) {
    const col = rank.get(n.id) ?? 0
    const bucket = columns.get(col)
    if (bucket) bucket.push(n)
    else columns.set(col, [n])
  }
  const sortedCols = [...columns.keys()].sort((a, b) => a - b)
  const colIndexOf = new Map<string, number>()
  const rowIndexOf = new Map<string, number>()

  // Build adjacency for crossing-minimizing vertical ordering inside each column.
  const neighborsOf = new Map<string, Set<string>>()
  for (const e of rawEdges) {
    const na = neighborsOf.get(e.from) ?? new Set<string>()
    na.add(e.to)
    neighborsOf.set(e.from, na)
    const nb = neighborsOf.get(e.to) ?? new Set<string>()
    nb.add(e.from)
    neighborsOf.set(e.to, nb)
  }

  sortedCols.forEach((colKey, colIdx) => {
    const colNodes = columns.get(colKey)!
    colNodes.sort((a, b) =>
      Number(!!a.wildcard) - Number(!!b.wildcard) ||
      Number((neighborsOf.get(b.id)?.size ?? 0) > 0) - Number((neighborsOf.get(a.id)?.size ?? 0) > 0) ||
      Number(b.declared) - Number(a.declared) ||
      b.noteCount - a.noteCount ||
      a.id.localeCompare(b.id),
    )
    colNodes.forEach((n, rowIdx) => {
      colIndexOf.set(n.id, colIdx)
      rowIndexOf.set(n.id, rowIdx)
    })
  })

  // Two-pass barycenter sweep to align connected cards horizontally and minimize crossings.
  if (sortedCols.length > 1) {
    const sweepOrder = [
      ...sortedCols.map((_, i) => i),
      ...sortedCols.map((_, i) => i).reverse(),
    ]
    for (const colIdx of sweepOrder) {
      const colNodes = columns.get(sortedCols[colIdx])!
      if (colNodes.length <= 1) continue
      const score = new Map<string, number>()
      colNodes.forEach((n, idx) => {
        if (n.wildcard) {
          score.set(n.id, 1e6 + idx)
          return
        }
        const crossNeighbors = [...(neighborsOf.get(n.id) ?? [])].filter(nb => colIndexOf.get(nb) !== colIdx)
        if (!crossNeighbors.length) {
          score.set(n.id, 1e5 + idx)
          return
        }
        const avg = crossNeighbors.reduce((sum, nb) => sum + (rowIndexOf.get(nb) ?? 0), 0) / crossNeighbors.length
        score.set(n.id, avg)
      })
      colNodes.sort((a, b) => (score.get(a.id) ?? 0) - (score.get(b.id) ?? 0) || (rowIndexOf.get(a.id) ?? 0) - (rowIndexOf.get(b.id) ?? 0))
      colNodes.forEach((n, rowIdx) => rowIndexOf.set(n.id, rowIdx))
    }
  }

  // Classify every edge before final coordinate placement so we can reserve outer/inner rail space cleanly.
  type EdgeCategory = 'adj-col' | 'adj-row' | 'same-col-rail' | 'skip-col'
  type Side = 'left' | 'right' | 'top' | 'bottom'
  interface PlannedEdge {
    raw: RawEdge
    id: string
    category: EdgeCategory
    fromSide: Side
    toSide: Side
    railSide?: 'left' | 'right'
    railLane: number
    corridorSide?: 'top' | 'bottom'
    corridorLane: number
    corridorKey?: string
    bendLane: number
    bendLaneCount: number
  }

  const planned: PlannedEdge[] = rawEdges.map((raw) => {
    const colA = colIndexOf.get(raw.from) ?? 0
    const colB = colIndexOf.get(raw.to) ?? 0
    const rowA = rowIndexOf.get(raw.from) ?? 0
    const rowB = rowIndexOf.get(raw.to) ?? 0
    const id = `${raw.from}->${raw.to}:${raw.relation}`

    if (colA === colB) {
      if (Math.abs(rowA - rowB) === 1) {
        const goDown = rowB > rowA
        return {
          raw, id, category: 'adj-row',
          fromSide: goDown ? 'bottom' : 'top',
          toSide: goDown ? 'top' : 'bottom',
          railLane: 0, corridorLane: 0, bendLane: 0, bendLaneCount: 1,
        }
      }
      // Non-adjacent same-column edges route on an outer side rail, never cutting through intermediate cards.
      const railSide: 'left' | 'right' = colA === 0 && sortedCols.length > 1 ? 'left' : 'right'
      return {
        raw, id, category: 'same-col-rail',
        fromSide: railSide,
        toSide: railSide,
        railSide,
        railLane: 0, corridorLane: 0, bendLane: 0, bendLaneCount: 1,
      }
    }

    if (Math.abs(colB - colA) === 1) {
      const goRight = colB > colA
      const lo = Math.min(colA, colB)
      return {
        raw, id, category: 'adj-col',
        fromSide: goRight ? 'right' : 'left',
        toSide: goRight ? 'left' : 'right',
        corridorKey: `${lo}->${lo + 1}`,
        railLane: 0, corridorLane: 0, bendLane: 0, bendLaneCount: 1,
      }
    }

    // Multi-column skip edges route over top or bottom clearance corridor.
    const avgRow = ((rowA + rowB) / 2)
    const maxRow = Math.max(1, ...sortedCols.map(c => columns.get(c)!.length - 1))
    const corridorSide: 'top' | 'bottom' = avgRow <= maxRow / 2 ? 'top' : 'bottom'
    return {
      raw, id, category: 'skip-col',
      fromSide: corridorSide,
      toSide: corridorSide,
      corridorSide,
      railLane: 0, corridorLane: 0, bendLane: 0, bendLaneCount: 1,
    }
  })

  // Assign non-overlapping rail lanes to same-column non-adjacent edges per (col, side).
  const railGroups = new Map<string, PlannedEdge[]>()
  for (const pe of planned) {
    if (pe.category !== 'same-col-rail') continue
    const key = `${colIndexOf.get(pe.raw.from) ?? 0}:${pe.railSide}`
    const list = railGroups.get(key)
    if (list) list.push(pe)
    else railGroups.set(key, [pe])
  }
  const railLaneCount = new Map<string, number>()
  for (const [key, list] of railGroups) {
    list.sort((a, b) => {
      const spanA = Math.abs((rowIndexOf.get(a.raw.from) ?? 0) - (rowIndexOf.get(a.raw.to) ?? 0))
      const spanB = Math.abs((rowIndexOf.get(b.raw.from) ?? 0) - (rowIndexOf.get(b.raw.to) ?? 0))
      if (spanA !== spanB) return spanA - spanB
      const minA = Math.min(rowIndexOf.get(a.raw.from) ?? 0, rowIndexOf.get(a.raw.to) ?? 0)
      const minB = Math.min(rowIndexOf.get(b.raw.from) ?? 0, rowIndexOf.get(b.raw.to) ?? 0)
      return minA - minB || a.id.localeCompare(b.id)
    })
    const lanes = assignIntervalLanes(list, (pe) => {
      const r1 = rowIndexOf.get(pe.raw.from) ?? 0
      const r2 = rowIndexOf.get(pe.raw.to) ?? 0
      return [Math.min(r1, r2), Math.max(r1, r2)]
    }, 0)
    let maxLane = -1
    for (const pe of list) {
      const lane = lanes.get(pe) ?? 0
      pe.railLane = lane
      if (lane > maxLane) maxLane = lane
    }
    railLaneCount.set(key, maxLane + 1)
  }

  // Assign horizontal lanes for multi-column skip edges on top and bottom corridors.
  let topSkipLanes = 0
  let bottomSkipLanes = 0
  for (const side of ['top', 'bottom'] as const) {
    const list = planned.filter(pe => pe.category === 'skip-col' && pe.corridorSide === side)
    if (!list.length) continue
    list.sort((a, b) => {
      const spanA = Math.abs((colIndexOf.get(a.raw.from) ?? 0) - (colIndexOf.get(a.raw.to) ?? 0))
      const spanB = Math.abs((colIndexOf.get(b.raw.from) ?? 0) - (colIndexOf.get(b.raw.to) ?? 0))
      return spanA - spanB || a.id.localeCompare(b.id)
    })
    const lanes = assignIntervalLanes(list, (pe) => {
      const c1 = colIndexOf.get(pe.raw.from) ?? 0
      const c2 = colIndexOf.get(pe.raw.to) ?? 0
      return [Math.min(c1, c2), Math.max(c1, c2)]
    }, 0)
    let maxLane = -1
    for (const pe of list) {
      const lane = lanes.get(pe) ?? 0
      pe.corridorLane = lane
      if (lane > maxLane) maxLane = lane
    }
    if (side === 'top') topSkipLanes = maxLane + 1
    else bottomSkipLanes = maxLane + 1
  }

  // Compute column positions with generous outer & inner rail margins so nothing collides or clips.
  const leftOuterLanes = railLaneCount.get('0:left') ?? 0
  const rightOuterLanes = railLaneCount.get(`${Math.max(0, sortedCols.length - 1)}:right`) ?? 0
  const leftPad = PAD + (leftOuterLanes > 0 ? RAIL_BASE_OFFSET + (leftOuterLanes - 1) * LANE_STEP + 124 : 0)
  const topPad = PAD + (topSkipLanes > 0 ? RAIL_BASE_OFFSET + (topSkipLanes - 1) * CORRIDOR_STEP + 28 : 0)

  const colX: number[] = []
  let curX = leftPad
  for (let i = 0; i < sortedCols.length; i++) {
    colX.push(curX)
    const innerRightLanes = i < sortedCols.length - 1 ? (railLaneCount.get(`${i}:right`) ?? 0) : 0
    const innerLeftLanes = i + 1 < sortedCols.length ? (railLaneCount.get(`${i + 1}:left`) ?? 0) : 0
    const extraGap = (innerRightLanes > 0 ? RAIL_BASE_OFFSET + innerRightLanes * LANE_STEP : 0) +
      (innerLeftLanes > 0 ? RAIL_BASE_OFFSET + innerLeftLanes * LANE_STEP : 0)
    curX += NODE_W + GAP_X + extraGap
  }

  const colHeights = sortedCols.map(c => {
    const list = columns.get(c)!
    return list.reduce((sum, n) => sum + n.h, 0) + Math.max(0, list.length - 1) * GAP_Y
  })
  const maxColHeight = Math.max(180, ...colHeights)

  sortedCols.forEach((colKey, colIdx) => {
    const colNodes = columns.get(colKey)!
    const colH = colHeights[colIdx]
    let y = topPad + Math.round((maxColHeight - colH) / 2)
    const x = colX[colIdx]
    for (const node of colNodes) {
      node.x = x
      node.y = y
      y += node.h + GAP_Y
    }
  })

  // Distribute ports along every side of every card so incident lines never stack at a single point.
  interface PortRef {
    pe: PlannedEdge
    end: 'from' | 'to'
    other: SchemaGraphNode
    self: SchemaGraphNode
  }
  const sidePorts = new Map<string, PortRef[]>()
  const addPort = (nodeId: string, side: Side, ref: PortRef) => {
    const key = `${nodeId}:${side}`
    const list = sidePorts.get(key)
    if (list) list.push(ref)
    else sidePorts.set(key, [ref])
  }
  for (const pe of planned) {
    const a = nodeMap.get(pe.raw.from)!
    const b = nodeMap.get(pe.raw.to)!
    addPort(a.id, pe.fromSide, {pe, end: 'from', self: a, other: b})
    addPort(b.id, pe.toSide, {pe, end: 'to', self: b, other: a})
  }

  const portPos = new Map<string, {x: number; y: number}>()
  for (const [key, refs] of sidePorts) {
    const side = key.slice(key.lastIndexOf(':') + 1) as Side
    const node = refs[0].self
    if (side === 'left' || side === 'right') {
      const nodeCenterY = node.y + node.h / 2
      refs.sort((ra, rb) => {
        const aOtherY = ra.other.y + ra.other.h / 2
        const bOtherY = rb.other.y + rb.other.h / 2
        const aDir = aOtherY < nodeCenterY ? -1 : aOtherY > nodeCenterY ? 1 : 0
        const bDir = bOtherY < nodeCenterY ? -1 : bOtherY > nodeCenterY ? 1 : 0
        if (aDir !== bDir) return aDir - bDir
        // For same-column outer rails going the same direction, order outer lanes cleanly to avoid stub crossings.
        if (ra.pe.category === 'same-col-rail' && rb.pe.category === 'same-col-rail') {
          if (aDir > 0) return rb.pe.railLane - ra.pe.railLane
          if (aDir < 0) return ra.pe.railLane - rb.pe.railLane
        }
        return aOtherY - bOtherY || ra.pe.id.localeCompare(rb.pe.id)
      })
      const x = side === 'right' ? node.x + node.w : node.x
      const padY = Math.min(26, Math.max(14, node.h * 0.2))
      const usable = Math.max(0, node.h - padY * 2)
      const step = refs.length > 1 ? Math.min(22, usable / (refs.length - 1)) : 0
      const totalSpan = step * Math.max(0, refs.length - 1)
      const startY = nodeCenterY - totalSpan / 2
      refs.forEach((ref, idx) => {
        portPos.set(`${ref.pe.id}:${ref.end}`, {x, y: Math.round(startY + idx * step)})
      })
    } else {
      refs.sort((ra, rb) => {
        const ax = ra.other.x + ra.other.w / 2
        const bx = rb.other.x + rb.other.w / 2
        if (ax !== bx) return ax - bx
        if (ra.pe.category === 'skip-col' && rb.pe.category === 'skip-col') {
          return ra.pe.corridorLane - rb.pe.corridorLane
        }
        return ra.pe.id.localeCompare(rb.pe.id)
      })
      const y = side === 'bottom' ? node.y + node.h : node.y
      const padX = 40
      const usable = Math.max(0, node.w - padX * 2)
      const step = refs.length > 1 ? Math.min(34, usable / (refs.length - 1)) : 0
      const totalSpan = step * Math.max(0, refs.length - 1)
      const startX = node.x + node.w / 2 - totalSpan / 2
      refs.forEach((ref, idx) => {
        portPos.set(`${ref.pe.id}:${ref.end}`, {x: Math.round(startX + idx * step), y})
      })
    }
  }

  // Assign distinct horizontal bend lanes for adjacent-column edges in each corridor so curves never stack.
  const corridorGroups = new Map<string, PlannedEdge[]>()
  for (const pe of planned) {
    if (pe.category !== 'adj-col' || !pe.corridorKey) continue
    const list = corridorGroups.get(pe.corridorKey)
    if (list) list.push(pe)
    else corridorGroups.set(pe.corridorKey, [pe])
  }
  for (const list of corridorGroups.values()) {
    list.sort((a, b) => {
      const pa1 = portPos.get(`${a.id}:from`)!, pa2 = portPos.get(`${a.id}:to`)!
      const pb1 = portPos.get(`${b.id}:from`)!, pb2 = portPos.get(`${b.id}:to`)!
      const spanA = Math.abs(pa2.y - pa1.y)
      const spanB = Math.abs(pb2.y - pb1.y)
      return spanA - spanB || Math.min(pa1.y, pa2.y) - Math.min(pb1.y, pb2.y) || a.id.localeCompare(b.id)
    })
    const lanes = assignIntervalLanes(list, (pe) => {
      const p1 = portPos.get(`${pe.id}:from`)!, p2 = portPos.get(`${pe.id}:to`)!
      return [Math.min(p1.y, p2.y), Math.max(p1.y, p2.y)]
    }, 10)
    const total = Math.max(1, ...[...lanes.values()].map(l => l + 1))
    for (const pe of list) {
      pe.bendLane = lanes.get(pe) ?? 0
      pe.bendLaneCount = total
    }
  }

  // Build SVG paths and candidate label anchors for every edge.
  interface BuiltEdge {
    pe: PlannedEdge
    path: string
    candidates: {x: number; y: number}[]
    pillW: number
    extentMaxX: number
    extentMaxY: number
  }
  const built: BuiltEdge[] = []
  const topCorridorBaseY = topPad - RAIL_BASE_OFFSET
  const bottomCorridorBaseY = topPad + maxColHeight + RAIL_BASE_OFFSET

  for (const pe of planned) {
    const p1 = portPos.get(`${pe.id}:from`)!
    const p2 = portPos.get(`${pe.id}:to`)!
    const pillW = estimatePillWidth(pe.raw)
    let path: string
    const candidates: {x: number; y: number}[] = []
    let extentMaxX = Math.max(p1.x, p2.x)
    let extentMaxY = Math.max(p1.y, p2.y)

    if (pe.category === 'adj-col') {
      const colA = colIndexOf.get(pe.raw.from) ?? 0
      const colB = colIndexOf.get(pe.raw.to) ?? 0
      const leftCol = Math.min(colA, colB)
      const leftInnerLanes = railLaneCount.get(`${leftCol}:right`) ?? 0
      const rightInnerLanes = railLaneCount.get(`${leftCol + 1}:left`) ?? 0
      const gapLeft = colX[leftCol] + NODE_W + (leftInnerLanes > 0 ? RAIL_BASE_OFFSET + leftInnerLanes * LANE_STEP : 0)
      const gapRight = colX[leftCol + 1] - (rightInnerLanes > 0 ? RAIL_BASE_OFFSET + rightInnerLanes * LANE_STEP : 0)
      const usableLeft = gapLeft + 36
      const usableRight = gapRight - 36
      const frac = pe.bendLaneCount > 1 ? pe.bendLane / (pe.bendLaneCount - 1) : 0.5
      const bendX = Math.round(usableLeft + (usableRight - usableLeft) * (0.2 + 0.6 * frac))
      const c1x = bendX
      const c1y = p1.y
      const c2x = bendX
      const c2y = p2.y
      path = `M ${p1.x} ${p1.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`
      for (const t of [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8]) {
        candidates.push(cubicPoint(p1.x, p1.y, c1x, c1y, c2x, c2y, p2.x, p2.y, t))
      }
    } else if (pe.category === 'adj-row') {
      const midY = Math.round((p1.y + p2.y) / 2)
      path = `M ${p1.x} ${p1.y} C ${p1.x} ${midY}, ${p2.x} ${midY}, ${p2.x} ${p2.y}`
      for (const t of [0.5, 0.35, 0.65]) {
        candidates.push(cubicPoint(p1.x, p1.y, p1.x, midY, p2.x, midY, p2.x, p2.y, t))
      }
    } else if (pe.category === 'same-col-rail') {
      const col = colIndexOf.get(pe.raw.from) ?? 0
      const isRight = pe.railSide === 'right'
      const railX = isRight
        ? colX[col] + NODE_W + RAIL_BASE_OFFSET + pe.railLane * LANE_STEP
        : colX[col] - RAIL_BASE_OFFSET - pe.railLane * LANE_STEP
      path = roundedSideRailPath(p1.x, p1.y, p2.x, p2.y, railX)
      const labelAnchorX = isRight
        ? Math.max(railX, colX[col] + NODE_W + 14 + Math.ceil(pillW / 2))
        : Math.min(railX, colX[col] - 14 - Math.ceil(pillW / 2))
      extentMaxX = Math.max(extentMaxX, Math.max(railX, labelAnchorX) + pillW / 2 + 12)
      for (const frac of [0.5, 0.36, 0.64, 0.24, 0.76, 0.16, 0.84]) {
        candidates.push({x: labelAnchorX, y: Math.round(p1.y + (p2.y - p1.y) * frac)})
      }
    } else {
      const isTop = pe.corridorSide === 'top'
      const railY = isTop
        ? topCorridorBaseY - pe.corridorLane * CORRIDOR_STEP
        : bottomCorridorBaseY + pe.corridorLane * CORRIDOR_STEP
      path = roundedHorizontalCorridorPath(p1.x, p1.y, p2.x, p2.y, railY)
      extentMaxY = Math.max(extentMaxY, railY + LABEL_H)
      for (const frac of [0.5, 0.36, 0.64, 0.25, 0.75]) {
        candidates.push({x: Math.round(p1.x + (p2.x - p1.x) * frac), y: railY})
      }
    }

    built.push({pe, path, candidates, pillW, extentMaxX, extentMaxY})
  }

  // Place edge labels without overlapping any node card or any other edge label.
  interface Rect { x1: number; y1: number; x2: number; y2: number }
  const cardObstacles: Rect[] = nodes.map(n => ({x1: n.x - 8, y1: n.y - 8, x2: n.x + n.w + 8, y2: n.y + n.h + 8}))
  const placedLabels: Rect[] = []

  // Prioritize declared/hierarchy/higher-count edges for the cleanest anchor spots.
  const order = built.map((b, i) => ({b, i})).sort((a, b) =>
    Number(b.b.pe.raw.declared) - Number(a.b.pe.raw.declared) ||
    Number(b.b.pe.raw.isHierarchy) - Number(a.b.pe.raw.isHierarchy) ||
    b.b.pe.raw.count - a.b.pe.raw.count ||
    a.i - b.i,
  )

  const resolvedPos = new Map<string, {x: number; y: number}>()
  let maxLabelX = 0
  let maxLabelY = 0
  for (const {b} of order) {
    const pos = resolveLabelPosition(b.candidates, b.pillW, LABEL_H, cardObstacles, placedLabels)
    resolvedPos.set(b.pe.id, pos)
    placedLabels.push({
      x1: pos.x - b.pillW / 2 - 4,
      y1: pos.y - LABEL_H / 2 - 3,
      x2: pos.x + b.pillW / 2 + 4,
      y2: pos.y + LABEL_H / 2 + 3,
    })
    maxLabelX = Math.max(maxLabelX, pos.x + b.pillW / 2)
    maxLabelY = Math.max(maxLabelY, pos.y + LABEL_H / 2)
  }

  const edges: SchemaGraphEdge[] = built.map(b => {
    const pos = resolvedPos.get(b.pe.id)!
    return {
      ...b.pe.raw,
      id: b.pe.id,
      path: b.path,
      labelX: Math.round(pos.x),
      labelY: Math.round(pos.y),
    }
  })

  const rightNodesEnd = sortedCols.length ? colX[sortedCols.length - 1] + NODE_W : PAD
  const rightRailEnd = rightOuterLanes > 0
    ? rightNodesEnd + RAIL_BASE_OFFSET + (rightOuterLanes - 1) * LANE_STEP + 124
    : rightNodesEnd
  const bottomCorridorEnd = bottomSkipLanes > 0
    ? bottomCorridorBaseY + (bottomSkipLanes - 1) * CORRIDOR_STEP + LABEL_H
    : topPad + maxColHeight

  const width = Math.max(
    560,
    rightRailEnd + PAD,
    maxLabelX + PAD,
    ...built.map(b => b.extentMaxX + PAD),
  )
  const height = Math.max(
    320,
    bottomCorridorEnd + PAD,
    maxLabelY + PAD,
    ...built.map(b => b.extentMaxY + PAD),
  )
  return {mode: inferredMode ? 'inferred' : 'declared', nodes, edges, width: Math.ceil(width), height: Math.ceil(height)}
}

function assignIntervalLanes<T>(items: readonly T[], rangeOf: (item: T) => [number, number], pad: number): Map<T, number> {
  const lanes: [number, number][][] = []
  const result = new Map<T, number>()
  for (const item of items) {
    const [lo, hi] = rangeOf(item)
    let assigned = -1
    for (let i = 0; i < lanes.length; i++) {
      const collides = lanes[i].some(([a, b]) => lo - pad <= b && hi + pad >= a)
      if (!collides) {
        assigned = i
        lanes[i].push([lo, hi])
        break
      }
    }
    if (assigned < 0) {
      assigned = lanes.length
      lanes.push([[lo, hi]])
    }
    result.set(item, assigned)
  }
  return result
}

function cubicPoint(
  sx: number, sy: number, c1x: number, c1y: number, c2x: number, c2y: number, tx: number, ty: number, t: number,
): {x: number; y: number} {
  const u = 1 - t
  const tt = t * t
  const uu = u * u
  const uuu = uu * u
  const ttt = tt * t
  return {
    x: uuu * sx + 3 * uu * t * c1x + 3 * u * tt * c2x + ttt * tx,
    y: uuu * sy + 3 * uu * t * c1y + 3 * u * tt * c2y + ttt * ty,
  }
}

function roundedSideRailPath(sx: number, sy: number, tx: number, ty: number, railX: number): string {
  const dir = railX >= sx ? 1 : -1
  const vdir = ty >= sy ? 1 : -1
  const r = Math.max(0, Math.min(RAIL_RADIUS, Math.abs(railX - sx) / 2, Math.abs(railX - tx) / 2, Math.abs(ty - sy) / 2))
  if (r < 2) {
    return `M ${sx} ${sy} L ${railX} ${sy} L ${railX} ${ty} L ${tx} ${ty}`
  }
  const hx1 = railX - dir * r
  const hy1 = sy + vdir * r
  const hy2 = ty - vdir * r
  const hx2 = railX - dir * r
  return `M ${sx} ${sy} L ${hx1} ${sy} Q ${railX} ${sy} ${railX} ${hy1} L ${railX} ${hy2} Q ${railX} ${ty} ${hx2} ${ty} L ${tx} ${ty}`
}

function roundedHorizontalCorridorPath(sx: number, sy: number, tx: number, ty: number, railY: number): string {
  const vdir = railY >= sy ? 1 : -1
  const hdir = tx >= sx ? 1 : -1
  const r = Math.max(0, Math.min(RAIL_RADIUS, Math.abs(railY - sy) / 2, Math.abs(railY - ty) / 2, Math.abs(tx - sx) / 2))
  if (r < 2) {
    return `M ${sx} ${sy} L ${sx} ${railY} L ${tx} ${railY} L ${tx} ${ty}`
  }
  const vy1 = railY - vdir * r
  const hx1 = sx + hdir * r
  const hx2 = tx - hdir * r
  const vy2 = railY - vdir * r
  return `M ${sx} ${sy} L ${sx} ${vy1} Q ${sx} ${railY} ${hx1} ${railY} L ${hx2} ${railY} Q ${tx} ${railY} ${tx} ${vy2} L ${tx} ${ty}`
}

function estimatePillWidth(e: RawEdge): number {
  const tagCount = Number(e.isHierarchy) + Number(e.acyclic) + Number(e.isSupersession)
  const countChars = e.count > 0 ? String(e.count).length + 1 : 0
  return Math.min(210, Math.max(72, Math.round(22 + e.relation.length * 7.2 + tagCount * 28 + countChars * 6.5)))
}

function rectsOverlap(a: {x1: number; y1: number; x2: number; y2: number}, b: {x1: number; y1: number; x2: number; y2: number}): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
}

function resolveLabelPosition(
  candidates: readonly {x: number; y: number}[],
  pillW: number,
  pillH: number,
  cards: readonly {x1: number; y1: number; x2: number; y2: number}[],
  placed: readonly {x1: number; y1: number; x2: number; y2: number}[],
): {x: number; y: number} {
  const fits = (x: number, y: number) => {
    const box = {
      x1: x - pillW / 2 - 4,
      y1: y - pillH / 2 - 3,
      x2: x + pillW / 2 + 4,
      y2: y + pillH / 2 + 3,
    }
    if (box.x1 < 12 || box.y1 < 12) return false
    for (const c of cards) if (rectsOverlap(box, c)) return false
    for (const p of placed) if (rectsOverlap(box, p)) return false
    return true
  }

  for (const c of candidates) {
    if (fits(c.x, c.y)) return c
  }

  const base = candidates[0] ?? {x: PAD, y: PAD}
  const dySteps = [26, -26, 52, -52, 78, -78, 104, -104]
  const dxSteps = [0, 36, -36, 72, -72, 108, -108]
  for (const dx of dxSteps) {
    for (const dy of dySteps) {
      if (fits(base.x + dx, base.y + dy)) return {x: base.x + dx, y: base.y + dy}
    }
  }
  return base
}
