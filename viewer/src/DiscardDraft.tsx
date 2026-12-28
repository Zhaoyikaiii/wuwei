import {useRef, useState} from 'react'
import {tr} from './i18n'

export function DiscardDraft({disabled, discard}: {disabled: boolean; discard: () => void}) {
  const [review, setReview] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = () => {
    setReview(false)
    trigger.current?.focus()
  }
  return <span className="project-inline" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setReview(false)
  }} onKeyDown={e => {
    if (review && e.key === 'Escape') {
      e.stopPropagation()
      cancel()
    }
  }}>
    <button type="button" className="text-button" ref={trigger} disabled={disabled}
      aria-expanded={review} onClick={() => setReview(!review)}>{tr('放弃草稿')}</button>
    {review && <>
      <button type="button" className="text-button" disabled={disabled} onClick={cancel}>{tr('取消')}</button>
      <button type="button" className="text-button" disabled={disabled}
        onClick={() => {setReview(false); discard()}}>{tr('确认放弃')}</button>
    </>}
  </span>
}
