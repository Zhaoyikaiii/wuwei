import {lazy, Suspense, useEffect, useRef, useState, type ReactNode} from 'react'
import type {AvatarHandle, StateId} from '@meowsora/bloub-react'
import {tr} from '../i18n'
import {terminalName} from '../agentLabels'
import {Icon} from '../Icon'
import {IconButton} from '../ui'
import {Modal} from '../Search'
import type {HerdrTerminal} from '../mygo'

const Bloub = lazy(async () => ({default: (await import('@meowsora/bloub-react')).BloubBot}))

// The optional interactive character is only loaded when requested in session details.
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

export function AgentPortrait({terminal, size = 32, label, onActivate}: Portrait) {
  const name = terminal ? terminalName(terminal) : 'Personal Bot'
  const initial = Array.from(name.trim())[0]?.toUpperCase() || 'A'
  const style = {width: size, height: size}
  const content = <>
    <style href="agent-portrait" precedence="default">{styles}</style>
    <span className="ap-initial" aria-hidden="true" style={{width: size - 6}}>{initial}</span>
  </>
  if (!label) return <span className="ap-face" aria-hidden="true" style={style}>{content}</span>
  return <button type="button" className="ap-face" aria-label={label} title={label} style={style}
    onClick={event => onActivate?.(event.currentTarget.getBoundingClientRect())}>{content}</button>
}

function InteractivePortrait({terminal, state, animate, label, onActivate}: Portrait) {
  const size = 112
  const index = faceIndex(terminal)
  const [shape,color] = faces[index]
  const [ready,setReady] = useState(false)
  useEffect(() => { if (!animate) setReady(false) }, [animate])
  const player = useRef<AvatarHandle>(null)
  const count = useRef(1)
  const face = useRef<HTMLButtonElement>(null)
  useEffect(() => { face.current?.focus({preventScroll: true}) }, [])
  const gestures = ['hop','wink','stretch','tilt','laugh'] as const
  const content = <>
    <style href="agent-portrait" precedence="default">{styles}</style>
    {(!animate || !ready) && <span className="ap-poster" style={{backgroundPositionX:(100 * index / (faces.length - 1)) + '%'}}/>}
    {animate && typeof WebGL2RenderingContext !== 'undefined' && <Suspense fallback={null}>
      <Bloub ref={player} size={size} shape={shape} color={color} material="plush" state={state} follow
        onRenderStatus={status => setReady(status === 'ready')}/>
    </Suspense>}
  </>
  return <button type="button" className="ap-interactive" ref={face} aria-label={label} title={label} style={{width:size,height:size}}
    onPointerEnter={() => player.current?.play('peek')} onFocus={() => player.current?.play('nod')}
    onClick={event => {
      const el = event.currentTarget
      const gesture = gestures[count.current++ % gestures.length]
      if (ready && animate) player.current?.play(gesture)
      onActivate?.(el.getBoundingClientRect())
    }}>{content}</button>
}

export function AgentSpotlight({origin, close, terminal, state, animate, children}: Portrait & {
  origin: DOMRect; close: () => void; children: ReactNode
}) {
  const [reaction,react] = useState(0)
  const replies = ['', tr('跳起来了！'), tr('收到，眨个眼。'), tr('一起伸个懒腰吧。'), tr('我在听。'), tr('再来一次？')]
  const hero = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = hero.current
    if (!el || !animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const end = el.getBoundingClientRect()
    const direction = origin.left < end.left ? -1 : 1
    const transition = el.animate?.([{transform:'translateX(' + 8 * direction + 'px)'}, {transform:'none'}],
      {duration:150, easing:getComputedStyle(el).getPropertyValue('--aui-ease').trim() || undefined})
    return () => transition?.cancel()
  }, [origin, animate])
  return <Modal className="ap-spotlight" title={tr('会话详情')} close={close}>
    <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={close}/>
    <div className="ap-hero" ref={hero}>
      {reaction ? <InteractivePortrait terminal={terminal} state={state} animate={animate}
        label={tr('和 Bloub 互动')} onActivate={() => react(n => n % 5 + 1)}/> :
        <AgentPortrait terminal={terminal} size={44} label={tr('和 Bloub 互动')} onActivate={() => react(1)}/>}
    </div>
    <div className="ap-reply" role="status">{replies[reaction]}</div>
    <div className="ap-summary">{children}</div>
  </Modal>
}

const styles = `
.ap-face,.ap-interactive { position:relative; display:inline-grid; place-items:center; flex:none; padding:0; border-radius:var(--aui-radius-round); vertical-align:middle }
.ap-initial {
  display:grid; place-items:center; flex:none; aspect-ratio:1; background:var(--aui-selected);
  color:var(--aui-nav); font:500 var(--aui-text-xs)/1 var(--aui-font); border-radius:var(--aui-radius-round);
}
.ap-face:hover,.ap-interactive:hover { background:transparent }
.ap-face:hover .ap-initial,.al-row:has([aria-current=true]) .ap-initial,.si-title .ap-initial,.ap-hero .ap-initial {
  background:var(--aui-primary); color:var(--aui-on-primary)
}
.ap-interactive canvas,.ap-poster { position:absolute; inset:0; width:100%; height:100% }
.ap-interactive canvas { pointer-events:auto }
.ap-poster { background-image:url("./assets/agent-portraits.webp"); background-size:800% 100%; background-repeat:no-repeat }
.modal.ap-spotlight { margin:auto; overflow:auto; width:min(430px,100% - 28px); padding:var(--aui-gutter); max-height:90dvh; text-align:start; background:var(--aui-surface) }
.ap-spotlight>.ui-icbc { position:absolute; inset:14px 14px auto auto }
.ap-hero { width:fit-content }
.ap-reply { color:var(--aui-muted); font-size:var(--aui-text-sm); line-height:24px }
.ap-reply:empty { display:none }
.ap-actions { display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-start }
.ap-actions button { padding:8px 14px; min-height:40px; background:var(--aui-selected); border-radius:var(--aui-radius); font-weight:500 }
.ap-actions button:first-child { color:var(--aui-on-primary); background:var(--aui-primary); box-shadow:var(--aui-shadow-specular) }
.ap-actions button:enabled:hover { opacity:.86 }
.ap-summary { display:flex; flex-direction:column; align-items:flex-start; gap:12px; overflow-wrap:anywhere; padding-top:12px }
.ap-summary>* { max-width:100% }
.ap-summary p { color:var(--aui-nav); white-space:pre-wrap; text-align:start; font-size:var(--aui-text-sm); line-height:1.6 }
.ap-summary .sw-link { justify-content:flex-start }
.ap-summary .ui-meta { color:var(--aui-muted) }
.ap-summary>strong { font-size:var(--aui-text-title); font-weight:600; line-height:1.35 }
@media (pointer:coarse) {
  .al-row .ap-face { min-width:38px; min-height:38px }
}
`
