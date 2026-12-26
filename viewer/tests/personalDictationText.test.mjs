import test from 'node:test'
import assert from 'node:assert/strict'
import {dictationText} from '../src/personalDictationText.ts'

const dictate = (...parts) => dictationText(parts.map(text => ({text, final: true})), '', '', true)

test('Chinese dictation uses clause boundaries even when the browser returns one block', () => {
  assert.equal(dictate('能够做到识别但是他好像只有文字没有断句的标点'),
    '能够做到识别，但是他好像只有文字没有断句的标点。')
  assert.equal(dictate('回归做完了吗如果做完了就更新笔记'), '回归做完了吗？如果做完了，就更新笔记。')
  assert.equal(dictate('先检查 Herdr 的状态 然后更新 Wuwei'), '先检查 Herdr 的状态，然后更新 Wuwei。')
  assert.equal(dictate('你好阿微今天还有哪些任务'), '你好，阿微，今天还有哪些任务？')
  assert.equal(dictate('你好吗'), '你好吗？')
})

test('stable phrases suggest pauses while provisional fragments and incomplete phrases stay together', () => {
  assert.equal(dictate('今天天气不错', ' 我们出去走走吧 '), '今天天气不错，我们出去走走吧。')
  assert.equal(dictate('项目已经上线了', '明天几点开会'), '项目已经上线了。明天几点开会？')
  assert.equal(dictate('帮我看看', '今天有哪些任务'), '帮我看看今天有哪些任务。')
  assert.equal(dictate('帮我把', '另外一台机器上的任务暂停'), '帮我把另外一台机器上的任务暂停。')
  const parts = ['帮我查一下', '项目进度'].map(text => ({text, final: false}))
  assert.equal(dictationText(parts, '', '', false), '帮我查一下项目进度')
  assert.equal(dictationText(parts, '', '', true), '帮我查一下项目进度。')
})

test('dictation preserves existing punctuation, commands and identifiers and respects the cursor', () => {
  assert.equal(dictate('你好，阿微！', '先检查 v1.2.3', '，然后告诉我结果。'), '你好，阿微！先检查 v1.2.3，然后告诉我结果。')
  assert.equal(dictate('处理好了吗？', '另外一台也完成了。'), '处理好了吗？另外一台也完成了。')
  assert.equal(dictate('/dispatch codex 测试然后提交'), '/dispatch codex 测试然后提交')
  assert.equal(dictate('打开 https://example.org/测试'), '打开 https://example.org/测试')
  assert.equal(dictate('Review', 'the', 'logs'), 'Review the logs')
  const snippet = [{text: '安卓回归任务', final: true}]
  assert.equal(dictationText(snippet, '帮我查一下', '的进度', true), '安卓回归任务')
  assert.equal(dictationText(snippet, '', '。', true), '安卓回归任务')
  assert.equal(dictationText(snippet, '/search ', '', true), '安卓回归任务')
})
