import {useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type Ref} from 'react'
import {useChatImages, type ImageEdit} from '../ChatImages'
import {Icon} from '../Icon'
import {tr} from '../i18n'
import {DropdownMenu, type MenuAction} from './dropdown-menu'

export function TerminalKeys({locked, blocked, send, camera, turn, extra = []}: {
  camera?: ReturnType<typeof useChatImages>['camera']
  turn?: MenuAction
  extra?: readonly MenuAction[]
  locked: boolean
  blocked: boolean
  send: (key: 'enter' | 'esc' | 'ctrl+c') => void
}) {
  const secondary = [...(camera ? [camera] : []), ...extra, ...(turn ? [turn] : [])]
    .map((item, i) => (i === 0 ? {...item, divider: true} : item))
  return <DropdownMenu label={tr('添加')} button={{children: <Icon name="plus" />, disabled: locked}} actions={[
    {label: 'Enter', meta: '⏎', disabled: blocked, run: () => send('enter')},
    {label: 'Esc', meta: '⎋', disabled: blocked, run: () => send('esc')},
    {label: 'Ctrl+C', meta: '^C', disabled: locked, run: () => send('ctrl+c')},
    ...secondary,
  ]} />
}

export type ComposerToolbar = (button?: ReactNode, action?: MenuAction) => ReactNode

export type ComposerProps = {
  ref?: Ref<HTMLTextAreaElement>
  className?: string
  'aria-label': string
  placeholder?: string
  value: string
  sendLabel: string
  onEdit: (text: string) => void
  onSend: (text: string) => void
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  images?: string[]
  onImages?: ImageEdit
  tools?: ReactNode | ((camera: ReturnType<typeof useChatImages>['camera'], turn?: MenuAction) => ReactNode)
  turnControl?: (toolbar: ComposerToolbar) => ReactNode
  pending?: boolean
  disabled?: boolean
  blocked?: boolean
  sendOnEnter?: boolean
}

export function Composer({ref, className, 'aria-label': label, placeholder, value, onEdit, onSend, onKeyDown,
  images, onImages, tools, turnControl, pending, disabled, blocked, sendLabel, sendOnEnter = true}: ComposerProps) {
  const field = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(ref, () => field.current!, [])
  const photos = useChatImages(images, onImages, pending || disabled)
  const hasDraft = !!value.trim() || !!images?.length || photos.loading
  const locked = disabled || pending || blocked || photos.loading || !hasDraft

  useLayoutEffect(() => {
    const input = field.current!
    function fit() {
      input.style.height = 'auto'
      input.style.height = input.scrollHeight + 'px'
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(input)
    return () => observer.disconnect()
  }, [value])

  // Enter only submits a real draft. An interrupt always requires an explicit click.
  const toolbar: ComposerToolbar = (button, action) => {
    const showTurn = button && !hasDraft && !pending
    return <>
      {typeof tools === 'function' ? tools(photos.camera, showTurn ? undefined : action) : tools}
      {photos.button}
      {showTurn ? button : <button className="ui-compose-send" type="submit" aria-label={sendLabel} title={sendLabel} disabled={locked}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6"><path d="M3 7.5 8 2.5l5 5M8 3v10.5" /></svg>
      </button>}
    </>
  }

  return <>
    <style href="wuwei-composer" precedence="default">{css}</style>
    <form {...photos.events} className={['ui-compose', className].filter(Boolean).join(' ')} aria-busy={pending}
      onSubmit={event => {
        event.preventDefault()
        if (!locked) onSend(value)
      }}>
      <div className="ui-compose-body">
        {photos.strip}
        <textarea ref={field} rows={1} disabled={disabled} readOnly={pending} value={value}
          placeholder={placeholder} aria-label={label} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onChange={event => onEdit(event.currentTarget.value)}
          onKeyDown={event => {
            onKeyDown?.(event)
            if (event.defaultPrevented) return
            if (!sendOnEnter || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            if (!locked && !event.repeat) event.currentTarget.form?.requestSubmit()
          }} />
        <footer>
          {turnControl ? turnControl(toolbar) : toolbar()}
        </footer>
      </div>
    </form>
  </>
}

const css = `
.ui-compose {
  --ui-compose-edge: var(--aui-border);
  container: ui-compose / inline-size;
  min-width: 0;
  background: var(--aui-compose);
  border: 1px solid var(--ui-compose-edge);
  box-shadow: var(--aui-shadow-specular), var(--aui-shadow-paper);
  border-radius: var(--aui-radius-lg);
  color: var(--aui-ink);
  transition: border-color 120ms var(--aui-ease);
}
.ui-compose:focus-within { border-color: var(--aui-muted); }
.ui-compose-body, .ui-compose-body footer { display: flex; gap: var(--aui-row-gap); }
.ui-compose-body { flex-direction: column; padding: 16px var(--aui-inset); }
.ui-compose-body textarea {
  min-width: 0; width: 100%; min-height: 24px; max-height: min(120px, 24dvh);
  resize: none; padding: 0; background: transparent; color: inherit;
  font: 400 var(--aui-text-base)/24px var(--aui-font); border: 0; border-radius: var(--aui-radius);
}
.ui-compose-body textarea:focus-visible { outline: none; }
.ui-compose-body footer { align-items: center; min-width: 0; color: var(--aui-muted); }
.ui-compose-body footer > button { display: inline-grid; place-items: center; min-width: 40px; min-height: 40px; border-radius: var(--aui-radius); font-size: var(--aui-text-title); }
.ui-compose-body footer > button .icon { width: 18px; height: 18px; }
.ui-compose-body .ui-compose-send {

  display: grid; place-items: center;
  flex: none; width: 32px; height: 32px; padding: 0; margin-inline-start: auto;
  background: var(--aui-row-hover); color: var(--aui-ink);
  border-radius: var(--aui-radius);
}
.ui-compose-body .ui-compose-send:enabled:hover { opacity: 0.85; }
.ui-compose-body button:focus-visible { outline: 2px solid var(--aui-muted); outline-offset: 1px; }
@container ui-compose (max-width: 320px) {
  .ui-compose-body footer { flex-wrap: wrap; }
}
@media (pointer: coarse) {
  .ui-compose-body textarea { font-size: var(--aui-text-base); min-height: 40px; }
  .ui-compose-body footer > button { min-width: 40px; min-height: 40px; }
  .ui-compose-body .ui-compose-send { width: 40px; height: 40px; }
}
`
