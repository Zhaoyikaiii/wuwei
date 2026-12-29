import * as css from 'css-tree'
import {TOKEN, DENSITY, LAYOUT, dependency, utilities, tokenName, tokenFile, colorFix, densityFix, widthFix, pixels} from './rules.mjs'

const colors = new Set(css.lexer.getType('named-color').syntax.terms.map(term => term.name))
const colorFunction = /^(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color|device-cmyk)$/i
const paint = /^(?:(?:.*-)?color|fill|stroke|background(?:-image)?|border(?:-(?:block|inline)(?:-start|-end)?|-(?:top|bottom|left|right))?|outline|column-rule|text-decoration|text-emphasis|(?:-webkit-)?(?:text-stroke|mask(?:-image)?))$/
const motion = /^(?:animation|transition)(?:-timing-function)?$|^easing$/
const timingKeyword = /^(?:ease(?:-in|-out|-in-out)?|linear|step-start|step-end)$/i
const rawHex = /^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i
const variableFix = 'Replace the legacy reference with var(--aui-*) or var(--ui-<prefix>-<name>). Remove literal fallbacks.'
const easingFix = 'Use var(--aui-ease) or a scoped easing token, including in transition and animation shorthands.'
const timeVariable = /-(?:dur(?:ation)?|delay)(?:-|$)/

// Each comma-separated shorthand has its own default easing, even when omitted.
function implicitEasing(value, base, report) {
  let duration, timing
  function endLayer() {
    if (duration && !timing) report(TOKEN, base + duration.loc.start.offset, 'easing', 'implicit ease', easingFix)
    duration = undefined
    timing = false
  }
  for (const part of value.children) {
    if (part.type === 'Operator' && part.value === ',') endLayer()
    if (part.type === 'Dimension' && /^(?:ms|s)$/i.test(part.unit) && +part.value > 0) duration = part
    if (part.type === 'Identifier' && timingKeyword.test(part.name)) timing = true
    if (part.type === 'Function') {
      if (part.name === 'var' && timeVariable.test(part.children.first?.name)) duration = part
      else if (/^(?:var|cubic-bezier|steps|linear)$/i.test(part.name)) timing = true
    }
  }
  endLayer()
}

function shadowLayers(value, base, report, checkTokens, canvas = false) {
  let lengths = []
  for (const part of value.children) {
    if (part.type === 'Operator' && part.value === ',') lengths = []
    if (part.type !== 'Dimension' && part.type !== 'Number') continue
    if (!lengths.length && checkTokens) {
      report(TOKEN, base + part.loc.start.offset, 'shadow', 'literal shadow layer', 'Reference the entire shadow with var(--aui-shadow-popover) or a scoped shadow token.')
    }
    lengths.push(pixels(part.value, part.unit || ''))
    const deskShadow = canvas && lengths[0] === 0 && lengths[1] === 8 && lengths[2] === 24
    if (lengths.length === 3 && lengths[2] >= 15 && !deskShadow) {
      report(DENSITY, base + part.loc.start.offset, 'heavy-shadow', css.generate(part), densityFix)
    }
  }
}

function inspectValue(prop, value, base, {file, report}, inline = false) {
  const custom = prop.startsWith('--')
  const literalsAllowed = file === tokenFile && custom
  const radius = /^(?:border(?:-[a-z]+)*-radius|--(?:.*-)?radius(?:-.*)?)$/.test(prop)
  const shadow = /^(?:(?:box|text)-shadow|--(?:.*-)?shadow(?:-.*)?)$/.test(prop)
  const easing = motion.test(prop) || /^--(?:.*-)?(?:ease|easing)(?:-.*)?$/.test(prop)
  const color = paint.test(prop) || custom && /-(?:bg|fg|ink|line|accent|border|surface|fill|stroke|text|muted|color)$/.test(prop)
  const visual = color || radius || shadow || easing || /^(?:--aui-|--ui-)/.test(prop) || prop === 'filter'
  const backdrop = /^(?:-webkit-)?backdrop-filter$/.test(prop)
  const shorthand = prop === 'transition' || prop === 'animation'
  if (shorthand) implicitEasing(value, base, report)

  css.walk(value, function (node) {
    const at = base + node.loc.start.offset
    if (shadow && node.type === 'Value') shadowLayers(node, base, report, !literalsAllowed, literalsAllowed && prop === '--aui-shadow-canvas')
    if (node.type === 'Function' && node.name === 'drop-shadow') shadowLayers(node, base, report, !literalsAllowed)
    if (backdrop && node.type === 'Function' && node.name.toLowerCase() === 'blur' &&
        node.children.first && !/^0(?:px|r?em)?$/.test(css.generate(node.children.first))) {
      report(DENSITY, at, 'backdrop-blur', css.generate(node), densityFix)
    }
    if (radius && (node.type === 'Dimension' || node.type === 'Percentage' || inline && node.type === 'Number' && !this.function) && +node.value !== 0) {
      const size = pixels(node.value, node.unit || (inline ? '' : '%'))
      if (size >= 16) report(DENSITY, at, 'large-radius', css.generate(node), densityFix)
      if (!literalsAllowed) report(TOKEN, at, 'radius', css.generate(node), 'Use var(--aui-radius) or a scoped radius token.')
    }
    // Token declarations may define values, but cannot proxy an old namespace.
    if (node.type === 'Function' && node.name.toLowerCase() === 'var' && visual) {
      const ref = node.children.first.name
      const time = shorthand && timeVariable.test(ref)
      if (!time && !tokenName.test(ref)) report(TOKEN, at, 'variable', ref, variableFix)
    }
    if (literalsAllowed) return
    if (node.type === 'Function') {
      const name = node.name.toLowerCase()
      if (colorFunction.test(name)) {
        report(TOKEN, at, 'literal-color', css.generate(node), colorFix)
        return this.skip
      }
      if (/^(?:cubic-bezier|steps|linear)$/.test(name) && (easing || custom)) {
        report(TOKEN, at, 'easing', css.generate(node), easingFix)
      }
    }
    if (node.type === 'Hash' && rawHex.test(node.value)) {
      report(TOKEN, at, 'literal-color', '#' + node.value, colorFix)
    }
    if (node.type === 'Identifier') {
      if ((color || shadow || custom) && colors.has(node.name.toLowerCase())) report(TOKEN, at, 'literal-color', node.name, colorFix)
      if (easing && timingKeyword.test(node.name)) report(TOKEN, at, 'easing', node.name, easingFix)
    }
  })
}

