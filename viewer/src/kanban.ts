import type {BoardItem} from './mygo'
import {allPropertyKeys, propertyRuleFor} from './queryBuilder.ts'
import {frontmatter, updateField, yamlDoc, type Property, type Schema} from './vault.ts'
import {tr} from './i18n.ts'

export function boardFields(schema: Schema, entity?: string) {
  return allPropertyKeys(schema).filter(key => key !== 'kind' && (
    propertyRuleFor(schema, key, entity)?.type === 'enum' ||
    schema.entities?.some(e => (!entity || e.entity === entity) && e.properties?.[key]?.type === 'enum') ||
    schema.scoped_properties?.some(s => s.properties[key]?.type === 'enum')
  )).sort((a, b) => Number(b === 'status') - Number(a === 'status'))
}

export function boardColumns(schema: Schema, field: string, entity: string | undefined, items: BoardItem[]) {
  const values = new Set<string>()
  const add = (rule?: Property) => { if (rule?.type === 'enum') for (const v of rule.values || []) values.add(v) }
  if (entity) add(propertyRuleFor(schema, field, entity))
  const columns = new Map<string, BoardItem[]>()
  for (const item of items) {
    const rule = propertyRuleFor(schema, field, item.entity, item.path)
    add(rule)
    const name = item.value || ''
    const group = columns.get(name) || []
    group.push(item)
    columns.set(name, group)
  }
  if (!values.size) add(schema.properties?.[field])
  return [...new Set([...values, ...columns.keys()])].map(value => ({value, items: columns.get(value) || [], writable: values.has(value)}))
}

export function canMove(rule: Property | undefined, from: string, to: string) {
  if (!to || from === to || rule?.type !== 'enum' || !rule.values?.includes(to)) return false
  return !rule.transitions || !Object.hasOwn(rule.transitions, from) || !!rule.transitions[from]?.includes(to)
}

// 读回最新笔记再校验原值。外部更新了状态或实体时，旧卡片不能覆盖它。
export function boardEdit(schema: Schema, item: BoardItem, field: string, next: string, content: string) {
  const source = yamlDoc(frontmatter(content).source)
  const value = source.get(field)
  if ((value ?? '') !== item.value) throw Error(tr('属性已变化，请刷新看板后重试'))
  if (!canMove(propertyRuleFor(schema, field, item.entity, item.path), item.value, next)) {
    throw Error(tr('此笔记的 Schema 不允许移到该列'))
  }
  return updateField(content, field, next)
}
