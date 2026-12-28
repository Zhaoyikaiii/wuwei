import {Badge} from '../ui'
import {Icon} from '../Icon'
import {SyncCountdown} from '../SyncCountdown'
import {tr} from '../i18n.ts'
import {errorText, native, type GitStatus} from '../api'
import {resolveShortcut, withShortcutHint, type KeybindingOverrides, type LeaderKey} from '../commands'
import type {MCPStatusController} from '../useMCPStatus'
import type {BreadcrumbSegment} from '../diffView'

export interface StatusBarProps {
  root: string
  breadcrumbs: BreadcrumbSegment[]
  breadcrumbPath: string
  breadcrumbCopied: boolean
  onSelectBreadcrumb: (seg: BreadcrumbSegment) => void
  onCopyPath: () => void
  onRevealPath: () => void
  copyRelCombo?: string
  revealCombo?: string
  keybindings: KeybindingOverrides
  leaderKey: LeaderKey
  mcpStatus: MCPStatusController
  onOpenMcpSettings: () => void
  onOpenAgents: () => void
  runningAgents: number
  attentionAgents: number
  gitBar?: GitStatus
  gitSync: {
    busy: boolean
    enabled: boolean
    paused?: boolean
    label: string
    schedule?: {at: number; attempt: number}
    outcome?: {at?: string; error?: string; summary?: string}
  }
  portableOpenError?: string
  portableFileError?: unknown
  portablePullFetching?: boolean
  portablePullError?: unknown
  gitBarError?: unknown
  onRefetchPortable: () => void
  onOpenPortableHistory: () => void
  onRetryPull: () => void
  onOpenGit: () => void
  onOpenGitDiff: () => void
}

