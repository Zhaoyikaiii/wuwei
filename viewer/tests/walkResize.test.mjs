import assert from 'node:assert/strict'
import test from 'node:test'
import {bounds, cardFitZoom} from '../src/boardGeometry.ts'
import {walkCamera} from '../src/boardViewport.ts'
import {planTiles, resizeFocused, tileCards} from '../src/walkState.ts'

function makeState(items, active) {
  return {
    root: '/vault',
    items,
    hops: [],
    history: [active],
    index: 0,
    jump: null,
  }
}

test('resizeFocused grows active note while shrinking siblings until full canvas and shrinks back', () => {
  let state = makeState([
    {path: 'a.md', x: 0, y: 0, w: 380, h: 600},
    {path: 'b.md', x: 394, y: 0, w: 380, h: 600},
    {path: 'c.md', x: 788, y: 0, w: 380, h: 600},
  ], 'a.md')

  const W = 1200, H = 700

  state = resizeFocused(state, 'a.md', W, H, 1)
  const a1 = state.items.find(c => c.path === 'a.md')
  const b1 = state.items.find(c => c.path === 'b.md')
  assert.ok(a1.w > 500, `expected a.md to grow, got ${a1.w}`)
  assert.equal(a1.h, H)
  assert.ok(b1.w < W - a1.w, `expected sibling to fit in remaining width, got ${b1.w}`)

  for (let i = 0; i < 5; i++) state = resizeFocused(state, 'a.md', W, H, 1)
  const aFull = state.items.find(c => c.path === 'a.md')
  assert.equal(aFull.w, W)
  assert.equal(aFull.h, H)
  assert.equal(state.items.at(-1)?.path, 'a.md')

  state = resizeFocused(state, 'a.md', W, H, -1)
  const aBack = state.items.find(c => c.path === 'a.md')
  const bBack = state.items.find(c => c.path === 'b.md')
  assert.ok(aBack.w < W, `expected a.md to shrink below full width, got ${aBack.w}`)
  assert.ok(bBack.x >= aBack.w, `expected sibling beside a.md, got x=${bBack.x}, a.w=${aBack.w}`)
  assert.ok(bBack.w >= 140)
})

test('笔记和终端交换类型后仍按相同尺寸平铺，标签组只占一格', () => {
  const cards = [0,1,2,3].map(i => ({path: i + '.md', x: i * 410, y: 0, w: 390, h: 600}))
  for (const mode of [undefined, 'columns', 'rows', 'grid']) {
    for (const count of [1, 2, 4]) {
      // 同样的卡片序列分别用纯笔记、混合及纯终端来表示。
      const all = cards.slice(0, count)
      const reference = planTiles(makeState(all, '0.md'), 1800, 900, [], mode)
      for (let split = 0; split <= count; split++) {
        const state = makeState(all.slice(0, split), '0.md')
        const plan = planTiles(state, 1800, 900, all.slice(split), mode)
        assert.deepEqual(plan.tiles, reference.tiles)
        // 四行的最小高度超过 900，取景缩放后依然要覆盖整个可用区域。
        const box = bounds(plan.tiles)
        const zoom = cardFitZoom(1800, 900, box.w, box.h)
        assert.equal(Math.round(box.w * zoom), 1800)
        assert.equal(Math.round(box.h * zoom), 900)
        if (mode === 'columns') assert.ok(plan.tiles.every(r => r.h === box.h))
        if (mode === 'rows') assert.ok(plan.tiles.every(r => r.w === box.w))
        const result = tileCards(state, 1800, 900, plan)
        const plot = {clientWidth:1824, clientHeight:976, querySelector:()=>null, getBoundingClientRect:()=>({top:0}),
          parentElement: {querySelector:()=>null, getBoundingClientRect:()=>({top:0})}}
        const camera = walkCamera(plot, {...result, visible:result.items}, 'jump', plan.peers)
        assert.equal(camera.zoom, zoom)
        assert.equal(camera.x + box.x * zoom, -900)
      }
    }
  }
  // 截图中的两张笔记位于同一标签组。手动缩窄任意一侧后，重复平铺仍然保留尺寸锁。
  for (const locked of ['note', 'terminal']) {
    let state = makeState(cards.slice(0, 2).map(c => ({...c, tabGroup:'a', lockedSize:locked === 'note'})), '0.md')
    let peer = {...cards[2], lockedSize:locked === 'terminal'}
    for (const mode of [undefined, undefined, 'columns']) {
      const plan = planTiles(state, 1800, 900, [peer], mode)
      assert.equal(plan.tiles.length, 2)
      state = tileCards(state, 1800, 900, plan)
      peer = plan.peers[0]
      const fixed = locked === 'note' ? state.items[0] : peer
      assert.equal(fixed.w, 390)
      assert.equal(fixed.lockedSize, true)
      assert.equal(state.items[0].w, state.items[1].w)
      assert.equal(peer.w + state.items[0].w + 16, 1800)
    }
  }
})
