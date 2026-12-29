import {lazy, Suspense, useEffect, useRef, useState, type ReactNode} from 'react'
import type {AvatarHandle, StateId} from '@meowsora/bloub-react'
import {tr} from '../i18n'
import {Icon} from '../Icon'
import {IconButton} from '../ui'
import {Modal} from '../Search'
import type {HerdrTerminal} from '../mygo'

const Bloub = lazy(async () => ({default: (await import('@meowsora/bloub-react')).BloubBot}))

// Posters rendered from the same Bloub plush presets. Only the open conversation
// needs a WebGL context, regardless of how many sessions exist on the hosts.
const faces = [
  ['cloud','blue'], ['ghost','orange'], ['squircle','purple'], ['pebble','turquoise'],
  ['flower','pink'], ['droplet','green'], ['octopus','amber'], ['capsule','red'],
] as const

function faceIndex(terminal?: HerdrTerminal) {
  if (!terminal) return 0
  let value = 0
  for (const c of (terminal.machine || '') + '/' + terminal.address) value = (value * 31 + c.charCodeAt(0)) >>> 0
  return value % faces.length
}

type Portrait = {
  terminal?: HerdrTerminal; size?: number; state?: StateId; animate?: boolean
  label?: string; onActivate?: (from:DOMRect) => void
}

export function AgentPortrait({terminal, size = 40, state, animate, label, onActivate}: Portrait) {
  const index = faceIndex(terminal)
  const [shape,color] = faces[index]
  const [ready,setReady] = useState(false)
  useEffect(() => { if (!animate) setReady(false) }, [animate])
  const player = useRef<AvatarHandle>(null)
  const count = useRef(0)
  const gestures = ['hop','wink','stretch','tilt','laugh'] as const
  const content = <>
    <style href="agent-portrait" precedence="default">{styles}</style>
    {(!animate || !ready) && <span className="ap-poster" style={{backgroundPositionX:(100 * index / (faces.length - 1)) + '%'}}/>}
    {animate && typeof WebGL2RenderingContext !== 'undefined' && <Suspense fallback={null}>
      <Bloub ref={player} size={size} shape={shape} color={color} material="plush" state={state} follow
        onRenderStatus={status => setReady(status === 'ready')}/>
    </Suspense>}
  </>
  if (!label) return <span className="ap-face" aria-hidden="true" style={{width:size,height:size}}>{content}</span>
  return <button type="button" className="ap-face" aria-label={label} title={label} style={{width:size,height:size}}
    onPointerMove={event => {
      if (event.pointerType !== 'mouse' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
      const el = event.currentTarget
      const rect = el.getBoundingClientRect()
      const pull = (n:number) => Math.max(-4, Math.min(4, n*.15))
      el.style.translate = pull(event.clientX-rect.x-rect.width/2)+'px '+pull(event.clientY-rect.y-rect.height/2)+'px'
    }}
    onPointerLeave={event => { event.currentTarget.style.translate = '' }}
    onPointerEnter={() => player.current?.play('peek')} onFocus={() => player.current?.play('nod')}
    onClick={event => {
      const el = event.currentTarget
      const gesture = gestures[count.current++ % gestures.length]
      if (ready && animate) player.current?.play(gesture)
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && size > 100) {
        const poses = {hop:'translateY(-14px) scale(.94,1.09)', wink:'rotate(-14deg)', stretch:'scale(.86,1.16)',tilt:'rotate(16deg)',laugh:'scale(1.12,.86)'}
        el.animate?.([{transform:'none'}, {transform:'scale(1.05,.94)',offset:.17},
          {transform:poses[gesture],offset:.48},{transform:'scale(1.04,.95)',offset:.82},{transform:'none'}], {duration:380})
      }
      onActivate?.(el.getBoundingClientRect())
    }}>{content}</button>
}

