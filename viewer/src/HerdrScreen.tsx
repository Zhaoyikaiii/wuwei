import {tr} from './i18n.ts'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {useNearCanvas} from './useNearCanvas'
import type {Terminal} from '@xterm/xterm'
import terminalCss from '@xterm/xterm/css/xterm.css' with {type: 'text'}
import {terminalRetryDelay} from './workspaceTerminal'
import {agentApi, copyText, errorText, type HerdrTerminal} from './api'
import {eventToStroke, expandSequence, formatCombo, resolveShortcut, stepSequence} from './commands'
import {useView} from './store'
import {Icon} from './Icon'
import {terminalLabels} from './agentLabels'
import {terminalScroll} from './terminalScroll'

export function focusCanvasFromTerminal(notePath?: string) {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const byPath = notePath
    ? document.querySelector<HTMLElement>(`.walk-card:not(.terminal-card)[data-note-path="${CSS.escape(notePath)}"] .card-body-scroll`) ||
      document.querySelector<HTMLElement>(`.walk-card:not(.terminal-card)[data-note-path="${CSS.escape(notePath)}"]`)
    : null
  const target =
    byPath ||
    document.querySelector<HTMLElement>('.walk-card:not(.terminal-card)[data-active=true] .card-body-scroll') ||
    document.querySelector<HTMLElement>('.walk-card:not(.terminal-card)[data-active=true]') ||
    document.querySelector<HTMLElement>('.walk-card:not(.terminal-card) .card-body-scroll') ||
    document.querySelector<HTMLElement>('.global-plot')
  if (target) {
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    target.focus({preventScroll: true})
  }
}

// xterm 打开、缩放和测量字宽时会反复注入样式。将样式限制在各自终端内，避免整张画布重新排版。
function terminalHost(grid: HTMLElement) {
  const root = grid.shadowRoot ?? grid.attachShadow({mode: 'open'})
  const style = document.createElement('style'), host = document.createElement('div')
  style.textContent = terminalCss + `
    *,*::before,*::after{box-sizing:border-box}
    textarea{font:inherit;color:inherit}
    .xterm-scrollable-element>.scrollbar{display:none!important}
    .xterm .xterm-viewport{background:var(--ui-terminal-viewport-bg,${darkTerminal.background})}
  `
  root.replaceChildren(style, host)
  return host
}

function terminalInput(scope: string) {
  return document.querySelector(scope + ' .herdr-grid[data-mounted]')?.shadowRoot?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
}

export function focusActiveTerminal(): boolean {
  const xtermInput =
    terminalInput('.agent-panel:not([hidden])') ||
    terminalInput('.terminal-card[data-active=true]') ||
    terminalInput('.terminal-card') ||
    terminalInput('.herdr-screen')
  if (xtermInput) {
    xtermInput.focus()
    return true
  }
  const composer = document.querySelector<HTMLElement>('.agent-panel:not([hidden]) textarea, .agent-panel:not([hidden]) input')
  if (composer) {
    composer.focus()
    return true
  }
  return false
}

export function focusCanvasTerminalById(id: string): boolean {
  const esc = CSS.escape(id)
  const xtermInput = terminalInput(`[data-terminal-id="${esc}"]`)
  if (xtermInput) {
    xtermInput.focus()
    return true
  }
  const card = document.querySelector<HTMLElement>(`[data-terminal-id="${esc}"]`)
  if (card) {
    if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1')
    card.focus({preventScroll: true})
    return true
  }
  return false
}

export function focusLeftSidebar(): boolean {
  const target =
    document.querySelector<HTMLElement>('.library[data-open=true] .library-results button[aria-current=true]') ||
    document.querySelector<HTMLElement>('.library[data-open=true] .library-results button') ||
    document.querySelector<HTMLElement>('.library[data-open=true] .folder-tree button') ||
    document.querySelector<HTMLElement>('.library[data-open=true] button')
  if (target) {
    target.focus()
    return true
  }
  return false
}

