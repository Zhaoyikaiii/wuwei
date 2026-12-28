import {memo, useEffect, useId, useRef} from 'react'

export type Pose = 'idle' | 'listening' | 'thinking' | 'reading' | 'talking' | 'wave' | 'offline' | 'happy' | 'curious' | 'caring'

// All coordinates are local to the illustration. Only the two CSS offsets
// change with pointer movement, without re-rendering the conversation.
function useGaze(enabled: boolean) {
  const ref = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const svg = ref.current
    const panel = svg?.closest<HTMLElement>('.personal-chat')
    if (!enabled || !svg || !panel || !window.matchMedia) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    function center() {
      cancelAnimationFrame(frame)
      svg?.style.removeProperty('--look-x')
      svg?.style.removeProperty('--look-y')
    }
    function look(event: PointerEvent) {
      if (motion.matches || event.pointerType === 'touch') return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const box = svg!.getBoundingClientRect()
        const x = event.clientX - box.left - box.width / 2
        const y = event.clientY - box.top - box.height * .48
        const length = Math.max(100, Math.hypot(x, y))
        svg!.style.setProperty('--look-x', (2.7 * x / length).toFixed(2) + 'px')
        svg!.style.setProperty('--look-y', (2 * y / length).toFixed(2) + 'px')
      })
    }
    panel.addEventListener('pointermove', look)
    panel.addEventListener('pointerleave', center)
    motion.addEventListener('change', center)
    return () => {
      center()
      panel.removeEventListener('pointermove', look)
      panel.removeEventListener('pointerleave', center)
      motion.removeEventListener('change', center)
    }
  }, [enabled])
  return ref
}

function Smile({pose}: {pose: Pose}) {
  const color = '#aff3d9'
  return <g transform="translate(0 -6)">
    {pose === 'talking' || pose === 'wave' || pose === 'happy'
      ? <g className={pose === 'talking' ? 'aw-talk' : undefined}>
        <path d="M109 140Q120 143 131 140Q129 152 120 152Q111 152 109 140" fill={color}/>
      </g>
      : <path d={pose === 'thinking' || pose === 'reading' ? 'M116 142Q120 140 125 142' : 'M112 140Q120 147 128 140'}
        stroke={color} strokeWidth="2.5" fill="none" strokeLinecap="round" />}
  </g>
}

function Robot({pose}: {pose: Pose}) {
  return <>
    <path d="M120 59V31" stroke="#284346" strokeWidth="6"/>
    <path d="M120 34Q98 33 97 14Q119 11 120 34Q124 9 148 10Q148 34 120 34Z" fill="#83cbb8" stroke="#2d5551" strokeWidth="3"/>
    <path d="M46 119Q33 80 59 60L48 43Q80 39 92 51Q120 47 148 51Q164 40 192 43L181 60Q205 80 194 120" fill="#f6f3e8" stroke="#26343f" strokeWidth="4" strokeLinejoin="round"/>
    <rect x="33" y="99" width="174" height="44" rx="12" fill="#91d2bf" stroke="#29383e" strokeWidth="4"/>
    <rect x="44" y="53" width="152" height="122" rx="51" fill="#dae3db" stroke="#29383e" strokeWidth="3"/>
    <rect x="46" y="54" width="148" height="111" rx="48" fill="#f8f6ec"/>
    <rect x="58" y="72" width="124" height="82" rx="35" fill="#26333d"/>
    <path d="M74 93Q82 81 101 81" stroke="#40515c" strokeWidth="6" strokeLinecap="round" fill="none"/>
    <g className="aw-gaze">
      {[91, 149].map(x => <g key={x} transform={'translate(' + x + ' 110)'}>
        {pose === 'happy' || pose === 'offline' || (pose === 'wave' && x === 149)
          ? <path d={pose === 'offline' ? 'M-10 2H10' : 'M-10 1Q0 -13 10 1'} fill="none" stroke="#a0f1d6" strokeWidth="6" strokeLinecap="round"/>
          : <rect className="aw-blink" x="-6.5" y="-13" width="13" height="26" rx="6.5" fill="#a0f1d6"/>}
      </g>)}
    </g>
    <Smile pose={pose}/>
    <path d="M77 130H86M154 130H163" stroke="#e8aa94" strokeWidth="4" strokeLinecap="round"/>
  </>
}

function Jacket() {
  return <>
    <path d="M45 210Q48 185 83 181L93 174L105 171L105 153H135V171L147 174L157 181Q193 187 195 210Q120 249 45 210Z" fill="#e2a588" stroke="#25383e" strokeWidth="3"/>
    <path d="M46 210Q48 187 86 181L96 172L120 186L144 172L154 181Q192 187 194 210Q120 248 46 210Z" fill="#669f93"/>
    <path d="M86 181L105 227L75 221L68 201L69 219L46 210Q48 187 86 181M155 181L143 207L162 194L168 221L194 210Q191 186 155 181" fill="#8ecab8"/>
    <path d="M88 181L105 227Q120 230 135 227L152 181L135 178L120 186L103 178Z" fill="#f8f2df"/>
    <path d="M96 168L120 186L105 201L82 176ZM144 168L120 186L135 201L158 176Z" fill="#fff9e9" stroke="#364546" strokeWidth="2" strokeLinejoin="round"/>
    <path d="M120 188V228M76 183L98 225M164 183L142 225" stroke="#354b49" strokeWidth="2"/>
    <path d="M157 202L161 210L166 198" fill="none" stroke="#e7faf0" strokeWidth="3.5" strokeLinecap="round"/>
  </>
}

