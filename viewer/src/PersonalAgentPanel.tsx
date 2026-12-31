import {PathLabel} from './ui/path-label'
import {useBotMachine} from './machineBot'
import {AgentPortrait, AgentSpotlight} from './shell/AgentPortrait'
import {MachineBar, MachineModelDialog} from './shell/MachineBar'
import {useFollowOutput} from './useFollowOutput'
import {type ReactNode, memo, useMemo, useEffect, useLayoutEffect, useContext, useRef, useState, useSyncExternalStore} from 'react'
import {useIsMutating, useMutation, useQuery, useQueryClient, type UseQueryResult} from '@tanstack/react-query'
import {
  bindPersonalTimeline, clearPersonalChat, newPersonalTopic, copyText, errorText, getPersonalChat, getPersonalConfig, getPersonalContext, getPersonalSkills,
  initPersonalRepo, native, previewPersonalDraft, reviewPersonalDraft, type DraftAction, savePersonalConfig, stopPersonalChat, syncPersonalRepo,
  type PersonalChatMessage, type PersonalChatHistory, type PersonalConfig, type PersonalConfigResponse,
  type PersonalSkill, type PersonalChatAgent, type PersonalExecution,
} from './api'
import {tr} from './i18n'
import {Icon} from './Icon'
import {Modal} from './Search'
import {idle, usePersonalTimeline} from './usePersonalTimeline'
import {PersonalComposer} from './PersonalComposer'
import {createPersonalDrafts, hasDraftEdits, prepareSubmission} from './personalDrafts'
import {BoardFollowControls} from './KanbanTask'
import {executionKey, ExecutionProvider, ExecutionReceipt, useDesktopLayout} from './PersonalExecution'
import {PersonalToolTrace} from './HerdrActivity'
import {usePersonalDictation} from './usePersonalDictation'
import type {SettingsSection} from './personalCommands'
import {BotRecovery, workspaceResult, PersonalActivity, PersonalProblem, skillProblem} from './PersonalActivity'
import {matchesSession, PersonalSessions, SessionTag} from './PersonalSessions'
import {PersonalStart, usePersonalOverview} from './PersonalStart'
import {ProjectButton} from './ProjectControls'
import {PersonalBriefing} from './PersonalBriefing'
import type {FollowTask} from './KanbanReview'
import {PersonalReview, ReviewContext, reviewBatch} from './PersonalReview'
import {PersonalCanvas} from './PersonalCanvas'
import {PersonalSkills, SkillList, SkillTag, skillLabel} from './PersonalSkills'
import {Markdown, OpenNote, PersonalSteps} from './PersonalCards'
import {frontmatter} from './vault'
import {ThinkingLoader} from './ui'

type Ambient = {vaultRoot?: string; activeNote: string; groupId: string; selection: string}
type Actions = {busy: boolean; refresh: () => Promise<void>}
type Catalog = UseQueryResult<{skills: PersonalSkill[]}>
const personalKey = ['personal']
const mutation = {mutationKey: personalKey, gcTime: 0}

function isIgnored(path: string, ignoredPaths: string[]) {
  const note = path.replaceAll('\\', '/').toLowerCase()
  return ignoredPaths.some(path => {
    const prefix = path.replaceAll('\\', '/').toLowerCase().replace(/\/$/, '')
    return note === prefix || note.startsWith(prefix + '/')
  })
}

type PanelProps = Ambient & {
  tools?: ReactNode
  onNew?: (kind: 'agent' | 'terminal') => void
  close?: () => void
  openNote?: (path: string) => void
  followTask?: FollowTask
  clearSelection?: () => void
  drafts?: ReturnType<typeof createPersonalDrafts>
  hasPendingNote?: (path: string) => boolean
}

