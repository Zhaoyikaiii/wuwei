import type {ReactNode} from 'react'

export function PropRow({label, children, actions}: {label: string; children: ReactNode; actions?: ReactNode}) {
  return <div className="prop-row">
    <style href="wuwei-prop-row" precedence="default">{styles}</style>
    <span title={label}>{label}</span>
    <div className="prop-value">{children}</div>
    {actions}
  </div>
}

const styles = `
.prop-row {
  display: grid;
  grid-template-columns: min(112px, 30%) minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  min-height: 32px;
  font-size: var(--aui-text-sm);
}
.prop-row > span {
  font: var(--aui-text-xs) var(--font-mono);
  color: var(--aui-nav);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prop-value { min-width: 0; overflow-wrap: anywhere; }
.prop-value > code { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prop-value :is(input:not([type=checkbox]),select) {
  width: 100%; height: 28px; padding: 0 5px;
  border: 0; background: transparent; color: inherit; font-size: var(--aui-text-sm);
}
.prop-value :is(input,select):is(:hover,:focus-visible) { background: var(--aui-row-hover); }
`
