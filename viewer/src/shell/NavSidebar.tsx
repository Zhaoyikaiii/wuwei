import {Avatar, IconButton, Kbd, Tooltip} from '../ui'
import {Icon} from '../Icon'
import {tr} from '../i18n.ts'
import {formatCombo, type LeaderKey} from '../commands'
import type {WorkspaceMode} from '../store'

export interface NavCounts {
  attention: number
  running: number
  tasks: number
  canvasCards: number
  workflowsRunning: boolean
  indexIssue: boolean
  indexBusy: boolean
}

export interface NavSystemMeta {
  mcpTone?: string
  mcpLabel?: string
  mcpTooltip?: string
  onOpenMcp?: () => void
  gitBranch?: string
  gitDirty?: number
  gitAhead?: number
  gitBehind?: number
  gitBusy?: boolean
  gitError?: boolean
  onOpenGit?: () => void
  onOpenGitDiff?: () => void
}

export interface NavSidebarProps {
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
  paletteCombo?: string
  leaderKey: LeaderKey
  counts: NavCounts
  system?: NavSystemMeta
}

interface NavDef {
  id: WorkspaceMode
  label: string
  icon: string
  badge?: number
  badgeTone?: 'info' | 'warning' | 'neutral'
  live?: boolean
}

export function NavSidebar({
  mode,
  onSelectMode,
  collapsed,
  onToggleCollapse,
  vaultLabel,
  hasVault,
  onOpenSearch,
  onOpenVaultSettings,
  onMobile,
  onToggleTheme,
  isDark,
  paletteCombo,
  leaderKey,
  counts,
  system,
}: NavSidebarProps) {
  const primaryItems: NavDef[] = [
    {
      id: 'command',
      label: 'Personal Bot',
      icon: 'message',
    },
    {
      id: 'canvas',
      label: tr('无限画布'),
      icon: 'network',
      badge: counts.canvasCards > 0 ? counts.canvasCards : undefined,
      badgeTone: 'neutral',
    },
    {
      id: 'agents',
      label: tr('Agent 收件箱'),
      icon: 'terminal',
      badge: counts.attention > 0 ? counts.attention : counts.running > 0 ? counts.running : undefined,
      badgeTone: counts.attention > 0 ? 'warning' : 'info',
      live: counts.running > 0,
    },
    {
      id: 'projects',
      label: tr('项目与任务'),
      icon: 'kanban',
      badge: counts.tasks > 0 ? counts.tasks : undefined,
      badgeTone: 'warning',
    },
    {
      id: 'workflows',
      label: tr('工作流'),
      icon: 'workflow',
      live: counts.workflowsRunning,
      badgeTone: 'info',
    },
    {
      id: 'knowledge',
      label: tr('知识库'),
      icon: 'layers',
    },
  ]

  const shortcutLabel = paletteCombo ? formatCombo(paletteCombo, leaderKey) : '⌘K'


  return (
    <aside className="nav-sidebar" data-collapsed={collapsed} aria-label={tr('主导航')}>
      <div className="nav-brand-row">
        <Tooltip content={hasVault ? vaultLabel : 'Wuwei'} side="right" disabled={!collapsed}>
          <button
            type="button"
            className="nav-brand-btn"
            onClick={onOpenVaultSettings}
            title={hasVault ? tr('当前知识库：{0}', vaultLabel) : 'Wuwei'}
          >
            <Avatar shape="square" size={24} name={vaultLabel || 'Wuwei'} />
            {!collapsed && <span className="nav-brand-name">{vaultLabel || 'Wuwei'}</span>}
          </button>
        </Tooltip>
        {!collapsed && (
          <IconButton
            size="sm"
            variant="ghost"
            label={tr('收起导航栏')}
            className="nav-collapse-btn"
            onClick={onToggleCollapse}
            icon={<Icon name="panelLeft" />}
          />
        )}
      </div>

      {hasVault && (
        <Tooltip content={`${tr('搜索与命令')} (${shortcutLabel})`} side="right" disabled={!collapsed}>
          <button
            type="button"
            className="nav-search-btn"
            onClick={onOpenSearch}
            aria-label={tr('搜索与命令')}
          >
            <Icon name="search" />
            {!collapsed && (
              <>
                <span>{tr('搜索与命令')}</span>
                <Kbd keys={['mod', 'K']} size="sm" />
              </>
            )}
          </button>
        </Tooltip>
      )}

      {hasVault && (
        <nav className="nav-section" aria-label={tr('工作区视图')}>
          {!collapsed && <div className="nav-section-label">{tr('工作台')}</div>}
          {primaryItems.map(item => {
            const active = mode === item.id
            const btn = (
              <button
                key={item.id}
                type="button"
                className="nav-item"
                aria-label={item.label}
                title={collapsed ? undefined : item.label}
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelectMode(item.id)}
              >
                <Icon name={item.icon} />
                {!collapsed && <span className="nav-item-label">{item.label}</span>}
                {!collapsed && (item.badge != null || item.live) && (
                  <span className="nav-item-meta">
                    {item.badge ?? tr('运行中')}
                  </span>
                )}
                {(item.badge != null || item.live) && (
                  <i
                    className="nav-item-badge-dot"
                    data-tone={item.badgeTone === 'warning' ? 'warn' : undefined}
                    aria-hidden="true"
                  />
                )}
              </button>
            )
            return collapsed ? (
              <Tooltip key={item.id} content={item.label} side="right">
                {btn}
              </Tooltip>
            ) : btn
          })}
        </nav>
      )}

      <div className="nav-spacer" />

      <div className="nav-footer">
        {hasVault && !collapsed && (system?.gitBranch || system?.mcpLabel) && (
          <div className="nav-system-strip">
            {system.gitBranch && (
              <button
                type="button"
                className="nav-sys-pill"
                data-error={system.gitError || undefined}
                title={tr('查看 Git 差异')}
                onClick={system.onOpenGitDiff || system.onOpenGit}
              >
                <Icon name="gitBranch" />
                <code>{system.gitBranch}</code>
                {!!system.gitDirty && <span className="nav-sys-count">{system.gitDirty}</span>}
              </button>
            )}
            {system.mcpLabel && (
              <button
                type="button"
                className="nav-sys-pill"
                title={system.mcpTooltip}
                onClick={system.onOpenMcp}
              >
                <i className="mcp-dot" data-tone={system.mcpTone} aria-hidden="true" />
                <span>{system.mcpLabel}</span>
              </button>
            )}
          </div>
        )}

        {onMobile && <Tooltip content={tr('手机视图')} side="right" disabled={!collapsed}>
          <button type="button" className="nav-item mobile-return" aria-label={tr('手机视图')} onClick={onMobile}>
            <Icon name="terminal" />
            {!collapsed && <span className="nav-item-label">{tr('手机视图')}</span>}
          </button>
        </Tooltip>}
        <div className="nav-footer-row">
          <Tooltip content={tr('设置')} side="right" disabled={!collapsed}>
            <button
              type="button"
              className="nav-item settings-launch"
              aria-label={tr('设置')}
              aria-current={mode === 'settings' ? 'page' : undefined}
              data-index={counts.indexIssue ? 'error' : counts.indexBusy ? 'busy' : 'ok'}
              onClick={() => onSelectMode('settings')}
            >
              <Icon name="settings" />
              {!collapsed && <span className="nav-item-label">{tr('设置')}</span>}
              {!collapsed && counts.indexIssue && <span>{tr('异常')}</span>}
              {!collapsed && !counts.indexIssue && counts.indexBusy && <span>{tr('索引中')}</span>}
            </button>
          </Tooltip>

          <Tooltip content={isDark ? tr('切换浅色主题') : tr('切换深色主题')} side="right">
            <IconButton
              size="sm"
              variant="ghost"
              label={isDark ? tr('切换浅色主题') : tr('切换深色主题')}
              onClick={onToggleTheme}
              icon={<Icon name={isDark ? 'sun' : 'moon'} />}
            />
          </Tooltip>

          {collapsed && (
            <Tooltip content={tr('展开导航栏')} side="right">
              <IconButton
                size="sm"
                variant="ghost"
                label={tr('展开导航栏')}
                onClick={onToggleCollapse}
                icon={<Icon name="panelLeft" />}
              />
            </Tooltip>
          )}
        </div>
      </div>
    </aside>
  )
}
