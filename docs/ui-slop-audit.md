# Wuwei 前端界面审计

## 当前基线

2026-12-28。以 [Panelo 组件目录](https://www.paneloui.com/components) 校准留白、文字层级和悬停反馈。目录示例中的 28px 内距、40px 间隔和短暂的颜色过渡适合文档与对话流。交互复核参考 [affectUI 索引](https://www.affectui.com/llms.txt)、[工具调用](https://www.affectui.com/components/tool-call-card)、[审批](https://www.affectui.com/components/decision-inbox) 和[看板](https://www.affectui.com/screens/kanban)。本项目的具体尺寸和取舍见 [AGENT.md](../AGENT.md)。

[全局令牌](../viewer/src/styles/tokens.css) 定义正文上限 720px、工作流上限 880px、内距 20/28/40px、区块间隔 32–48px 和行间隔 8px。默认正文 16px，行高 1.75。常规字重 400，强调 500。主文字、次要信息和提示分别使用 88%、48% 和 28% 的中性墨色，暗色反转。页面只用底色和 2.5% 的轻底色。控件圆角 8–10px，浮层 12–14px。保留键盘焦点、异常提示、终端内容和用户笔记本身的语义。

## 已删除及替代位置

| 区域 | 删除项 | 当前交互 |
| --- | --- | --- |
| [应用外壳](../viewer/src/App.tsx) 与[侧栏](../viewer/src/shell/NavSidebar.tsx) | 全宽状态栏、重复的分支和 MCP 统计、导航图标与计数、顶部统计卡片 | 文字导航行高 38px，组间距 24px，底部一条连接摘要 |
| [画布](../viewer/src/GlobalCanvas.tsx) 与[笔记](../viewer/src/CardContent.tsx) | 并排的悬浮工具条、关联胶囊、常驻字数栏 | 画布角落提供缩放，阅读时隐藏。标题悬停或聚焦显示操作，统计移至属性，关联笔记列在正文后 |
| [会话](../viewer/src/PersonalCards.tsx) 与[事件](../viewer/src/HerdrActivity.tsx) | 默认展开的进程列表、裸 UUID、可执行文件路径、时间及话题横线 | 摘要只占一行，主动展开才刷新当前会话。历史消息只呈现当时保存的快照，保留服务端总数 |
| [输入](../viewer/src/PersonalComposer.tsx) 与[机器](../viewer/src/shell/MachineBar.tsx) | 输入说明、常驻指令按钮、整条笔记背景、首字母头像和在线标签 | 关联笔记在框外，添加菜单、模型和发送共用一行。异常单独标明 |
| [工具](../viewer/src/ToolCallRow.tsx) 与[审批](../viewer/src/ui/DecisionInbox.tsx) | 结果外框、重复状态、装饰图标 | 单次调用按需展开，显示实测耗时。审批突出问题与两个操作，完成后收起 |
| [知识库](../viewer/src/shell/KnowledgeWorkspace.tsx)、[结构](../viewer/src/SchemaOverview.tsx) 和[看板](../viewer/src/kanban.css) | 指标卡片网格、列表分隔线、看板列底框、常驻次要操作 | 透明列之间至少留 28px，次要操作在悬停、聚焦或触屏上可达 |

新建笔记在空间允许时使用 848px 的初始宽度，为正文两侧各留 64px。窄容器按可用空间收窄。保留用户保存的卡片位置和尺寸、写作偏好、链接目标、命令和复制内容。

## 检查范围

[检查器](../viewer/scripts/ui-slop-lint.mjs) 递归读取 viewer 中的 TS、TSX、JSX、CSS、package.json 和 package-lock.json，包含测试及声明文件。安装目录、构建产物、覆盖率目录、Git 元数据与递归中的符号链接不属于源码。检查没有历史组件豁免。

| 阻断规则 | 主要检查 |
| --- | --- |
| SLOP-DEP-01 | 禁用的依赖、导入、别名和锁文件传递安装 |
| SLOP-TOKEN-02 | 硬编码颜色、圆角、阴影、缓动及默认工具色板 |
| SLOP-DENSITY-03 | 过大圆角、重阴影与背景模糊 |
| SLOP-LAYOUT-04 | 视口宽度媒体查询和缺少等宽数字的度量样式 |
| SLOP-BOX-05 | 有边框或背景的容器中嵌套带框面板，输入与代码块除外 |
| SLOP-CHROME-06 | 同一行或标题中叠加状态标记、常态徽章 |
| SLOP-COPY-07 | JSX 及翻译中无信息量的引导、概述和描述文案 |
| SLOP-ICON-08 | 带文字的普通按钮、次级条目前置装饰图标 |
| SLOP-ID-09 | 直接展示 UUID、可执行文件路径和原始会话标识字段 |
| SLOP-PLACEHOLDER-10 | 超过 16 个字符的占位提示，含静态英文译文 |
| SLOP-DIVIDER-11 | 相邻或嵌套栏的连续上下边线 |

[结构检查](../viewer/scripts/ui-slop/structure.mjs) 关联 JSX 语法树、内联样式、静态类名与 CSS 规则。它无法推断所有跨组件组合、运行期字符串或动态生成的样式。会话展示使用[短名称格式化](../viewer/src/agentLabels.ts)，原始地址仅用于操作。浏览器回归覆盖明暗主题、窄容器、键盘焦点、减少动态效果、阅读栏宽度、输入框和折叠交互。

## 复核

在仓库根目录运行以下命令。浏览器回归使用 Python Playwright 和 Chromium。构建需安装项目 PDF 所需的 Rust 工具链及 WebAssembly 目标。

```sh
node viewer/scripts/ui-slop-lint.mjs
npm --prefix viewer test
npm --prefix viewer run test:browser
npm --prefix viewer run build
npm --prefix viewer run build:desktop
.githooks/pre-commit
```

[提交钩子](../.githooks/pre-commit) 在前端改动时检查[完整暂存快照](../scripts/pre-commit.cjs)，报告写入 Git 目录下的 ui-slop-lint.json。[CI](../.github/workflows/ci.yml) 全量检查并上传报告。通过返回 0，规则违规返回 1，输入、解析或输出错误返回 2。钩子与 CI 均启用阻断。

## 历史

第一阶段在 `4e56ea2` 基线上发现 5,708 条诊断。第二阶段移除了引入 Radix 的会话运行时及传递依赖，剩余 431 条。第三阶段清零了最初四条规则的诊断并启用强制检查。本轮增加七条结构与内容规则，移除 Avatar、Badge、Card 组件和头像依赖。
