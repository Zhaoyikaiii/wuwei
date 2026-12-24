import test from 'node:test'
import assert from 'node:assert/strict'
import {canvasDrafts, changedNotePaths} from '../src/canvasDraft.ts'

const key = 'wuwei.draft.v1.' + JSON.stringify(['vault', 'A.md'])
const disk = {path: 'A.md', content: '# A', content_hash: 'a'}

test('only a complete, consecutive index event can narrow note reloads', () => {
  const old = {root: 'vault', revision: 7, graph_revision: 5, graph_view_revision: 4}
  const next = {...old, revision: 8, graph_revision: 6}
  const event = {root: 'vault', revision: 8, paths: ['B.md']}
  assert.deepEqual(changedNotePaths(old, next, event), new Set(['B.md']))
  assert.deepEqual(changedNotePaths(old, {...next, graph_revision: 5}, {...event, paths: []}), new Set())
  for (const [name, status, ev] of [
    ['poll', next, undefined],
    ['other vault', next, {...event, root: 'another'}],
    ['dropped event', {...next, revision: 9}, {...event, revision: 9}],
    ['newer status', next, {...event, revision: 7}],
    ['incomplete', next, {...event, paths_incomplete: true}],
    ['metadata', next, {...event, paths: []}],
    ['graph changed', {...next, graph_view_revision: 5}, event],
    ['scan', {...next, indexing: true}, event],
  ]) assert.equal(changedNotePaths(old, status, ev), undefined, name)
})

test('note reads follow changed paths without skipping a missed update or fragment target', async t => {
  let reads = 0
  const {session} = fixture(t, {read: async () => {
    reads++
    return {...disk, links: [{target: 'B.md', fragment: 'Heading'}]}
  }})
  for (const [version, path, total] of [
    [1, 'C.md', 1], [2, 'C.md', 1], [3, 'B.md', 2], [4, 'A.md', 3], [6, 'C.md', 4], [7, undefined, 5],
  ]) {
    await session.load(version, path && new Set([path]))
    assert.equal(reads, total, 'revision ' + version)
  }
})

const conflict = {path: disk.path, content_hash: 'b', current_content: '# Disk', difference: {start_line: 1}}

function fixture(t, overrides = {}) {
  const cache = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => cache.get(k),
      setItem: (k, v) => cache.set(k, v),
      removeItem: (k) => cache.delete(k),
    },
  })
  const calls = []
  const services = {
    read: async () => disk,
    write: async (path, content, hash) => {
      calls.push({path, content, hash})
      return {content_hash: 'saved'}
    },
    lint: async () => [],
    delay: () => 1000,
    report: () => {},
    refresh: () => {},
    ...overrides,
  }
  const drafts = canvasDrafts('vault', services)
  const session = drafts.get(disk.path)
  const stop = session.subscribe(() => {})
  t.after(() => {
    stop()
    delete globalThis.localStorage
  })
  return {session, drafts, calls, stop, cache, services}
}

test('two cards share one queue, including edits while a save is in flight', async (t) => {
  const gate = Promise.withResolvers()
  const {session, drafts, calls, services, cache} = fixture(t)
  const refreshes = []
  services.refresh = path => refreshes.push(path)
  const write = services.write
  services.write = async (...args) => {
    await gate.promise
    return write(...args)
  }
  await session.load(1)
  const other = drafts.get(disk.path)
  assert.equal(other, session)
  session.replace('first')
  const first = session.save()
  other.replace('second')
  assert.equal(drafts.unsaved(), disk.path)
  assert.equal(session.snapshot().busy, true)
  gate.resolve()
  await first
  assert.equal(session.snapshot().doc.content, 'second')
  assert.deepEqual(JSON.parse(cache.get(key)), {content: 'second', hash: 'saved'})
  await other.save()
  assert.deepEqual(refreshes, [disk.path, disk.path])
  assert.deepEqual(
    calls.map((c) => [c.content, c.hash]),
    [
      ['first', 'a'],
      ['second', 'saved'],
    ]
  )
  assert.equal(drafts.unsaved(), undefined)
  assert.equal(cache.size, 0)
})

test('autosave debounces through closing the last card and releases the clean session', async (t) => {
  const {session, stop, drafts, calls} = fixture(t, {delay: () => 10})
  await session.load(1)
  session.replace('one')
  session.replace('two')
  stop()
  assert.equal(drafts.get(disk.path), session)
  await new Promise((resolve) => setTimeout(resolve, 45))
  assert.deepEqual(calls, [{path: 'A.md', content: 'two', hash: 'a'}])
  assert.notEqual(drafts.get(disk.path), session)
})