function Hand() {
  return <g className="aw-hand" stroke="#303843" strokeWidth="2.5" strokeLinejoin="round">
    <path d="M180 184Q165 170 169 157Q173 153 182 165L180 141Q181 136 186 139L192 157L194 134Q197 130 201 134L202 157L208 138Q213 135 215 140L211 160L220 148Q226 147 226 153L211 181L202 191Z" fill="#f8f6ec"/>
    <path d="M183 165Q195 168 191 178" fill="none" strokeWidth="1.7"/>
    <path d="M160 219L178 178L209 190L202 214Q176 227 160 219Z" fill="#8ecab8"/>
    <path d="M175 187L205 199" strokeWidth="2"/>
  </g>
}

export const CompanionPortrait = memo(function CompanionPortrait({pose, robot, preview = false}: {pose: Pose; robot: boolean; preview?: boolean}) {
  const ref = useGaze(!preview)
  if (!robot) return <svg ref={ref} className="aw-portrait" viewBox="0 0 1122 1402" data-pose={pose} data-avatar="portrait" aria-hidden="true">
    <MangaPortrait pose={pose}/>
  </svg>
  return <svg ref={ref} className="aw-portrait" viewBox="0 0 240 236" data-pose={pose} data-avatar="robot" aria-hidden="true">
    <ellipse cx="120" cy="134" rx="96" ry="96" fill="var(--aui-accent)" opacity=".09"/>
    <Jacket/>
    <g className="aw-head"><Robot pose={pose}/></g>
    {pose === 'wave' && <Hand/>}
  </svg>
})

// The portrait is drawn on a 1122 x 1402 canvas. The whites of both eyes
// form a single aperture. Only the irises move, clipped under the lashes.
function Irises() {
  const aperture = useId()
  return <>
    <defs>
      <clipPath id={aperture}>
        <path d="M373 489Q416 469 477 488C437 495 397 515 373 489Z
          M590 461C611 442 666 428 695 429C679 466 637 456 590 469Z"/>
      </clipPath>
    </defs>
    <g clipPath={'url(#' + aperture + ')'}>
      <rect x="360" y="412" width="350" height="110" fill="#fcfcfc"/>
      <g className="aw-iris">
        {['translate(434 474)', 'translate(641 435)'].map(position =>
          <g transform={position} key={position}>
            <ellipse rx="26" ry="26" fill="#242424" stroke="#111" strokeWidth="2"/>
            <path d="M-24 1Q0 12 24 -3C19 29 -15 33 -24 1" fill="#777"/>
            <path d="M-16 17Q-2 7 18 11Q6 32 -16 17" fill="#aaa"/>
            <ellipse cx="2" cy="3" rx="7.5" ry="10" fill="#080808"/>
            <circle cx="6" cy="1" r="3.3" fill="#fff"/>
            <circle cx="-7" cy="20" r="2.1" fill="#fff"/>
          </g>)}
      </g>
    </g>
  </>
}

function ClosedEyes() {
  return <g className="aw-lids">
    <path fill="#fdfdfd" d="M365 486L390 461Q430 462 479 472L485 493L472 515L398 523L370 510Z
      M569 457Q610 419 699 402L710 436L686 469L604 475L575 484Z"/>
    <path fill="#0c0c0c" d="M353 480Q393 511 479 487Q401 519 369 496L357 500L365 492L349 491L361 487Z
      M580 466Q665 472 713 427L704 440L714 438L698 450L704 452L685 456Q636 478 580 466Z"/>
    <path fill="none" stroke="#292929" strokeWidth="2" d="M382 501L375 508M391 503L387 511M679 455L688 461M666 460L672 467"/>
  </g>
}

function MangaPortrait({pose}: {pose: Pose}) {
  return <>
    <g className="aw-rest">
      <image href="./assets/awei.png" width="1122" height="1402"/>
      <Irises/>
      <ClosedEyes/>
      {pose === 'talking' && <g className="aw-speech">
        <path fill="#252525" d="M517 659C540 666 594 651 640 636Q588 704 517 659Z"/>
        <path fill="#fdfdfd" d="M534 663Q581 658 623 645Q589 667 534 663Z"/>
        <path fill="#999" d="M557 673Q577 661 604 666Q583 678 557 673Z"/>
      </g>}
    </g>
    <image className="aw-hello" href="./assets/awei-hello.png" width="1122" height="1402"/>
  </>
}
