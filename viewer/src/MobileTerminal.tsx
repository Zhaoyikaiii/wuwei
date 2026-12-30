import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {agentApi} from './api'
import type {HerdrInboxItem} from './mygo'
import {tr} from './i18n'

// Use xterm only as a local VT parser. In particular, do not open its DOM
// renderer, forward input, measure the phone or resize the remote PTY.
export function MobileTerminal({session, end}: {session: HerdrInboxItem; end: () => void}) {
  const [screen, setScreen] = useState<{text: string; cols: number; rows: number}>()
  const [paused, setPaused] = useState(false)
  const [wrap, setWrap] = useState(false)
  const view = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  function scrollToEnd() {
    const el = view.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }
  useLayoutEffect(scrollToEnd, [screen, wrap])
  useEffect(() => {
    const resize = new ResizeObserver(scrollToEnd)
    resize.observe(view.current!)
    return () => resize.disconnect()
  }, [])
  useEffect(() => {
    let disposed = false
    let cleanup: (() => void) | undefined
    async function watch() {
      const {Terminal} = await import('@xterm/xterm')
      if (disposed) return
      const parser = new Terminal({disableStdin: true, scrollback: 300})
      cleanup = () => parser.dispose()
      let draw = 0
      function paint() {
        draw = 0
        const buffer = parser.buffer.active
        const lines = []
        for (let i = 0; i < buffer.length; ++i) lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
        setScreen({text: lines.join('\n').trimEnd(), cols: parser.cols, rows: parser.rows})
      }
      function schedule() {
        if (!disposed && !draw) draw = requestAnimationFrame(paint)
      }
      const close = agentApi.watchInboxTerminal(session, frame => {
        if (frame.cols && frame.rows) {
          parser.resize(frame.cols, frame.rows)
          schedule()
        }
        if (frame.data) parser.write(Uint8Array.from(atob(frame.data), c => c.charCodeAt(0)), schedule)
      }, end)
      cleanup = () => {
        close()
        cancelAnimationFrame(draw)
        parser.dispose()
      }
    }
    void watch().catch(() => { if (!disposed) end() })
    return () => {
      disposed = true
      cleanup?.()
    }
  }, [session, end])
  return <>
    <div ref={view} className="mobile-scroll mobile-screen" tabIndex={0} role="region" aria-label={tr('终端')} onScroll={event => {
      const el = event.currentTarget
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 24
      setPaused(!follow.current)
    }}>
      {screen ? <pre data-wrap={wrap}>{screen.text}</pre> : <p role="status">{tr('正在读取终端…')}</p>}
    </div>
    {screen && <div className="mobile-terminal-status">
      <span>{screen.cols}×{screen.rows}{paused && ' · ' + tr('已暂停')}</span>
      <button type="button" onClick={() => setWrap(!wrap)}>{tr(wrap ? '原宽' : '折行')}</button>
    </div>}
  </>
}
