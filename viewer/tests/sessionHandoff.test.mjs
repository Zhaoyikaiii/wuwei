import assert from 'node:assert/strict'
import test from 'node:test'
import {
  appendHandoffTimeline,
  buildHandoffPrompt,
  createHandoffNoteContent,
  formatAttemptRow,
  HANDOFF_SUMMARY_REQUEST,
  handoffNotePath,
  insertAttemptLedgerRow,
  latestAssistantOutput,
  nextAttemptTag,
  parseHandoffTimeline,
  rankPeerSessions,
  truncatedSummary,
} from '../src/shell/sessionHandoffModel.ts'

test('nextAttemptTag continues the note even when the new CLI starts at turn one', () => {
  // 旧版的首次交接会直接采用 CLI 轮次。保留旧编号，忽略摘要中的引用和其他表格。
  const cases = [
    {md: createHandoffNoteContent('初次交接'), want: 'R1'},
    {md: '## Attempts\r\n| `R24` | a |\r\n| R2 | b |', want: 'R25'},
    {md: '## 交接时间线\n### 2026-12-30 19:46 · R2 · a → b\n  > | R8 | a |', want: 'R3'},
    {md: '## 轮次账本\n| R4 | b |\n## 其他\n| R87 | c |\n## Handoff Timeline\n### time · R3 · a → b', want: 'R5'},
  ]
  for (const c of cases) {
    assert.equal(nextAttemptTag(c.md), c.want)
  }
})

test('buildHandoffPrompt builds continue and clean_retry handoff prompts', () => {
  const cases = [
    {
      name: 'continue keeps working tree and includes task + delta',
      input: {
        mode: 'continue',
        sourceName: 'ade-redesign',
        sourceProvider: 'codex',
        sourceModel: 'gpt-5',
        targetProvider: 'claude',
        targetModel: 'sonnet-4',
        taskPath: 'projects/personal/leaf/tasks/ade-project-workbench-redesign.md',
        groupName: 'Main',
        cwd: '/data/workspace/wuwei',
        mustKeep: '保留全部键盘导航与无障碍属性',
        failureDelta: '右侧换模型面板窄屏下需要覆盖显示',
      },
      include: [
        '交接模式：接力跟进 (continue)',
        '来源会话：ade-redesign (codex / gpt-5)',
        '接手模型：claude / sonnet-4',
        '任务记录：projects/personal/leaf/tasks/ade-project-workbench-redesign.md',
        '工作区：Main',
        '工作目录：/data/workspace/wuwei',
        '必须保留：保留全部键盘导航与无障碍属性',
        '本轮差距与要求：右侧换模型面板窄屏下需要覆盖显示',
      ],
      exclude: ['基准位置：'],
    },
    {
      name: 'clean_retry includes baseRef and defaults to HEAD',
      input: {
        mode: 'clean_retry',
        sourceName: 'worker-1',
        sourceProvider: 'claude',
        targetProvider: 'gemini',
        failureDelta: '请按冻结稿重做桌面工作台',
      },
      include: [
        '交接模式：基线重跑 (clean_retry)',
        '基准位置：HEAD',
        '来源会话：worker-1 (claude)',
        '接手模型：gemini',
        '上轮问题与本轮要求：请按冻结稿重做桌面工作台',
      ],
      exclude: ['工作目录：'],
    },
  ]

  for (const c of cases) {
    const prompt = buildHandoffPrompt(c.input)
    for (const part of c.include) {
      assert.ok(prompt.includes(part), `${c.name}: missing ${part}\n${prompt}`)
    }
    for (const part of c.exclude) {
      assert.ok(!prompt.includes(part), `${c.name}: unexpected ${part}\n${prompt}`)
    }
  }
})

