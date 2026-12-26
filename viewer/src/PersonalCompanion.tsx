import {useEffect, useState, type ReactNode} from 'react'
import {useMutation, useQueryClient} from '@tanstack/react-query'
import {errorText, savePersonalConfig, type PersonalChatHistory, type PersonalCompanion} from './api'
import {CompanionPortrait, type Pose} from './CompanionPortrait'
import {tr} from './i18n'

type Tone = NonNullable<PersonalCompanion['tone']>
export type Phase = 'thinking' | 'notes' | 'memory' | 'writing'

// Old servers supplied arbitrary skill labels, including folder names.
// Never interpolate an activity into text shown to the user.
export function phaseOf(activity: string): Phase {
  switch (activity) {
    case 'notes':
    case '正在检索知识库…': return 'notes'
    case 'memory':
    case '正在查找长期记忆…': return 'memory'
    case 'writing': return 'writing'
    default: return 'thinking'
  }
}

const lines = {
  warm: {
    thinking: ['让我想想…', '我捋一捋…', '等我一下，思路快追上来了…'],
    notes: ['我翻翻小本子…', '让我找找那几页…'],
    memory: ['我翻翻以前记下的事…', '让我对对之前的记录…'],
    writing: ['我想想怎么说更清楚…', '我把重点挑出来…'],
    poke: ['在呢，耳机里没放歌。', '嗨，给你挥个手！', '收到一个戳戳，还你一个眨眼。'],
  },
  playful: {
    thinking: ['等一下，灵感在系鞋带…', '我给思路解个结…', '让我跟这个问题过两招…'],
    notes: ['我翻翻小本子，看谁在躲猫猫…', '我去笔记里捞一捞…'],
    memory: ['我去翻翻记忆抽屉…', '我找找夹在书里的那张纸条…'],
    writing: ['让我把废话抖掉…', '我给这几句话排个座…'],
    poke: ['嗯？点名啦！', '再戳就要收一杯奶茶啦。', '好吧，奶茶先记账。'],
  },
  direct: {
    thinking: ['我想一下…'], notes: ['我查一下笔记…'], memory: ['我核对一下记录…'],
    writing: ['我理一下重点…'], poke: ['我在。', '请讲。', '听着呢。'],
  },
} as const

function companionName(c: PersonalCompanion) {
  return c.name?.trim() || tr('阿微')
}

function hello(c: PersonalCompanion, hour: number) {
  const greeting = hour < 5 ? tr('夜深了') : hour < 11 ? tr('早上好') : hour < 14 ? tr('中午好') : hour < 18 ? tr('下午好') : tr('晚上好')
  return c.call_me?.trim() ? tr('{0}，{1}。', greeting, c.call_me.trim()) : tr('{0}，我在。', greeting)
}

function turnLine(tone: Tone, phase: Phase, turnID: string) {
  const options = lines[tone][phase]
  // Pick once per turn so that reconnects and token updates don't shuffle copy.
  const index = Array.from(turnID).reduce((n, c) => n + c.charCodeAt(0), 0) % options.length
  return tr(options[index])
}

export function Companion({value = {}, chat, listening, offline, pending, children}: {
  children?: ReactNode
  value?: PersonalCompanion; chat: PersonalChatHistory; listening: boolean; offline: boolean; pending: boolean
}) {
  const [hour] = useState(() => new Date().getHours())
  const [tap, setTap] = useState(0)
  const [greeted, setGreeted] = useState(0)
  useEffect(() => {
    if (!tap) return
    const timeout = window.setTimeout(() => setGreeted(tap), 2800)
    return () => window.clearTimeout(timeout)
  }, [tap])
  const tone = value.tone || 'playful'
  const name = companionName(value)
  const latest = chat.messages.at(-1)
  const working = chat.state === 'working' || pending
  const talking = working && !!chat.streaming_text
  const thinking = !offline && working && !talking
  const phase = phaseOf(chat.activity)
  const hasPortrait = value.avatar !== 'none'
  const [shown, setShown] = useState(latest?.id)
  const cue = latest?.role === 'assistant' ? latest.expression : undefined
  useEffect(() => {
    if (!cue || !latest?.id) return
    const timer = window.setTimeout(() => setShown(latest.id), 4200)
    return () => window.clearTimeout(timer)
  }, [cue, latest?.id])
  const expression = cue && latest?.id !== shown ? cue : 'idle'
  const pose: Pose = offline ? 'offline' : tap !== greeted ? 'wave' : talking ? 'talking'
    : working ? (phase === 'memory' || phase === 'notes' ? 'reading' : 'thinking')
    : listening ? 'listening' : expression
  let line = hello(value, hour)
  if (offline) line = tr('信号断了，我再连一下。')
  else if (tap !== greeted) line = tr(lines[tone].poke[(tap - 1) % lines[tone].poke.length])
  else if (thinking) line = turnLine(tone, phase, chat.active_turn_id)
  else if (talking) line = tr('我接着说…')
  else if (listening) line = tone === 'direct' ? tr('请讲。') : tr('你说，我听着。')
  else if (latest && value.call_me) line = tr('我在呢，{0}。', value.call_me)
  else if (latest) line = tone === 'playful' ? tr('耳朵借你，随时开聊。') : tr('我在。')

  return <div className="personal-companion" data-visible={hasPortrait}>
    {hasPortrait && <button className="aw-greet" type="button" onClick={() => setTap(n => n + 1)}
      title={tr('和{0}打招呼', name)} aria-label={tr('和{0}打招呼', name)}>
      <CompanionPortrait pose={pose} robot={value.avatar === 'robot'}/>
    </button>}
    <div className="aw-caption">
      <div><strong>{name}</strong>{children}</div>
      <p className={thinking ? 'personal-thinking' : undefined} role="status">{line}</p>
    </div>
  </div>
}

