import {useState} from 'react'
import {classifyConsoleLink, zedFileHref} from '../ConsoleMarkdown'
import {Icon} from '../Icon'
import {tr} from '../i18n'
import type {SessionFileChange} from '../sessionChanges'
import {PathLabel} from '../ui'
import {zedTagLabel, type ZedTarget} from '../zedLinks'

interface Props {
  changes: SessionFileChange[]
  vaultRoot?: string
  cwd?: string
  zedTarget?: ZedTarget
  projectHref?: string
  onOpenNote?: (path: string) => void
  onOpenSplit?: () => void
  mode: 'inline' | 'pane' | 'single'
}

function resolveTarget(filePath: string, opts: {vaultRoot?: string; cwd?: string; canOpenNote?: boolean; zedTarget?: ZedTarget}) {
  const norm = filePath.replaceAll('\\', '/')
  if (/^(\/|[A-Za-z]:\/)/.test(norm)) {
    const classified = classifyConsoleLink('file://' + (norm.startsWith('/') ? norm : '/' + norm), opts)
    if (classified) return classified
    const zed = zedFileHref(norm, undefined, opts.zedTarget)
    return zed ? {kind: 'zed' as const, href: zed, tag: zedTagLabel(opts.zedTarget), title: norm} : null
  }
  return classifyConsoleLink(norm, opts)
}

function DiffLines({file}: {file: SessionFileChange}) {
  if (!file.lines.length) {
    return <p className="sc-diff-empty">{tr('暂无差异预览')}</p>
  }
  return <pre className="sc-diff-code"><code>{file.lines.map((line, i) => (
    <span key={i} className="sc-diff-line" data-kind={line.kind}>
      <span className="sc-diff-sign" aria-hidden="true">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'hunk' ? '·' : ' '}</span>
      <span>{line.text}</span>
    </span>
  ))}</code></pre>
}

export function SessionChanges({changes, vaultRoot, cwd, zedTarget, projectHref, onOpenNote, onOpenSplit, mode}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [listOpen, setListOpen] = useState(true)
  if (!changes.length) {
    return mode === 'pane' || mode === 'single' ? <p className="si-split-empty">{tr('暂无文件变更')}</p> : null
  }
  if (mode === 'single') {
    const file = changes[0]
    const link = resolveTarget(file.path, {vaultRoot, cwd, canOpenNote: !!onOpenNote, zedTarget})
    return <section className="si-changes" data-mode="single" aria-label={tr('变更文件')}>
      <style href="wuwei-session-changes" precedence="default">{styles}</style>
      {link?.kind === 'vault' && link.notePath && onOpenNote && (
        <div className="si-changes-head">
          <button type="button" className="si-source-link ui-meta" title={link.title}
            onClick={() => onOpenNote(link.notePath!)}>{tr('笔记')}</button>
        </div>
      )}
      <DiffLines file={file}/>
    </section>
  }
  const totalAdded = changes.reduce((sum, f) => sum + f.added, 0)
  const totalRemoved = changes.reduce((sum, f) => sum + f.removed, 0)
  const toggleFile = (path: string, current: boolean) => setExpanded(cur => ({...cur, [path]: !current}))

  return <section className="si-changes" data-mode={mode} aria-label={tr('变更文件')}>
    <style href="wuwei-session-changes" precedence="default">{styles}</style>
    <header className="si-changes-head">
      {mode === 'inline' ? <button type="button" className="si-changes-toggle" aria-expanded={listOpen}
        onClick={() => setListOpen(v => !v)}>
        <span>{tr('变更 {0} 个文件', changes.length)}</span>
        <span className="si-diff-delta ui-meta">
          {totalAdded > 0 && <span className="si-diff-add">+{totalAdded}</span>}
          {totalRemoved > 0 && <span className="si-diff-del">-{totalRemoved}</span>}
        </span>
      </button> : <div className="si-changes-summary">
        <span>{tr('变更 {0} 个文件', changes.length)}</span>
        <span className="si-diff-delta ui-meta">
          {totalAdded > 0 && <span className="si-diff-add">+{totalAdded}</span>}
          {totalRemoved > 0 && <span className="si-diff-del">-{totalRemoved}</span>}
        </span>
      </div>}
      <div className="si-changes-head-actions">
        {projectHref && <a href={projectHref} className="si-source-link si-zed-icon-link"
          aria-label={tr('在 Zed 打开项目') + ' · ' + zedTagLabel(zedTarget)}
          title={tr('在 Zed 打开项目') + ' · ' + zedTagLabel(zedTarget)}>
          <Icon name="zed"/>
        </a>}
        {mode === 'inline' && onOpenSplit && <button type="button" className="si-changes-open" onClick={onOpenSplit}>
          {tr('展开差异')}
        </button>}
      </div>
    </header>
    {(mode === 'pane' || listOpen) && <ul className="si-changes-list">
      {changes.map((file, index) => {
        const open = expanded[file.path] ?? (mode === 'pane' && index === 0)
        const link = resolveTarget(file.path, {vaultRoot, cwd, canOpenNote: !!onOpenNote, zedTarget})
        return <li key={file.path} className="si-change-item">
          <div className="si-change-row">
            <button type="button" className="si-change-file" aria-expanded={open}
              onClick={() => toggleFile(file.path, open)}>
              <PathLabel path={file.displayPath} className="si-change-path"/>
              <span className="si-diff-delta ui-meta">
                {file.added > 0 && <span className="si-diff-add">+{file.added}</span>}
                {file.removed > 0 && <span className="si-diff-del">-{file.removed}</span>}
              </span>
            </button>
            <div className="si-change-actions">
              {link?.kind === 'vault' && link.notePath && onOpenNote && (
                <button type="button" className="si-source-link ui-meta" title={link.title}
                  onClick={() => onOpenNote(link.notePath!)}>{tr('笔记')}</button>
              )}
              {link?.kind === 'zed' && (
                <a href={link.href} className="si-source-link si-zed-icon-link"
                  aria-label={tr('在 Zed 打开') + ' · ' + link.tag}
                  title={tr('在 Zed 打开') + ' · ' + link.tag + ' · ' + link.title}>
                  <Icon name="zed"/>
                </a>
              )}
            </div>
          </div>
          {open && <DiffLines file={file}/>}
        </li>
      })}
    </ul>}
  </section>
}

