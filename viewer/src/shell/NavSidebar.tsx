import {IconButton} from '../ui'
import {Icon} from '../Icon'
import {tr} from '../i18n.ts'
import {shortcutKeys} from '../shortcuts'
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
  branch?: string
  connection: string
  connectionDetails: string
  onOpenMcp: () => void
}

export function NavSidebar({
  mode, onSelectMode, collapsed, onToggleCollapse, vaultLabel, hasVault, onOpenSearch,
  onOpenVaultSettings, onMobile, onToggleTheme, isDark, indexIssue, branch, connection, connectionDetails, onOpenMcp,
}: NavSidebarProps) {
  const items: [WorkspaceMode, string, string][] = [
    ['projects', tr('项目与任务'), tr('任务')], ['workspace', tr('工作区'), tr('工作区')],
    ['knowledge', tr('知识库'), tr('知识库')], ['command', 'Personal Bot', 'Bot'],
    ['workflows', tr('工作流'), tr('工作流')],
  ]
  const current = mode === 'agents' ? 'projects' : mode === 'canvas' ? 'workspace' : mode
  const back = !hasVault && mode === 'settings'
  const toggleLabel = collapsed ? tr('展开导航栏') : tr('收起导航栏')
  const search = tr('搜索与命令')
  const connectionLabel = [branch, connection].filter(Boolean).join(' · ')
  return <aside className="nav-sidebar" data-collapsed={collapsed} aria-label={tr('主导航')}>
    {hasVault && <div className="nav-brand-row">
      <button type="button" className="nav-monogram" aria-label={toggleLabel} title={toggleLabel}
        aria-expanded={!collapsed} onClick={onToggleCollapse}>W</button>
      {!collapsed && <button type="button" className="nav-brand-btn" onClick={onOpenVaultSettings}
        title={tr('当前知识库：{0}', vaultLabel)}>{vaultLabel}</button>}
    </div>}
    {(hasVault || back) && <button type="button" className="nav-search-btn" onClick={onOpenSearch}
      aria-label={search} title={search + ' · ' + shortcutKeys().command + 'K'}>
      {collapsed ? <Icon name="search" /> : <>{tr('搜索')} <kbd>{shortcutKeys().command}K</kbd></>}
    </button>}
    {hasVault && <nav className="nav-section" aria-label={tr('工作区视图')} onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
      const index = buttons.findIndex(button => button === event.target)
      const next = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1}
      const target = next[event.key as keyof typeof next]
      if (target === undefined) return
      event.preventDefault()
      buttons[(target + buttons.length) % buttons.length].focus()
    }}>
      {items.map(([id, label, brief]) => <button type="button" key={id} className="nav-item"
        aria-label={label} title={collapsed ? label : undefined}
        aria-current={current === id ? 'page' : undefined} onClick={() => onSelectMode(id)}>{collapsed ? brief : label}</button>)}
    </nav>}
    <div className="nav-footer">
      {hasVault && onMobile && <button type="button" className="nav-item mobile-return" onClick={onMobile}>{tr('手机视图')}</button>}
      <div className="nav-footer-row">
        <button type="button" className="nav-item settings-launch"
          aria-current={!back && mode === 'settings' ? 'page' : undefined}
          onClick={() => onSelectMode(back ? 'command' : 'settings')}>
          {back ? tr('返回') : tr('设置')}{!back && hasVault && indexIssue && <small>{tr('异常')}</small>}
        </button>
        <IconButton label={isDark ? tr('切换浅色主题') : tr('切换深色主题')}
          onClick={onToggleTheme} icon={<Icon name={isDark ? 'sun' : 'moon'} />} />
      </div>
      {hasVault && connectionLabel && <button type="button" className="nav-connection ui-meta" aria-label={connectionLabel}
        title={[branch, connectionDetails].filter(Boolean).join(' · ')} aria-description={connectionDetails} onClick={onOpenMcp}>
        {branch && <span>{branch}</span>}{!collapsed && branch && connection && ' · '}{connection}
      </button>}
    </div>
  </aside>
}
