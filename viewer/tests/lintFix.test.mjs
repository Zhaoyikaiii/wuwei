import assert from 'node:assert/strict'
import test from 'node:test'
import {fixContent, quickFix, verifiedFix} from '../src/lintFix.ts'

const issue = {code:'unknown_key', path:'test.md', line:2, actual:'statu', field:'statu',
  message:'Unknown statu', suggestions:[{action:'replace_key', field:'statu', value:'status'}]}

test('a suggested key rename preserves other bytes, including BOM and CRLF, and refuses collisions', () => {
  const note = '\uFEFF---\r\nstatu: ready # pending\r\n---\r\nstatu: text'
  assert.equal(fixContent(note,issue), note.replace('statu:', '"status":'))
  assert.equal(fixContent(note.replace('ready','ready\r\nstatus: x'),issue),undefined)
  assert.equal(fixContent(note,{...issue,line:4}),undefined)
  assert.equal(quickFix({...issue,suggestions:[...issue.suggestions,...issue.suggestions]}),undefined)
  assert.equal(quickFix({...issue,code:'required_key',suggestions:[{action:'add_field',value:'example'}]}),undefined)
})

test('link repair targets only one unambiguous link on the reported line, preserving alias and fragment', () => {
  const stale = {line:2,code:'stale_link',actual:'a.md',expected:'new.md',suggestions:[{action:'update_link',value:'[[new.md]]'}]}
  const note = '[[a]]\n[[a#part|caption]]\n'
  assert.equal(fixContent(note,stale),'[[a]]\n[[new.md#part|caption]]\n')
  assert.equal(fixContent('[[a]]\n[[a]] and [[a.md]]',stale),undefined)
  assert.equal(fixContent(note,{line:2,code:'fragment',actual:'part',suggestions:[{action:'replace',value:'#Part'}]}),
    '[[a]]\n[[a#Part|caption]]\n')
  assert.equal(fixContent('body\r\n',{code:'required_heading',suggestions:[{action:'add_heading',value:'## Work'}]}),
    'body\r\n\r\n## Work\r\n')
})

test('revalidation rejects stale suggestions, ineffective edits, duplicate regressions and new cross-file findings', () => {
  const other = {...issue,code:'fragment'}
  assert.equal(verifiedFix(issue,[issue,other],[{...other,line:3}]),true)
  assert.equal(verifiedFix(issue,[{...issue,line:4}],[]),false)
  assert.equal(verifiedFix(issue,[issue],[issue]),false)
  assert.equal(verifiedFix(issue,[issue,other],[other,other]),false)
  assert.equal(verifiedFix(issue,[issue],[{...other,path:'elsewhere.md'}]),false)
})
