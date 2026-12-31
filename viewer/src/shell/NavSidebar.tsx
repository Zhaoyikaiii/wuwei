import {useLayoutEffect, useRef, type FocusEvent, type ReactNode} from 'react'
import type {OpenRun, WorkflowFeed} from './agentFeed'
import {DropdownMenu, IconButton} from '../ui'
import {Icon} from '../Icon'
import {getLocale, tr} from '../i18n.ts'
import {shortcutKeys} from '../shortcuts'
import type {WorkspaceMode} from '../store'

export interface CoordinatorSidebarSlot {
  list: ReactNode
  onNewAgent: () => void
  onNewTerminal: () => void
  onUsage: () => void
  onOpenRun?: OpenRun
}

interface NavSidebarProps {
  phone?: boolean
  workbench?: boolean
  onSlotHost?: (node: HTMLDivElement | null) => void
  noteCount?: number
  machineLabel?: string
  feed: WorkflowFeed
  workflowError: boolean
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
  coordinator?: CoordinatorSidebarSlot
}

export function NavSidebar({
  feed, workflowError, workspace, mode, onSelectMode, collapsed, onToggleCollapse, vaultLabel, hasVault, onOpenSearch,
  onOpenVaultSettings, onMobile, onToggleTheme, isDark, indexIssue, branch, connection, connectionDetails, onOpenMcp,
  coordinator, phone, workbench, onSlotHost, noteCount, machineLabel,
}: NavSidebarProps) {
  const current = mode === 'canvas' ? 'workspace' : mode
  const summary = workflowError ? tr('状态未知') : feed.summary
  const back = !hasVault && mode === 'settings'
  const toggleLabel = collapsed ? tr('展开导航栏') : tr('收起导航栏')
  const search = tr('搜索与命令')
  const shortcut = shortcutKeys().command + 'K'
  const vault = tr('管理「{0}」', vaultLabel)
  const connectionLabel = [branch, connection].filter(Boolean).join(' · ')
  const navRef = useRef<HTMLElement>(null)
  const focusedKey = useRef<string | null>(null)
  const variant = hasVault && current === 'agents' && coordinator ? 'coord'
    : hasVault && !phone && !collapsed && workbench ? 'workbench'
    : phone && hasVault ? 'phone'
    : 'rail'

  const trackFocus = (event: FocusEvent<HTMLElement>) => {
    const btn = (event.target as Element)?.closest<HTMLButtonElement>('button')
    if (!btn) return
    if (btn.dataset.nav) focusedKey.current = 'nav:' + btn.dataset.nav
    else if (btn.classList.contains('nav-toggle')) focusedKey.current = 'toggle'
    else if (btn.classList.contains('nav-search-btn')) focusedKey.current = 'search'
    else focusedKey.current = null
  }
  const trackBlur = (event: FocusEvent<HTMLElement>) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) {
      focusedKey.current = null
    }
  }
  useLayoutEffect(() => {
    const key = focusedKey.current
    if (!key || !navRef.current) return
    if (document.activeElement && document.activeElement !== document.body && navRef.current.contains(document.activeElement)) return
    if (document.activeElement && document.activeElement !== document.body) {
      focusedKey.current = null
      return
    }
    const selector = key.startsWith('nav:') ? `[data-nav="${key.slice(4)}"]`
      : key === 'toggle' ? '.nav-toggle' : '.nav-search-btn'
    navRef.current.querySelector<HTMLButtonElement>(selector)?.focus({preventScroll: true})
  }, [variant, collapsed])

  const sections = [
    ['agents', tr('Agent 会话'), tr('会话'), 'message'],
    ['workspace', tr('工作区'), tr('工作区'), 'home'],
    ['workflows', tr('工作流'), tr('工作流'), 'workflow'],
    ['projects', tr('项目与任务'), tr('任务'), 'box'],
    ['knowledge', tr('知识库'), tr('知识库'), 'bookOpen'],
    ['command', 'Personal Bot', 'Bot', 'command'],
  ] as const

  const renderTopNav = () => (
    <nav className="coord-top-nav" aria-label={tr('工作区视图')} onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
      const target = (event.target as Element)?.closest<HTMLButtonElement>('button')
      const index = target ? buttons.indexOf(target) : -1
      const next = {ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1}[event.key]
      if (index < 0 || next === undefined) return
      event.preventDefault()
      buttons[(next + buttons.length) % buttons.length].focus()
    }}>
      {sections.map(([id, label, , icon]) => <button key={id} type="button"
        className={id === 'agents' && onMobile ? 'icon-button coord-nav-btn mobile-return' : 'icon-button coord-nav-btn'}
        data-nav={id} aria-label={label}
        title={id === 'workspace' ? workspace || label : id === 'workflows' && summary ? summary : label}
        aria-description={id === 'workflows' ? summary : undefined}
        aria-current={current === id ? 'page' : undefined}
        onClick={() => id === 'agents' && onMobile ? onMobile() : onSelectMode(id)}>
        <Icon name={icon}/>
        {id === 'workflows' && !!feed.attention && <span className="nav-hint ui-meta nav-hint-count" data-alert role="status">{feed.attention}</span>}
      </button>)}
    </nav>
  )

  const renderFooter = () => (
    <footer className="coord-footer">
      <div className="coord-foot-left">
        <IconButton label={isDark ? tr('切换浅色主题') : tr('切换深色主题')}
          onClick={onToggleTheme} icon={<Icon name={isDark ? 'sun' : 'moon'}/>}/>
        <button type="button" className="coord-foot-btn settings-launch" data-nav="settings"
          aria-current={mode === 'settings' ? 'page' : undefined}
          onClick={() => onSelectMode('settings')}>
          {tr('设置')}{indexIssue && <small>{tr('异常')}</small>}
        </button>
      </div>
      {connectionLabel && <button type="button" className="nav-connection ui-meta" aria-label={connectionLabel}
        title={[branch, connectionDetails].filter(Boolean).join(' · ')} aria-description={connectionDetails}
        onClick={onOpenMcp}>
        {connectionLabel}
      </button>}
    </footer>
  )

  if (variant === 'coord' && coordinator) {
    return <>
      {!collapsed && <div className="coord-backdrop" aria-hidden="true" onClick={onToggleCollapse}/>}
      <aside ref={navRef} className="nav-sidebar nav-coordinator" hidden={collapsed} data-collapsed={collapsed} aria-label={tr('主导航')}
        onFocusCapture={trackFocus} onBlurCapture={trackBlur}>
      <div className="coord-top">
        {renderTopNav()}
        <div className="coord-top-end">
          <button type="button" className="icon-button coord-nav-btn" aria-label={tr('新建 Agent')}
            title={tr('新建 Agent')} onClick={coordinator.onNewAgent}>
            <Icon name="squarePen"/>
          </button>
          <DropdownMenu label={tr('菜单')} button={{className: 'icon-button coord-nav-btn', children: <Icon name="bars"/>}}
            actions={[
              {label: search, run: onOpenSearch},
              {label: tr('新建终端'), run: coordinator.onNewTerminal},
              {label: tr('用量'), run: coordinator.onUsage},
              {label: vault, run: onOpenVaultSettings},
              {label: tr('设置'), run: () => onSelectMode('settings')},
              {label: isDark ? tr('切换浅色主题') : tr('切换深色主题'), run: onToggleTheme},
            ]}/>
          <button type="button" className="icon-button coord-nav-btn coord-close-btn"
            aria-label={tr('收起导航栏')} title={tr('收起导航栏')} onClick={onToggleCollapse}>
            <Icon name="panelLeft"/>
          </button>
        </div>
      </div>
      <div className="coord-body">
        {coordinator.list}
      </div>
      {summary && feed.first && coordinator.onOpenRun && <div className="coord-workflow">
        <button type="button" className="nav-run" onClick={() => coordinator.onOpenRun?.(feed.first!)} title={feed.title(feed.first)}>
          <span>{feed.title(feed.first)}</span>
          <small data-alert={!!feed.attention}>{feed.status(feed.first)}</small>
        </button>
      </div>}
      {renderFooter()}
    </aside>
    </>
  }

  if (variant === 'workbench') {
    return <aside ref={navRef} className="nav-sidebar nav-coordinator nav-workbench" data-collapsed={false} aria-label={tr('主导航')}
      onFocusCapture={trackFocus} onBlurCapture={trackBlur}>
      <div className="coord-top">
        {renderTopNav()}
        <div className="coord-top-end">
          <button type="button" className="icon-button coord-nav-btn nav-search-btn" onClick={onOpenSearch}
            aria-label={search} title={search + ' · ' + shortcut}>
            <Icon name="search"/>
          </button>
          <button type="button" className="icon-button collapse coord-nav-btn nav-toggle" aria-label={toggleLabel}
            title={toggleLabel} aria-expanded={true} onClick={onToggleCollapse}>
            <Icon name="panelLeft"/>
          </button>
        </div>
      </div>
      <div className="coord-body nav-slot-body" ref={onSlotHost}/>
      {renderFooter()}
    </aside>
  }

  if (variant === 'phone') {
    const secondary = sections.slice(4)
    const more = secondary.find(([id]) => current === id)?.[2] ?? (current === 'settings' ? tr('设置') : undefined)
    return <nav ref={navRef} className="nav-sidebar nav-phone" data-collapsed={collapsed} aria-label={tr('主导航')}
      onFocusCapture={trackFocus} onBlurCapture={trackBlur}
      onKeyDown={event => {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button'))
        const target = (event.target as Element)?.closest<HTMLButtonElement>('button')
        const index = target ? buttons.indexOf(target) : -1
        const next = {ArrowRight:index+1, ArrowLeft:index-1, Home:0, End:buttons.length-1}[event.key]
        if (index < 0 || next === undefined) return
        event.preventDefault()
        buttons[(next + buttons.length) % buttons.length].focus()
      }}>
      {sections.slice(0,4).map(([id, label, , icon]) => <button key={id} type="button" data-nav={id}
        className={id === 'agents' && onMobile ? 'mobile-return' : undefined}
        aria-label={label}
        title={id === 'workspace' ? workspace || label : id === 'workflows' && summary ? summary : label}
        aria-current={current === id ? 'page' : undefined}
        aria-description={id === 'workflows' ? summary : undefined}
        onClick={() => id === 'agents' && onMobile ? onMobile() : onSelectMode(id)}>
        <Icon name={icon}/>
        {id === 'workflows' && !!feed.attention && <span className="ui-meta nav-phone-count" data-alert>{feed.attention}</span>}
      </button>)}
      <DropdownMenu label={tr('更多')} button={{
        children: <Icon name="more"/>,
        title: more ? `${tr('更多')} · ${more}` : tr('更多'),
        'aria-current': more ? 'page' : undefined,
        'aria-description': more,
      }}
        actions={[
          ...secondary.map(([id,label]) => ({
            label,
            meta: id === 'knowledge' && noteCount ? tr('{0} 篇', noteCount) : id === 'command' && machineLabel ? machineLabel : undefined,
            current: current === id,
            run: () => onSelectMode(id),
          })),
          {label: search, meta: shortcut, divider: true, run: onOpenSearch},
          {label: tr('设置'), current: mode === 'settings', run: () => onSelectMode('settings')},
          {label: isDark ? tr('切换浅色主题') : tr('切换深色主题'), run: onToggleTheme},
          {label: vault, run: onOpenVaultSettings},
          ...(connectionLabel ? [{label: connectionLabel, run: onOpenMcp}] : []),
        ]}/>
    </nav>
  }
  const canToggle = hasVault
  return <aside ref={navRef} className="nav-sidebar" data-collapsed={collapsed} data-notes={canToggle} aria-label={tr('主导航')}
    onFocusCapture={trackFocus} onBlurCapture={trackBlur}>
    <div className="nav-rail" lang={getLocale()}>
      {hasVault && <button type="button" className="nav-vault" onClick={onOpenVaultSettings}
        title={vault} aria-label={'Wuwei · ' + vault}>{Array.from(vaultLabel.trim())[0]?.toUpperCase() || 'W'}</button>}
      {hasVault && <div className="nav-brand-row">
        <button type="button" className="nav-search-btn" onClick={onOpenSearch}
          aria-label={search} title={search + ' · ' + shortcut}><Icon name="search"/></button>
        {canToggle && <button type="button" className="nav-toggle" aria-label={toggleLabel}
          title={toggleLabel} aria-expanded={!collapsed} onClick={onToggleCollapse}><Icon name="panelLeft"/></button>}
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
        {sections.map(([id,label, , icon]) => <button type="button" key={id}
          className={id === 'agents' && onMobile ? 'nav-item mobile-return' : 'nav-item'} data-nav={id}
          aria-label={label} title={id === 'workspace' ? workspace || label : id === 'workflows' && summary ? summary : label}
          aria-description={id === 'workflows' ? summary : undefined}
          aria-current={current === id ? 'page' : undefined} onClick={() => {
            if (id === 'agents' && onMobile) { onMobile(); return }
            if (id === 'agents' && collapsed) onToggleCollapse()
            onSelectMode(id)
          }}>
          <Icon name={icon}/>
          {id === 'workflows' && summary && <span className="nav-hint ui-meta nav-hint-count" data-alert={!!feed.attention} role="status">
            {feed.attention || (workflowError ? '!' : '•')}
          </span>}
        </button>)}
      </nav>}
      <div className="nav-footer">
        <IconButton label={isDark ? tr('切换浅色主题') : tr('切换深色主题')}
          onClick={onToggleTheme} icon={<Icon name={isDark ? 'sun' : 'moon'} />} />
        <button type="button" className="nav-item settings-launch" data-nav="settings"
          aria-label={back ? tr('返回') : tr('设置')}
          title={back ? tr('返回') : tr('设置')}
          aria-current={!back && mode === 'settings' ? 'page' : undefined}
          onClick={() => onSelectMode(back ? 'command' : 'settings')}>
          {back ? tr('返回') : <Icon name="settings"/>}
          {!back && hasVault && indexIssue && <span className="nav-hint ui-meta nav-hint-count" data-alert aria-label={tr('异常')}>!</span>}
        </button>
        {hasVault && connectionLabel && <button type="button" className="nav-connection ui-meta" aria-label={connectionLabel}
          title={[branch,connectionDetails].filter(Boolean).join(' · ')} aria-description={connectionDetails} onClick={onOpenMcp}>
          {connection || branch}
        </button>}
      </div>
    </div>
  </aside>
}

type SessionSidebarProps = {
  hidden: boolean
  heading: ReactNode
  children: ReactNode
  feed: WorkflowFeed
  workflowError: boolean
  openRun: OpenRun
  onWorkflows: () => void
}

export function SessionSidebar({hidden, heading, children, feed, workflowError, openRun, onWorkflows}: SessionSidebarProps) {
  const first = feed.first
  const summary = workflowError ? tr('状态未知') : feed.summary
  return <aside className="nav-session-panel" hidden={hidden} aria-label={tr('Agent 会话')}>
    {heading}
    {summary && <section className="nav-activity">
      <button type="button" onClick={onWorkflows}>
        {tr('工作流')}<span className="ui-meta" data-alert={!!feed.attention}>{summary}</span>
      </button>
      {first && <button type="button" className="nav-run" onClick={() => openRun(first)} title={feed.title(first)}>
        <span>{feed.title(first)}</span><small data-alert={!!feed.attention}>{feed.status(first)}</small>
      </button>}
    </section>}
    {children}
  </aside>
}
