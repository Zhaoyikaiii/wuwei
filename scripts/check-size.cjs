#!/usr/bin/env node
'use strict'

const {execFileSync} = require('node:child_process')
const {existsSync, readFileSync} = require('node:fs')
const {join, posix} = require('node:path')

const LIMITS = {
  go: {warn: 600, high: 1000, label: 'Go'},
  rust: {warn: 600, high: 1000, label: 'Rust'},
  ts: {warn: 600, high: 1000, label: 'TypeScript'},
  js: {warn: 500, high: 800, label: 'JavaScript'},
  css: {warn: 800, high: 1500, label: 'CSS'},
}

const EXCLUDED_PREFIXES = [
  'internal/hostpb/',
  'viewer/dist/',
  'viewer/dist-desktop/',
  'viewer/node_modules/',
  'viewer/src/locales/',
  'viewer/tests/',
  'hostd/target/',
  'build/',
  'bin/',
  'examples/',
]

const EXCLUDED_EXACT = new Set([
  'viewer/src/mygo.ts',
  'viewer/src/style.d.css.ts',
  'viewer/src/vendor.d.ts',
])

function normalizePath(file) {
  return String(file || '')
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
}

function classifyFile(rawPath) {
  const file = normalizePath(rawPath)
  if (!file || EXCLUDED_EXACT.has(file)) return null
  if (EXCLUDED_PREFIXES.some(prefix => file.startsWith(prefix))) return null
  if (file.includes('/testdata/')) return null

  const base = posix.basename(file)
  if (file.endsWith('.go')) {
    if (base.endsWith('_test.go') || base.endsWith('.pb.go')) return null
    return 'go'
  }
  if (file.endsWith('.rs')) return 'rust'
  if (file.endsWith('.ts') || file.endsWith('.tsx')) {
    if (base.endsWith('.d.ts') || /\.test\.tsx?$/.test(base)) return null
    return 'ts'
  }
  if (file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs')) {
    if (/\.test\.[cm]?js$/.test(base)) return null
    return 'js'
  }
  if (file.endsWith('.css')) return 'css'
  return null
}

function countLines(text) {
  if (!text) return 0
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
}

function evaluateFile(file, content, prevLines = null) {
  const lang = classifyFile(file)
  if (!lang) return null
  const limit = LIMITS[lang]
  const lines = countLines(content)
  if (lines <= limit.warn) return null
  const severity = lines > limit.high ? 'high' : 'warn'
  const delta = typeof prevLines === 'number' ? lines - prevLines : null
  return {
    file: normalizePath(file),
    lang,
    label: limit.label,
    lines,
    limit: limit.warn,
    highLimit: limit.high,
    severity,
    delta,
  }
}

function formatDelta(delta) {
  if (delta === null || delta === undefined) return ''
  if (delta > 0) return ` (+${delta})`
  if (delta < 0) return ` (${delta})`
  return ' (+0)'
}

function readHeadLines(file) {
  try {
    const prev = execFileSync('git', ['show', `HEAD:${normalizePath(file)}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    })
    return countLines(prev)
  } catch {
    return null
  }
}

function listTrackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024})
  return out.split('\0').filter(Boolean)
}

function listStagedFiles() {
  const out = execFileSync('git', ['diff', '--cached', '--diff-filter=ACMR', '--name-only', '-z'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return out.split('\0').filter(Boolean)
}

function listDiffFiles(range) {
  const out = execFileSync('git', ['diff', '--diff-filter=ACMR', '--name-only', '-z', range], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return out.split('\0').filter(Boolean)
}

function resolveTargets({files, staged, diffRange}) {
  if (files && files.length) return files
  if (staged) return listStagedFiles()
  if (diffRange) return listDiffFiles(diffRange)
  return listTrackedFiles()
}

function collectWarnings(targets, {withDelta, rootDir}) {
  const warnings = []
  for (const raw of targets) {
    const rel = normalizePath(raw)
    if (!classifyFile(rel)) continue
    const diskPath = rootDir === process.cwd() ? rel : join(rootDir, rel)
    if (!existsSync(diskPath)) continue
    const prevLines = withDelta ? readHeadLines(rel) : null
    const finding = evaluateFile(rel, readFileSync(diskPath, 'utf8'), prevLines)
    if (finding) warnings.push(finding)
  }
  return warnings.sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file))
}

function printGithubWarnings(warnings) {
  for (const w of warnings) {
    const level = w.severity === 'high' ? '强烈建议拆分' : '建议考虑拆分'
    const msg = `${w.label} 文件共 ${w.lines} 行${formatDelta(w.delta)}，超过提醒阈值 ${w.limit} 行（${level}）`
    console.log(`::warning file=${w.file},line=1,title=File size advisory::${msg}`)
  }
}

function printTerminalWarnings(warnings, {staged, diffRange}) {
  if (!warnings.length) {
    if (!staged && !diffRange) {
      console.log('size-lint: no source files exceed advisory thresholds.')
    }
    return
  }
  const yellow = process.stdout.isTTY ? '\x1b[33m' : ''
  const red = process.stdout.isTTY ? '\x1b[31m' : ''
  const reset = process.stdout.isTTY ? '\x1b[0m' : ''
  const scope = staged ? 'staged file(s)' : 'file(s)'
  console.log(`${yellow}size-lint (advisory, non-blocking): ${warnings.length} ${scope} exceed split thresholds:${reset}`)

  for (const w of warnings) {
    const color = w.severity === 'high' ? red : yellow
    const tag = w.severity === 'high' ? 'WARN!' : 'WARN '
    const hint = w.severity === 'high' ? 'consider splitting into focused modules' : 'getting large, consider splitting'
    console.log(
      `  ${color}${tag}${reset} [${w.label.padEnd(10)}] ${String(w.lines).padStart(5)} lines${formatDelta(w.delta).padEnd(8)} (>${w.limit})  ${w.file}  — ${hint}`,
    )
  }
}

function runCheck({files, staged = false, diffRange = '', github = false, rootDir = process.cwd()} = {}) {
  const targets = resolveTargets({files, staged, diffRange})
  const warnings = collectWarnings(targets, {withDelta: staged || Boolean(diffRange), rootDir})
  if (github) printGithubWarnings(warnings)
  else printTerminalWarnings(warnings, {staged, diffRange})
  return warnings
}

function parseArgs(argv) {
  const opts = {files: [], staged: false, diffRange: '', github: false}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--staged') opts.staged = true
    else if (arg === '--github') opts.github = true
    else if (arg === '--diff' && argv[i + 1]) opts.diffRange = argv[++i]
    else if (arg.startsWith('--diff=')) opts.diffRange = arg.slice('--diff='.length)
    else if (!arg.startsWith('-')) opts.files.push(arg)
  }
  return opts
}

if (require.main === module) {
  runCheck(parseArgs(process.argv.slice(2)))
}

module.exports = {
  LIMITS,
  classifyFile,
  countLines,
  evaluateFile,
  formatDelta,
  runCheck,
}
