import {useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject} from 'react'
import {matchSkills, PersonalSkills, skillLabel, skillPrefix, SkillTitle} from './PersonalSkills'
import {ExecutionBar, useExecutionBar} from './PersonalExecution'
import {PersonalSessions, sessionPrefix, SessionTitle, useSessionList} from './PersonalSessions'
import {copyText, type PersonalChatAgent, type PersonalSkill, type PersonalChatHistory, type PersonalConfig, type PersonalTier} from './api'
import {Icon} from './Icon'
import {tr} from './i18n'
import type {usePersonalDictation} from './usePersonalDictation'
import {matchPersonalCommands, parsePersonalCommand, personalCommands, type PersonalCommand, type SettingsSection} from './personalCommands'

type Props = {
  tier?: PersonalTier
  setTier: (tier?: PersonalTier) => void
  composer: RefObject<HTMLTextAreaElement | null>
  voice: ReturnType<typeof usePersonalDictation>
  text: string
  change: (text: string) => void
  send: (message: string, tier?: PersonalTier, skill?: PersonalSkill, target?: PersonalChatAgent) => void
  openSettings: (section: SettingsSection) => void
  historyAction: (action: 'new' | 'clear') => void
  stop: () => void
  chat: PersonalChatHistory
  config?: PersonalConfig
  disabled: boolean
  children: ReactNode
}

