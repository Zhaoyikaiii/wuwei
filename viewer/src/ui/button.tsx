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
  height: 32px;
  padding-inline: 10px;
  font: 500 var(--aui-text-sm)/1.35 var(--aui-font);
  font-variant-numeric: tabular-nums;
  border-radius: var(--aui-radius);
  white-space: nowrap;
  color: var(--aui-ink);
}
.ui-btn[data-compact=true] { height: 28px; }
.ui-btn[data-variant=subtle] { border: 1px solid var(--aui-border-strong); }
.ui-btn[data-variant=accent] { background: var(--aui-primary); color: var(--aui-on-primary); box-shadow: var(--aui-shadow-specular); }
.ui-btn[data-variant=accent]:enabled:hover { opacity: .9; }
.ui-btn:enabled:active { opacity: .76; }
.ui-btn:is(:disabled, [aria-disabled=true]) { cursor: default; opacity: .5; }
.ui-btn[aria-busy=true] { cursor: progress; }
`
