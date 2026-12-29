import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {lint} from '../scripts/ui-slop-lint.mjs'
import {dependency} from '../scripts/ui-slop/rules.mjs'

const scan = (text, ext = 'tsx') => lint([['viewer/src/example.' + ext, text]]).diagnostics
const findings = diagnostics => diagnostics.map(d => [d.kind, d.value])
const clean = (text, ext) => assert.deepEqual(scan(text, ext), [])

test('the locked dependency graph stays free of banned UI packages, including aliases', () => {
  const {packages} = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  const banned = []
  for (const [path, entry] of Object.entries(packages)) {
    if (!path) continue
    const name = entry.name ?? path.split('node_modules/').at(-1)
    dependency(name, 0, () => banned.push(path))
    if (name === 'tailwind-merge') banned.push(path)
  }
  assert.deepEqual(banned, [])
})

test('the shared UI components and global design tokens pass the strict audit', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const result = spawnSync(process.execPath, ['scripts/ui-slop-lint.mjs', 'src/ui', 'src/styles/tokens.css',
    'src/styles/globals.css', 'src/styles/primitives.css', 'package.json'], {cwd, encoding: 'utf8'})
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('checks dependency names, overrides, aliases and bundles at their JSON locations', () => {
  const manifest = `{
    "description": "cmdk",
    "dependencies": {"@radix-ui/react-dialog": "1.2.0", "alias": "npm:vaul@1"},
    "devDependencies": {"class-variance-authority": "1"},
    "optionalDependencies": {"cmdk": "1"},
    "peerDependencies": {"radix-ui": "1"},
    "overrides": {"nested": {"@radix-ui/react-menu": "1"}},
    "bundledDependencies": ["vaul"]
  }`
  const d = lint([['viewer/package.json', manifest]]).diagnostics
  assert.deepEqual(d.map(d => d.line), [3, 3, 4, 5, 6, 7, 8])
  for (const item of d) {
    assert.equal(item.rule, 'SLOP-DEP-01')
    assert.equal(item.file, 'viewer/package.json')
    assert.ok(item.fix.includes('Remove'))
    assert.ok(manifest.split('\n')[item.line - 1].slice(item.column - 1).startsWith(item.value))
  }
})

test('finds module references in TS, TSX and CSS without flagging prose, similar names or local rewrites', () => {
  const d = scan(`// import "vaul"
import type {Dialog} from "@radix-ui/react-dialog"
import 'cmdk'
export {drawer} from 'vaul/subpath'
const c = require("class-variance-authority")
const d = import(` + '`@radix-ui/react-menu`' + `)
type V = import("vaul").Drawer
import x = require("radix-ui")
import {Menu} from './cmdk'
const text = "vaul"
import 'cmdk-local'`, 'ts')
  assert.deepEqual(d.map(d => d.line), [2, 3, 4, 5, 6, 7, 8])
  assert.ok(d.every(d => d.rule === 'SLOP-DEP-01'))
  assert.deepEqual(findings(scan('@import url("@radix-ui/themes/styles.css"); @import "vaul/index.css";', 'css')),
    [['dependency', '@radix-ui/themes/styles.css'], ['dependency', 'vaul/index.css']])
})

test('only token declarations in the exact global token file can contain raw colors', () => {
  const text = ':root { --aui-ink: #222; --aui-ease: ease; } .item {color: #f00}'
  const d = lint([['viewer/src/styles/tokens.css', text], ['viewer/src/other/tokens.css', text]]).diagnostics
  assert.deepEqual(d.map(d => d.value), ['#222', 'ease', '#f00', '#f00'])
  assert.deepEqual(d.map(d => d.file).filter(f => f.endsWith('/styles/tokens.css')), ['viewer/src/styles/tokens.css'])
  const aliases = lint([['viewer/src/styles/tokens.css', ':root { --aui-ink: var(--ink); --aui-surface: #fff }']])
  assert.deepEqual(findings(aliases.diagnostics), [['variable', '--ink']])
})

test('checks color fallbacks, scoped tokens, surface geometry and transition shorthand values', () => {
  const d = scan(`.item {
    --ui-box-bg: var(--aui-surface, #fff8);
    border: 1px solid var(--line);
    color: var(--ui-fg);
    background: linear-gradient(rgb(1 2 3 / 50%), #12345678);
    border-radius: var(--aui-radius, 8px);
    box-shadow: 0 1px 2px var(--aui-border);
    transition: opacity 150ms ease, transform 200ms cubic-bezier(.22,1,.36,1);
    animation-timing-function: var(--old-ease);
  }`, 'css')
  assert.deepEqual(d.map(d => d.kind), [
    'literal-color', 'variable', 'variable', 'literal-color', 'literal-color', 'radius', 'shadow', 'easing', 'easing', 'variable',
  ])
  assert.ok(d.every(d => d.rule === 'SLOP-TOKEN-02' && d.fix))
})

test('each animated layer needs a token easing, while durations and delays are separate properties', () => {
  const d = scan('.box {transition: color 200ms var(--aui-ease), height .1s; animation: pulse var(--duration) infinite}', 'css')
  assert.deepEqual(findings(d), [['easing', 'implicit ease'], ['easing', 'implicit ease']])
  clean('.box {transition: color var(--duration) var(--ui-box-ease) var(--delay); animation-duration: 1s}', 'css')
})

test('allows tokenized paint, geometry, motion, resets, comments and non-color hash references', () => {
  clean(`/* .timer { color: #abc } @media (min-width:1px) {} */
    #abc { --ui-btn-ink: var(--aui-ink); color: var(--ui-btn-ink);
      background: color-mix(in srgb, var(--aui-overlay) 80%, transparent);
      border: 1px solid var(--aui-border); border-radius: var(--aui-radius);
      box-shadow: var(--ui-btn-shadow); transition: opacity var(--duration) var(--aui-ease);
      fill: url(#abc); stroke: currentColor; content: "#eee";
    }
    .item:focus { box-shadow: none; border-radius: 0; background: transparent }
    @media (prefers-reduced-motion: reduce) { .item { animation: none; transition: none } }`, 'css')
  clean(`// const x = "#fff"
    const el = document.querySelector("#abc")
    const icon = <svg><use href="#fff" fill="url(#fff)" /></svg>`)
})

test('reports TS palette literals, inline objects, conditional values, SVG and animation options once', () => {
  const d = scan(`const color = '#abc'
const palette = ['#ffeecc', 'rgba(1,2,3,.5)']
const node = <path fill="#abcd" style={{color: chosen ? 'var(--old)' : 'var(--aui-ink)', borderRadius: 24, boxShadow: '0 2px 4px var(--aui-ink)'}}/>
node.style.setProperty('color', 'red')
node.animate([], {easing: 'ease-out'})`)
  assert.deepEqual(d.map(d => d.kind), ['literal-color', 'literal-color', 'literal-color', 'literal-color', 'variable',
    'large-radius', 'radius', 'shadow', 'literal-color', 'easing'])
  assert.equal(d[5].line, 3)
  assert.equal(d[5].rule, 'SLOP-DENSITY-03')
})

test('preserves TSX source coordinates across escapes, nested expressions and multiline styles', () => {
  const text = [
    'const css = /* css */ `',
    '.foo::after { content: "\\\\200E"; }',
    '.foo { animation: fade ${Math.max(2, ms)}ms var(--aui-ease); }',
    '.bar { color: #abcdef; }',
    '`',
    'const panel = <style>{`.btn {',
    'color: rgb(0 0 0);',
    '}`}</style>',
    'const sheet = css`.box { border-radius: 9px }`',
  ].join('\r\n')
  assert.deepEqual(scan(text).map(d => [d.line, d.column, d.value]), [
    [4, 15, '#abcdef'], [7, 8, 'rgb(0 0 0)'], [9, 41, '9px'],
  ])
})

test('detects Tailwind palette, gradient and density utilities across variants, class helpers and @apply', () => {
  const d = scan(`const classes = 'dark:hover:!bg-slate-700/50 text-zinc-500 bg-purple-50'
const item = <div className={cn("bg-gradient-to-r rounded-2xl", ok && 'md:rounded-t-3xl', ` +
    '`backdrop-blur-xl shadow-2xl ${extra}`' + `)} />`)
  assert.deepEqual(d.map(d => d.kind), ['palette', 'palette', 'palette', 'palette', 'utility', 'utility', 'utility', 'utility'])
  assert.ok(d.slice(4).every(d => d.rule === 'SLOP-DENSITY-03'))
  assert.deepEqual(scan('.a { @apply border-stone-100 focus:ring-blue-500 shadow-2xl; }', 'css').map(d => d.kind),
    ['palette', 'palette', 'utility'])
  clean('const node = <div className="rounded-[var(--aui-radius)] text-[var(--ui-foo-text)] shadow-none" />')
})

test('detects equivalent geometry in ordinary styles, including prefixed backdrop filters', () => {
  const d = scan(`.a { border-radius: 1.5rem; box-shadow: 0 8px 32px var(--aui-ink);
    -webkit-backdrop-filter: saturate(110%) blur(12px); }`, 'css')
  assert.deepEqual(d.filter(d => d.rule === 'SLOP-DENSITY-03').map(d => d.kind), ['large-radius', 'heavy-shadow', 'backdrop-blur'])
  clean('.b { backdrop-filter: none; border-radius: 0; box-shadow: none }', 'css')
})

test('checks arbitrary color values, escaped CSS classes, class helpers and grouped numeric subjects', () => {
  const d = scan('.a {@apply bg-[#334455] text-[var(--legacy)] rounded-[24px]} .hover\\:bg-zinc-800:hover {}', 'css')
  assert.deepEqual(d.map(d => d.kind), ['palette', 'palette', 'utility', 'palette'])
  assert.deepEqual(findings(scan('const a = <div className={cn("timer", flag && "token-usage")}/>')),
    [['numeric', '.timer'], ['numeric', '.token-usage']])
  assert.deepEqual(findings(scan(':is(.cost, .latency) { display: block }', 'css')),
    [['numeric', '.cost'], ['numeric', '.latency']])
  clean(':where(.count, .metricValue) {font-variant-numeric: tabular-nums}', 'css')
})

test('blocks both viewport width syntaxes while preserving container, theme and accessibility queries', () => {
  const d = scan(`@media screen and (min-width:600px) {}
@media(max-width: 20rem) {}
@media (400px < width <= 900px) {}
@media (width < 420px) {}
@container nav (max-width: 420px) {}
@media (prefers-color-scheme: dark) {}
@media (prefers-reduced-motion: reduce) {}`, 'css')
  assert.deepEqual(d.map(d => d.line), [1, 2, 3, 4])
  assert.ok(d.every(d => d.rule === 'SLOP-LAYOUT-04' && d.fix.includes('@container')))
  assert.equal(scan('const s = `@media (max-width: 50rem) { .x { display: none } }`', 'ts')[0].kind, 'viewport-width')
})

test('requires stable numeric classes across stylesheets and JSX without charging each use or hover state', () => {
  const files = [
    ['viewer/src/page.tsx', `const a = <div className="timer stats"/>
      const b = <span className="tokenUsage"/>
      const c = <span className="countdown" style={{fontVariantNumeric:'tabular-nums'}}/>`],
    ['viewer/src/a.css', `.timer, .stats {display:flex}
      .timer:hover {color: var(--aui-muted)}
      .stats > .icon {font-variant-numeric: tabular-nums}
      .item-count {font-family: var(--mono)}
      .agent__token-count, .latency {font: 12px var(--aui-font-mono)}
      .discount {display:block}`],
    ['viewer/src/b.css', '.timer {font-variant-numeric: lining-nums tabular-nums} .stats:hover {font-variant-numeric: tabular-nums}'],
  ]
  const {diagnostics, summary} = lint(files)
  assert.deepEqual(diagnostics.map(d => d.value), ['.stats', '.item-count', '.tokenUsage'])
  assert.deepEqual(summary, {filesScanned: 3, filesWithViolations: 2, total: 3,
    byRule: {'SLOP-DEP-01': 0, 'SLOP-TOKEN-02': 0, 'SLOP-DENSITY-03': 0, 'SLOP-LAYOUT-04': 3,
      'SLOP-BOX-05': 0, 'SLOP-CHROME-06': 0, 'SLOP-COPY-07': 0, 'SLOP-ICON-08': 0,
      'SLOP-ID-09': 0, 'SLOP-PLACEHOLDER-10': 0, 'SLOP-DIVIDER-11': 0, 'SLOP-CANVAS-12': 0,
      'SLOP-META-13': 0, 'SLOP-ACTIONS-14': 0}})
})

test('CLI is deterministic, fails on violations and never ignores input errors in report-only mode', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-slop-test-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const script = fileURLToPath(new URL('../scripts/ui-slop-lint.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {cwd: dir, encoding: 'utf8'})
  writeFileSync(join(dir, 'good.ts'), 'const n = 2')
  writeFileSync(join(dir, 'bad.css'), '.a { color: #fff }')
  const strict = run('.')
  assert.equal(strict.status, 1, strict.stderr)
  const report = run('--report-only', 'good.ts', 'bad.css', 'bad.css')
  assert.equal(report.status, 0, report.stderr)
  assert.equal(report.stdout, strict.stdout)
  assert.equal(JSON.parse(report.stdout).summary.total, 1)
  assert.equal(run('good.ts').status, 0)
  assert.equal(run('--report-only', '--output', 'audit.json', '.').status, 0)
  assert.equal(readFileSync(join(dir, 'audit.json'), 'utf8'), strict.stdout)
  writeFileSync(join(dir, 'broken.ts'), 'const =')
  const broken = run('--report-only', '.')
  assert.equal(broken.status, 2)
  assert.match(broken.stderr, /broken\.ts/)
})

test('structural checks resolve external, embedded, inline and utility paint across wrappers', () => {
  const files = [
    ['page.tsx', `const v = <article className="panel"><div><section className="item" /></div>
      <pre className="item"/><input className="item"/><textarea className="item"/></article>
      const w = <div style={{backgroundColor: 'var(--aui-subtle)'}}><div style={{border:'1px solid var(--aui-border)'}}/></div>
      const u = <div className="bg-card"><div className="border"/></div>
      const a = <Card><Card/></Card>
      const styles = ".panel {background: var(--aui-surface)}"`],
    ['page.css', '.panel .item {border:1px solid var(--aui-border)}'],
  ]
  const d = lint(files).diagnostics
  assert.deepEqual(d.map(v => v.rule), Array(4).fill('SLOP-BOX-05'))
  clean('const v = <section className="outer"><section className="inner"/></section>; const css=".outer:hover{background:var(--aui-subtle)}.inner{border:0}"')
})

test('shell boundaries and list hairlines do not add box depth or stack dividers', () => {
  clean(`const ui = <main className="canvas">
    <aside className="rail"><article className="framed"/></aside>
    <header className="heading"/><div className="result-row"/><div className="result-row"/>
    <ul><li className="border-b"/><li style={{borderBlockEnd:'1px solid var(--aui-row-edge)'}}/></ul>
  </main>
  const css = ".canvas{background:var(--aui-surface)}.rail{background:var(--aui-shell);border-inline-end:1px solid var(--aui-shell-edge)}.heading{border-bottom:1px solid var(--aui-header-edge)}.result-row{border-bottom:1px solid var(--aui-row-edge)}.framed{border:1px solid var(--aui-border)}"`)
  clean('const ui = <div className="app-shell"><div className="sidebar"><article className="border"/></div></div>; const css = ".app-shell{background:var(--aui-surface)}.sidebar{background:var(--aui-shell);border-right:1px solid var(--aui-shell-edge)}"')
  const filled = scan('const ui = <main><aside className="info-panel"><div><article className="border"/></div></aside></main>; const css = ".info-panel{background:var(--aui-surface)}"')
  assert.deepEqual(filled.map(d => d.rule), ['SLOP-BOX-05'])
  const nested = scan(`const ui = <main className="canvas"><aside className="framed">
    <div className="canvas"><article className="framed"/></div></aside></main>
    const css = ".canvas{background:var(--aui-surface)}.framed{border:1px solid var(--aui-border)}"`)
  assert.deepEqual(nested.map(d => d.rule), ['SLOP-BOX-05'])
  const stacked = scan('const ui = <ul><li className="border-b-2"/><li className="border-b-2"/></ul>')
  assert.deepEqual(stacked.map(d => d.rule), ['SLOP-DIVIDER-11'])
})

test('a single inset workspace owns the desk shadow and page headings', () => {
  const ui = 'const v = <div className="app"><aside/><main className="app-shell"><header className="editorial-header"/></main></div>'
  const sheet = `.app{background:var(--aui-shell)}
    .app-shell{margin:8px 8px 8px 0;border-radius:var(--aui-radius-lg);border:1px solid var(--aui-shell-edge);
      background:var(--aui-surface);box-shadow:var(--aui-shadow-canvas)}`
  const audit = (jsx, css) => lint([['screen.tsx', jsx], ['screen.css', css]]).diagnostics
  assert.deepEqual(audit(ui, sheet), [])
  const broken = audit(ui.replace('<aside/>', '<header/>'), sheet.replace('8px 8px 8px 0','0').replace('border-radius:var(--aui-radius-lg);',''))
  assert.deepEqual(broken.map(d => d.kind), ['canvas-edge','global-header','missing-canvas-edge'])
  assert.ok(broken.every(d => d.rule === 'SLOP-CANVAS-12'))
  assert.equal(scan('const v = <div className="app"><main/></div>')[0].kind, 'canvas-base')
  assert.equal(audit(ui.replace('<aside/>','<aside className="app-shell"/>'), sheet)[0].kind, 'duplicate-canvas')
  assert.equal(scan('.panel{box-shadow:var(--aui-shadow-canvas)}', 'css')[0].kind, 'canvas-shadow')
  const tokens = ':root{--aui-shadow-canvas:0 8px 24px #0004;--aui-shadow-page:0 8px 24px #0004}'
  assert.deepEqual(findings(lint([['viewer/src/styles/tokens.css', tokens]]).diagnostics), [['heavy-shadow', '24px']])
})

test('engineering metadata stays mono and list paths use a single-line PathLabel', () => {
  const ui = `const v = <li><span className="ui-meta">{row.host} · {model}</span>
    <PathLabel path={row.path}/><button onClick={()=>open(row.path)}>Open</button></li>`
  const sheet = `.ui-meta,.ui-path{font:12px/1.5 var(--aui-font-mono);font-variant-numeric:tabular-nums}
    .ui-path{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`
  assert.deepEqual(lint([['view.tsx',ui],['view.css',sheet]]).diagnostics, [])
  const fields = scan('const v = <li><span>{row.host}</span><code>{row.path}</code><div>{model}</div></li>')
  assert.deepEqual(findings(fields), [['metadata-field','row.host'],['raw-list-path','row.path'],['metadata-field','model']])
  assert.ok(fields.every(d => d.rule === 'SLOP-META-13'))
  assert.equal(scan('const v = <li>{active && (row.title || row.path)}</li>')[0].kind, 'raw-list-path')
  for (const wrong of ['12px','var(--aui-font-mono)','tabular-nums']) {
    assert.deepEqual(scan(sheet.replace(wrong, 'inherit'), 'css').map(d => d.kind), ['metadata-type','metadata-type'])
  }
  assert.deepEqual(findings(scan(sheet.replace('nowrap', 'normal'), 'css')), [['multiline-path','.ui-path']])
})

test('row controls reserve their space, reveal on focus and hover, and remain visible on touch', () => {
  const row = 'const v = <li><span className="row-actions"><button aria-label="Move to"/></span></li>'
  const sheet = `@media(hover:hover) and (pointer:fine) {
    .row-actions {opacity:0;transition:opacity 120ms var(--aui-ease)}
    li:is(:hover,:focus-within) > .row-actions {opacity:1}
  }`
  assert.deepEqual(lint([['row.tsx',row],['row.css',sheet]]).diagnostics, [])
  assert.equal(scan(row.replace('row-actions','actions'))[0].kind, 'persistent-action')
  assert.equal(scan('const v = <div className="note-row"><button className="note-remove"/></div>')[0].rule, 'SLOP-ACTIONS-14')
  assert.equal(scan('const v = <li><button>移除</button></li>')[0].kind, 'persistent-action')
  for (const [wrong, replacement] of [[':hover,',':active,'],[':focus-within',':active'],['transition:opacity','transition:color'],['pointer:fine','pointer:coarse']]) {
    const d = scan(sheet.replace(wrong, replacement), 'css')
    assert.ok(d.some(f => f.kind === 'action-reveal'), wrong)
  }
  assert.ok(scan('.row-actions{opacity:0}', 'css').some(d => d.kind === 'action-visibility'))
})

test('chrome checks count simultaneous markers, including wrapped markers and normal translations', () => {
  const d = scan(`const x = <header><Badge>Blocked</Badge><div><Chip>Retry</Chip></div></header>
    const y = <li><StatusBadge>{tr('已同步')}</StatusBadge></li>
    const z = <Badge state="success">Ready</Badge>`)
  assert.deepEqual(d.map(x => x.kind), ['status-stack','normal-status','normal-status','normal-status'])
  clean('const a = <ul><li>{error ? <Badge>Error</Badge> : <Chip>Blocked</Chip>}</li><li><Badge>Retry</Badge></li></ul>')
})

test('copy and icon checks distinguish labels and non-rendered attributes', () => {
  const d = scan(`const x = <Page subtitle="Manage your projects"><p>Overview of tasks</p>
    <p>{tr("Monitor and configure permissions")}</p>
    <Button><Icon name="add"/>Add</Button><li><FileIcon/><span>{name}</span></li></Page>`)
  assert.deepEqual(d.map(v => v.kind), ['filler','filler','filler','leading-icon','leading-icon'])
  clean('const x = <div><button aria-label="Open"><Icon/></button><p>Failed to save file</p><button>Open<Icon/></button></div>')
})

test('display identity and placeholder checks leave identifiers, handlers and accessible names intact', () => {
  const id = '0d09a8b1-0000-1111-aaaa-123456789abc'
  const d = scan(String.raw`const v = <main key="${id}"><span>${id}</span><p>C:\Program Files\PowerShell\7\pwsh.exe</p>
    <div>{entry.uuid}</div><input placeholder="一二三四五六七八九十十一十二十三四"/>
    <textarea placeholder={ok ? '1234567890123456' : tr('12345678901234567')}/></main>`)
  assert.deepEqual(d.map(v => v.kind), ['raw-identity','raw-identity','raw-field','long-placeholder','long-placeholder'])
  clean(`const v = <button onClick={()=>send('${id}')} aria-label="This is an accessible name">{shortName(entry.uuid)}</button>`)
})

test('consecutive bars include shorthand, inline style, utilities and rules from another file', () => {
  const d = scan(`const ui = <main><header className="border-b"/><div style={{borderTop:'1px solid var(--aui-border)'}}/>
    <footer className="bar"/></main>; const css=".bar{border-block-start:1px solid var(--aui-border)}"`)
  assert.deepEqual(d.map(v => v.rule), ['SLOP-DIVIDER-11','SLOP-DIVIDER-11'])
  clean('const v = <div><header className="border-b"/><article>Body</article><footer className="border-t"/></div>')
})

test('the CLI scan covers nested lockfile installs and aliases', () => {
  const packages = {'node_modules/vendor/node_modules/@radix-ui/react-popover': {},
    'node_modules/alias': {name: 'cmdk'}, 'node_modules/ok': {name: 'cmdk-local'}}
  const d = lint([['viewer/package-lock.json', JSON.stringify({packages})]]).diagnostics
  assert.deepEqual(findings(d), [['dependency', '@radix-ui/react-popover'], ['dependency', 'cmdk']])
})

test('checks local labels, nested status text and translated hints in JSX', () => {
  const d = lint([
    ['viewer/src/example.jsx', "const hint = tr('搜索'); const a = <main><Input placeholder={hint} />" +
      '<header><div className="title"><Chip>Blocked</Chip></div><Badge><span>Ready</span></Badge></header>' +
      '<p title={session?.id}>program</p><textarea placeholder={"12345678" + "123456789"}/></main>'],
    ['viewer/src/locales/en.ts', 'export const english = {"搜索":"Find all of your notes"}'],
  ]).diagnostics
  assert.deepEqual(d.map(v => v.kind), ['long-placeholder', 'status-stack', 'normal-status', 'raw-field', 'long-placeholder'])
})

test('raw session fields are detected inside translated labels and interpolated output', () => {
  const d = scan("const x = <div title={tr('Open {0}', card.terminal)}>{`Host ${session.id}`}" +
    '<span>/Applications/iTerm.app/Contents/MacOS/iTerm2</span></div>')
  assert.deepEqual(d.map(v => v.kind), ['raw-field', 'raw-field', 'raw-identity'])
})
