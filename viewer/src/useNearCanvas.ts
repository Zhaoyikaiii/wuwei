import {useEffect, useState, type RefObject} from 'react'

type Listener = (near: boolean) => void
const pools = new Map<Element | null, ReturnType<typeof createPool>>()

// 快速平移可能让一整列 PDF、笔记或终端同时进入预加载范围。分帧唤醒，离开时取消排队。
function createPool(root: Element | null) {
  const pending = new Set<Element>(), deferred = new Set<Element>()
  const listeners = new Map<Element, {notify: Listener; queue: Set<Element>}>()
  const plane = root?.querySelector<HTMLElement>('.walk-plane')
  let transform: string | undefined, changedAt = 0
  let frame: number | undefined
  const wake = (queue: Set<Element>, budget: number) => {
    for (const el of queue) {
      queue.delete(el)
      listeners.get(el)!.notify(true)
      if (--budget === 0) break
    }
  }
  const flush = (painting = false) => {
    frame = undefined
    const moving = plane?.hasAttribute('data-camera-moving')
    // 按住鼠标但已经停稳时也能阅读。只读取内联变换，不触发浏览器布局。
    if (transform !== plane?.style.transform) { transform = plane?.style.transform; changedAt = performance.now() }
    // 移动时只按普通卡片数量分批，无需逐帧扫描正在等待的阅读器和终端。
    wake(pending, moving ? Math.ceil(pending.size / 3) : Infinity)
    const start = deferred.size > 0 && !painting && (!moving || performance.now() - changedAt >= 100)
    if (start) wake(deferred, 1)
    // 挂载后留一帧给首绘，期间普通笔记仍可继续显示。
    if (pending.size || deferred.size) frame = requestAnimationFrame(() => flush(start))
  }
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      const listener = listeners.get(target)
      if (!listener) continue
      if (isIntersecting) listener.queue.add(target)
      else { listener.queue.delete(target); listener.notify(false) }
    }
    if (frame === undefined && (pending.size || deferred.size)) flush()
  }, {root, rootMargin: '160px'})
  return (el: HTMLElement, notify: Listener, waitForRest: boolean) => {
    const queue = waitForRest ? deferred : pending
    listeners.set(el, {notify, queue})
    observer.observe(el)
    return () => {
      listeners.delete(el)
      queue.delete(el)
      observer.unobserve(el)
      if (!listeners.size) {
        if (frame !== undefined) cancelAnimationFrame(frame)
        observer.disconnect()
        pools.delete(root)
      }
    }
  }
}

export function observeNearCanvas(el: HTMLElement, listener: Listener, waitForRest = false) {
  const root = el.closest('.global-plot')
  let observe = pools.get(root)
  if (!observe) {
    observe = createPool(root)
    pools.set(root, observe)
  }
  return observe(el, listener, waitForRest)
}

export function useNearCanvas(ref: RefObject<HTMLElement | null>, enabled = true, waitForRest = false) {
  const [near, setNear] = useState(false)
  useEffect(() => {
    return enabled ? observeNearCanvas(ref.current!, setNear, waitForRest) : undefined
  }, [ref, enabled, waitForRest])
  return enabled && near
}
