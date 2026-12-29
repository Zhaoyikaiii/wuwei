import assert from 'node:assert/strict'
import test from 'node:test'
import {agentKey, workflowFeed} from '../src/shell/agentFeed.ts'

const terminal = {machine:'dev',address:'dev/t1',pid:15,state:'live'}
const row = {terminal,created_ms:1000,current_vault:true}
const run = (status, id, fields={}) => ({workflow_id:'release',causation_id:id,status,time:'2026-09-01T08:00:00Z', ...fields})

test('session identity survives a move but separates hosts, recycled processes and vaults', () => {
  const key = agentKey('vault',row)
  assert.equal(key,agentKey('vault',{...row,terminal:{...terminal,group_id:'notes'}}))
  assert.notEqual(key,agentKey('other',row))
  assert.notEqual(key,agentKey('vault',{...row,created_ms:2000}))
  assert.notEqual(key,agentKey('vault',{...row,terminal:{...terminal,pid:16}}))
  assert.notEqual(key,agentKey('vault',{...row,terminal:{...terminal,machine:'other'}}))
})

test('workflow reminders prioritize approvals, deduplicate runs and link each terminal to its own step', () => {
  const blocked = run('blocked','build',{terminal:terminal.address})
  const other = run('running','build',{terminal:'dev/t2'})
  const feed = workflowFeed({workflows:[{id:'release',name:'发布检查'}],recent:[
    other,blocked,run('failed','old'),run('failed','old'),run('failed','read',{acknowledged:true}),
    run('running','next'),run('running','next'),run('running','done',{finished_at:'2026-09-01T08:02:00Z'}),
  ]})
  assert.equal(feed.first,blocked)
  assert.equal(feed.title(blocked),'发布检查')
  assert.equal(feed.attention,2)
  assert.equal(feed.summary,'2 待处理 · 1 运行中')
  assert.equal(feed.forSession(row),blocked)
  assert.equal(feed.forSession({...row,terminal:{...terminal,address:'dev/t2'}}),other)
  assert.equal(feed.forSession({...row,exit_code:0}),undefined)
  assert.equal(feed.forSession({...row,current_vault:false,terminal:{...terminal,vault:'other'}}),undefined)
})

test('paused work stays visible without claiming to be running, resolved alerts disappear', () => {
  const paused = run('paused','r')
  assert.equal(workflowFeed({recent:[paused]}).summary,'已暂停')
  const failed = run('failed','r')
  assert.equal(workflowFeed({recent:[failed]}).first,failed)
  const feed = workflowFeed({recent:[{...failed,acknowledged:true}]})
  assert.equal(feed.first,undefined)
  assert.equal(feed.summary,'')
})

test('a shared trigger keeps failures in sibling workflows separate from the active run', () => {
  const failed = run('failed','trigger',{workflow_id:'docs'})
  const feed = workflowFeed({recent:[run('running','trigger'),failed,
    run('failed','trigger',{workflow_id:'sync'}),run('failed','trigger',{workflow_id:'docs',time:'2026-08-31T00:00:00Z'})]})
  assert.equal(feed.first,failed)
  assert.equal(feed.summary,'2 待处理 · 1 运行中')
})
