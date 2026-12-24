import test from 'node:test'
import assert from 'node:assert/strict'
import {canVisit, inboxRows, matchTerminal} from '../src/inboxModel.ts'

const term = {address:'m/t1', pid:42, machine:'m', group_id:'g', state:'live'}
const item = (status, changes = {}, extra = {}) => ({current_vault:true, terminal:{...term, status, ...changes}, ...extra})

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