test('formatAttemptRow escapes pipes and collapses newlines for Markdown tables', () => {
  const cases = [
    {
      input: {
        attempt: 'R3',
        provider: 'claude',
        model: 'sonnet-4',
        target: 'worktree/r3',
        mode: 'clean_retry',
        verdict: 'pending',
        note: '修复 A | B\n并跑完测试',
      },
      want: '| R3 | claude / sonnet-4 | worktree/r3 | clean_retry | pending | 修复 A \\| B 并跑完测试 |',
    },
    {
      input: {
        attempt: '',
        provider: 'codex',
        target: '',
        mode: 'continue',
      },
      want: '| R1 | codex | workspace | continue | pending | — |',
    },
  ]
  for (const c of cases) {
    assert.equal(formatAttemptRow(c.input), c.want)
  }
})

test('insertAttemptLedgerRow appends to existing 7-col or 6-col tables, creates section when absent, and preserves CRLF', () => {
  const sampleInput = {
    attempt: 'R4',
    stage: '桌面优化',
    provider: 'claude',
    model: 'sonnet-4',
    target: 'worktree/r4',
    mode: 'clean_retry',
    verdict: 'pending',
    note: '验证暗色对比度',
  }
  const sevenColDoc = [
    '# Task',
    '',
    '## 模型迭代轮次账本（Attempts）',
    '',
    '| 轮次 | 阶段 | 模型 / 档位 | 基线 / 目标 | 切换方式 | 检查结果 | 结论与交接说明 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| `R3` | 移动端 | codex | `0764cbe` | `continue` | pass | 已完成 |',
    '',
    '## 验收证据',
    '',
  ].join('\n')
  const updatedSeven = insertAttemptLedgerRow(sevenColDoc, sampleInput)
  assert.ok(updatedSeven.includes('| `R4` | 桌面优化 | claude / sonnet-4 | worktree/r4 | `clean_retry` | pending | 验证暗色对比度 |\n\n## 验收证据'))
  assert.equal(insertAttemptLedgerRow(updatedSeven, sampleInput), updatedSeven)

  const crlfDoc = '# Note\r\n\r\n## 模型迭代轮次账本（Attempts）\r\n\r\n| 轮次 | 模型 | 基线 / 目标 | 切换方式 | 判定 | 说明 |\r\n| --- | --- | --- | --- | --- | --- |\r\n'
  const updatedCrlf = insertAttemptLedgerRow(crlfDoc, sampleInput)
  assert.ok(updatedCrlf.includes('\r\n| R4 | claude / sonnet-4 | worktree/r4 | clean_retry | pending | 验证暗色对比度 |\r\n'))

  const bareDoc = '# Simple Task\n\nBody text.\n'
  const appended = insertAttemptLedgerRow(bareDoc, sampleInput)
  assert.ok(appended.includes('## 模型迭代轮次账本（Attempts）\n\n| 轮次 | 模型 | 基线 / 目标 | 切换方式 | 判定 | 说明 |'))
  assert.ok(appended.includes('| R4 | claude / sonnet-4 | worktree/r4 | clean_retry | pending | 验证暗色对比度 |'))
})

test('rankPeerSessions excludes current and prioritizes same cwd then same group', () => {
  const current = {terminal: {address: 'a', cwd: '/repo', group_id: 'g1'}}
  const other = {terminal: {address: 'b', cwd: '/other', group_id: 'g2'}}
  const sameGroup = {terminal: {address: 'c', cwd: '/other', group_id: 'g1'}}
  const sameCwd = {terminal: {address: 'd', cwd: '/repo', group_id: 'g2'}}
  const ranked = rankPeerSessions(current, [current, other, sameGroup, sameCwd], r => r.terminal.address)
  assert.deepEqual(ranked.map(r => r.terminal.address), ['d', 'c', 'b'])
})