export function PersonalAgentPanel({tools, onNew, close, followTask, openNote, vaultRoot, activeNote: canvasNote, groupId, selection: canvasSelection, clearSelection, drafts: sharedDrafts, hasPendingNote}: PanelProps) {
  const {host} = useBotMachine()
  const canvas = useContext(PersonalCanvas)
  const desktop = useDesktopLayout()
  const [spotlight, setSpotlight] = useState<DOMRect>()
  const motion = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const [suggestions, setSuggestions] = useState(false)
  const [settings, setSettings] = useState<SettingsSection>()
  const [drafts] = useState(() => sharedDrafts ?? createPersonalDrafts())
  const {draft, saved} = useSyncExternalStore(drafts.subscribe, drafts.snapshot)
  const activeNote = draft.board?.path ?? canvasNote
  const selection = draft.board ? undefined : canvasSelection
  const [boardIssue, setBoardIssue] = useState('')
  const setDraft = drafts.edit
  const composer = useRef<HTMLTextAreaElement>(null)
  // Mobile browsers can resize only the visual viewport when the keyboard opens.
  useEffect(() => {
    const viewport = window.visualViewport
    const panel = composer.current?.closest<HTMLElement>('.personal-panel')
    if (!viewport || !panel) return
    const fitKeyboard = () => {
      const typing = panel.contains(document.activeElement) && document.activeElement?.matches('input,textarea')
      const keyboard = viewport.scale === 1 && viewport.height < innerHeight - 80 && !!typing
      panel.toggleAttribute('data-keyboard', keyboard)
      panel.style.setProperty('--personal-viewport', keyboard ? Math.round(viewport.height) + 'px' : '')
      panel.style.setProperty('--personal-offset', keyboard ? Math.round(viewport.offsetTop) + 'px' : '')
    }
    fitKeyboard()
    viewport.addEventListener('resize', fitKeyboard)
    viewport.addEventListener('scroll', fitKeyboard)
    return () => {
      viewport.removeEventListener('resize', fitKeyboard)
      viewport.removeEventListener('scroll', fitKeyboard)
    }
  }, [])
  const voice = usePersonalDictation(composer, text => setDraft(current => ({...current, text})))
  const cache = useQueryClient()
  const busy = useIsMutating({mutationKey: personalKey}) > 0
  const config = useQuery({queryKey: ['personal', 'config'], queryFn: ({signal}) => getPersonalConfig(signal), gcTime: 0})
  const info = config.data
  const catalog = useQuery({
    queryKey: ['personal', 'skills', vaultRoot, info?.config.memory_root, info?.config.ignored_paths],
    queryFn: ({signal}) => getPersonalSkills(signal), enabled: !!info, retry: false, gcTime: 0, staleTime: 15000,
  })
  useLayoutEffect(() => bindPersonalTimeline(vaultRoot), [vaultRoot])
  const {timeline, setTimeline, revision, connection, readError, pending, post, withdraw} = usePersonalTimeline(host.id, vaultRoot)
  const chat = timeline ?? idle
  const latestSession = chat.messages.slice().reverse().find(m => m.role === 'user' && (!!m.agent_id || m.status === 'topic'))
  const working = chat.state === 'working'
  const accessible = info && !config.error && (activeNote ? !isIgnored(activeNote, info.config.ignored_paths) : !!vaultRoot)
  const excluded = accessible && draft.excludeContext
  const attached = accessible && !excluded && !!activeNote
  const vaultOnly = accessible && !excluded && !activeNote
  const contextName = activeNote || vaultRoot?.replaceAll('\\', '/').split('/').at(-1) || ''
  const send = useMutation({
    mutationFn: ({req}: ReturnType<typeof prepareSubmission>) => post(req),
    gcTime: 0, retry: false, networkMode: 'always',
    // Mutation-level callbacks also run after the panel has closed.
    onError: (_, {original}) => drafts.recover(original),
  })
  function chooseSkill(skill?: PersonalSkill, text?: string) {
    if (send.error && skillProblem(errorText(send.error))) send.reset()
    setBoardIssue('')
    setDraft(current => ({...current, text: text ?? current.text, skill, target: undefined,
      board: current.board && {...current.board, follow: false, sync: false}}))
    composer.current?.focus({preventScroll: true})
  }
  function chooseSession(target?: PersonalChatAgent, text?: string) {
    if (send.error) send.reset()
    setBoardIssue('')
    setDraft(current => ({...current, text: text ?? current.text, target: target && {...target}, skill: undefined,
      board: current.board && {...current.board, follow: false, sync: false}}))
    composer.current?.focus({preventScroll: true})
  }
  const stop = useMutation({mutationFn: (turn: string) => stopPersonalChat(turn, host.id), gcTime: 0, retry: false, networkMode: 'always'})
  const missedStop = stop.error && 'status' in stop.error && stop.error.status === 409
  const history = useMutation({
    gcTime: 0, retry: false, networkMode: 'always', mutationFn: async (action: 'new' | 'clear') => {
      if (action === 'new') return newPersonalTopic(vaultRoot, host.id)
      await clearPersonalChat(vaultRoot, host.id)
      return idle
    },
  })
  const empty = !!timeline && !chat.messages.length && !working && !pending
  const overview = usePersonalOverview(vaultRoot, empty && !draft.skill && !draft.target && !draft.board ? info?.config : undefined)
  const error = config.error || readError || chat.error || send.error || stop.error || history.error
  const disabled = !host.online || connection === 'offline' || history.isPending || !!pending || !info || !timeline || !!chat.error

  useEffect(() => {
    if (!settings && !window.matchMedia?.('(pointer: coarse)').matches) composer.current?.focus({preventScroll: true})
  }, [settings])

  const clearCards = canvas?.clear
  useEffect(() => { if (empty) clearCards?.() }, [empty, clearCards])

  function historyAction(action: 'new' | 'clear', keepDraft = false) {
    const before = revision.current
    stop.reset()
    if (!keepDraft) setDraft({text: ''})
    send.reset()
    if (!keepDraft) clearSelection?.()
    history.mutate(action, {
      onSuccess: next => {
        if (before !== revision.current) return
        revision.current++
        setTimeline(next)
      },
      onError: () => { if (!keepDraft) drafts.recover(draft) },
    })
    composer.current?.focus()
  }

  const batch = useMemo(() => reviewBatch(chat.messages), [chat.messages])
  function submit(message: string, skill = draft.skill, target = draft.target) {
    if (!message || disabled) return
    if (draft.images?.length && target) return setBoardIssue(tr('请在普通对话或 Agent 会话中发送图片'))
    setSuggestions(false)
    const before = revision.current
    if (stop.isError) stop.reset()
    history.reset()
    setBoardIssue('')
    const board = draft.board
    if (board && (attached && !target || board.follow)) {
      try {
        if (hasPendingNote?.(board.path)) return setBoardIssue(tr('请先在源卡片中处理未保存的修改或冲突'))
      } catch (e) { return setBoardIssue(errorText(e)) }
    }
    const identity = target?.herdr && target.created_ms && target.created_ms > 0 &&
      Number.isSafeInteger(target.created_ms) && target.machine.trim()
      ? {machine: target.machine, created_ms: target.created_ms} : undefined
    if (target && !identity) return setBoardIssue(tr('无法确认跟进目标，请重新选择会话。'))
    if (target && identity) {
      const {data: latest, error} = cache.getQueryState<PersonalExecution>(executionKey(target.id)) ?? {}
      if (error || (latest && (!matchesSession(latest, target.id, identity.machine, identity.created_ms) ||
          ['removed', 'finished'].includes(latest.agent.state)))) {
        return setBoardIssue(tr('会话状态已变化，请取消后重新选择。'))
      }
    }
    const recipient = board && vaultRoot && identity ? {root: vaultRoot, ...identity} : undefined
    if (board?.follow && (!recipient || !accessible || target?.id !== draft.target?.id)) {
      return setBoardIssue(tr('无法确认跟进目标，请重新选择会话。'))
    }
    const board_follow = board?.follow && recipient ? {
      ...recipient, path: board.path,
      sync_status: board.sync ? board.status : undefined,
    } : undefined
    const req = target ? {message, agent_id: target.id, exclude_context: true,
      ...(board_follow ? {board_follow} : recipient ? {board_recipient: recipient} : identity),
    } : {message, skill_id: skill?.id, review_for: skill || board ? undefined : batch?.id, ...(attached
      ? {group_id: groupId, active_note: activeNote, selection}
      : vaultOnly ? {vault_only: true, group_id: groupId || undefined} : {exclude_context: true})}
    const original = target && !draft.target ? {...draft, target, text: message} : draft
    const submission = prepareSubmission(original, {...req, ...(draft.images?.length && {images:draft.images}), root: vaultRoot})
    setDraft({text: ''})
    send.mutate(submission, {
      onSuccess: result => {
        clearSelection?.()
        // A delayed 202 must not undo a newer message, clear or snapshot.
        if (!result || before !== revision.current) return
        revision.current++
        setTimeline(current => ({
          ...result, streaming_text: current?.active_turn_id === result.active_turn_id ? current.streaming_text : '',
        }))
      },
      onError: err => {
        if (skillProblem(errorText(err))) void catalog.refetch()
      },
    })
    composer.current?.focus()
  }

  function stopActive() {
    const turn = chat.active_turn_id
    if (!turn || stop.isPending) return
    const before = revision.current
    // A different tab can finish this turn and advance the queue before
    // the stop reaches the server. Never replay it against the next turn.
    stop.mutate(turn, {onSettled: async (_, err) => {
      if (err && !('status' in err && err.status === 409)) return
      if (before !== revision.current) return
      const snapshot = await getPersonalChat(undefined, vaultRoot, host.id).catch(() => undefined)
      if (!snapshot || before !== revision.current) return
      setTimeline(current => current?.active_turn_id === turn ? snapshot : current)
    }})
  }

  return <>
    <aside className="personal-panel" id="personal-panel" data-desktop={desktop || undefined}
      aria-label={tr('个人助手')} onKeyDown={e => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || (e.target as Element).closest('dialog')) return
      if (voice.preview) { e.preventDefault(); voice.cancel(); return }
      if (suggestions && empty) {e.preventDefault(); setSuggestions(false); return}
      if (close) {e.preventDefault(); close()}
    }}>
      <OpenNote value={openNote}>
        <PersonalSessions value={{target: draft.target, choose: chooseSession}}>
        <PersonalSkills value={{catalog, selected: draft.skill, choose: chooseSkill}}>
        <ExecutionProvider request={latestSession?.status === 'stopped' || latestSession?.status === 'error' ? undefined : latestSession}>
        <div className="personal-chat" data-empty={empty}>
          {spotlight && <AgentSpotlight origin={spotlight} close={() => setSpotlight(undefined)}
            animate={motion} state={working ? 'work' : 'idle'}>
            <strong>Personal Bot</strong>
            <span className="ui-meta">{host.id} · {!host.online ? tr('离线') : working ? tr('处理中…') : tr('在线')}</span>
            <div className="ap-actions">
              <button type="button" onClick={() => {setSpotlight(undefined); requestAnimationFrame(() => composer.current?.focus())}}>{tr('继续对话')}</button>
              <button type="button" onClick={() => {setSpotlight(undefined); voice.finish(); setSettings('model')}}>{tr('选择模型')}</button>
            </div>
          </AgentSpotlight>}
          <MachineBar title="Personal Bot" portrait={<AgentPortrait label={tr('会话详情')} size={32}
            state={working ? 'work' : 'idle'} animate={motion && !spotlight} onActivate={setSpotlight}/>} tools={tools} actions={[
            {label: tr('聚焦输入框'), run: () => composer.current?.focus()},
            {label: tr('选择模型'), run: () => {voice.finish(); setSettings('model')}},
            ...(empty && !draft.skill && !draft.board && !draft.target && host.online
              ? [{label: tr('对话建议'), run: () => setSuggestions(!suggestions)}] : []),
            ...(chat.messages.length && chat.messages.at(-1)?.status !== 'topic'
              ? [{label: tr('新话题'), disabled: disabled || working || !!voice.preview, run: () => historyAction('new', true)}] : []),
            ...(onNew ? [
              {label: tr('新建 Agent'), disabled: !host.online, run: () => onNew('agent')},
              {label: tr('新建终端'), disabled: !host.online, run: () => onNew('terminal')},
            ] : []),
            {label: tr('记忆与设置'), run: () => {voice.finish(); setSettings('settings')}},
          ]}>
            <div className="bot-tools">
              <span role="status" data-connection={connection} data-working={working}>
                {!host.online || connection === 'offline' ? tr('连接恢复后可发送草稿') :
                  connection === 'polling' ? tr('定时刷新') : working ? tr('处理中…') : connection === 'connecting' ? tr('连接中…') : ''}
                {host.online && chat.queued_count > 0 && tr('排队 {0}', chat.queued_count)}
              </span>
              <ProjectButton />
              {host.online && vaultRoot && openNote && followTask && info && !config.error && !draft.excludeContext && !draft.board && !draft.target && !voice.preview &&
                <PersonalBriefing config={info.config} openNote={openNote} follow={(note, agent) => {
                  setBoardIssue('')
                  send.reset()
                  followTask(note, agent)
                  composer.current?.focus({preventScroll: true})
                }} />}
            </div>
          </MachineBar>
          {empty ? <div className="bot-topic">
            <h1>{tr('新对话')}</h1>
            {host.online && <span>{[host.device?.os, host.device?.arch, overview && tr('{0} 个会话', overview.sessions)].filter(Boolean).join(' · ')}</span>}
          </div> : <ReviewContext value={{batch, disabled: disabled || working || !!draft.text || !!draft.skill || !!draft.target || !!voice.preview, send: submit}}>
            <Conversation chat={chat} withdraw={withdraw} loading={!timeline && !error} pending={pending} />
          </ReviewContext>}
          {(suggestions || draft.skill) && host.online && !draft.target && !draft.board && (empty || (draft.skill && !draft.text && !voice.preview)) && <PersonalStart overview={overview}
            note={attached ? (selection ? 'selection' : 'note') : undefined}
            compact={!empty} disabled={disabled || !!voice.preview || !!draft.text.trim()}
            choose={(text, readOnly) => {
              if (readOnly) submit(text)
              else {
                setDraft({...draft, text})
                composer.current?.focus()
              }
            }} />}
          <div className="personal-entry">
            {!!error && host.online && <PersonalProblem key={errorText(error)} error={errorText(error)} message={
              chat.error || (history.error ? tr('这次没能更新对话。请再试一次。') : send.error ? tr('发送失败，请重试。')
                : missedStop ? tr('原来的回复已结束，未停止后续消息。')
                : stop.error ? tr('这次没能停下来，请再试一次。') : tr('连接失败，请稍后重试。'))}/>}
            {saved.length > 0 && <div className="personal-unsent">
              <span role="status">{tr('未发送 · {0}', saved[0].text || saved[0].target?.id || saved[0].skill?.name || tr('本条消息的设置'))}</span>
              <button type="button" disabled={!!voice.preview} onClick={() => {
                drafts.restore()
                setBoardIssue('')
                if (send.isError) send.reset()
                composer.current?.focus()
              }}>{hasDraftEdits(draft) ? tr('切换草稿') : tr('恢复草稿')}</button>
              <button type="button" className="icon-button" aria-label={tr('放弃草稿')} title={tr('放弃草稿')}
                onClick={drafts.discard}><Icon name="close" /></button>
            </div>}
            {draft.board && vaultRoot && <BoardFollowControls key={draft.board.path} root={vaultRoot} board={draft.board} target={draft.target}
              choose={chooseSession} update={board => { setBoardIssue(''); setDraft({...draft, board}) }}
              disabled={disabled || !!voice.preview} accessible={!!accessible} />}
            {boardIssue && <div role="alert">{boardIssue}</div>}
            {info && host.online && !draft.target && !voice.preview && !error && !disabled && !working &&
              <BotRecovery info={info} last={chat.messages.at(-1)} openModels={() => setSettings('model')}
                checking={config.isFetching} check={() => void config.refetch()} />}
            <PersonalComposer images={draft.images} onImages={images => setDraft(current => ({...current, images}))}
              composer={composer} voice={voice} text={draft.text} change={text => setDraft({...draft, text})}
              send={submit} openSettings={setSettings} stop={stopActive} historyAction={historyAction}
              chat={chat} config={info?.config} info={info} disabled={disabled}>
              {attached && selection && clearSelection && <button type="button" className="personal-excerpt" title={selection}
                aria-label={tr('移除选文')} onClick={clearSelection}>{tr('选文 · {0} 字', selection.length)}<Icon name="close" /></button>}
              {excluded && <button type="button" className="personal-restore" title={tr('本轮不检索笔记和记忆')}
                onClick={() => { setDraft({...draft, excludeContext: false}); composer.current?.focus() }}>
                {tr('恢复上下文')}
              </button>}
              {(attached || vaultOnly) && <span className="personal-context" title={[contextName, attached && tr('附带笔记路径、选文和工作组上下文'), tr('可按需检索当前知识库和长期记忆，移除后本轮不检索')].filter(Boolean).join(' · ')}>
                <Icon name={attached ? 'file' : 'folder'} />
                <code>{contextName.split(/[\\/]/).at(-1)}</code>
                <button type="button" aria-label={tr('移除 {0}', contextName)} title={tr('移除 {0}', contextName)}
                  onClick={() => { setDraft({...draft, excludeContext: true}); composer.current?.focus() }}><Icon name="close" /></button>
              </span>}
            </PersonalComposer>
            {empty && <div className="bot-intro">
              <button type="button" disabled={disabled || !!draft.text} onClick={() => submit('/status')}>{tr('机器状态')}</button>
              <button type="button" disabled={disabled || !!draft.text} onClick={() => submit('/agents')}>{tr('查看会话')}</button>
              <button type="button" disabled={disabled || !!draft.text} onClick={() => submit('/progress')}>{tr('最近进展')}</button>
            </div>}
          </div>
        </div>
        </ExecutionProvider>
        </PersonalSkills>
        </PersonalSessions>
      </OpenNote>
    </aside>
    {settings === 'model' ? <MachineModelDialog close={() => setSettings(undefined)} /> : settings && <Settings section={settings} info={info} error={config.error} catalog={catalog} useSkill={s => {
      setSettings(undefined)
      chooseSkill(s)
    }} groupId={groupId} busy={busy} close={() => setSettings(undefined)}
      refresh={() => cache.invalidateQueries({queryKey: personalKey})} />}
  </>
}

