import {createRoot} from 'react-dom/client'
import {useState, useRef} from 'react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {CanvasReading} from '../../src/CardContent'
import {Desk} from '../../src/desk'
import {TextActions} from '../../src/AuxiliaryModel'
import '../../src/style.css'

// Keep the real editor, selection handlers and styles. Only the vault is in memory.
const desk = {root: 'demo', groupId: location.hash.slice(1), nodes: [], info: {aliases: {}, tags: []}, prefs: {}, schema: {}}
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
    <div style={{textAlign: 'right'}}><TextActions root={desk.root} panel={panel} /></div>
    <div ref={panel} tabIndex="0" className="card-body-scroll note-scroll" style={{height:520,overflowY:'auto'}}>
      <CanvasReading groupId={desk.groupId} current={current} session={session} visible cursor={cursor} count={0} />
    </div>
  </article>
}

createRoot(document.getElementById('app')).render(
  <QueryClientProvider client={new QueryClient()}><Desk.Provider value={desk}><Example /></Desk.Provider></QueryClientProvider>
)
