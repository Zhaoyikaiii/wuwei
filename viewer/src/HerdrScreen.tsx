import {tr} from './i18n.ts'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {useNearCanvas} from './useNearCanvas'
import type {Terminal} from '@xterm/xterm'
import type {HerdrWatchRequest} from './mygo'
import terminalCss from '@xterm/xterm/css/xterm.css' with {type: 'text'}
import {terminalRetryDelay} from './workspaceTerminal'
import {agentApi, copyText, errorText, type HerdrTerminal} from './api'
import {eventToStroke, expandSequence, formatCombo, resolveShortcut, stepSequence} from './commands'
import {useView} from './store'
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
    .xterm .xterm-viewport{background:var(--aui-ansi-background)}
  `
  root.replaceChildren(style, host)
  return host
}

function terminalInput(scope: string) {
  return document.querySelector(scope + ' .herdr-grid[data-mounted]')?.shadowRoot?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
}

export function focusActiveTerminal(): boolean {
  const xtermInput =
    terminalInput('.terminal-card[data-active=true]') ||
    terminalInput('.terminal-card') ||
    terminalInput('.herdr-screen')
  if (xtermInput) {
    xtermInput.focus()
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
    document.querySelector<HTMLElement>('.canvas-explorer .sidebar-note-open[aria-current=true]') ||
    document.querySelector<HTMLElement>('.canvas-explorer .sidebar-note-open') ||
    document.querySelector<HTMLElement>('.canvas-explorer .folder-choice') ||
    document.querySelector<HTMLElement>('.canvas-explorer button')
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

// xterm parses CSS colors itself, so resolve the design tokens at the host.
const ansiKeys = [
  'background', 'foreground', 'cursor', 'cursorAccent', 'selectionBackground', 'black',
  'red', 'green', 'yellow', 'blue', 'magenta', 'cyan',
  'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue',
  'brightMagenta', 'brightCyan', 'brightWhite',
]

function terminalTheme(grid: HTMLElement) {
  const styles = getComputedStyle(grid)
  return Object.fromEntries(ansiKeys.map(key => [key, styles.getPropertyValue('--aui-ansi-' + key.toLowerCase()).trim()]))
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

type ScreenSource = {id: string; generation: number; inbox?: never} |
  {inbox: Parameters<typeof agentApi.watchInboxShell>[0]; id?: never; generation?: never}

export function HerdrScreen({id, generation, inbox, live, save, reconnect, rebuild, autoFocus = true, draft, dismissDraft, onSubmit}: ScreenSource & {
  reconnect?: () => void; rebuild?: ReactNode
  onSubmit?: () => void
  draft?: string; dismissDraft?: () => void
  live?: HerdrTerminal; save?: (text: string) => void; autoFocus?: boolean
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
  const submitRef = useRef(onSubmit); submitRef.current = onSubmit

  // 后台只释放屏幕订阅和渲染器，不结束 Herdr 进程。保留正在阅读的滚动历史和选区。
  const [suspended, suspend] = useState(true)
  // 快速经过时跳过后台终端的首次排版。已连接或正在激活的终端照常响应。
  const near = useNearCanvas(viewport, !inbox, suspended && !autoFocus) || !!inbox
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
    const watch_id = crypto.getRandomValues(new Uint32Array(4)).join('-')
    function request(event: Omit<HerdrWatchRequest, 'card_id' | 'generation' | 'watch_id'>) {
      const abort = event.action === 'close' ? undefined : signal
      return inbox ? agentApi.watchInboxShell(inbox, {watch_id, ...event}, abort)
        : agentApi.watchHerdr({card_id: id, generation, watch_id, ...event}, abort)
    }
    const grid = host.current!, box = viewport.current!
    const measurable = () => box.clientWidth >= 40 && box.clientHeight >= 40
    setIssue(''); setSelection(''); setSize(''); setFollowing(true); setPending(false)
    box.scrollTo(0, 0)
    let observer: ResizeObserver | undefined, timer: number | undefined, checkJob: number | undefined
    let t: Terminal | undefined, queue = Promise.resolve(), paused = false, unread = false
    const close = () => {
      if (signal.aborted) return
      ctl.abort()
      observer?.disconnect()
      clearTimeout(timer)
      clearTimeout(checkJob)
      if (t) void request({action: 'close'}).catch(() => {})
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
    // Send the first key immediately. Combine adjacent bytes queued behind a
    // slow mobile write, without crossing a resize or a submitted command.
    type Write = {action: 'input'; bytes: string} | {action: 'resize'; cols: number; rows: number}
    let tail: Write | undefined
    function send(event: Write) {
      if (inbox && tail?.action === 'input' && event.action === 'input' && !tail.bytes.includes('\r') &&
          tail.bytes.length + event.bytes.length <= 16384) {
        tail.bytes += event.bytes
        return
      }
      tail = event
      queue = queue.then(async () => {
        if (signal.aborted) return
        if (tail === event) tail = undefined
        if (event.action === 'resize') await request(event)
        else {
          await request({action:'input', data:btoa(event.bytes)})
          if (!signal.aborted && submitRef.current && event.bytes.includes('\r')) {
            clearTimeout(checkJob)
            checkJob = window.setTimeout(() => submitRef.current?.(), 600)
          }
        }
      }).catch(fail)
    }
    function write(bytes: Uint8Array) {
      for (let i = 0; i < bytes.length; i += 16384) {
        send({action: 'input', bytes: String.fromCharCode(...bytes.subarray(i, i + 16384))})
      }
    }
    const watch = async () => {
      const {Terminal} = await import('@xterm/xterm')
      if (signal.aborted) return
      if (!measurable()) { waitForPanel(); return }
      const term = new Terminal({
        disableStdin: true, scrollback: 3000, scrollOnUserInput: false, cursorInactiveStyle: 'outline',
        fontSize: fontSizeRef.current, lineHeight: 1.25, fontWeight: '400', fontWeightBold: '600', customGlyphs: true,
        fontFamily: TERMINAL_FONT_FAMILY,
        theme: terminalTheme(grid),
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
        if (inbox || ev.type !== 'keydown') return true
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
              detail: {dir, fromTerminalId: termCard?.dataset.terminalId || ''},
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
            detail: {delta: ev.shiftKey ? -1 : 1, fromTerminalId: termCard?.dataset.terminalId || ''},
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
      void document.fonts?.load(`${fontSizeRef.current}px "Symbols Nerd Font Mono"`, '\uE0A0').then(() => {
        if (!signal.aborted && term.rows > 0) term.refresh(0, term.rows - 1)
      }).catch(() => {})
      const dimensions = panelSize(term, grid, box)
      let frame = await request({action: 'open', control: true, ...dimensions})
      // Slow startup can yield empty responses before the initial size frame.
      while (!signal.aborted && !frame.ended && (!frame.cols || !frame.rows)) {
        frame = await request({action: 'read'})
      }
      if (signal.aborted) return
      if (!frame.cols || !frame.rows || (inbox && !frame.can_control)) throw new Error(tr('终端连接失败'))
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
      if (inbox && term.textarea) {
        term.textarea.setAttribute('aria-label', tr('终端'))
        term.textarea.style.fontSize = '16px'
        // Software keyboards can edit without a keydown. Let xterm handle
        // regular keys, composition, paste and the remote echo.
        term.textarea.addEventListener('beforeinput', e => {
          if (e.isComposing || !e.cancelable) return
          const key = e.inputType === 'deleteContentBackward' ? '\x7f'
            : e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph' ? '\r' : ''
          if (key) { e.preventDefault(); term.input(key) }
        }, {signal})
        term.onData(() => scroll.follow(true))
      }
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
        frame = await request({action: 'read'})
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
  // Polling replaces the inbox row. Keep the same PTY, cursor and keyboard
  // until the actual process, binding or turn changes.
  }, [id, generation, inbox?.terminal, inbox?.instance.pid, inbox?.instance.created_ms, inbox?.instance.group_id,
    inbox?.instance.vault, inbox?.instance.turn, retry, suspended])

  return (
    <div
      className="herdr-screen"
      data-control="true"
      onKeyDownCapture={(e) => {
        if (inbox) return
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
            detail: {delta: e.shiftKey ? -1 : 1, fromTerminalId: termCard?.dataset.terminalId || ''},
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
          detail: {dir, fromTerminalId: termCard?.dataset.terminalId || ''},
        }))
      }}
    >
      <div className="herdr-viewport" ref={viewport} role={inbox ? 'region' : undefined} aria-label={inbox && tr('终端')}
        onPointerDown={e => { if (!inbox || e.pointerType !== 'touch') terminal.current?.focus() }}
        onClick={() => { if (inbox) terminal.current?.focus() }}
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
        {issue ? <><span role="alert" title={issue}>{issue}</span><button onClick={() => { attempts.current = 0; if (reconnect) reconnect(); else setRetry((n) => n + 1) }}>{tr('重新连接')}</button>{rebuild}</>
          : selection ? <><span>{tr('已选中 {0} 字', selection.length)}</span><button onClick={() => void copyText(selection)}>{tr('复制')}</button>{save && <button onClick={() => save(selection)}>{tr('存为笔记')}</button>}</>
          : inbox ? !size || !terminal.current ? <span role="status">{tr('正在连接终端…')}</span> :
            <MobileKeys terminal={terminal.current} />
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

function MobileKeys({terminal}: {terminal: Terminal}) {
  const keys = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl+C', '\x03'],
    ['←', 'D', tr('向左键')], ['↑', 'A', tr('向上键')],
    ['↓', 'B', tr('向下键')], ['→', 'C', tr('向右键')]]
  return keys.map(([label, data, name]) => <button type="button" key={label} aria-label={name}
    onPointerDown={e => e.preventDefault()} onClick={() => {
      const arrow = terminal.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b['
      terminal.input(name ? arrow + data : data)
      terminal.focus()
    }}>{label}</button>)
}
