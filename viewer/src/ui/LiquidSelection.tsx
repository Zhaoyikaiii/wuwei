import {useLayoutEffect, useRef} from 'react'

type Shape = {x: number; width: number; y: number; height: number}

// The two ends travel independently. A cubic curve bends the long sides
// inward during extension. No animated blur or filters on the text layer.
function contour({x, width, y, height}: Shape, pinch: number) {
  const r = Math.min(10 + pinch, height/2, width/2)
  const right = x + width, bottom = y + height, mid = x + width/2
  return [
    'M', x+r,y, 'C',mid,y,mid,y+pinch,right-r,y,
    'Q',right,y,right,y+r, 'V',bottom-r,'Q',right,bottom,right-r,bottom,
    'C',mid,bottom,mid,bottom-pinch,x+r,bottom,
    'Q',x,bottom,x,bottom-r,'V',y+r,'Q',x,y,x+r,y,'Z',
  ].join(' ')
}

export function LiquidSelection({active}: {active: string | boolean}) {
  const path = useRef<SVGPathElement>(null)
  const position = useRef<Shape | undefined>(undefined)
  useLayoutEffect(() => {
    const line = path.current!
    const rail = line.parentElement!.parentElement!
    const item = rail.querySelector<HTMLElement>(':scope > button:is([aria-current=page],[aria-pressed=true])')
    if (!item) return
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let frame = 0
    let destination: Shape | undefined
    const paint = (shape: Shape, pinch = 0) => {
      position.current = shape
      line.setAttribute('d', contour(shape, pinch))
    }
    const place = () => {
      const {offsetLeft:x, offsetTop:y, offsetWidth:width, offsetHeight:height} = item
      if (!width || !height) return
      if (destination && x === destination.x && width === destination.width && y === destination.y && height === destination.height) return
      const from = position.current
      const resize = !!destination
      destination = {x,y,width,height}
      cancelAnimationFrame(frame)
      if (!from || motion?.matches || resize || from.x === x) return paint(destination)
      const start = performance.now()
      const dx = x-from.x
      const tick = (now: number) => {
        const t = Math.max(0,(now-start)/360)
        if (t >= 1 || motion?.matches) return paint({x,y,width,height})
        const phase = Math.sin(Math.PI*t)
        const travel = 1 - Math.exp(-6.2*t)*(Math.cos(6.6*t)+.94*Math.sin(6.6*t))
        const stretch = Math.min(width*.38,Math.abs(dx)*.34)*phase*phase
        paint({x:from.x+dx*travel-stretch/2, y, width:from.width+(width-from.width)*travel+stretch,height}, Math.min(height*.36, stretch*.5))
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(rail)
    observer.observe(item)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [active])
  return <svg className="liquid-selection" aria-hidden="true"><path ref={path}/></svg>
}
