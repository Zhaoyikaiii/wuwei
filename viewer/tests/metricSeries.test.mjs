import test from 'node:test'
import assert from 'node:assert/strict'
import {metricSeries} from '../src/metricSeries.ts'

const points = [0, 60000, 90000, 120000, 240000, 300000].map((time_ms, i) => ({
  time_ms, cpu:30, disk_total:i === 2 ? 0 : 200, disk_free:i === 3 ? 0 : 20,
  memory_total:1024, memory_used:512, agents:i, outbox:i !== 2, pending:0,
}))

test('metric history uses server times and preserves missing minutes', () => {
  const {data,path,percent,max} = metricSeries(points, 'cpu', 60000, 240000)
  assert.equal(data.length,4)
  assert.deepEqual(data.map(p => p.time), [60000,90000,120000,240000])
  assert.equal(data[0].x,0)
  assert.equal(data[3].x,100)
  assert.equal(data[3].y,70)
  assert.equal(path.match(/M/g).length,2)
  assert.equal(percent,true)
  assert.equal(max,100)
})

test('unknown disks stay blank, a full disk remains zero, counts scale independently', () => {
  const series = key => metricSeries(points,key,60000,240000)
  assert.deepEqual(series('disk').data.map(p => p.value), [10,0,10])
  assert.equal(series('memory').data[0].value,50)
  assert.equal(series('agents').max,4)
  assert.equal(series('agents').percent,false)
  assert.equal(series('pending').max,1)
  assert.equal(series('pending').data.length,3)
  assert.equal(series('pending').data[0].y,100)
  assert.equal(metricSeries([], 'cpu', 1, 2).path,'')
})
