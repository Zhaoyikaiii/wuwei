import {useContext, useState, type ReactNode} from 'react'
import type {PersonalChatMessage} from './api'
import {tr} from './i18n'
import {useBotMachine} from './machineBot'
import {AgentCards, OpenNote, TaskCards} from './PersonalCards'

export function skillProblem(error: string) {
  if (error === '未找到该技能，请刷新技能列表' || error === '所选技能已不可用，请重新选择') return tr('这个技能已不可用，请重新选择。')
  if (error === '技能名称有重复，请用技能 ID 指定') return tr('有同名技能，请从列表选择。')
  if (error === '请补充要交给技能处理的内容') return tr('请补充要交给技能处理的内容。')
  return undefined
}

export function PersonalProblem({error, message}: {error: string; message: string}) {
  const [inspect, setInspect] = useState(false)
  return <div className="personal-problem">
    <span role="alert">{skillProblem(error) ?? message}</span>
    <button type="button" aria-expanded={inspect} onClick={() => setInspect(!inspect)}>
      {inspect ? tr('收起详情') : tr('查看详情')}
    </button>
    {inspect && <pre>{error}</pre>}
  </div>
}

// A host snapshot stores at most 12 rows. Keep its original count, including for older turns.
export function workspaceResult(message: PersonalChatMessage) {
  if (!message.agents?.length) return
  const [headline, ...rest] = message.content.split('\n')
  const count = /^(?:\*\*.*?\*\* · )?(?:Herdr 有|找到)\s*(\d+) 个会话/.exec(headline)
  if (!count) return
  const active = /(\d+) 个工作中/.exec(headline)
  const detail = [headline.includes('部分机器状态不可用') && '部分机器状态不可用', ...rest].filter(Boolean).join('\n')
  return {total: Number(count[1]), active: active ? Number(active[1]) : undefined, detail}
}

// Only surface things the reader may want to act on or verify. A skill
// selection alone produces no UI, and provider-supplied reasons stay private.
export function PersonalActivity({message, live = false, actions}: {message: PersonalChatMessage; live?: boolean; actions?: ReactNode}) {
  const {host} = useBotMachine()
  const open = useContext(OpenNote)
  const sources = message.sources ?? []
  const tasks = message.tasks ?? []
  const agents = message.agents ?? []
  const draft = !message.drafts?.length && message.triggered_skills?.find(s => s.draft_path)?.draft_path
  const incomplete = message.lookup_status === 'limited'
  const notice = message.lookup_status === 'disabled' ? tr('这次没查笔记和记忆。')
    : message.lookup_status === 'empty' ? tr('未找到相关记录。')
    : incomplete ? tr('这次只查到部分资料，可能有遗漏。') : null
  if (!message.error && !notice && !sources.length && !draft && !tasks.length && !agents.length) return null
  return <div className="personal-evidence">
    {!!tasks.length && <TaskCards tasks={tasks} />}
    {!!agents.length && <AgentCards agents={agents} refresh={live} actions={actions} {...workspaceResult(message)} />}
    {message.error && host.online && <PersonalProblem error={message.error} message={message.status === 'error'
      ? tr('这次没能回复完，请再发一次。') : tr('草稿没存下来，回复还在。')}/>}
    {notice && <p>{notice}</p>}
    {(!!sources.length || draft) && <details className="personal-activity">
      <summary>{draft ? tr('已生成记忆草稿') : tr('查看来源（{0}）', sources.length)}</summary>
      {draft && <p>{tr('发送「查看待处理草稿」可在对话中确认。')} <code>{draft}</code></p>}
      {sources.map(s => <p key={s.kind + '/' + s.path}>{s.kind === 'memory' ? tr('长期记忆') : tr('知识库')} · {s.kind === 'vault' && open
        ? <button type="button" className="personal-link" title={tr('打开 {0}', s.path)} onClick={() => open(s.path)}><code>{s.path}</code></button>
        : <code>{s.path}</code>}</p>)}
    </details>}
  </div>
}
