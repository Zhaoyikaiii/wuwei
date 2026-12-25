import assert from 'node:assert/strict'
import test from 'node:test'
import {pageChunks} from '../src/pageTranslation.ts'

test('整页翻译按服务的计量单位分段，优先保留完整句子', () => {
  for (const [name, service, input, expected] of [
    ['无文本层',true,' \n\t',[]],
    ['恰好 500 字节',true,'汉'.repeat(166)+'ab',['汉'.repeat(166)+'ab']],
    ['跨界表情',true,'a'.repeat(499)+'😀',['a'.repeat(499),'😀']],
    ['中文句号',true,'文'.repeat(100)+'。'+'尾'.repeat(90),['文'.repeat(100)+'。','尾'.repeat(90)]],
    ['英文句子',true,'a'.repeat(300)+'. '+ 'b'.repeat(201),['a'.repeat(300)+'.','b'.repeat(201)]],
    ['单词边界',true,'a'.repeat(280)+' '+'b'.repeat(235),['a'.repeat(280),'b'.repeat(235)]],
    ['模型按字符计数',false,'😀'.repeat(16000)+'x',['😀'.repeat(16000),'x']],
  ]) assert.deepEqual(pageChunks(input,service),expected,name)
})
