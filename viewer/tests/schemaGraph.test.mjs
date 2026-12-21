import assert from 'node:assert/strict'
import test from 'node:test'
import {buildSchemaGraph, WILDCARD_ID} from '../src/schemaGraphLayout.ts'

test('buildSchemaGraph attaches directories, rules, and self-relations to cards and keeps inter-entity edges clean', () => {
  const overview = {
    has_root_schema: true,
    enforce_lint: true,
    total_notes: 4,
    fallback_note_count: 0,
    entity_counts: {sprint: 1, task: 3},
    folder_counts: {sprints: 4},
    relation_counts: {belongs_to: 3, depends_on: 2},
    observed_edges: [
      {from: 'task', to: 'sprint', relation: 'belongs_to', count: 3},
      {from: 'task', to: 'task', relation: 'depends_on', count: 2},
      {from: 'task', to: 'task', relation: 'links_to', count: 9},
    ],
    files: [{path: 'schema.yaml', entity_count: 2, prop_count: 1, key_count: 0, has_guidelines: false}],
    entities: [
      {
        entity: 'sprint',
        match_path: 'sprints/*/README.md',
        source_file: 'schema.yaml',
        conditions: ['路径匹配 "sprints/*/README.md"'],
        note_count: 1,
      },
      {
        entity: 'task',
        match_path: 'sprints/**',
        source_file: 'schema.yaml',
        conditions: ['Frontmatter 字段 kind = "task"'],
        required_keys: ['status', 'belongs_to'],
        required_headings: ['背景'],
        naming: {filename: 'README.md', parent_dir_regex: '^[0-9]{2}\\.'},
        layout: {directories: 'sprints/*/*', optional_files: ['00.问题.md'], allowed_directories: ['evidence'], allow_extra_files: false},
        constraints: [{when: {status: 'in_progress'}, forbid: ['archived_at']}],
        properties: [{name: 'status', type: 'enum', values: ['todo', 'in_progress', 'done']}],
        note_count: 3,
      },
    ],
    properties: [],
    relations: [
      {name: 'belongs_to', from: ['task'], to: ['sprint'], is_hierarchy: true},
      {name: 'depends_on', from: ['task'], to: ['task'], acyclic: true},
    ],
    hierarchies: [],
    views: [],
    guidelines: [],
    ignore_paths: [],
    raw_root_yaml: '',
  }

  const graph = buildSchemaGraph(overview)
  const sprint = graph.nodes.find(n => n.id === 'sprint')
  const task = graph.nodes.find(n => n.id === 'task')
  assert.ok(sprint && task)
  assert.ok(sprint.x < task.x, 'hierarchy parent should be placed left of child')
  assert.deepEqual(sprint.directories, ['sprints/*/README.md'])
  assert.deepEqual(task.directories, ['sprints/*/*'])
  assert.deepEqual(task.namingSummary, ['README.md', '^[0-9]{2}\\.'])
  assert.deepEqual(task.layoutSummary, ['00.问题.md', 'evidence/'])
  assert.deepEqual(task.requiredKeys, ['status', 'belongs_to'])
  assert.deepEqual(task.requiredHeadings, ['背景'])
  assert.equal(task.constraintCount, 1)
  // Self-relations stay cleanly on the card rather than producing overlapping self-loop edges.
  assert.equal(task.selfRelations.length, 1)
  assert.equal(task.selfRelations[0].relation, 'depends_on')
  assert.equal(task.selfRelations[0].count, 2)
  assert.equal(graph.edges.length, 1)
  assert.equal(graph.edges[0].relation, 'belongs_to')
  assert.equal(graph.edges[0].count, 3)
})

test('buildSchemaGraph handles wildcard open relations cleanly without duplicating self-loops', () => {
  const openRel = buildSchemaGraph({
    has_root_schema: true,
    enforce_lint: false,
    total_notes: 0,
    fallback_note_count: 0,
    entity_counts: {},
    files: [],
    entities: [{entity: 'decision', match_path: 'decisions/**', source_file: 'schema.yaml', conditions: [], note_count: 0}],
    properties: [],
    relations: [{name: 'supersedes', from: ['decision'], is_supersession: true}],
    hierarchies: [],
    views: [],
    guidelines: [],
    ignore_paths: [],
    raw_root_yaml: '',
  })
  assert.ok(openRel.nodes.some(n => n.id === WILDCARD_ID && n.wildcard))
  assert.ok(openRel.edges.some(e => e.relation === 'supersedes' && e.isSupersession && e.from === 'decision' && e.to === WILDCARD_ID))
})