function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

// Keep the server's chronological order. When prompts overlap, cite the
// originating question instead of implying the latest prompt was answered.
function ReplyContext({question}: {question?: PersonalChatMessage}) {
  if (!question?.content) return null
  return <div className="personal-reply-context" title={question.content}>
    {tr('回复「{0}」', question.content.replace(/\s+/g, ' '))}
  </div>
}

type QueueProps = {withdraw: (id: string) => Promise<void>}

function QueuedTurn({message, withdraw}: QueueProps & {message: PersonalChatMessage}) {
  const cancel = useMutation({mutationFn: withdraw, gcTime: 0, retry: false, networkMode: 'always'})
  return <div className="personal-queue">
    {cancel.isError && <span role="alert">{tr('撤回失败，请核对消息状态。')}</span>}
    <span className="personal-user-state">{tr('排队中')}</span>
    <button type="button" disabled={cancel.isPending} aria-label={tr('撤回排队消息「{0}」', message.content.slice(0, 48))}
      onClick={() => cancel.mutate(message.id)}>{cancel.isPending ? tr('正在撤回…') : tr('撤回')}</button>
  </div>
}

const Transcript = memo(function Transcript({messages, withdraw}: QueueProps & {messages: PersonalChatMessage[]}) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const midnight = new Date(now).setHours(24, 0, 0, 0)
    const timer = setTimeout(() => setNow(new Date()), midnight - Date.now())
    return () => clearTimeout(timer)
  }, [now])
  const today = dayKey(now)
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const days = messages.map(m => dayKey(new Date(m.time)))
  const replies = new Set(messages.map(m => m.turn_id))
  const byId = new Map(messages.map((m, i) => [m.id, i]))
  // Direct messages already have an execution receipt. Earlier workspace
  // queries and past topics keep their saved snapshots without polling.
  const latest = messages.slice().reverse().find(m => m.agents?.length || m.status === 'topic' || m.agent_id)
  const request = latest?.turn_id ? byId.get(latest.turn_id) : undefined
  const liveReport = request != null && messages[request].agent_id ? undefined : latest
  return messages.map((message, i) => {
    const day = days[i]
    const original = message.turn_id && message.turn_id !== messages[i - 1]?.id ? byId.get(message.turn_id) : undefined
    if (message.status === 'topic') return <div key={message.id} className="personal-date">{tr('新话题')}</div>
    return <div key={message.id} className="personal-turn">
      {days[i - 1] !== day && <time className="personal-date" dateTime={day}>
        {day === today ? tr('今天') : day === yesterday ? tr('昨天') : day}
      </time>}
      {message.role === 'assistant' ? <AssistantTurn message={message} live={message === liveReport}
        question={original != null ? messages[original] : undefined} /> : <div>
        <UserTurn text={message.content} agentId={message.agent_id} skillId={message.skill_id} skillName={message.skill_name} />
        {!!message.image_count && <span className="personal-user-state">{tr('附图 {0} 张',message.image_count)}</span>}
        {!replies.has(message.id) && message.status === 'queued' && <QueuedTurn message={message} withdraw={withdraw} />}
        {!replies.has(message.id) && message.status === 'stopped' && <span className="personal-user-state">{tr('已停止')}</span>}
      </div>}
    </div>
  })
})

