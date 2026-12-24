import test from 'node:test'
import {machineRetry} from '../src/inboxModel.ts'
import assert from 'node:assert/strict'
import {canVisit, canLink, canRemove, sameCandidate, inboxRows, matchTerminal, emptyInbox, observeInbox, markInboxRead, inboxMachine} from '../src/inboxModel.ts'

const term = {address:'m/t1', pid:42, machine:'m', group_id:'g', state:'live'}
const item = (status, changes = {}, extra = {}) => ({current_vault:true, terminal:{...term, status, ...changes}, ...extra})

test('重连只跟随当前工作组实际在线过的终端，短暂掉线不立即发起请求', () => {
  const online = {name:'box', target:'ssh-box', state:'connected'}
  const offline = {...online, state:'disconnected'}
  const before = machineRetry(undefined, 'vault/a', online, true, 1)
  for (const [name, prior, scope, machine] of [
    ['异机初次打开', undefined, 'vault/a', offline],
    ['本组没有终端', before, 'vault/a', online],
    ['切换工作组', before, 'vault/b', offline],
    ['同名机器改指', before, 'vault/a', {...offline, target:'other'}],
    ['临时机器', before, 'vault/a', {...offline, temporary:true}],
  ]) assert.equal(machineRetry(prior, scope, machine, false, 100), undefined, name)
  let plan = before
  for (const [now, attempts] of [[100,0],[4_000,0],[5_100,1],[25_000,1],[25_100,2],[85_100,3],[200_000,3]]) {
    plan = machineRetry(plan, 'vault/a', offline, false, now)
    assert.equal(plan.attempts, attempts)
  }
})

test('批量清理只包含当前知识库已绑定并明确退出的进程', () => {
  for (const [name, row, eligible] of [
    ['本轮完成仍在线', item('done'), false],
    ['未知状态', item('idle', {state: 'lost'}), false],
    ['已退出', item('done', {state: 'finished'}), true],
    ['异常退出', item('error', {state: 'finished'}), true],
    ['未关联', item('done', {state: 'finished', group_id: ''}), false],
    ['其他知识库', item('done', {state: 'finished'}, {current_vault: false}), false],
  ]) assert.equal(canRemove(row), eligible, name)
})

test('机器归属独立于工作组，失联的远端不能落到本机', () => {
  const machines = [{name:'home',local:true}, {name:'workspace',host:'office',state:'connected'},
    {name:'lab',state:'disconnected'}, {name:'busy',state:'connecting'}]
  for (const [name, host, online, reconnect, snapshot] of [
    [undefined, 'home', true, false], ['', 'home', true, false], ['workspace', 'office', true, false],
    ['lab', 'lab', false, true], ['busy', 'busy', false, false], ['removed', undefined, false, false],
    ['home', undefined, false, false],
    ['workspace', 'office', false, true, 'disconnected'], ['early', undefined, true, false, 'connected'],
  ]) {
    const m = inboxMachine(name, machines, snapshot)
    assert.deepEqual([m.name, m.host, m.online, m.reconnect], [name || '', host, online, reconnect])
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
