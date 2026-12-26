import {useQueryClient} from '@tanstack/react-query'
import {useEffect, useRef, useState} from 'react'
import {agentApi, getBoardExecution, type BoardTracking} from './api'
import {tr, type Message} from './i18n'
import {matchesSession} from './PersonalSessions'

// A focus request brings the existing terminal forward. Only the user
// answers the prompt there. Never infer a choice or send terminal keys.
export function TaskPermission({root, link, turn, disabled}: {
  root: string; link: BoardTracking; turn?: number; disabled: boolean
}) {
  const cache = useQueryClient()
  const button = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState<Message>()
  const request = useRef<AbortController | null>(null)
  useEffect(() => {
    if (disabled) setPending(false)
    return () => request.current?.abort()
  }, [disabled])
  async function jump() {
    if (pending || disabled) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const {signal} = controller
    const refresh = () => {
      void cache.invalidateQueries({queryKey: ['personal', 'tracking', root]})
      void cache.invalidateQueries({queryKey: ['board-execution', root, link.path, link.agent_id, link.machine, link.created_ms]})
    }
    setIssue(undefined)
    setPending(true)
    let verified = false
    try {
      const data = await getBoardExecution(root, link, signal)
      if (signal.aborted || !button.current?.isConnected) return
      if (!matchesSession(data, link.agent_id, link.machine, link.created_ms) || !data.agent.herdr ||
          data.agent.state !== 'permission' || data.exit_code != null || (turn != null && turn !== data.turn)) {
        setIssue('授权请求已变化，请重新核对')
        refresh()
        return
      }
      verified = true
      window.addEventListener('focus', refresh, {once: true, signal})
      await agentApi.focusHerdr(data.agent.id, 'focus')
    } catch {
      if (signal.aborted) return
      setIssue(verified ? '未能打开 Herdr，请检查服务所在电脑上的 Herdr 应用' : '无法核实授权请求，请刷新后重试')
      if (!verified) refresh()
    } finally {
      if (!signal.aborted) setPending(false)
    }
  }
  return <>
    <button type="button" ref={button} className="task-permission plain-button" disabled={disabled || pending}
      onClick={() => void jump()} title={tr('切到 Herdr 处理')}
      aria-label={tr('处理授权 · @{0}', link.agent_id)}>{pending ? tr('正在打开…') : tr('处理授权')}</button>
    {issue && <p role="alert">{tr(issue)}</p>}
  </>
}