test('buildSchemaGraph infers a folder-relation graph when no schema.yaml exists', () => {
  const inferred = buildSchemaGraph({
    has_root_schema: false,
    enforce_lint: false,
    total_notes: 120,
    fallback_note_count: 120,
    entity_counts: {note: 120},
    folder_counts: {projects: 70, resources: 40, clippings: 10},
    folder_subdirs: {projects: ['tencent/', 'opensource/'], resources: ['knowledge/', 'course/']},
    folder_edges: [
      {from: 'projects', to: 'resources', relation: 'related_to', count: 14},
      {from: 'projects', to: 'resources', relation: 'links_to', count: 50},
      {from: 'clippings', to: 'projects', relation: 'links_to', count: 6},
      {from: 'projects', to: 'projects', relation: 'related_to', count: 25},
    ],
    relation_counts: {links_to: 56, related_to: 39},
    files: [],
    entities: [],
    properties: [],
    relations: [],
    hierarchies: [],
    views: [],
    guidelines: [],
    ignore_paths: [],
    raw_root_yaml: '',
  })
  assert.equal(inferred.mode, 'inferred')
  assert.equal(inferred.nodes.length, 3)
  const projects = inferred.nodes.find(n => n.id === 'projects')
  assert.ok(projects && projects.isFolder)
  assert.deepEqual(projects.directories, ['projects/**'])
  assert.deepEqual(projects.layoutSummary, ['tencent/', 'opensource/'])
  assert.equal(projects.selfRelations.length, 1)
  assert.equal(projects.selfRelations[0].relation, 'related_to')
  // Cross-folder typed edge takes priority over links_to on the same pair, while clippings->projects keeps links_to.
  assert.equal(inferred.edges.length, 2)
  assert.ok(inferred.edges.some(e => e.from === 'projects' && e.to === 'resources' && e.relation === 'related_to'))
  assert.ok(inferred.edges.some(e => e.from === 'clippings' && e.to === 'projects' && e.relation === 'links_to'))
})