const TERMINAL_FONT_FAMILY = [
  '"JetBrainsMono NFM"',
  '"JetBrainsMono Nerd Font Mono"',
  '"JetBrainsMono NF"',
  '"JetBrainsMono Nerd Font"',
  '"CaskaydiaMono NFM"',
  '"CaskaydiaMono Nerd Font Mono"',
  '"CaskaydiaCove NFM"',
  '"CaskaydiaCove Nerd Font Mono"',
  '"CaskaydiaCove NF"',
  '"CaskaydiaCove Nerd Font"',
  '"MesloLGS NF"',
  '"MesloLGS Nerd Font"',
  '"FiraCode Nerd Font Mono"',
  '"FiraCode Nerd Font"',
  '"Hack Nerd Font Mono"',
  '"Hack Nerd Font"',
  '"IoskeleyMono Nerd Font"',
  '"Cascadia Mono"',
  '"Cascadia Code"',
  '"JetBrains Mono"',
  '"SF Mono"',
  'Menlo',
  'Consolas',
  '"Symbols Nerd Font Mono"',
  '"Symbols Nerd Font"',
  '"Microsoft YaHei UI"',
  '"PingFang SC"',
  'monospace',
].join(', ')

const TERMINAL_FONT_STORAGE_KEY = 'wuwei.terminalFontSize.v1'
const DEFAULT_TERMINAL_FONT_SIZE = 14
const MIN_TERMINAL_FONT_SIZE = 10
const MAX_TERMINAL_FONT_SIZE = 26

function clampTerminalFontSize(n: number) {
  return Math.max(MIN_TERMINAL_FONT_SIZE, Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(n)))
}

