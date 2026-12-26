// @vitest-environment jsdom
import {expect, test} from 'vitest'
import type {BoardExecution} from '../src/api'
import {reportRows} from '../src/TaskReport'
import {tr} from '../src/i18n'

const execution: BoardExecution = {
  agent: {id: 'dev/t1', provider:'codex', machine:'dev', state:'done'}, turn: 2, observed_ms: 100,
  events: [{kind:'status', at:10, turn:1, state:'done', title:'previous turn'}],
}

test('missing activity never turns a successful exit into a claim about tests', () => {
  const rows = reportRows({...execution, events_unavailable:true, exit_code:0}, false)
  expect(rows[0].lines).toEqual([tr('本轮未上报摘要'), tr('退出码 {0}', 0)])
  expect(rows[1].lines).toEqual([tr('未记录文件变更')])
  expect(rows[2].lines).toEqual([tr('未记录测试结果')])
  expect(rows[3].lines).toEqual([tr('暂时无法读取执行记录')])
})

test('a successful retry does not erase a failure, an unresolved call or another pending session', () => {
  const rows = reportRows({...execution, detail: 'summary', report: {
    scoped:true, completed:1, failed:1, pending:1, tests:[
      {runner:'go test',state:'failed'}, {runner:'go test',state:'completed'}, {runner:'pytest',state:'started'},
    ],
  }}, true)
  expect(rows[0].lines[0]).toBe('summary')
  expect(rows[2].lines).toEqual(['go test · ' + tr('失败'), 'go test · ' + tr('命令成功'), 'pytest · ' + tr('结果未知')])
  expect(rows[3].warn).toBe(true)
  expect(rows[3].lines).toEqual([tr('{0} 次调用失败，需核对是否已解决',1), tr('{0} 次调用未记录结果',1), tr('还有其他会话未完成，请先核对进展')])
})