export function PersonalComposer({tier, setTier, composer, voice, text, change, send, openSettings, historyAction, stop,
  chat, config, disabled, children}: Props) {
  const menuID = useId()
  const stopLabel = chat.error ? tr('保存') : tr('停止')
  const menu = useRef<HTMLDivElement>(null)
  const [dismissed, setDismissed] = useState(false)
  const [selection, setSelection] = useState('')
  const [feedback, setFeedback] = useState('')
  const [composing, setComposing] = useState(false)
  const [waiting, setWaiting] = useState('')
  const {preview} = voice
  const {catalog, selected: skill, choose} = useContext(PersonalSkills)!
  const {target, choose: address} = useContext(PersonalSessions)!
  const [search, setSearch] = useState<string>()
  const [picker, setPicker] = useState<'skill' | 'session'>('skill')
  const browsing = search !== undefined
  const interpreting = !preview && !skill && !target && !browsing
  const mention = interpreting ? sessionPrefix(text) : undefined
  const prefix = interpreting && !mention ? skillPrefix(text) : undefined
  const parsed = interpreting && !mention && !prefix ? parsePersonalCommand(text) : undefined
  const sessionMode = browsing ? picker === 'session' : !!mention
  const roster = useSessionList(sessionMode, search ?? mention?.key ?? '')
  const inline = mention && !mention.editing ? roster.sessions.find(a => a.id === mention.key) : undefined
  const bar = useExecutionBar(inline)
  // A complete typed address is a selection too. Do not resolve it again
  // against a newer roster while the user continues writing the message.
  useLayoutEffect(() => {
    if (inline && !waiting && !composing) address(inline, mention?.input)
  }, [inline, mention?.input, waiting, composing, address])
  const picking = !preview && (browsing || (!dismissed && !composing && (!!prefix?.editing || !!mention && !inline)))
  const skills = !sessionMode && (picking || prefix) ? matchSkills(catalog.data?.skills ?? [], search ?? prefix?.key ?? '') : []
  const options = sessionMode ? roster.sessions : skills
  const optionIndex = Math.max(0, options.findIndex(s => s.id === selection))
  const option = options[optionIndex]
  const commands = parsed ? personalCommands(catalog.data?.skills ?? []) : []
  const choices = parsed ? matchPersonalCommands(commands, parsed.key) : []
  const exact = choices.find(c => c.name.toLowerCase() === parsed?.key)
  const commandsOpen = !!parsed?.editingName && !dismissed && !composing
  const open = commandsOpen || picking
  const index = Math.max(0, choices.findIndex(c => c.name === selection))
  const chosen = choices[index]
  const hint = exact?.argument && !parsed?.args && !parsed?.editingName ? tr('在指令后写上{0}。', exact.argument) : ''
  const unknown = catalog.isLoading ? tr('正在读取指令…') : catalog.error
    ? tr('没能读到自定义指令。请稍后再试。') : tr('没认出这条指令。输入 / 看看有哪些。')

  // A pasted command can arrive before the skill catalog. Resolve it once
  // the catalog is ready, but only while this same draft is still present.
  const resume = useEffectEvent(() => {
    if (waiting === text && mention && !mention.editing) {
      if (inline) submit()
      else setFeedback(tr('请选择要接收消息的 Herdr 会话。'))
    } else if (waiting === text && exact?.action === 'chat') submit()
    else if (waiting === text) setFeedback(unknown)
    setWaiting('')
  })
  useEffect(() => {
    if (waiting && (sessionMode ? !roster.loading : !catalog.isLoading)) resume()
  }, [waiting, sessionMode, roster.loading, catalog.isLoading])

  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 4200)
    return () => window.clearTimeout(timer)
  }, [feedback])

  useLayoutEffect(() => {
    const list = menu.current
    if (!open || !list) return
    const place = () => {
      const form = list.parentElement!
      const box = form.getBoundingClientRect()
      const bar = form.previousElementSibling?.getBoundingClientRect()
      const viewport = window.visualViewport
      const header = list.closest('.personal-chat')?.querySelector('.personal-top')?.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      // A compact bubble may have no transcript. Let its picker extend over
      // the canvas, while the full-page view keeps its header accessible.
      const bubble = form.closest('.personal-panel[data-mode=bubble]')
      const edge = bubble ? top : Math.max(header?.bottom ?? 0, top)
      const gap = bar && bar.top - edge > 124 ? box.top - bar.top : 0
      list.style.setProperty('--picker-gap', gap + 'px')
      const above = box.top - gap - edge - 12
      const below = (viewport?.height ?? innerHeight) + top - box.bottom - 12
      const height = picking ? browsing ? 256 : 270 : 280
      const useAbove = above >= Math.min(height, below)
      list.dataset.side = useAbove ? 'above' : 'below'
      list.style.maxHeight = Math.max(48, Math.min(height, useAbove ? above : below)) + 'px'
    }
    place()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : undefined
    observer?.observe(list.closest('.personal-panel')!)
    observer?.observe(list.parentElement!)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [open, picking, browsing])
  useLayoutEffect(() => {
    const item = menu.current?.querySelector<HTMLElement>('[aria-selected=true]')
    item?.scrollIntoView?.({block: 'nearest'})
  }, [index, optionIndex, open, parsed?.key, prefix?.key, mention?.key, search, options.length])

  function edit(value: string) {
    setWaiting('')
    setFeedback('')
    setDismissed(false)
    setSelection('')
    change(value)
  }
  function showSessions() {
    if (browsing && sessionMode) {
      setSearch(undefined)
      composer.current?.focus({preventScroll: true})
      return
    }
    setSelection('')
    setFeedback('')
    setWaiting('')
    setPicker('session')
    setSearch('')
  }
  function showSkills() {
    setPicker('skill')
    setSelection('')
    setFeedback('')
    setSearch('')
    if (catalog.isStale) void catalog.refetch()
  }

  function pin(next: PersonalSkill | PersonalChatAgent) {
    setWaiting('')
    setDismissed(true)
    setSearch(undefined)
    setFeedback('')
    setSelection('')
    if ('provider' in next) address(next, target ? undefined : sessionPrefix(text)?.input)
    else choose(next, browsing ? undefined : prefix?.input)
  }

  function fill(command: PersonalCommand) {
    if (command.action === 'pick-skill') {
      edit('')
      showSkills()
      return
    }
    edit(command.name + (command.argument || command.optional ? ' ' : ''))
    setDismissed(true)
    composer.current?.focus()
  }
  function respond(line: string) {
    edit('')
    setFeedback(line)
    composer.current?.focus()
  }

  function submit() {
    if (preview) return voice.finish()
    const message = text.trim()
    if (mention?.input && !mention.editing && roster.loading) {
      setWaiting(text)
      return
    }
    if (picking && option) return pin(option)
    if (!message || disabled || browsing || bar.blocked) return
    if (mention) {
      if (inline && mention.input) return send(mention.input, undefined, undefined, inline)
      if (inline) return pin(inline)
      setDismissed(false)
      setFeedback(tr('请选择要接收消息的 Herdr 会话。'))
      return
    }
    if (prefix) {
      const match = skills.find(s => s.id === prefix.key)
      if (!prefix.input) {
        if (match) return pin(match)
        setFeedback(tr('没有匹配的技能'))
        return
      }
      if (match) return send(prefix.input, undefined, match)
      // Names and translated labels are resolved against the current server
      // catalog. The server also rejects unknown explicit skill IDs.
      return send(message.replace(/^＄/, '$').replace(/^／/, '/'))
    }
    if (!parsed) return send(message)
    if (parsed.key === '/' && !parsed.args) {
      edit('/')
      composer.current?.focus()
      return
    }
    if (!exact) {
      if (catalog.isLoading) {
        setWaiting(text)
        return
      }
      setFeedback(unknown)
      return
    }
    if (exact.argument && !parsed.args) return fill(exact)
    if (parsed.args && !exact.argument && !exact.optional) {
      setFeedback(tr('这条指令单独使用就好。'))
      return
    }
    const action = exact.action
    switch (action) {
      case 'pick-skill':
        edit('')
        showSkills()
        return
      case 'help':
        edit('/')
        composer.current?.focus()
        return
      case 'model':
      case 'settings':
      case 'skills':
      case 'memory':
        edit('')
        openSettings(action)
        return
      case 'stop':
        if (chat.state !== 'working') return respond(tr('当前没有正在处理的消息。'))
        edit('')
        stop()
        return
      case 'copy': {
        const last = chat.messages.slice().reverse().find(m => m.status === 'topic' || (m.role === 'assistant' && !!m.content))
        if (!last?.content) return respond(tr('这个话题里还没有可复制的回复。'))
        edit('')
        void copyText(last.content).then(() => setFeedback(tr('已复制')), () => setFeedback(tr('复制失败')))
        return
      }
      case 'status':
        return respond(tr('当前是{0}，还有 {1} 条待回。', config?.default_tier === 'fast' ? tr('快速模式') : tr('深度模式'), chat.queued_count))
      case 'new':
      case 'clear':
        if (action === 'new' && chat.state === 'working') return respond(tr('请等待当前回复完成，或输入 /stop 停止。'))
        if (action === 'clear' && !window.confirm(tr('清空当前库的全部对话并停止待回复的消息？这个操作无法撤销，已保存的记忆会保留。'))) return
        historyAction(action)
        return
      case 'fast':
      case 'deep':
        return send(parsed.args, action)
      case 'chat':
        return send(exact.name + (parsed.args ? ' ' + parsed.args : ''))
    }
  }

  function keyDown(e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229 || e.shiftKey) return
    if (preview && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      voice.cancel()
      return
    }
    if ((open || waiting) && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setDismissed(true)
      setWaiting('')
      setSearch(undefined)
      composer.current?.focus({preventScroll: true})
      return
    }
    if (picking) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
        e.preventDefault()
        setSelection(options[(optionIndex + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].id)
      }
      if (e.key === 'Enter' || e.key === 'Tab' && option) {
        e.preventDefault()
        if (e.repeat) return
        if (option) pin(option)
        else if (mention?.input && !mention.editing && roster.loading && e.key === 'Enter') setWaiting(text)
      }
      return
    }
    if ((target || skill) && !text && !preview && e.key === 'Backspace') {
      e.preventDefault()
      if (target) address()
      else choose()
      return
    }
    if (commandsOpen && chosen && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSelection(choices[(index + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length].name)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && chosen !== exact)) {
        e.preventDefault()
        fill(chosen)
        return
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) submit()
    }
  }

  const direct = !!(target || inline)
  const recipient = tr('选择 Herdr 会话')
  const skillMode = !!(skill || prefix)
  const defaultMode = skillMode ? tr('技能默认') : config?.default_tier === 'fast' ? tr('快速') : tr('深度')
  const modeName = !tier ? defaultMode : tier === 'fast' ? tr('快速') : tr('深度')
  return <>
    <ExecutionBar bar={bar} input={mention?.input} show={showSessions} disabled={!!preview} />
    <form className="personal-composer" onSubmit={e => { e.preventDefault(); submit() }}
    onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) {
        setSearch(undefined)
        setDismissed(true)
        setWaiting('')
      }
    }}>
    {picking && <div className="personal-commands personal-skill-menu" data-sessions={sessionMode} ref={menu}>
      {browsing && <div className="personal-skill-search">
        <Icon name="search" />
        <input autoFocus key={picker} type="search" value={search}
          placeholder={sessionMode ? tr('搜索会话、机器或工作区') : tr('搜索名称、用途或来源')}
          aria-label={sessionMode ? tr('搜索 Herdr 会话') : tr('搜索技能')} role="combobox" aria-expanded="true" aria-controls={menuID}
          aria-activedescendant={option ? menuID + '-' + optionIndex : undefined}
          onChange={e => {setSearch(e.target.value); setSelection('')}} onKeyDown={keyDown}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} />
        <code>{options.length}</code>
      </div>}
      <div role="listbox" id={menuID} aria-label={sessionMode ? tr('Herdr 会话') : tr('可用技能')}>
        {options.map((s, i) => <button className="personal-skill-option" key={s.id} type="button"
          role="option" id={menuID + '-' + i} tabIndex={-1} aria-selected={i === optionIndex}
          title={'provider' in s ? [s.title, s.id].filter(Boolean).join(' · ') : s.description}
          onMouseDown={e => e.preventDefault()} onClick={() => pin(s)}>
          {'provider' in s ? <SessionTitle agent={s} /> : <SkillTitle skill={s} />}
        </button>)}
        {!options.length && <p role="status">{sessionMode
          ? roster.loading ? tr('正在读取…') : roster.error ? tr('Herdr 暂时无法连接') : tr('没有匹配的 Herdr 会话')
          : catalog.isPending ? tr('正在读取…') : catalog.error ? tr('技能加载失败，请重试。') : tr('没有匹配的技能')}</p>}
      </div>
    </div>}
    {commandsOpen && <div className="personal-commands" id={menuID} role="listbox" aria-label={tr('对话指令')} ref={menu}>
      {choices.map((c, i) => <button key={c.name} type="button" role="option" id={menuID + '-' + i}
        tabIndex={-1} aria-selected={i === index}
        onMouseDown={e => e.preventDefault()} onClick={() => fill(c)}>
        <code>{c.name}</code>
        <span>{c.label}</span>
        {c.argument && <small>{c.argument}</small>}
      </button>)}
      {!choices.length && <p role="status">{unknown}</p>}
    </div>}
    {!open && (waiting || feedback || hint) && <p className="personal-command-hint" role="status">{waiting ? unknown : feedback || hint}</p>}
    {!direct && <div className="personal-attachments">{children}</div>}
    {skill && <div className="personal-pin">
      <button type="button" title={skill.description} aria-label={tr('更换技能')} onClick={showSkills}>
        <Icon name="workflow" /><span>{skillLabel(skill)}</span>
      </button>
      <button type="button" title={tr('移除技能')} aria-label={tr('移除技能')} onClick={() => choose()}>
        <Icon name="close" />
      </button>
    </div>}
    <textarea ref={composer} rows={1} aria-label={tr('输入消息')} placeholder={preview ? tr('正在听写…') : direct ? tr('输入要发给这个会话的任务…') : skill ? tr('描述要处理的任务…') : tr('输入消息，/ 指令，$ 技能，@ 会话')}
      aria-description={preview ? tr('Enter 完成，Esc 取消') : tr('Enter 发送，Shift + Enter 换行')}
      readOnly={!!preview} value={preview?.text ?? text}
      aria-autocomplete="list" aria-controls={open && !browsing ? menuID : undefined}
      aria-activedescendant={commandsOpen && chosen ? menuID + '-' + index
        : picking && !browsing && option ? menuID + '-' + optionIndex : undefined}
      onFocus={() => { if (browsing) setSearch(undefined) }}
      onChange={e => edit(e.target.value)} onKeyDown={keyDown}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}/>
    {preview ? <div className="personal-toolbar personal-dictation">
      <button type="button" onClick={voice.cancel}>{tr('取消')}</button>
      <span role="status"><Icon name="mic"/>{preview.phase === 'starting' ? tr('打开麦克风…')
        : preview.phase === 'listening' ? tr('正在听写…') : tr('正在完成听写…')}</span>
      <button type="button" className="primary-button" onClick={voice.finish} disabled={preview.phase === 'finishing'}>{tr('完成听写')}</button>
    </div> : <div className="personal-toolbar">
      {!skill && !target && !text && <button className="personal-slash" type="button" aria-label={tr('对话指令')} title={tr('对话指令')}
        onClick={() => { edit('/'); composer.current?.focus() }}>/</button>}
      {!skill && !target && !inline && <button type="button" className="personal-pick-skill" aria-label={tr('选择技能')}
        title={tr('选择技能') + ' ($)'} aria-haspopup="listbox" aria-expanded={picking && !sessionMode}
        onMouseDown={e => e.preventDefault()} onClick={() => {
          if (browsing && !sessionMode) {setSearch(undefined); composer.current?.focus()}
          else showSkills()
        }}><Icon name="workflow" />{tr('技能')}</button>}
      {!skill && !direct && <button type="button" className="personal-session-picker" aria-label={recipient} aria-haspopup="listbox"
        aria-expanded={picking && sessionMode} title={recipient + ' (@)'} onMouseDown={e => e.preventDefault()} onClick={showSessions}>
        <span className="personal-at">@</span><span>{tr('会话')}</span>
      </button>}
      {direct ? <span className="personal-direct-mode">{tr('仅发送正文，不附带笔记和选文')}</span> :
        !mention && !parsed && config?.default_tier && <label className="personal-mode" data-overridden={!!tier}
          title={tier ? tr('仅本次使用{0}', modeName) : tr('本条消息的模式')}>
          <span>{modeName}</span><Icon name="down" />
          <select aria-label={tr('本条消息的模式')} value={tier ?? ''} onChange={e => {
            setTier(e.target.value as PersonalTier || undefined)
            composer.current?.focus({preventScroll: true})
          }}>
            <option value="">{skillMode ? defaultMode : tr('默认') + ' · ' + defaultMode}</option>
            <option value="fast">{tr('快速模式')}</option>
            <option value="deep">{tr('深度模式')}</option>
          </select>
        </label>}
      <button className="personal-mic icon-button" type="button" aria-label={tr('语音输入')} title={tr('语音输入')}
        disabled={disabled || composing} onMouseDown={e => e.preventDefault()} onClick={() => {
          setFeedback('')
          setWaiting('')
          setDismissed(true)
          voice.start(setFeedback)
        }}>
        <Icon name="mic" />
      </button>
      {chat.state === 'working' && <button type="button" className="personal-stop" aria-label={stopLabel} title={stopLabel} onClick={stop}>
        <Icon name={chat.error ? 'refresh' : 'stop'} />
      </button>}
      {(chat.state !== 'working' || !!text.trim()) && <button className="primary-button personal-send" aria-label={tr('发送')} title={tr('发送')} disabled={disabled || bar.blocked || !text.trim()}>
        <Icon name="arrowUp" />
      </button>}
    </div>}
    </form>
  </>
}
