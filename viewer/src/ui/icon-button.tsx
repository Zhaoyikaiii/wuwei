import {Button} from './button'
import type {ComponentPropsWithRef, ReactNode} from 'react'

export type IconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  icon: ReactNode
  label: string
  size?: 'sm' | 'md'
  pressed?: boolean
}

export function IconButton({icon, label, size = 'md', pressed, title, className, type = 'button', ...props}: IconButtonProps) {
  return <>
    <style href="wuwei-icon-button" precedence="default">{css}</style>
    <Button compact={size === 'sm'} {...props} type={type} className={['ui-icbc', className].filter(Boolean).join(' ')}
      data-size={size} aria-label={label} title={title ?? label} aria-pressed={pressed}>
      <span aria-hidden="true">{icon}</span>
    </Button>
  </>
}

const css = `
.ui-btn.ui-icbc {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  padding: 0;
  border: none;
  border-radius: var(--aui-radius);
  background: transparent;
  color: var(--aui-muted);
}
.ui-icbc[data-size=sm] { width: 28px; }
.ui-icbc span, .ui-icbc :is(svg, img) { display: block; width: 14px; height: 14px; }
.ui-icbc:enabled:is(:hover, :focus-visible, [aria-pressed=true]) {
  background: var(--aui-row-hover);
  color: var(--aui-ink);
}

`
