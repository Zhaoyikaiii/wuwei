import test from 'node:test'
import assert from 'node:assert/strict'
import {pdfRequest} from '../src/pdfChapters.ts'

test('章节读取按标题位置截取，跨页续读不改变阅读位置', async () => {
  const items = [
    {title:'One',depth:0,page:1},
    {title:'Part A',depth:1,page:2,top:60},
    {title:'Part B',depth:1,page:2,top:300},
    {title:'Two',depth:0,page:9},
  ]
  for (const [req,outline,expected,next] of [
    [{},items, ['2:60:300'],undefined],
    [{chapter:'One'},items, [1,2,3,4,5].map(n=>n+':0:Infinity'),6],
    [{chapter:'One',page:6},items,['6:0:Infinity','7:0:Infinity','8:0:Infinity'],undefined],
    [{},[],['2:0:Infinity'],undefined],
  ]) {
    const reader = {outline:()=>outline, section_text:(...args)=>args.join(':')}
    const result = await pdfRequest(req,reader,10,{page:2,top:90})
    assert.deepEqual(result.pages.map(p=>p.text),expected)
    assert.equal(result.next_page,next)
  }
  for (const [req,message] of [
    [{chapter:'Part'},/Ambiguous/],
    [{chapter:'Three'},/No such/],
    [{chapter:'One',page:9},/outside/],
    [{navigate:true,page:11},/Invalid/],
  ]) await assert.rejects(pdfRequest(req,{outline:()=>items},10,{page:2,top:90}),message)
})
