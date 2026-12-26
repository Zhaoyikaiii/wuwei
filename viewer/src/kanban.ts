import {isMap, isScalar} from 'yaml'
import type {BoardItem, ViewRule} from './mygo'
import type {GlobalEdge} from './globalTypes'
import {allPropertyKeys, propertyRuleFor, templateFolder} from './queryBuilder.ts'
import {frontmatter, updateField, yamlDoc, type Property, type Schema} from './vault.ts'
import {tr} from './i18n.ts'

function boardRules(schema: Schema, field: string, entity = '', folder = '') {
  const rules: Property[] = []
  const add = (p?: Property) => { if (p?.type === 'enum') rules.push(p) }
  // 未指定实体时，按目录取默认属性，并合并该目录下可用的实体枚举。
  // Entity templates such as "projects/**" match a note inside the folder, not the bare directory name.
  add(propertyRuleFor(schema, field, entity || 'note', folder && folder + '/'))
  const inside = (dir = '') => !folder || dir.startsWith(folder + '/')
  for (const scope of schema.scoped_properties || []) {
    if (inside(scope.scope_dir)) add(scope.properties[field])
  }
  for (const e of schema.entities || []) {
    if (entity && e.entity !== entity) continue
    const inherited = !e.scope_dir || folder === e.scope_dir || folder.startsWith(e.scope_dir + '/')
    if (inside(e.scope_dir) || (!entity && inherited)) add(e.properties?.[field])
  }
  return rules
}

export function boardFields(schema: Schema, entity?: string, folder?: string) {
  return allPropertyKeys(schema).filter(key => key !== 'kind' && boardRules(schema, key, entity, folder).length > 0)
    .sort((a, b) => statusRank(b) - statusRank(a))
}

const statusRank = (key: string) => key === 'status' ? 2 : key.endsWith('_status') ? 1 : 0

export function defaultBoard(schema: Schema, views: ViewRule[], pinned?: string) {
  const available = views.filter(v => boardFields(schema, v.entity, v.folder).length > 0)
  return available.find(v => v.name === pinned)
    ?? available.find(v => v.layout === 'kanban')
    ?? available.find(v => v.entity === 'task' && !Object.hasOwn(v.where || {}, 'status'))
    ?? available[0]
}

// Column creation preselects the entity, so the template picker's onChange
// never runs. Respect the view scope and only infer an unambiguous folder.
export function boardFolder(schema: Schema, view: ViewRule, parent = '') {
  const scope = view.folder ? view.folder + '/' : ''
  const requested = scope || parent.slice(0, parent.lastIndexOf('/') + 1)
  const folders = new Set<string>()
  for (const rule of schema.entities ?? []) {
    if (rule.entity !== view.entity) continue
    const pattern = rule.match?.path?.replace(/\/(?:\*\*\/)?\*\.md$/, '/**')
    const folder = templateFolder(pattern) || (rule.scope_dir ? rule.scope_dir + '/' : '')
    if (requested.startsWith(folder)) return requested
    if (folder.startsWith(scope)) folders.add(folder)
  }
  return folders.size === 1 ? [...folders][0] : requested
}

export function boardDefaults(schema: Schema, view: ViewRule, field: string, value: string, folder: string) {
  const values: Record<string,string> = {[field]: value}
  for (const [key, filter] of Object.entries(view.where || {})) {
    if (key === field) continue
    const v = filter && typeof filter === 'object' ? (filter as {eq?: unknown}).eq : filter
    if (!['string','number','boolean'].includes(typeof v) || v === '') continue
    const rule = propertyRuleFor(schema, key, view.entity, folder)
    if (rule && (rule.type !== 'enum' || rule.values?.includes(String(v)))) values[key] = String(v)
  }
  if (view.tags?.length) {
    const tags = [...view.tags]
    const prefix = schema.entities?.find(e => e.entity === view.entity)?.match?.tag_prefix?.replace(/^#/, '')
    if (prefix && !tags.some(tag => tag.startsWith(prefix))) tags.push(prefix)
    values.tags = tags.join(', ')
  }
  return values
}

export function boardParents(items: BoardItem[], edges: GlobalEdge[], scope?: string) {
  const paths = new Set(items.map(n => n.path))
  const byNote = new Map<string, GlobalEdge>(), byRelation = new Map<string, Map<string, string>>()
  for (const e of edges) {
    if (!paths.has(e.source) || !e.is_hierarchy || e.tree_scope === 'folder_tree' || e.relation === 'folder_tree') continue
    if (!byRelation.has(e.source)) byRelation.set(e.source, new Map())
    byRelation.get(e.source)!.set(e.relation, e.target)
    if (scope && e.tree_scope !== scope) continue
    if (!byNote.has(e.source) || e.relation === 'belongs_to') byNote.set(e.source, e)
  }
  return {byNote, byRelation}
}

export function boardColumns(schema: Schema, field: string, entity: string | undefined, items: BoardItem[], folder?: string) {
  const values = new Set<string>()
  const add = (rule?: Property) => { if (rule?.type === 'enum') for (const v of rule.values || []) values.add(v) }
  // Filtering out the last card from a scoped folder should not remove or reorder its lanes.
  if (entity) boardRules(schema, field, entity, folder).forEach(add)
  const columns = new Map<string, BoardItem[]>()
  for (const item of items) {
    const rule = propertyRuleFor(schema, field, item.entity, item.path)
    add(rule)
    const name = item.value || ''
    const group = columns.get(name) || []
    group.push(item)
    columns.set(name, group)
  }
  if (!entity && !values.size) boardRules(schema, field, entity, folder).forEach(add)
  return [...new Set([...values, ...columns.keys()])].map(value => ({value, items: columns.get(value) || [], writable: values.has(value)}))
}

export function canMove(rule: Property | undefined, from: string, to: string) {
  if (!to || from === to || rule?.type !== 'enum' || !rule.values?.includes(to)) return false
  return !rule.transitions || !Object.hasOwn(rule.transitions, from) || !!rule.transitions[from]?.includes(to)
}

// 读回最新笔记再校验原值。外部更新了状态或实体时，旧卡片不能覆盖它。
export function boardEdit(schema: Schema, item: BoardItem, field: string, next: string, content: string) {
  const source = yamlDoc(frontmatter(content).source)
  const matches = isMap(source.contents) ? source.contents.items.filter(({key}) =>
    isScalar(key) && String(key.value).trim().toLowerCase() === field.trim().toLowerCase()) : []
  const key = matches.length ? String(matches[0].key) : field
  const node = matches[0]?.value
  const value = source.get(key)
  if (matches.length > 1 || (node != null && (!isScalar(node) || node.anchor)) || String(value ?? '') !== item.value) {
    throw Error(tr('属性已变化，请刷新看板后重试'))
  }
  if (!canMove(propertyRuleFor(schema, field, item.entity, item.path), item.value, next)) {
    throw Error(tr('此笔记的 Schema 不允许移到该列'))
  }
  return updateField(content, key, next)
}
