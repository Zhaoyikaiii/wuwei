import test from 'node:test'
import assert from 'node:assert/strict'
import {current, restoreGroups} from '../src/groupState.ts'
import {closeCards, openCard} from '../src/walkState.ts'
import {encodeSnapshots, readSnapshots, recordVisits, snapshotGroup, visitChanges, readVisits, snapshotsKey, terminalLayout} from '../src/workspaceHistory.ts'

const root = 'D:/notes'
const group = current(restoreGroups(root))
const rect = {x: -33, y: 20, w: 310, h: 420}
const first = openCard(group.walk, 'one.md', undefined, () => rect)
const both = {...group, walk:openCard(first, 'two.md', 'one.md', () => ({...rect, x:350}))}

test('工作区快照还原布局并隔离知识库、机器与运行时状态', () => {
  const term = {...rect, id:'runtime', terminal:'workspace:1', program:'codex', machine:'workspace',
    title:'terminal', cwd:'/tmp/a b', sessionId:'secret', generation:5, retries:3, status:'ready'}
  const saved = {...both, launch:{machine:term.machine, cwd:term.cwd, command:'codex', yolo:true}}
  const camera = {x:20, y:10, zoom:0.8}
  const raw = encodeSnapshots([{name:'example',time:1,group:saved,terminals:terminalLayout([term]),camera}])
  assert.doesNotMatch(raw, /runtime|sessionId|secret|generation|retries|ready|yolo/)
  const [entry] = readSnapshots(root, group.id, raw)
  assert.equal(entry.terminals[0].cwd,term.cwd)
  assert.deepEqual(entry.camera,camera)
  assert.equal(entry.group.walk.items[1].x,350)
  assert.equal(entry.group.walk.hops.length,1)
  assert.notEqual(snapshotsKey(root,group.id),snapshotsKey(root+'2',group.id))
  assert.throws(() => readSnapshots(root,'other',raw))
  for (const invalid of [raw.replace('"zoom":0.8','"zoom":0'),raw.replace('"w":310','"w":0'),'{}']) {
    assert.throws(() => readSnapshots(root,group.id,invalid))
  }
  for (const [missing, expected] of [[[],['one.md','two.md']],[['two.md'],['one.md']],[['one.md','two.md'],[]]]) {
    const next = snapshotGroup({...group,name:'renamed', launch:{...saved.launch,machine:'other'}},entry.group,new Set(missing))
    assert.equal(next.name,'renamed')
    assert.equal(next.launch.machine,'workspace')
    assert.ok(!next.launch.yolo)
    assert.deepEqual(next.walk.items.map(c=>c.path),expected)
  }
})

test('最近访问去重，批量关闭优先记录焦点，切组和切库不虚构关闭记录', () => {
  const blank = readVisits(null)
  const prior = recordVisits(blank, visitChanges(undefined,both,'two.md'), 1)
  for (const [after, closed] of [
    [group,['two.md','one.md']],
    [{...both,walk:closeCards(both.walk,new Set(['one.md']))},['one.md']],
    [{...group,id:'other'},[]],
    [current(restoreGroups('new vault')),[]],
  ]) assert.deepEqual(visitChanges(both,after,null).closed,closed)
  const state = recordVisits(prior,visitChanges(both,group,null),2)
  const reopened = recordVisits(state,visitChanges(group,both,'two.md'),3)
  assert.deepEqual(reopened.opened,[{path:'two.md',time:3}])
  assert.deepEqual(reopened.closed,[{path:'one.md',time:2}])
  const many = Array.from({length:80},(_,i)=>String(i))
  assert.equal(recordVisits(blank,{opened:'',closed:many},4).closed.length,60)
})
