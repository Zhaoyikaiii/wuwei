import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Badge, Button, Composer, DropdownMenu, Popover, SegmentedControl, SplitPane, TextField} from '../../src/ui'
import '../../src/style.css'

const views = [
  {id: 'chat', label: 'Messages', count: 2},
  {id: 'history', label: 'History', disabled: true},
  {id: 'terminal', label: 'Terminal'},
]

function Controls() {
  const [mode, setMode] = useState('chat')
  const [filter, setFilter] = useState('')
  const [text, setText] = useState('')
  const [result, setResult] = useState('')
  const [detail, setDetail] = useState(true)
  return <main style={{height: 520, width: 820, maxWidth: '100%', background: 'var(--aui-surface)'}}>
    <SplitPane aria-label="Resize">
      <div style={{display: 'grid', padding: 12, gap: 12}}>
        <TextField aria-label="Filter" placeholder="Filter notes" value={filter} onEdit={setFilter}
          clearLabel="Clear" error={filter === '!' ? 'Invalid filter' : undefined} />
        <div>
          <Badge state="running" active>Agent</Badge>
          <Badge state="running">Queued</Badge>
          {detail && <Badge state="running" active>Current</Badge>}
        </div>
        <Button onClick={() => setDetail(!detail)}>Details</Button>
      </div>
      <div style={{display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12, padding: 12}}>
        <SegmentedControl aria-label="View" items={views} selected={mode} onSelect={setMode} />
        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <DropdownMenu label="Actions" button={{children: 'Actions'}} actions={[
            {label: 'Save', run: () => setResult('saved')},
            {label: 'Disabled', disabled: true, run: () => setResult('disabled')},
            {label: 'Open', run: () => setResult('opened')},
          ]} />
          <Popover label="Rename" button={{children: 'Rename'}}>
            {close => <><input aria-label="Title" /><Button onClick={close}>Apply</Button></>}
          </Popover>
          <Button appearance="solid" pending onClick={() => setResult('duplicate')}>Saving</Button>
        </div>
        <Composer aria-label="Message" placeholder="Write a message" value={text} onEdit={setText}
          onSend={value => { setResult(value); setText('') }} sendLabel="Send" />
        <output>{result}</output>
      </div>
    </SplitPane>
  </main>
}

createRoot(document.getElementById('app')!).render(<Controls />)
