import test from 'node:test'
import assert from 'node:assert/strict'
import {chooseModel, modelKey} from '../src/agentModels.ts'
import {createGroup, current, restoreGroups, saveGroups, selectGroup, setLaunch, snapshotGroups} from '../src/groupState.ts'
import {groupActivity, isShellSession, liveTerminal, terminalRetryDelay, launchRequest, preferredTerminal, readProfile, resumeAgent, resumeArgs, terminalQuote, yoloArgs} from '../src/workspaceTerminal.ts'

const profile = {machine: 'workspace', command: 'codex', cwd: '/data/workspace/wuwei'}
const root = 'D:/notes'

test('按终端进程和已核实的前台 Agent 选择视图，忽略标题和启动事件', () => {
  const shell = {title:'codex', program:'/bin/zsh'}
  const execution = provider => ({agent:{provider}, events:[{kind:'lifecycle',state:'created'}]})
  for (const program of ['-zsh','/bin/bash','C:\\Windows\\System32\\cmd.exe','pwsh.exe','herdr:shell','terminal','']) {
    assert.equal(isShellSession({program}, execution(program)), true)
  }
  assert.equal(isShellSession(shell, execution('zsh')), true)
  assert.equal(isShellSession(shell, {...execution('zsh'), agent:{provider:'zsh', state:'permission'}}), false)
  assert.equal(isShellSession({...shell,program:'codex'}, execution('node')), false)
  assert.equal(isShellSession({...shell, agent:'shell'}, execution('shell')), true)
  for (const provider of ['codex','claude-code','agy','gemini','herdr:codex']) {
    assert.equal(isShellSession(shell, execution(provider)), false)
  }
  assert.equal(isShellSession({program:'C:\\tools\\Codex.exe'}), false)
  assert.equal(isShellSession({agent:'custom',program:'node'}), false)
  assert.equal(isShellSession({turn:2}), false)
  assert.equal(isShellSession({status:'permission'}), false)
  assert.equal(isShellSession({}, {...execution('node'), replies:[{text:'OK'}]}), false)
})

test('断线后只接续原机器和工作组的活动终端，拒绝授权时停止重试', () => {
  const card = {terminal:'tty', machine:'devbox'}
  const term = {address:'tty', machine:'devbox', group_id:'books'}
  for (const patch of [{machine:''}, {group_id:'other'}, {address:'old'}, {state:'finished'}]) {
    assert.equal(liveTerminal([{...term,...patch}], 'books', card), undefined)
    assert.equal(liveTerminal([term,{...term,...patch}], 'books', card), term)
  }
  for (const reason of ['HTTP 401','forbidden','权限不足','generation mismatch','会话已结束']) {
    assert.equal(terminalRetryDelay(reason, 0), undefined)
  }
  assert.deepEqual([0,1,2,3,4,5].map(n => terminalRetryDelay('EOF', n)), [2,4,8,16,30,undefined])
})

test('恢复会话只使用指定 CLI 的原生参数，不重放脚本、提示词或 YOLO', () => {
  const id = '12345678-1111-2222-3333-abcdefabcdef'
  for (const [program, name, flag] of [
    ['C:\\bin\\Codex.exe','codex','resume'],['/usr/bin/claude','claude','--resume'],
  ]) {
    assert.equal(resumeAgent(program),name)
    assert.deepEqual(resumeArgs(name),[flag])
    assert.deepEqual(resumeArgs(name,' '+id+' '),[flag,id])
    for (const value of ['--last','-p','run a command',id+'\ncmd']) assert.equal(resumeArgs(name,value),undefined)
  }
  for (const program of ['bash','codex --help','not-claude']) assert.equal(resumeAgent(program),undefined)
})

test('启动设置随工作组恢复，不污染其他组或公开的工作区快照', () => {
  const initial = restoreGroups(root)
  const other = createGroup(initial, 'dev', '开发', 1)
  const restored = restoreGroups(root, saveGroups(setLaunch(other, profile)))
  assert.deepEqual(current(restored).launch, profile)
  assert.equal(current(selectGroup(restored, initial.selected)).launch, undefined)
  assert.equal(JSON.stringify(snapshotGroups(restored)).includes(profile.cwd), false)
  for (const value of [true, false, 'true', 1, null]) {
    const state = restoreGroups(root, saveGroups(setLaunch(other, {...profile, yolo: value})))
    assert.equal(!!current(state).launch.yolo, value === true)
    assert.equal(current(selectGroup(state, initial.selected)).launch, undefined)
  }
  for (const command of ['other', 'toString', '__proto__', 'codex --help', null]) {
    const invalid = {...profile, command}
    assert.equal(readProfile(invalid), undefined)
    const saved = restoreGroups(root, saveGroups(setLaunch(other, invalid)))
    assert.equal(current(saved).launch, undefined)
    assert.equal(current(saved).id, 'dev')
  }
})

