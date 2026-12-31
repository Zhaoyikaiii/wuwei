import assert from 'node:assert/strict'
import test from 'node:test'
import {agentApi, inboxSnapshot, permissionSnapshot} from '../src/api.ts'
import {reviewPermission} from '../src/permissionPrompt.ts'

const terminal = {address:'dev/t8', turn:3, status:'blocked', vault:'/notes', group_id:'work', pid:22}
const item = {terminal, created_ms:777, current_vault:true, kind:'permission', message:'Write docs/README.md?'}
const snapshot = inboxSnapshot(item)
const preview = {agent:{state:'permission'}, detail:item.message, turn:3, pid:22, created_ms:777}

test('the permission preview must match the prompt, turn and process', () => {
  assert.equal(permissionSnapshot(snapshot,preview),snapshot)
  for (const change of [{turn:4},{pid:33},{created_ms:778},{detail:'Delete?'},{agent:{state:'working'}}]) {
    assert.equal(permissionSnapshot(snapshot,{...preview,...change}),undefined)
  }
  assert.equal(permissionSnapshot(inboxSnapshot({...item,kind:'question'}),preview),undefined)
  assert.equal(inboxSnapshot({...item,created_ms:undefined}),undefined)
  assert.equal(inboxSnapshot({...item,terminal:{...terminal,pid:0}}),undefined)
  // Codex blocked/permission prompts can omit message text while sharing exact PID/turn/created_ms.
  const emptyMsgSnap = inboxSnapshot({...item, message: undefined})
  const emptyMsgPreview = {agent:{state:'permission', title:'Action Required | wuwei'}, turn:3, pid:22, created_ms:777}
  assert.equal(permissionSnapshot(emptyMsgSnap, emptyMsgPreview), emptyMsgSnap)
  assert.equal(permissionSnapshot(emptyMsgSnap, {...emptyMsgPreview, detail: 'Different prompt'}), undefined)
  assert.equal(permissionSnapshot(emptyMsgSnap, {...emptyMsgPreview, turn: 4}), undefined)
})

test('a permission event must follow the matching turn and cannot substitute a bare tool or session name', () => {
  const blank = inboxSnapshot({...item, message: undefined})
  const status = {kind:'status', state:'permission', turn:3, at:800}
  const request = {kind:'permission', state:'permission', title:'允许执行测试？', at:801}
  const data = {...preview, detail:'', events:[status,request]}
  const result = reviewPermission(blank, data)
  assert.equal(result.prompt,request.title)
  assert.equal(result.verified,blank)
  for (const events of [[request], [{...status,turn:2},request], [status,request,status],
    [status,{...request,title:'Bash'}], [status,{...request,title:'等待授权'}]]) {
    assert.equal(reviewPermission(blank,{...data,events}).verified,undefined)
  }
  assert.equal(reviewPermission(blank,{...data,agent:{...data.agent,id:'dev/t9'}}).verified,undefined)
  assert.equal(reviewPermission(blank,{...data,events_unavailable:true}).verified,undefined)
})

test('an empty request needs a unique readable action, not a title, redaction, or old tool', () => {
  const blank = inboxSnapshot({...item,message:''})
  const agent = {...preview.agent,title:'Action Required | wuwei'}
  const data = {...preview,agent,detail:'',events:[]}
  const tool = {call_id:'c1',name:'exec_command',state:'started',started_ms:800,args:'{"cmd":"go test ./..."}'}
  const result = reviewPermission(blank,{...data,tools:[tool]})
  assert.equal(result.prompt,'exec_command · go test ./...')
  assert.equal(result.verified,blank)
  for (const tools of [[],[tool,{...tool,call_id:'c2'}],[{...tool,started_ms:660}],
    [{...tool,args:'{"cmd":"•••"}'}],[{...tool,args:'{"cmd":"go test …"}'}],
    [{...tool,name:'exec',args:'f({justification:"First?"}); g({justification:"Second?"})'}],
    [{...tool,name:'wait',args:'{"cell_id":"no-match"}'}]]) {
    const review = reviewPermission(blank,{...data,tools})
    assert.equal(review.prompt,'')
    assert.equal(review.verified,undefined)
    assert.equal(review.missing,true)
  }
})

test('permission text preserves line breaks, long commands, and exact instance matching', () => {
  const message = '允许执行吗？\n  ' + 'go test  ./...\n'.repeat(40) + 'echo end'
  const expected = inboxSnapshot({...item,message})
  const data = {...preview,detail:message,events:[]}
  assert.equal(reviewPermission(expected,data).prompt,message)
  assert.equal(reviewPermission(expected,{...data,detail:message.slice(0,360)}).verified,undefined)
  assert.equal(reviewPermission(expected,{...data,detail:message.replaceAll('  ',' ')}).verified,undefined)
})

test('the web inbox posts permission keys with the full immutable snapshot', async t => {
  globalThis.WUWEI_API_ORIGIN = ''
  t.after(() => {delete globalThis.WUWEI_API_ORIGIN})
  assert.ok(Object.isFrozen(snapshot.instance))
  t.mock.method(globalThis,'fetch',async (url,init) => {
    assert.equal(url,'/api/agent/herdr/keys')
    assert.equal(init.method,'POST')
    assert.deepEqual(JSON.parse(init.body), {...snapshot, keys:['n','enter']})
    return Response.json({ok:true})
  })
  assert.deepEqual(await agentApi.sendInboxInput(snapshot,{keys:['n','enter']}),{ok:true})
})

test('desktop approvals use the same guarded input route and propagate stale errors', async t => {
  const calls = []
  globalThis.mygo = {callWith: async (method,args) => {
    calls.push([method,args])
    if (calls.length > 1) throw Error('stale prompt')
  }}
  t.after(() => {delete globalThis.mygo})
  const {agentApi: desktop} = await import('../src/api.ts?native-approval')
  const keys = ['y','enter']
  assert.deepEqual(await desktop.sendInboxInput(snapshot,{keys}),{ok:true})
  assert.deepEqual(calls,[['Agent.SendInboxInput',[terminal.address,snapshot.instance,'',keys]]])
  await assert.rejects(desktop.sendInboxInput(snapshot,{keys}),/stale prompt/)
  assert.equal(calls.length,2)
})
