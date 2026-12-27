# Wuwei

[English](README.md) · [下载桌面版](https://github.com/Zhaoyikaiii/wuwei/releases/latest) · [快速开始](#快速开始) · [使用参考](docs/reference.zh-CN.md)

**Wuwei 是一个本地优先的知识工作台。** 在同一张无限画布上阅读 PDF、编写 Markdown，还可以让 AI Agent 帮你梳理笔记。

直接打开已有的 Markdown 文件夹或 Obsidian 知识库，无需导入。也可以打开内置的 CS329Z 示例库，一边看课程大纲，一边读讲义。

![Wuwei 的无限画布上并排显示 CS329Z 课程大纲和 Agent Architecture 图文讲义](docs/images/wuwei-canvas-dark.jpg)

- **无限画布**　把课程大纲留在左侧，沿链接展开讲义和相关笔记。[自动分栏](#试读两篇笔记)会随卡片的增减调整布局。
- **PDF 摘录**　在笔记中选好段落，再到论文里[连续划选原文](#从-pdf-摘录到笔记)。摘录会按顺序写入，点击出处就能回到原页。
- **本地 Markdown**　笔记保留在原文件夹，随时可以用其他编辑器修改。搜索索引保存在库外，可从本地文件重建。
- **AI Agent 协作**　通过 [MCP](docs/reference.zh-CN.md#mcp) 接入 Codex 或 Claude Code。打开示例库后，试着问它「我还有哪些课没开始学？请查一下『待开始讲次』共享视图。」

## 快速开始

下方安装脚本会下载并启动 GitHub 最新发布的桌面版，无需安装 Go、Node.js 或 Rust。下文介绍的是 `main` 分支，已发布版本的功能见[发布记录](https://github.com/Zhaoyikaiii/wuwei/releases)。

**macOS（Apple 芯片）和 Linux（x64）**

```sh
curl -fsSL https://raw.githubusercontent.com/Zhaoyikaiii/wuwei/main/scripts/install.sh | sh
```

**Windows（PowerShell，x64）**

```powershell
irm https://raw.githubusercontent.com/Zhaoyikaiii/wuwei/main/scripts/install.ps1 | iex
```

**Homebrew（Apple 芯片）**　使用 [Wuwei Cask](https://github.com/Zhaoyikaiii/homebrew-wuwei/blob/main/Casks/wuwei.rb) 安装并启动应用。

```sh
brew install --cask Zhaoyikaiii/wuwei/wuwei && open -a Wuwei
```

已通过 Homebrew 安装的用户可以直接升级。

```sh
brew upgrade --cask Zhaoyikaiii/wuwei/wuwei
```

也可手动下载 [GitHub Releases](https://github.com/Zhaoyikaiii/wuwei/releases/latest) 中以 `wuwei-desktop-` 开头的压缩包，解压后运行。

### 试读两篇笔记

1. 启动后选择「体验 CS329Z 示例库」，或点击「打开 Markdown 或 Obsidian 文件夹…」使用自己的笔记。
2. 在示例库的「快捷视图 → 待开始讲次」中打开 **Agent Architecture** 和 **History of Agents**。
3. 点击画布底部的「平铺卡片」，或在画布上依次按 `空格`、`f`、`m`。从旁边的箭头选择「左右分栏」，以后增减卡片时会自动调整布局。

## 从 PDF 摘录到笔记

1. 将 PDF 拖到画布上，或点击笔记中指向库内 PDF 的链接，例如 `[论文](paper.pdf#page=3)`。将 PDF 和接收摘录的笔记并排打开。
2. 在笔记中切到「编辑」，点击空行或段落，再点击工具栏的「从 PDF 连续摘录到此处」。每次在 PDF 中划选文字或框选区域，松开鼠标就会写入摘录和来源链接。
3. 在 PDF 正文按 `⌘Z` 或 `Ctrl+Z` 可逐条撤销，按 `Esc` 停止。同一位置的重复摘录默认跳过，也可以选择「仍然追加」。点击 PDF 工具栏的「摘录」可搜索并跳回笔记。

[PDF 阅读器](docs/reference.zh-CN.md#pdf-目录与搜索)支持最大 128 MiB 的无密码 PDF。拖入的文件会复制到附件目录，单个上限 32 MiB。框选图表会把 PNG 图片、可提取的文字和原页链接一起写进笔记。在「更多 PDF 操作」中可以打开第二张卡片对照阅读。桌面版还可以识别扫描页文字，或用支持图片的辅助模型将公式转成 LaTeX。

**重要的 OCR 校对结果请另存到笔记。** [识别后的文字层](docs/reference.zh-CN.md#扫描页与公式识别)只保存在本机索引中，替换 PDF 或清除索引缓存后会丢失。

## 在画布上工作

- **写作与标签区**　已有笔记默认以「阅读」打开。切到「编辑」后可点击段落原地修改 Markdown，切到「源码」可编辑全文。打开「打字机滚动」让当前行保持居中。用「设为标签区」在同一工作组中建立多个[标签区](docs/reference.zh-CN.md#标签阅读区)。
- **搜索与共享视图**　按 `⌘K` 或 `Ctrl+K` [查找笔记、全库 PDF 文件名与正文、批注、终端和工作组](docs/reference.zh-CN.md#搜索工作区)。[保存为共享视图](docs/reference.zh-CN.md#保存和共享)会将笔记筛选条件写入 `.wuwei/views.yaml`。
- **接续工作**　保存布局快照，或通过 Git [同步工作组、任务和阅读位置](docs/reference.zh-CN.md#换机和关闭同步)。终端会话留在各自的设备上，可在 [Herdr 收件箱](docs/reference.zh-CN.md#herdr-收件箱)查看状态。
- **跟进任务**　从[看板](docs/reference.zh-CN.md#快捷视图看板)卡片打开[个人助手](viewer/README.md#个人助手)，在[项目总览](docs/reference.zh-CN.md#项目总览)分派任务，用[手机 Herdr 控制台](docs/reference.zh-CN.md#手机-herdr-控制台)实时查看工具调用。
- **翻译与摘要**　桌面版支持划词和[整页翻译](docs/reference.zh-CN.md#pdf-整页翻译)。在「设置 → 辅助模型」中为当前库配置模型，即可润色和生成摘要。发送文本前请核对所选服务。MyMemory 可能长期保留选文，请只发送公开内容。
- **接入 AI 客户端**　在「设置 → Agent → MCP」选择机器和客户端，点击「接入 Wuwei」。也可[手动配置 MCP](docs/reference.zh-CN.md#mcp)，让客户端查询共享视图并按 `schema.yaml` 校验修改。

在[CS329Z 示例库](examples/CS329Z/README.md)以外，还可试用[项目与任务工作区](examples/Workspace/README.md)和[科研与实验示例库](examples/research)。

![浅色界面中的快捷视图与学习进度、掌握度和复习标记等 Schema 属性](docs/images/wuwei-schema-light.jpg)

## 从源码运行与开发

安装 [go.mod](go.mod) 指定的 Go、Node.js 24、[just](https://github.com/casey/just) 和 rustup。PDF 阅读器需要 Rust 和 WebAssembly 工具。建议使用与 [CI](.github/workflows/ci.yml) 一致的 Rust 1.100.1。以下命令在仓库根目录运行，只对当前终端选择工具链。

```sh
rustup toolchain install 1.100.1
export RUSTUP_TOOLCHAIN=1.100.1
just setup
just web examples/CS329Z
```

打开[本地网页版](http://127.0.0.1:5173/)。要[构建并启动桌面版](docs/reference.zh-CN.md#构建桌面版)，将最后一行换成 `just run`，并确保 Go 的可执行文件目录在 `PATH` 中。PowerShell 中用 `$env:RUSTUP_TOOLCHAIN = "1.100.1"` 代替 `export`。

桌面发行包已包含 `wuwei-hostd`。要从源码构建内嵌 Herdr 的版本，请安装 Zig 0.16.0，在 `just setup` 后运行 `just build-hostd-release`。要在其他机器上执行任务，请[通过 WebSocket 连接 hostd](docs/reference.zh-CN.md#通过-websocket-连接执行机器)。

用 `just fmt` 格式化 Go 代码，`just lint` 做静态检查，`just lint-complexity` 查看复杂度提醒，`just test` 运行测试。[浏览器回归测试](viewer/README.md#前端检查)需单独运行。
