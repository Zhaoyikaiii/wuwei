import {readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs'
import {basename, join, relative, resolve, sep} from 'node:path'
import {parseArgs} from 'node:util'
import ts from 'typescript'
import {DEP, TOKEN, DENSITY, LAYOUT, numericClasses} from './ui-slop/rules.mjs'
import {stylesheet} from './ui-slop/styles.mjs'
import {manifest, typescript} from './ui-slop/typescript.mjs'

const root = resolve(import.meta.dirname, '../..')
const generated = new Set(['node_modules', '.git', 'dist', 'dist-desktop', 'coverage'])
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0

function* sources(targets) {
  const paths = new Set()
  function add(path) {
    if (statSync(path).isDirectory()) {
      for (const item of readdirSync(path, {withFileTypes: true})) {
        if (!generated.has(item.name) && !item.isSymbolicLink()) add(join(path, item.name))
      }
    } else if (basename(path) === 'package.json' || /\.(?:tsx?|css)$/.test(path)) {
      paths.add(path)
    }
  }
  for (const target of targets.length ? targets : [join(root, 'viewer')]) add(resolve(target))
  if (!paths.size) throw Error('No .tsx, .ts, .css or package.json files to scan.')
  for (const path of [...paths].sort()) {
    yield [relative(root, path).split(sep).join('/'), readFileSync(path, 'utf8')]
  }
}

export function lint(files) {
  const diagnostics = []
  const numeric = numericClasses()
  const byRule = {[DEP]: 0, [TOKEN]: 0, [DENSITY]: 0, [LAYOUT]: 0}
  let filesScanned = 0
  for (const [file, text] of files) {
    filesScanned++
    const starts = ts.computeLineStarts(text)
    function report(rule, offset, kind, value, fix) {
      const {line, character} = ts.computeLineAndCharacterOfPosition(starts, offset)
      diagnostics.push({file, line: line + 1, column: character + 1, rule, kind, value, fix})
      byRule[rule]++
    }
    const ctx = {file, report, numeric}
    try {
      if (basename(file) === 'package.json') manifest(text, ctx)
      else if (file.endsWith('.css')) stylesheet(text, 0, ctx)
      else typescript(text, ctx)
    } catch (e) {
      throw Error(file + ': ' + (e.formattedMessage || e.message), {cause: e})
    }
  }
  numeric.finish()
  diagnostics.sort((a, b) => compare(a.file, b.file) || a.line - b.line || a.column - b.column ||
    compare(a.rule, b.rule) || compare(a.kind, b.kind))
  const filesWithViolations = new Set(diagnostics.map(d => d.file)).size
  const summary = {filesScanned, filesWithViolations, total: diagnostics.length, byRule}
  return {summary, diagnostics}
}

function main() {
  const {values, positionals} = parseArgs({
    allowPositionals: true,
    options: {'report-only': {type: 'boolean'}, output: {type: 'string'}},
  })
  const result = lint(sources(positionals))
  const json = JSON.stringify(result) + '\n'
  if (values.output) {
    writeFileSync(values.output, json)
    console.log('ui-slop-lint', JSON.stringify(result.summary), values.output)
  } else {
    process.stdout.write(json)
  }
  if (result.summary.total && !values['report-only']) process.exitCode = 1
}

if (import.meta.main) {
  try {
    main()
  } catch (e) {
    console.error('ui-slop-lint:', e.message)
    process.exitCode = 2
  }
}