function readTerminalFontSize(): number {
  try {
    const raw = localStorage.getItem(TERMINAL_FONT_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    return Number.isFinite(parsed) ? clampTerminalFontSize(parsed) : DEFAULT_TERMINAL_FONT_SIZE
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE
  }
}

function writeTerminalFontSize(size: number) {
  const next = clampTerminalFontSize(size)
  try { localStorage.setItem(TERMINAL_FONT_STORAGE_KEY, String(next)) } catch {}
  window.dispatchEvent(new CustomEvent('wuwei:terminal-font-size', {detail: next}))
  return next
}

const darkTerminal = {
  background: '#12151a',
  foreground: '#e4e8f0',
  cursor: '#f1f5f9',
  cursorAccent: '#12151a',
  selectionBackground: '#335478',
  black: '#1e242c',
  red: '#f87171',
  green: '#6ee7b7',
  yellow: '#fcd34d',
  blue: '#7dd3fc',
  magenta: '#d8b4fe',
  cyan: '#67e8f9',
  white: '#e2e8f0',
  brightBlack: '#8896a8',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde68a',
  brightBlue: '#93c5fd',
  brightMagenta: '#e9d5ff',
  brightCyan: '#a5f3fc',
  brightWhite: '#f8fafc',
}
const lightTerminal = {
  background: '#00000000', foreground: '#24282c', cursor: '#24282c', cursorAccent: '#ffffff',
  selectionBackground: '#b7d8fa', black: '#202429', red: '#ae2424', green: '#126744', yellow: '#865000',
  blue: '#19519d', magenta: '#7d349b', cyan: '#006478', white: '#4e5663', brightBlack: '#626b76',
  brightRed: '#c42929', brightGreen: '#08734b', brightYellow: '#975700', brightBlue: '#1261ba',
  brightMagenta: '#963dbc', brightCyan: '#007087', brightWhite: '#414853',
}

function panelSize(t: Terminal, grid: HTMLElement, box: HTMLElement) {
  if (box.clientWidth < 40 || box.clientHeight < 40 || !grid.offsetWidth || !grid.offsetHeight) {
    return {
      cols: Math.max(20, Math.min(1000, t.cols || 80)),
      rows: Math.max(8, Math.min(1000, t.rows || 24)),
    }
  }
  const cols = Math.floor(box.clientWidth * t.cols / grid.offsetWidth)
  const rows = Math.floor(box.clientHeight * t.rows / grid.offsetHeight)
  return {
    cols: Math.max(2, Math.min(1000, Number.isFinite(cols) ? cols : t.cols)),
    rows: Math.max(1, Math.min(1000, Number.isFinite(rows) ? rows : t.rows)),
  }
}

export function HerdrScreen({id, generation, live, save, reconnect, rebuild, autoFocus = true, draft, dismissDraft}: {
  reconnect?: () => void; rebuild?: ReactNode
  draft?: string; dismissDraft?: () => void
  id: string; generation: number; live?: HerdrTerminal; save?: (text: string) => void; autoFocus?: boolean
}) {
  const host = useRef<HTMLDivElement>(null), viewport = useRef<HTMLDivElement>(null)
  const view = useRef<ReturnType<typeof terminalScroll> | null>(null)
  const terminal = useRef<Terminal | null>(null)
  const keybindings = useView(s => s.keybindings)
  const leaderKey = useView(s => s.leaderKey)
  const escapeSeq = resolveShortcut('terminal.escapeFocus', keybindings)
  const escapeLabel = formatCombo(escapeSeq, leaderKey)
  const escapeStrokesRef = useRef<string[]>([])
  escapeStrokesRef.current = expandSequence(escapeSeq, leaderKey)
  const toggleTermStrokesRef = useRef<string[]>([])
  toggleTermStrokesRef.current = expandSequence(resolveShortcut('terminal.toggle', keybindings), leaderKey)
  const finished = useRef(false)
  finished.current = live?.state === 'finished'
  const attempts = useRef(0)
  useEffect(() => { attempts.current = 0 }, [id, generation])
  const labels = terminalLabels()
  const state = live?.state === 'finished' ? 'disconnected' : live?.status === 'running' ? 'working' : live?.status === 'done' ? 'idle' : live?.status
  const activity = state && Object.hasOwn(labels, state) ? labels[state as keyof typeof labels] : labels.connected
  const [issue, setIssue] = useState(''), [retry, setRetry] = useState(0)
  const [selection, setSelection] = useState('')
  const [size, setSize] = useState('')
  const [fontSize, setFontSize] = useState<number>(readTerminalFontSize)
  const fontSizeRef = useRef(fontSize); fontSizeRef.current = fontSize
  const [following, setFollowing] = useState(true), [pending, setPending] = useState(false)
  const autoFocusRef = useRef(autoFocus); autoFocusRef.current = autoFocus

  // 后台只释放屏幕订阅和渲染器，不结束 Herdr 进程。保留正在阅读的滚动历史和选区。
  const [suspended, suspend] = useState(true)
  // 快速经过时跳过后台终端的首次排版。已连接或正在激活的终端照常响应。
  const near = useNearCanvas(viewport, true, suspended && !autoFocus)
  useEffect(() => {
    const box = viewport.current!
    let timer: number | undefined
    const check = () => {
      clearTimeout(timer)
      if (near && !document.hidden && box.clientWidth >= 40 && box.clientHeight >= 40) {
        suspend(false)
      } else if (!suspended && following && !selection) {
        timer = window.setTimeout(() => { if (!finished.current) suspend(true) }, 60000)
      }
    }
    const observer = new ResizeObserver(check)
    observer.observe(box)
    document.addEventListener('visibilitychange', check)
    check()
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('visibilitychange', check)
    }
  }, [near, suspended, following, selection])

  useEffect(() => {
    if (suspended) return
    const ctl = new AbortController(), {signal} = ctl
    const request = {card_id: id, generation, watch_id: crypto.getRandomValues(new Uint32Array(4)).join('-')}
    const grid = host.current!, box = viewport.current!
    const measurable = () => box.clientWidth >= 40 && box.clientHeight >= 40
    setIssue(''); setSelection(''); setSize(''); setFollowing(true); setPending(false)
    box.scrollTo(0, 0)
    let observer: ResizeObserver | undefined, timer: number | undefined
    let t: Terminal | undefined, queue = Promise.resolve(), paused = false, unread = false
    const close = () => {
      if (signal.aborted) return
      ctl.abort()
      observer?.disconnect()
      clearTimeout(timer)
      if (t) void agentApi.watchHerdr({...request, action: 'close'}).catch(() => {})
    }
    let reconnect: number | undefined, stable: number | undefined
    const fail = (err: unknown) => {
      if (signal.aborted) return
      clearTimeout(stable)
      const message = errorText(err)
      const delay = terminalRetryDelay(message, attempts.current)
      // 仅重连同一代会话的屏幕，不重新启动命令或重发输入。
      if (delay && !finished.current) {
        attempts.current++
        setIssue(tr('{0} 秒后重连 · {1}', delay, message))
        reconnect = window.setTimeout(() => {
          if (!finished.current) setRetry(n => n + 1)
          else setIssue(tr('终端已断开'))
        }, delay * 1000)
      } else setIssue(message)
      if (t) t.options.disableStdin = true
      close()
    }
    // Serialize input and sizes independently of the outstanding screen read.
    function send(event: {action: 'input'; data: string} | {action: 'resize'; cols: number; rows: number}) {
      queue = queue.then(async () => {
        if (!signal.aborted) await agentApi.watchHerdr({...request, ...event}, signal)
      }).catch(fail)
    }
    function write(bytes: Uint8Array) {
      for (let i = 0; i < bytes.length; i += 16384) {
        send({action: 'input', data: btoa(String.fromCharCode(...bytes.subarray(i, i + 16384)))})
      }
    }
    const watch = async () => {
      const {Terminal} = await import('@xterm/xterm')
      if (signal.aborted) return
      if (!measurable()) { waitForPanel(); return }
      const sidebar = !!grid.closest('.agent-panel')
      const theme = () => {
        if (!sidebar) return darkTerminal
        return getComputedStyle(grid).colorScheme === 'dark' ? {...darkTerminal, background: '#00000000'} : lightTerminal
      }
      const term = new Terminal({
        disableStdin: true, scrollback: 3000, scrollOnUserInput: false, cursorInactiveStyle: 'outline',
        fontSize: fontSizeRef.current, lineHeight: 1.25, fontWeight: '400', fontWeightBold: '600', customGlyphs: true,
        fontFamily: TERMINAL_FONT_FAMILY,
        allowTransparency: sidebar, theme: theme(),
      })
      t = term
      const syncTerminalSize = () => {
        if (signal.aborted || !measurable()) return
        const {cols, rows} = panelSize(term, grid, box)
        if (cols === term.cols && rows === term.rows) return
        term.resize(cols, rows)
        setSize(cols + ' × ' + rows)
        send({action: 'resize', cols, rows})
      }
      const applyFontSize = (nextSize: number) => {
        const clamped = clampTerminalFontSize(nextSize)
        if (term.options.fontSize !== clamped) term.options.fontSize = clamped
        setFontSize(clamped)
        window.requestAnimationFrame(() => {
          if (signal.aborted) return
          if (measurable()) view.current?.layout(false)
          syncTerminalSize()
        })
      }
      const onFontSync = (ev: Event) => {
        const next = (ev as CustomEvent<number>).detail
        if (typeof next === 'number' && Number.isFinite(next)) applyFontSize(next)
      }
      window.addEventListener('wuwei:terminal-font-size', onFontSync, {signal})
      let escPending: string[] = []
      let escTimer: number | undefined
      const clearEsc = () => {
        window.clearTimeout(escTimer)
        escTimer = undefined
        escPending = []
      }
      signal.addEventListener('abort', clearEsc, {once: true})
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== 'keydown') return true
        if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && (ev.code === 'Enter' || ev.key === 'Enter')) {
          const termCard = grid.closest<HTMLElement>('.terminal-card')
          if (termCard?.dataset.terminalId) {
            ev.preventDefault()
            ev.stopPropagation()
            clearEsc()
            window.dispatchEvent(new CustomEvent('wuwei:terminal-fullscreen', {
              detail: {terminalId: termCard.dataset.terminalId},
            }))
            return false
          }
        }
        if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
          if (ev.code === 'Equal' || ev.code === 'NumpadAdd' || ev.key === '+' || ev.key === '=') {
            ev.preventDefault()
            ev.stopPropagation()
            writeTerminalFontSize(fontSizeRef.current + 1)
            return false
          }
          if (ev.code === 'Minus' || ev.code === 'NumpadSubtract' || ev.key === '-') {
            ev.preventDefault()
            ev.stopPropagation()
            writeTerminalFontSize(fontSizeRef.current - 1)
            return false
          }
          if (ev.code === 'Digit0' || ev.code === 'Numpad0') {
            ev.preventDefault()
            ev.stopPropagation()
            writeTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)
            return false
          }
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && !ev.altKey && (ev.code === 'ArrowLeft' || ev.code === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
          ev.preventDefault()
          ev.stopPropagation()
          clearEsc()
          const termEl = grid.closest<HTMLElement>('[data-terminal-id]')
          window.dispatchEvent(new CustomEvent('wuwei:move-to-group', {
            detail: {
              delta: (ev.code === 'ArrowLeft' || ev.key === 'ArrowLeft') ? -1 : 1,
              fromTerminalId: termEl?.dataset.terminalId || '',
              fromSidebar: sidebar,
            },
          }))
          return false
        }
        if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          const dirMap: Record<string, 'left' | 'right' | 'up' | 'down'> = {
            ArrowLeft: 'left',
            ArrowRight: 'right',
            ArrowUp: 'up',
            ArrowDown: 'down',
          }
          const dir = dirMap[ev.code] || dirMap[ev.key]
          if (dir) {
            ev.preventDefault()
            ev.stopPropagation()
            clearEsc()
            term.blur()
            const termCard = grid.closest<HTMLElement>('.terminal-card')
            window.dispatchEvent(new CustomEvent('wuwei:spatial-switch', {
              detail: {dir, fromTerminalId: termCard?.dataset.terminalId || '', fromSidebar: sidebar},
            }))
            return false
          }
        }
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
          const m = /^Digit([1-9])$/.exec(ev.code) || /^Numpad([1-9])$/.exec(ev.code)
          const digit = m ? Number(m[1]) : (/^[1-9]$/.test(ev.key) ? Number(ev.key) : 0)
          if (digit >= 1) {
            ev.preventDefault()
            ev.stopPropagation()
            clearEsc()
            window.dispatchEvent(new CustomEvent('wuwei:switch-group', {detail: {index: digit - 1}}))
            return false
          }
        }
        if ((ev.altKey || ev.ctrlKey) && !ev.metaKey && (ev.code === 'Tab' || ev.key === 'Tab')) {
          ev.preventDefault()
          ev.stopPropagation()
          clearEsc()
          term.blur()
          const termCard = grid.closest<HTMLElement>('.terminal-card')
          window.dispatchEvent(new CustomEvent('wuwei:switch-open-note', {
            detail: {delta: ev.shiftKey ? -1 : 1, fromTerminalId: termCard?.dataset.terminalId || '', fromSidebar: sidebar},
          }))
          return false
        }
        const stroke = eventToStroke(ev)
        if (!stroke) return true
        const toggleTarget = toggleTermStrokesRef.current
        if (toggleTarget.length === 1 && toggleTarget[0] === stroke) {
          ev.preventDefault()
          ev.stopPropagation()
          clearEsc()
          term.blur()
          window.dispatchEvent(new CustomEvent('wuwei:toggle-workspace-terminal'))
          return false
        }
        const target = escapeStrokesRef.current
        if (!target.length) return true
        const res = stepSequence(escPending, stroke, [{id: 'escape', strokes: target, label: ''}])
        if (res.status === 'match') {
          ev.preventDefault()
          ev.stopPropagation()
          clearEsc()
          term.blur()
          focusCanvasFromTerminal()
          return false
        }
        if (res.status === 'pending') {
          ev.preventDefault()
          ev.stopPropagation()
          escPending = res.strokes
          window.clearTimeout(escTimer)
          escTimer = window.setTimeout(() => { escPending = [] }, 1600)
          return false
        }
        if (escPending.length) clearEsc()
        return true
      })
      for (const code of [8, 52]) term.parser.registerOscHandler(code, () => true)
      term.open(terminalHost(grid))
      grid.dataset.mounted = 'true'
      if (sidebar) {
        const refreshTheme = () => { term.options.theme = theme() }
        const appearance = new MutationObserver(refreshTheme)
        appearance.observe(document.documentElement, {attributeFilter: ['data-theme']})
        signal.addEventListener('abort', () => appearance.disconnect(), {once: true})
        matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshTheme, {signal})
      }
      const dimensions = panelSize(term, grid, box)
      let frame = await agentApi.watchHerdr({...request, action: 'open', control: true, ...dimensions}, signal)
      // Slow startup can yield empty responses before the initial size frame.
      while (!signal.aborted && !frame.ended && (!frame.cols || !frame.rows)) {
        frame = await agentApi.watchHerdr({...request, action: 'read'}, signal)
      }
      if (signal.aborted) return
      if (!frame.cols || !frame.rows) throw new Error(tr('终端连接失败'))
      if (frame.ended) throw new Error(tr('终端已断开'))
      stable = window.setTimeout(() => { attempts.current = 0 }, 30_000)
      term.resize(frame.cols, frame.rows)
      terminal.current = term
      setSize(frame.cols + ' × ' + frame.rows)
      const scroll = view.current = terminalScroll(term, box, grid, true, (follow) => {
        paused = !follow
        setFollowing(follow)
        if (follow) { unread = false; setPending(false) }
      })
      term.onSelectionChange(() => {
        setSelection(term.getSelection())
        if (term.hasSelection()) scroll.follow(false)
      })
      term.options.disableStdin = false
      term.onData((s) => write(new TextEncoder().encode(s)))
      term.onBinary((s) => write(Uint8Array.from(s, (c) => c.charCodeAt(0))))
      if (autoFocusRef.current && measurable()) term.focus()

      let visible = measurable()
      observer = new ResizeObserver(() => {
        clearTimeout(timer)
        visible = measurable()
        if (!visible) return
        scroll.layout(false)
        timer = window.setTimeout(syncTerminalSize, 90)
      })
      observer.observe(box); observer.observe(grid)
      if (visible) scroll.layout(false)

      while (!signal.aborted) {
        frame = await agentApi.watchHerdr({...request, action: 'read'}, signal)
        if (signal.aborted) return
        if (frame.ended) throw new Error(tr('终端已断开'))
        if (!frame.data) continue
        const bytes = Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0))
        await new Promise<void>((resolve) => term.write(bytes, resolve))
        if (signal.aborted) return
        // 保留终端输出和滚动历史，隐藏期间不测量或滚动不可见面板。
        if (visible) scroll.update()
        if (paused && !unread) { unread = true; setPending(true) }
      }
    }
    // 未展示的标签不抢占终端尺寸，也不创建 xterm 和轮询连接。
    function waitForPanel() {
      observer = new ResizeObserver(() => {
        if (signal.aborted || !measurable()) return
        observer!.disconnect()
        void watch().catch(fail)
      })
      observer.observe(box)
    }
    if (measurable()) void watch().catch(fail)
    else waitForPanel()
    return () => {
      clearTimeout(reconnect)
      clearTimeout(stable)
      close()
      view.current?.dispose(); view.current = null
      t?.dispose(); terminal.current = null
      delete grid.dataset.mounted
      grid.shadowRoot?.replaceChildren()
    }
  }, [id, generation, retry, suspended])

  return (
    <div
      className="herdr-screen"
      data-control="true"
      onKeyDownCapture={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === 'Enter' || e.key === 'Enter')) {
          const termCard = e.currentTarget.closest<HTMLElement>('.terminal-card')
          if (termCard?.dataset.terminalId) {
            e.preventDefault()
            e.stopPropagation()
            window.dispatchEvent(new CustomEvent('wuwei:terminal-fullscreen', {
              detail: {terminalId: termCard.dataset.terminalId},
            }))
            return
          }
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          const m = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code)
          const digit = m ? Number(m[1]) : (/^[1-9]$/.test(e.key) ? Number(e.key) : 0)
          if (digit >= 1) {
            e.preventDefault()
            e.stopPropagation()
            window.dispatchEvent(new CustomEvent('wuwei:switch-group', {detail: {index: digit - 1}}))
            return
          }
        }
        if ((e.altKey || e.ctrlKey) && !e.metaKey && (e.code === 'Tab' || e.key === 'Tab')) {
          e.preventDefault()
          e.stopPropagation()
          terminal.current?.blur()
          const el = e.currentTarget
          const termCard = el.closest<HTMLElement>('.terminal-card')
          window.dispatchEvent(new CustomEvent('wuwei:switch-open-note', {
            detail: {delta: e.shiftKey ? -1 : 1, fromTerminalId: termCard?.dataset.terminalId || '', fromSidebar: !!el.closest('.agent-panel')},
          }))
          return
        }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault()
          e.stopPropagation()
          const el = e.currentTarget
          const termEl = el.closest<HTMLElement>('[data-terminal-id]')
          window.dispatchEvent(new CustomEvent('wuwei:move-to-group', {
            detail: {
              delta: (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') ? -1 : 1,
              fromTerminalId: termEl?.dataset.terminalId || '',
              fromSidebar: !!el.closest('.agent-panel'),
            },
          }))
          return
        }
        if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
        const dirMap: Record<string, 'left' | 'right' | 'up' | 'down'> = {
          ArrowLeft: 'left',
          ArrowRight: 'right',
          ArrowUp: 'up',
          ArrowDown: 'down',
        }
        const dir = dirMap[e.code] || dirMap[e.key]
        if (!dir) return
        e.preventDefault()
        e.stopPropagation()
        terminal.current?.blur()
        const el = e.currentTarget
        const termCard = el.closest<HTMLElement>('.terminal-card')
        window.dispatchEvent(new CustomEvent('wuwei:spatial-switch', {
          detail: {dir, fromTerminalId: termCard?.dataset.terminalId || '', fromSidebar: !!el.closest('.agent-panel')},
        }))
      }}
    >
      <div className="herdr-viewport" ref={viewport}
        onPointerDown={() => { terminal.current?.focus() }}
        onKeyDown={(e) => { e.stopPropagation() }}>
        <div className="herdr-size"><div className="herdr-grid" ref={host} /></div>
      </div>
      {draft && <div className="terminal-preview">
        <p>{draft}</p>
        <div className="herdr-info">
          <span>{tr('不会自动回车')}</span>
          <button type="button" onClick={dismissDraft}>{tr('取消')}</button>
          <button type="button" disabled={!size || !!issue} onClick={() => {
            const term = terminal.current
            if (!term) return
            term.paste(draft)
            dismissDraft?.()
            term.focus()
          }}>{tr('填入终端')}</button>
        </div>
      </div>}
      <div className="herdr-info">
        {issue ? <><span role="alert" title={issue}>{issue}</span><button onClick={() => { attempts.current = 0; if (reconnect) reconnect(); else setRetry((n) => n + 1) }}><Icon name="refresh" />{tr('重新连接')}</button>{rebuild}</>
          : selection ? <><span>{tr('已选中 {0} 字', selection.length)}</span><button onClick={() => void copyText(selection)}><Icon name="copy" />{tr('复制')}</button>{save && <button onClick={() => save(selection)}>{tr('存为笔记')}</button>}</>
          : <>
            <span>{size ? activity + ' · ' + size : tr('正在连接终端…')}</span>
            <button type="button" title={tr('终端字号（Ctrl++ / Ctrl+- 调整，点击或 Ctrl+0 还原）')}
              onClick={() => { writeTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE); terminal.current?.focus() }}>
              {fontSize}px
            </button>
            {escapeLabel && (
              <button type="button" title={tr('离开终端焦点回到画布 ({0})', escapeLabel)}
                onClick={() => { terminal.current?.blur(); focusCanvasFromTerminal() }}>
                {tr('离开焦点')} <kbd>{escapeLabel}</kbd>
              </button>
            )}
            <button aria-pressed={following} data-pending={pending} title={following ? tr('暂停跟随，终端继续输出') : tr('回到最新输出并恢复跟随')}
              onClick={() => { view.current?.follow(!following); terminal.current?.focus() }}>
              {following ? tr('跟随输出') : tr('↓ 回到底部')}
            </button>
          </>}
      </div>
    </div>
  )
}
