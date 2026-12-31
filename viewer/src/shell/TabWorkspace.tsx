import {useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {InlineToolbar, MarkRequest, MarkToolbar, type MarkTarget} from '../Annotations'
import {ExcerptProvider} from '../ExcerptPicker'
import {OutlineHost} from '../NoteOutline'
import {TabBody, type Board} from '../WalkLayer'
import {terminalName} from '../agentLabels'
import {inboxKey, type InboxRow} from '../inboxModel'
import {tr} from '../i18n'
import {Icon} from '../Icon'
import {isPdf, pdfTitle} from '../pdf'
import {useProjects} from '../ProjectControls'
import {Button, IconButton} from '../ui'
import {SessionInspector} from './SessionInspector'
import {SidebarSlot, useSidebarHost} from './SidebarSlot'
import {WorkspaceStart} from './WorkspaceStart'
import {sessionBadge} from './agentFeed'

type Props = {
  board: Board
  groups: ReactNode
  vaultHeading: ReactNode
  views: ReactNode
  collapsed: boolean
  rows: InboxRow[]
  stale: boolean
  refresh: () => void
  markTarget?: MarkTarget
  setMarkTarget: (target?: MarkTarget) => void
  onCanvas: () => void
  onLibrary: () => void
  onProjects: () => void
  session?: string
  setSession: (key?: string) => void
}

export const sessionTab = (row: InboxRow) => JSON.stringify([inboxKey(row.terminal), row.created_ms])

export function TabWorkspace({board, groups, vaultHeading, views, collapsed, rows, stale, refresh, markTarget, setMarkTarget,
  onCanvas, onLibrary, onProjects, session, setSession}: Props) {
  const {walk, cards, agents, links, revision, search} = board
  const {group, items} = walk
  const id = useId()
  const [toolbar, setToolbar] = useState<HTMLSpanElement | null>(null)
  const pane = useRef<HTMLElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const taskPaths = useProjects()?.taskPaths
  const opened = new Set(items.map(item => item.path))
  const sessions = rows.filter(row => row.terminal.group_id
    ? row.current_vault && row.terminal.group_id === group.id
    : opened.has(taskPaths?.get(row) ?? ''))
  const current = sessions.find(row => sessionTab(row) === session)
  const note = items.find(c => c.path === walk.active) ?? items.at(-1)
  const selected = current ? items.length + sessions.indexOf(current) : note ? items.indexOf(note) : sessions.length ? 0 : -1
  const activeSession = current ?? (!note ? sessions[0] : undefined)
  const title = (path: string) => cards.get(path)?.title || (isPdf(path) ? pdfTitle(path) : path.split('/').at(-1)!.replace(/\.md$/i, ''))
  const tabs = [...items.map(c => title(c.path)), ...sessions.map(r => terminalName(r.terminal))]
  const previous = useRef(walk.jump)
  useLayoutEffect(() => {
    if (walk.jump && walk.jump !== previous.current) setSession(undefined)
    previous.current = walk.jump
  }, [walk.jump, setSession])
  const hasTabs = !!tabs.length
  useLayoutEffect(() => {
    const el = strip.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const orient = () => {
      el.setAttribute('aria-orientation', getComputedStyle(el).flexDirection === 'column' ? 'vertical' : 'horizontal')
    }
    orient()
    const observer = new ResizeObserver(orient)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasTabs, collapsed])
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest', inline:'nearest'})
  }, [selected, items.length])
  function select(i: number) {
    if (i < items.length) {
      setSession(undefined)
      walk.locate(items[i].path)
    } else setSession(sessionTab(sessions[i - items.length]))
  }
  function close(i: number) {
    walk.close(items[i].path)
    requestAnimationFrame(() => {
      const next = strip.current?.querySelector<HTMLElement>('[aria-selected=true]') ??
        pane.current?.querySelector<HTMLElement>('.ws-start .stage-actions button')
      next?.focus()
    })
  }
  const sidebarHost = useSidebarHost()
  const docked = !collapsed && !!sidebarHost
  const marks = {target: markTarget?.group === group.id ? markTarget : undefined, open: walk.open,
    select: setMarkTarget, done: () => setMarkTarget(undefined), ask: agents?.askAboutMarks, shareNote: agents?.shareNote}
  return <section ref={pane} className="tab-workspace" aria-label={tr('工作区')}>
    <style>{styles}</style>
    <div className="tw-layout" data-collapsed={collapsed} data-docked={docked}>
      <SidebarSlot active={docked}>
        <aside className="tw-context" aria-label={tr('工作区导航')}>
          {vaultHeading}
          <div className="workspace-heading tw-heading">
            {groups}
            <Button className="tw-canvas" onClick={onCanvas}>{tr('无限画布')}</Button>
          </div>
          {hasTabs ? <div className="tw-tabs">
            <h2><span>{tr('标签页')}</span><em className="ui-meta">{tabs.length}</em></h2>
            <div className="tw-strip" ref={strip} role="tablist" aria-label={tr('工作区标签页')}>
              {tabs.map((name, i) => {
                const item = items[i], row = sessions[i - items.length]
                const active = i === selected
                const folder = item?.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : ''
                const badge = row ? sessionBadge(row) : undefined
                return <div key={item ? item.path : sessionTab(row)} className="tw-tab" data-current={active}>
                  <button role="tab" type="button" aria-selected={active} tabIndex={active ? 0 : -1}
                    id={id + '-tab-' + i} aria-controls={item || active ? id + '-panel-' + i : undefined} title={item?.path || name}
                    onClick={() => select(i)} onAuxClick={e => { if (item && e.button === 1) close(i) }}
                    onKeyDown={e => {
                      if (e.key === 'Delete' && item) { e.preventDefault(); close(i); return }
                      const next = {ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowDown: i + 1,
                        Home: 0, End: tabs.length - 1}[e.key]
                      if (next == null) return
                      e.preventDefault()
                      const index = (next + tabs.length) % tabs.length
                      select(index)
                      document.getElementById(id + '-tab-' + index)?.focus()
                    }}>
                    {row && badge?.live && !stale && <i className="agent-running" aria-hidden="true" />}
                    <span className="tw-tab-copy">
                      <span className="tw-tab-title">{name}</span>
                      {folder && <small className="tw-tab-sub ui-meta">{folder}</small>}
                      {row && <small className="tw-tab-sub">{tr('会话')} · {stale ? tr('已断开') : badge?.label}</small>}
                    </span>
                  </button>
                  {item && <IconButton className="row-actions" size="sm" icon={<Icon name="close" />}
                    label={tr('关闭 {0}', name)} onClick={() => close(i)}/>}
                </div>
              })}
            </div>
            <IconButton label={tr('打开笔记')} icon={<Icon name="plus" />} onClick={() => search()}/>
          </div> : null}
          {views}
        </aside>
      </SidebarSlot>
      {!hasTabs ? <WorkspaceStart board={board} onLibrary={onLibrary} onProjects={onProjects}/> :
        <div className="tw-body" key={group.id}>
          <ExcerptProvider board={board}>
            <OutlineHost card={activeSession ? undefined : note} locate={() => note && walk.locate(note.path)}>
              <MarkRequest value={marks}><InlineToolbar value={setToolbar}><MarkToolbar value={activeSession ? null : toolbar}>
                {items.map(({path, pdfPage}, i) => <article hidden={selected !== i} className="walk-card tw-reader"
                  key={path} data-note-path={path} data-active={selected === i}>
                  <TabBody groupId={group.id} id={id} index={i} path={path} pdfPage={pdfPage} active={selected === i}
                    selected={selected === i} walk={walk.commands} cards={cards} links={links} revision={revision} search={search}/>
                </article>)}
              </MarkToolbar></InlineToolbar></MarkRequest>
            </OutlineHost>
          </ExcerptProvider>
          {activeSession && agents && <div className="tw-session" role="tabpanel" id={id + '-panel-' + selected} aria-labelledby={id + '-tab-' + selected}>
            <SessionInspector key={sessionTab(activeSession)} row={activeSession} stale={stale} board={board} agents={agents} onRefresh={refresh}/>
          </div>}
        </div>}
    </div>
  </section>
}