function Conversation({chat, loading, pending, withdraw}: QueueProps & {chat: PersonalChatHistory; loading: boolean; pending?: string}) {
  const last = chat.messages.at(-1)
  const live = chat.state === 'working' && !(last?.role === 'assistant' && last.turn_id === chat.active_turn_id)
  const {setViewport, pinned, jump} = useFollowOutput()
  return <div ref={setViewport} className="personal-thread" role="log" aria-label={tr('对话')}>
    <div className="personal-transcript">
      {loading && <p role="status">{tr('正在加载对话…')}</p>}
      <Transcript messages={chat.messages} withdraw={withdraw} />
      {pending && <UserTurn text={pending} />}
      {live && <div key={chat.active_turn_id} className="personal-progress-turn">
        {(pending || last?.id !== chat.active_turn_id) && <ReplyContext question={chat.messages.find(m => m.id === chat.active_turn_id)} />}
        {!!chat.tools?.length && <PersonalToolTrace tools={chat.tools} live />}
        <PersonalSteps phases={chat.phases} activity={chat.activity} />
        {!chat.streaming_text && !chat.phases?.length && (
          <ThinkingLoader
            size="sm"
            variant="plain"
            phases={[tr('思考中…'), tr('检索上下文…'), tr('组织回复…')]}
          />
        )}
        {chat.streaming_text && <article className="personal-assistant personal-live" aria-label={tr('助手')}><Markdown text={chat.streaming_text} /></article>}
      </div>}
    </div>
    <button type="button" disabled={pinned} onClick={jump} className="personal-jump" aria-label={tr('回到最新消息')} title={tr('回到最新消息')}>
      <Icon name="arrowUp" />
    </button>
  </div>
}

