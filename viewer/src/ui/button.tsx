import type {ComponentPropsWithRef} from 'react'

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  appearance?: 'solid' | 'outline' | 'quiet'
  pending?: boolean
}

export function Button({appearance = 'outline', pending, type = 'button', className, children, onClick, ...props}: ButtonProps) {
  return <>
    <style href="wuwei-button" precedence="default">{css}</style>
    <button {...props} type={type} className={['ui-btn', className].filter(Boolean).join(' ')}
      data-appearance={appearance} aria-busy={pending || undefined} aria-disabled={pending || props['aria-disabled']}
      onClick={event => {
        if (pending || props['aria-disabled'] === true || props['aria-disabled'] === 'true') {
          event.preventDefault()
          event.stopPropagation()
        } else onClick?.(event)
      }}>
      {children}
    </button>
  </>
}

const css = `
.ui-btn {
  --ui-btn-bg: transparent;
  --ui-btn-ink: var(--aui-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-inline-size: 32px;
  max-inline-size: 100%;
  min-block-size: 36px;
  padding: 4px 10px;
  font: 500 13px/1.35 var(--aui-font);
  font-variant-numeric: tabular-nums;
  border: 0;
  border-radius: var(--aui-radius);
  color: var(--ui-btn-ink);
  background: var(--ui-btn-bg);
  overflow-wrap: anywhere;
  transition: background-color 120ms var(--aui-ease), opacity 120ms var(--aui-ease);
}
.ui-btn[data-appearance=solid] {
  --ui-btn-bg: var(--aui-selected);
  box-shadow: var(--aui-shadow-specular);
}
.ui-btn[data-appearance=quiet] { --ui-btn-ink: var(--aui-muted); }
.ui-btn > svg { flex: none; width: 15px; height: 15px; }
.ui-btn:where(:enabled):not([aria-disabled=true]):hover {
  background: var(--aui-subtle);
  color: var(--aui-ink);
}
.ui-btn:enabled:active { opacity: 0.76; }
.ui-btn[data-appearance=solid]:enabled:hover { background: var(--aui-border-strong); }
.ui-btn:focus-visible { outline: 2px solid var(--aui-focus); outline-offset: 1px; }
.ui-btn:is(:disabled, [aria-disabled=true]) { cursor: default; opacity: 0.5; }
.ui-btn[aria-busy=true] { cursor: progress; }
@container (max-width: 360px) {
  .ui-btn { gap: 4px; padding-inline: 7px; font-size: 12.5px; }
}
@media (pointer: coarse) { .ui-btn { min-block-size: 40px; } }
`
