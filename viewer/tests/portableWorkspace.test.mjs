import {fromTemplate} from '../src/groupState.ts'
import {launchRequest} from '../src/workspaceTerminal.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {current, restoreGroups} from '../src/groupState.ts'
import {encodePortable, decodePortable, installPortable, mergePortable} from '../src/portableWorkspace.ts'
import {encodeSnapshots, snapshotsKey, readSnapshots} from '../src/workspaceHistory.ts'
import {saveGroups} from '../src/groupState.ts'
import {handoffTerminals} from '../src/handoff.ts'

test('损坏布局从上一次本机记录恢复，工作组模板隔离启动权限和机器路径', () => {
  const launch = {machine:'m',command:'codex',cwd:'',repository:'/private/git',yolo:true}
  const g = {...group, launch, plan:{goal:'test',archived:true,tasks:[{text:'go',done:true}]}}
  const backup = saveGroups({root:source, groups:[g],selected:g.id})
  const state = restoreGroups(source, '{', null, backup)
  assert.equal(launchRequest(source,current(state).launch).cwd,launch.repository)
  assert.ok(!encodePortable(state.groups,storage()).includes(launch.repository))
  const copy = current(fromTemplate(state,g.id,'copy'))
  assert.equal(copy.launch, undefined)
  assert.equal(copy.plan.tasks[0].done, false)
  assert.equal(copy.plan.archived, false)
  assert.equal(current(state).plan.tasks[0].done,true)
})

const storage = () => {
  const m = new Map()
  return {getItem: key => m.get(key) ?? null, setItem: (key, value) => m.set(key, value), removeItem: key => m.delete(key)}
}
const source = 'D:/private', target = '/home/reader/vault'
const group = current(restoreGroups(source))
const card = {path:'one.md', x:0, y:20, w:320, h:420, tabGroup:'private.local.md'}
const local = {...group, launch:{machine:'host', cwd:source, command:'codex', yolo:true},
  walk:{...group.walk, items:[card,{...card,path:'private.local.md'},{...card,path:'.local/memo.md'},{...card,path:'../outside.md'}],
    hops:[{from:card.path,to:'private.local.md'}], history:['private.local.md'], index:0}}

test('同时关闭和移动卡片时，保留其他设备新增的卡片、工作组和快照', () => {
  const cards = [{...card, tabGroup:'t0'}, {...card,path:'two.md',tabGroup:'t0',pinned:true}]
  const base = {version:1,selected:'a',groups:[{id:'a', name:'A',color:0,items:cards,
    active:'one.md', hops:[{from:'one.md',to:'two.md'}],reading:[{path:'one.md',top:70}],snapshots:[]}]}
  const remote = structuredClone(base), edit = structuredClone(base)
  remote.groups[0].items[0].x = 50
  remote.groups[0].items.push({path:'three.md',x:700,y:0,w:500,h:600})
  remote.groups[0].snapshots.push({name:'Keep',time:42,items:cards,hops:[]})
  remote.groups.push({...base.groups[0], id:'other', name:'B'})
  remote.selected = 'other'
  edit.groups[0].items.shift()
  edit.groups[0].active = 'two.md'
  const file = mergePortable(JSON.stringify(base), JSON.stringify(edit), JSON.stringify(remote))
  const {groups, selected} = decodePortable(source, file)
  assert.equal(selected, 'other')
  assert.deepEqual(groups[0].group.walk.items.map(c=>c.path), ['two.md','three.md'])
  assert.equal(groups[0].group.walk.items[0].tabGroup,undefined)
  assert.equal(groups[0].group.walk.items[0].pinned,true)
  assert.deepEqual(groups[0].group.walk.hops,[])
  assert.deepEqual(groups[0].reading,[])
  assert.equal(groups[0].snapshots[0].group.walk.items.length,2)
  assert.deepEqual(groups[1].group.walk.items.map(c=>c.path), ['one.md','two.md'])
})

test('两端分别关闭一张卡片后，同步得到空白工作组', () => {
  const base = {version:1,selected:'a',groups:[{id:'a', name:'A',color:0,
    items:[{...card,tabGroup:'t0'}, {...card,path:'two.md',tabGroup:'t0'}], active:'one.md', hops:[],snapshots:[]}]}
  const remote = structuredClone(base), edit = structuredClone(base)
  remote.groups[0].items.pop()
  edit.groups[0].items.shift()
  const merged = mergePortable(JSON.stringify(base), JSON.stringify(edit), JSON.stringify(remote))
  const {group} = decodePortable(target, merged).groups[0]
  assert.deepEqual(group.walk.items, [])
  assert.equal(group.walk.index, -1)
  assert.equal(JSON.parse(merged).groups[0].active, undefined)
})

test('按文件中的工作组和活动卡片打开，本地卡片只进入恢复快照', () => {
  for (const [name, localId] of [['同名独立组','device'], ['同一工作组','vault']]) {
    const left = {...group, id:localId, name:'Reading', walk:{...group.walk, items:[card], history:[card.path],index:0}}
    const remote = {...group,id:'vault',name:'Reading',tiling:'columns',walk:{...group.walk,
      items:[{...card,path:'book.pdf'},{...card,path:'guide.md'}],history:['book.pdf','guide.md'],index:0}}
    const store = storage()
    const file = decodePortable(source,encodePortable([remote],store,undefined,'vault'))
    const opened = installPortable(source,file,[left],store)
    assert.deepEqual(opened.map(g=>g.id),['vault'],name)
    assert.equal(opened[0].tiling, 'columns', name)
    assert.deepEqual(opened[0].walk.items.map(c=>c.path),['book.pdf','guide.md'],name)
    assert.equal(opened[0].walk.history[opened[0].walk.index],'book.pdf',name)
    const again = installPortable(source,file,opened,store)
    assert.deepEqual(again,opened,name)
    const backups = readSnapshots(source,'vault',store.getItem(snapshotsKey(source,'vault')))
    assert.deepEqual(backups.map(s=>[s.backup,s.group.walk.items[0].path]),[[true,'one.md']],name)
    assert.ok(!encodePortable(again,store).includes('one.md'),name)
  }
})