test('dense multi-entity graph separates ports, routes non-adjacent same-column edges outside cards, and avoids label overlap', () => {
  const dense = buildSchemaGraph({
    has_root_schema: true,
    enforce_lint: true,
    total_notes: 1931,
    fallback_note_count: 774,
    entity_counts: {
      note: 774, knowledge: 423, task: 232, moc: 205, evidence: 126,
      clipping: 82, design: 51, rule: 24, project: 11, scenario: 2, idea: 1,
    },
    relation_counts: {belongs_to: 900, related_to: 40, has: 5},
    observed_edges: [
      {from: 'task', to: 'note', relation: 'belongs_to', count: 564},
      {from: 'task', to: 'moc', relation: 'belongs_to', count: 228},
      {from: 'task', to: 'evidence', relation: 'belongs_to', count: 4},
      {from: 'task', to: 'project', relation: 'belongs_to', count: 7},
      {from: 'note', to: 'moc', relation: 'related_to', count: 8},
      {from: 'note', to: 'evidence', relation: 'related_to', count: 3},
      {from: 'note', to: 'project', relation: 'related_to', count: 5},
      {from: 'knowledge', to: 'evidence', relation: 'has', count: 3},
      {from: 'moc', to: 'project', relation: 'related_to', count: 1},
      {from: 'evidence', to: 'project', relation: 'related_to', count: 8},
      {from: 'idea', to: 'project', relation: 'belongs_to', count: 1},
    ],
    files: [{path: 'schema.yaml', entity_count: 10, prop_count: 2, key_count: 2, has_guidelines: false}],
    entities: [
      {entity: 'task', match_path: 'projects/**/milestone/*', source_file: 'schema.yaml', conditions: [], note_count: 232},
      {entity: 'note', match_path: '', source_file: 'schema.yaml', conditions: [], note_count: 774},
      {entity: 'knowledge', match_path: 'resources/**', source_file: 'schema.yaml', conditions: [], note_count: 423},
      {entity: 'moc', match_path: '', source_file: 'schema.yaml', conditions: [], note_count: 205},
      {entity: 'evidence', match_path: '**/evidence/**', source_file: 'schema.yaml', conditions: [], note_count: 126},
      {entity: 'project', match_path: 'projects/**', source_file: 'schema.yaml', conditions: [], note_count: 11},
      {entity: 'idea', match_path: 'projects/**/ideas/*.md', source_file: 'schema.yaml', conditions: [], note_count: 1},
      {entity: 'clipping', match_path: 'clippings/**', source_file: 'schema.yaml', conditions: [], note_count: 82},
      {entity: 'design', match_path: 'projects/**/design/**', source_file: 'schema.yaml', conditions: [], note_count: 51},
      {entity: 'rule', match_path: 'rules/**', source_file: 'schema.yaml', conditions: [], note_count: 24},
      {entity: 'scenario', match_path: '**/scenarios/**', source_file: 'schema.yaml', conditions: [], note_count: 2},
    ],
    properties: [],
    relations: [
      {name: 'belongs_to', is_hierarchy: true},
      {name: 'related_to'},
      {name: 'has'},
    ],
    hierarchies: [],
    views: [],
    guidelines: [],
    ignore_paths: [],
    raw_root_yaml: '',
  })

  // 1. Multiple edges leaving the same card (task) must use distinct start ports.
  const taskEdges = dense.edges.filter(e => e.from === 'task')
  assert.equal(taskEdges.length, 4)
  const taskStarts = new Set(taskEdges.map(e => {
    const m = /^M\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/.exec(e.path)
    return m ? `${m[1]},${m[2]}` : ''
  }))
  assert.equal(taskStarts.size, taskEdges.length, 'edges leaving task should not share a single anchor point')

  // 2. Non-adjacent same-column edges must route on side rails outside cards, never cutting vertically through cards.
  const nodeById = new Map(dense.nodes.map(n => [n.id, n]))
  const railXs = new Map()
  for (const e of dense.edges) {
    const a = nodeById.get(e.from)
    const b = nodeById.get(e.to)
    if (a.x !== b.x) continue
    const sameColNodes = dense.nodes.filter(n => n.x === a.x).sort((u, v) => u.y - v.y)
    const rA = sameColNodes.indexOf(a)
    const rB = sameColNodes.indexOf(b)
    if (Math.abs(rA - rB) <= 1) continue
    const qMatch = /Q\s+(-?\d+(?:\.\d+)?)\s+/.exec(e.path)
    assert.ok(qMatch, `expected rounded outer rail path for same-column non-adjacent edge ${e.id}: ${e.path}`)
    const railX = Number(qMatch[1])
    assert.ok(railX < a.x || railX > a.x + a.w, `railX (${railX}) must stay outside card [${a.x}, ${a.x + a.w}]`)
    const lo = Math.min(rA, rB), hi = Math.max(rA, rB)
    for (const [otherRailX, ranges] of railXs) {
      if (otherRailX !== railX) continue
      for (const [oLo, oHi] of ranges) {
        assert.ok(hi < oLo || lo > oHi, `overlapping same-column edges should not share railX ${railX}`)
      }
    }
    const list = railXs.get(railX) ?? []
    list.push([lo, hi])
    railXs.set(railX, list)
  }

  // 3. No edge label pill may overlap any node card, and no two edge label pills may overlap each other.
  const pillRects = dense.edges.map(e => {
    const halfW = 36
    const halfH = 11
    return {id: e.id, x1: e.labelX - halfW, y1: e.labelY - halfH, x2: e.labelX + halfW, y2: e.labelY + halfH}
  })
  for (const p of pillRects) {
    for (const n of dense.nodes) {
      const overlaps = p.x1 < n.x + n.w && p.x2 > n.x && p.y1 < n.y + n.h && p.y2 > n.y
      assert.equal(overlaps, false, `label ${p.id} overlaps card ${n.id}`)
    }
  }
  for (let i = 0; i < pillRects.length; i++) {
    for (let j = i + 1; j < pillRects.length; j++) {
      const a = pillRects[i], b = pillRects[j]
      const overlaps = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
      assert.equal(overlaps, false, `label ${a.id} overlaps label ${b.id}`)
    }
  }
})