function UserTurn({text, agentId, skillId, skillName}: {text: string; agentId?: string; skillId?: string; skillName?: string}) {
  return <article className="personal-user" aria-label={tr('你')}>
    {agentId && <SessionTag id={agentId} />}
    {skillId && <SkillTag id={skillId} name={skillName} />}{text}
  </article>
}

function AssistantTurn({message, question, live}: {message: PersonalChatMessage; question?: PersonalChatMessage; live: boolean}) {
  const canvas = useContext(PersonalCanvas)
  const roster = workspaceResult(message)
  const placed = canvas?.items.some(c => c.id === message.id)
  const copy = useMutation({mutationFn: copyText, gcTime: 0})
  useEffect(() => {
    if (!copy.isSuccess && !copy.error) return
    const timer = setTimeout(copy.reset, 1600)
    return () => clearTimeout(timer)
  }, [copy.isSuccess, copy.error, copy.reset])
  const label = copy.isSuccess ? tr('已复制') : copy.error ? tr('复制失败') : tr('复制 Markdown')
  const actions = message.content && !message.review && !message.review_hint && !message.draft_list && !message.skill_list && <footer>
      <time dateTime={message.time} title={new Date(message.time).toLocaleString()}>{new Date(message.time).toTimeString().slice(0, 5)}</time>
      {message.bot_engine && <span className="ui-meta">{message.bot_engine.model || message.bot_engine.provider}</span>}
      {canvas && <button className="personal-place" draggable title={tr('拖到画布上，或点击自动定位')}
        onDragStart={e => {
          e.dataTransfer.effectAllowed = 'copy'
          e.dataTransfer.setData('application/x-wuwei-reply', '1')
          canvas.dragReply(message)
        }} onDragEnd={() => canvas.dragReply()} onClick={() => canvas.placeReply(message)}>
        {placed ? tr('在画布上定位') : tr('放到画布')}
      </button>}
      <button className="icon-button" aria-label={label} title={label} onClick={() => copy.mutate(message.content)}>
        <Icon name={copy.isSuccess ? 'check' : copy.error ? 'alert' : 'copy'} />
      </button>
    </footer>
  return <article className="personal-assistant" aria-label={tr('助手')}>
    <ReplyContext question={question} />
    {!roster && !!message.tools?.length && <PersonalToolTrace tools={message.tools} />}
    {message.content && !roster && <Markdown text={message.content} />}
    {message.turn_id && message.status === 'done' && <ExecutionReceipt turn={message.turn_id} />}
    <PersonalActivity message={message} live={live} actions={roster && actions} />
    <PersonalReview message={message} />
    {message.skill_list && <SkillList />}
    {message.status === 'stopped' && <span className="personal-stopped">{tr('已停止')}</span>}
    {!roster && actions}
  </article>
}

