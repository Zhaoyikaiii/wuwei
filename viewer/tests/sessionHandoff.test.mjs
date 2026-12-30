import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildHandoffPrompt,
  formatAttemptRow,
  insertAttemptLedgerRow,
  nextAttemptTag,
  rankPeerSessions,
} from '../src/shell/sessionHandoffModel.ts'

test('nextAttemptTag advances turn number cleanly', () => {
  const cases = [
    {turn: undefined, want: 'R1'},
    {turn: 0, want: 'R1'},
    {turn: -2, want: 'R1'},
    {turn: 1, want: 'R2'},
    {turn: 4.8, want: 'R5'},
  ]
  for (const c of cases) {
    assert.equal(nextAttemptTag(c.turn), c.want)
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

