import {useView} from '../../src/store'
import {createRoot} from 'react-dom/client'
import {useState, useRef} from 'react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import App from '../../src/App'
import {CanvasReading} from '../../src/CardContent'
import GlobalCanvas from '../../src/GlobalCanvas'
import {Desk} from '../../src/desk'
import {WorkspaceHistory} from '../../src/HistoryDialog'
import {usePortableWorkspace} from '../../src/usePortableWorkspace'
import {defaults} from '../../src/writingPreferences'
import {useWalk} from '../../src/useWalk'
import {CommandPalette} from '../../src/Search'
import {registerPdf, requestWorkspacePdf} from '../../src/workspaceSearch'
import {useCanvasTerminals} from '../../src/useCanvasTerminals'
import {HerdrScreen, focusActiveTerminal, focusCanvasTerminalById} from '../../src/HerdrScreen'
import {TileControls} from '../../src/TileControls'
import {PdfTranslation} from '../../src/PdfTranslation'
import {PdfCard} from '../../src/PdfCard'
import {MarkToolbar} from '../../src/Annotations'
import {ExcerptProvider, ReceiveExcerpts, useExcerpts} from '../../src/ExcerptPicker'
import {destinationKey, pdfReferences} from '../../src/excerpt'
import {AuxiliarySettings, TextActions} from '../../src/AuxiliaryModel'
import '../../src/style.css'

// Keep the real editor, selection handlers and styles. Only the vault is in memory.
const desk = {root: 'demo', groupId: location.hash.slice(1), nodes: [], info: {aliases: {}, tags: [], views:[], relations:[]}, prefs: defaults, schema: {}}
let doc = {path: 'demo.md', title: 'Example', links: [], content: window.name}
window.getText = () => doc.content
const session = {
  snapshot: () => ({doc}), subscribe: () => () => {},
  replace(content) { doc = {...doc, content}; window.renderDoc(doc) },
  save() { window.name = doc.content },
}

function Example() {
  const [current, setDoc] = useState(doc)
  const cursor = useRef(0), panel = useRef(null)
  window.renderDoc = setDoc
  return <article className="walk-card" data-note-path="demo.md" style={{width:780,height:540,left:10,top:10,display:'block'}}>
    <div style={{textAlign: 'right'}}>
      <ReceiveExcerpts session={session} path={current.path} cursor={cursor} panel={panel} />
      <TextActions root={desk.root} panel={panel} />
    </div>
    <div ref={panel} tabIndex="0" className="card-body-scroll note-scroll" style={{height:520,overflowY:'auto'}}>
      <CanvasReading groupId={desk.groupId} current={current} session={session} visible cursor={cursor} cards={new Map()} paths={{outgoing:[], incoming:[]}} />
    </div>
  </article>
}

const group = {id: 'search', name: 'Kubernetes'}
const board = {walk:{root:desk.root, group, groups:[group], items:[{path:'book.pdf'}]},
  terminals:{items:[{id:'t',title:'Codex',cwd:'/kubernetes',program:'codex',machine:'devbox'}]}}
function TestSearch() {
  return <CommandPalette board={board} initialTag="" nodes={[]} nodeTypes={[]} revision={1}
    chooseWorkspace={hit => { window.hit = hit }} close={()=>{}} />
}

const live = {available:true, terminals:[{address:'devbox/t1', machine:'devbox', group_id:'retry', agent:'codex',program:'node'}]}
function TestTerminal() {
  const terminals = useCanvasTerminals('demo','retry',live,'demo\0retry',()=>[],()=>({x:0,y:0}))
  return <div id="terminal">{terminals.items[0]?.status}</div>
}

function TestScreen() {
  const [generation, replace] = useState(1)
  window.focusTerminal = focusActiveTerminal
  window.focusById = focusCanvasTerminalById
  return <div className="global-plot" style={{inset:0}}>
    <div className="walk-plane" style={{left:0,top:0,transform:'translateX(200vw)'}}>
      <article className="walk-card terminal-card" data-terminal-id="test" data-active="true" style={{width:460,height:320}}>
        <HerdrScreen id="test" generation={generation} save={()=>{}} autoFocus={false} />
      </article>
    </div>
    <button style={{position:'absolute',top:350}} onClick={()=>replace(generation+1)}>Reconnect</button>
  </div>
}

function TestPages() {
  const [page,setPage] = useState(1)
  const [active,setActive] = useState(true)
  const [open,setOpen] = useState(true)
  const reader = {page_text: n => n === 3 ? '' : 'Page ' + n + ' ' + 'a'.repeat(490) + ' end here'}
  return <div style={{width:430}}>
    <button onClick={() => setActive(!active)}>focus</button>
    {[1,2,3,4].map(n => <button key={n} onClick={() => setPage(n)}>P{n}</button>)}
    {open && <PdfTranslation root="demo" reader={reader} page={page} active={active} close={() => setOpen(false)} />}
  </div>
}

function TestPortable() {
  const walk = useWalk('merge')
  const portable = usePortableWorkspace(walk, {...desk, drafts: {unsaved: () => false},
    setIssue: message => { window.issue = message }}, {is_repo:false})
  window.walk = walk
  return <WorkspaceHistory walk={walk} portable={portable} cards={new Map()} terminals={{groups:{},items:[]}}
    initialTab="portable" close={()=>{}} />
}

