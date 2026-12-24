import {useEffect, useState, type RefObject} from 'react'

// 画布平移只改变 transform，ResizeObserver 无法识别屏幕外的卡片。
// 提前一个小边距唤醒正文和终端，避免在每一帧读取所有卡片的位置。
export function useNearCanvas(ref: RefObject<HTMLElement | null>, enabled = true) {
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const el = ref.current!
    const observer = new IntersectionObserver(entries => {
      setNear(entries[entries.length - 1].isIntersecting)
    }, {root: el.closest('.global-plot'), rootMargin: '160px'})
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, enabled])
  return enabled && near
}
