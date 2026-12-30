import test from 'node:test'
import assert from 'node:assert/strict'
import {canVisit, canLink, clearInboxEvents, dedupeInboxLog, findInboxRow, sameCandidate, inboxRows, matchTerminal, emptyInbox, observeInbox, markInboxRead, inboxMachine} from '../src/inboxModel.ts'

const term = {address:'m/t1', pid:42, machine:'m', group_id:'g', state:'live'}
const item = (status, changes = {}, extra = {}) => ({current_vault:true, terminal:{...term, status, ...changes}, ...extra})

test('未打开的工作组内的授权请求同样需要确认', () => {
  const [row] = inboxRows([item('permission')], 'other', [])
  assert.equal(row.status, 'blocked')
  assert.equal(row.filter, 'attention')
})

test('机器归属独立于工作组，失联的远端不能落到本机', () => {
  const machines = [{name:'home',local:true}, {name:'workspace',host:'office',state:'connected'},
    {name:'lab',state:'disconnected'}, {name:'busy',state:'connecting'}]
  for (const [name, host, online, snapshot] of [
    [undefined, 'home', true], ['', 'home', true], ['workspace', 'office', true],
    ['lab', 'lab', false], ['busy', 'busy', false], ['removed', undefined, false],
    ['home', undefined, false],
    ['workspace', 'office', false, 'disconnected'], ['early', undefined, true, 'connected'],
  ]) {
    const m = inboxMachine(name, machines, snapshot)
    assert.deepEqual([m.name, m.host, m.online], [name || '', host, online])
  }
})

test('只允许给在线且没有有效归属的终端关联工作组，拒绝跨库或进程变化', () => {
  const names = new Map([['g', 'archived']])
  const row = item('running', {group_id:'', cwd:'/a'}, {current_vault:false})
  assert.ok(canLink(row, names))
  assert.ok(!canLink(item('done'), names))
  assert.ok(!canLink(item('done', {state:'finished', group_id:''}), names))
  assert.ok(!canLink(item('running', {vault:'foreign', group_id:''}, {current_vault:false}), names))
  assert.ok(sameCandidate(row, row))
  for (const change of [{pid:3},{cwd:'/b'},{vault:'foreign'},{group_id:'g'},{machine:'m2'}])
    assert.ok(!sameCandidate(row, {...row, terminal:{...row.terminal, ...change}}))
})

test('完成不补发，去重，已读和静音仅作用于当前知识库，通知数量有上限', () => {
  const tick = (log, status, turn) => observeInbox(log, inboxRows([item(status, {turn}, {message:'private'}),
    item('blocked',{address:'other'}, {current_vault:false})], 'g', []), turn)
  let log = tick(emptyInbox(), 'done', 1)
  assert.equal(log.events.length, 0)
  log = tick(log, 'blocked', 2)
  assert.equal(tick(log, 'blocked', 2), log)
  log = tick(log, 'done', 2)
  assert.equal(log.events.length, 2)
  assert.ok(!JSON.stringify(log).includes('private'))
  log = markInboxRead(log, e => e.status === 'done')
  assert.deepEqual(log.events.map(e => e.read), [true,false])
  assert.equal(tick({...log, muted:['g']}, 'error', 3).events.length, 2)
  for (let i=3; i<120; i++) log = tick(log, 'done', i)
  assert.equal(log.events.length, 100)
  assert.equal(log.events[0].turn, 119)
})

test('Inbox 按待处理优先排列，区分任务完成、进程退出和未知状态', () => {
  const rows = inboxRows([item('idle'), item('running'), item('done'), item('blocked'),
    item('running', {state:'finished'}, {exit_code:1}), item('idle', {state:'finished'}, {exit_code:0}),
    item('unreported'), item('working'), item('error')], 'g', [])
  assert.deepEqual(rows.map(r=>r.status), ['blocked','error','error','working','working','done','finished','idle','unknown'])
  assert.deepEqual(rows.map(r=>r.filter), ['attention','attention','attention','working','working','done','other','other','other'])
})

test('同名的其他库、无归属、已退出或已删除工作组不能跳转，也不继承当前组审批', () => {
  const groups = new Map([['g','Default']])
  const rows = inboxRows([item('idle', {}, {current_vault:false}), item('idle',{group_id:''}),
    item('done',{state:'finished'}), item('idle',{group_id:'deleted'}), item('idle')], 'g',
    [{terminal:term.address, permissions:[{}]}])
  assert.deepEqual(rows.map(r=>canVisit(r, groups)), [true,false,false,false,false])
  assert.equal(rows.filter(r=>r.status === 'blocked').length, 1)
})

test('跳转前拒绝被回收、换组、换机器或退出的终端', () => {
  assert.equal(matchTerminal(term, [term]), term)
  for (const change of [{pid:43},{group_id:'g2'},{address:'m/t2'},{machine:'another'},{state:'finished'}]) {
    assert.equal(matchTerminal(term, [{...term,...change}]), undefined)
  }
})

test('未关联知识库的在线跨机 Agent 正常通知，跳过已退出残余并去重可清空', () => {
  const unlinked = (status, turn = 1, extra = {}) => ({
    current_vault: false,
    terminal: {address: 'workspace/t5z', pid: 88, machine: 'workspace', state: 'live', title: 'agy', status, turn, ...extra},
  })
  const deadUnlinked = {
    current_vault: false,
    terminal: {address: 'workspace/t0', pid: 10, machine: 'workspace', state: 'finished', status: 'error'},
    exit_code: 1,
  }
  let log = observeInbox(emptyInbox(), inboxRows([unlinked('working', 1), deadUnlinked], 'g', []), 100)
  assert.equal(log.events.length, 0)
  log = observeInbox(log, inboxRows([unlinked('done', 1)], 'g', []), 200)
  assert.equal(log.events.length, 1)
  assert.equal(log.events[0].title, 'agy')
  assert.equal(log.events[0].group, '')

  // 同轮状态抖动不叠加重复通知
  log = observeInbox(log, inboxRows([unlinked('blocked', 2)], 'g', []), 300)
  log = observeInbox(log, inboxRows([unlinked('working', 2)], 'g', []), 310)
  log = observeInbox(log, inboxRows([unlinked('blocked', 2)], 'g', []), 320)
  assert.equal(log.events.filter(e => e.turn === 2 && e.status === 'blocked').length, 1)

  // 历史重复数据可被 dedupeInboxLog 清理
  const duped = dedupeInboxLog({...log, events: [log.events[0], {...log.events[0], at: 299}, ...log.events.slice(1)]})
  assert.equal(duped.events.length, log.events.length)

  // 会话改绑工作组后仍能通过地址/机器/进程号找到在线行
  const rebound = inboxRows([unlinked('blocked', 2, {group_id: 'g'})], 'g', [])
  assert.equal(findInboxRow(log.events[0], rebound)?.terminal.address, 'workspace/t5z')

  // 清空记录后同状态不会在下次轮询重复弹出
  const cleared = clearInboxEvents(log, () => true)
  assert.equal(cleared.events.length, 0)
  assert.equal(observeInbox(cleared, inboxRows([unlinked('blocked', 2)], 'g', []), 400).events.length, 0)
})
