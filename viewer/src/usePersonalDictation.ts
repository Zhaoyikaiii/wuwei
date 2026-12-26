import {useLayoutEffect, useRef, useState, type RefObject} from 'react'
import {getLocale, tr} from './i18n'
import {dictationText, type SpeechPart} from './personalDictationText'

// lib.dom includes the event types, but not the optional recognizer.
interface Recognizer {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: () => void
  onresult: (event: SpeechRecognitionEvent) => void
  onerror: (event: SpeechRecognitionErrorEvent) => void
  onend: () => void
  start(): void
  stop(): void
  abort(): void
}
type Constructor = new () => Recognizer
type Preview = {text: string; phase: 'starting' | 'listening' | 'finishing'}
type Session = {cancel: () => void; finish: () => void; dispose: () => void}

function problem(error: string) {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed': return tr('请允许浏览器使用麦克风和语音识别，再试一次。')
    case 'audio-capture': return tr('没连上麦克风，检查一下输入设备吧。')
    case 'no-speech': return tr('刚才没听清，再说一次吧。')
    case 'network': return tr('语音服务没连上，可以先用系统听写。')
    default: return tr('这里暂时用不了语音输入，可以在输入框里用系统听写。')
  }
}

export function usePersonalDictation(composer: RefObject<HTMLTextAreaElement | null>, commit: (text: string) => void) {
  const [preview, setPreview] = useState<Preview>()
  const session = useRef<Session | null>(null)
  const selection = useRef<[number, number] | null>(null)

  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) session.current?.finish() }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      session.current?.dispose()
    }
  }, [])
  useLayoutEffect(() => {
    if (preview || !selection.current) return
    composer.current?.focus()
    composer.current?.setSelectionRange(...selection.current)
    selection.current = null
  }, [composer, preview])

  function start(notify: (message: string) => void) {
    const field = composer.current
    if (!field || session.current) return
    const browser = window as {SpeechRecognition?: Constructor; webkitSpeechRecognition?: Constructor}
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    const {value, selectionStart: from, selectionEnd: to} = field
    const before = value.slice(0, from), after = value.slice(to)
    field.focus()
    if (!Speech) return notify(problem('unsupported'))
    let recognition: Recognizer
    try { recognition = new Speech() } catch { return notify(problem('unsupported')) }
    recognition.lang = getLocale() === 'zh-CN' ? 'zh-CN' : 'en-US'
    recognition.continuous = true
    recognition.interimResults = true
    let parts: SpeechPart[] = []
    let spoken = ''
    let timer: number | undefined
    const text = () => spoken ? before + spoken + after : value
    const current = () => session.current === active
    function dispose() {
      window.clearTimeout(timer)
      session.current = null
      recognition.abort()
    }
    function done(cancel = false, error = '') {
      if (!current()) return
      if (!cancel && !error) spoken = dictationText(parts, before, after, true)
      const insert = !cancel && !!spoken
      const pos = from + spoken.length
      selection.current = insert ? [pos, pos] : [from, to]
      window.clearTimeout(timer)
      session.current = null
      setPreview(undefined)
      if (insert) commit(text())
      if (error) notify(problem(error))
      else if (!insert && !cancel) notify(problem('no-speech'))
    }
    function finish() {
      if (!current() || timer !== undefined) return
      setPreview({text: text(), phase: 'finishing'})
      // stop() may deliver a final correction before end. Don't trap a
      // draft if a speech service disconnects without sending that event.
      timer = window.setTimeout(() => { done(); recognition.abort() }, 3000)
      try { recognition.stop() } catch { done(); recognition.abort() }
    }
    const active: Session = {finish, dispose, cancel: () => { done(true); recognition.abort() }}
    session.current = active
    setPreview({text: value, phase: 'starting'})
    recognition.onstart = () => {
      if (current() && timer === undefined) setPreview({text: text(), phase: 'listening'})
    }
    recognition.onresult = ({results}) => {
      if (!current()) return
      // Results include previous phrases and replace provisional words.
      parts = Array.from(results, result => ({text: result[0]?.transcript ?? '', final: result.isFinal}))
      spoken = dictationText(parts, before, after, false)
      setPreview({text: text(), phase: timer === undefined ? 'listening' : 'finishing'})
    }
    recognition.onerror = ({error}) => done(false, error)
    recognition.onend = () => done()
    try { recognition.start() } catch { done(false, 'unavailable') }
  }
  return {preview, start, finish: () => session.current?.finish(), cancel: () => session.current?.cancel()}
}
