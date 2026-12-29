import type {ComponentPropsWithRef} from 'react'

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: 'ghost' | 'subtle' | 'accent'
  compact?: boolean
  pending?: boolean
}

export function Button({variant = 'ghost', compact, pending, type = 'button', className, children, onClick, ...props}: ButtonProps) {
  return <>
    <style href="wuwei-button" precedence="default">{css}</style>
    <button {...props} type={type} className={['ui-btn', className].filter(Boolean).join(' ')}
      data-variant={variant} data-compact={compact} aria-busy={pending || undefined} aria-disabled={pending || props['aria-disabled']}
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  max-width: 100%;
  height: 30px;
  padding-inline: 12px;
  font: 500 var(--aui-text-sm)/1 var(--aui-font);
  font-variant-numeric: tabular-nums;
  border-radius: var(--aui-radius);
  white-space: nowrap;
  color: var(--ui-mc-ink-secondary);
  transition: background-color 150ms var(--ui-mc-ease-std), color 150ms var(--ui-mc-ease-std), border-color 150ms var(--ui-mc-ease-std), box-shadow 150ms var(--ui-mc-ease-std);
}
.ui-btn:enabled:hover { color: var(--aui-ink); background: var(--ui-mc-sunken); }
.ui-btn[data-compact=true] { height: 26px; padding-inline: 9px; font-size: var(--aui-text-xs); }
.ui-btn[data-variant=subtle] {
  background: var(--aui-panel);
  color: var(--aui-ink);
  border: 1px solid var(--ui-mc-line);
  box-shadow: var(--ui-mc-card-shadow);
}
.ui-btn[data-variant=subtle]:enabled:hover {
  background: var(--ui-mc-canvas);
  border-color: var(--ui-mc-line-strong);
}
.ui-btn[data-variant=accent] {
  background: var(--aui-primary);
  color: var(--aui-on-primary);
  box-shadow: var(--aui-shadow-specular);
}
.ui-btn[data-variant=accent]:enabled:hover {
  background: var(--ui-mc-primary-hover);
  color: var(--aui-on-primary);
}
.ui-btn:enabled:active { opacity: .82; }
.ui-btn:is(:disabled, [aria-disabled=true]) { cursor: default; opacity: .45; }
.ui-btn[aria-busy=true] { cursor: progress; }
`
