import {type ComponentType, lazy, memo, Suspense, useState, useSyncExternalStore} from 'react'
import type {BloubBotProps, RenderStatus, StateId} from '@meowsora/bloub-react'
import type {AgentCardState} from './agentState'
import {Icon} from './Icon'

const Bloub = lazy<ComponentType<BloubBotProps>>(() => import('@meowsora/bloub-react')
  .then(({BloubBot}) => ({default: BloubBot}))
  .catch(() => ({default: () => null})))

const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
function subscribe(listener: () => void) {
  reducedMotion?.addEventListener('change', listener)
  return () => reducedMotion?.removeEventListener('change', listener)
}

export const AgentAvatar = memo(function AgentAvatar({state}: {state: StateId}) {
  const [status, setStatus] = useState<RenderStatus>()
  const reduce = useSyncExternalStore(subscribe, () => reducedMotion?.matches)
  return <div className="agent-avatar" data-state={state} aria-hidden="true">
    {status !== 'ready' && <Icon name="message" />}
    {typeof WebGL2RenderingContext !== 'undefined' && <Suspense fallback={null}>
      <Bloub size={28} shape="pebble" color={getComputedStyle(document.documentElement).getPropertyValue('--aui-avatar').trim() as `#${string}`} state={state}
        paused={reduce || state === 'idle' || state === 'sleep'} onRenderStatus={setStatus} />
    </Suspense>}
  </div>
})

export function ConversationAvatar({card}: {card: AgentCardState}) {
  const last = card.messages.at(-1)
  const state = card.status === 'disconnected' || card.status === 'error' ? 'sleep'
    : card.status === 'blocked' || card.permissions.length ? 'listen'
    : card.status === 'connecting' ? 'think'
    : card.status !== 'running' ? 'idle'
    : last?.role === 'assistant' && last.text ? 'speak' : 'work'
  return <AgentAvatar state={state} />
}
