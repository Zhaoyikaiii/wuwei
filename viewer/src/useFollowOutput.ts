import {useLayoutEffect, useRef, useState} from 'react'

// Follow streaming output until the reader scrolls up. Observe both the log
// and its contents so wrapping, image loads and the keyboard resize it safely.
export function useFollowOutput() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [pinned, setPinned] = useState(true)
  const following = useRef(true)

  useLayoutEffect(() => {
    if (!viewport) return
    function measure() {
      if (!viewport) return
      following.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 32
      setPinned(following.current)
    }
    function follow() {
      if (viewport && following.current) viewport.scrollTop = viewport.scrollHeight
    }
    following.current = true
    setPinned(true)
    follow()
    viewport.addEventListener('scroll', measure)
    const observer = new ResizeObserver(follow)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    return () => {
      viewport.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [viewport])

  function jump() {
    following.current = true
    setPinned(true)
    if (viewport) viewport.scrollTop = viewport.scrollHeight
  }
  return {setViewport, pinned, jump}
}
