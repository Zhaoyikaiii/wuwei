import {IconButton} from '../ui'
import {Icon} from '../Icon'
import {tr} from '../i18n.ts'
import type {WorkspaceMode} from '../store'

interface NavSidebarProps {
  mode: WorkspaceMode
  onSelectMode: (mode: WorkspaceMode) => void
  collapsed: boolean
  onToggleCollapse: () => void
  vaultLabel: string
  hasVault: boolean
  onOpenSearch: () => void
  onOpenVaultSettings: () => void
  onMobile?: () => void
  onToggleTheme: () => void
  isDark: boolean
  indexIssue: boolean
  connection?: string
  onOpenMcp: () => void
}

export function NavSidebar({
  mode, onSelectMode, collapsed, onToggleCollapse, vaultLabel, hasVault, onOpenSearch,
  onOpenVaultSettings, onMobile, onToggleTheme, isDark, indexIssue, connection, onOpenMcp,
}: NavSidebarProps) {
  const items: [WorkspaceMode, string][] = [
    ['command', 'Personal Bot'], ['canvas', tr('无限画布')], ['agents', tr('Agent 收件箱')],
    ['projects', tr('项目与任务')], ['workflows', tr('工作流')], ['knowledge', tr('知识库')],
  ]
  return <aside className="nav-sidebar" data-collapsed={collapsed} aria-label={tr('主导航')}>
    <div className="nav-brand-row">
      <IconButton size="sm" label={collapsed ? tr('展开导航栏') : tr('收起导航栏')}
        onClick={onToggleCollapse} icon={<Icon name="panelLeft" />} />
      {!collapsed && <button type="button" className="nav-brand-btn" onClick={onOpenVaultSettings}
        title={hasVault ? tr('当前知识库：{0}', vaultLabel) : 'Wuwei'}>{vaultLabel || 'Wuwei'}</button>}
    </div>
    {!collapsed && <>
      {hasVault && <>
        <button type="button" className="nav-search-btn" onClick={onOpenSearch}>{tr('搜索与命令')}</button>
        <nav className="nav-section" aria-label={tr('工作区视图')}>
          {items.map(([id, label]) => <button type="button" key={id} className="nav-item"
            aria-current={mode === id ? 'page' : undefined} onClick={() => onSelectMode(id)}>{label}</button>)}
        </nav>
      </>}
      <div className="nav-footer">
        {onMobile && <button type="button" className="nav-item mobile-return" onClick={onMobile}>{tr('手机视图')}</button>}
        <div className="nav-footer-row">
          <button type="button" className="nav-item settings-launch" aria-label={tr('设置')}
            aria-current={mode === 'settings' ? 'page' : undefined} onClick={() => onSelectMode('settings')}>
            {tr('设置')}{indexIssue && <small>{tr('异常')}</small>}
          </button>
          <IconButton size="sm" label={isDark ? tr('切换浅色主题') : tr('切换深色主题')}
            onClick={onToggleTheme} icon={<Icon name={isDark ? 'sun' : 'moon'} />} />
        </div>
        {hasVault && connection && <button type="button" className="nav-connection" title={connection}
          onClick={onOpenMcp}>{connection}</button>}
      </div>
    </>}
  </aside>
}
