import type {MetricPoint} from './mygo'

export type Metric = 'cpu' | 'memory' | 'disk' | 'agents' | 'pending'

function value(point: MetricPoint, metric: Metric) {
  if (metric === 'memory') return point.memory_total ? 100 * point.memory_used / point.memory_total : null
  if (metric === 'disk') return point.disk_total ? 100 * point.disk_free / point.disk_total : null
  if (metric === 'pending' && !point.outbox) return null
  return point[metric]
}

// Server clock, one observation per minute. Keep empty buckets blank even
// when only a handful of points are available on either side of a gap.
export function metricSeries(points: MetricPoint[], metric: Metric, since: number, until: number) {
  const percent = metric !== 'agents' && metric !== 'pending'
  const samples = points.flatMap(p => {
    const n = value(p, metric)
    return n == null || p.time_ms < since || p.time_ms > until ? [] :
      [{time:p.time_ms, value:n, x:100 * (p.time_ms - since) / (until - since)}]
  })
  const max = percent ? 100 : Math.max(1, ...samples.map(p => p.value))
  const data = samples.map(p => ({...p, y:100 - 100 * p.value / max}))
  const path = data.map(({time, x, y}, i) => {
    const gap = i === 0 || Math.floor(time / 60000) - Math.floor(data[i - 1].time / 60000) > 1
    return (gap ? 'M' : 'L') + x.toFixed(3) + ' ' + y.toFixed(2) + (gap ? 'h0.001' : '')
  }).join('')
  return {data, max, path, percent}
}
