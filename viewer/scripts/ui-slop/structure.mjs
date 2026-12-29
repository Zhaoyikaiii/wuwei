import ts from 'typescript'
import * as css from 'css-tree'
import {BOX, CHROME, COPY, ICON, ID, PLACEHOLDER, DIVIDER} from './rules.mjs'
import {signature} from './signature.mjs'

const fillerEnglish = /^(?:(?:easily|quickly|seamlessly)\s+)?(?:manage (?:your|all your)|overview of|monitor and (?:configure|manage)|view and manage|configure your|here you can|this (?:page|panel|section) (?:allows|lets|helps) you)\b/i
const fillerChinese = /^(?:(?:在这里|在此)(?:您|你)?(?:可以)?(?:管理|查看|监控|配置)|(?:管理|轻松管理)(?:您的|你的)|(?:点击|选择)(?:左侧|右侧).{1,32}即可(?:查看|预览|实时预览)|(?:您|你)?可以在输入框.{1,24}(?:选择|输入)|(?:集中|一站式|统一)管理(?:所有|全部|你的|您的))/
const rawIdentity = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|(?:[a-z]:[\\/]|\\\\)[^<>\n]*?\.(?:exe|bat|cmd|com)\b|(?:^|[\s"'])\/(?:(?:[\w./-]+\/)?s?bin\/[\w.-]+|Applications\/[^<>\n]+\.app\/Contents\/MacOS\/[^/\n]+)/i
const healthy = /^(?:healthy|ready|synced|synchronized|ok|online|connected|success|normal|running|idle|active|completed?|done|正常|健康|已就绪|就绪|已同步|同步成功|在线|已连接|空闲|运行中|已完成)$/i
const attr = (el, name) => el.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.text === name)?.initializer
const element = n => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)
const open = n => n.openingElement ?? n
const tag = n => open(n).tagName.getText().split('.').at(-1)
const textOf = n => ts.isJsxText(n) ? n.text.trim() : n.getText()

// Follow local literal constants in the closest lexical scope, without evaluating application code.
const bindings = new WeakMap()
function constant(identifier) {
  for (let owner = identifier.parent; owner; owner = owner.parent) {
    if (ts.isFunctionLike(owner) && owner.parameters.some(p => p.name.getText() === identifier.text)) return
    if (!ts.isBlock(owner) && !ts.isSourceFile(owner)) continue
    if (!bindings.has(owner)) {
      const values = new Map()
      for (const statement of owner.statements) {
        if (!ts.isVariableStatement(statement)) continue
        for (const declaration of statement.declarationList.declarations) {
          const n = declaration.initializer
          const literal = n && (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n) ||
            (ts.isCallExpression(n) && ['tr','t'].includes(n.expression.getText()) &&
              n.arguments.length && ts.isStringLiteralLike(n.arguments[0])))
          values.set(declaration.name.getText(), literal && (statement.declarationList.flags & ts.NodeFlags.Const) ? n : undefined)
        }
      }
      bindings.set(owner, values)
    }
    const values = bindings.get(owner)
    if (values.has(identifier.text)) return values.get(identifier.text)
  }
}

// Only visit output alternatives. Conditions, key props, event handlers and API payloads are not labels.
function variants(n, visit) {
  if (!n) return
  if (ts.isIdentifier(n)) {
    const value = constant(n)
    if (value) return variants(value, visit)
  }
  if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return variants(n.expression, visit)
  if (ts.isConditionalExpression(n)) {
    variants(n.whenTrue, visit)
    variants(n.whenFalse, visit)
  } else if (ts.isBinaryExpression(n) && ['&&', '||', '??'].includes(n.operatorToken.getText())) {
    if (n.operatorToken.getText() !== '&&') variants(n.left, visit)
    variants(n.right, visit)
  } else visit(n)
}

function strings(node, visit) {
  variants(node, n => {
    if (ts.isJsxText(n) || ts.isStringLiteralLike(n)) visit(n.text.trim(), n)
    if (ts.isTemplateExpression(n)) visit([n.head.text, ...n.templateSpans.map(s => s.literal.text)].join('…'), n)
    if (ts.isCallExpression(n) && /^(?:tr|t|i18n\.t)$/.test(n.expression.getText())) strings(n.arguments[0], visit)
    if (ts.isBinaryExpression(n) && n.operatorToken.getText() === '+') {
      if (ts.isStringLiteralLike(n.left) && ts.isStringLiteralLike(n.right)) visit(n.left.text + n.right.text, n)
      else {
        strings(n.left, visit)
        strings(n.right, visit)
      }
    }
  })
}

