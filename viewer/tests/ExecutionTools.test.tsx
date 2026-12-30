// @vitest-environment jsdom
import {beforeEach, expect, test} from 'vitest'
import type {PersonalExecution} from '../src/api'
import {toolsNotice, trackToolRead} from '../src/executionTools'
import {setLanguage} from '../src/i18n'

const agent = {id:'dev/t6b', machine:'dev', group_id:'team', provider:'agy', state:'working', herdr:true}
const base: PersonalExecution = {agent, pid:34, created_ms:1000, observed_ms:2000, turn:1, events:[]}
const history: PersonalExecution = {...base, messages:[{role:'user', text:'hello', at:1200}],
  tools:[{name:'read', state:'completed', started_ms:1400}], controls:{pause:true, version:'old', fork:'brief'}}
const missing: PersonalExecution = {...base, tools_issue:'unidentified'}

beforeEach(() => setLanguage('zh-CN'))

test.each(['agy', 'codex', 'gemini', 'claude', 'other'])('delays transient tool notices for %s, then clears on recovery', provider => {
  const first = {...missing, agent:{...agent, provider}}
  const pending = trackToolRead(undefined, first, 1000)
  expect(toolsNotice(pending, true)).toBe('')
  expect(toolsNotice(pending, false)).toBe('会话运行中，正在读取工具详情…')
  const retry = trackToolRead(pending, {...first, tools_issue:'missing'}, 15999)
  expect(toolsNotice(retry, true)).toBe('')
  const failed = trackToolRead(retry, {...first, tools_issue:'reader'}, 16000)
  expect(toolsNotice(failed, true)).toBe('会话运行中，工具详情暂时不可用。')
  const ok = trackToolRead(failed, {...first, tools_issue:undefined}, 18500)
  expect(toolsNotice(ok, true)).toBe('')
  expect(toolsNotice(trackToolRead(ok, first, 21000), true)).toBe('')
})

test('only keeps verified history for this turn, without inheriting a control or prompt', () => {
  const transient = trackToolRead(history, missing, 0)
  expect(transient.tools).toEqual(history.tools)
  expect(transient.messages).toEqual(history.messages)
  expect(transient.controls).toBeUndefined()
  expect(trackToolRead(transient, missing, 15000).tools).toBeUndefined()
  for (const change of [{pid:35}, {created_ms:1100}, {turn:2}, {agent:{...agent, provider:'claude'}},
    {agent:{...agent, id:'dev/t7'}}, {agent:{...agent, machine:'remote'}}, {agent:{...agent, group_id:'other'}}]) {
    const next = trackToolRead(transient, {...missing, ...change}, 16000)
    expect(next.tools).toBeUndefined()
    expect(next.messages).toBeUndefined()
    expect(toolsNotice(next, true)).toBe('')
  }
  for (const state of ['permission','question','finished','idle','removed']) {
    const next = trackToolRead(transient, {...missing, agent:{...agent, state}}, 16000)
    expect(next.toolRead).toBeUndefined()
    expect(next.tools).toBeUndefined()
  }
  const ambiguous = trackToolRead(transient, {...missing, tools_issue:'ambiguous'}, 3000)
  expect(ambiguous.tools).toBeUndefined()
  expect(toolsNotice(ambiguous, true)).toBe('会话标识不唯一，未读取工具详情。')
})