// CSS-in-JS objects, SVG presentation attributes and Web Animations options.
export function inlineValue(key, text, base, ctx) {
  const prop = key.startsWith('--') ? key : key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  if (!prop.startsWith('--') && !paint.test(prop) && !motion.test(prop) &&
      !/^(?:border(?:-[a-z]+)*-radius|(?:-webkit-)?backdrop-filter|box-shadow|text-shadow)$/.test(prop) &&
      !(prop === 'filter' && text.includes('drop-shadow('))) return false
  const value = css.parse(text, {context: 'value', positions: true, parseCustomProperty: true})
  inspectValue(prop, value, base, ctx, true)
  return true
}

export function isNumericStyle(prop, value) {
  return (prop === 'font-variant-numeric' && /\btabular-nums\b/.test(value)) ||
    (prop === 'font-family' || prop === 'font') && /var\(\s*--(?:aui-)?font-mono\s*[,)]/.test(value)
}

function selectors(list, stable, base, {report, numeric}) {
  if (list.type !== 'SelectorList') return
  for (const selector of list.children) {
    // Only the subject of ".timer > .icon" receives the declarations.
    const parts = selector.children.toArray()
    const subject = parts.slice(parts.findLastIndex(n => n.type === 'Combinator') + 1)
    const state = subject.some(n => n.type === 'PseudoClassSelector' && !['where', 'is'].includes(n.name) ||
      n.type === 'PseudoElementSelector' || n.type === 'AttributeSelector')
    for (const n of subject) {
      if (n.type === 'ClassSelector') numeric.add(n.name, base + n.loc.start.offset, report, {defined: true, stable: stable && !state})
      if (n.type === 'PseudoClassSelector' && ['where', 'is'].includes(n.name)) {
        selectors(n.children.first, stable && !state, base, {report, numeric})
      }
    }
  }
}

function atRule(node, base, {report}) {
  if (!node.prelude) return
  const name = node.name.toLowerCase()
  const params = node.prelude.value.replace(/\/\*[\s\S]*?\*\//g, s => ' '.repeat(s.length))
  const start = base + node.prelude.loc.start.offset
  if (name === 'media' && /\b(?:(?:min|max)-)?width\s*[:=<>)]/i.test(params)) {
    report(LAYOUT, base + node.loc.start.offset, 'viewport-width', '@media ' + params.trim(), widthFix)
  }
  if (name === 'apply') utilities(params, start, report)
  if (name === 'import') {
    const spec = /^(?:url\(\s*)?["']?([^\s"')]+)/i.exec(params)?.[1]
    if (spec) dependency(spec, start + params.indexOf(spec), report)
  }
}

export function stylesheet(text, base, ctx, context = 'stylesheet') {
  // Leave at-rule arguments intact for @apply variants and both media query syntaxes.
  const tree = css.parse(text, {
    context, positions: true, parseCustomProperty: true, parseAtrulePrelude: false,
    onParseError(error) { throw error },
  })
  css.walk(tree, function (node) {
    if (node.type === 'Atrule') atRule(node, base, ctx)
    if (node.type === 'Rule') {
      ctx.ui.rule(node, base, ctx.report, this.atrule)
      const stable = node.block.children.some(n => n.type === 'Declaration' && isNumericStyle(n.property, css.generate(n.value)))
      selectors(node.prelude, stable, base, ctx)
    }
    if (node.type === 'ClassSelector') utilities(css.ident.decode(node.name), base + node.loc.start.offset, ctx.report)
    if (node.type === 'Declaration') inspectValue(node.property.toLowerCase(), node.value, base, ctx)
  })
}
