import {useMemo, useState, useSyncExternalStore} from 'react'
import {getLocale, tr} from '../i18n'
import {Icon} from '../Icon'
import {Button, PathLabel, SegmentedControl} from '../ui'
import type {Board} from '../WalkLayer'
import {readVisits, subscribeVisits, visitsSnapshot, type Visits} from '../workspaceHistory'

type Props = {
  board: Board
  onLibrary: () => void
  onProjects: () => void
}
type Entry = {path: string; time?: number}
type Section = {name: string; entries: Entry[]}

function history(raw: string | null, cards: Board['cards']): Visits {
  try {
    const visits = readVisits(raw)
    const existing = (entries: Visits['opened']) => {
      const seen = new Set<string>()
      return entries.filter(({path, time}) => {
        if (seen.has(path) || !cards.has(path) || Number.isNaN(new Date(time).valueOf())) return false
        seen.add(path)
        return true
      })
    }
    return {opened: existing(visits.opened), closed: existing(visits.closed)}
  } catch {
    return {opened: [], closed: []}
  }
}

function sections(entries: Entry[], cards: Board['cards'], showLibrary: boolean): Section[] {
  if (showLibrary) {
    const first: Entry[] = []
    for (const path of cards.keys()) {
      first.push({path})
      if (first.length === 12) break
    }
    return first.length ? [{name: tr('知识库'), entries: first}] : []
  }
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.valueOf()
  const yesterday = midnight.setDate(midnight.getDate() - 1)
  const groups: Section[] = [tr('今天'), tr('昨天'), tr('更早')].map(name => ({name, entries: []}))
  for (const entry of entries) {
    const time = entry.time ?? 0
    groups[time >= today ? 0 : time >= yesterday ? 1 : 2].entries.push(entry)
  }
  return groups.filter(group => group.entries.length)
}

export function WorkspaceStart({board: {cards, walk, search, create}, onLibrary, onProjects}: Props) {
  const [tab, setTab] = useState<keyof Visits>('opened')
  const raw = useSyncExternalStore(subscribeVisits, () => visitsSnapshot(walk.root))
  const visits = useMemo(() => history(raw, cards), [raw, cards])
  const locale = getLocale()
  const dates = useMemo(() => new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }), [locale])
  const hasHistory = !!(visits.opened.length || visits.closed.length)
  const groups = sections(visits[tab], cards, !hasHistory)
  return <div className="ws-start">
    <style>{styles}</style>
    <header className="editorial-header">
      <h1>{tr('工作区')}</h1>
      <div className="stage-actions">
        <Button onClick={() => search()}>{tr('打开笔记')}</Button>
        <Button variant="accent" onClick={() => create()}>{tr('新建笔记')}</Button>
      </div>
    </header>
    <section className="ws-list" aria-label={tr('笔记列表')}>
      <div className="ws-list-heading">
        {hasHistory && <SegmentedControl aria-label={tr('工作区历史')} selected={tab} onSelect={setTab}
          items={[{id: 'opened', label: tr('最近访问')}, {id: 'closed', label: tr('最近关闭')}]}/>}
        <Button onClick={onLibrary}>{tr('浏览知识库')}</Button>
      </div>
      {groups.map(group => <details className="ws-group" key={tab + group.name} open>
        <summary>
          <Icon name="down"/>
          <span>{group.name}</span>
          <span className="ui-meta">{group.entries.length}</span>
        </summary>
        {group.entries.map(({path, time}) => <button className="ws-note" type="button" key={path}
          onClick={() => walk.open(path)}>
          <span className="ws-title">{cards.get(path)?.title || path.split('/').at(-1)}</span>
          <PathLabel path={path}/>
          {time !== undefined && <time dateTime={new Date(time).toISOString()}
            title={new Date(time).toLocaleString(locale)}>{dates.format(time)}</time>}
        </button>)}
      </details>)}
      {!groups.length && <div className="ws-empty" role="status">
        {hasHistory ? tr('暂无记录') : <>
          <p>{tr('还没有已索引的笔记')}</p>
          <Button onClick={onProjects}>{tr('项目与任务')}</Button>
        </>}
      </div>}
    </section>
  </div>
}

const styles = `
.ws-start {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 0 var(--aui-gutter) var(--aui-space);
  container: ws-start / inline-size;
}
.ws-start > :is(.editorial-header, .ws-list) {
  margin-inline: auto;
  width: min(100%, var(--aui-list));
}
.ws-list { margin-top: var(--aui-pane-gap); }
.ws-list-heading, .ws-empty { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ws-list-heading { margin-bottom: var(--aui-inset); }
.ws-list-heading > .ui-btn { margin-left: auto; }
.ws-group { margin-top: var(--aui-inset); }
.ws-group summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  min-height: 36px;
  background: var(--aui-panel);
  color: var(--aui-ink);
  font-weight: 500;
  border-radius: var(--aui-radius);
}
.ws-group summary::-webkit-details-marker { display: none; }
.ws-group summary .icon { height: 12px; width: 12px; color: var(--aui-muted); }
.ws-group:not([open]) summary .icon { transform: rotate(-90deg); }
.ws-group summary:hover { background: var(--aui-row-hover); }
.ws-group summary:focus-visible { outline: none; box-shadow: var(--aui-shadow-focus); }
.ws-group .ui-meta { font-weight: 400; color: var(--aui-muted); }
.ws-note {
  display: grid;
  width: 100%;
  margin-top: var(--aui-row-gap);
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) 112px;
  align-items: center;
  gap: var(--aui-inset);
  text-align: left;
  min-height: 44px;
  padding: 8px 12px 8px 32px;
  border-radius: var(--aui-radius);
}
.ws-note:not(:has(time)) .ui-path { grid-column: 2 / -1; }
.ws-title { font-size: var(--aui-text-base); overflow-wrap: anywhere; }
.ws-note:is(:hover, :focus-visible) { background: var(--aui-row-hover); }
.ws-note time, .ws-empty { color: var(--aui-muted); }
.ws-note time { white-space: nowrap; justify-self: end; }
.ws-empty { margin-top: var(--aui-section-gap); justify-content: center; }
@container tab-workspace (width < 740px) {
  .ws-start { padding-inline: var(--aui-inset); }
}
@container ws-start (width < 660px) {
  .ws-note { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; padding-inline: 12px; }
  .ws-note .ui-path, .ws-note:not(:has(time)) .ui-path { grid-column: 1 / -1; }
  .ws-note time { grid-area: 1 / 2; }
}
@container ws-start (width < 360px) {
  .ws-note time { grid-area: auto; grid-column: 1 / -1; }
  .ws-title { grid-column: 1 / -1; }
  .ws-start :is(.stage-actions, .ws-list-heading) { flex-wrap: wrap; gap: 6px; }
  .ws-start .ui-btn { padding-inline: 8px; }
}
`
