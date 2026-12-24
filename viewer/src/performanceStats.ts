type Phase = 'index' | 'canvas' | 'graph' | 'workspace' | 'pull'
type Timings = Partial<Record<Phase, number>>

// 仅保留当前库的首个成功时间点。页面首次进入从导航开始，换库从确认新库开始。
let current = {root: '', start: 0, times: {} as Timings}
export function trackVault(root: string, initial: boolean) {
  current = {root, start: initial ? 0 : performance.now(), times: {}}
}
export function milestone(root: string, phase: Phase, start = current.start) {
  if (root === current.root) current.times[phase] ??= Math.round(performance.now() - start)
}
export function vaultTimings() { return current.times }

export function frameStats(intervals: number[]) {
  if (!intervals.length) return
  const ordered = [...intervals].sort((a, b) => a - b)
  const total = intervals.reduce((a, b) => a + b, 0)
  return {fps: Math.round(1000 * intervals.length / total),
    p95: Math.round(ordered[Math.ceil(ordered.length * 0.95) - 1]),
    slow: intervals.filter(ms => ms >= 50).length}
}