export function StatusBar({
  root,
  breadcrumbs,
  breadcrumbPath,
  breadcrumbCopied,
  onSelectBreadcrumb,
  onCopyPath,
  onRevealPath,
  copyRelCombo,
  revealCombo,
  keybindings,
  leaderKey,
  mcpStatus,
  onOpenMcpSettings,
  onOpenAgents,
  runningAgents,
  attentionAgents,
  gitBar,
  gitSync,
  portableOpenError,
  portableFileError,
  portablePullFetching,
  portablePullError,
  gitBarError,
  onRefetchPortable,
  onOpenPortableHistory,
  onRetryPull,
  onOpenGit,
  onOpenGitDiff,
}: StatusBarProps) {
  return (
    <footer className="workspace-statusbar" aria-label={tr('工作区路径与状态栏')}>
      <nav className="path-breadcrumb workspace-breadcrumb" aria-label={tr('当前路径面包屑')}>
        {breadcrumbs.map((seg, idx) => (
          <span className="breadcrumb-part" key={`${seg.path}-${idx}`}>
            {idx > 0 && <span className="breadcrumb-sep" aria-hidden="true">›</span>}
            <button
              type="button"
              className="breadcrumb-btn"
              data-root={seg.isRoot || undefined}
              data-current={seg.isFile || undefined}
              title={
                seg.isRoot
                  ? tr('查看知识库根目录：{0}', root)
                  : seg.isFile
                    ? tr('聚焦笔记：{0}', seg.path)
                    : tr('筛选文件夹：{0}', seg.path)
              }
              onClick={() => onSelectBreadcrumb(seg)}
            >
              {seg.label}
            </button>
          </span>
        ))}
        {!!breadcrumbPath && (
          <button
            type="button"
            className="breadcrumb-copy"
            aria-label={tr('复制当前路径')}
            title={withShortcutHint(tr('复制路径：{0}', breadcrumbPath), copyRelCombo ?? '', leaderKey)}
            onClick={onCopyPath}
          >
            <Icon name={breadcrumbCopied ? 'check' : 'copy'} />
          </button>
        )}
        {native && (
          <button
            type="button"
            className="breadcrumb-copy"
            aria-label={tr('在访达 / 资源管理器中显示')}
            title={withShortcutHint(tr('在访达 / 资源管理器中显示'), revealCombo ?? '', leaderKey)}
            onClick={onRevealPath}
          >
            <Icon name="folderOpen" />
          </button>
        )}
        {breadcrumbCopied && <span className="breadcrumb-copied">{tr('已复制')}</span>}
      </nav>

      <div className="statusbar-right">
        {(runningAgents > 0 || attentionAgents > 0) && (
          <button type="button" className="statusbar-btn" onClick={onOpenAgents}>
            {attentionAgents > 0 ? (
              <Badge tone="warning" dot>{tr('{0} 待处理', attentionAgents)}</Badge>
            ) : (
              <Badge tone="info" live>{tr('{0} 运行中', runningAgents)}</Badge>
            )}
          </button>
        )}

        {!native && (
          <button
            type="button"
            className="statusbar-btn"
            title={tr('单写者远端服务 · 写入直接落在服务端知识库')}
            onClick={onOpenGit}
          >
            <code>{tr('远端')}</code>
          </button>
        )}

        {mcpStatus.snapshot && (
          <button
            type="button"
            className="statusbar-btn statusbar-mcp"
            data-tone={mcpStatus.summary.tone}
            title={mcpStatus.summary.tooltip}
            onClick={onOpenMcpSettings}
          >
            <i className="mcp-dot" data-tone={mcpStatus.summary.tone} aria-hidden="true" />
            <span>{mcpStatus.summary.label}</span>
          </button>
        )}

        {portableOpenError && (
          <button type="button" className="text-button" title={portableOpenError} onClick={onRefetchPortable}>
            {tr('跨设备工作区读取失败')}
          </button>
        )}
        {!!portableFileError && (
          <button type="button" className="text-button" title={errorText(portableFileError)} onClick={onOpenPortableHistory}>
            {tr('跨设备工作区读取失败')}
          </button>
        )}
        {gitBar?.is_repo && portablePullFetching ? (
          <span role="status">{tr('正在拉取…')}</span>
        ) : (portablePullError || gitBarError) ? (
          <button
            type="button"
            className="text-button"
            title={errorText(portablePullError || gitBarError)}
            onClick={onRetryPull}
          >
            {tr('拉取失败 · 重试')}
          </button>
        ) : null}

        {gitBar?.is_repo && (
          <button
            type="button"
            className="statusbar-btn statusbar-sync"
            aria-label={native ? tr('Git 提交与同步') : tr('服务端 Git 状态与手动备份')}
            aria-busy={gitSync.busy}
            data-error={!!gitSync.outcome?.error}
            title={[
              native ? tr('Git 提交与同步') : tr('服务端 Git 状态与手动备份'),
              gitSync.label,
              gitSync.outcome?.at,
              gitSync.outcome?.error || gitSync.outcome?.summary,
            ].filter(Boolean).join(' · ')}
            onClick={onOpenGit}
          >
            <Icon name={gitSync.outcome?.error && !gitSync.busy ? 'alert' : 'refresh'} />
            {gitSync.busy ? tr('同步中…') : gitSync.enabled ? <SyncCountdown plan={gitSync.schedule} paused={gitSync.paused} /> : null}
          </button>
        )}

        {gitBar?.is_repo && gitBar.branch && (
          <button
            type="button"
            className="statusbar-btn"
            title={withShortcutHint(
              gitBar.files?.length ? tr('查看 Git 差异（{0} 处变更）', gitBar.files.length) : tr('查看 Git 差异'),
              resolveShortcut('git.diff', keybindings),
              leaderKey,
            )}
            onClick={onOpenGitDiff}
          >
            <Icon name="gitBranch" />
            <code>{gitBar.branch}</code>
            {!!gitBar.ahead && <code title={native ? tr('本地待推送') : tr('待推送')}>↑{gitBar.ahead}</code>}
            {!!gitBar.behind && <code title={tr('远端待拉取')}>↓{gitBar.behind}</code>}
            {!!gitBar.files?.length && <span className="statusbar-badge">{gitBar.files.length}</span>}
          </button>
        )}
      </div>
    </footer>
  )
}
