import ts from 'typescript'
import {TOKEN, colorFix, dependency, utilities} from './rules.mjs'
import {inlineValue, isNumericStyle, stylesheet} from './styles.mjs'

function parse(text, file) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (source.parseDiagnostics.length) {
    const error = source.parseDiagnostics[0]
    const {line, character} = source.getLineAndCharacterOfPosition(error.start)
    throw Error((line + 1) + ':' + (character + 1) + ' ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  }
  return source
}

export function manifest(text, {file, report}) {
  JSON.parse(text)
  const source = parse(text, file)
  // Walk fields instead of grepping for package names in scripts or descriptions.
  const fields = /^(?:(?:dev|peer|optional)?dependencies|bundled?dependencies|overrides|resolutions|imports)$/i
  function check(node) {
    if (ts.isStringLiteral(node)) dependency(node.text, node.getStart(source) + 1, report)
    ts.forEachChild(node, check)
  }
  for (const prop of source.statements[0].expression.properties) {
    if (fields.test(prop.name.text)) check(prop.initializer)
    if (prop.name.text === 'packages' && ts.isObjectLiteralExpression(prop.initializer)) {
      for (const entry of prop.initializer.properties) {
        const path = entry.name.text
        if (!path || !ts.isObjectLiteralExpression(entry.initializer)) continue
        const installed = path.split('node_modules/').at(-1)
        dependency(installed, entry.name.getStart(source) + 1 + path.length - installed.length, report)
        const name = entry.initializer.properties.find(p => p.name.text === 'name')?.initializer
        if (name && ts.isStringLiteral(name) && name.text !== installed) check(name)
      }
    }
  }
}

function moduleSpecifier(node) {
  const p = node.parent
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return p.moduleSpecifier === node
  if (ts.isExternalModuleReference(p)) return true
  if (ts.isLiteralTypeNode(p) && ts.isImportTypeNode(p.parent)) return true
  return ts.isCallExpression(p) && p.arguments[0] === node &&
    (p.expression.kind === ts.SyntaxKind.ImportKeyword || /^(?:require|require\.resolve|module\.require)$/.test(p.expression.getText()))
}

// Keep original offsets and newlines even in CSS with interpolated animation durations.
function template(node, source) {
  const start = node.getStart(source) + 1
  let end = node.head.end - 2
  let result = source.text.slice(start, end)
  for (const {literal} of node.templateSpans) {
    const next = literal.getStart(source) + 1
    result += source.text.slice(end, next).replace(/[^\r\n]/g, 'x')
    end = literal.end - (ts.isTemplateTail(literal) ? 1 : 2)
    result += source.text.slice(next, end)
  }
  return result
}

function valueOwner(node) {
  let parent = node.parent
  while (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isJsxExpression(parent) ||
         ts.isConditionalExpression(parent) && parent.condition !== node ||
         ts.isBinaryExpression(parent) && parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
    node = parent
    parent = node.parent
  }
  if (ts.isPropertyAssignment(parent) && parent.initializer === node || ts.isJsxAttribute(parent)) {
    return parent.name.text
  }
  if (ts.isVariableDeclaration(parent)) return parent.name.text
  if (ts.isBinaryExpression(parent) && ts.isPropertyAccessExpression(parent.left)) return parent.left.name.text
  if (ts.isCallExpression(parent) && parent.arguments[1] === node && ts.isStringLiteralLike(parent.arguments[0]) &&
      ts.isPropertyAccessExpression(parent.expression) && /^(setProperty|setAttribute)$/.test(parent.expression.name.text)) {
    return parent.arguments[0].text
  }
  return ''
}

function inlineNumbers(attr) {
  const style = attr.parent.properties.find(p => ts.isJsxAttribute(p) && p.name.text === 'style')?.initializer?.expression
  return style && ts.isObjectLiteralExpression(style) && style.properties.some(p => ts.isPropertyAssignment(p) &&
    ts.isStringLiteralLike(p.initializer) &&
    isNumericStyle(p.name.text?.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), p.initializer.text))
}

function classes(node, text, offset, ctx) {
  const attr = ts.findAncestor(node, n => ts.isJsxAttribute(n) || ts.isStatement(n))
  const inClass = attr && ts.isJsxAttribute(attr) && /^class(?:Name)?$/.test(attr.name.text)
  if (inClass || text.includes('-')) utilities(text, offset, ctx.report)
  if (!inClass) return false
  const stable = /\btabular-nums\b/.test(text) || inlineNumbers(attr)
  for (const m of text.matchAll(/(?:^|(?<=\s))[\w-]+(?=\s|$)/g)) {
    ctx.numeric.add(m[0], offset + m.index, ctx.report, {stable})
  }
  return true
}

function isSheet(node, text) {
  const p = node.parent
  if (ts.isTaggedTemplateExpression(p) && p.tag.getText() === 'css') return true
  if (ts.isJsxExpression(p) && ts.isJsxElement(p.parent) && p.parent.openingElement.tagName.getText() === 'style') return true
  if (ts.isVariableDeclaration(p) && /(?:css|styles?)$/i.test(p.name.getText()) && text.includes('{')) return true
  return /^\s*(?:\/\*[\s\S]*?\*\/\s*)*(?:@(?:media|container|layer|keyframes|supports|import)\b|[.#:*&[][^;{}]*\{|[a-z][\w-]*\s*\{\s*[\w-]+\s*:)/i.test(text)
}

function literal(node, text, offset, ctx) {
  if (moduleSpecifier(node)) return dependency(text, offset, ctx.report)
  if (ts.isLiteralTypeNode(node.parent)) return
  if (isSheet(node, text)) return stylesheet(text, offset, ctx, text.includes('{') ? 'stylesheet' : 'declarationList')
  const key = valueOwner(node)
  if (key === 'cssText' || key === 'style' && text.includes(':')) return stylesheet(text, offset, ctx, 'declarationList')
  if (key && inlineValue(key, text, offset, ctx)) return
  if (classes(node, text, offset, ctx)) return
  // Color constants, canvas palettes and non-style JSX props. Fragment references aren't colors.
  if (key === 'href' || key === 'xlinkHref' || key === 'src' ||
      ts.isCallExpression(node.parent) && /(?:querySelector(?:All)?|closest|matches)$/.test(node.parent.expression.getText())) return
  const raw = /(?<![\w/#])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])|\b(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch))\([^)]*\)/gi
  for (const match of text.matchAll(raw)) {
    if (!/(?:url\(\s*["']?|[\w-]+-\[)$/i.test(text.slice(0, match.index))) {
      ctx.report(TOKEN, offset + match.index, 'literal-color', match[0], colorFix)
    }
  }
}

export function typescript(text, ctx) {
  const source = parse(text, ctx.file)
  function visit(node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const content = ts.isTemplateExpression(node) ? template(node, source) : node.rawText ?? node.text
      literal(node, content, node.getStart(source) + 1, ctx)
    } else if (ts.isNumericLiteral(node)) {
      const key = valueOwner(node)
      if (key && /radius$/i.test(key)) inlineValue(key, node.text, node.getStart(source), ctx)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  ctx.ui.source(source, ctx.report)
}
