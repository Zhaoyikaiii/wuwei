import assert from 'node:assert/strict'
import test from 'node:test'
import {sessionDigest, sessionPoints} from '../src/sessionDigest.ts'

test('按主题整理会话，仅将选中条目和对应来源加入草稿', () => {
  const shared = '完成跨设备验证'
  const sections = sessionPoints([
    {machine:'office', title:'一次验证', highlights:[shared,'推送失败','下一步重试']},
    {machine:'home', title:'再次验证', highlights:[shared,'仍需复查结果']},
  ])
  assert.deepEqual(sections.map(s => s.lines.length),[1,1,2])
  for (const [selected, expected] of [
    [[], ''],
    [[shared], '### 进展与结论\n\n- 完成跨设备验证  \n  — office · 一次验证、home · 再次验证'],
    [['推送失败','下一步重试'], '### 风险与阻塞\n\n- 推送失败  \n  — office · 一次验证\n\n### 下一步\n\n- 下一步重试  \n  — office · 一次验证'],
  ]) assert.equal(sessionDigest(sections,new Set(selected)),expected)
})