function classes(el) {
  const names = []
  const read = n => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) strings(n, s => names.push(...s.split(/\s+/)))
    else if (ts.isCallExpression(n)) n.arguments.forEach(a => variants(a, read))
    else if (ts.isBinaryExpression(n)) { variants(n.left, read); variants(n.right, read) }
  }
  variants(attr(el, 'className') ?? attr(el, 'class'), read)
  return names
}

function paint(target, prop, value) {
  const enabled = !/^(?:none|hidden|transparent|unset|initial|0(?:px)?)(?:\s|$)|\btransparent$/.test(value)
  if (/^border(?:-width|-style)?$/.test(prop)) target.frame = enabled
  if (/^background(?:-color)?$/.test(prop)) target.fill = enabled
  if (/^border-(?:top|bottom|block(?:-start|-end)?)(?:-width|-style)?$/.test(prop)) {
    target[prop] = enabled && value
  }
}

// Match static class/type compounds from the subject back to its ancestors.
// A transient hover or focus treatment never counts as a permanent box.
function selectorParts(selector) {
  const parts = [[]]
  for (const n of selector.children) {
    if (n.type === 'Combinator') {
      if (![' ', '>'].includes(n.name)) return
      parts.push([])
    } else if (n.type === 'ClassSelector') parts.at(-1).push('.' + n.name)
    else if (n.type === 'TypeSelector' && n.name !== '*') parts.at(-1).push(n.name)
    else if (n.type === 'PseudoClassSelector' && ['is', 'where'].includes(n.name)) {
      parts.at(-1).push(css.generate(n.children.first).split(','))
    } else return
  }
  if (parts.every(p => p.length)) return parts.reverse()
}

function matches([subject, ...ancestors], item) {
  if (!subject.every(name => [name].flat().some(key => item.keys.has(key)))) return false
  if (!ancestors.length) return true
  for (let parent = item.parent; parent; parent = parent.parent) {
    if (matches(ancestors, parent)) return true
  }
  return false
}

function surface(item, rules) {
  const values = {}
  for (const key of item.keys) {
    for (const rule of rules.get(key) ?? []) if (matches(rule.parts, item)) Object.assign(values, rule.values)
  }
  for (const name of item.names) {
    const c = name.replace(/^(?:(?:sm|md|lg|xl|2xl|dark):)+/, '').replace(/^!|!$/g, '')
    if (/^border(?:-[1-9]\d*)?$/.test(c)) values.frame = true
    if (/^bg-(?!transparent|none)/.test(c)) values.fill = true
    if (/^border-[tby](?:-[1-9]\d*)?$/.test(c)) values[c] = /^border-[tb](?:-1)?$/.test(c) ? '1px' : true
  }
  variants(attr(item.el, 'style'), obj => {
    if (ts.isObjectLiteralExpression(obj)) for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue
      const name = p.name.text?.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
      variants(p.initializer, v => paint(values, name, v.text ?? v.getText()))
    }
  })
  const panel = /^(?:Card|Panel|Box|Surface|StatCard)$/.test(item.name)
  const frame = values.frame ?? panel
  // A canvas or landmark with one open edge is not the first level of a card.
  // A real enclosing border always starts a new level, including on landmarks.
  const role = attr(item.el, 'role')?.text
  const landmark = /^(?:main|aside|nav|header|footer)$/.test(item.name) ||
    /^(?:main|navigation|complementary|banner|contentinfo|toolbar)$/.test(role) ||
    item.names.some(c => /(?:^|-)(?:app|shell|canvas|sidebar|workspace|rail|toolbar|topbar|header|layout|stage)$/.test(c))
  const card = item.names.some(c => /(?:^|-)(?:panel|card|box)$/.test(c))
  const filled = frame || (values.fill && (card || !landmark))

  // A single hairline between list items is a reading guide. Keep detecting
  // stacked bars, double rules and heavy edges even when a list contains them.
  const edges = Object.entries(values).filter(([key, value]) => key.startsWith('border-') && value)
  const listItem = /^(?:li|tr|.*(?:Row|ListItem))$/.test(item.name) || /^(?:row|listitem)$/.test(role) ||
    item.names.some(c => /(?:^|-)(?:row|item)$/.test(c))
  const guide = listItem && edges.length === 1 && !/^border-block(?:-width|-style)?$/.test(edges[0][0]) &&
    /(?:^|\s)1px(?:\s|$)/.test(edges[0][1])
  const divider = item.name === 'hr' || (edges.length > 0 && !guide)
  return {frame, filled, divider}
}

