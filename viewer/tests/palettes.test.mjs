import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {palettes, parsePalette} from '../src/palettes.ts'
import {nodeColor, nodeColorIndex, nodeColors, typeColor} from '../src/globalTypes.ts'

test('only known palette IDs are restored from local preferences', () => {
  for (const id of Object.keys(palettes)) assert.equal(parsePalette(id), id)
  for (const id of [undefined, '', 'system', 'dark', 'removed', '__proto__', 'constructor']) {
    assert.equal(parsePalette(id), 'affect')
  }
})

test('sidebar markers and cached graph nodes use the same theme color slots', () => {
  const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  for (const name of nodeColors) assert.ok(css.includes('@property ' + name + ' {'), name)
  for (const [path, node_type, key] of [['index.md', 'note', 'note'], ['docs/a.md', 'note', 'docs'], ['docs/b.md', 'task', 'task']]) {
    const node = {path, node_type}
    assert.equal(nodeColor(node), typeColor(key))
    assert.equal(nodeColor(node), `var(${nodeColors[nodeColorIndex(node)]})`)
  }
})

test('Silver 35 keeps distinct chromatic node colors on both canvas backgrounds', () => {
  const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  const silver = css.match(/\[data-palette=silver35\]\s*\{([^}]+)\}/)[1]
  const tokens = [...silver.matchAll(/(--[\w-]+):\s*light-dark\(\s*(#\w+),\s*(#\w+)\s*\)/g)]
  for (const index of [2, 3]) {
    const colors = Object.fromEntries(tokens.map(token => [token[1], token[index]]))
    const bg = luminance(colors['--aui-graph'])
    const nodes = nodeColors.map(name => colors[name])
    assert.equal(new Set(nodes).size, nodeColors.length)
    for (const hex of nodes) {
      const rgb = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16))
      assert.ok(Math.max(...rgb) - Math.min(...rgb) >= 48, `${hex} is too close to gray`)
      const fg = luminance(hex)
      assert.ok((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 3, hex)
    }
  }
})

function channels(hex) {
  return hex.slice(1).match(hex.length === 4 ? /./g : /../g)
    .map(pair => parseInt(pair.length === 1 ? pair.repeat(2) : pair, 16))
}

// The default ink is translucent, so contrast depends on the surface under it.
function luminance(color, background) {
  let values
  if (color.startsWith('rgba(')) {
    const [r, g, b, alpha] = color.slice(5, -1).split(',').map(Number)
    values = channels(background).map((bg, i) => bg * (1 - alpha) + [r, g, b][i] * alpha)
  } else values = channels(color)
  const rgb = values.map(value => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
}

test('every palette defines readable foregrounds for light and dark surfaces', () => {
  const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  for (const id of Object.keys(palettes)) {
    const block = css.match(new RegExp('\\[data-palette=' + id + '\\]\\s*\\{([^}]+)\\}'))?.[1]
    assert.ok(block, id)
    const tokens = [...block.matchAll(/--aui-(\w+):\s*light-dark\(\s*(#\w+),\s*(#\w+)\s*\)/g)]
    for (const [mode, index] of [['light', 2], ['dark', 3]]) {
      const base = css.match(new RegExp('\\[data-theme="' + mode + '"\\]\\s*\\{([^}]+)\\}'))[1]
      const colors = Object.fromEntries([...base.matchAll(/--aui-(\w+):\s*([^;]+);/g)].map(m => [m[1], m[2]]))
      for (const token of tokens) colors[token[1]] = token[index]
      assert.equal(colors.surface, colors.graph, id + ' uses the canvas color behind the graph')
      assert.ok(luminance(colors.shell) < luminance(colors.surface), id + ' ' + mode + ' has a distinct sunken shell')
      const channel = mode === 'light' ? '0' : '255'
      for (const [key, alpha] of [['ink',0.88],['muted',0.48],['placeholder',0.28],['subtle',0.025]]) {
        assert.ok(base.includes('--aui-' + key + ': rgba(' + [channel, channel, channel, alpha].join(', ') + ')'))
      }
      for (const bg of ['surface', 'graph']) {
        const surface = luminance(colors[bg])
        const foregrounds = bg === 'graph' ? ['text'] : ['ink', 'text', 'accent', 'keyword', 'string', 'number']
        for (const fg of foregrounds) {
          const text = luminance(colors[fg], colors[bg])
          const ratio = (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05)
          assert.ok(ratio >= 4.5, `${id} ${mode} ${fg} on ${bg} has contrast ${ratio}`)
        }
      }
    }
  }
})
