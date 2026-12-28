import {useId, useRef, type ComponentPropsWithoutRef, type ReactNode} from 'react'

export type TextFieldProps = Omit<ComponentPropsWithoutRef<'input'>, 'size' | 'value' | 'defaultValue' | 'onChange' | 'prefix'> & {
  value: string
  onEdit: (text: string) => void
  leading?: ReactNode
  clearLabel?: string
  error?: string
}

export function TextField({value, onEdit, leading, clearLabel, error, onKeyDown, ...input}: TextFieldProps) {
  const ref = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const canClear = clearLabel && value && !input.disabled && !input.readOnly
  function clear() {
    onEdit('')
    ref.current?.focus({preventScroll: true})
  }
  return <>
    <style href="wuwei-field" precedence="default">{css}</style>
    <div className="ui-field">
      <div className="ui-field-row">
        {leading && <span aria-hidden="true">{leading}</span>}
        <input {...input} ref={ref} value={value} aria-label={input['aria-label'] ?? input.placeholder}
          aria-invalid={error ? true : input['aria-invalid']}
          aria-describedby={[input['aria-describedby'], error && errorId].filter(Boolean).join(' ') || undefined}
          onChange={event => onEdit(event.currentTarget.value)}
          onKeyDown={event => {
            onKeyDown?.(event)
            if (!event.defaultPrevented && event.key === 'Escape' && canClear && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              clear()
            }
          }} />
        {canClear && <button type="button" aria-label={clearLabel} onClick={clear}>×</button>}
      </div>
      <div id={errorId} className="ui-field-error" aria-live="polite">{error}</div>
    </div>
  </>
}

const css = `
.ui-field {
  --ui-field-edge: var(--aui-border-strong);
  container: ui-field / inline-size;
  width: 100%; min-width: 0;
  font: 400 13px/1.45 var(--aui-font);
}
.ui-field-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding-inline: 10px 4px;
  color: var(--aui-secondary);
  background: var(--aui-surface);
  border: 1px solid var(--ui-field-edge);
  border-radius: var(--aui-radius);
  transition: border-color 120ms var(--aui-ease);
}
.ui-field-row:focus-within { border-color: var(--aui-focus); }
.ui-field-row:has([aria-invalid=true]) { border-color: var(--aui-danger); }
.ui-field-row:has(input:disabled) { opacity: 0.55; }
.ui-field-row input {
  flex: 1; width: 0; min-width: 0; padding: 0; border: 0; background: transparent;
  font: inherit; color: var(--aui-ink); font-variant-numeric: tabular-nums;
}
.ui-field-row input:focus-visible { outline: none; }
.ui-field-row input::placeholder { color: var(--aui-placeholder); }
.ui-field-row input::-webkit-search-cancel-button { display: none; }
.ui-field-row button {
  border-radius: var(--aui-radius-sm);
  width: 24px; height: 24px; font-size: 16px; color: var(--aui-secondary);
}
.ui-field-row button:hover { background: var(--aui-hover); }
.ui-field-row button:focus-visible { outline: 2px solid var(--aui-focus); }
.ui-field-error:not(:empty) { margin-top: 4px; color: var(--aui-danger); overflow-wrap: anywhere; }
@container ui-field (max-width: 220px) {
  .ui-field-row { padding-inline-start: 6px; gap: 4px; }
}
@media (pointer: coarse) {
  .ui-field-row { min-height: 40px; font-size: 16px; }
  .ui-field-row button { width: 32px; height: 32px; }
}
`