test('recovery never auto-overwrites a changed file, even after another reload', async (t) => {
  const {session, cache, calls} = fixture(t)
  cache.set(key, JSON.stringify({hash: 'older', content: 'draft'}))
  await session.load(1)
  session.replace('accidental input')
  assert.equal(session.snapshot().doc.content, disk.content)
  session.recover(true)
  assert.equal(session.snapshot().doc.content, 'draft')
  assert.equal(session.snapshot().conflict.content_hash, 'a')
  await session.save()
  assert.equal(calls.length, 0)
  assert.notEqual(JSON.parse(cache.get(key)).hash, disk.content_hash)
  session.discard()
  assert.equal(session.snapshot().doc.content, disk.content)
  assert.equal(cache.size, 0)
})

test('overwrite uses the displayed disk hash, a second race returns a new conflict', async (t) => {
  const {session, cache, calls, services} = fixture(t)
  services.write = async (_path, _text, hash) => {
    calls.push(hash)
    return {conflict: hash === 'a' ? conflict : {...conflict, current_content: 'latest', content_hash: 'c'}}
  }
  await session.load(1)
  session.replace('mine')
  await session.save()
  await session.save()
  await session.save('overwrite')
  assert.deepEqual(calls, ['a', 'b'])
  assert.equal(session.snapshot().doc.content, 'mine')
  assert.equal(JSON.parse(cache.get(key)).content, 'mine')
  session.discard()
  assert.equal(session.snapshot().doc.content, 'latest')
  assert.equal(session.snapshot().doc.content_hash, 'c')
  assert.equal(cache.size, 0)
})

test('stale index reads cannot undo a completed save and external updates preserve local edits', async (t) => {
  const {session, services} = fixture(t)
  await session.load(1)
  const gate = Promise.withResolvers()
  services.read = () => gate.promise
  const stale = session.load(2)
  session.replace('new')
  await session.save()
  gate.resolve(disk)
  await stale
  assert.equal(session.snapshot().doc.content, 'new')
  session.replace('pending')
  services.read = async () => ({...disk, content: 'external', content_hash: 'x'})
  await session.load(3)
  assert.equal(session.snapshot().doc.content, 'pending')
  assert.equal(session.snapshot().conflict.current_content, 'external')
  session.discard()
})

test('failed writes can be corrected or saved as a copy without losing subsequent edits', async (t) => {
  const {session, services, cache} = fixture(t, {
    write: async () => {
      throw Error('strict lint')
    },
  })
  await session.load()
  session.replace('invalid')
  await session.save()
  assert.equal(session.snapshot().error, 'strict lint')
  services.copy = async () => {
    session.replace('later')
    return 'copy.md'
  }
  await session.save('copy')
  assert.equal(JSON.parse(cache.get(key)).content, 'later')
  session.discard()
})

test('link targets can be unopened, unloaded, dirty or in conflict', async (t) => {
  const {drafts, session, calls} = fixture(t)
  assert.equal(await drafts.sourceHash('Other.md'), disk.content_hash)
  assert.equal(await drafts.sourceHash('A.md'), disk.content_hash)
  await session.load(1)
  session.replace('changed')
  assert.equal(await drafts.sourceHash('A.md'), 'saved')
  assert.equal(calls.length, 1)
  const second = fixture(t, {write: async () => ({conflict})})
  await second.session.load(1)
  second.session.replace('new')
  await assert.rejects(second.drafts.sourceHash('A.md'), /冲突/)
})

test('excerpt insertion respects the current disk revision and refreshes open editors', async t => {
  let current = disk
  const {drafts,session}=fixture(t, {read: async () => current, write: async (path,content,expected) => {
    assert.equal(expected, 'a')
    current = {...disk,content,content_hash:'b'}
    return {content_hash:'b'}
  }})
  await session.load()
  await drafts.insertExcerpt('A.md', doc => doc.content + '\n\n> quote')
  assert.equal(session.snapshot().doc.content, '# A\n\n> quote')
  assert.equal(session.pending(), false)
})

test('excerpts cannot replace pending, recoverable or concurrently changed drafts', async t => {
  for (const kind of ['dirty', 'recovery', 'changed']) await t.test(kind,async t => {
    let writes = 0
    const {drafts,session,cache} = fixture(t, {write: async () => {writes++;return {conflict}}})
    if (kind === 'recovery') cache.set(key, JSON.stringify({content:'pending',hash:'a'}))
    await session.load()
    if (kind === 'dirty') session.replace('unsaved')
    await assert.rejects(drafts.insertExcerpt('A.md', () => 'after'))
    assert.equal(writes,kind === 'changed' ? 1 : 0)
    assert.equal(session.snapshot().doc.content,kind === 'dirty' ? 'unsaved' : disk.content)
    if (kind === 'dirty') session.discard()
  })
})