test('buildHandoffPrompt embeds agent progress summary and latestAssistantOutput picks newest reply', () => {
  assert.ok(HANDOFF_SUMMARY_REQUEST.includes('不要修改文件'))
  for (const [text, cut] of [['开头\n<truncated 1307 bytes>\n结尾', true], ['完整摘要', false]]) {
    assert.equal(truncatedSummary(text), cut)
  }
  const prompt = buildHandoffPrompt({
    mode: 'continue',
    sourceName: 't5z',
    sourceProvider: 'agy',
    targetProvider: 'codex',
    progressSummary: '已完成通知修复，剩余移动端交接菜单待验证。',
  })
  assert.ok(prompt.includes('## 上一会话进度摘要'))
  assert.ok(prompt.includes('已完成通知修复，剩余移动端交接菜单待验证。'))

  const latest = latestAssistantOutput({
    messages: [
      {at: 100, role: 'user', text: '总结进度'},
      {at: 200, role: 'assistant', text: '第一版摘要'},
      {at: 300, role: 'assistant', text: '最新摘要'},
    ],
    replies: [{at: 250, text: '较早回复'}],
  })
  assert.deepEqual(latest, {at: 300, text: '最新摘要'})
})

test('appendHandoffTimeline and parseHandoffTimeline round-trip multi-hop handoffs and fallback to Attempts table', () => {
  const path = handoffNotePath('Review release', new Date(2026, 11, 30, 19, 15))
  assert.equal(path, 'handoffs/2026-12-30-Review-release.md')
  const day = new Date(2026, 11, 30)
  assert.notEqual(handoffNotePath('codex', day, 1000), handoffNotePath('codex', day, 2000))

  let md = createHandoffNoteContent('Review release', '/data/workspace/wuwei')
  // 风险和下一步经常出现在第 12 行以后，嵌套列表和空行也要保留。
  const summary = ['1. 已完成通知与排版修复', '  - 窄屏', '', ...Array(11).fill('验证通过'),
    '## 下一步', '### time · R99 · a → b', '2. 下一步验证交接时间线'].join('\n')
  md = appendHandoffTimeline(md, {
    at: new Date(2026, 11, 30, 19, 15).getTime(),
    attempt: 'R2',
    fromEngine: 'agy / gemini-4-neon-xhigh',
    toEngine: 'codex / gpt-6.3-astra',
    mode: 'continue',
    sourceAddress: 'workspace/t5z',
    targetAddress: 'workspace/t99',
    summary,
    failureDelta: '继续补齐移动端验证',
  })
  md = appendHandoffTimeline(md, {
    at: new Date(2026, 11, 30, 19, 45).getTime(),
    attempt: 'R3',
    fromEngine: 'codex / gpt-6.3-astra',
    toEngine: 'claude / sonnet-4',
    mode: 'clean_retry',
    sourceAddress: 'workspace/t99',
    targetAddress: 'workspace/t105',
  })

  const parsed = parseHandoffTimeline(md)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].attempt, 'R2')
  assert.equal(parsed[0].from, 'agy / gemini-4-neon-xhigh')
  assert.equal(parsed[0].to, 'codex / gpt-6.3-astra')
  assert.equal(parsed[0].sourceAddress, 'workspace/t5z')
  assert.equal(parsed[0].targetAddress, 'workspace/t99')
  assert.equal(parsed[0].summary, summary)
  assert.equal(nextAttemptTag(md), 'R4')
  assert.equal(parsed[1].attempt, 'R3')
  assert.equal(parsed[1].mode, 'clean_retry')

  const legacyOnly = [
    '# Task',
    '## 模型迭代轮次账本（Attempts）',
    '| 轮次 | 模型 | 基线 / 目标 | 切换方式 | 判定 | 说明 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| R1 | codex | HEAD | continue | pass | 首轮交付 |',
  ].join('\n')
  const fromLedger = parseHandoffTimeline(legacyOnly)
  assert.equal(fromLedger.length, 1)
  assert.equal(fromLedger[0].to, 'codex')
  assert.equal(fromLedger[0].note, '首轮交付')
})