function Settings({section, info, error, catalog, useSkill, groupId, close, ...actions}: Actions & {
  section: SettingsSection; info?: PersonalConfigResponse; error: Error | null; catalog: Catalog; groupId: string; close: () => void
  useSkill: (s: PersonalSkill) => void
}) {
  return <Modal title={tr('记忆与设置')} className="personal-settings" close={close}>
    <header className="modal-head">
      <h2>{tr('记忆与设置')}</h2>
      <div>
        <button className="icon-button" aria-label={tr('刷新')} title={tr('刷新')} disabled={actions.busy || catalog.isFetching}
          onClick={() => void actions.refresh()}><Icon name="refresh" /></button>
        <button className="icon-button" aria-label={tr('关闭')} title={tr('关闭')} onClick={close}><Icon name="close" /></button>
      </div>
    </header>
    <div className="personal-settings-body">
      {error ? <p role="alert">{errorText(error)}</p> : !info && <p role="status">{tr('正在读取…')}</p>}
      {info && <>
        <Memory expanded={section === 'memory'} key={info.config.memory_root} info={info} groupId={groupId} {...actions} />
        <Setup expanded={section === 'memory' && !info.config.memory_root} config={info.config} {...actions} />
      </>}
      <Skills expanded={section === 'skills'} catalog={catalog} select={useSkill} />
    </div>
  </Modal>
}

