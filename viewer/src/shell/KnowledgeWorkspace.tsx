import {useId, useMemo, useRef, useState, type ReactNode} from 'react'
import {NotePreview} from './NotePreview'
import {SidebarSlot, useSidebarHost} from './SidebarSlot'
import {Button, EmptyState, IconButton, PathLabel, TextField, TreeView, type TreeNode} from '../ui'
import {Icon} from '../Icon'
import {getLocale, tr} from '../i18n.ts'
import {SchemaOverview} from '../SchemaOverview'
import {nodeTypeLabel, type GlobalData} from '../globalTypes'
import type {SchemaView} from '../vault'

type KnowledgeTab = 'explorer' | 'schema'
const pageSize = 80

export interface KnowledgeWorkspaceProps {
  data: GlobalData
  folders: string[]
  vaultHeading: ReactNode
  views: ReactNode
  collapsed: boolean
  folder: string
  kind: string
  selectFolder: (folder: string) => void
  setKind: (kind: string) => void
  onOpenNote: (path: string) => void
  onFocusLocal: (path: string) => void
  onEditView: (view: SchemaView) => void
  onNewNote: () => void
  tab: KnowledgeTab
  setTab: (tab: KnowledgeTab) => void
  explainPath?: string
}

function buildFolderTree(data: GlobalData, folders: string[]): TreeNode[] {
  interface Dir {
    name: string
    path: string
    count: number
    children: Map<string, Dir>
  }
  const root: Dir = {name: '', path: '', count: data.nodes.length, children: new Map()}
  for (const item of [...data.nodes, ...folders.map(path => ({path}))]) {
    let cur = root
    for (const part of item.path.split('/').slice(0, -1)) {
      if (!part) continue
      const nextPath = cur.path + part + '/'
      let child = cur.children.get(part)
      if (!child) {
        child = {name: part, path: nextPath, count: 0, children: new Map()}
        cur.children.set(part, child)
      }
      if (!item.path.endsWith('/')) child.count++
      cur = child
    }
  }
  const toNodes = (dir: Dir): TreeNode[] =>
    [...dir.children.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(child => ({
        id: child.path,
        label: child.name,
        meta: child.count || undefined,
        children: child.children.size ? toNodes(child) : undefined,
      }))
  return [
    {
      id: '/',
      label: tr('全部笔记'),
      meta: data.nodes.length,
      children: root.children.size ? toNodes(root) : undefined,
    },
  ]
}

export function KnowledgeWorkspace({
  data,
  folders,
  vaultHeading,
  views,
  collapsed,
  folder,
  kind,
  selectFolder,
  setKind,
  onOpenNote,
  onFocusLocal,
  onEditView,
  onNewNote,
  tab,
  setTab,
  explainPath,
}: KnowledgeWorkspaceProps) {
  const [preview, setPreview] = useState('')
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState('name')
  const [limit, setLimit] = useState(pageSize)
  const [browse, setBrowse] = useState(false)
  const [reading, setReading] = useState(false)
  const browserId = useId()
  const browseButton = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const reader = useRef<HTMLDivElement>(null)
  const locale = getLocale()
  const treeItems = useMemo(() => buildFolderTree(data, folders), [data, folders])

  const filteredNotes = useMemo(() => {
    const names = new Intl.Collator(locale, {numeric: true})
    const q = query.trim().toLowerCase()
    return data.nodes
      .filter(n => {
        if (folder && !n.path.startsWith(folder)) return false
        if (kind && n.node_type !== kind) return false
        if (q && !(n.title || '').toLowerCase().includes(q) && !n.path.toLowerCase().includes(q)) return false
        return true
      })
      .sort((a, b) => (order === 'name' && names.compare(a.title || a.path, b.title || b.path)) ||
        names.compare(a.path, b.path))
  }, [data.nodes, folder, kind, query, order, locale])

  const index = preview ? Math.max(0, filteredNotes.findIndex(note => note.path === preview)) : 0
  const current = filteredNotes[index]?.path
  const filtered = !!(folder || kind || query.trim())
  function currentRow() {
    return list.current?.querySelector<HTMLButtonElement>('.know-doc-open[aria-current=true]')
  }
  function focusList() {
    const target = currentRow() ?? list.current?.querySelector<HTMLButtonElement>('.know-doc-open')
    target?.focus()
  }
  function back() {
    setReading(false)
    requestAnimationFrame(focusList)
  }
  function reset() {
    setReading(false)
    setLimit(pageSize)
    setPreview('')
  }
  function read(path: string, keyboard = false) {
    setReading(true)
    setPreview(path)
    requestAnimationFrame(() => {
      if (keyboard || !list.current?.offsetWidth) reader.current?.focus({preventScroll: true})
    })
  }
  function step(next: number) {
    const item = filteredNotes[next]
    if (!item) return
    if (next >= limit) setLimit(next + pageSize)
    setPreview(item.path)
    requestAnimationFrame(() => currentRow()?.scrollIntoView({block: 'nearest'}))
  }
  function closeBrowser() {
    setBrowse(false)
    browseButton.current?.focus()
  }
  function clear() {
    reset()
    setBrowse(false)
    selectFolder('')
    setKind('')
    setQuery('')
    requestAnimationFrame(() => list.current?.closest('.know-sidebar')?.querySelector('input')?.focus())
  }
  const sidebarHost = useSidebarHost()
  const docked = !collapsed && !!sidebarHost
  const topFolders = treeItems[0]?.children ?? []
  const treePanel = <div id={browserId} className="know-tree" data-expanded={browse || docked}>
    {vaultHeading}
    <div className="know-folders">
      <h2>{tr('文件夹')}</h2>
      <TreeView items={treeItems} guides={false} defaultExpanded={['/']} selected={folder || '/'}
        onSelect={id => {
          reset()
          selectFolder(id === '/' ? '' : id)
          if (tab !== 'explorer') setTab('explorer')
          if (browseButton.current?.offsetWidth) closeBrowser()
        }} aria-label={tr('知识库文件夹')}/>
    </div>
    {views}
    <Button className="know-schema" aria-current={tab === 'schema' ? 'page' : undefined}
      onClick={() => setTab(tab === 'schema' ? 'explorer' : 'schema')}>{tr('Schema 结构')}</Button>
  </div>
  return <section className="stage" aria-label={tr('知识库与结构')}>
    {docked && <SidebarSlot active>{treePanel}</SidebarSlot>}
    {tab === 'schema' ? <SchemaOverview
      explainPath={explainPath}
      close={() => setTab('explorer')}
      filterEntity={nextKind => {clear(); setKind(nextKind); setTab('explorer')}}
      filterFolder={nextFolder => {clear(); selectFolder(nextFolder); setTab('explorer')}}
      runView={onEditView}
    /> : <div className="knowledge-workspace" data-collapsed={collapsed} data-docked={docked} data-reading={reading && !!current} data-empty={!current}>
      <aside className="know-sidebar" aria-label={tr('笔记列表')} onKeyDown={event => {
        if (event.key === 'Escape' && browse && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          closeBrowser()
        }
      }}>
        <header className="editorial-header">
          <h1>{tr('知识库')}</h1>
          <Button onClick={onNewNote}>{tr('新建笔记')}</Button>
        </header>
        <TextField type="search" aria-label={tr('过滤笔记')} placeholder={tr('名称或路径')} value={query}
          onEdit={text => {reset(); setQuery(text)}} onKeyDown={event => {
            if (!filteredNotes.length || event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              focusList()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              read(filteredNotes[0].path, true)
            }
          }}
          leading={<Icon name="search"/>} clearLabel={tr('清除筛选')}/>
        <div className="know-modes">
          <Button ref={browseButton} aria-expanded={browse} aria-controls={browserId}
            onClick={() => setBrowse(!browse)}>{tr('目录与视图')}<Icon name={browse ? 'up' : 'down'}/></Button>
          <Button onClick={() => setTab('schema')}>{tr('Schema 结构')}</Button>
        </div>
        {topFolders.length > 0 && <div className="know-folders-bar" role="group" aria-label={tr('文件夹')}>
          <button type="button" className="know-folder-btn" aria-pressed={!folder && !kind}
            onClick={() => { reset(); selectFolder(''); setKind('') }}>
            <span>{tr('全部')}</span><em className="ui-meta">{data.nodes.length}</em>
          </button>
          {topFolders.map(child => (
            <button key={child.id} type="button" className="know-folder-btn" aria-pressed={folder === child.id}
              onClick={() => { reset(); selectFolder(folder === child.id ? '' : child.id) }}>
              <span>{child.label}/</span>{child.meta != null && <em className="ui-meta">{child.meta}</em>}
            </button>
          ))}
        </div>}
        {!docked && treePanel}
        <div className="know-filter">
          {folder ? <PathLabel path={folder}/> : <span>{kind ? nodeTypeLabel(kind) : tr('全部笔记')}</span>}
          <code className="ui-meta" role="status" aria-label={tr('{0} 篇笔记', filteredNotes.length)}>{filteredNotes.length}</code>
          {(folder || kind) && <IconButton label={tr('清除筛选')} onClick={clear} icon={<Icon name="close"/>}/>}
          <select value={order} aria-label={tr('笔记排序')} onChange={e => {reset(); setOrder(e.target.value)}}>
            <option value="name">{tr('按名称')}</option>
            <option value="path">{tr('按路径')}</option>
          </select>
        </div>
        <div className="know-doc-list" ref={list} key={JSON.stringify([folder,kind,query,order])} onKeyDown={e => {
          if (!(e.target instanceof HTMLElement) || !e.target.matches('.know-doc-open')) return
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.know-doc-open'))
          const at = items.indexOf(e.target as HTMLButtonElement)
          const next = {ArrowUp:at-1,ArrowDown:at+1,Home:0,End:items.length-1}[e.key]
          if (next == null || !items[next]) return
          e.preventDefault()
          items[next].focus()
          setPreview(filteredNotes[next].path)
        }}>
          {filteredNotes.slice(0,limit).map(node => <div key={node.path} className="know-doc-row" data-current={node.path === current}>
            <button type="button" className="know-doc-open" aria-current={node.path === current || undefined}
              aria-keyshortcuts="Control+Enter Meta+Enter" onKeyDown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onOpenNote(node.path) }
              }}
              onClick={e => read(node.path, !e.detail)} onDoubleClick={() => onOpenNote(node.path)}>
              <span className="know-doc-title" title={node.title || node.path}>{node.title || node.path.split('/').at(-1)}</span>
              <PathLabel className="know-doc-path" path={node.path}/>
            </button>
            <div className="row-actions">
              <IconButton label={tr('查看局部关系')} size="sm" onClick={() => onFocusLocal(node.path)} icon={<Icon name="focus"/>}/>
            </div>
          </div>)}
          {filteredNotes.length > limit && <Button onClick={() => setLimit(limit + pageSize)}>
            {tr('显示更多（还剩 {0} 篇）',filteredNotes.length-limit)}
          </Button>}
        </div>
      </aside>
      {!current ? <EmptyState bare className="know-empty" icon={null} role="status"
        title={filtered ? tr('没有匹配的笔记') : tr('还没有已索引的笔记')}
        action={filtered ? <Button onClick={clear}>{tr('清除筛选')}</Button> : <Button onClick={onNewNote}>{tr('新建第一篇笔记')}</Button>}/>
      : <section className="know-reader" ref={reader} aria-label={tr('笔记内容')} tabIndex={-1} onKeyDown={e => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {e.stopPropagation();back()}
      }}>
        <div className="know-toolbar">
          <Button className="know-back" onClick={back}>{tr('返回列表')}</Button>
          <PathLabel path={current}/>
          {index >= 0 && filteredNotes.length > 1 && <div className="know-step">
            <IconButton label={tr('上一篇笔记')} aria-disabled={index === 0} onClick={() => step(index-1)} icon={<Icon name="left"/>}/>
            <IconButton label={tr('下一篇笔记')} aria-disabled={index === filteredNotes.length-1} onClick={() => step(index+1)} icon={<Icon name="right"/>}/>
            <code className="know-step-count ui-meta">{index + 1} / {filteredNotes.length}</code>
          </div>}
          <Button className="know-local-btn" onClick={() => onFocusLocal(current)}>{tr('局部关系')}</Button>
          <Button variant="accent" onClick={() => onOpenNote(current)}>{tr('打开笔记')}</Button>
        </div>
        <NotePreview key={current} path={current} open={read} showPath={false}/>
      </section>}
    </div>}
  </section>
}
