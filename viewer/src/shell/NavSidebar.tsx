import type {ReactNode} from 'react'
import type {OpenRun, WorkflowFeed} from './agentFeed'
import {IconButton} from '../ui'
import {Icon} from '../Icon'
import {tr} from '../i18n.ts'
import {shortcutKeys} from '../shortcuts'
import type {WorkspaceMode} from '../store'

interface NavSidebarProps {
  sessions: ReactNode
  feed: WorkflowFeed
  workflowError: boolean
  openRun: OpenRun
  workspace: string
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
  sessions, feed, workflowError, openRun, workspace, mode, onSelectMode, collapsed, onToggleCollapse, vaultLabel, hasVault, onOpenSearch,
  onOpenVaultSettings, onMobile, onToggleTheme, isDark, indexIssue, branch, connection, connectionDetails, onOpenMcp,
}: NavSidebarProps) {
  const current = mode === 'canvas' ? 'workspace' : mode
  const summary = workflowError ? tr('状态未知') : feed.summary
  const first = feed.first
  const extra = [['projects', tr('项目与任务'),tr('任务')], ['knowledge',tr('知识库'),tr('知识库')], ['command','Personal Bot','Bot']] as const
  const back = !hasVault && mode === 'settings'
  const hidden = collapsed || current !== 'agents'
  const toggleLabel = hidden ? tr('展开导航栏') : tr('收起导航栏')
  const search = tr('搜索与命令')
  const connectionLabel = [branch, connection].filter(Boolean).join(' · ')
  const sections = [
    ['agents',tr('Agent 会话'),tr('会话')],
    ['workspace',tr('工作区'),tr('工作区')],
    ['workflows',tr('工作流'),tr('工作流')],
    ...extra,
  ] as const
  return <aside className="nav-sidebar" data-collapsed={collapsed} aria-label={tr('主导航')}>
    <div className="nav-rail">
      {hasVault && <div className="nav-brand-row">
        <button type="button" className="nav-monogram" aria-label={toggleLabel} title={toggleLabel}
          aria-expanded={!hidden} onClick={() => {
            if (mode !== 'agents') {
              onSelectMode('agents')
              if (collapsed && !onMobile) onToggleCollapse()
            } else onToggleCollapse()
          }}>W</button>
        <button type="button" className="nav-search-btn" onClick={onOpenSearch}
          aria-label={search} title={search + ' · ' + shortcutKeys().command + 'K'}><Icon name="search"/></button>
      </div>}
      {back && <button type="button" className="nav-search-btn" onClick={onOpenSearch}>{search}</button>}
      {hasVault && <nav className="nav-section" aria-label={tr('工作区视图')} onKeyDown={event => {
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
        const index = buttons.findIndex(button => button === event.target)
        const next = {ArrowDown:index+1,ArrowUp:index-1,Home:0,End:buttons.length-1}[event.key]
        if (next === undefined) return
        event.preventDefault()
        buttons[(next+buttons.length)%buttons.length].focus()
      }}>
        {sections.map(([id,label,brief]) => <button type="button" key={id} className="nav-item" data-nav={id}
          aria-label={label} title={id === 'workspace' ? workspace : id === 'workflows' && summary ? summary : label}
          aria-description={id === 'workflows' ? summary : undefined}
          aria-current={current === id ? 'page' : undefined} onClick={() => {
            if (id === 'agents' && collapsed && !onMobile) onToggleCollapse()
            onSelectMode(id)
          }}>
          {brief}
          {id === 'workflows' && summary && <span className="nav-hint ui-meta" data-alert={!!feed.attention} role="status">
            {feed.attention || (workflowError ? '!' : '•')}
          </span>}
        </button>)}
      </nav>}
      <div className="nav-footer">
        {hasVault && onMobile && <button type="button" className="nav-item mobile-return" onClick={onMobile}>{tr('手机视图')}</button>}
        <IconButton label={isDark ? tr('切换浅色主题') : tr('切换深色主题')}
          onClick={onToggleTheme} icon={<Icon name={isDark ? 'sun' : 'moon'} />} />
        <button type="button" className="nav-item settings-launch" data-nav="settings"
          aria-current={!back && mode === 'settings' ? 'page' : undefined}
          onClick={() => onSelectMode(back ? 'command' : 'settings')}>
          {back ? tr('返回') : tr('设置')}{!back && hasVault && indexIssue && <small>{tr('异常')}</small>}
        </button>
        {hasVault && connectionLabel && <button type="button" className="nav-connection ui-meta" aria-label={connectionLabel}
          title={[branch,connectionDetails].filter(Boolean).join(' · ')} aria-description={connectionDetails} onClick={onOpenMcp}>
          {connection || branch}
        </button>}
      </div>
    </div>
    {hasVault && <div className="nav-session-panel" hidden={hidden}>
      <button type="button" className="nav-brand-btn" onClick={onOpenVaultSettings} title={tr('当前知识库：{0}',vaultLabel)}>
        <span className="nav-brand-vault">{vaultLabel}</span>
        {branch && <code className="ui-meta">{branch}</code>}
      </button>
      {summary && <section className="nav-activity">
        <button type="button" onClick={() => onSelectMode('workflows')}>
          {tr('工作流')}<span className="ui-meta" data-alert={!!feed.attention}>{summary}</span>
        </button>
        {first && <button type="button" className="nav-run" onClick={() => openRun(first)} title={feed.title(first)}>
          <span>{feed.title(first)}</span><small data-alert={!!feed.attention}>{feed.status(first)}</small>
        </button>}
      </section>}
      {sessions}
    </div>}
  </aside>
}