const samples = {
  warm: '先挑一件小事吧。你开个头，我陪你把它理顺。',
  playful: '先抓一件最小的待办开刀，给拖延症放个假。',
  direct: '先做最小的一件。做完再定下一步。',
} as const

export function CompanionEditor({value: saved, busy, expanded}: {value?: PersonalCompanion; busy: boolean; expanded: boolean}) {
  const cache = useQueryClient()
  const [edits, setEdits] = useState<PersonalCompanion>({})
  const value = {...saved, ...edits}
  const save = useMutation({
    mutationKey: ['personal', 'companion'], mutationFn: savePersonalConfig, gcTime: 0,
    onSuccess: info => {
      cache.setQueryData(['personal', 'config'], info)
      setEdits({})
    },
  })
  const tone = value.tone || 'playful'
  const avatar = value.avatar || 'portrait'
  const update = (partial: PersonalCompanion) => {
    save.reset()
    setEdits({...edits, ...partial})
  }
  return <details open={expanded} className="personal-section aw-settings">
    <summary>{tr('形象与性格')} <span>{companionName(value)}</span></summary>
    <form className="personal-stack" inert={save.isPending} onSubmit={e => {
      e.preventDefault()
      if (!busy) save.mutate({companion: edits})
    }}>
      <div className="personal-row aw-preview">
        {avatar !== 'none' && <CompanionPortrait preview robot={avatar === 'robot'} pose={tone === 'playful' ? 'wave' : 'idle'}/>}
        <p>{value.call_me?.trim() ? tr('{0}，{1}', value.call_me.trim(), tr(samples[tone])) : tr(samples[tone])}</p>
      </div>
      <div className="personal-pair">
        <label>{tr('助手的名字')}<input value={value.name ?? ''} maxLength={24} placeholder={tr('阿微')}
          onChange={e => update({name: e.target.value})}/></label>
        <label>{tr('怎么称呼我')}<input value={value.call_me ?? ''} maxLength={24} placeholder={tr('可留空')}
          onChange={e => update({call_me: e.target.value})}/></label>
        <label>{tr('形象')}<select value={avatar} onChange={e => update({avatar: e.target.value as PersonalCompanion['avatar']})}>
          <option value="portrait">{tr('黑白漫画')}</option>
          <option value="robot">{tr('小机器人')}</option>
          <option value="none">{tr('只看文字')}</option>
        </select></label>
        <label>{tr('对话风格')}<select value={tone} onChange={e => update({tone: e.target.value as Tone})}>
          <option value="warm">{tr('温和自然')}</option>
          <option value="playful">{tr('俏皮幽默')}</option>
          <option value="direct">{tr('简洁直接')}</option>
        </select></label>
      </div>
      <p>{tr('名字、称呼和对话风格会随消息发送给模型。形象只在本机显示。')}</p>
      {save.error && <p role="alert">{errorText(save.error)}</p>}
      <div className="personal-row">
        {save.isSuccess && <span role="status">{tr('已保存')}</span>}
        <button className="primary-button personal-end" disabled={busy || !Object.keys(edits).length}>{tr('保存角色')}</button>
      </div>
    </form>
  </details>
}
