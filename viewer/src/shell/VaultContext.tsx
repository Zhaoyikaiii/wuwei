import {Icon} from '../Icon'
import {tr} from '../i18n'
import {IconButton} from '../ui'
import type {SchemaView} from '../vault'

type Props = {
  views: SchemaView[]
  onBoard: (view: SchemaView) => void
  onEdit: (view: SchemaView) => void
}

export function VaultHeading({name, onManage}: {name: string; onManage: () => void}) {
  return <>
    <style href="wuwei-vault-heading" precedence="default">{headingStyles}</style>
    <button type="button" className="vc-heading" onClick={onManage} title={tr('管理「{0}」', name)}>
      <span>{name}</span>
      <Icon name="right"/>
    </button>
  </>
}

export function VaultViews({views, onBoard, onEdit}: Props) {
  if (!views.length) return null
  return <section className="vc-views">
    <style href="wuwei-vault-views" precedence="default">{viewStyles}</style>
    <h2>{tr('快捷视图')}</h2>
    {views.map(view => <div key={view.name} className="vc-row">
      <button type="button" onClick={() => onEdit(view)}>{view.name}</button>
      {view.layout === 'kanban' && <IconButton className="row-actions" size="sm" label={tr('打开看板')}
        onClick={() => onBoard(view)} icon={<Icon name="kanban"/>}/>}
    </div>)}
  </section>
}

const headingStyles = `
.vc-heading {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  width: 100%;
  padding-inline: 10px;
  color: var(--aui-ink);
  font: 600 var(--aui-text-section)/1.4 var(--aui-font);
  border-radius: var(--aui-radius);
}
.vc-heading span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.vc-heading .icon { width: 14px; height: 14px; color: var(--aui-muted); flex: none; }
`

const viewStyles = `
.vc-views { min-height: 0; overflow: auto; }
.vc-views h2 {
  font: 500 var(--aui-text-sm)/22px var(--aui-font);
  color: var(--aui-muted);
  margin: 0 10px 6px;
}
.vc-row {
  display: flex;
  gap: 6px;
  align-items: center;
  min-height: 36px;
  padding-right: 4px;
  border-radius: var(--aui-radius);
  color: var(--aui-nav);
}
.vc-row + .vc-row { margin-top: var(--aui-row-gap); }
.vc-row > button:first-child {
  text-align: left;
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 6px 10px;
  overflow-wrap: anywhere;
}
.vc-row > button:first-child:hover { background: transparent; }
.vc-row:is(:hover, :focus-within) { color: var(--aui-ink); background: var(--aui-row-hover); }
`
