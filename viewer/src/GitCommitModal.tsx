import {useEffect, useMemo, useRef, useState} from 'react'
import type {UseQueryResult} from '@tanstack/react-query'
import {Modal} from './Search'
import {Icon} from './Icon'
import {tr} from './i18n.ts'
import {errorText, gitApi, type GitActionResult, type GitStatus} from './api'
import {GitConflict} from './GitConflict'
import {unmerged} from './gitWorkflow'
import {syncMinutes, type GitMode, type useGitSync} from './useGitSync'

export function GitCommitModal({
  sync,
  query,
  close,
  onPulled,
  onMessage,
  onOpenDiff,
}: {
  sync: ReturnType<typeof useGitSync>
  query: UseQueryResult<GitStatus>
  close: () => void
  onPulled?: () => void
  onMessage?: (msg: string) => void
  onOpenDiff?: () => void
}) {
  const {data: status, error, isFetching, refetch} = query
  useEffect(() => { void refetch() }, [refetch])
  const [draft, setMessage] = useState<string>()
  const [deselected, setDeselected] = useState<ReadonlySet<string>>(() => new Set())
  const [action, setBusy] = useState<'commit' | 'commit-push' | 'pull' | 'push' | 'resolve' | null>(null)
  const busy = sync.busy ? 'sync' : action
  const ready = !!status?.upstream && !isFetching && !status.merging
  const [result, setResult] = useState<GitActionResult | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const files = status?.files || []
  const selectedFiles = useMemo(
    () => files.filter(f => !deselected.has(f.path)).map(f => f.path),
    [files, deselected],
  )
  const conflicts = files.filter(f => unmerged(f.status))
  const merging = !!status?.merging
  const blocked = !!conflicts.length || !!status?.error
  const allSelected = merging || files.length > 0 && selectedFiles.length === files.length
  const message = draft ?? (merging ? 'chore(vault): 完成合并' : allSelected ? status?.suggested_message || '' : '')

  useEffect(() => {
    if (status?.is_repo) inputRef.current?.focus()
  }, [status?.is_repo])

  const toggleFile = (path: string) => {
    if (merging) return
    setDeselected(prev => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const toggleAll = () => {
    if (allSelected) setDeselected(new Set(files.map(f => f.path)))
    else setDeselected(new Set())
  }

  const runCommit = async (andPush: boolean) => {
    const trimmed = message.trim()
    if (!trimmed || busy || blocked || (!merging && !selectedFiles.length)) return
    setBusy(andPush ? 'commit-push' : 'commit')
    setResult(null)
    try {
      const commitFiles = allSelected ? [] : selectedFiles
      const res = await gitApi.commit(trimmed, commitFiles)
      if (!res.ok) {
        setResult(res)
        return
      }
      setMessage(undefined)
      setDeselected(new Set())
      if (andPush) {
        const pushRes = await gitApi.push()
        if (!pushRes.ok) {
          setResult(pushRes)
          void refetch()
          return
        }
        onMessage?.(`${res.summary} · ${pushRes.summary}`)
        close()
        return
      }
      setResult(res)
      onMessage?.(res.summary)
      void refetch()
    } catch (e) {
      setResult({ok: false, action: 'commit', summary: '', error: errorText(e)})
    } finally {
      setBusy(null)
    }
  }

  const runPull = async () => {
    if (busy) return
    setBusy('pull')
    setResult(null)
    try {
      const res = await gitApi.pull()
      setResult(res)
      if (res.ok) {
        onPulled?.()
        onMessage?.(res.summary)
      }
      void refetch()
    } catch (e) {
      setResult({ok: false, action: 'pull', summary: '', error: errorText(e)})
    } finally {
      setBusy(null)
    }
  }

  const runPush = async () => {
    if (busy) return
    setBusy('push')
    setResult(null)
    try {
      const res = await gitApi.push()
      setResult(res)
      if (res.ok) onMessage?.(res.summary)
      void refetch()
    } catch (e) {
      setResult({ok: false, action: 'push', summary: '', error: errorText(e)})
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal title={tr('Git 提交与同步')} close={close} className="git-commit-modal">
      <header className="git-head">
        <div className="git-head-title">
          <h2>{tr('Git 提交与同步')}</h2>
          {status?.branch && (
            <span className="git-branch-pill" title={status.upstream || status.repo_root}>
              <code>{status.branch}</code>
              {status.ahead > 0 && <em className="git-ahead">↑{status.ahead}</em>}
              {status.behind > 0 && <em className="git-behind">↓{status.behind}</em>}
            </span>
          )}
        </div>
        <div className="git-head-actions">
          {status?.is_repo && (
            <>
              {onOpenDiff && (
                <button type="button" className="plain-button" disabled={!!busy} onClick={onOpenDiff} title={tr('查看 Git Diff（SPC g d）')}>
                  Diff
                </button>
              )}
              <button type="button" className="plain-button" disabled={!!busy || merging || blocked} onClick={() => void runPull()} title={tr('Git Pull（SPC g p）')}>
                {busy === 'pull' ? tr('拉取中…') : 'Pull'}
              </button>
              <button type="button" className="plain-button" disabled={!!busy || merging || blocked} onClick={() => void runPush()} title={tr('Git Push（SPC g P）')}>
                {busy === 'push' ? tr('推送中…') : 'Push'}
              </button>
            </>
          )}
          <button type="button" className="icon-button" disabled={isFetching || !!busy} aria-label={tr('刷新 Git 状态')} onClick={() => void refetch()}>
            <Icon name="refresh" />
          </button>
          <button type="button" className="icon-button" aria-label={tr('关闭 Git 面板')} onClick={close}>
            <Icon name="close" />
          </button>
        </div>
      </header>

      <div className="git-body">
        {error ? (
          <p className="inline-error git-empty" role="alert">{errorText(error)}</p>
        ) : !status && isFetching ? (
          <p className="git-empty" role="status">{tr('正在读取 Git 状态…')}</p>
        ) : !status?.is_repo ? (
          <p className="git-empty">{status?.error || tr('当前知识库目录不是 Git 仓库。')}</p>
        ) : (
          <>
            {(merging || blocked) && <section className="git-sync">
              <strong>{status.error || (blocked ? tr('解决冲突后才能提交') : tr('完成合并将仅提交暂存区'))}</strong>
              {conflicts.map(file => merging
                ? <GitConflict key={file.path} path={file.path} editable={/^(UU|AA)$/.test(file.status) && /\.md$/i.test(file.path)} busy={!!busy}
                  lock={value => setBusy(value ? 'resolve' : null)} done={() => { void refetch() }} />
                : <p key={file.path}>{tr('请在 Git 中处理 · {0}', file.path)}</p>)}
            </section>}
            <section className="git-sync" aria-label={tr('Git 自动同步')}>
              <div className="git-sync-row">
                <label>{tr('自动操作')}
                  <select value={sync.mode} disabled={!sync.available || !!busy}
                    onChange={e => sync.configure(e.currentTarget.value as GitMode)}>
                    <option value="off">{tr('已关闭')}</option>
                    <option value="local">{tr('静置后仅提交')}</option>
                    <option value="idle" disabled={!status.upstream}>{tr('静置后同步')}</option>
                    <option value="periodic" disabled={!status.upstream}>{tr('定时同步')}</option>
                  </select>
                </label>
                {sync.enabled && <select aria-label={tr('等待时间')} disabled={!!busy}
                  value={sync.minutes} onChange={e => sync.configure(sync.mode, Number(e.currentTarget.value))}>
                  {syncMinutes.map(n => <option key={n} value={n}>{tr('{0} 分钟', n)}</option>)}
                </select>}
                <code title={status.upstream}>{status.upstream}</code>
                <button type="button" className="plain-button" disabled={!ready || blocked || !!busy || deselected.size > 0}
                  onClick={() => { setResult(null); void sync.run() }}>
                  <Icon name="refresh" />{sync.busy ? tr('同步中…') : sync.outcome?.error ? tr('重试同步') : tr('立即同步')}
                </button>
              </div>
              <p>{sync.mode === 'local' ? tr('每次保存重新计时。到时提交全部未忽略的改动，仅保存在本机。')
                : sync.mode === 'idle' ? tr('每次保存重新计时。静置后提交、合并并推送，未修改时定时检查远端。')
                : sync.mode === 'periodic' ? tr('按固定间隔拉取、提交、合并并推送。')
                : tr('可在停止编辑一段时间后自动提交。提交说明根据文件名和改动类型生成。')}</p>
              {sync.enabled && <p>{status.has_staged || merging ? tr('已暂停，请先处理暂存文件或合并冲突。')
                : tr('查看 Git 面板或有未保存笔记时暂停自动操作。')}</p>}
              {!status.upstream ? <p>{tr('当前分支没有上游，可使用「静置后仅提交」。')}</p> : deselected.size > 0 &&
                <p>{tr('同步会提交全部变更。要只提交勾选的文件，请使用下方提交按钮。')}</p>}
              {!sync.busy && sync.outcome && <p className="git-sync-result" role={sync.outcome.error ? 'alert' : 'status'}>
                <time>{sync.outcome.at}</time> {sync.outcome.error || sync.outcome.summary}
              </p>}
              {!!sync.history.length && <details>
                <summary>{tr('同步历史（{0}）', sync.history.length)}</summary>
                {sync.history.map((item, i) => <p key={i}><time>{item.at}</time> · {item.error || item.summary}</p>)}
              </details>}
            </section>
            <form
              className="git-form"
              onSubmit={e => {
                e.preventDefault()
                void runCommit(false)
              }}
            >
              <input
                ref={inputRef}
                type="text"
                className="git-msg-input"
                value={message}
                disabled={!!busy}
                aria-label={tr('提交说明')}
                placeholder={tr('输入提交说明（Ctrl+Enter 提交）…')}
                onChange={e => setMessage(e.currentTarget.value)}
                onKeyDown={e => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void runCommit(e.shiftKey)
                  }
                }}
              />
              <div className="git-form-actions">
                <button
                  type="submit"
                  className="primary-button"
                  disabled={!!busy || blocked || !message.trim() || (!merging && !selectedFiles.length)}
                >
                  {busy === 'commit' ? tr('提交中…') : merging ? tr('完成合并') : tr('提交 ({0})', selectedFiles.length)}
                </button>
                <button
                  type="button"
                  className="plain-button"
                  disabled={!!busy || blocked || !message.trim() || (!merging && !selectedFiles.length)}
                  onClick={() => void runCommit(true)}
                >
                  {busy === 'commit-push' ? tr('提交并推送中…') : tr('提交并推送')}
                </button>
              </div>
            </form>

            {result && (
              <div className="git-feedback" data-ok={result.ok || undefined} role={result.ok ? 'status' : 'alert'}>
                <strong>{result.ok ? result.summary : (result.error || tr('Git 操作失败'))}</strong>
                {result.output && <pre>{result.output}</pre>}
              </div>
            )}

            <div className="git-files-head">
              <span>{tr('变更文件（{0}）', files.length)}</span>
              {files.length > 0 && !merging && (
                <button type="button" className="text-button" onClick={toggleAll}>
                  {allSelected ? tr('取消全选') : tr('全选')}
                </button>
              )}
            </div>

            {files.length === 0 ? (
              <p className="git-empty">{tr('工作区干净，没有待提交的变更。')}</p>
            ) : (
              <ul className="git-files-list">
                {files.map(f => {
                  const checked = !deselected.has(f.path)
                  return (
                    <li key={f.path}>
                      <label>
                        <input type="checkbox" disabled={merging} checked={merging ? f.staged : checked} onChange={() => toggleFile(f.path)} />
                        <code className="git-file-status" data-code={f.status}>{f.status}</code>
                        <span className="git-file-path" title={f.path}>{f.path}</span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>

      <footer className="git-foot">
        <span><kbd>Ctrl+↩</kbd>{tr(' 提交')}</span>
        <span><kbd>SPC g p</kbd> Pull</span>
        <span><kbd>SPC g P</kbd> Push</span>
        <span><kbd>Esc</kbd>{tr(' 关闭')}</span>
      </footer>
    </Modal>
  )
}
