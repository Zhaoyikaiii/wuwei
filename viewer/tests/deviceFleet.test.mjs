import test from 'node:test'
import assert from 'node:assert/strict'
import {checkedPrices,estimatedUSD,fleetSummary} from '../src/fleetModel.ts'

const u = {kind:'codex',terminal:'t7',model:'gpt-demo',tokens:100,breakdown:{input:60,cached_input:20,cache_write:0,output:20}}
const p = {kind:'codex',terminal:'t7',pid:1,repo:'alpha',project:'web'}
const prices = {'gpt-demo':{input:5,cached_input:0,output:10}}
const now = 100000
const profile = name => ({device_id:'id-'+name,name})
const machine = (name, processes = [p], usage = [u], details = true) => ({
  ...profile(name),state:'connected',metrics:{sample_ms:now,activity:{processes,usage,details,omitted:0}},
})

test('usage respects current device identity, stale data, consent and terminal scope', () => {
  const devices = ['one','two','three','old','disabled','offline'].map(profile)
  devices[4].disabled = true
  const old = machine('old')
  old.metrics.sample_ms = now-36000
  const clients = [machine('one'),machine('two',[{...p,repo:'beta'}],[{...u,tokens:150,breakdown:undefined}]),
    machine('three',[p],[u],false),machine('disabled'),old,{...machine('offline'),state:'disconnected'},machine('unknown')]
  const summary = fleetSummary(devices,clients,now,prices)
  assert.deepEqual([summary.online,summary.sampled,summary.detailed,summary.count],[4,3,2,3])
  assert.deepEqual(summary.projects.map(row=>[row.name,row.tokens]),[['beta',150n],['alpha',100n]])
  assert.deepEqual([summary.sessions,summary.priced,summary.tokens,summary.usd],[2,1,250n,0.0005])
  assert.equal(fleetSummary([devices[0]],clients,now,prices).tokens,100n)
})

test('project attribution rejects conflicts, truncated lists and unrelated terminal kinds', () => {
  const partial = machine('partial')
  partial.metrics.activity.omitted = 5
  const machines = [machine('a'),machine('b'),machine('c',[p,{...p,pid:2}]),partial,
    machine('d',[{...p,kind:'claude'}]),machine('other',[{...p,repo:'',project:'alpha'}],[{...u, tokens:undefined}])]
  const s = fleetSummary(machines,machines,now,prices)
  assert.equal(s.count,12)
  assert.deepEqual(s.projects.map(r=>[r.key,r.tokens,r.hosts.size]),[['dir/',300n,3],['git/alpha',200n,2],['dir/alpha',0n,1]])
  assert.equal(s.metered,5)
  assert.equal(s.sessions,6)
})

test('cost needs an exact breakdown and every used rate, including a zero price', () => {
  for (const invalid of [{},{'gpt-demo':{input:5,output:10}},{'gpt-demo':{input:5,cached_input:-1,output:10}}]) {
    assert.equal(estimatedUSD(u,checkedPrices(invalid)),undefined)
  }
  for (const changes of [{tokens:99},{model:''},{breakdown:{}},{breakdown:undefined}]) {
    assert.equal(estimatedUSD({...u,...changes},prices),undefined)
  }
  assert.equal(estimatedUSD(u,checkedPrices(prices)),0.0005)
  assert.equal(estimatedUSD(u,{'gpt-demo':{input:0,cached_input:0,output:0}}),0)
  assert.deepEqual(checkedPrices({'gpt-demo':{input:1e10,output:'2'},unknown:{input:5}}),{})
})