function TestTiles() {
  const walk = useWalk('tiles')
  const terminals = useCanvasTerminals('tiles', walk.group.id, null, '', () => [], () => ({x:0,y:0}))
  window.walk = walk
  window.terms = terminals
  return <div style={{position:'relative',height:680}}>
    <div className="global-plot" style={{inset:0}}>
      <div className="canvas-toolbar" style={{top:610,bottom:'auto'}}>
        <div className="canvas-tools"><TileControls walk={walk} terminals={terminals} /></div>
      </div>
    </div>
  </div>
}

function TestCanvas() {
  const [settings, openSettings] = useState('')
  const walk = useWalk(desk.groupId)
  const note = {path:'demo.md',title:'Reading',node_type:'note'}
  const [draft] = useState(() => {
    const value = {doc:{...doc,content:['#selection', '#reading'].includes(location.hash) ? window.name : 'Scroll this note.\n\n'.repeat(100)}}
    return {...session, load(){}, check(){}, snapshot:()=>value}
  })
  const cards = new Map([[note.path,note]])
  const links = {incoming:new Map(),outgoing:new Map()}
  if (location.hash === '#reading') {
    cards.set('other.md', {path:'other.md', title:'Another note', node_type:'note'})
    links.incoming.set(note.path, ['other.md'])
  }
  const agents = location.hash === '#selection' ? {cards:[], shareNote:(_, anchor) => { window.sharedCode = anchor.quote }} : undefined
  return <Desk.Provider value={{...desk,root:walk.root,groupId:walk.group.id,drafts:{get:()=>draft},openSettings}}>
    <div style={{position:'relative',height:'calc(100dvh - 26px)'}}>
      <GlobalCanvas board={{walk,cards,links,revision:1,agents}} nodes={[note]} edges={[]} motion showGraph={false} />
    </div>
    {settings === 'auxiliary' && <aside className="settings-page" style={{position:'fixed',top:0,left:0,width:340,zIndex:10}}>
      <AuxiliarySettings root={walk.root} />
    </aside>}
  </Desk.Provider>
}

function TestBacklink() {
  window.linked = useExcerpts()?.backlink
  return null
}

function TestPdf() {
  const [toolbar, setToolbar] = useState(null)
  const [update, setUpdate] = useState({revision:1})
  window.changeNote = path => setUpdate(prev => ({revision:prev.revision + 1, changedPaths:new Set([path])}))
  window.askPdf = req => requestWorkspacePdf({root:'demo', group:'test', path:'book.pdf', navigate:false, ...req})
  const [page,setPage] = useState(1)
  const target = {path:'demo.md',title:'Demo'}
  const items = [target,{path:'book.pdf'}]
  const [visible, setVisible] = useState(items)
  window.showCards = paths => setVisible(items.filter(card => paths.includes(card.path)))
  const workspace = {walk:{items,visible,open:path => { window.opened = path },viewportCenter:{current:{width:1600,height:800}}},
    cards:new Map([[target.path,target]])}
  const drafts = {insertExcerpt:async (path,insert) => {
    const content = insert({path,content:'Original'})
    window.appended = content
    window.source = pdfReferences({path,content},'book.pdf').excerpts[0]
  }}
  return <Desk.Provider value={{...desk,...update,drafts,setIssue: message => { window.issue = message }}}><ExcerptProvider board={workspace}>
    <TestBacklink />
    {location.search === '?collect' && <Example />}
    <div style={{display:'flex',height:'90vh',width:location.search === '?collect'?'45vw':'96vw',marginLeft:location.search === '?collect'?'52vw':0}}>
    <MarkToolbar value={toolbar}>
      <PdfCard path="book.pdf" page={page} groupId="test" active onActivate={()=>{}} onPage={(_,n)=>setPage(n)} />
    </MarkToolbar>
    <div className="global-camera" style={{position:'fixed',bottom:10,left:'50%',translate:'-50% 0'}}>
      <span className="canvas-mark-tools" ref={setToolbar} />
    </div>
  </div></ExcerptProvider></Desk.Provider>
}