function checkText(item, translations, report) {
  const {el, node, marker, names} = item
  const inspect = (kind, value) => strings(value, (s, n) => {
    const pos = n.getStart()
    const labels = [s, translations.get(s)].filter(Boolean).map(label => label.replace(/\s+/g, ' ').trim())
    if (kind === 'placeholder') {
      const long = [s, translations.get(s)].find(label => label && [...label].length > 16)
      if (long) report(PLACEHOLDER, pos, 'long-placeholder', long, 'Use a hint of at most 16 characters in each locale.')
      return
    }
    if (marker && labels.some(label => healthy.test(label))) {
      report(CHROME, pos, 'normal-status', s, 'Omit the normal status. Mark exceptions only.')
    }
    if (kind === 'status') return
    if (labels.some(label => fillerEnglish.test(label) || fillerChinese.test(label))) report(COPY, pos, 'filler', s, 'Remove this introductory copy.')
    if (labels.some(label => rawIdentity.test(label))) report(ID, pos, 'raw-identity', s, 'Display a short process or session name.')
  })
  function inspectField(value) {
    variants(value, expr => {
      if (ts.isTemplateExpression(expr)) return expr.templateSpans.forEach(span => inspectField(span.expression))
      if (ts.isBinaryExpression(expr) && expr.operatorToken.getText() === '+') {
        inspectField(expr.left)
        inspectField(expr.right)
        return
      }
      if (ts.isCallExpression(expr) && /^(?:tr|t|i18n\.t)$/.test(expr.expression.getText())) {
        expr.arguments.slice(1).forEach(inspectField)
        return
      }
      if (!ts.isIdentifier(expr) && !ts.isPropertyAccessExpression(expr)) return
      const field = expr.getText()
      if (/^(?:[\w$.?]+\.)?(?:uuid|sessionUuid|session_?id|agent_?id|group_id|terminal_?id|executablePath|exePath|processPath|program|executable)$/i.test(field) ||
          /(?:^|\.)(?:session|agent|terminal|process)\??\.id$|\.(?:terminal|address)$/.test(field)) {
        report(ID, expr.getStart(), 'raw-field', field, 'Shorten session IDs and process paths before rendering.')
      }
    })
  }
  function inspectLabel(kind, value) {
    inspect(kind, value)
    inspectField(value)
  }
  for (const name of ['subtitle', 'subTitle', 'description', 'label', 'title', 'placeholder']) inspectLabel(name, attr(el, name))
  if (marker) for (const name of ['state', 'variant', 'status', 'tone', 'data-state', 'data-status']) inspect('status', attr(el, name))
  for (const child of node.children ?? []) inspectLabel('child', child)
  if (!/^(?:button|Button|li|ListItem|MenuItem|NavItem|DropdownMenuItem)$/.test(item.name) &&
      !names.some(c => /(?:^|-)(?:list-item|secondary-item|menu-item|nav-item)$/.test(c))) return
  const kids = (node.children ?? []).filter(c => textOf(c) && !(ts.isJsxExpression(c) && !c.expression))
  const icon = n => element(n) && (/^(?:Icon|Glyph|svg|\w+Icon|Mark)$/.test(tag(n)) ||
    classes(open(n)).some(c => /(?:^|-)icon$/.test(c)))
  const labeled = kids.slice(1).some(c => {
    if (element(c)) return !icon(c) && !/^(?:kbd|LauncherBadge|Counter)$/.test(tag(c))
    if (!ts.isJsxExpression(c)) return true
    const expr = c.expression
    if (ts.isBinaryExpression(expr) && expr.operatorToken.getText() === '&&' && element(expr.right)) {
      return !classes(open(expr.right)).some(k => /(?:^|-)count$/.test(k))
    }
    return true
  }) || attr(el, 'label')
  if (labeled && kids.length) variants(kids[0], first => {
    if (icon(first)) report(ICON, first.getStart(), 'leading-icon', tag(first), 'Remove the decorative icon before the label.')
  })
  if (kids.length || attr(el, 'label')) for (const key of ['icon', 'leadingIcon', 'startIcon']) {
    const prop = attr(el, key)
    if (prop) report(ICON, prop.getStart(), 'leading-icon', key, 'Use the text label alone.')
  }
}

