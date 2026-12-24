import test from 'node:test'
import assert from 'node:assert/strict'
import {centerLine, scrollDelta, writingInset} from '../src/writingViewport.ts'

test('centering uses the card viewport and compensates for canvas zoom', () => {
  for (const zoom of [0.5, 1, 1.25, 2]) {
    const panel = {top: 90, bottom: 90 + 320 * zoom}
    const line = y => ({top: 90 + (y - 10) * zoom, bottom: 90 + (y + 10) * zoom})
    assert.equal(scrollDelta(panel, line(160), 320), 0)
    assert.equal(scrollDelta(panel, line(270), 320), 110)
    assert.equal(scrollDelta(panel, line(10), 320), -150)
  }
  assert.equal(scrollDelta({top: 80, bottom: 80}, {top: 0, bottom: 0}, 0), 0)
})

test('only the focused caret follows typing, including at a wrapped line boundary', () => {
  const panel = {
    style: {getPropertyValue: () => '150px'}, scrollTop: 370, offsetHeight: 300,
    getBoundingClientRect: () => ({top: 100, bottom: 400}),
  }
  const contentDOM = {}, main = {head: 42, assoc: -1, empty: true}
  const view = {
    dom: {closest: () => panel}, contentDOM, root: {activeElement: contentDOM},
    state: {selection: {main}}, plugin: () => null,
    coordsAtPos(pos, side) {
      assert.equal(pos, 42)
      assert.equal(side, -1)
      return {top: 360, bottom: 380}
    },
    requestMeasure({read, write}) { write(read(this)) },
  }
  centerLine(view)
  assert.equal(panel.scrollTop, 490)
  assert.equal(panel.scrollTop - writingInset(panel), 340)
  main.empty = false
  centerLine(view)
  main.empty = true
  view.root.activeElement = null
  centerLine(view)
  view.root.activeElement = contentDOM
  panel.style.getPropertyValue = () => ''
  centerLine(view)
  assert.equal(panel.scrollTop, 490)
  assert.equal(writingInset(panel), 0)
})
