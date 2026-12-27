import {useEffect, useRef, useState} from 'react'
import type {UseQueryResult} from '@tanstack/react-query'
import {Modal} from './Search'
import {Icon} from './Icon'
import {tr} from './i18n.ts'
import {errorText, gitApi, native, type GitActionResult, type GitStatus} from './api'
import {GitConflict} from './GitConflict'
import {inScope, scopePaths, unmerged, validScope} from './gitWorkflow'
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
  const [selection, setSelection] = useState<ReadonlySet<string>>()
  const [action, setBusy] = useState<'commit' | 'commit-push' | 'pull' | 'push' | 'resolve' | null>(null)
  const busy = sync.busy ? 'sync' : action
  const ready = !!status?.upstream && !isFetching && !status.merging
  const [result, setResult] = useState<GitActionResult | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const files = status?.files || []
  const [scopeDraft, setScopeDraft] = useState<{include: string; exclude: string; max_mib: number}>()
  const scopeInput = scopeDraft ?? {include: sync.scope.include.join('\n'), exclude: sync.scope.exclude.join('\n'), max_mib: sync.scope.max_mib}
  const preview = scopeDraft ? {include: scopePaths(scopeDraft.include), exclude: scopePaths(scopeDraft.exclude), max_mib: scopeDraft.max_mib} : sync.scope
  const valid = validScope(preview)
  const restricted = !!(sync.scope.include.length || sync.scope.exclude.length || sync.scope.max_mib)
  const eligible = files.filter(f => valid && inScope(preview, f))
  const large = files.filter(f => (f.size || 0) > 10 * 1048576).length
  const selectedFiles = (scopeDraft ? eligible
    : selection ? files.filter(f => selection.has(f.path))
    : sync.invalid ? [] : eligible).map(f => f.path)
  const checkedPaths = new Set(selectedFiles)
  const conflicts = files.filter(f => unmerged(f.status))
  const merging = !!status?.merging
  const blocked = !!conflicts.length || !!status?.error || !!scopeDraft || !!sync.invalid
  const allSelected = merging || files.length > 0 && selectedFiles.length === files.length
  const message = draft ?? (merging ? 'chore(vault): 完成合并' : allSelected ? status?.suggested_message || '' : '')

  useEffect(() => {
    if (status?.is_repo) inputRef.current?.focus()
  }, [status?.is_repo])

  const toggleFile = (path: string) => {
    if (merging) return
    const next = new Set(selectedFiles)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    setSelection(next)
  }

  const toggleAll = () => setSelection(new Set(allSelected ? [] : files.map(f => f.path)))

  const runCommit = async (andPush: boolean) => {
    const trimmed = message.trim()
    if (!trimmed || busy || blocked || (!merging && !selectedFiles.length)) return
    setBusy(andPush ? 'commit-push' : 'commit')
    setResult(null)
    try {
      const commitFiles = merging || (allSelected && !restricted) ? [] : selectedFiles
      const res = await gitApi.commit(trimmed, commitFiles)
      if (!res.ok) {
        setResult(res)
        return
      }
      setMessage(undefined)
      setSelection(undefined)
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
            {(merging || conflicts.length > 0 || status.error) && <section className="git-sync">
              <strong>{status.error || (conflicts.length ? tr('解决冲突后才能提交') : tr('完成合并将仅提交暂存区'))}</strong>
              {conflicts.map(file => merging
                ? <GitConflict key={file.path} path={file.path} editable={/^(UU|AA)$/.test(file.status) && /\.md$/i.test(file.path)} busy={!!busy}
                  lock={value => setBusy(value ? 'resolve' : null)} done={() => { void refetch() }} />
                : <p key={file.path}>{tr('请在 Git 中处理 · {0}', file.path)}</p>)}
            </section>}
            {native ? <section className="git-sync" aria-label={tr('Git 自动同步')}>
              <div className="git-sync-row">
                <label>{tr('编辑期间自动操作')}
                  <select value={sync.mode} disabled={!sync.available || !!busy || !!sync.invalid || !!scopeDraft}
                    onChange={e => sync.configure(e.currentTarget.value as GitMode)}>
                    <option value="off">{tr('已关闭')}</option>
                    <option value="local">{tr('静置后仅提交')}</option>
                    <option value="idle" disabled={!status.upstream}>{tr('静置后同步')}</option>
                    <option value="periodic" disabled={!status.upstream}>{tr('定时同步')}</option>
                  </select>
                </label>
                {sync.enabled && <select aria-label={tr('等待时间')} disabled={!!busy || !!scopeDraft}
                  value={sync.minutes} onChange={e => sync.configure(sync.mode, Number(e.currentTarget.value))}>
                  {syncMinutes.map(n => <option key={n} value={n}>{tr('{0} 分钟', n)}</option>)}
                </select>}
                <code title={status.upstream}>{status.upstream}</code>
                <button type="button" className="plain-button" disabled={!ready || blocked || !!busy || !!selection}
                  onClick={() => { setResult(null); void sync.run() }}>
                  <Icon name="refresh" />{sync.busy ? tr('同步中…') : sync.outcome?.error ? tr('重试同步') : tr('立即同步')}
                </button>
              </div>
              {status.upstream && <label className="vault-close-sync">
                <input type="checkbox" checked={sync.closePush} disabled={!!busy || !!scopeDraft || !sync.available || !!sync.invalid || sync.mode === 'local'}
                  onChange={e => sync.configure(sync.mode, sync.minutes, sync.scope, e.currentTarget.checked)} />
                {tr('关闭桌面窗口或切换知识库时提交并推送')}
              </label>}
              {status.upstream && <p>{tr('打开时自动快进拉取。关闭时按范围提交，推送当前分支全部未推送的提交。')}</p>}
              <p>{sync.mode === 'local' ? tr('每次保存重新计时，到时仅在本机提交范围内的变更。')
                : sync.mode === 'idle' ? tr('每次保存重新计时。静置后提交、合并并推送，未修改时定时检查远端。')
                : sync.mode === 'periodic' ? tr('按固定间隔拉取、提交、合并并推送。')
                : tr('可在停止编辑一段时间后自动提交。提交说明根据文件名和改动类型生成。')}</p>
              {sync.enabled && <p>{status.has_staged || merging ? tr('已暂停，请先处理暂存文件或合并冲突。')
                : tr('查看 Git 面板或有未保存笔记时暂停自动操作。')}</p>}
              {!status.upstream ? <p>{tr('当前分支没有上游，可使用「静置后仅提交」。')}</p> : selection &&
                <p>{tr('手动勾选只用于下方提交。恢复范围选择后可立即同步。')}</p>}
              <details className="git-scope">
                <summary>{tr('同步提交范围 · {0} / {1} 项', eligible.length, files.length)}
                  {scopeDraft && <span> · {tr('未保存')}</span>}
                </summary>
                <p>{tr('按仓库相对路径填写，每行一个文件或目录。排除优先，区分大小写。')}</p>
                <div className="git-paths">
                  <label>{tr('仅包含 · 留空表示全部')}
                    <textarea rows={3} disabled={!!busy} value={scopeInput.include} placeholder="notes/&#10;projects/"
                      onChange={e => setScopeDraft({...scopeInput, include: e.target.value})} />
                  </label>
                  <label>{tr('排除')}
                    <textarea rows={3} disabled={!!busy} value={scopeInput.exclude} placeholder="notes/private/&#10;draft.md"
                      onChange={e => setScopeDraft({...scopeInput, exclude: e.target.value})} />
                  </label>
                </div>
                <div className="git-sync-row">
                  <label>{tr('单文件上限')}
                    <select disabled={!!busy} value={scopeInput.max_mib} onChange={e => setScopeDraft({...scopeInput, max_mib: Number(e.target.value)})}>
                      {[0,1,5,10,25,50,100].map(n => <option key={n} value={n}>{n ? n + ' MiB' : tr('不限')}</option>)}
                    </select>
                  </label>
                  <button type="button" className="plain-button" disabled={!!busy || !sync.available || !valid || (!scopeDraft && !sync.invalid)}
                    onClick={() => {
                      if (sync.configure(sync.mode, sync.minutes, preview)) {
                        setScopeDraft(undefined)
                        setSelection(undefined)
                      }
                    }}>{tr('保存范围')}</button>
                  {scopeDraft && <button type="button" className="text-button" onClick={() => setScopeDraft(undefined)}>{tr('取消')}</button>}
                </div>
                {!valid && <p role="alert">{tr('路径无效，请去掉绝对路径、通配符或上级目录。')}</p>}
                <p>{tr('范围只限制同步时的新提交。拉取、合并和推送仍作用于整个分支。')}</p>
              </details>
              {sync.invalid && <p role="alert">{tr('已暂停同步，请重新保存有效的提交范围。')}</p>}
              {large > 0 && <p className="git-large">{tr('有 {0} 个文件超过 10 MiB，可在提交范围中设置上限。', large)}</p>}
              {!sync.busy && sync.outcome && <p className="git-sync-result" role={sync.outcome.error ? 'alert' : 'status'}>
                <time>{sync.outcome.at}</time> {sync.outcome.error || sync.outcome.summary}
              </p>}
              {!!sync.history.length && <details>
                <summary>{tr('同步历史（{0}）', sync.history.length)}</summary>
                {sync.history.map((item, i) => <p key={i}><time>{item.at}</time> · {item.error || item.summary}</p>)}
              </details>}
            </section> : <section className="git-sync" aria-label={tr('远端单写者模式')}>
              <strong>{tr('远端单写者模式')}</strong>
              <p>{tr('写入直接保存在此服务端知识库，浏览器端已关闭自动同步，避免与服务端备份冲突。下方仍可按需查看差异或手动提交、拉取与推送。')}</p>
            </section>}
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
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  if (e.ctrlKey || e.metaKey) void runCommit(e.shiftKey)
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
              {selection && !scopeDraft && <button type="button" className="text-button" onClick={() => setSelection(undefined)}>{tr('恢复范围选择')}</button>}
              {files.length > 0 && !merging && !scopeDraft && (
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
                  const checked = checkedPaths.has(f.path)
                  return (
                    <li key={f.path}>
                      <label>
                        <input type="checkbox" disabled={merging || !!scopeDraft || !!busy} checked={merging ? f.staged : checked} onChange={() => toggleFile(f.path)} />
                        <code className="git-file-status" data-code={f.status}>{f.status}</code>
                        <span className="git-file-path" title={f.path}>{f.path}</span>
                        {(f.size || 0) > 10 * 1048576 && <small className="git-large">{((f.size || 0) / 1048576).toFixed(1)} MiB</small>}
                        {!inScope(preview, f) && <small>{tr('范围外')}</small>}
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
