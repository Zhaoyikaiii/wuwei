import * as css from 'css-tree'
import ts from 'typescript'
import {CANVAS, META, ACTIONS} from './rules.mjs'

const frame = {
  margin: '8px 8px 8px 0',
  'border-radius': 'var(--aui-radius-lg)',
  border: '1px solid var(--aui-shell-edge)',
  background: 'var(--aui-surface)',
  'box-shadow': 'var(--aui-shadow-canvas)',
}
const mono = /(?:^|-)(?:ui-meta|ui-path|file-path|cwd|hostname|host-name|machine-name|model-name|git-branch(?:-pill)?|mcp-count|progress-count|cron(?:-expression)?|duration|elapsed|nav-connection|bot-engine|project-phase)$/
const metadata = /^(?:hostname|machine|host|model|modelId|branch|cron|(?:duration|elapsed)(?:_?ms)?|cwd|filePath|path)$/i
const path = /^(?:cwd|filePath|path)$/i
const secondary = /(?:^|-)(?:secondary-actions?|quick-actions?|row-action|remove|delete|move|list-copy|note-focus)$/
const monoFix = 'Use .ui-meta or 12px var(--aui-font-mono) with tabular-nums for system metadata.'
const pathFix = 'Use PathLabel for list paths. Keep the full path in the title and shorten only the visible text.'
const actionsFix = 'Use .row-actions. Fade in on hover and focus-within and keep actions visible on touch.'