test('快捷启动复用本组的机器和目录，Shell 不传命令', () => {
  for (const command of ['codex', 'claude', 'shell']) {
    assert.deepEqual(launchRequest(root, profile, command), {
      vault_root: root, machine: profile.machine, cwd: profile.cwd, command: command === 'shell' ? undefined : command,
    })
  }
  const enabled = {...profile, yolo: true}
  for (const [command, expected] of [
    ['codex', ['--dangerously-bypass-approvals-and-sandbox']],
    ['claude', ['--dangerously-skip-permissions']],
    ['shell', undefined],
  ]) {
    assert.deepEqual(launchRequest(root, enabled, command).args, expected)
    assert.equal(launchRequest(root, profile, command).args, undefined)
    assert.equal(yoloArgs(enabled, '', command), undefined)
  }
  assert.equal(yoloArgs(enabled, profile.machine, 'codex --help'), undefined)
  assert.equal(launchRequest(root, profile).command, 'codex')
  assert.equal(launchRequest(root).cwd, undefined)
  // 终端与 AI 对话共用同一知识库中对应 CLI 的模型，且独立于 YOLO。
  for (const [command, model] of [['codex', 'gpt-demo'], ['claude', 'sonnet']]) {
    const key = modelKey(root, 'herdr:' + command)
    chooseModel(key, model)
    try {
      assert.deepEqual(launchRequest(root, profile, command).args, ['--model', model])
      assert.deepEqual(launchRequest(root, enabled, command).args, [...yoloArgs(enabled, profile.machine, command), '--model', model])
      assert.equal(launchRequest('another', profile, command).args, undefined)
      assert.equal(launchRequest(root, enabled, 'shell').args, undefined)
    } finally { chooseModel(key, '') }
  }
  const term = {address: 't1', machine: profile.machine, cwd: profile.cwd, program: 'codex'}
  const list = [{...term, machine: ''}, {...term, cwd: '/'}, term, {...term, program: 'bash'}]
  assert.equal(preferredTerminal(list, profile), term)
  assert.equal(preferredTerminal(list, profile, 'shell'), list[3])
  assert.equal(preferredTerminal(list, profile, 'claude'), undefined)
})

test('后台工作组优先提示需要处理的终端，不把空闲误报为完成', () => {
  for (const [statuses, expected] of [
    [['idle', 'unknown'], undefined], [['running', 'done'], 'working'], [['done'], 'done'],
    [['working', 'error'], 'error'], [['done', 'blocked', 'error', 'working'], 'blocked'],
  ]) {
    const terms = statuses.map(status => ({group_id: 'a', status}))
    const map = groupActivity([...terms, {group_id: 'b', status: 'done'}, {status: 'blocked'}])
    assert.equal(map.get('a'), expected)
    assert.equal(map.get('b'), 'done')
    assert.equal(map.has(undefined), false)
  }
})

test('终端草稿只包含来源、位置和选文，去除控制字符且不附加问题或回车', () => {
  // PDF 的矩形每行占五个数，末行所在页决定跨页范围。
  for (const [name, path, selection, expected] of [
    ['整篇笔记', '笔记.md', undefined, '[[笔记.md]]'],
    ['单行粘贴', 'a/b.md', {quote: '\r\n第一行\t 第二行\u001b\u0003\u0000\n'}, '[[a/b.md]] “第一行 第二行”'],
    ['空选文', 'a\nb', {quote: '\u009b\u2028 '}, '[[a b]]'],
    ['笔记段落', 'notes/复习.md', {quote: '同一段', line: 12}, '[[notes/复习.md]] 段落起始行 12 “同一段”'],
    ['单页', 'books/A  B.pdf', {quote: 'Pod', page: 41, lines: [41,1,2,3,4]}, '[[books/A  B.pdf]] 第 41 页 “Pod”'],
    ['跨页', 'books/A.pdf', {quote: 'a\nb', page: 41, lines: [41,1,2,3,4,42,1,2,3,4]}, '[[books/A.pdf]] 第 41–42 页 “a b”'],
  ]) assert.equal(terminalQuote(path, selection), expected, name)
})