function Skills({catalog, expanded, select}: {catalog: Catalog; expanded: boolean; select: (s: PersonalSkill) => void}) {
  const [query, setQuery] = useState('')
  const [layer, setLayer] = useState('')
  const skills = catalog.data?.skills ?? []
  const needle = query.trim().toLowerCase()
  const matches = skills.filter(s => (!layer || s.layer === layer) && (!needle ||
    [s.name, s.id, skillLabel(s), s.description, s.layer, ...(s.triggers ?? []).flatMap(t => [t.type, t.command, t.event, t.cron])]
      .some(value => value?.toLowerCase().includes(needle))))

  return <details open={expanded} className="personal-section">
    <summary>{tr('已安装技能')} <code>{skills.length}</code></summary>
    <div className="personal-row personal-search">
      <input type="search" aria-label={tr('搜索技能')} placeholder={tr('搜索技能、命令或触发方式')} value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label={tr('技能来源')} value={layer} onChange={e => setLayer(e.target.value)}>
        <option value="">{tr('全部来源')}</option>
        {['vault', 'personal', 'user', 'builtin'].map(source => <option key={source}>{source}</option>)}
      </select>
    </div>
    {catalog.error ? <p role="alert">{errorText(catalog.error)}</p>
      : catalog.isPending ? <p role="status">{tr('正在读取…')}</p>
      : !matches.length && <p>{tr('没有匹配的技能')}</p>}
    <ul className="personal-skills">
      {matches.map(s => <li key={s.id}>
        <details>
          <summary title={s.path}><code>{s.name}</code><code className="personal-end">{s.layer}</code></summary>
          {s.description && <p>{s.description}</p>}
          <div className="personal-row personal-meta">
            <button type="button" className="plain-button" onClick={() => select(s)}>{tr('在对话中使用')}</button>
            {s.triggers?.map((t, i) => <code key={i}>{[t.type, t.command, t.event, t.cron].filter(Boolean).join(' ')}</code>)}
          </div>
        </details>
      </li>)}
    </ul>
  </details>
}

function Memory({info, groupId, refresh, busy, expanded}: Actions & {
  info: PersonalConfigResponse; groupId: string; expanded: boolean
}) {
  const {config, initialized, git_status: git} = info
  const root = config.memory_root
  const context = useQuery({
    queryKey: ['personal', 'context', root, config.ignored_paths, groupId], gcTime: 0,
    queryFn: ({signal}) => getPersonalContext(groupId, signal), enabled: !!root,
  })
  const sync = useMutation({...mutation, mutationFn: syncPersonalRepo, onSettled: refresh})
  const review = useMutation({...mutation, mutationFn: reviewPersonalDraft, onSuccess: refresh})
  const outcome = sync.data
  const memory = context.data?.memory_root === root ? context.data : undefined
  return <>
    {context.isLoading && <p role="status">{tr('正在读取…')}</p>}
    {context.error && <p role="alert">{errorText(context.error)}</p>}
    {memory && <>
      <details className="personal-section">
        <summary>{tr('常驻资料')}</summary>
        {!memory.profile.length && <p>{tr('暂无个人资料')}</p>}
        {memory.profile.map(file => <details key={file.path}>
          <summary><code>{file.path}</code>{file.truncated && ' · ' + tr('已截断')}</summary>
          <Markdown text={frontmatter(file.content).body} />
        </details>)}
      </details>
      <details open={expanded} className="personal-section">
        <summary>{tr('待处理草稿')} <code>{memory.inbox.length}</code></summary>
        {!memory.inbox.length && <p>{tr('暂无待处理的草稿')}</p>}
        {review.error && <p role="alert">{errorText(review.error)}</p>}
        {review.data && <p role="status">{review.data.path ? tr('已保存到 {0}', review.data.path) : tr('已略过草稿')}</p>}
        <ul>{memory.inbox.map(item =>
          <li className="personal-draft" key={item.path}>
            <DraftReview path={item.path} busy={busy} title={item.title}
              onReview={(action, version) => review.mutate({path: item.path, version, action})} />
            <PathLabel path={item.path} />
            {item.created_at && <time dateTime={item.created_at} title={tr('创建时间')}>{item.created_at.replace('T', ' ')}</time>}
          </li>
        )}</ul>
      </details>
    </>}
    <details className="personal-section">
      <summary>{tr('记忆库与同步')} <span>{!root ? tr('未绑定') : initialized ? tr('已初始化') : tr('未初始化')}</span></summary>
      <div className="personal-row">
        {root && <code>{root}</code>}
        {root && initialized && <button className="plain-button personal-end" disabled={busy || !git.is_repo || !git.branch || !git.change_id || !!git.error} onClick={() => sync.mutate({root, git})}>
          {sync.isPending ? tr('同步中…') : tr('Git 同步')}</button>}
      </div>
      {git.is_repo && <div className="personal-row">
        <code>{git.branch}{git.upstream && ' → ' + git.upstream}</code>
        <span>{tr('{0} 处变更', git.files?.length ?? 0)}</span>
        {!!(git.ahead || git.behind) && <code>↑{git.ahead} ↓{git.behind}</code>}
      </div>}
      {initialized && git.error && <p>{git.error}</p>}
      {!native && <p>{tr('服务端单写者 · 记忆写入直接保存在服务端，仅在需要时手动同步。')}</p>}
      {sync.error && <p role="alert">{errorText(sync.error)}</p>}
      {outcome && <p role={outcome.ok ? 'status' : 'alert'}>{[outcome.summary, outcome.error].filter(Boolean).join(' · ')}</p>}
    </details>
  </>
}

