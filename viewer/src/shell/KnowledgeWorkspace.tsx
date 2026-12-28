import {useMemo, useState} from 'react'
import {Badge, Button, EmptyState, IconButton, SegmentedControl, SplitPane, TextField, TreeView, type TreeNode} from '../ui'
import {Icon} from '../Icon'
import {tr} from '../i18n.ts'
import {SchemaOverview} from '../SchemaOverview'
import {nodeColor, nodeTypeLabel, type GlobalData} from '../globalTypes'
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
  onOpenCanvas: () => void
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
        icon: <Icon name="folder" />,
        openIcon: <Icon name="folderOpen" />,
        meta: child.count || undefined,
        children: child.children.size ? toNodes(child) : undefined,
      }))
  return [
    {
      id: '',
      label: tr('全部笔记'),
      icon: <Icon name="layers" />,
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
  onOpenCanvas,
  initialTab = 'explorer',
  explainPath,
}: KnowledgeWorkspaceProps) {
  const [tab, setTab] = useState<KnowledgeTab>(explainPath ? 'schema' : initialTab)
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

  return (
    <section className="stage" aria-label={tr('知识库与结构')}>
      <header className="stage-header">
        <div className="stage-title-group">
          <h1 className="stage-title">{tr('知识库')}</h1>
        </div>
        <div className="stage-center">
          <SegmentedControl<KnowledgeTab>
            aria-label={tr('知识库')}
            selected={tab}
            onSelect={setTab}
            items={[
              {id: 'explorer', label: tr('目录与视图')},
              {id: 'schema', label: tr('Schema 结构')},
            ]}
          />
        </div>
        <div className="stage-actions">
          <Button appearance="solid" onClick={onNewNote}>
            <Icon name="plus" />
            {tr('新建笔记')}
          </Button>
          <Button onClick={onOpenCanvas}>
            <Icon name="network" />
            {tr('在画布打开')}
          </Button>
        </div>
      </header>

      <div className="knowledge-workspace">
        {tab === 'explorer' ? (
          <SplitPane aria-label={tr('调整侧栏宽度')} initialPercent={26} maxPercent={55}>
            <aside className="know-sidebar" aria-label={tr('目录树')}>
              {views.length > 0 && (
                <>
                  <div className="know-section">
                    <span>{tr('快捷视图')}</span>
                    <span>{views.length}</span>
                  </div>
                  {views.map(v => (
                    <div key={v.name} className="know-view">
                      <button type="button" onClick={() => onEditView(v)}>
                        <Icon name={v.layout === 'kanban' ? 'kanban' : 'funnel'} />
                        <span>{v.name}</span>
                      </button>
                      {v.layout === 'kanban' && (
                        <IconButton size="sm" variant="ghost" label={tr('打开看板')} onClick={() => onBoard(v)} icon={<Icon name="kanban" />} />
                      )}
                    </div>
                  ))}
                </>
              )}
              <div className="know-section">
                <span>{tr('文件夹')}</span>
                <span>{data.nodes.length}</span>
              </div>
              <TreeView
                items={treeItems}
                defaultExpanded={['']}
                selected={folder}
                onSelect={id => selectFolder(id)}
                aria-label={tr('知识库文件夹')}
              />
            </aside>

            <div className="know-documents">
              <div className="know-doc-bar">
                <div style={{flex: 1, maxWidth: 380}}>
                  <TextField
                    placeholder={tr('过滤笔记')}
                    value={query}
                    onEdit={setQuery}
                    leading={<Icon name="search" />}
                    clearLabel={tr('清除筛选')}
                  />
                </div>
                {kind && (
                  <Badge state="info">{nodeTypeLabel(kind)}</Badge>
                )}
                <Badge>{filteredNotes.length}</Badge>
              </div>

              <div className="know-doc-list">
                {filteredNotes.length > 0 ? filteredNotes.slice(0, 300).map(node => (
                  <div key={node.path} className="know-doc-row">
                    <button type="button" className="know-doc-open" onClick={() => onOpenNote(node.path)}>
                      <i className="note-dot" style={{background: nodeColor(node)}} />
                      <span className="know-doc-title">{node.title || node.path}</span>
                      {node.node_type && node.node_type !== 'note' && (
                        <Badge>{nodeTypeLabel(node.node_type)}</Badge>
                      )}
                      <span className="know-doc-path">{node.path}</span>
                    </button>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      label={tr('查看局部关系')}
                      onClick={() => onFocusLocal(node.path)}
                      icon={<Icon name="focus" />}
                    />
                  </div>
                )) : (
                  <EmptyState
                    bare
                    icon={<Icon name="file" />}
                    title={tr('没有匹配的笔记')}
                    action={folder || kind || query ? (
                      <Button onClick={() => { selectFolder(''); setKind(''); setQuery('') }}>
                        {tr('清除筛选')}
                      </Button>
                    ) : undefined}
                  />
                )}
              </div>
            </div>
          </SplitPane>
        ) : (
          <SchemaOverview
            explainPath={explainPath}
            close={() => setTab('explorer')}
            filterEntity={nextKind => { setKind(nextKind); setTab('explorer') }}
            filterFolder={nextFolder => { selectFolder(nextFolder); setTab('explorer') }}
            runView={nextView => { onEditView(nextView) }}
          />
        )}
      </div>
    </section>
  )
}