export function AgentSpotlight({origin, close, terminal, state, animate, children}: Portrait & {
  origin: DOMRect; close: () => void; children: ReactNode
}) {
  const [reaction,react] = useState(0)
  const replies = [tr('点点我'), tr('跳起来了！'), tr('收到，眨个眼。'), tr('一起伸个懒腰吧。'), tr('我在听。'), tr('再来一次？')]
  const hero = useRef<HTMLDivElement>(null)
  // Bloub measures the canvas on mount. Mount after the scale transform ends
  // so its drawing buffer has the full resolution of the enlarged portrait.
  const [landed,setLanded] = useState(false)
  useEffect(() => {
    const el = hero.current
    if (!el || !animate) return
    const end = el.getBoundingClientRect()
    const x = origin.x + origin.width/2 - end.x - end.width/2
    const y = origin.y + origin.height/2 - end.y - end.height/2
    const jump = el.animate?.([
      {transform:'translate('+x+'px,'+y+'px) scale('+(origin.width / end.width)+')'},
      {transform:'translate('+x*.44+'px,'+(y*.44-72)+'px) scale(.76)'},
      {transform:'translateY(4px) scale(1.04,.96)',offset:.86}, {transform:'none'},
    ],{duration:390,easing:getComputedStyle(el).getPropertyValue('--aui-ease').trim() || undefined})
    if (!jump) setLanded(true)
    else jump.onfinish = () => setLanded(true)
    return () => jump?.cancel()
  }, [origin,animate])
  return <Modal className="ap-spotlight" title={tr('会话详情')} close={close}>
    <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={close}/>
    <div className="ap-hero" ref={hero}>
      <AgentPortrait terminal={terminal} size={152} state={state} animate={animate && landed}
        label={tr('和 Bloub 互动')} onActivate={() => react(n => n%5+1)}/>
    </div>
    <div className="ap-reply" role="status">{replies[reaction]}</div>
    <div className="ap-summary">{children}</div>
  </Modal>
}

const styles = `
.ap-face { position:relative; display:inline-block; flex:none; padding:0; border-radius:var(--aui-radius); vertical-align:middle }
.ap-face canvas,.ap-poster { position:absolute; inset:0; width:100%; height:100% }
.ap-face canvas { pointer-events:auto }
.ap-poster { background-image:url("./assets/agent-portraits.webp"); background-size:800% 100%; background-repeat:no-repeat }
.modal.ap-spotlight { margin:auto; overflow:visible; width:min(392px,100% - 28px); padding:20px; max-height:none; text-align:center; background:var(--aui-surface) }
.ap-spotlight>.ui-icbc { position:absolute; inset:10px 10px auto auto }
.ap-hero { width:152px; margin:auto }
.ap-reply { color:var(--aui-highlight); font-size:var(--aui-text-sm); line-height:24px }
.ap-actions { display:flex; gap:8px; flex-wrap:wrap; justify-content:center }
.ap-actions button { padding:8px 14px; min-height:40px; background:var(--aui-selected); border-radius:var(--aui-radius); font-weight:500 }
.ap-actions button:first-child { color:var(--aui-on-primary); background:var(--aui-primary); box-shadow:var(--aui-shadow-specular) }
.ap-actions button:enabled:hover { opacity:.86 }
.ap-summary { display:flex; flex-direction:column; align-items:center; gap:10px; max-height:calc(96dvh - 238px); overflow:auto; overflow-wrap:anywhere; padding:6px }
.ap-summary>* { max-width:100% }
.ap-summary p { color:var(--aui-nav); white-space:pre-wrap; text-align:start; font-size:var(--aui-text-sm); line-height:1.6 }
.ap-summary .sw-link { justify-content:center }
.ap-summary .ui-meta { color:var(--aui-muted) }
@media (hover:hover) and (prefers-reduced-motion:no-preference) {
  button.ap-face { transition: translate .24s var(--ui-mc-ease-fly) }
  button.ap-face:hover .ap-poster { transform:translateY(-3px) rotate(7deg) }
  .ap-poster { transition:transform .18s var(--aui-ease) }
}
`