const styles = `
.tab-workspace {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  container: tab-workspace / inline-size;
}
.tw-layout, .tw-context, .tw-body, .tw-session, .tw-heading, .tw-tabs, .tw-strip, .tw-tab, .tw-tab [role=tab], .tw-tools {
  display: flex;
  min-width: 0;
  min-height: 0;
}
.tw-layout, .tw-context, .tw-session { flex-direction: column; }
.tw-layout, .tw-body, .tw-session { flex: 1; }
.tw-context { position: relative; z-index: 2; flex: none; }
.tw-heading, .tw-tabs, .tw-strip, .tw-tab, .tw-tab [role=tab], .tw-tools { align-items: center; gap: 6px; }
.tw-heading { position: relative; padding-inline: var(--aui-inset); border-bottom: 0; }
.tw-heading .group-tabs { background: var(--aui-control); }
.tw-heading .group-tab { height: 30px; }
.tw-heading .group-tab[data-current=true] { background: var(--aui-segment); box-shadow: var(--aui-shadow-specular); }
.tw-heading .group-bar { overflow: visible; }
.tw-heading .group-select span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.tw-heading .group-jump[data-overflow=false] { display: none; }
.tw-heading .group-heading, .tw-heading .group-count, .tw-tabs h2,
.tw-context > :is(.vc-heading, .vc-views) { display: none; }
.tw-tabs { padding: 0 var(--aui-inset) 8px; }
.tw-strip { overflow: auto; scrollbar-width: thin; gap: 2px; }
.tw-tab { flex: none; max-width: min(290px, 65cqi); border-radius: var(--aui-radius); padding: 0 4px; gap: 0; color: var(--aui-muted); }
.tw-tab:is(:hover, :focus-within) { background: var(--aui-row-hover); color: var(--aui-ink); }
.tw-tab[data-current=true] { color: var(--aui-ink); font-weight: 500; background: var(--aui-selected); }
.tw-tab [role=tab] { padding-inline: 8px; height: 32px; font-size: var(--aui-text-sm); color: inherit; border-radius: var(--aui-radius); }
.tw-tab [role=tab]:hover { background: transparent; }
.tw-tab-copy { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.tw-tab-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tw-tab-sub { display: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--aui-muted); font-size: var(--aui-text-xs); line-height: 1.3; }
.tw-tab small { flex: none; color: var(--aui-muted); font-size: var(--aui-text-xs); }
.tw-body { position: relative; overflow: hidden; }
.tw-body .tw-reader { flex: 1; position: relative; min-width: 0; min-height: 0; border-radius: 0; box-shadow: none; }
.tw-body .tw-reader[hidden], .tw-tools:empty { display: none; }
.tw-session { max-width: var(--aui-flow); margin: 0 auto; width: 100%; }
.tw-tools { flex: none; color: var(--aui-muted); gap: 2px; margin-inline-end: 6px; }
.tw-tools > button { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--aui-radius); }
.tw-tools > button:enabled:hover { background: var(--aui-row-hover); color: var(--aui-ink); }
.tw-tools .icon { width: 14px; height: 14px; }
.tw-reader .card-content { background: var(--aui-surface); }
.tw-reader .card-tabs { padding-inline: var(--aui-inset); min-height: var(--aui-header); }
.tw-reader .note-tabs { display: flex; gap: 4px; background: var(--aui-control); border-radius: var(--aui-radius); padding: 3px; }
.tw-reader .note-tabs button { padding-inline: 10px; font-size: var(--aui-text-sm); border-radius: var(--aui-radius-sm); }
.tw-reader .note-tabs button[aria-selected=true] { color: var(--aui-ink); background: var(--aui-segment); box-shadow: var(--aui-shadow-specular); }
.tw-reader .card-tabs[data-reading=true] ~ .card-body-scroll { padding-top: var(--aui-gutter); }
@container workspace (width >= 960px) {
  .tw-layout[data-collapsed=false] { flex-direction: row; }
  .tw-layout[data-collapsed=false] .tw-context {
    width: var(--aui-nav-width);
    background: var(--aui-sidebar);
    padding: 12px 12px var(--aui-inset);
    gap: var(--aui-pane-gap);
    container: tw-pane / inline-size;
  }
}
@container tw-pane (width > 0px) {
  .tw-context > .vc-heading { display: flex; }
  .tw-context > .vc-views { display: block; }
  .tw-heading {
    flex-direction: column;
    flex: 0 1 auto;
    max-height: 50%;
    min-height: 122px;
    height: auto;
    align-items: stretch;
    gap: 0;
    background: transparent;
    padding: 0;
  }
  .tw-heading .group-bar, .tw-tabs {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    grid-template-rows: 30px minmax(0, 1fr);
    gap: 6px 2px;
    padding: 0;
    min-height: 0;
    flex: 0 1 auto;
  }
  .tw-heading .group-heading, .tw-tabs h2 {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-inline: 10px;
    color: var(--aui-muted);
    font-size: var(--aui-text-xs);
    font-weight: 500;
  }
  .tw-tabs h2 em { font-style: normal; color: var(--aui-muted); }
  .tw-heading .group-add-btn { grid-column: 3; grid-row: 1; }
  .tw-heading .workspace-history-button { grid-column: 2; grid-row: 1; }
  .tw-heading .group-tabs, .tw-strip {
    grid-column: 1 / -1;
    grid-row: 2;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    align-self: stretch;
    gap: var(--aui-row-gap);
    max-width: none;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    background: transparent;
    padding: 0;
    scrollbar-width: thin;
  }
  .tw-heading .group-tab, .tw-tab {
    max-width: 100%;
    min-height: 36px;
    height: auto;
    color: var(--aui-nav);
  }
  .tw-heading .group-tab[data-current=true], .tw-tab[data-current=true] {
    background: var(--ui-al-selected);
    color: var(--aui-ink);
    box-shadow: var(--ui-al-ring);
  }
  .tw-heading .group-select { width: 100%; height: 36px; padding-inline: 10px; }
  .tw-tab [role=tab] { width: 100%; min-height: 38px; height: auto; padding: 6px 10px; align-items: center; }
  .tw-tab-sub { display: block; }
  .tw-heading .group-count { display: block; margin-left: auto; font-variant-numeric: tabular-nums; }
  .tw-heading .group-notes.popover {
    width: 320px;
    top: 0;
    left: calc(100% + 8px);
    max-height: min(440px, 100dvh - 130px);
  }
  .tw-heading .tw-canvas {
    margin-top: var(--aui-row-gap);
    min-height: 32px;
    padding-inline: 10px;
    justify-content: flex-start;
    background: var(--aui-control);
    color: var(--aui-ink);
  }
  .tw-tabs > .ui-icbc { width: 26px; grid-column: 3; grid-row: 1; }
  .tw-tab { padding-inline: 0 4px; }
  .tw-tab [role=tab] { text-align: left; }
}
@container tab-workspace (width < 580px) {
  .tw-heading, .tw-tabs { padding-inline: 10px; }
}
@container tab-workspace (width < 540px) {
  .tw-heading { gap: 4px; min-height: 40px; padding: 4px 12px 2px; }
  .tw-tabs { padding: 2px 12px 6px; }
  .tw-tab { background: transparent; }
  .tw-tab[data-current=true] { background: var(--aui-control); }
  .tw-heading .group-tabs { min-width: 0; flex: 1; max-width: none; background: transparent; padding: 0; }
  .tw-heading .group-tab:not([data-current=true]) { display: none; }
  .tw-heading .group-tab[data-current=true] { max-width: 100%; background: transparent; box-shadow: none; }
  .tw-heading .group-select { padding-inline: 4px; font-size: var(--aui-text-base); font-weight: 500; }
  .tw-heading .group-jump[data-overflow=false] { display: grid; }
  .tw-heading .tw-canvas { flex: none; padding-inline: 8px; min-height: 30px; background: var(--aui-control); }
  .tw-heading .group-bar { display: grid; grid-template-columns: minmax(0, auto) auto 1fr auto auto; gap: 2px; }
  .tw-heading .group-jump { grid-column: 2; grid-row: 1; }
  .tw-heading .group-add-btn { grid-column: 4; grid-row: 1; }
  .tw-heading .workspace-history-button { grid-column: 5; grid-row: 1; }
}
@container tab-workspace (width < 285px) {
  .tw-heading { height: auto; padding-block: 8px; flex-wrap: wrap; }
  .tw-heading .group-bar { flex-basis: 100%; }
  .tw-heading .tw-canvas { margin-left: auto; }
}
@container note-card (width < 420px) {
  .tw-reader .card-tabs { padding: 6px 10px; gap: 6px; }
  .tw-reader .note-tabs button { padding-inline: 5px; }
}
`
