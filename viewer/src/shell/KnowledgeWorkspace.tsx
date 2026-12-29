import {useMemo, useState} from 'react'
import {NotePreview} from './NotePreview'
import {Button, EmptyState, IconButton, PathLabel, TextField, TreeView, type TreeNode} from '../ui'
import {Icon} from '../Icon'
import {tr} from '../i18n.ts'
import {SchemaOverview} from '../SchemaOverview'
import {nodeTypeLabel, type GlobalData} from '../globalTypes'
import type {SchemaView} from '../vault'

type KnowledgeTab = 'explorer' | 'schema'

export interface KnowledgeWorkspaceProps {
  data: GlobalData
  folders: string[]
  views: SchemaView[]
  folder: string
  kind: string
  selectFolder: (folder: string) => void
  setKind: (kind: string) => void
  onOpenNote: (path: string) => void
  onFocusLocal: (path: string) => void
  onBoard: (view: SchemaView) => void
  onEditView: (view: SchemaView) => void
  onNewNote: () => void
  onWorkspace: () => void
  initialTab?: KnowledgeTab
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
      id: '',
      label: tr('全部笔记'),
      meta: data.nodes.length,
      children: root.children.size ? toNodes(root) : undefined,
    },
  ]
}

export function KnowledgeWorkspace({
  data,
  folders,
  views,
  folder,
  kind,
  selectFolder,
  setKind,
  onOpenNote,
  onFocusLocal,
  onBoard,
  onEditView,
  onNewNote,
  onWorkspace,
  initialTab = 'explorer',
  explainPath,
}: KnowledgeWorkspaceProps) {
  const [tab, setTab] = useState<KnowledgeTab>(explainPath ? 'schema' : initialTab)
  const [preview, setPreview] = useState('')
  const [query, setQuery] = useState('')
  const treeItems = useMemo(() => buildFolderTree(data, folders), [data, folders])

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase()
    return data.nodes
      .filter(n => {
        if (folder && !n.path.startsWith(folder)) return false
        if (kind && n.node_type !== kind) return false
        if (q && !(n.title || '').toLowerCase().includes(q) && !n.path.toLowerCase().includes(q)) return false
        return true
      })
      .sort((a, b) => (a.title || a.path).localeCompare(b.title || b.path))
  }, [data.nodes, folder, kind, query])

  const [limit,setLimit] = useState(80)
  const [browse,setBrowse] = useState(false)
  const [reading,setReading] = useState(false)
  function back() {
    setReading(false)
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.know-doc-open[aria-current=true]')?.focus())
  }
  const current = preview || filteredNotes[0]?.path
  function reset() {
    setReading(false)
    setLimit(80)
    setPreview('')
  }
  function read(path:string) {
    setReading(true)
    setPreview(path)
  }
  function clear() {
    reset()
    selectFolder('')
    setKind('')
    setQuery('')
  }
  return <section className="stage" aria-label={tr('知识库与结构')}>
    {tab === 'schema' ? <SchemaOverview
      explainPath={explainPath}
      close={() => setTab('explorer')}
      filterEntity={nextKind => {clear(); setKind(nextKind); setTab('explorer')}}
      filterFolder={nextFolder => {clear(); selectFolder(nextFolder); setTab('explorer')}}
      runView={onEditView}
    /> : <div className="knowledge-workspace" data-reading={reading}>
      <aside className="know-sidebar" aria-label={tr('目录树')}>
        <header className="editorial-header">
          <h1>{tr('知识库')}</h1>
          <IconButton label={tr('新建笔记')} onClick={onNewNote} icon={<Icon name="plus"/>}/>
        </header>
        <TextField placeholder={tr('过滤笔记')} value={query} onEdit={text => {reset(); setQuery(text)}}
          leading={<Icon name="search"/>} clearLabel={tr('清除筛选')}/>
        <div className="know-modes">
          <Button aria-expanded={browse} onClick={() => setBrowse(!browse)}>{tr('目录与视图')}</Button>
          <Button onClick={() => setTab('schema')}>{tr('Schema 结构')}</Button>
        </div>
        {browse && <div className="know-tree">
          <TreeView items={treeItems} defaultExpanded={['']} selected={folder}
            onSelect={id => {reset(); selectFolder(id); setBrowse(false)}} aria-label={tr('知识库文件夹')}/>
          {!!views.length && <h2>{tr('快捷视图')}</h2>}
          {views.map(v => <div key={v.name} className="know-view">
            <button type="button" onClick={() => onEditView(v)}>{v.name}</button>
            {v.layout === 'kanban' && <IconButton className="row-actions" size="sm" label={tr('打开看板')}
              onClick={() => onBoard(v)} icon={<Icon name="kanban"/>}/>}
          </div>)}
        </div>}
        <div className="know-filter">
          {folder ? <PathLabel path={folder}/> : kind ? nodeTypeLabel(kind) : tr('全部笔记')}
          <code className="ui-meta">{filteredNotes.length}</code>
          {(folder || kind) && <IconButton label={tr('清除筛选')} onClick={clear} icon={<Icon name="close"/>}/>}
        </div>
        <div className="know-doc-list" key={JSON.stringify([folder,kind,query])} onKeyDown={e => {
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
              onClick={() => read(node.path)} onDoubleClick={() => onOpenNote(node.path)}>
              <span className="know-doc-title" title={node.title || node.path}>{node.title || node.path.split('/').at(-1)}</span>
              <PathLabel className="know-doc-path" path={node.path}/>
            </button>
            <div className="row-actions">
              <IconButton label={tr('查看局部关系')} size="sm" onClick={() => onFocusLocal(node.path)} icon={<Icon name="focus"/>}/>
            </div>
          </div>)}
          {filteredNotes.length > limit && <Button onClick={() => setLimit(limit + 80)}>
            {tr('显示更多（还剩 {0} 篇）',filteredNotes.length-limit)}
          </Button>}
          {!filteredNotes.length && <EmptyState bare icon={null} role="status" title={tr('没有匹配的笔记')}
            action={folder || kind || query ? <Button onClick={clear}>{tr('清除筛选')}</Button> : <Button onClick={onNewNote}>{tr('新建笔记')}</Button>}/>}
        </div>
      </aside>
      <div className="know-reader" tabIndex={-1} onKeyDown={e => {
        if (e.key === 'Escape') {e.stopPropagation();back()}
      }}>
        <div className="know-toolbar">
          <Button className="know-back" onClick={back}>{tr('返回')}</Button>
          <Button onClick={onWorkspace}>{tr('工作区')}</Button>
          {current && <Button variant="accent" onClick={() => onOpenNote(current)}>{tr('打开笔记')}</Button>}
        </div>
        {current && <NotePreview key={current} path={current} open={read}/>}
      </div>
    </div>}
  </section>
}
