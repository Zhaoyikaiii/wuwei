import {useEffect, useState} from 'react'
import {tr} from './i18n'
import {frameStats, vaultTimings} from './performanceStats'

function snapshot() {
  const memory = (performance as Performance & {memory?: {usedJSHeapSize: number}}).memory
  return {
    cards: document.querySelectorAll('.walk-plane .card-content').length,
    terminals: document.querySelectorAll('.herdr-grid[data-mounted]').length,
    heap: memory && (memory.usedJSHeapSize / 1048576).toFixed(1),
  }
}

export function PerformancePanel() {
  const [open, setOpen] = useState(false)
  return <details className="perf-panel" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{tr('性能诊断')}</summary>
    {open && <Measurements />}
  </details>
}

function Measurements() {
  const [sample, setSample] = useState(snapshot)
  const [result, setResult] = useState<ReturnType<typeof frameStats>>()
  const [running, setRunning] = useState(false)
  const times = vaultTimings()
  useEffect(() => {
    if (!running) return
    const intervals: number[] = []
    let frame = 0, previous: number | undefined
    const next = (time: number) => {
      if (previous !== undefined && time > previous) intervals.push(time - previous)
      previous = time
      frame = requestAnimationFrame(next)
    }
    const reset = () => { previous = undefined }
    document.addEventListener('visibilitychange', reset)
    frame = requestAnimationFrame(next)
    const timer = window.setTimeout(() => {
      setSample(snapshot())
      setResult(frameStats(intervals))
      setRunning(false)
    }, 10000)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [running])
  const ms = (n?: number) => n == null ? '—' : n + ' ms'
  return <>
    <p>{tr('首次打开从页面加载计时，换库从识别新库计时。各阶段可能并行。')}</p>
    <dl>
      <dt>{tr('索引就绪')}</dt><dd>{ms(times.index)}</dd>
      <dt>{tr('画布可操作')}</dt><dd>{ms(times.canvas)}</dd>
      <dt>{tr('关系图首帧')}</dt><dd>{ms(times.graph)}</dd>
      <dt>{tr('工作区检查完成')}</dt><dd>{ms(times.workspace)}</dd>
      <dt>{tr('Git 拉取用时')}</dt><dd>{ms(times.pull)}</dd>
      <dt>{tr('已挂载笔记 / 终端渲染器')}</dt><dd>{sample.cards} / {sample.terminals}</dd>
      {sample.heap && <><dt>{tr('JS 堆占用估算')}</dt><dd>{sample.heap} MiB</dd></>}
    </dl>
    <div className="flex-row">
      <button type="button" className="plain-button" onClick={() => { setResult(undefined); setRunning(!running) }}>
        {running ? tr('停止采样') : tr('采样 10 秒')}
      </button>
      <button type="button" className="text-button" onClick={() => setSample(snapshot())}>{tr('刷新')}</button>
    </div>
    {running ? <p role="status">{tr('请在画布上连续平移或缩放。收起面板会停止采样。')}</p>
      : result ? <output>{result.fps} FPS · P95 {result.p95} ms · {tr('慢帧 {0} 次', result.slow)}</output> : null}
    <p>{tr('采样统计页面刷新间隔，达到 50 ms 计为慢帧。空闲时的读数不能代表画布性能。')}</p>
  </>
}
