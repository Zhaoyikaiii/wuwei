import assert from 'node:assert/strict'
import test from 'node:test'
import {extractSessionChanges} from '../src/sessionChanges.ts'

const patch = [
  '*** Begin Patch', '*** Update File: src/app.ts', '@@', '-old', '+new',
  '*** Add File: src/extra.ts', '+one', '+two', '*** End Patch',
].join('\n')
const exec = args => ({name:'exec', state:'completed', started_ms:12, args})

test('shows completed edits from literal Codex wrappers and direct patch calls', () => {
  for (const args of [
    'await tools.apply_patch(`' + patch + '`)',
    'text(await tools.apply_patch(`' + patch + '`))',
    'await eval(load("patch"))(`' + patch + '`)\nawait runTests()',
    JSON.stringify("await eval(load('patch'))(`" + patch + "`)"),
  ]) {
    const actual = extractSessionChanges([exec(args)])
    assert.deepEqual(actual, extractSessionChanges([{...exec(patch), name:'apply_patch'}]))
    assert.deepEqual(actual.map(f => [f.path, f.added, f.removed]), [['src/app.ts', 1, 1], ['src/extra.ts', 2, 0]])
  }
})

test('ignores failed, incomplete, quoted, and dynamic edits without running transcript code', () => {
  const literal = 'await tools.apply_patch(`' + patch + '`)'
  assert.deepEqual(extractSessionChanges([
    exec('await tools.exec_command({cmd:`' + patch + '`})'),
    exec('// ' + literal), exec(literal.slice(0, -8)),
    exec(literal.replace('+one', '+${unexpected()}')),
    {...exec(literal), state:'failed'}, {...exec(literal), state:'started'},
    {...exec(patch), name:'apply_patch', state:'stopped'},
  ]), [])
})