const styles = `
.si-changes { display:flex; flex-direction:column; gap:6px; min-width:0 }
.si-changes[data-mode=inline] { border-inline-start:2px solid var(--ui-si-rail); padding-inline-start:14px }
.si-changes[data-mode=pane] { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding:14px 16px }
.si-changes[data-mode=single] { flex:1; min-height:0; padding:0 }
.si-changes[data-mode=single] .sc-diff-code { max-height:none }
.si-changes-head { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:28px }
.si-changes-head-actions { display:flex; align-items:center; gap:6px; flex:none }
.si-changes-toggle,.si-changes-summary { display:flex; align-items:center; gap:8px; font-size:var(--aui-text-xs); font-weight:500; color:var(--aui-nav) }
.si-changes-toggle { padding:2px 4px; margin-inline-start:-4px; border-radius:var(--aui-radius-sm) }
.si-changes-toggle:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-changes-open { padding:2px 8px; border-radius:var(--aui-radius-sm); font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-changes-open:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-changes-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:4px }
.si-change-item { display:flex; flex-direction:column; gap:6px; min-width:0 }
.si-change-row { display:flex; align-items:center; gap:8px; min-height:30px; min-width:0 }
.si-change-file { flex:1; min-width:0; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:4px 6px; margin-inline-start:-6px; border-radius:var(--aui-radius-sm); text-align:left; color:var(--aui-ink) }
.si-change-file:hover,.si-change-file[aria-expanded=true] { background:var(--aui-row-hover) }
.si-change-path { flex:1; min-width:0; display:block }
.si-diff-delta { display:inline-flex; align-items:center; gap:6px; flex:none }
.si-diff-add { color:var(--aui-success) }
.si-diff-del { color:var(--aui-danger) }
.si-change-actions { display:flex; align-items:center; gap:4px; flex:none }
.si-source-link { display:inline-flex; align-items:center; height:24px; padding:0 6px; border-radius:var(--aui-radius-sm); color:var(--aui-muted); text-decoration:none }
.si-source-link:hover { background:var(--aui-control); color:var(--aui-ink) }
.si-zed-icon-link { width:24px; height:24px; padding:0; justify-content:center }
.si-zed-icon-link .icon { width:14px; height:14px }
.sc-diff-code { margin:0; padding:8px 0; border-radius:var(--aui-radius-sm); background:var(--aui-panel); overflow:auto; max-height:min(300px,40dvh); font:var(--aui-text-xs)/1.55 var(--font-mono); color:var(--aui-ink) }
.sc-diff-code code { display:flex; flex-direction:column; min-width:max-content }
.sc-diff-line { display:flex; gap:8px; padding:0 10px; white-space:pre }
.sc-diff-line[data-kind=add] { background:var(--ui-diff-add-bg) }
.sc-diff-line[data-kind=del] { background:var(--ui-diff-del-bg) }
.sc-diff-line[data-kind=hunk] { color:var(--aui-muted) }
.sc-diff-sign { width:1ch; flex:none; user-select:none; color:var(--aui-muted) }
.sc-diff-line[data-kind=add] .sc-diff-sign { color:var(--aui-success) }
.sc-diff-line[data-kind=del] .sc-diff-sign { color:var(--aui-danger) }
.sc-diff-empty { margin:0; padding:6px 10px; font-size:var(--aui-text-xs); color:var(--aui-muted) }
`