// The first view cannot be grouped. Neither eligible view declares a board layout.
function kanbanFixture(responses, history, agent) {
  const task = {path:'demo.md', title:'验证移列', entity:'task'}
  const params = new URLSearchParams(location.search)
  const batch = params.has('batch')
  const review = params.has('review')
  const briefing = params.has('briefing')
  const projects = params.has('projects')
  const root = params.has('shell') ? 'fixture-shell' : projects ? 'fixture-projects' : params.has('permission') ? 'fixture-permission' : briefing ? 'fixture-briefing' : 'fixture-kanban'
  const others = batch || params.has('tracking') ? [
    {path:'build.md', title:batch ? '核对构建' : '验证构建', entity:'task', value:batch ? 'todo' : 'in_progress', content_hash:'build.md-v1'},
    {path:'docs.md', title:batch ? '核对文档' : '整理文档', entity:'task', value:'todo', content_hash:'docs.md-v1'},
  ] : []
  if (review) others.push(
    {path:'build.md', title:'验证签名构建', entity:'task', value:'in_progress', content_hash:'build.md-v1'},
    {path:'docs.md', title:'更新安装文档', entity:'task', value:'in_progress', content_hash:'docs.md-v1'},
  )
  if (briefing) others.push(
    {path:'local.md', title:'核对发布日程', entity:'task', value:'blocked', content_hash:'local.md-v1'},
    {path:'running.md', title:'检查安装包', entity:'task', value:'in_progress', content_hash:'running.md-v1'},
  )
  if (params.has('blocked')) others.find(t => t.path === 'docs.md').dependencies = ['running.md']
  if (projects) others.push(
    {path:'ship.md',title:'发布安装包',entity:'task',value:'todo',content_hash:'ship-v1',dependencies:['running.md']},
    {path:'review.md',title:'检查更新日志',entity:'task',value:'todo',content_hash:'review-v1'},
  )
  if (params.has('stack')) {
    for (let i = 1; i <= 6; i++) others.push({path:'check-' + i + '.md', title:'检查项 ' + i, entity:'task', value:'todo'})
  }
  const tasks = [task, ...others]
  const status = {type:'enum', values:['todo','in_progress','done'], transitions:{todo:['in_progress'],in_progress:['done'],done:[]}}
  if (batch) status.transitions.in_progress.unshift('todo')
  if (briefing) status.transitions.done.push('in_progress')
  const schema = {entities:[{entity:'book',match:{}},{entity:'task',match:{},properties:{status}}]}
  const views = [{name:'Books',entity:'book'}, {name:'Tasks',entity:'task'}, {name:'Team',entity:'task',where:{status:'todo'}}]
  responses['/api/status'].root = root
  responses['/api/graph'].nodes = tasks.map(t => ({...t,node_type:'task'}))
  Object.assign(responses['/api/canvas/workspace'], {schema:JSON.stringify(schema),views})
  responses['/api/query'] = {items:tasks}
  responses['/api/canvas/view-paths'] = tasks.map(t => t.path)
  responses['/api/canvas/annotations'] = {path:task.path,items:[]}
  const note = {...task,links:[],content_hash:'v1',content:'---\nstatus: todo\n---\n# 验证移列\n'}
  const edits = []
  agent.created_ms = 1700000000000
  responses['/api/personal/execution'].created_ms = agent.created_ms
  const links = params.has('tracking') ? [
    ['demo.md',agent.id], ['demo.md','devbox/review-alpha-12345'],
    ['build.md','devbox/review-bravo-12345'], ['outside.md','devbox/t4'],
  ].map(([path,agent_id],i) => ({path,agent_id,machine:agent.machine,created_ms:agent.created_ms+i,state:agent.state})) : []
  const inspections = [], executions = {}
  if (review) {
    const now = Date.now()
    for (const [path, id, state, title, detail] of [
      // Only a local address exercises the Herdr focus endpoint. Remote addresses open the inbox.
      ['build.md',params.has('permission') ? 't8' : 'devbox/t8','permission','签名验证','签名验证需要访问本地钥匙串，等待授权后才能继续。'],
      ['build.md','devbox/t9','done','构建检查','已核对构建产物，三个平台的校验和均一致。'],
      ['docs.md','devbox/t10','done','文档检查','已补齐安装步骤并验证全部示例命令。'],
    ]) {
      const created_ms = agent.created_ms + links.length
      links.push({path,agent_id:id,machine:agent.machine,created_ms,state})
      const session = {id,provider:agent.provider,machine:agent.machine,herdr:true,created_ms,state,title,linked_note:path}
      executions[id] = {agent:session,created_ms,turn:2,observed_ms:now,detail,handoff_version:'1'.repeat(64),events:[
        {at:now-60000,kind:'status',state:'working',turn:2,title},
        {at:now,kind:state === 'permission' ? 'permission' : 'status',state,turn:2,title},
      ]}
      if (id === 'devbox/t10') executions[id].report = {scoped:true,completed:4,pending:0,failed:0,
        files:['docs/installation.md','README.md'],tests:[{runner:'go test',state:'completed'},{runner:'npm test',state:'completed'}]}
    }
    responses['/api/personal/agents'] = {agents:Object.values(executions).map(e => e.agent)}
  }
  if (projects) {
    for (const n of [11,12]) responses['/api/personal/agents'].agents.push({...agent,id:'devbox/t'+n,created_ms:agent.created_ms+n,state:'idle',title:'开发 '+n})
    responses['/api/agent/herdr/inbox'] = [{current_vault:true,terminal:{group_id:'test',address:'devbox/t8',turn:2,state:'live'}}]
    if (params.has('firstApproval')) {
      const execution = executions['devbox/t8']
      const inbox = responses['/api/agent/herdr/inbox'][0]
      execution.pid = 34
      responses['/api/agent/herdr'] = {available:true,terminals:[],machines:[{name:agent.machine,state:'connected'}]}
      responses['/api/mcp/status'].clients = responses['/api/agent/herdr'].machines
      Object.assign(inbox,{created_ms:execution.created_ms,kind:'permission',message:execution.detail})
      Object.assign(inbox.terminal,{title:'签名授权',status:'blocked',pid:execution.pid,machine:agent.machine})
    }
  }
  const batches = [], created = [], attached = []
  window.kanban = {note,created,attached,edits,links,batches,inspections,executions,others,inspectionConflict:false,focus:[]}
  return (path, init) => {
    if (params.has('workspaceTest') && path.startsWith('/api/note?')) {
      const target = new URL(path, location.origin).searchParams.get('path')
      const item = tasks.find(t => t.path === target)
      if (item) return Response.json({...item, links:[], content:'# ' + item.title + '\n\n核对三个平台的签名、安装包和更新日志。\n\n## 验收记录\n\n构建产物校验和一致，等待发布确认。'})
    }
    if (path === '/api/agent/herdr/focus') {
      window.kanban.focus.push(JSON.parse(init.body))
      return window.kanban.focusError ? Response.json({error:'missing app'}, {status:500}) : Response.json({ok:true})
    }
    if (projects && path === '/api/personal/plan/validate') {
      const {notes} = JSON.parse(init.body)
      window.kanban.planChecks = notes
      return Response.json({invalid_path:notes.find(note=>note.path.startsWith('notes/'))?.path || ''})
    }
    if (projects && path === '/api/canvas/create') {
      const {note} = JSON.parse(init.body)
      created.push(note)
      return Response.json({path:note.path,content_hash:'created'})
    }
    if (projects && path === '/api/agent/start') {
      const req = JSON.parse(init.body)
      attached.push(req)
      return Response.json({...req,generation:7})
    }
    if (path === '/api/personal/tracking') {
      const request = JSON.parse(init.body)
      if (request.root !== root) return Response.json({error:'unexpected vault'}, {status:400})
      if (request.projects && window.kanban.projectError) return Response.json({error:'offline'}, {status:503})
      if (request.projects) return Response.json({links,projects:{'release.md':'客户端发布'},
        tasks:others.map(t=>({...t,project:'release.md',modified:Date.now()}))})
      if (request.briefing) {
        if (window.kanban.briefingError) return Response.json({error:'cannot read tracking'}, {status:503})
        const completed = others.filter(item => item.value === 'done' && request.previous?.includes(item.path))
        const active=others.filter(item => item.value !== 'done' && (item.value !== 'todo' || links.some(link=>link.path===item.path)))
        return Response.json({links,completed,tasks:active.map(item=>({...item,
          waiting:item.dependencies?.some(p=>!others.some(t=>t.path===p && t.value==='done'))}))})
      }
      return Response.json({links})
    }
    if (briefing && (path === '/api/note?path=local.md' || path === '/api/note?path=local.md&root=' + root)) return Response.json({path:'local.md',title:'核对发布日程',
      content:'# 核对发布日程',content_hash:'local.md-v1',entity:'task',links:[]})
    if (review && path.startsWith('/api/personal/execution?')) {
      const id = new URL(path,location.origin).searchParams.get('id')
      return executions[id] ? Response.json(executions[id]) : Response.json({error:'unknown session'}, {status:404})
    }
    if (path === '/api/personal/tracking/execution') {
      const req = JSON.parse(init.body)
      inspections.push(req)
      const link = links.find(l => l.agent_id === req.agent_id)
      if (init.method !== 'POST' || req.root !== root || !link || req.path !== link.path ||
          req.machine !== link.machine || req.created_ms !== link.created_ms || window.kanban.inspectionConflict) {
        return Response.json({error:'跟进记录已变化，请刷新看板'}, {status:409})
      }
      const respond = () => {
        const data = executions[req.agent_id]
        if (!req.review) return Response.json(data)
        const peers = links.filter(row => row.path === req.path)
        if (peers.length !== req.review.length || peers.some(row => !req.review.some(peer =>
          row.agent_id === peer.agent_id && row.machine === peer.machine && row.created_ms === peer.created_ms))) {
          return Response.json({error:'tracking changed'}, {status:409})
        }
        const pending = peers.find(row => {
          const result = executions[row.agent_id]
          return result.agent.state !== 'done' || result.exit_code
        })
        const review_sessions = pending ? undefined : peers.map(row => ({
          agent_id: row.agent_id, machine: row.machine, created_ms: row.created_ms, turn: executions[row.agent_id].turn || 1,
        }))
        return Response.json({...data, verified: !pending, pending: pending?.agent_id, review_sessions})
      }
      if (window.kanban.pauseRead) return new Promise(resolve => {
        window.kanban.resumeRead = () => resolve(respond())
      })
      return respond()
    }
    if (projects && path.split('?')[0] === '/api/personal/chat' && !init.method) {
      return Response.json(history)
    }
    if (path.split('?')[0] === '/api/personal/chat' && init.method === 'POST') {
      const {request_id,agent_id,message,board_follow} = JSON.parse(init.body)
      const time = new Date().toISOString()
      const user = {role:'user',id:projects ? 'project-'+request_id : 'board-turn',request_id,agent_id,content:message,time,status:'running'}
      history.messages.push(user)
      if (projects) {
        window.kanban.receipt = (id, tracked) => {
          const sent = history.messages.find(m=>m.agent_id===id && m.role==='user')
          sent.status = tracked ? 'done' : 'error'
          history.messages.push({role:'assistant',id:'receipt-'+id,turn_id:sent.id,time,status:sent.status,
            host_snapshot:true,content:tracked ? '已送达' : '任务笔记已变化',
            tools:[{name:'host_resume',state:'completed'},{name:'host_track',state:tracked ? 'completed' : 'failed'}]})
        }
      }
      window.kanban.finish = () => {
        if (board_follow) links.push({path:task.path,agent_id:agent.id,machine:agent.machine,
          created_ms:agent.created_ms,state:agent.state,progress:agent.progress,sync_status:board_follow.sync_status})
        const reply = {role:'assistant',id:'receipt',turn_id:user.id,time,content:'已发送',status:'done',host_snapshot:true}
        user.status = 'done'
        history.messages.push(reply)
        window.emitPersonal('message', reply)
        window.emitPersonal('state', {state:'idle',active_turn_id:'',activity:'',queued_count:0})
      }
      return Response.json({...history,user_message:user,status:'running',state:'working',active_turn_id:user.id}, {status:202})
    }
    if (path === '/api/personal/tracking/stop') {
      links.length = 0
      return Response.json({ok:true})
    }
    if (path === '/api/note?path=demo.md') return Response.json(note)
    if (path === '/api/canvas/board') {
      const {note:request} = JSON.parse(init.body)
      const value = /^status: (.+)$/m.exec(note.content)[1]
      const where = views.find(v => v.name === request.view.name).where
      const cards = [{...task,value,content_hash:batch ? note.content_hash : undefined}, ...others]
      return Response.json(cards.filter(item => !where || request.all_values || item.value === where.status))
    }
    if (path === '/api/canvas/board-move') {
      const request = JSON.parse(init.body)
      batches.push(request)
      const {field, moves} = request.note
      const rows = moves.map(move => others.find(card => card.path === move.path))
      if ((!batch && !review) || init.method !== 'POST' || request.root !== root || field !== 'status' ||
          moves.some((move, i) => !rows[i] || rows[i].entity !== move.entity || rows[i].value !== move.from ||
            rows[i].content_hash !== move.expected_hash || !status.transitions[move.from].includes(move.to))) {
        return Response.json({error:'unexpected board move'}, {status:409})
      }
      const results = rows.map((card, i) => {
        card.value = moves[i].to
        card.content_hash = card.path + '-v' + (batches.length + 1)
        return {path:card.path,content_hash:card.content_hash,updated:true}
      })
      return Response.json({results})
    }
    if (path === '/api/canvas/edit') {
      const {root:target,note:edit} = JSON.parse(init.body)
      edits.push(edit)
      if (target !== root || edit.path !== task.path || edit.expected_hash !== note.content_hash) {
        return Response.json({conflict:{current_content:note.content,content_hash:note.content_hash}})
      }
      note.content = edit.content
      note.content_hash = 'v' + (edits.length + 1)
      return Response.json({content_hash:note.content_hash})
    }
  }
}

