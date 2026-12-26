import assert from 'node:assert/strict'
import test from 'node:test'
import {observeNearCanvas} from '../src/useNearCanvas.ts'

function scene() {
  const frames = new Map(), observers = []
  let moving = true, next = 0
  const plane = {style:{transform:'translate(0px,0px)'}, hasAttribute: name => name === 'data-camera-moving' && moving}
  const plot = {querySelector: () => plane}
  const cards = Array.from({length:5}, (_, i) => ({id:i, closest: () => plot}))
  globalThis.requestAnimationFrame = cb => { frames.set(++next, cb); return next }
  globalThis.cancelAnimationFrame = id => frames.delete(id)
  globalThis.IntersectionObserver = class {
    constructor(callback, options) {
      this.emit = (elements, isIntersecting) => callback(elements.map(target => ({target, isIntersecting})))
      this.root = options.root
      this.observed = new Set()
      observers.push(this)
    }
    observe(el) { this.observed.add(el) }
    unobserve(el) { this.observed.delete(el) }
    disconnect() { this.closed = true }
  }
  const step = () => {
    assert.equal(frames.size, 1)
    const [[id, cb]] = frames
    frames.delete(id)
    cb()
  }
  return {frames, observers, plot, plane, cards, step, move: value => { moving = value }}
}

test('画布共享可见性监听，平移时分帧唤醒并取消已离开或卸载的卡片', () => {
  const {frames, observers, plot, cards, step, move} = scene()
  const updates = []
  const remove = cards.map(card => observeNearCanvas(card, near => updates.push([card.id, near])))
  const [observer] = observers
  assert.equal(observers.length, 1)
  assert.equal(observer.root, plot)
  observer.emit(cards, true)
  assert.deepEqual(updates, [[0,true],[1,true]])
  observer.emit([cards[2]], false)
  remove[3]()
  step()
  assert.deepEqual(updates.slice(2), [[2,false],[4,true]])
  assert.equal(frames.size, 0)
  observer.emit(cards, false)
  observer.emit(cards, true)
  move(false)
  step()
  assert.deepEqual(updates.slice(-4), [[0,true],[1,true],[2,true],[4,true]])
  move(true)
  observer.emit(cards, false)
  observer.emit(cards, true)
  assert.equal(frames.size, 1)
  for (const i of [0,1,2,4]) remove[i]()
  assert.ok(observer.closed)
  assert.equal(observer.observed.size + frames.size, 0)
  const detach = observeNearCanvas(cards[0], () => {})
  assert.equal(observers.length, 2)
  detach()
})

test('等待中的阅读器和终端不增加每帧唤醒的笔记数', () => {
  const {observers, cards, frames, step, plane} = scene()
  const shown = []
  const remove = cards.map(card => observeNearCanvas(card, near => {
    if (near) shown.push(card.id)
  }, card.id < 2))
  const [observer] = observers
  observer.emit(cards, true)
  assert.deepEqual(shown, [2])
  plane.style.transform = 'translate(60px,0px)'
  step()
  assert.deepEqual(shown, [2,3])
  observer.emit(cards.slice(0, 2), false)
  step()
  assert.deepEqual(shown, [2,3,4])
  assert.equal(frames.size, 0)
  for (const detach of remove) detach()
})

test('快速掠过的阅读器和终端不启动，停稳后错开首绘，普通笔记不必等待', t => {
  const {observers, cards, frames, step, plane, move} = scene()
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const shown = []
  const remove = cards.map(card => observeNearCanvas(card, near => {
    if (near) shown.push(card.id)
  }, card.id !== 4))
  const [observer] = observers
  observer.emit(cards, true)
  assert.deepEqual(shown, [4])
  now = 120
  plane.style.transform = 'translate(100px,0px)'
  step()
  observer.emit([cards[0]], false)
  remove[1]()
  now += 90
  step()
  assert.deepEqual(shown, [4])
  // 按住鼠标而不再平移也能打开文件。
  now += 15
  step()
  assert.deepEqual(shown, [4,2])
  move(false)
  observer.emit([cards[4]], false)
  observer.emit([cards[4]], true)
  step()
  assert.deepEqual(shown, [4,2,4])
  step()
  assert.deepEqual(shown, [4,2,4,3])
  assert.equal(frames.size, 0)
  for (const i of [0,2,3,4]) remove[i]()
})