test('portable layouts allow only relative notes, named layouts and explicit preferences', () => {
  const from = storage()
  const snapshot = {group:local, name:'Reading', time:10, terminals:[{terminal:'secret',cwd:source,machine:'host',title:'Chat',program:'codex',x:1,y:1,w:10,h:10}]}
  from.setItem(snapshotsKey(source,group.id), encodeSnapshots([snapshot, {...snapshot,name:'backup',backup:true}, {...snapshot,name:''}]))
  const raw = encodePortable([local], from, {theme:'dark',palette:'github',leaderKey:'Comma',keybindings:{},writing:{font:17,folder:source,delay:400}})
  assert.doesNotMatch(raw, /secret|private|outside|\.local|launch|terminal|machine|host|cwd|yolo|history|backup|folder|delay/)
  const restored = decodePortable(target,raw)
  assert.equal(restored.preferences.writing.font,17)
  const to = storage()
  const [next] = installPortable(target, restored, [current(restoreGroups(target))], to)
  assert.equal(next.walk.root,target)
  assert.deepEqual(next.walk.history,['one.md'])
  assert.equal(next.launch,undefined)
  installPortable(target, restored, [next], to)
  const snapshots = readSnapshots(target,group.id,to.getItem(snapshotsKey(target,group.id)))
  assert.equal(snapshots.length,1)
  assert(snapshots[0].notesOnly)
  assert.equal(snapshots[0].name,'Reading')
})

test('换机保留最近二十个归档的时间与固定卡片，不会打开已归档组', () => {
  const archived = Array.from({length:22},(_,i)=>({...local,id:'g'+i, name:'group '+i, archivedAt:i+1,
    walk:{...local.walk,items:[{...card,pinned:true}]}}))
  const raw = encodePortable([group,...archived],storage(),undefined,'g12')
  const imported = decodePortable(target,raw)
  assert.equal(imported.selected,'default')
  assert.equal(imported.groups.length,21)
  assert.equal(imported.groups[1].group.archivedAt,3)
  assert.equal(imported.groups[1].group.walk.items[0].pinned,true)
  assert(!raw.includes('private.local'))
  for (const invalid of [-1, 0, '2026', 1.5]) {
    const file = JSON.parse(raw)
    file.groups[1].archivedAt = invalid
    assert.throws(()=>decodePortable(target,JSON.stringify(file)))
  }
})

test('invalid portable files cannot inject startup settings or unsafe paths', () => {
  const file = JSON.parse(encodePortable([local],storage()))
  assert(!file.preferences)
  const g = file.groups[0]
  g.launch = local.launch
  assert.equal(decodePortable(target,JSON.stringify(file)).groups[0].group.launch,undefined)
  for (const path of ['/tmp/n.md','../n.md','D:/n.md','a.local.md','a/.local/n.md']) {
    g.items[0].path = path
    assert.throws(() => decodePortable(target,JSON.stringify(file)))
  }
  g.items[0].path = 'a.md'
  file.groups.push(g)
  assert.throws(() => decodePortable(target,JSON.stringify(file)))
})

test('跨设备仅恢复有效卡片位置、当前工作组与任务清单', () => {
  const store = storage()
  const plan = {goal:'Read',tasks:[{text:'Check',done:true, token:'secret'}],archived:false}
  const work = {...local,id:'work',name:'Work',plan}
  store.setItem('wuwei.reading.v1.' + JSON.stringify([source,'work']), JSON.stringify([['one.md', 350],['hidden.local.md',70],['closed.md',12]]))
  store.setItem('wuwei.camera.v1.'+source, JSON.stringify({work:{cam:{x:1,y:3,zoom:1.1,token:'secret'}}}))
  const raw = encodePortable([group,work],store,undefined,'work')
  assert.doesNotMatch(raw,/secret|hidden|private|closed/)
  const data = decodePortable(target,raw)
  assert.equal(data.selected,'work')
  assert.deepEqual(data.groups[1].reading,[{path:'one.md',top:350}])
  assert.deepEqual(data.groups[1].camera,{x:1,y:3,zoom:1.1})
  const localState = saveGroups({root:target,groups:data.groups.map(g=>g.group),selected:data.selected})
  assert.equal(current(restoreGroups(target,localState)).plan.tasks[0].done,true)
  for (const invalid of [{goal:1},{archived:'yes'},{tasks:[{text:'bad',done:1}]}]) {
    const file = JSON.parse(raw)
    Object.assign(file.groups[1].plan,invalid)
    assert.throws(()=>decodePortable(target,JSON.stringify(file)))
  }
})

test('接续远程终端只匹配用户选择的机器，默认组还必须匹配明确目录', () => {
  const term={machine:'devbox',cwd:'/project',address:'a',state:'live',group_id:'work'}
  for (const [name,changes,group,cwd,count] of [
    ['remote',{},'work','',1],['wrong machine',{machine:'other'},'work','',0],
    ['other group',{},'second','',0],['finished',{state:'finished'},'work','',0],
    ['ambiguous default',{group_id:'default'},'default','',0],
    ['other directory',{group_id:'default'},'default','/notes',0],
    ['same directory',{group_id:'default'},'default','/project',1],
  ]) assert.equal(handoffTerminals([{...term,...changes}],group,'devbox',cwd).length,count,name)
  assert.equal(handoffTerminals([{...term,machine:''}],'work','','').length,0)
})
