import assert from 'node:assert/strict'
import test from 'node:test'
import {registerPdf, pdfMatches, workspaceMatches} from '../src/workspaceSearch.ts'

test('PDF scan respects vault, group, page limits and reader replacement', () => {
  const other = registerPdf('v','b','a.pdf',{pages:1,text:() => 'private'})
  const close = registerPdf('v','a','a.pdf',{pages:4,text:p => 'A\n  Match ' + p})
  const scan = () => pdfMatches('v','a',['a.pdf'],'a match',2,assert.fail)
  try {
    assert.deepEqual([...scan()].map(h => h.page), [1,2])
    assert.deepEqual([...pdfMatches('other','a',['a.pdf'],'match',2,assert.fail)], [])
    const running = scan()
    assert.equal(running.next().value.snippet,'A Match 1')
    const next = registerPdf('v','a','a.pdf',{pages:1,text:() => 'a MATCH new'})
    close()
    assert.equal(running.next().done,true)
    assert.equal(scan().next().value.snippet,'a MATCH new')
    next()
    assert.deepEqual([...scan()], [])
  } finally { other(); close() }
})

test('a damaged page does not prevent later matches', () => {
  const close = registerPdf('v','g','b.pdf',{pages:2,text:p => {
    if (p === 1) throw Error('page failure')
    return 'needle'
  }})
  try {
    const errors = []
    const hits = [...pdfMatches('v','g',['b.pdf'],'needle',3,e => errors.push(e))]
    assert.equal(errors.length,1)
    assert.equal(hits[1].page,2)
  } finally { close() }
})

test('search includes replies and terminal metadata but excludes trash and terminal output', () => {
  const mark = {id:'a',note:'',quote:'',line:3,replies:[{question:'hello',answer:'Needle'}]}
  const sets = [{path:'n.md',items:[mark,{...mark,id:'b',deleted_at:1}],trash:[mark]}]
  const terminals = [{id:'a',title:'shell',cwd:'/needle',output:'secret'}]
  const hits = q => workspaceMatches(q,'all',[],terminals,[],sets)
  assert.deepEqual(hits('needle').map(h => h.kind),['terminal','mark'])
  assert.deepEqual(hits('secret'),[])
})

test('MCP uses the focused PDF view and falls back to the remaining view on close', async () => {
  const {requestWorkspacePdf} = await import('../src/workspaceSearch.ts')
  let second = true
  const close1 = registerPdf('v','g','x.pdf',{active:() => !second, request:async () => 3})
  const close2 = registerPdf('v','g','x.pdf',{active:() => second, request:async () => 8},'x.pdf#view=2')
  const read = () => requestWorkspacePdf({root:'v', group:'g', path:'x.pdf'})
  assert.equal(await read(),8)
  second = false
  assert.equal(await read(),3)
  close1()
  assert.equal(await read(),8)
  close2()
  assert.throws(read,/not loaded/)
})
