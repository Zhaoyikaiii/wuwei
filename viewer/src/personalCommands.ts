import type {PersonalSkill} from './api'
import {tr} from './i18n'

export type SettingsSection = 'settings' | 'model' | 'memory' | 'skills'
type Action = SettingsSection | 'help' | 'stop' | 'new' | 'clear' | 'status' | 'copy' | 'chat' | 'fast' | 'deep' | 'pick-skill'
export type PersonalCommand = {
  name: string
  label: string
  action: Action
  argument?: string
  optional?: boolean
}

// Commands owned by the viewer are reserved. For the others, use the same
// precedence as slashSkill on the server and show only declared slash triggers.
export function personalCommands(skills: PersonalSkill[]) {
  const commands: PersonalCommand[] = [
    {name: '/help', label: tr('查看所有指令'), action: 'help'},
    {name: '/new', label: tr('换个话题，保留旧对话'), action: 'new'},
    {name: '/skill', label: tr('选择技能'), action: 'pick-skill', optional: true},
    {name: '/skills', label: tr('查看可用技能'), action: 'chat'},
    {name: '/workspaces', label: tr('查看 Herdr 工作区状态'), action: 'chat'},
    {name: '/drafts', label: tr('查看待处理草稿'), action: 'chat', optional: true},
    {name: '/approve', label: tr('存为事实'), action: 'chat', argument: tr('草稿编号')},
    {name: '/decision', label: tr('存为决定'), action: 'chat', argument: tr('草稿编号')},
    {name: '/dismiss', label: tr('不采纳'), action: 'chat', argument: tr('草稿编号')},
    {name: '/tasks', label: tr('看看还有哪些待办'), action: 'chat'},
    {name: '/search', label: tr('在笔记里找'), action: 'chat', argument: tr('关键词')},
    {name: '/recall', label: tr('查找已确认的记忆'), action: 'chat', argument: tr('关键词')},
    {name: '/machines', label: tr('查看机器和连接状态'), action: 'chat'},
    {name: '/agents', label: tr('查看各台机器的 Agent'), action: 'chat'},
    {name: '/progress', label: tr('回看进度和状态变化'), action: 'chat', optional: true},
    {name: '/logs', label: tr('回看终端输出'), action: 'chat', argument: tr('会话编号')},
    {name: '/dispatch', label: tr('派发任务'), action: 'chat', argument: tr('codex@机器名 任务')},
    {name: '/pause', label: tr('中断当前任务'), action: 'chat', argument: tr('会话编号')},
    {name: '/resume', label: tr('继续或追加指令'), action: 'chat', argument: tr('会话编号 [消息]')},
    {name: '/stop', label: tr('停止当前回复'), action: 'stop'},
    {name: '/copy', label: tr('复制上一条回复'), action: 'copy'},
    {name: '/status', label: tr('查看当前状态'), action: 'status'},
    {name: '/model', label: tr('选择模型'), action: 'model'},
    {name: '/fast', label: tr('这条消息用快速模式'), action: 'fast', argument: tr('消息')},
    {name: '/deep', label: tr('这条消息用深度模式'), action: 'deep', argument: tr('消息')},
    {name: '/memory', label: tr('查看记忆草稿'), action: 'chat'},
    {name: '/settings', label: tr('记忆与设置'), action: 'settings'},
    {name: '/clear', label: tr('清空当前库的对话，需确认'), action: 'clear'},
  ]
  const seen = new Set(commands.map(c => c.name))
  const extra: PersonalCommand[] = []
  for (const layer of ['vault', 'personal', 'user', 'builtin']) {
    for (const skill of skills) {
      if (skill.layer !== layer) continue
      for (const trigger of skill.triggers ?? []) {
        const name = trigger.command
        if (trigger.type !== 'slash' || !name || !/^\/[^/\s]+$/u.test(name)) continue
        const key = name.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        if (key === '/remember' && skill.id === 'personal-memory') {
          extra.push({name, label: tr('写一条记忆草稿'), argument: tr('想记住的事'), action: 'chat'})
        } else if (key === '/briefing' && skill.id === 'daily-briefing') {
          extra.push({name, label: tr('整理今天的简报'), optional: true, action: 'chat'})
        } else if (key === '/new-skill' && skill.id === 'skill-creator') {
          extra.push({name, label: tr('一起设计新技能'), argument: tr('想做的事'), action: 'chat'})
        } else {
          extra.push({name, label: skill.description || skill.name, optional: true, action: 'chat'})
        }
      }
    }
  }
  commands.splice(5, 0, ...extra)
  return commands
}

// Only the first token can be a command. Leave paths, URLs, fractions and
// ordinary prose alone. Accept a full-width slash from Chinese keyboards.
export function parsePersonalCommand(text: string) {
  const match = /^[／/]([^/／\s]*)(\s[\s\S]*)?$/u.exec(text.trimStart())
  if (!match) return null
  return {key: '/' + match[1].toLowerCase(), args: match[2]?.trim() ?? '', editingName: !match[2]}
}

export function matchPersonalCommands(commands: PersonalCommand[], key: string) {
  const prefix = commands.filter(c => c.name.toLowerCase().startsWith(key))
  const exact = prefix.find(c => c.name.toLowerCase() === key)
  const related = commands.filter(c => !prefix.includes(c) && c.label.toLowerCase().includes(key.slice(1)))
  return [...(exact ? [exact] : []), ...prefix.filter(c => c !== exact), ...related]
}
