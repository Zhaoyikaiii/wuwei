import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {AgentTools} from '../../src/ToolCallRow'
import {DecisionInbox} from '../../src/ui/DecisionInbox'
import {TraceWaterfall} from '../../src/TraceWaterfall'
import {UsageMeter} from '../../src/UsageMeter'
import {VaultProblems} from '../../src/VaultProblems'
import {Desk, type useDesk} from '../../src/desk'
import {setLanguage} from '../../src/i18n'
import '../../src/style.css'

setLanguage('zh-CN')
const client = new QueryClient()
const start = Date.now() - 900
const record = {
  id:'review', path:'docs/release.md', workflow_id:'review', causation_id:'run-23',
  depth:0, time:new Date(start).toISOString(), status:'applied', duration_ms:800,
  target:'Review', action:{type:'agent_prompt',prompt:'Review release notes'},
}
const branch = {...record, id:'links', depth:1, parent_id:record.id, time:new Date(start+200).toISOString(),
  duration_ms:400,target:'Check links'}
const request = {id:'edit',title:'Edit release notes',detail:'docs/release.md\n- Draft\n+ Reviewed'}
const desk = {
  root:'fixture', setDiagnostic:() => {}, canvasOpen:(path:string) => {location.hash = path},
  drafts:{
    hasPending:() => false,
    editSavedNote(path:string, edit:(doc:{content_hash:string})=>string) {
      const content = edit({content_hash:document.body.dataset.revision || 'original'})
      document.body.dataset.saved = JSON.stringify({path,content})
    },
  },
} as unknown as ReturnType<typeof useDesk>

function Workbench() {
  const [finished, finish] = useState(false)
  const [prompt, pending] = useState(true)
  const [retry, setRetry] = useState('')
  return <main style={{padding:8,display:'grid',gap:8,gridTemplateColumns:'minmax(0,1fr)',background:'var(--aui-surface)'}}>
    <AgentTools tools={[
      {id:'a',name:'read_file',input:'{"path":"docs/release.md"}',is_wuwei_mcp:false,
        status:finished ? 'completed':'running',started:start,finished:finished ? start+1810 : undefined},
      {id:'b',name:'exec_command',input:'{"cmd":"go test ./..."}',output:'exit 1',status:'failed',
        is_wuwei_mcp:false,started:start,finished:start+510},
    ]} retry={async text => {setRetry(text); return !!retry}}/>
    <DecisionInbox decisions={prompt ? [request]:[]} onDecide={async (_,ok)=>{pending(!ok);return true}}/>
    <TraceWaterfall roots={[{record, children:[{record:branch, children:[]}]}]}/>
    <UsageMeter label="Weekly" percent={42.5}/>
    <UsageMeter usage={{kind:'codex',terminal:'t1',tokens:100,breakdown:{input:20,output:30,cached_input:45,cache_write:5}}}/>
    <Desk.Provider value={desk}>
      <VaultProblems busy={false} issues={[
        {path:'docs/release.md',line:7,warning:false,severity:'error',code:'required_heading',message:'Missing heading',
          suggestions:[{action:'add_heading',value:'## Review'}]},
        {path:'docs/test.md',line:9,warning:true,severity:'warning',code:'link',message:'Missing destination'},
      ]}/>
    </Desk.Provider>
    <button type="button" onClick={() => finish(true)}>Finish</button>
    <output id="retry">{retry}</output>
  </main>
}

createRoot(document.getElementById('app')!).render(<QueryClientProvider client={client}><Workbench/></QueryClientProvider>)