function DraftReview({path, title, busy, onReview}: {
  path: string; title: string; busy: boolean; onReview: (action: DraftAction, version: string) => void
}) {
  const [open, setOpen] = useState(false)
  const preview = useQuery({
    queryKey: ['personal', 'draft', path], queryFn: ({signal}) => previewPersonalDraft(path, signal),
    enabled: open, gcTime: 0, retry: false, refetchOnWindowFocus: false,
  })
  const draft = preview.data
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{title}</summary>
    {preview.error ? <p role="alert">{errorText(preview.error)}</p> : !draft ? <p>{tr('正在读取…')}</p> : <>
      <Markdown text={draft.body} />
      <div className="personal-row">
        {(['fact', 'decision', 'dismiss'] as const).map(action =>
          <button key={action} className="plain-button" disabled={busy || preview.isFetching}
            onClick={() => onReview(action, draft.version)}>
            {action === 'fact' ? tr('存为事实') : action === 'decision' ? tr('存为决定') : tr('不采纳')}
          </button>)}
      </div>
    </>}
  </details>
}

function Setup({config, refresh, busy, expanded}: Actions & {config: PersonalConfigResponse['config']; expanded: boolean}) {
  const cache = useQueryClient()
  const [edits, setEdits] = useState<Partial<PersonalConfig>>({})
  const [ignored, setIgnored] = useState<string>()
  const [dir, setDir] = useState('')
  const [git, setGit] = useState(true)
  const [bind, setBind] = useState(true)
  const values = {...config, ...edits}
  const save = useMutation({
    ...mutation, mutationFn: savePersonalConfig,
    onSuccess: info => {
      cache.setQueryData(['personal', 'config'], info)
      setEdits({})
      setIgnored(undefined)
      return refresh()
    },
  })
  const init = useMutation({
    ...mutation, mutationFn: initPersonalRepo,
    onSuccess: async (_, req) => {
      await refresh()
      if (req.bind) setEdits(({memory_root, ...rest}) => rest)
    },
  })
  const update = (change: Partial<PersonalConfig>) => {
    save.reset()
    setEdits({...edits, ...change})
  }
  return <>
    <details className="personal-section">
      <summary>{tr('初始化新个人记忆库')}</summary>
      <form className="personal-stack" inert={init.isPending} onSubmit={e => {
        e.preventDefault()
        if (busy) return
        save.reset()
        init.mutate({dir: dir.trim(), git, bind})
      }}>
        <input className="personal-mono" aria-label={tr('新目录')} placeholder={tr('新目录的绝对路径')} required value={dir}
          onChange={e => { setDir(e.target.value); init.reset() }} />
        <div className="personal-row">
          <label className="personal-check"><input type="checkbox" checked={git} onChange={e => setGit(e.target.checked)} /><code>git init</code></label>
          <label className="personal-check"><input type="checkbox" checked={bind} onChange={e => setBind(e.target.checked)} />{tr('同时绑定')}</label>
          <button className="plain-button personal-end" disabled={busy || !dir.trim()}>{init.isPending ? tr('初始化中…') : tr('初始化')}</button>
        </div>
        {init.error && <p role="alert">{errorText(init.error)}</p>}
        {init.data && <p role="status"><code>{init.data.dir}</code> · {tr('新建 {0}，跳过 {1}', init.data.created.length, init.data.skipped.length)}
          {init.data.git_initialized && ' · Git'}{init.variables.bind && ' · ' + tr('已绑定')}</p>}
        <details>
          <summary>{tr('推送到 GitHub 私有仓库')}</summary>
          <p>{tr('先在 GitHub 创建空的 Private 仓库。在记忆库中检查并提交文件，确认分支为 main，再替换 OWNER 和 REPO。')}</p>
          <pre>git remote add origin git@github.com:OWNER/REPO.git &amp;&amp; git push -u origin main</pre>
        </details>
      </form>
    </details>
    <details open={expanded} className="personal-section">
      <summary>{tr('记忆库与隐私')}</summary>
      <form className="personal-stack" inert={save.isPending || init.isPending} onSubmit={e => {
        e.preventDefault()
        if (busy) return
        save.mutate({...edits, ...(ignored !== undefined && {ignored_paths: ignored.split('\n').map(s => s.trim()).filter(Boolean)})})
      }}>
        <label>{tr('绑定已有记忆库')}
          <input className="personal-mono" value={values.memory_root} placeholder={tr('绝对路径，留空解除绑定')}
            onChange={e => update({memory_root: e.target.value})} />
        </label>
        <label>{tr('忽略路径（每行一个相对路径）')}
          <textarea className="personal-mono" rows={3} value={ignored ?? config.ignored_paths.join('\n')} placeholder={'local/\nprivate/'}
            onChange={e => { save.reset(); setIgnored(e.target.value) }} />
        </label>
        <p>{tr('常驻资料和近期对话会随消息发送给模型。')}{tr('按需向模型提供当前库和已确认记忆的相关摘录。移除输入框中的笔记或知识库后，本轮不检索。')}</p>
        {save.error && <p role="alert">{errorText(save.error)}</p>}
        <div className="personal-row">
          {save.isSuccess && <span role="status">{tr('已保存')}</span>}
          <button className="primary-button personal-end" disabled={busy}>{save.isPending ? tr('保存中…') : tr('保存')}</button>
        </div>
      </form>
    </details>
  </>
}
