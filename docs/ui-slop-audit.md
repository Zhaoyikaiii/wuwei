# Wuwei 前端 Anti-Slop 审计与清退清单

## 阶段 3 封版

2026-12-28，阶段 2 遗留的 431 条诊断已清零。提交钩子检查暂存区中的完整前端，CI 检查整个 viewer，任意违规都会阻断。CI 在失败时仍会上传 JSON 报告。

- 会话和运行记录按 [Agent Activity Log](https://www.affectui.com/components/agent-activity-log)、[Tool Call Card](https://www.affectui.com/components/tool-call-card) 和 [Decision Inbox](https://www.affectui.com/components/decision-inbox) 收紧。工具详情按需展开，审批收到回执后原地折叠。
- [Trace Waterfall](https://www.affectui.com/components/trace-waterfall) 和 [Usage Meter](https://www.affectui.com/components/usage-meter) 仅展示有依据的时长、分支与用量。缺少计价信息时不显示估算成本。
- [看板](https://www.affectui.com/screens/kanban)、[表格](https://www.affectui.com/components/data-table) 和[诊断列表](https://www.affectui.com/components/agent-findings) 使用紧凑行。修复前复核笔记版本和校验结果。

浏览器回归需要 Python Playwright 和 Chromium。在仓库根目录运行以下命令，检查明暗主题、窄容器、键盘操作、减少动态效果和实际任务路径。

```sh
npm --prefix viewer run test:browser
```

## 阶段 2 复查（历史记录）

2026-12-28，已移除引入 Radix 的会话运行时和相关传递依赖。消息、工具调用和输入框直接使用业务数据与 React。锁文件和浏览器、桌面构建的第三方依赖清单均无禁用包。

[全局令牌](../viewer/src/styles/tokens.css) 定义明暗色、字体、圆角、阴影与缓动。[全局样式](../viewer/src/styles/globals.css) 统一数字排版与减少动态效果。[组件目录](../viewer/src/ui) 中的 Button、SegmentedControl、TextField、Composer、DropdownMenu、Popover、Badge 和 SplitPane 已按新接口接入。仅给当前查看的运行节点传入 `<Badge state="running" active>`，列表里的运行节点保持静止。

全量扫描共 321 个文件，剩余 21 个文件的 431 条诊断中，405 条涉及令牌，1 条涉及密度，25 条涉及布局。共享组件目录与全局样式的严格扫描已通过，并纳入 `npm --prefix viewer test`，同时检查锁文件的传递依赖。全量审计继续保留阶段 1 的报告模式。

在仓库根目录复查共享组件和浏览器交互。第二条命令需要 Python Playwright 和 Chromium。

```sh
node viewer/scripts/ui-slop-lint.mjs viewer/src/ui viewer/src/styles/tokens.css viewer/src/styles/globals.css viewer/src/styles/primitives.css viewer/package.json
python viewer/tests/browser/primitives.py
```

## 阶段 1 基线

下文保留清退前的诊断、版本和排查步骤，文件行号对应阶段 1 快照。

2026-12-28，基于 `4e56ea2` 的前端代码及本次检查器。阶段 1 扫描 **316 个文件，76 个文件命中 5,708 条诊断**。其中 5,638 条涉及设计令牌。先处理共享令牌和高频变量，再逐个组件清退，能覆盖最多使用点。

| 规则 | 诊断数 | 组成 |
| --- | ---: | --- |
| SLOP-DEP-01 | 0 | 禁用包的直接声明和导入均为零。传递依赖另计 |
| SLOP-TOKEN-02 | 5,638 | 非法变量引用 3,514，裸色 1,330，圆角 298，阴影 286，缓动 210 |
| SLOP-DENSITY-03 | 34 | 重阴影 18，超大圆角 12，毛玻璃 4 |
| SLOP-LAYOUT-04 | 36 | 视口宽度查询 21，数字样式类 15 |

按文件、行、列去重后为 **5,696 个位置，分布在 3,893 行**。12 个圆角同时违反令牌和密度规则。每个数字类名最多报一次。弹窗和卡片调用统计单独供人工评审，不计入四项诊断。

### 清退顺序

| 优先处理 | 证据 | 清退动作 |
| --- | --- | --- |
| 共享样式 | [tokens.css](../viewer/src/styles/tokens.css#L116) 仍以旧变量定义 `--aui-*`。[style.css](../viewer/src/style.css#L17) 另有调色板和图节点色。全局 `--muted`、`--ink`、`--hairline` 分别命中 515、397、273 次 | 将全局设计值收归令牌文件，同步替换引用与调色板测试，删除旧名称和回退值。优先处理 `styles/workflow.css` 845 条、`styles/overlays.css` 543 条、`styles/agents.css` 502 条 |
| 组件内样式 | [ui/](../viewer/src/ui) 的 35 个 TSX 文件共 1,481 条，其中裸色 873 条。`ui/card.tsx` 和 `ui/dialog.tsx` 的明暗主题都嵌有裸色和阴影回退 | 删除样板默认值。组件局部变量直接引用全局令牌，为每个组件使用独立前缀 |
| 弹窗 | 31 个文件共 39 处 `<Modal>`。入口分散在 [Search](../viewer/src/Search.tsx#L25)、[WorkspaceDialogs](../viewer/src/WorkspaceDialogs.tsx#L33) 的二次包装和 `ui/dialog.tsx`。[App](../viewer/src/App.tsx#L133) 的 `dialog` 状态有 11 个分支 | 短编辑就地完成，菜单只做选择。阻断操作统一到可管理焦点的原生对话框，迁完直接删除多余包装 |
| 工作流 | [Designer](../viewer/src/WorkflowDesigner.tsx#L329)、[Inspector](../viewer/src/WorkflowInspector.tsx#L320)、[RunDialog](../viewer/src/WorkflowRunDialog.tsx#L25) 各自创建遮罩。[Designer](../viewer/src/WorkflowDesigner.tsx#L140) 和 [RunsView](../viewer/src/WorkflowRunsView.tsx#L39) 各有一份 `ReadableResultCard` | 合并结果呈现。步骤、调度和执行记录收为单行摘要，展开看细节。保留确实需要确认的操作 |
| 卡片列表 | 通用 `<Card>` 共 4 处，[Appearance](../viewer/src/Appearance.tsx#L13) 连用 3 处，[WelcomeView](../viewer/src/shell/WelcomeView.tsx#L18) 1 处。[移动端](../viewer/src/mobile.css#L454) 的运行、通知、笔记列表给每行加阴影，底部还有 [18px 模糊](../viewer/src/mobile.css#L686) | 设置组及长列表改用分隔线，收紧行高。单独评审欢迎页。画布笔记、终端、PDF 和看板有拖拽、缩放或阅读语义，避免按名称批量移除 |
| 布局与数字 | [overlays.css](../viewer/src/styles/overlays.css#L761) 有 5 个视口宽度查询。[EmptyState](../viewer/src/ui/empty-state.tsx#L161) 也有一处。[usage-metrics](../viewer/src/styles/overlays.css#L672) 和 [nav-sys-count](../viewer/src/styles/shell.css#L243) 等类缺少直接声明 | 将布局断点移到实际可用宽度的容器。数字类直接声明等宽数字或全局等宽字体 |

评审按 [affectUI 索引](https://www.affectui.com/llms.txt) 对照 [Dialog](https://www.affectui.com/components/dialog)、[Popover](https://www.affectui.com/components/popover) 和 [Card](https://www.affectui.com/components/card) 的使用场景。审批、工具执行和指标行分别对照 [Decision Inbox](https://www.affectui.com/components/decision-inbox)、[Tool Call Card](https://www.affectui.com/components/tool-call-card) 和 [Change Summary](https://www.affectui.com/components/change-summary)。最终遵循 [Wuwei 设计契约](../AGENT.md)。

### 依赖核查

[package.json](../viewer/package.json) 与业务代码没有直接引入 Radix。依赖清单、锁文件和业务代码均未引入 `shadcn`、`shadcn-ui`、`class-variance-authority`、`tailwind-merge`、`tailwindcss`、`tailwindcss-animate`、`tw-animate-css`、`clsx`、`cmdk`、`vaul`、`lucide-react` 或 `sonner`。现有 `ui/` 是本地 React 组件。

[锁文件](../viewer/package-lock.json#L152) 的链路为 `@assistant-ui/react@0.16.0` → [`radix-ui@1.10.0`](../viewer/package-lock.json#L5958) → 57 个 `@radix-ui/*` 包。按 [build.mjs](../viewer/build.mjs) 的两套 esbuild 入口、打包与压缩选项做内存构建，按 metafile 的 `bytesInOutput > 0` 筛选。浏览器和桌面各有 9,713 字节来自聚合包和 7 个子包，共 8 个包。子包为 `react-compose-refs`、`react-primitive`、`react-slot`、`react-use-callback-ref`、`react-use-escape-keydown`、`react-use-layout-effect`、`utils`，均带 `@radix-ui/` 前缀。

彻底清退时，替换 `HerdrActivity.tsx`、`MobileSession.tsx`、`PersonalAgentPanel.tsx`、`KanbanReview.tsx`、`shell/SessionInspector.tsx` 及两份测试 `MobileShell.test.tsx`、`PersonalToolTrace.test.tsx` 中的运行时、组件或类型导入，再移除 `@assistant-ui/react`、重建锁文件并复查两个产物。不要手改锁文件或用空模块遮蔽依赖。

<details>
<summary>全部 57 个 @radix-ui/* 锁定版本，包名省略共同前缀 @radix-ui/</summary>

| 版本 | 包名 |
| --- | --- |
| 0.0.7 | `utils` |
| 0.0.8 | `react-use-effect-event` |
| 0.1.5 | `react-use-is-hydrated` |
| 0.2.7 | `react-password-toggle-field` |
| 0.3.0 | `react-one-time-password-field` |
| 0.3.6 | `react-form` |
| 1.1.6 | `react-use-previous` |
| 1.1.7 | `react-compose-refs`、`react-use-layout-effect` |
| 1.1.8 | `react-id`、`react-use-callback-ref` |
| 1.1.9 | `react-use-escape-keydown`、`react-use-size` |
| 1.1.16 | `react-presence` |
| 1.1.22 | `react-arrow` |
| 1.2.2 | `react-direction` |
| 1.2.3 | `react-focus-guards` |
| 1.2.5 | `react-aspect-ratio`、`react-collection`、`react-separator` |
| 1.2.6 | `react-accessible-icon`、`react-progress`、`react-toggle` |
| 1.2.7 | `react-alert-dialog`、`react-collapsible`、`react-tabs`、`react-toggle-group`、`react-toolbar` |
| 1.2.18 | `react-visually-hidden` |
| 1.3.0 | `react-dismissable-layer`、`react-roving-focus` |
| 1.3.2 | `react-context`、`react-hover-card`、`react-menubar`、`react-portal` |
| 1.3.5 | `react-use-controllable-state` |
| 1.3.6 | `react-avatar` |
| 1.3.7 | `react-accordion`、`react-dialog`、`react-toast` |
| 1.4.0 | `react-focus-scope` |
| 1.4.6 | `react-scroll-area` |
| 1.4.7 | `react-checkbox`、`react-navigation-menu`、`react-switch` |
| 1.5.0 | `react-popover` |
| 1.5.2 | `react-popper`、`react-tooltip` |
| 1.5.5 | `react-slot` |
| 1.5.7 | `react-radio-group` |
| 1.7.2 | `react-slider` |
| 2.1.22 | `react-label` |
| 2.2.5 | `react-primitive` |
| 2.3.2 | `react-dropdown-menu`、`react-menu` |
| 2.5.2 | `react-context-menu`、`react-select` |

</details>

## 扫描范围与判定

- 审计覆盖 [viewer](../viewer) 根配置、`src/`（含 `locales/`、`shell/`、`styles/`、`ui/`）、`tests/`（含浏览器测试）、`art/` 和 `darkline/`。React 19 和 TypeScript 共用 [index.tsx](../viewer/src/index.tsx) 入口，esbuild 输出浏览器版和桌面版。PDF 由单独的 Rust/Wasm 构建提供。现有检查包含 tsc、ESLint、Stylelint、Node 测试和 Vitest。
- [检查器](../viewer/scripts/ui-slop-lint.mjs) 递归读取 `viewer/` 中的 182 个 TSX、110 个 TS、23 个 CSS 和 1 个 `package.json`，含测试与声明文件。忽略安装目录、构建产物、覆盖率目录、Git 元数据及递归遍历中的符号链接。锁文件用于依赖审计，不将传递包记成直接导入。
- TypeScript AST 定位导入、重导出、字面量动态导入、`require`、JSX、内联对象与样式字符串。CSS Tree 解析独立和嵌入样式。只有 `viewer/src/styles/tokens.css` 中的自定义属性可定义原始设计值。变量引用仍须遵守命名契约。零值重置、继承、透明和 `currentColor` 可用。
- 密度按静态等价值判定。圆角从 16px 起，阴影模糊半径从 15px 起，非零背景模糊也会命中。`em` 和 `rem` 在检查中按 16px 换算。宽度规则覆盖 `min-width`、`max-width` 和范围表达式，保留容器、偏好和无障碍查询。
- 数字规则按语义类名匹配，包括 `timer`、`countdown`、`metric`、`count`、`token-usage` 等。跨文件合并同名类的声明，仅在状态选择器或后代上设置不足以满足基础类。静态检查无法推断所有运行时拼接、继承关系和业务含义。弹窗必要性、卡片嵌套、焦点及动效仍需人工核对。

## 复现强制检查

在仓库根目录使用 Node 24 和 `npm --prefix viewer ci` 安装的依赖。

```sh
node viewer/scripts/ui-slop-lint.mjs --output ui-slop-lint.json
node viewer/scripts/ui-slop-lint.mjs
node --test viewer/tests/ui-slop-lint.test.mjs
```

无 `--output` 时标准输出为单个 JSON 对象。`summary` 给出规模和规则计数，`diagnostics` 按路径、行列和规则排序。每条包含 `file`、`line`、`column`、`rule`、`kind`、`value`、`fix`。行列从 1 开始。支持在命令后指定文件或目录，数字类跨文件关联以全量扫描为准。

[提交钩子](../.githooks/pre-commit) 在前端发生非文档改动时，复用 [暂存区快照](../scripts/pre-commit.cjs) 并写入 `git rev-parse --git-path ui-slop-lint.json` 返回的路径。[CI](../.github/workflows/ci.yml) 在安装前端依赖后全量检查，上传 `ui-slop-lint` 工件。默认干净返回 0，违规返回 1，输入、解析或输出错误返回 2。`--report-only` 仅改变违规时的退出码。

提交钩子和 CI 均使用默认阻断模式，不使用基线豁免。
