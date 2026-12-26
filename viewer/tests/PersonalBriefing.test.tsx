// @vitest-environment jsdom
import {expect, test, vi} from 'vitest'
import {briefingGroups, briefingSnapshot, compareBriefing, completion, readBriefing, rememberBriefing} from '../src/briefing'
import {getTaskBriefing, type BoardTracking} from '../src/api'
import type {BoardItem} from '../src/mygo'

const schema = {properties: {status: {type: 'enum', values: ['todo', 'in_progress', 'blocked', 'done'],
  transitions: {todo: ['in_progress'], done: []}}}}
const task = (name: string, value = 'in_progress'): BoardItem =>
  ({path: name + '.md', title: name, value, entity: 'task', content_hash: name + '-v1'})
const link = (name: string, id: number, state: string): BoardTracking =>
  ({path: name + '.md', agent_id: 'dev/t' + id, machine: 'dev', created_ms: id, state})

test('a briefing counts each task once and opens the session needing attention first', () => {
  const items = [task('build'), task('review'), task('local'), task('stuck', 'blocked'), task('pack'),
    task('closed', 'done'), {...task('project'), entity: 'project'}]
  const tracking = [
    link('build', 1, 'done'), link('build', 2, 'working'), link('build', 3, 'permission'),
    link('review', 4, 'done'), link('review', 5, 'done'),
    link('pack', 6, 'done'), link('pack', 7, 'working'), link('closed', 8, 'permission'),
  ]
  const groups = briefingGroups(schema, items, tracking)
  expect(groups.map(([section, rows]) => [section, rows.map(r => r.item.title)])).toEqual([
    ['等待授权', ['build']], ['需要处理', ['stuck']], ['待验收', ['review']], ['进行中', ['local', 'pack']],
  ])
  expect(groups[0][1][0].link?.agent_id).toBe('dev/t3')
  expect(groups[0][1][0].links).toHaveLength(3)
  expect(groups[2][1][0].links).toHaveLength(2)
  expect(groups[3][1][1].link?.agent_id).toBe('dev/t7')
})

test('an unresolved prerequisite blocks review even when all linked turns succeeded', () => {
  const taskWithDependency = {...task('ship'),waiting:true}
  const groups = briefingGroups(schema, [taskWithDependency], [link('ship', 1, 'done')])
  expect(groups[0][0]).toBe('等待前置')
  expect(completion(schema,groups[0][1][0].item)).toBeUndefined()
  expect(completion(schema,task('ship'))?.review).toBe(true)
})

test('stale, failed, unverified and disallowed results stay out of Ready for review', () => {
  const groups = briefingGroups(schema, [
    task('outdated'), task('unknown'), task('failed'), task('noMove', 'todo'), task('finished'),
    {...task('noHash'), content_hash: undefined}, task('error'), task('idle'),
  ], [
    link('outdated', 1, 'done'), {...link('outdated', 2, 'permission'), stale: true},
    {...link('unknown', 3, 'done'), created_ms: 0}, {...link('failed', 4, 'done'), failed: true},
    link('noMove', 5, 'done'), link('finished', 6, 'finished'), link('noHash', 7, 'done'),
    link('error', 8, 'error'), link('idle', 9, 'idle'),
  ])
  expect(groups.map(([section, rows]) => [section, rows.map(r => r.item.title)])).toEqual([
    ['需要处理', ['failed', 'error']], ['进度未更新', ['outdated', 'unknown']],
    ['待核对', ['noMove', 'finished', 'noHash', 'idle']],
  ])
  expect(briefingGroups(schema)).toEqual([])
})

test('changes compare against the last visit, including secondary sessions, without counting reordered links', () => {
  const items = [task('a'), task('b'), task('c'), task('d'), task('hidden')]
  const tracking = [link('a', 1, 'permission'), link('a', 2, 'working'), link('b', 3, 'working')]
  const groups = briefingGroups(schema, items, tracking)
  const prior = briefingSnapshot(groups)
  expect(compareBriefing(groups).changes.size).toBe(0)
  expect(compareBriefing(briefingGroups(schema, items, [...tracking].reverse()), prior).changes.size).toBe(0)
  const next = briefingGroups(schema, [task('a'), task('b'), {...task('c'), content_hash: 'v2'}, task('e')], [
    tracking[0], {...tracking[1], progress: 40}, {...tracking[2], state: 'done'},
  ])
  const {all, snapshot, changes} = compareBriefing(next, prior, [task('d', 'done'), task('not-seen', 'done')])
  expect(Object.fromEntries(changes)).toEqual({'a.md':'有更新', 'b.md':'进行中', 'c.md':'有更新', 'd.md':'进行中', 'e.md':'新增'})
  expect(all.at(-1)?.[0]).toBe('已完成')
  expect(compareBriefing(next, snapshot, [task('d', 'done')]).changes.size).toBe(0)
})

test('visits are scoped to a vault, contain no task title and tolerate invalid storage', () => {
  const seen = briefingSnapshot(briefingGroups(schema, [{...task('task'), title:'private title'}]))
  rememberBriefing('one', seen)
  expect(readBriefing('one')).toEqual(seen)
  expect(readBriefing('two')).toBeUndefined()
  expect(localStorage.getItem('wuwei.briefing.v1.one')).not.toContain('private title')
  localStorage.setItem('wuwei.briefing.v1.one', '[["task.md",["bad","id"]]]')
  expect(readBriefing('one')).toBeUndefined()
})

test('large briefings check all previous paths without exceeding the assistant request size', async () => {
  const previous = Array.from({length: 3000}, (_, i) => '项目/'.repeat(15) + i + '.md')
  const checked: string[] = []
  vi.stubGlobal('WUWEI_API_ORIGIN', '')
  vi.stubGlobal('fetch', async (_url: string, {body}: {body: string}) => {
    expect(new TextEncoder().encode(body).byteLength).toBeLessThan(256 * 1024)
    const paths = JSON.parse(body).previous
    checked.push(...paths)
    return Response.json({tasks: [task(String(checked.length))], links: [], completed: [{path: paths[0]}]})
  })
  try {
    const result = await getTaskBriefing('vault', previous)
    expect(checked).toEqual(previous)
    expect(result.tasks).toEqual([task('3000')])
    expect(result.completed).toHaveLength(2)
  } finally { vi.unstubAllGlobals() }
})
