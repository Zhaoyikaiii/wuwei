import {useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {MarkRequest, MarkToolbar, type MarkTarget} from '../Annotations'
import {ExcerptProvider} from '../ExcerptPicker'
import {OutlineHost} from '../NoteOutline'
import {TabBody, type Board} from '../WalkLayer'
import {terminalName} from '../agentLabels'
import {groupLabel} from '../groupState'
import {inboxKey, type InboxRow} from '../inboxModel'
import {tr} from '../i18n'
import {Icon} from '../Icon'
import {isPdf, pdfTitle} from '../pdf'
import {useProjects} from '../ProjectControls'
import {Button, IconButton} from '../ui'
import {SessionInspector} from './SessionInspector'
import {sessionBadge} from './agentFeed'

type Props = {
  board: Board
  groups: ReactNode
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

export function TabWorkspace({board, groups, rows, stale, refresh, markTarget, setMarkTarget,
  onCanvas, onLibrary, onProjects, session, setSession}: Props) {
  const {walk, cards, agents, links, revision, search} = board
  const {group, items} = walk
  const id = useId()
  const [toolbar, setToolbar] = useState<HTMLSpanElement | null>(null)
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
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus())
  }
  const marks = {target: markTarget?.group === group.id ? markTarget : undefined, open: walk.open,
    select: setMarkTarget, done: () => setMarkTarget(undefined), ask: agents?.askAboutMarks, shareNote: agents?.shareNote}
  return <section className="tab-workspace" aria-label={tr('工作区')}>
    <style>{styles}</style>
    <div className="workspace-heading tw-heading">
      {groups}
      <span className="tw-tools" ref={setToolbar} />
      <Button onClick={onCanvas}>{tr('无限画布')}</Button>
    </div>
    {tabs.length > 0 && <div className="tw-tabs">
      <div className="tw-strip" ref={strip} role="tablist" aria-label={tr('工作区标签页')}>
        {tabs.map((name, i) => {
          const item = items[i], row = sessions[i - items.length]
          const active = i === selected
          return <div key={item ? item.path : sessionTab(row)} className="tw-tab" data-current={active}>
            <button role="tab" type="button" aria-selected={active} tabIndex={active ? 0 : -1}
              id={id + '-tab-' + i} aria-controls={item || active ? id + '-panel-' + i : undefined} title={item?.path || name}
              onClick={() => select(i)} onAuxClick={e => { if (item && e.button === 1) close(i) }}
              onKeyDown={e => {
                if (e.key === 'Delete' && item) { e.preventDefault(); close(i); return }
                const next = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1}[e.key]
                if (next == null) return
                e.preventDefault()
                const index = (next + tabs.length) % tabs.length
                select(index)
                document.getElementById(id + '-tab-' + index)?.focus()
              }}>
              {row && <small>{tr('会话')}</small>}<span>{name}</span>
              {row && <small>{stale ? tr('已断开') : sessionBadge(row).label}</small>}
            </button>
            {item && <IconButton className="row-actions" size="sm" icon={<Icon name="close" />}
              label={tr('关闭 {0}', name)} onClick={() => close(i)}/>}
          </div>
        })}
      </div>
      <IconButton label={tr('打开笔记')} icon={<Icon name="plus" />} onClick={search}/>
    </div>}
    <div className="tw-body">
      <ExcerptProvider board={board}>
        <OutlineHost card={activeSession ? undefined : note} locate={() => note && walk.locate(note.path)}>
          <MarkRequest value={marks}><MarkToolbar value={activeSession ? null : toolbar}>
            {items.map(({path, pdfPage}, i) => <article hidden={selected !== i} className="walk-card tw-reader"
              key={path} data-note-path={path} data-active={selected === i}>
              <TabBody groupId={group.id} id={id} index={i} path={path} pdfPage={pdfPage} active={selected === i}
                selected={selected === i} walk={walk.commands} cards={cards} links={links} revision={revision} search={search}/>
            </article>)}
          </MarkToolbar></MarkRequest>
        </OutlineHost>
      </ExcerptProvider>
      {activeSession && agents && <div className="tw-session" role="tabpanel" id={id + '-panel-' + selected} aria-labelledby={id + '-tab-' + selected}>
        <SessionInspector key={sessionTab(activeSession)} row={activeSession} stale={stale} board={board} agents={agents} onRefresh={refresh}/>
      </div>}
      {!tabs.length && <div className="tw-empty">
        <h1>{groupLabel(group)}</h1>
        <p>{tr('当前工作区尚未打开任何笔记。')}</p>
        <div><Button variant="accent" onClick={search}>{tr('打开笔记')}</Button>
          <Button variant="subtle" onClick={onLibrary}>{tr('知识库')}</Button>
          <Button onClick={onProjects}>{tr('项目与任务')}</Button></div>
      </div>}
    </div>
  </section>
}

const styles = `
.tab-workspace { display:flex; flex:1; flex-direction:column; min-width:0; min-height:0; container:tab-workspace / inline-size; background:var(--aui-surface) }
.tw-heading,.tw-tabs,.tw-strip,.tw-tab,.tw-tab [role=tab],.tw-tools,.tw-empty > div { display:flex; align-items:center; min-width:0; gap:6px }
.tw-heading { padding:0 var(--aui-inset) }
.tw-tabs { padding:6px var(--aui-inset); background:var(--ui-mc-canvas) }
.tw-strip { overflow:auto; scrollbar-width:thin; gap:2px }
.tw-tab { flex:none; max-width:min(290px,65cqi); border-radius:var(--aui-radius-sm); padding:0 4px; gap:0; color:var(--aui-muted) }
.tw-tab:is(:hover,:focus-within){background:var(--ui-mc-sunken); color:var(--aui-ink)}
.tw-tab[data-current=true] { color:var(--ui-mc-nav-workspace-ink); background:var(--ui-mc-nav-workspace-bg) }
.tw-tab[data-current=true] .row-actions { opacity:1 }
.tw-tab [role=tab] { padding:0 8px; height:30px; font-size:var(--aui-text-sm); color:inherit }
.tw-tab [role=tab] span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.tw-tab small { flex:none; color:var(--aui-muted); font-size:var(--aui-text-xs) }
.tw-body,.tw-session { flex:1; position:relative; display:flex; min-height:0; min-width:0; overflow:hidden }
.tw-body .tw-reader { flex:1; position:relative; min-width:0; min-height:0; border-radius:0; box-shadow:none }
.tw-body .tw-reader[hidden] { display:none }
.tw-session { flex-direction:column; max-width:var(--aui-flow); margin:0 auto; width:100% }
.tw-empty { margin:auto; padding:var(--aui-space); text-align:center; max-width:440px }
.tw-empty h1 { font-size:24px; font-weight:600; letter-spacing:-0.025em; color:var(--aui-ink); overflow-wrap:anywhere }
.tw-empty p { margin:8px 0 24px; font-size:var(--aui-text-sm); color:var(--aui-muted); line-height:1.55 }
.tw-empty > div { justify-content:center; flex-wrap:wrap; gap:8px }
@container tab-workspace (max-width:580px) {
 .tw-heading,.tw-tabs { padding-inline:10px }
 .tw-tools { display:none }
}
`
