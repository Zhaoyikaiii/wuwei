import assert from 'node:assert/strict'
import test from 'node:test'
import {frameStats, milestone, trackVault, vaultTimings} from '../src/performanceStats.ts'

test('切库后舍弃旧库异步结果和重复上报的首帧', () => {
  trackVault('first', true)
  milestone('first', 'canvas')
  const first = vaultTimings().canvas
  milestone('first', 'canvas', -10000)
  assert.equal(vaultTimings().canvas, first)
  trackVault('second', false)
  milestone('first', 'pull')
  assert.deepEqual(vaultTimings(), {})
})

test('帧率按总时长计算，慢帧包含 50 毫秒，P95 使用最近秩', () => {
  for (const [frames, expected] of [
    [[], undefined],
    [[50], {fps: 20, p95: 50, slow: 1}],
    [[100, ...Array(19).fill(20)], {fps: 42, p95: 20, slow: 1}],
  ]) assert.deepEqual(frameStats(frames), expected)
})