let app = <Example />
if (location.hash === '#personal') {
  if (!new URLSearchParams(location.search).has('workspaceTest')) useView.getState().setMode('command')
  // Exercise the real launcher, canvas and conversation without a vault or model.
  window.WUWEI_API_ORIGIN = ''
  const time = new Date().toISOString()
  const agent = {id:'devbox/t8',machine:'devbox',title:'界面回归',state:'working',provider:'codex',herdr:true,progress:40}
  const history = location.search === '?queue' ? {
    state:'working',active_turn_id:'active',queued_count:2,activity:'notes',streaming_text:'正在整理记录',messages:[
      {id:'active',role:'user',content:'整理会议记录',status:'running',time},
      {id:'summary',role:'user',content:'列出关键决定',status:'queued',time},
      {id:'tasks',role:'user',content:'提取本周的待办事项和对应负责人',status:'queued',time},
    ],
  } : {state:'idle',active_turn_id:'',queued_count:0,activity:'',streaming_text:'',messages:[
    {id:'u',role:'user',content:'Question',status:'done',time},
    {id:'a',turn_id:'u',role:'assistant',content:'Answer',status:'done',time},
  ]}
  window.EventSource = class extends EventTarget {
    constructor(url) {
      super()
      if (url.split('?')[0].endsWith('/personal/events')) {
        window.emitPersonal = (type, data) => this.dispatchEvent(new MessageEvent(type, {data:JSON.stringify(data)}))
        queueMicrotask(() => window.emitPersonal('snapshot', history))
      }
    }
    close() {}
  }
  const responses = {
    '/api/status': {root:'/demo',name:'Demo',vectors:{},revision:1},
    '/api/graph': {nodes:[{title:'Demo',path:'demo.md'}],edges:[]},
    '/api/canvas/workspace': {aliases:{},folders:[],tags:[],schema:'',views:[],relations:[]},
    '/api/workspace/actions': [], '/api/agent/herdr/inbox': [], '/api/agent/providers': [],
    '/api/mcp/status': {available:true,clients:[{name:agent.machine,state:'connected'}]},
    '/api/agent/herdr': {available:true,terminals:[],machines:[{name:agent.machine,state:'connected'}]},
    '/api/agent/usage': {checked_at:time,providers:[
      {provider:'codex',name:'Codex',installed:true,status:'ok',plan:'Pro',updated_at:time,
        credits:'47778.35',tokens_today:0,tokens_total:106075,context_window:258400,
        buckets:[{id:'short',window:'5h',remaining_percent:80},{id:'week',window:'weekly',remaining_percent:0}]},
      {provider:'gemini',name:'Gemini CLI',installed:true,status:'local_only',buckets:[{id:'day',window:'24h'}]},
    ]},
    '/api/personal/config': {config:{ignored_paths:[]}}, '/api/personal/skills': {skills:[]},
    '/api/personal/agents': {agents:[agent]},
    '/api/personal/execution': {agent,turn:2,observed_ms:Date.now(),detail:'正在验证移动布局',
      events:[{kind:'status',state:'working',at:Date.now()}],controls:{version:'v1',pause:true,fork:'brief'}},
  }
  if (location.search === '?activity') {
    const now = Date.now()
    responses['/api/personal/config'].local_bot_clis = {codex:false,claude:false,gemini:false,agy:false}
    responses['/api/mcp/status'].clients[0].metrics = {sample_ms:now,agents:{codex:{installed:true}}}
    responses['/api/mcp/status'].clients.push({name:'older',state:'connected',transport:'ws',bot_upgrade_required:true,
      metrics:{sample_ms:now,agents:{codex:{installed:true}}}})
    responses['/api/agent/herdr'].machines.push({local:true, host:'vm-0-8-ubuntu', name:'local'})
    history.messages[0].content = '你好'
    Object.assign(history.messages[1], {status:'error', content:'', error:'Herdr 智能体不可用 · herdr:codex'})
    responses['/api/agent/herdr/inbox'] = [{current_vault:true, created_ms:now-15000,
      terminal:{title:'排查对话异常', address:agent.id, machine:agent.machine, agent:'codex', pid:42, state:'live', status:'working'}}]
    responses['/api/personal/execution'] = {agent, created_ms:now-15000, pid:42, observed_ms:now,
      events:[{kind:'status', turn:1, at:now-14000, state:'working'}],
      replies:[{at:now-12000, text:'我会检查服务状态，确认这台机器能否启动 Codex。'}],
      tools:[
        {name:'exec', state:'completed', started_ms:now-9000, completed_ms:now-8200,
          args:'text(await tools.exec_command({cmd:"git status --short; cat AGENT.md"}))', output:'clean'},
        {name:'exec', state:'completed', started_ms:now-7300, completed_ms:now-5110,
          args:"await eval(load('shell'))(`rg -n 'herdrProviders' internal/acp`)"},
        {name:'exec', state:'started', started_ms:now-2300,
          args:"await eval(load('shell'))(`ssh -o BatchMode=yes cloud 'systemctl status wuwei'`)"},
      ]}
  }
  const fixture = new URLSearchParams(location.search).has('kanban') ? kanbanFixture(responses, history, agent) : undefined
  if (new URLSearchParams(location.search).has('shell')) {
    const longPath = 'projects/company/tencent/datalink/unifyQuery/00.esMappingCache.md'
    const attachment = {path: 'Books/Kubernetes in Action, Second Edition — Chapter 12.md', title: 'Kubernetes 读书笔记', node_type: 'note'}
    responses['/api/graph'].nodes.push(attachment)
    responses['/api/note'] = {...attachment, links: [], content_hash: 'book-v1', content: '# Kubernetes 读书笔记'}
    responses['/api/git/status'] = {is_repo: true, available: true, branch: 'main', files: []}
    const workflows = [{
      id: 'release', name: '每周发布检查', enabled: true, trigger: {type: 'schedule', cron: '0 9 * * 1'},
      actions: [{id: 'review', type: 'agent_prompt', agent: 'codex', prompt: '核对发布日志'}],
    }]
    responses['/api/workflows'] = {workflows, content_hash: 'release-v1', recent: [], scheduled: [], yaml: JSON.stringify({workflows})}
    const sessions = [
      ['核对索引映射', ''],
      ['验证安装包', '已核对构建日志和检查结果'],
      ['检查数据同步', '/srv/workspaces/services/sync'],
      ['更新发布记录', '已补齐三个平台的安装步骤'],
      ['整理阅读笔记', attachment.path],
      ['复核变更', '检查目录与筛选器的键盘导航'],
      ['部署测试环境', '服务已就绪'],
      ['检查本地仓库', '/Users/yk/work/wuwei'],
      ['同步项目文档', '已将变更写入工作区'],
      ['校验配置', 'config/deployment/production/settings.yaml'],
    ]
    responses['/api/agent/herdr/inbox'] = Array.from({length: 40}, (_, i) => ({
      current_vault: true, message: sessions[i]?.[1] ?? '已核对构建日志和检查结果',
      terminal: {title: sessions[i]?.[0] ?? '验证安装包 ' + (i + 1), group_id: 'test', address: 'local/t' + i,
        cwd: i === 0 ? longPath : '/Users/yk/work/wuwei', machine: i % 2 ? 'vm-0-8-ubuntu' : 'local',
        state: i < 20 ? 'live' : 'finished', status: i === 0 ? 'working' : 'done'},
    }))
    responses['/api/graph'].nodes.push({path: longPath, title: '索引映射与缓存', node_type: 'note'})
    responses['/api/graph'].nodes.push({
      path: '团队/产品研发与设计规范/Release.md', title: '跨平台应用桌面布局与无障碍检查记录', node_type: 'note',
    })
    responses['/api/canvas/workspace'].views.push({name: '需要跟进的项目任务与会议记录', entity: 'task'})
    responses['/api/canvas/schema'] = {
      has_root_schema: false, enforce_lint: false, entity_counts: {}, folder_counts: {'.': 5, projects: 1, Books: 1, 团队: 1},
      total_notes: responses['/api/graph'].nodes.length, fallback_note_count: 0,
      entities: [], properties: [], relations: [], hierarchies: [], guidelines: [], files: [],
      views: responses['/api/canvas/workspace'].views, ignore_paths: [], raw_root_yaml: '',
    }
  }
  if (new URLSearchParams(location.search).has('workspaceTest')) {
    const session = responses['/api/agent/herdr/inbox'][0]
    session.terminal.group_id = 'release'
    const {links, others} = window.kanban
    others.find(t => t.path === 'docs.md').value = 'done'
    others.find(t => t.path === 'local.md').value = 'todo'
    links.push({path:'running.md',agent_id:'devbox/t33',machine:'devbox',created_ms:83,state:'working',progress:65})
    responses['/api/agent/herdr/inbox'].push(
      {current_vault:true,created_ms:81,message:'正在检查自动更新和签名', terminal:{title:'发布验证',address:'devbox/t31',
        machine:'devbox',group_id:'release',status:'working',state:'live'}},
      {current_vault:true,created_ms:83,message:'正在核对 Windows 和 macOS 的安装包校验和', terminal:{title:'构建验证',address:'devbox/t33',agent:'codex',
        machine:'devbox',group_id:'release',status:'working',state:'live'}},
      {current_vault:false,created_ms:links.find(l => l.agent_id === 'devbox/t10').created_ms,message:'已补齐安装步骤并验证示例命令', terminal:{title:'文档整理',address:'devbox/t10',
        machine:'devbox',status:'done',state:'live'}},
      {current_vault:true,created_ms:98,message:'已更新发布说明', terminal:{title:'新会话',address:'devbox/t9',
        machine:'devbox',group_id:'default',status:'done',state:'live'}})
    const group = (id,name) => ({id,name,items:[],hops:[],color:0,snapshots:[]})
    const notes = group('default','笔记')
    notes.items.push({path:'book.pdf',x:0,y:0,w:540,h:720})
    responses['/api/workspace/portable'] = {content_hash:'one',content:JSON.stringify({version:1,selected:'default',
      groups:[notes, group('release','发布检查')]})}
    responses['/api/canvas/pdf-file'] = 'document'
    responses['/api/canvas/pdf-index'] = {notes:[],hits:[]}
  }
  if (new URLSearchParams(location.search).has('agentFlow')) {
    const action = {type:'agent_prompt',agent:'codex',prompt:'核对发布日志'}
    const workflows = [
      {id:'release',name:'每周发布检查',enabled:true,trigger:{type:'schedule',cron:'0 9 * * 1'},actions:[action]},
      {id:'sync',name:'文档同步',enabled:true,trigger:{type:'schedule',cron:'0 7 * * 1'},actions:[action]},
    ]
    const record = {id:'review',workflow_id:'release',causation_id:'release-run',time,depth:0,path:'running.md',
      terminal:'devbox/t33',action,status:'running'}
    const recent = [record, {...record,id:'sync',workflow_id:'sync',causation_id:'sync-run',status:'blocked',
      terminal:'devbox/t31',output:'Allow access to the release folder?'}]
    responses['/api/workflows'] = {workflows,recent,scheduled:[],content_hash:'agent-flow',yaml:JSON.stringify({workflows})}
    const sessions = responses['/api/agent/herdr/inbox']
    const docs = sessions.find(r => r.terminal.address === 'devbox/t10')
    docs.terminal.pid = 55
    sessions.find(r => r.terminal.address === record.terminal).terminal.pid = 56
    sessions.push({current_vault:true,created_ms:125,machine_state:'connected',message:'已核对本地索引',
      terminal:{title:'索引检查',address:'t5',agent:'codex',pid:122,status:'done',group_id:'default',state:'live'}})
    window.kanban.executions['devbox/t33'] = {
      agent:{id:'devbox/t33',machine:'devbox',provider:'codex',herdr:true,state:'working',progress:65},
      created_ms:83,turn:2,observed_ms:Date.now(),events:[],detail:'正在核对 Windows 和 macOS 的安装包校验和',
      replies:[{at:Date.now()-3000,text:'Linux 安装包已通过签名检查。'}]}
    window.agentFlow = {recent,sessions,bindings:[]}
  }
  window.requests = []
  window.personalWrites = []
  const fetchAsset = window.fetch.bind(window)
  window.fetch = async (path, init = {}) => {
    if (path instanceof URL) return fetchAsset(path, init)
    window.requests.push(path)
    if (path === '/api/agent/herdr/bind' && window.agentFlow) {
      const req = JSON.parse(init.body)
      window.agentFlow.bindings.push(req)
      const row = window.agentFlow.sessions.find(r => r.terminal.address === req.terminal)
      row.current_vault = true
      Object.assign(row.terminal,{group_id:req.group_id,vault:req.vault_root})
      return Response.json(row.terminal)
    }
    if (path === '/api/workspace/portable' && responses[path]) {
      const req = JSON.parse(init.body)
      if (req.content) responses[path] = {content_hash:'saved',content:req.content}
      return Response.json(responses[path])
    }
    const trackingRead = path === '/api/personal/tracking' || path === '/api/personal/tracking/execution' || path === '/api/personal/plan/validate'
    if (path.startsWith('/api/personal/') && !trackingRead && init.method === 'POST') {
      const body = JSON.parse(init.body)
      window.personalWrites.push({path, body})
      if (path === '/api/personal/queue/cancel') return Response.json({ok:true,turn_id:body.turn_id,queued_count:1})
    }
    return fixture?.(path, init) ?? Response.json(responses[path.split('?')[0]] ?? {})
  }
  app = <App />
} else if (location.hash === '#merge' || location.hash === '#web-layout') {
  const card = path => ({path,x:0,y:0,w:320,h:400})
  if (!localStorage.getItem('wuwei.walk.v2.merge')) {
    const group = {id:'device',name:'Reading',color:0,dockCollapsed:false,
      scope:{folder:'',query:'',kind:'',relation:'',connected:false,trail:[]},
      walk:{items:[card('a.md'),card('b.md')],hops:[],history:['a.md','b.md'],index:1}}
    localStorage.setItem('wuwei.walk.v2.merge', JSON.stringify({groups:[group],selected:group.id}))
  }
  window.vault = {version:1,selected:'vault',groups:[{id:'vault',name:'Reading',color:1,
    items:[card('b.md'),card('c.md')],hops:[],snapshots:[]}]}
  if (location.hash === '#web-layout') {
    window.WUWEI_API_ORIGIN = ''
    const key = 'fixture.file'
    window.writes = []
    window.disk = () => JSON.parse(localStorage.getItem(key) || 'null') || {content:JSON.stringify(window.vault),content_hash:'base'}
    window.changeDisk = data => localStorage.setItem(key, JSON.stringify({
      content:JSON.stringify(data),content_hash:'rev-' + Math.random(),
    }))
    window.fetch = async (path, init) => {
      if (path !== '/api/workspace/portable') return Response.json({})
      const request = JSON.parse(init.body)
      if (!request.content) {
        const read = window.disk()
        if (window.holdRead) await new Promise(done => { window.finishRead = done; window.holdRead = false })
        return Response.json(read)
      }
      if (window.offline) throw Error('offline')
      window.writes.push({...request, keepalive:init.keepalive})
      if (window.hold) await new Promise(done => { window.resume = done; window.hold = false })
      if (request.expected_hash !== window.disk().content_hash) return Response.json({error:'changed'}, {status:409})
      window.changeDisk(JSON.parse(request.content))
      return Response.json(window.disk())
    }
  }
  app = <TestPortable />
} else if (location.hash === '#selection') {
  localStorage.setItem('wuwei.walk.v1.selection', JSON.stringify({items:[
    {path:'book.pdf',x:-452,y:-200,w:440,h:400}, {path:'demo.md',x:12,y:-200,w:440,h:400},
  ],hops:[{from:'book.pdf',to:'demo.md'}],history:['demo.md'],index:0}))
  app = <TestCanvas />
} else if (location.hash === '#reading') {
  localStorage.setItem('wuwei.walk.v1.reading',JSON.stringify({items:[{path:'demo.md',x:-424,y:-326,w:848,h:652}],
    hops:[],history:['demo.md'],index:0}))
  app = <TestCanvas />
} else if (location.hash === '#scroll') {
  localStorage.setItem('wuwei.walk.v1.scroll',JSON.stringify({items:[{path:'demo.md',x:-220,y:-200,w:440,h:400}],
    hops:[],history:['demo.md'],index:0}))
  app = <TestCanvas />
} else if (location.hash === '#tiles') {
  const term = {terminal:'shell',machine:'',w:380,h:400,x:400,y:0}
  localStorage.setItem('wuwei.canvas-terms.v2.tiles.default', JSON.stringify([term]))
  app = <TestTiles />
} else if (location.hash === '#navigation') {
  localStorage.setItem(destinationKey(desk.root, desk.groupId), JSON.stringify({path:'demo.md',plain:true}))
  app = <TestPdf />
} else if (location.hash === '#pages') {
  app = <TestPages />
} else if (location.hash === '#search') {
  registerPdf('demo','search','book.pdf',{pages:2, text:n => n === 2 ? 'Kubernetes\nruns applications' : ''})
  localStorage.setItem('wuwei.mark.path.["demo","demo.md"]', '1')
  app = <TestSearch />
} else if (location.hash === '#screen') {
  app = <TestScreen />
} else if (location.hash === '#retry') {
  localStorage.setItem('wuwei.canvas-terms.v2.demo.retry',JSON.stringify([{terminal:'devbox/t1',machine:'devbox'}]))
  app = <TestTerminal />
}

createRoot(document.getElementById('app')).render(
  <QueryClientProvider client={new QueryClient()}><Desk.Provider value={desk}>{app}</Desk.Provider></QueryClientProvider>
)
