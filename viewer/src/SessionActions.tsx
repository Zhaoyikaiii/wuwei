import {useState} from 'react'
import {useIsMutating, useMutation, useQueryClient} from '@tanstack/react-query'
import {controlSession, getPersonalExecution, type PersonalExecution, type SessionOperation, type SessionRequest} from './api'
import {tr} from './i18n'
import {useSessionList} from './PersonalSessions'

const mutationKey = ['personal', 'session']
const providers = ['codex', 'claude', 'agy', 'gemini']

type Props = {data: PersonalExecution; unavailable?: boolean; follow?: (id: string) => void}

export function SessionActions(props: Props) {
  return <Actions key={props.data.agent.id} {...props} />
}

async function submit(request: SessionRequest) {
  const result = await controlSession(request)
  const expected = request.action === 'pause' || request.action === 'resume' ? request.id : request.target
  if (result?.action !== request.action || !result.id?.trim() ||
      (expected ? result.id !== expected : result.id === request.id)) {
    throw new Error(tr('未能确认操作结果，请先查看会话状态，避免重复操作。'))
  }
  return result
}

function Actions({data, unavailable = false, follow}: Props) {
  const {agent: {id, provider}, controls} = data
  const cache = useQueryClient()
  const busy = useIsMutating({mutationKey}) > 0
  const [plan, setPlan] = useState<SessionRequest>()
  const handoff = plan?.action === 'handoff'
  const roster = useSessionList(handoff && !unavailable, '')
  const targets = roster.error ? [] : roster.sessions.filter(s => s.id !== id && (s.state === 'idle' || s.state === 'done'))
  // Capture the chosen destination's version once. A later poll must not
  // silently authorize a different turn, even at the same address.
  const preview = useMutation({
    mutationFn: (target: string) => getPersonalExecution(target), retry: false, gcTime: 0, networkMode: 'always',
  })
  const target = preview.data
  const missingTarget = plan?.target && !targets.some(s => s.id === plan.target)
  const targetVersion = plan?.target && !missingTarget && target?.agent.id === plan.target && target.controls?.resume
    ? target.controls.version : undefined
  const run = useMutation({
    mutationKey, mutationFn: submit, retry: false, gcTime: 0, networkMode: 'always',
    onSuccess: () => setPlan(undefined),
    onSettled: () => {
      void cache.invalidateQueries({queryKey: ['personal', 'agents']})
      void cache.invalidateQueries({queryKey: ['personal', 'overview']})
    },
  })
  // A final status can drop controls while a brief or destination is still
  // visible. Preserve it for this session, but revoke confirmation.
  const result = run.data
  if (!controls?.version && !plan && !result) return null
  const nativeFork = plan?.action === 'fork' ? plan.text == null : controls?.fork === 'native'
  const names = {
    pause: tr('暂停'), resume: tr('继续'), fork: nativeFork ? tr('分叉会话') : tr('从说明新建'),
    handoff: tr('交接任务'),
  }
  const choices: SessionOperation[] = controls?.version ? ['fork', 'handoff'] : []
  if (controls?.pause) choices.unshift('pause')
  if (controls?.resume) choices.unshift('resume')

  function review(action?: SessionOperation) {
    run.reset()
    preview.reset()
    const brief = action === 'handoff' || action === 'fork' && controls?.fork === 'brief'
    setPlan(action && controls && {id, action, version: controls.version, ...(brief && {text: ''})})
  }

  const text = plan?.text?.trim()
  const invalid = !!text && (new TextEncoder().encode(text).length > 16384 || text.includes('\0'))
  const stale = plan && (plan.version !== controls?.version || !choices.includes(plan.action))
  const locked = busy || run.isError || stale || unavailable
  const blocked = locked || invalid || text === '' || handoff && !plan.provider && !targetVersion

  return <div className="session-actions">
    {!plan ? !!choices.length && <div className="personal-row">
      {choices.map(action => <button className="plain-button" key={action} type="button"
        disabled={locked} onClick={() => review(action)}>{names[action]}</button>)}
    </div> : <>
      {handoff && <select aria-label={tr('交接目标')} disabled={locked}
        value={plan.target ? '@' + plan.target : plan.provider ?? ''}
        onChange={e => {
          const value = e.target.value
          const target = value.startsWith('@') ? value.slice(1) : undefined
          setPlan({...plan, target, provider: target ? undefined : value})
          if (target) preview.mutate(target)
          else preview.reset()
        }}>
        <option disabled value="">{tr('选择交接目标')}</option>
        {missingTarget && <option disabled value={'@' + plan.target}>@{plan.target}</option>}
        <optgroup label={tr('新建会话')}>
          {providers.filter(p => p !== provider).map(p => <option key={p} value={p}>{p}</option>)}
        </optgroup>
        {!!targets.length && <optgroup label={tr('已有会话')}>
          {targets.map(s => <option key={s.id} value={'@' + s.id}>@{s.id} · {s.title || s.provider}</option>)}
        </optgroup>}
      </select>}
      <p>{plan.action === 'pause' ? tr('向当前轮次发送中断请求，保留会话。')
        : plan.action === 'resume' ? tr('向原会话发送「请从上次中断的地方继续。」')
        : plan.target ? tr('只向 {0} 发送下方说明，原会话保持不变。', '@' + plan.target)
        : handoff && !plan.provider ? tr('只发送你填写的交接说明，原会话保持不变。')
        : plan.text != null ? tr('在同一机器和目录新建 {0} 会话，只发送下方说明。', plan.provider || provider)
        : tr('在同一机器和目录新建 {0} 分支，沿用原会话历史。', provider)}</p>
      {plan.text != null && <textarea rows={3} aria-label={tr('交接说明')} placeholder={tr('说明当前进度和下一步任务')}
        readOnly={locked} value={plan.text} onChange={e => setPlan({...plan, text: e.target.value})} />}
      {invalid && <p role="alert">{tr('请将说明限制在 16 KB 以内，并移除空字符。')}</p>}
      {handoff && !plan.provider && roster.error && <p role="alert">{tr('无法读取会话列表')}</p>}
      {plan.target && !roster.error && !targetVersion && <p role={preview.isPending ? 'status' : 'alert'}>
        {preview.isPending ? tr('正在读取…') : tr('此会话暂时无法接收任务，请重新选择。')}
      </p>}
      {stale && !busy && !run.error && <p role="alert">{tr('会话状态已变化，请取消后重新选择。')}</p>}
      {run.error && <p role="alert">{'status' in run.error && run.error.status === 409
        ? tr('操作冲突，请核对最新会话状态后重新选择。') : tr('未能确认操作结果，请先查看会话状态，避免重复操作。')}</p>}
      <div className="personal-row">
        <button type="button" className="plain-button" disabled={busy} onClick={() => review()}>{tr('取消')}</button>
        <button type="button" className="primary-button" disabled={blocked} onClick={() => {
          if (blocked || cache.isMutating({mutationKey})) return
          run.mutate({...plan, text, target_version: targetVersion})
        }}>{run.isPending ? tr('正在处理…') : tr('确认{0}', names[plan.action])}</button>
      </div>
    </>}
    {result && <div className="personal-row">
      <p role="status">{result.action === 'pause' ? tr('已发送中断请求')
        : result.action === 'resume' ? tr('已发送继续请求') : run.variables?.target ? tr('已发送交接说明') : tr('已创建会话')} <code>{result.id}</code></p>
      {follow && result.id !== id && <button type="button" className="plain-button"
        title={tr('发给会话 {0}', result.id)} onClick={() => follow(result.id)}>{tr('继续跟进')}</button>}
    </div>}
  </div>
}