// Resolve the shared CSS once, including styles colocated in TSX. Only a base
// selector can establish a default. A hover or container override cannot.
export function signature() {
  const styles = new Map()
  const uses = new Map()
  const reveal = new Set()
  let app, shell, actions
  function required(name, at, report) {
    if (!uses.has(name)) uses.set(name, {at, report})
  }
  return {
    rule(node, base, report, atRule) {
      const declarations = {}
      for (const d of node.block.children) {
        if (d.type !== 'Declaration') continue
        const value = css.generate(d.value)
        declarations[d.property] = value
        if (d.property === 'font') {
          declarations['font-family'] = value
          declarations['font-size'] = value.match(/[\d.]+px/)?.[0]
          declarations['font-variant-numeric'] = 'normal'
        }
      }
      for (const selector of node.prelude.children) {
        const name = css.generate(selector)
        const at = base + selector.loc.start.offset
        if (declarations['box-shadow']?.includes('var(--aui-shadow-canvas)') && name !== '.app-shell') {
          report(CANVAS, at, 'canvas-shadow', name, 'Reserve the desk shadow for .app-shell.')
        }
        if (name === '.app-shell') {
          for (const [key, expected] of Object.entries(frame)) {
            if (key in declarations && declarations[key] !== expected) {
              report(CANVAS, at, 'canvas-edge', key, 'Use ' + key + ': ' + expected + ' on .app-shell.')
            }
          }
        }
        if (/\.row-actions$/.test(name)) {
          actions ??= {at, report}
          const media = atRule?.name === 'media' && atRule.prelude?.value.replace(/\s/g, '')
          const fine = media && media.includes('(hover:hover)') && media.includes('(pointer:fine)')
          if (name === '.row-actions' && declarations.opacity === '0' && fine) {
            reveal.add('hidden')
            if (declarations.transition?.includes('opacity')) reveal.add('transition')
          }
          if ((!atRule || fine) && declarations.opacity === '1') {
            if (name.includes(':hover')) reveal.add('hover')
            if (name.includes(':focus-within')) reveal.add('focus')
          }
          if (name === '.row-actions' && (declarations.display === 'none' || declarations.visibility === 'hidden' ||
              declarations.opacity !== undefined && (!fine || declarations.opacity !== '0'))) {
            report(ACTIONS, at, 'action-visibility', name, actionsFix)
          }
        }
        if (atRule || !/^\.[\w-]+$/.test(name)) continue
        const key = name.slice(1)
        if (mono.test(key)) required(key, at, report)
        styles.set(key, {...styles.get(key), ...declarations})
      }
    },
    element(item, report, attr, variants) {
      const {el, node, name, names, parent} = item
      const at = el.getStart()
      if (names.includes('app')) app = {at, report}
      if (parent?.names.includes('app')) {
        if (names.includes('app-shell')) {
          if (shell) report(CANVAS, at, 'duplicate-canvas', '.app-shell', 'Put secondary panes inside the existing workspace.')
          shell = {at, report}
        }
        if (name === 'header' || names.some(c => /(?:^|-)(?:topbar|header)$/.test(c))) {
          report(CANVAS, at, 'global-header', name, 'Move the page heading into the centered content inside .app-shell.')
        }
      }
      if (name === 'PathLabel') required('ui-path', at, report)
      for (const c of names) if (mono.test(c)) required(c, at, report)
      item.listRow = parent?.listRow || /^(?:li|tr|.*Row)$/.test(name) ||
        names.some(c => /(?:^|-)(?:row|list-item)$/.test(c)) || /^(?:row|listitem)$/.test(attr(el, 'role')?.text)
      item.actions = parent?.actions || names.includes('row-actions')
      if (names.includes('row-actions')) actions ??= {at, report}
      if (item.listRow && !item.actions) {
        const label = (attr(el, 'aria-label') ?? attr(el, 'label'))?.getText() ?? ''
        const command = /^(?:button|Button|select|Select|IconButton)$/.test(name) && (node.children ?? [])
          .some(c => ts.isJsxText(c) && /^(?:移至|移除|忽略|结束终端|Move to|Remove|Dismiss)$/i.test(c.text.trim()))
        if (names.some(c => secondary.test(c)) || attr(el, 'data-secondary') ||
            command ||
            /(?:更改状态|移至|查看局部关系|移除|忽略|结束终端|Move to|Change status|Remove|Dismiss)/i.test(label)) {
          report(ACTIONS, at, 'persistent-action', names[0] || name, actionsFix)
        }
      }
      item.meta = parent?.meta || ['code', 'time', 'option'].includes(name) || names.some(c => mono.test(c))
      for (const child of node.children ?? []) variants(child, expr => {
        if (!(ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr))) return
        const field = ts.isIdentifier(expr) ? expr.text : expr.name.text
        if (!metadata.test(field)) return
        if (item.listRow && path.test(field)) {
          report(META, expr.getStart(), 'raw-list-path', expr.getText(), pathFix)
        } else if (!item.meta) {
          report(META, expr.getStart(), 'metadata-field', expr.getText(), monoFix)
        }
      })
    },
    finish() {
      if (app && (!shell || styles.get('app')?.background !== 'var(--aui-shell)')) {
        app.report(CANVAS, app.at, 'canvas-base', '.app', 'Use --aui-shell behind navigation and a single inset .app-shell.')
      }
      if (shell) {
        const props = styles.get('app-shell') ?? {}
        for (const key of Object.keys(frame)) if (!props[key]) {
          shell.report(CANVAS, shell.at, 'missing-canvas-edge', key, 'Add ' + key + ': ' + frame[key] + ' to .app-shell.')
        }
      }
      for (const [key, {at, report}] of uses) {
        const s = styles.get(key) ?? {}
        if (!/var\(--(?:aui-)?font-mono\)/.test(s['font-family']) || s['font-size'] !== '12px' ||
            !s['font-variant-numeric']?.includes('tabular-nums')) report(META, at, 'metadata-type', '.' + key, monoFix)
        if (key === 'ui-path' && (s['white-space'] !== 'nowrap' || s.overflow !== 'hidden' || s['text-overflow'] !== 'ellipsis')) {
          report(META, at, 'multiline-path', '.' + key, pathFix)
        }
      }
      if (actions && reveal.size !== 4) actions.report(ACTIONS, actions.at, 'action-reveal', '.row-actions', actionsFix)
    },
  }
}