export function structure() {
  const design = signature()
  const rules = new Map()
  const sources = []
  const translations = new Map()
  return {
    rule(node, base, report, atRule) {
      if (node.prelude.type !== 'SelectorList') return
      design.rule(node, base, report, atRule)
      const values = {}
      for (const d of node.block.children) if (d.type === 'Declaration') paint(values, d.property, css.generate(d.value))
      if (!Object.keys(values).length) return
      for (const selector of node.prelude.children) {
        const parts = selectorParts(selector)
        if (!parts) continue
        for (const key of [parts[0][0]].flat()) {
          if (!rules.has(key)) rules.set(key, [])
          rules.get(key).push({parts, values})
        }
      }
    },
    source(file, report) {
      if (file.fileName.endsWith('/locales/en.ts')) {
        function collect(n) {
          if (ts.isPropertyAssignment(n) && ts.isStringLiteralLike(n.initializer)) translations.set(n.name.text, n.initializer.text)
          ts.forEachChild(n, collect)
        }
        collect(file)
      }
      if (file.languageVariant === ts.LanguageVariant.JSX) sources.push({file, report})
    },
    finish() {
      for (const {file, report} of sources) {
        function walk(node, parent, box, row) {
          if (ts.isConditionalExpression(node)) {
            // Mutually exclusive branches share the same available status slot.
            const last = parent?.lastDivider
            const before = row?.used
            walk(node.whenTrue, parent, box, row)
            const used = row?.used
            const divider = parent?.lastDivider
            if (parent) parent.lastDivider = last
            if (row) row.used = before
            walk(node.whenFalse, parent, box, row)
            if (row) row.used ||= used
            if (parent) parent.lastDivider ||= divider
            return
          }
          if (!element(node)) return ts.forEachChild(node, n => walk(n, parent, box, row))
          const el = open(node)
          const name = tag(node)
          const names = classes(el)
          const marker = /(?:Badge|Chip|StatusDot|StatusPill)$/.test(name) ||
            names.some(c => /(?:^|-)(?:badge|chip|status-dot|status-pill|live-dot)$/.test(c))
          const item = {node, el, name, names, marker: marker || parent?.marker, parent, keys: new Set([name, ...names.map(n => '.' + n)])}
          const {frame, filled, divider} = surface(item, rules)
          const label = names[0] || name
          const pos = el.getStart()
          const container = names.some(c => /(?:^|-)(?:card|box|panel|container)$/.test(c)) || /^(?:div|article|aside|section|fieldset|details|ul|ol|li|form|main|header|footer|nav|dialog|table|figure|[A-Z]\w*(?:Card|Panel|Box|Container)|Card|Box|Panel|Surface)$/.test(name)
          if (container && frame && box && !/^(?:pre|code|input|textarea|select|Input|TextField|TextArea|CodeBlock)$/.test(name)) report(BOX, pos, 'nested-box', label, 'Remove the inner frame under ' + box + ' and group with whitespace.')
          if (divider && (parent?.lastDivider || parent?.divider)) report(DIVIDER, pos, 'stacked-dividers', label, 'Use vertical space between bars instead of consecutive rules.')
          if (parent) parent.lastDivider = divider
          item.divider = divider
          if (/^(?:li|tr|.*(?:Row|ListItem))$/.test(name) ||
              (!row && /^(?:header|h[1-6]|.*(?:Header|TitleBar|Toolbar))$/.test(name)) ||
              names.some(c => /(?:^|-)(?:row|item)$/.test(c)) ||
              (!row && names.some(c => /(?:^|-)(?:header|head|title|titlebar|toolbar|title-bar)$/.test(c))) ||
              /^(?:row|listitem|heading|toolbar)$/.test(attr(el, 'role')?.text)) row = {used: false}
          if (marker && row) {
            if (row.used) report(CHROME, pos, 'status-stack', label, 'Keep at most one exception marker per row or heading.')
            row.used = true
          }
          checkText(item, translations, report)
          design.element(item, report, attr, variants)
          const scope = container && filled ? label : box
          for (const child of node.children ?? []) walk(child, item, scope, row)
          for (const prop of el.attributes.properties) if (prop.initializer) walk(prop.initializer, item, scope, row)
        }
        walk(file)
      }
      design.finish()
    },
  }
}
