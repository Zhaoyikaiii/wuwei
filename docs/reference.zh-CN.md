# Wuwei 使用参考

[首页](../README.zh-CN.md) · [English](reference.md) · [桌面版](#桌面版) · [快速开始](#快速开始) · [共享视图](#共享视图) · [检索方式](#检索方式) · [HTTP API](#http-api) · [MCP](#mcp)

**搜索本地 Markdown 笔记，沿着链接继续读。** Wuwei 为笔记建立可重建的 SQLite 索引。你可以在画布上读写笔记，在侧栏查看项目任务，也可以让 AI 通过 MCP 查询同一个共享视图。

![Wuwei 深色画布上并排展开的 CS329Z 课程大纲和图文讲义](images/wuwei-canvas-dark.jpg)

[下载桌面版](https://github.com/Zhaoyikaiii/wuwei/releases)，或在 [Wuwei Viewer](../viewer/README.md) 中[沿前置依赖阅读 CS329Z 课程笔记](#快速开始)。

## 桌面版

完整解压[对应系统的桌面版压缩包](../README.zh-CN.md#快速开始)，打开 Wuwei。尚未打开知识库时，欢迎页提供以下入口。

- 「打开 Markdown 或 Obsidian 文件夹…」直接打开已有文件夹，无需导入或配置 Schema。
- 「新建知识库」提供[个人知识库](../examples/Personal/README.md)、[项目与任务工作区](../examples/Workspace/README.md)、[科研与实验](../examples/research)和 [CS329Z 课程学习](../examples/CS329Z/README.md) 4 套模板。选好模板，输入「知识库名称」，点击「选择位置并创建…」，再选择上级文件夹。
- 「体验 CS329Z 示例库」在用户配置目录的 `Wuwei/CS329Z` 下创建课程笔记的独立副本。再次打开时会保留你的修改。想另建一份，可在「新建知识库」中选择「CS329Z 课程学习」。
- 「最近打开」列出之前打开过的知识库。从列表移除条目会保留本地文件。

切换知识库时，在「设置 → 知识库」也能找到这些入口。按 `⌘O`（Windows/Linux 为 `Ctrl+O`）可直接打开该页。

在「设置 → 外观」或首次打开笔记库前的欢迎页，可以选择「跟随系统语言」（默认）、「简体中文」或「English」。切换后立即生效。桌面版和网页版分别在本机记住选择，笔记内容和自定义名称保持原样。

### 在画布上读写

点左下角「快捷视图」，选择视图后在下方浏览匹配结果。按 `⌘K`（Windows/Linux 为 `Ctrl+K`）打开「实体检索」或「关联检索」，按正文、属性、目录或笔记之间的关系查找。点正文链接、反向链接或「关联笔记 → 关联查询」的结果，就能在画布上展开下一篇笔记。桌面版内嵌 Wuwei Viewer，直接调用 Go 读写和索引。

已有笔记默认以「阅读」打开，点击或选中文字会保留原有排版。点击代码块右上角的复制按钮可复制整段代码。也可以将鼠标移到代码块上或选中其中一部分，按 `⌘⇧C`（Windows/Linux 为 `Ctrl+Shift+C`）复制整段。普通复制快捷键仍只复制选中的文字。

新建笔记直接进入「编辑」。在已有笔记中，先切换到「编辑」，再单击正文、标题或列表。点击两段之间的空行可插入新段，点击正文下方的空白可继续写作。没有输入就退出，文件会保留原来的空行。

实时预览会在光标或选区进入加粗、斜体、删除线、行内代码或链接时显示对应的 Markdown 标记，移开后恢复排版。列表只展开当前行和选中行的标记，勾选其他任务不会移动光标。按 `Enter` 续写列表或引用，新建的无序列表任务默认未勾选。在空列表项上按 `Enter` 可退回上一层，最外层会回到正文。

正文中按 `Enter` 换行，留一行空白分段。用上下方向键跨段移动，按 `Esc` 退出编辑。重新打开笔记会回到上次阅读的位置。在「编辑」模式下，正文区域有焦点时按 `Enter` 可回到上次编辑的位置。若点到文末空白但还没输入，按退格键可回到上一行。

- 在空行输入 `/`，用方向键和 `Enter` 插入标题、列表、引用、代码块、表格或分隔线。输入 `/会议`、`/日记` 或 `/复盘` 可插入带当天日期的模板。也支持 `/meeting`、`/journal` 和 `/review`。
- 选中同一段里的文字，在浮动工具栏中切换粗体、斜体、删除线或行内代码，也可以插入链接。选中文字后粘贴 HTTP 或 HTTPS 网址会保留选文作为链接文字。输入括号、引号或反引号时会自动补全对应符号。
- 在列表项上按 `Tab` 将它和子项缩进到上一项下面，按 `Shift + Tab` 退一级。把指针移到段落左侧，拖动把手可移动整段、标题或列表。点击双链可打开目标笔记。
- 点击已排版的表格单元格可改内容、增加或删除行列。点击本地嵌入图片可拖动调宽、对齐和添加说明。点「应用」写回 Markdown，点「取消」放弃这次改动。图片排版保存在链接标签中，例如 `![[江边.png|清晨|center|360]]`，原图文件不变。其他 Markdown 阅读器可能只显示文字标签。
- 默认在原位置编辑，光标接近边缘时才滚动。点击卡片上的准星图标可开启「打字机滚动」，让当前行保持居中。正文、源码和专注写作共用这个开关。手动滚动可以回看上下文。即使关闭居中，文末的 `/` 菜单也会按屏幕空间向上或向下展开。
- 点卡片右上角的展开图标进入「专注写作」，可开启「段落聚焦」。卡片与专注模式共用草稿。阅读时间按每分钟 400 个中日韩文字或 220 个其他语言单词估算，忽略 Frontmatter。
- 点时钟图标打开「笔记版本」，可与当前内容并排对比并回滚。版本只保存在本机，每篇最多 15 版，每个库最多 100 版、合计约 16 MiB。回滚前会备份当前版本并核对磁盘内容。

点「源码」可编辑全文，点「属性」可修改 Frontmatter。三种操作共用自动保存、草稿恢复和磁盘冲突处理。双击卡片标题栏可以居中展开，再次双击还原。阅读卡片支持 KaTeX 数学公式、代码高亮、Mermaid 图表、Callout 提示框、任务复选框、可点击的 `#标签`、笔记/章节嵌入以及本地图片与 PDF 附件。

按 `⌘N`（Windows/Linux 为 `Ctrl+N`）或双击画布空白处就能写 Markdown。选择[项目与任务工作区](../examples/Workspace/README.md)时，打开示例项目，在「关联笔记」里点「＋ 新建任务」，输入名称即可。Wuwei 会填入所属项目和初始状态 `todo`。

在「关联笔记」中点「＋ 关联新笔记」，可选择关系和方向，创建并编辑新笔记。右键笔记可以移动、归档或移入回收站。设置中可以管理 Schema、选择 BGE 目录。详见[画布写作指南](../viewer/README.md#在画布中写作)。

### 平铺卡片

点击画布底部的平铺按钮或按 `SPC f m`，将可见的笔记、PDF 和终端一起平铺。同一标签组只占一格。手动调整卡片大小会锁定平铺尺寸，点击标题栏的锁可解除。

点击平铺按钮旁的箭头，为当前工作组选择「左右分栏」「上下分栏」或「网格」。打开、关闭、收起、恢复卡片或调整窗口大小时，其他卡片会自动补位。左右分栏保留锁定的宽度，上下分栏保留锁定的高度。只剩一张时铺满画布并解除尺寸锁。选择「自由布局」可关闭自动平铺并保留当前布局。

### 搜索工作区

按 `Ctrl+K` 或 `⌘K`，在「实体检索」中用全文或混合搜索输入关键词。可切换笔记、PDF、高亮与批注、终端或工作组，按方向键选择，回车打开。展开条件时使用笔记筛选。

打开知识库后，Wuwei 在本机分批索引库内 PDF 的文件名和逐页正文，跳过忽略目录和符号链接。无需先打开 PDF，点击正文结果即可跳到对应页。扫描页需要文字层。通过文件管理器向库中添加或替换 PDF 后，可在「PDF」筛选下点击「刷新 PDF 索引」。中途退出后，下次从上次完成的页继续。

高亮与批注会匹配本机记录过的文档、摘录、批注与问答，不含回收站。终端只匹配本组卡片的标题、机器、程序和目录，不读取输出。

### PDF 目录与搜索

把一个或多个 PDF 拖到画布，或点击「导入 PDF」。文件会复制到附件目录并打开，同名文件自动加序号。单个导入文件上限为 32 MiB。更大的文件可以直接放进库内，阅读器支持最大 128 MiB 的无密码 PDF。

点击「更多 PDF 操作」中的「在新卡片中对照阅读」，即可在同一工作组查看不同页。每张卡片独立记住页码、位置和缩放，共享原文件的书签、标注和摘录。「新建 PDF 阅读笔记」会预填指向当前页的链接。

PDF 工具栏用图标表示目录、框选和摘录，悬停可查看提示和摘录数量。点击列表图标打开浮动目录。切换目录、缩略图、书签、汇总和搜索时，正文宽度保持不变。可展开书签、筛选标题或点击章节跳转。书签带有页内位置时，阅读器会定位到该处。目录会标出当前章节。

点击放大镜或按 `Ctrl+F` / `⌘F` 搜索当前 PDF 的文字层。结果按页分组，点击可跳到该页第一处匹配。`Enter` 和 `Shift+Enter` 逐处前后切换，`Esc` 关闭面板并清除临时高亮。搜索在本机进行，不写入批注。没有内置书签的 PDF 也可以搜索文字，纯图片扫描件需要先添加文字层。

工具栏的「后退」「前进」在本张卡片内恢复跳转位置，包括同一页内的不同小节。普通滚动不增加跳转记录。打开「章节目录」后还可以切换到以下面板。

- 「缩略图」按需绘制可见页面，点击图片跳转。
- 「书签」可保存当前页和页内位置，支持改名、分组和删除。书签保存在本机，按知识库和 PDF 路径区分。
- 「汇总」按小节排列高亮、批注、笔记摘录和带 `#page=` 的笔记链接。点击标注回到 PDF，点击笔记引用定位到笔记段落。缺少坐标时优先归入该页首个标题。

将笔记与 PDF 并排打开。在笔记中切到「编辑」，点击空行或段落，再点笔记工具栏的引号图标「从 PDF 连续摘录到此处」。标线指示下一条摘录的位置。点击段落会插在整段之后，未放置光标时追加到末尾。每次在 PDF 中拖选文字或框选区域，松开鼠标就会依次插入摘录和来源链接。在 PDF 正文中按 Esc 或点击工具栏里目标笔记旁的 × 即可停止。切换工作组、隐藏目标笔记或隐藏最后一份 PDF 也会停止连续摘录。

误选时可点击提示中的「撤销」，也可以在 PDF 正文按 Ctrl+Z（macOS 使用 ⌘Z）逐条撤回。要换位置，点击笔记里的新段落或空行，再点击引号旁的指针图标「移动摘录位置」。移动或停止后，之前的摘录会保留，撤销记录清空。若笔记有其他改动，下一次撤销或摘录会停止连续摘录，保护这些修改。

连续摘录时，如果目标笔记已有来自同一份 PDF、页码、坐标和文字都相同的摘录，Wuwei 会跳过这一条。点击「定位已有摘录」查看原位置，或点击「仍然追加」保留副本。继续划选其他内容即可忽略提示。

带来源链接的 PDF 摘录写入后，点击提示里的「查看笔记」会跳到刚写入的段落。点击 PDF 工具栏的引号图标可搜索摘录正文、笔记标题或路径。选择「仅本页」可筛选包含当前页的摘录。点击结果打开对应的笔记段落，按 Enter 打开首条结果。点击结果右侧的定位图标可回到 PDF 原文。

使用「框选」在同一页内拖出矩形，松开即追加到默认笔记末尾。未设置目标或目标已关闭时选择笔记。Wuwei 会把该区域渲染成 PNG 存入附件目录。即使选择了纯文本模式，Markdown 摘录也会嵌入图片、可提取的文字和原文链接。点击链接可定位选区。撤销摘录会保留图片文件，其他笔记仍可引用它。

### 扫描页与公式识别

桌面版打开「更多 PDF 操作」，选择「识别当前页文字」或「框选识别文字或公式」。默认使用「本机文字识别」。macOS 使用系统 Vision，其他平台需要安装可在命令行调用的 Tesseract 和英文语言包，简体中文另需 `chi_sim`。

对没有原生文字的整页做本机识别后，可逐行校对并点击「保存文字层」。保持原行数，以便按行估算词的位置。保存后可搜索、划选和翻译，也可「移除本机文字层」。文字层保存在本机索引中，原 PDF 保持不变。替换文件或清除索引缓存会移除识别结果，重要文字请另存到笔记。

选择「模型文字识别」或「公式转 LaTeX」需要在设置中配置支持图片的辅助模型。核对预览图、服务地址和模型后，点击「发送图片并识别」才会发送这张图片。结果可以编辑、复制或追加到笔记，公式会写成带有出处的 Markdown 数学块。

### PDF 整页翻译

在桌面版 PDF 工具栏选择「更多 PDF 操作 → 整页翻译」，核对服务和语言。面板会在本地读取当前页文本，宽卡片左右对照，窄卡片上下对照。扫描页需要文本层。点击「翻译本页」只发送当前页。点击「连续翻译」后，每次翻页停留约 0.75 秒才发送当前页，不预读后续内容。切到其他卡片会暂停连续翻译。点击标题栏的「停止连续翻译」、更换翻译服务或语言、关闭面板都会停止连续翻译。

辅助模型每次最多接收 16,000 个字符，MyMemory 每次最多接收 500 个 UTF-8 字节。长页面会分段依次发送，请注意服务商的额度与费用。MyMemory 可能长期保存文本，只用于公开内容。整页翻译只使用所选服务。失败时点击「重试」，从未完成的分段继续。面板最多保留 16 份按页码和语言、服务区分的结果，关闭后清空，不会写入 PDF 或笔记。

### 辅助模型翻译、润色与摘要

在桌面版画布中选中 PDF、笔记正文、代码块或源码里的文字，点击底部工具栏引号右侧的「文/A」图标，选文会立即发给当前翻译服务。只选中文字不会发送。气泡显示翻译进度和译文。按 `Esc`、再次点击图标或点击气泡外部即可收起并停止后续请求。

在「设置 → 辅助模型 → 翻译选文」中选择翻译服务和目标语言。使用 MyMemory 时还可指定原文语言。也可从译文旁的齿轮进入设置。偏好按知识库自动保存在本机。默认优先使用已配置的辅助模型，没有模型配置时使用 MyMemory。悬停在图标上可查看服务和语言。请只将公开文本发送给 MyMemory。

一次最多选中 16,000 个字符。较长的选文会按服务限制分段发送。底部图标只使用当前服务，失败时点「重试」会从未完成的段落继续。

- **Google 翻译**　在笔记顶部的「翻译、润色与摘要」中点「用 Google 翻译打开」会在浏览器中打开网页，选文会包含在网址和浏览历史中。最多 5,000 个字符。将译文粘贴回气泡即可使用写回操作。
- **MyMemory**　需指定原文语言。每次请求最多 500 个 UTF-8 字节，[匿名额度](https://mymemory.translated.net/doc/usagelimits.php)为每天 5,000 个字符。服务可能长期保存选文，请只发送公开内容。
- **对照阅读**　取得译文后点击「对照阅读」，并排查看原文与译文。也可在 PDF 或笔记中把译文保存为批注，再打开「高亮与批注 → 页边批注 → 对照阅读」。切换对照不会再次请求翻译。
- **备用服务**　在笔记顶部的「翻译、润色与摘要」中，配置了辅助模型且符合 MyMemory 长度限制时，可以勾选本次失败后换用另一服务。每次最多重试一次，结束后自动取消勾选。Google 网页始终手动打开。润色和摘要只调用辅助模型。

在桌面版「设置 → 辅助模型」填写兼容 OpenAI Chat Completions 的服务地址（例如 `https://api.openai.com/v1`）和 API Key。Wuwei 会自动请求该地址下的 /models，选择支持文本对话的模型。只有一个模型且尚未指定时会自动选中。可以刷新列表或手动输入模型 ID。更换服务地址后请重新填写密钥。远程服务需要 HTTPS，本机回环地址可使用 HTTP。「测试连接」只发送固定的测试消息，可能产生服务商费用。点「保存」后配置才会生效。

在笔记正文、源码或专注阅读中选中文字，点击工具栏的「翻译、润色与摘要」。也可以直接在气泡中输入原文。选择操作，翻译时再选择目标语言。核对文本、服务地址和模型后，点击操作按钮发送。一次最多处理 16,000 个字符。可以预览并复制结果。在编辑器中选中原文时，可点击「替换选文」，支持撤销。手工修改了待处理文本后，结果只可复制。

使用底部图标翻译 PDF 或已排版的笔记时，核对译文后可点「添加批注」编辑并保存，或点「追加到笔记」选择目标和小节。勾选来源链接会保留原文及出处，并将处理结果单独列在下方。纯文本模式只追加结果。

桌面版直接调用辅助模型，无需启动 Agent。每个知识库独立保存配置。点「保存」时，Wuwei 将 API Key、服务地址和模型名称一起加密写入当前知识库的 `.wuwei/auxiliary/model.enc`，并为该文件和临时文件创建 Git 忽略规则。解密凭据由本机系统凭据管理器按知识库路径保存。换电脑或移动知识库后，需要重新配置。请保留服务商提供的原始 Key。

旧版用户可以点「复制旧版配置到当前知识库」，原有系统凭据会保留。修改模型时可留空密钥以沿用原值。更换服务地址时需要重新输入密钥。点「移除」并确认，会删除当前库的密文和对应的本机解密凭据，其他知识库不受影响。

### 标签阅读区

在笔记卡片标题栏点击「设为标签区」。同一工作组可设置多个标签区。从标签区内的链接打开新笔记时，笔记优先进入这个区域。从其他位置打开时，优先使用最近访问且未最小化的标签区。已打开的笔记会定位到原卡片或标签页。

- 点击标签页切换笔记，焦点在标签上时也可按左右方向键切换。点击「＋」可搜索并打开新标签页。
- 点击「×」关闭标签页。有多个标签页时，点击标签上的分离按钮可将该笔记拆为独立卡片。
- 「收拢其他卡片」将当前工作组中其他未固定、未最小化的笔记收为标签页。已固定或最小化的卡片保持原样。
- 点击「取消标签区」后，新打开的笔记不再自动进入这张卡片，已有标签页仍保留在一起。

### 键盘导航与 Neovim 键位

Wuwei 内置可自定义的 Neovim 风格键位体系、实时 **which-key** 提示浮层和交互式上手教程（`g ?`）。可在「设置 → 快捷键」（`SPC u k`）修改任意命令绑定或更换 Leader 键（默认 `Space` / `SPC`）。

设置侧栏底部的放大镜可以搜索设置并跳转到对应页面。录制快捷键、恢复单项默认或更换 Leader 时，如果新按键与其他命令相同，或一组按键是另一组的前缀，Wuwei 会列出受影响的命令。选择「替换冲突绑定」才会解除这些绑定。按 Esc 取消，或在快捷键页撤销上一次修改。

- **快速检索与跳转**：`SPC SPC` 默认直达快捷视图列表（按 `Tab` / `Shift+Tab` 切换快捷视图或全部笔记，方向键选择、回车打开，直接输入可按名称模糊筛选），`SPC /` 全库全文搜索，`SPC f f`（或 `⌘K` / `Ctrl+K`）打开搜索与命令面板，`g r` 打开当前笔记关系树，`g v` 打开快捷视图树，`SPC w l` 列出当前工作区笔记，`g SPC` 直达当前指向的链接或节点。
- **阅读与编辑**：`j`/`k` 滚动、`gg`/`G` 跳到首尾、`[[`/`]]` 按标题跳转、`/` 与 `?` 在笔记内正反向查找（`n`/`N` 切换匹配），按 `i` 切换源码编辑模式。
- **卡片、Dock 与工作组**：`Shift+方向键` 在画布卡片与画布终端间按空间方向切换焦点（`h`/`l` 切换相邻卡片或标签），`Ctrl+Tab` / `Alt+Tab` 在已打开的笔记和终端间循环切换，`SPC f m` 将可见笔记卡片与画布终端一起平铺，`Ctrl+Enter`（`⌘Enter`）全屏/还原，`Ctrl++`/`Ctrl+-` 缩放当前卡片，`Ctrl+↓`/`Ctrl+↑` 最小化与恢复（`g m` 聚焦底部 Dock），`Ctrl+W`（`SPC b d`）关闭当前卡片，`Alt+1`–`9` 切换工作组。
- **路径与 Schema 结构图**：通过左下角面包屑或 `SPC y p`（复制绝对路径）、`SPC y r`（复制相对路径）、`SPC f o`（在访达/资源管理器中定位）快速操作文件；按 `SPC s m` 可打开非模态的可视化 Schema ER 关系图与规则检视器，未配置 `schema.yaml` 时也会自动按目录结构推导图谱。

### 快捷视图看板

点击画布工具栏的看板图标或依次按 `G B` 打开默认看板。优先使用当前工作组固定的看板，其次是首个配置为看板的视图、未限制状态的任务视图，最后是首个支持分列的视图。

点击快捷视图行尾的看板图标可直接打开指定视图，按枚举属性分列。原视图限定了状态时，点「全部状态」可以临时放宽状态条件，其他查询条件仍然生效。还可以在看板内搜索或按归属筛选。

点击卡片打开原笔记。拖动卡片或用卡片菜单移列会更新 Markdown 中的对应属性。保存前会检查笔记的 Schema、流转限制、当前属性值和未保存的草稿。限定了实体类型的视图支持点列头的加号新建笔记，自动填入该列的值。

点「此视图默认用看板」会保存到共享视图配置。也可以指定 `layout: kanban` 和 `group_by: status`，用 `card_fields: [belongs_to, priority]` 选择卡片上显示的字段。每个工作组可在本机固定一个看板，关闭已固定的看板会取消固定。

桌面版和网页版均可从卡片的对话图标[打开个人助手并跟进任务](../viewer/README.md#从看板跟进任务)。选择 Herdr 会话后，记录进展和同步状态均需主动勾选。任务完成由你确认。「停止跟进」保留最后的进展，不会中断会话。

打开个人助手，点[今日简报](../viewer/README.md#从今日简报跟进任务)可查看自上次打开以来的变化，或切换到全部任务。点「处理授权」可打开对应的 Herdr 终端，由你选择是否授权。点击任务查看笔记、执行记录或所选会话的「验收报告」。点「验收并完成」时，Wuwei 会重新核对这项任务的所有关联会话。报告有变化时会留在详情页，请核对后再验收。

### 项目总览

在画布或个人助手中点「项目总览」，按项目查看任务、前置依赖和会话进度。可以拆解目标并编辑子任务，给不同会话分派工作，交接已有进度，或复制当天和本周的复盘。前置完成后会提醒，需手动确认派发。「批量分派」逐项显示送达和跟进结果。已送达但进度写回失败时，请先核对回执，避免重复发送。交接时，若来源会话或报告在排队期间变化，需重新核对。点时钟可推迟处理。

手机访问现有网页版的 `/?view=tasks` 可直接查看清单、更新状态并打开已绑定的授权终端。提醒在客户端运行时检查，按设备和知识库保存在本机。详见[项目总览与手机入口](../viewer/README.md#项目总览与手机入口)。

### Herdr 收件箱

点击画布底部的 **Herdr 收件箱** 或按 `SPC w i`。角标优先显示未读数，打开时只列出未读通知。没有未读通知时，若有待处理会话，角标显示其数量，打开时直接进入「跨组会话 → 待处理」。两者都没有时显示通知历史。

- **通知** 在本机保留当前库最近 100 条记录，包括会话标题和状态，不保存终端输出。「全部标为已读」只影响当前筛选结果。选定工作组后可在本机静音。
- **跨组会话** 可以按机器、工作组和状态筛选，也可搜索标题和目录。「已完成」表示一轮任务完成。正常退出的进程归入「其他」，异常退出归入「待处理」。运行时长从本机首次观察到该轮运行时计起。
- 从 **命令面板** 选中终端，收件箱会直接显示并高亮该行。点击「打开」切换到所属工作组并聚焦终端。其他知识库的会话可查看详情，请在原库打开。「用量」显示服务商提供的用量数据。

终端归属以 Herdr 的记录为准，工作目录相同也可能未关联。在「跨组会话」的工作组筛选中选择「可关联」，点击目标行，选择工作组，再选「只关联」或「关联并打开」。要将已有终端移入当前组，打开 **工作区终端 → 终端管理 → 其他 / 未关联**。要接续 Codex 或 Claude 的历史会话，选择 **工作区终端 → 恢复会话**。

机器标签显示「本机」或「远端 · 机器名」。在机器筛选里查看连接状态，选择机器后可查看 Herdr 提供的主机名。关联工作组不会迁移终端进程。远端断开后，客户端会自动重连。连接恢复后，可从列表打开仍在运行的会话。

终端卡片连接失败后，如果原终端仍在线且机器、地址和工作组匹配，最多重试五次。认证失败、无权限或进程已结束时停止。自动重连不会重放命令或启动新进程。

### 性能诊断

进入 **设置 → 知识库 → 性能诊断**。首次进入时从页面加载开始计时，切换知识库时从识别新库开始计时。索引就绪、画布可操作、关系图首帧、工作区检查完成会相互重叠，不能相加。Git 拉取用时只计算打开时成功执行的同步请求。未完成或不适用的项目显示「—」。本机应用启动到页面加载前的时间不包含在内。

点击「采样 10 秒」，保持面板展开，连续平移或缩放。P95 表示 95% 的页面帧间隔不超过该值，慢帧指间隔达到 50 ms。收起面板即停止采样。点击「刷新」更新已挂载笔记、终端渲染器和可用的 JS 堆估算值。该值仅代表页面脚本内存。

卡片可在关系图布局期间操作。远离视野的笔记会延后加载正文，移回时恢复阅读位置。终端移出视野后保留约一分钟，跟随输出且没有选区的终端会释放屏幕订阅和渲染器，Herdr 会话继续运行。

### 工作组用量与会话纪要

打开 **Herdr 收件箱 → 用量 → 工作组用量**，选择当前库的工作组。统计覆盖 Herdr 列表中仍保留、明确关联到该组的 Codex 和 Claude Code 会话。每台机器按客户端和会话 ID 去重，展示整段会话的累计 Token，包含关联前的部分。缺少标识、没有日志或机器不可用时显示原因，未统计项不按零计入。

在工作组菜单选择「生成总结并归档」，或从「工作组任务」预览总结。点击「从关联会话提取要点」后，Wuwei 从近期助手答复按关键词整理进展、风险和下一步，合并重复条目并标记来源。请核对分组和敏感信息，勾选后点击「加入草稿」。只有保存时才会写入笔记。普通归档不提取内容。

两项功能均按需在会话所属机器读取日志，需要 Python 3 和可访问的 CLI 日志目录。用量查询不返回对话正文。提取要点时，远端仅返回摘录和统计，不调用语言模型。未保存的摘录不随工作区同步。

### 工作区历史与快照

点击工作组栏右侧的时钟或按 `SPC w h` 查看当前知识库最近访问、编辑和关闭的笔记。按 `SPC w u` 直接重新打开最近关闭的笔记。最近编辑来自本机保存的笔记历史版本。

右键工作组标签可操作指定组，右键右上角时钟可操作当前组。双击标签打开设置。「关闭未固定卡片」保留固定笔记、原文件和终端。「保存工作区快照」按组名和时间命名。「恢复工作区快照」可查看数量并选择恢复。后台组尚未加载终端时，快捷快照只保存笔记布局。

「归档工作组」隐藏标签，保留卡片和清单，不新建笔记，也不关闭终端。最后一组归档时自动创建空白组。在「已归档工作组」中可恢复或永久删除。按归档时间保留最近 20 组，第 21 组会移出最早的组和对应快照。活动组不计入上限。移出记录和永久删除均保留原笔记文件。

「以此为模板新建」复制布局并重置任务。选择「生成总结并归档」可预览、编辑笔记链接、任务和会话标题，按需关联已有任务，保存成功后才归档。保存前请检查标题中是否含有私密信息。取消预览会保留原工作组。归档页可在本机找回最近一次主动删除的组和快照。启动设置中的 Git 仓库目录用于工作目录留空时启动终端，知识库同步只操作知识库。

选「工作区快照」保存当前工作组的卡片、标签、画布视角、终端位置和启动目标。每组最多 12 个命名或按时间保存的快照，另保留一次恢复前的布局。恢复时跳过索引中找不到的笔记，正文保持原样。快照保存在本机，不包含终端输入、会话凭据或 YOLO 开关。

### 换机和关闭同步

打开或切换知识库时，Wuwei 会对仓库根目录的当前跟踪分支执行快进拉取。分支分叉或本地改动阻止更新时，在状态栏重试或打开 Git 面板处理。没有上游的知识库跳过拉取。

在「工作区历史 → 跨设备」选择「写入知识库」单次保存，或勾选「本机自动写入」。勾选后立即保存，后续变更静置 5 秒后写入，正常关闭桌面或切库前再检查一次。浏览器按标签页启用。自动写入不执行 Git 提交。

将 `.wuwei/workspace.json` 纳入 Git 同步范围。打开知识库或点击「拉取并刷新」时，Wuwei 在 Git 拉取成功后直接使用文件中的工作组、活动卡片、阅读位置和画布视角。即使本机有同名组，也按文件中的布局打开。本机原有卡片布局保留在恢复快照中。文件不存在时使用本机记录。终端和启动配置仍由各设备管理。

桌面版对已用分支配置 `wuweiPushOnClose` 指定当前上游的知识库默认开启自动写入，可在「跨设备」关闭。其他设备可在「跨设备」开启本机自动写入。

文件记录当前组、活动和归档工作组、归档时间、笔记相对路径、固定状态、位置尺寸、标签、连线、活动卡片、画布视角、阅读位置、命名快照和任务清单。只记录保存时仍在组内的卡片，更早的布局可从命名快照恢复。文件中已保存的主题、阅读偏好和快捷键会随工作区一起应用。组名和任务正文会进入 Git，请勿填写凭据。笔记正文保存在原文件里，私有路径、终端、启动配置、访问历史和草稿不写入工作区文件。同步前请更新各设备的 Wuwei。

遇到暂时性网络故障，打开时的拉取会在 15、30、60 秒后重试。关闭时推送遇到网络错误，下次打开会检查本机待推送提交，只补推记录中的原提交。分支分叉、暂存和冲突请在 Git 面板处理。状态栏 ↑ 和 ↓ 分别显示待推送和待拉取数量。

在 `SPC g c` 勾选「关闭桌面窗口或切换知识库时提交并推送」。静置同步和定时同步默认勾选，仅本机提交模式禁用。正常退出会等待笔记保存，按范围生成提交，再将当前分支所有待推送提交推到上游。推送失败时保留本地提交。请先处理已有暂存或合并冲突。强制结束进程、系统断电和关闭浏览器标签无法保证同步。

也可以在当前克隆执行 `git config --local branch.main.wuweiPushOnClose origin/main`，将关闭推送设为该跟踪关系的默认行为。替换分支名和上游后再用于其他仓库。界面中的显式选择优先。

### 工作组接续与维护

- 在终端选择器的「恢复会话」选择在线的 WS 客户端和目录。先查看可接续终端，再选择改绑。默认组需匹配目录，其他组按同一工作组 ID 匹配。改绑会撤销原工作区的终端授权。找不到活动进程时，可在目标机器选择 Codex 或 Claude 历史会话。
- 「工作区历史 → 工作组任务」可维护目标和清单、查看终端状态和任务笔记、预览总结。锁定清单后仍可使用工作组。
- 在「设置 → 知识库 → 知识库检查」查看链接、循环关系、重复、孤立和 90 天未更新的笔记。可启用静置 30 秒后检查。规则检查使用知识库 Schema。复制维护指令可让 Agent 结合 AGENTS.md 核实。维护清单先预览，不自动改写笔记。

### 终端、Git 与 Agent 工具

在终端面板选择「恢复会话」，核对机器与目录后选择 Codex 或 Claude。留空 ID 会在终端中打开 `codex resume` 或 `claude --resume` 的历史列表，也可填写完整会话 UUID。断线时优先重连原终端。进程已退出时可以在原目录恢复对话，能恢复哪些对话取决于目标机器对应账号的 CLI 历史。

- **工作区与画布终端**：按 `Ctrl+/` 快速开关当前知识库和工作组关联的终端，按 `SPC g t` 打开 Shell，按 `SPC t c` 将终端固定到无限画布上并与笔记一同参与 `SPC f m` 平铺。按 `Ctrl+\` 在画布与侧栏/终端间切换焦点，`Shift+方向键` 可从终端向任意方向切回画布，`Ctrl+Enter` 支持终端全屏，`Ctrl++`/`Ctrl+-` 缩放终端字号。
- **内置 Git 工作流**：按 `SPC g d` 以分栏 Bezier 差异视图查看当前仓库变更（自动过滤 `.gitignore` 文件），按 `SPC g c` 查看变更并提交，按 `SPC g p` 拉取并刷新索引，按 `SPC g P` 推送到远端。
- **同步提交范围** 在 `SPC g c` 中展开「同步提交范围」，每行输入一个仓库相对路径。例如仅包含 `notes/`，排除 `notes/private/`，再设置单文件上限并保存。留空包含列表时默认纳入所有未忽略的变更。路径区分大小写，排除优先。超过 10 MiB 会提示，默认不限大小。设置保存在本机，按知识库、分支和上游区分。
- **同步与手动提交** 静置后仅提交、自动同步和立即同步都会遵守范围。手动提交可调整勾选，按 `Ctrl+Enter` 提交。范围只限制本次选入的文件，已提交的内容仍会随整个分支推送。拉取和合并也涉及整个分支。
- **Agent 启动与额度面板**：按 `g a` 直接聚焦或启动当前工作区的 AI Agent，按 `SPC g u` 查看本机已安装客户端（Antigravity、Codex、Claude、Gemini）的剩余额度与重置时间。开启工作区访问权限时，`wuwei-hostd` 会为 Claude Code 注入工作区上下文 Hook，关闭访问权限时自动剥离工作区凭证。

从侧栏可直接打开[工作流和工作流设计器](#实体工作流)及 Herdr 终端。在「设置 → 机器与终端」查看在线客户端，在「设置 → Agent → Skill」管理技能。

### 通过 WebSocket 连接执行机器

在存放知识库的服务端启动 Wuwei。每台执行机器运行一个 `wuwei-hostd` 用户服务。它使用内嵌 Herdr，主动连接服务端，终端输入输出、工具记录、文件操作和 MCP 请求都走这条连接。客户端无需开放入站端口。

升级时请同时更新 Wuwei 和 `wuwei-hostd`。服务端本机使用 v2 回环接口，其他机器只通过 WebSocket 连接。

1. 在服务端启动 `wuwei -root /srv/notes -data /srv/wuwei -port 4317`。用受信任的网络入口提供管理页。将 `wss://notes.example/api/hostd/ws` 转发到 `http://127.0.0.1:4317/api/hostd/ws`，保留 WebSocket Upgrade 和 Authorization 请求头。
2. 在网页「设置 → 机器与终端 → 设备管理 → 添加设备」选择连接方式和新机器的操作系统。手机上从顶部在线数量进入「设备管理」。下载对应的签名版本，将 ZIP 安全传给新机器。Windows 原生程序和 WSL 分别使用 Windows 和 Linux 包。
3. 填写唯一机器名和本地 MCP 端口，点击「生成安装命令」。在新机器的解压目录运行命令。配对码仅可使用一次，5 分钟后失效。同名重新生成会使之前的码失效。要避免配对码进入命令历史，可使用下列命令，随后粘贴配对码并按回车。Windows PowerShell 用 `.\wuwei-hostd.exe`。

```sh
./wuwei-hostd install --server wss://notes.example/api/hostd/ws --pair -
./wuwei-hostd doctor
```

#### 直连服务端

新机器只需能连接服务端的 WSS 地址。管理员在受信任的网络内下载 ZIP、签发配对码。公网入口只转发设备 WebSocket 路径，其他路径一律拒绝。管理页、安装包、MCP 和配对码签发接口都留在内网。

已有公开受信任的 HTTPS 证书时，在服务端数据目录的 `hostd-direct.json` 写入 `{"server":"wss://notes.example/api/hostd/ws"}`。使用 IP 直连和私有 CA 时，可参考 [独立 Caddy 入口](../examples/hostd-direct.Caddyfile)。指定公网 IP、绑定网卡的地址和本地 Wuwei 端口，使用单独的状态目录。证书必须包含客户端连接的 IP。将公开的根证书保存到 `<data>/hostd-direct.pem`，配置为 `{"server":"wss://192.0.2.1/api/hostd/ws","ca":true}`，把示例 IP 替换为实际地址。私钥保留在 TLS 服务中。

管理页选择「直连服务端」后，安装命令会按配置加入 `--ca wuwei-hostd-ca.pem`。该根证书随 ZIP 分发，仅用于此设备与该服务端之间的配对、连接和升级。安装包不含配对码或设备凭据。

#### 安装和管理

先将程序放到当前用户可写的固定目录，例如 macOS 或 Linux 的 `~/.local/bin`。安装命令将同名的守护程序放在安装目录的 `.wuwei-hostd-supervisor/` 下，注册并启动用户服务。重新安装会刷新守护程序并沿用已有配对。macOS 使用 launchd，Linux 和启用 systemd 的 WSL 使用用户服务，Windows 使用当前用户的登录计划任务。只在客户端执行安装，服务端本机的 hostd 由 Wuwei 启动。

| 客户端命令 | 作用 |
| --- | --- |
| `wuwei-hostd status` | 查看服务管理器、进程、WS、Herdr 和本地 MCP 状态。 |
| `wuwei-hostd doctor` | 检查连接与 Herdr 响应、MCP 监听、设备凭据、升级公钥和当前环境的工具。如果核心连接异常，退出码为 1。 |
| `wuwei-hostd logs --lines 40` | 读取最近的连接与更新事件。用户服务最多保留 200 条，日志不含终端内容、命令或令牌。 |
| `wuwei-hostd start`、`stop`、`restart` | 启动、停止或重启 WS 连接服务，已有 Herdr 终端继续运行。 |
| `wuwei-hostd uninstall` | 删除用户服务和本地设备凭据。退役设备时也请在服务端撤销授权。 |

安装需要固定的本地 MCP 端口。macOS 和 Linux 的服务配置及事件保存在 `~/.config/wuwei/`，Windows 保存在 `%LOCALAPPDATA%\Wuwei`。请保护 `hostd-service.json`，其中含有本机独立的凭据。仅配对可用 `pair` 代替 `install`，随后直接运行 `wuwei-hostd install` 安装服务。前台调试使用 `connect-ws`，避免与已安装服务重名或占用相同端口。

服务端在 `hostd-identities.json` 存储授权摘要及设备资料。编辑显示名、分组和备注不会改变终端地址。禁用会断开连接并阻止升级，重新启用后客户端会自动重连。撤销后需重新配对。设备管理页约每 10 秒更新 CPU、内存、磁盘、断线次数、Herdr 终端及代理进程统计。仅在连接期间保留最新一份采样。无法从安装目录或包信息识别版本时仅显示安装状态。

在「设置 → 机器与终端」查看服务端和 WS 客户端。活动终端总数包括未关联知识库的终端，“当前知识库”只统计本库的活动终端。选择机器名可按机器筛选会话，点击 MCP 端口可打开该机器的接入设置。手机上点击顶部在线数量即可查看设备并筛选会话。

展开客户端的 hostd 版本行，可查看本次连接时间、最近在线时间和 Herdr 版本。点「诊断与日志」查看服务进程实际可用的工具、运行时间和最近 60 条事件。点「重启 hostd」并确认后，服务端会等待新的 WS 连接和心跳。服务端在接入时测量一次 WebSocket 往返延迟，此后每 20 秒发送心跳。最近在线时间取自服务端最后一次收到该客户端消息的时间，按浏览器所在时区显示。

服务端在数据目录的 `hostd-devices.json` 保存设备信息和目标版本，所有知识库共用。连接和断开时立即写入，在线期间约每分钟更新一次。服务端重启后，设备在重新连接之前显示为离线。移除离线记录不会删除设备文件或撤销访问权限。同名客户端再次接入时会重新显示。

「hostd 目标版本」默认跟随服务端构建时的 hostd 版本。可以自定义完整版本号，例如 `0.2.0`，也可以恢复默认。保存目标不会自动更新。在线设备有对应的签名包时，点「更新到」并核对设备、版本和摘要。两台以上可更新时，点「批量更新」勾选设备。服务端按队列逐台处理，关闭页面后继续，队列保存在服务端内存中。设备在排队期间重连时需重新确认。单台失败后队列继续，可单独重试。页面显示排队、下载进度、校验和重连状态。WS 和 MCP 会短暂中断，Herdr 终端继续运行。服务端在新连接上确认版本和心跳后才会显示更新完成。

#### 发布与升级 hostd

1. 在构建机生成一次 Ed25519 签名密钥。将私钥留在构建机的私有目录，不要放入发布目录或提交到仓库。把对应的 `.pub` 公钥通过可信渠道分发到服务端 `<data>/hostd-releases/release.pub` 和每台客户端可执行文件旁的 `wuwei-hostd.pub`。
2. 按平台构建 `hostd/Cargo.toml` 中指定版本的程序，使用项目发布文件名，如 `wuwei-hostd-darwin-arm64`、`wuwei-hostd-linux-x86_64` 或 `wuwei-hostd-windows-x86_64.exe`。WSL 选择 Linux 包。对本地包签名，连同生成的同名 `.json` 一起放入服务端 `<data>/hostd-releases/<版本号>/`。每次发布使用新版本号。

```sh
# 仅首次生成密钥，目录须已存在
go run ./cmd/hostd-release -init -key ~/.config/wuwei/hostd-release.key
# 对目录中的各平台程序签名
go run ./cmd/hostd-release -key ~/.config/wuwei/hostd-release.key -dir ./dist-hostd
```

配对后，运行 `wuwei-hostd upgrade --check` 查看签名版本，或 `wuwei-hostd upgrade` 安装。两条命令都使用已保存的设备凭据。

升级使用相同的 WS 入口，要求 WSS 或本机回环连接。客户端拒绝降级、平台不匹配、签名或 SHA-256 错误的包，并在替换前运行新程序的 `--version`。命令行安装后，运行中的连接进程会检查签名安装记录并重新连接。服务停止时，启动检查会留到下次运行。

从 hostd 0.1.5 起，守护进程单独管理 WS 连接进程。网页和命令行升级都会临时保存旧程序和更新记录。新版必须在 35 秒内完成 MCP 监听、Herdr 探测和 WS 心跳握手。通过检查后清理备份。若启动失败、提前退出或超时，守护进程只停止这次启动的连接进程，核对备份摘要后恢复上一版并重新连接。服务端会按升级包摘要显示回滚结果，可在「诊断与日志」查看事件。网络中断也可能触发回滚，网络恢复后才能看到重连结果。

如果升级前的 hostd 低于 0.1.5，升级成功后在安装目录执行一次 `wuwei-hostd install`，注册独立的守护程序，确保升级途中重启电脑也能恢复。前台 `connect-ws` 在进程运行期间提供守护。

从 0.1.6 起，Windows 的「Wuwei Hostd WS」登录计划任务使用原生后台启动程序，不打开 PowerShell 或控制台窗口。从 0.1.5 升级的服务通过启动检查后会自动调整已有任务，下次任务启动时生效，可在「诊断与日志」查看配置结果。如需立即生效或修复配置，在安装目录运行 `.\wuwei-hostd.exe install` 即可复用已有配对。手动执行 `status`、`logs` 等命令仍会在终端显示结果。

终端地址形如 `devbox/t13`。断开时未完成的操作会失效，重连后请核对执行结果。hostd 默认在客户端 `127.0.0.1:4318` 提供 MCP。端口冲突时可用 `--mcp-port 4319` 更换端口，前台调试时还可用 `--mcp-port 0` 自动选择空闲端口。工具记录、会话统计与配置文件管理需要执行端安装 Python 3。

### 使用服务端的桌面窗口

在有权访问知识库的私有网络中，为网页和 API 配置同一个 HTTPS 入口。运行 `just client`，从 `build/client` 安装对应平台的 Wuwei。将服务端地址（如 `https://notes.example`）单独写入以下文件，重新打开应用生效。

- macOS 使用 `~/Library/Application Support/Wuwei/server.txt`。
- Windows 使用 `%APPDATA%\Wuwei\server.txt`。
- Linux 使用 `$XDG_CONFIG_HOME/Wuwei/server.txt`，默认位于 `~/.config/Wuwei/server.txt`。

窗口加载服务端发布的网页，笔记和索引均由服务端管理。窗口不启动本地服务，也不读取令牌。执行机器上的 `hostd` 独立运行，关闭窗口不会中断 WS 连接。AI 客户端可使用其回环 MCP 地址。

### 接入 AI 客户端

打开知识库，进入「设置 → Agent → MCP」。选择服务端或在线的 WS 客户端，再选择 Codex、Claude Code、Antigravity 或 Cursor，点击「接入 Wuwei」。其他客户端可参考[手动配置](#mcp)。用 `just desktop` 构建的本地桌面版支持 `mcp` 子命令，与应用共用 `Wuwei/desktop` 缓存。

### 构建桌面版

从源码构建时，安装 [go.mod](../go.mod) 指定的 Go 版本、Node.js 24、[Rust 1.100.1](../README.zh-CN.md#从源码运行与开发) 和 [just](https://github.com/casey/just)，再从仓库根目录运行以下命令。`just setup` 会安装与 `go.mod` 版本一致的 MyGo 命令行工具。请确保 Go 的可执行文件安装目录（`GOBIN`，默认为 `GOPATH` 下的 `bin`）在 `PATH` 中。

```sh
just setup
just desktop
```

正式桌面安装包包含 `wuwei-hostd`。从源码运行并测试内置 Herdr 时，另装 Zig 0.16.0，运行 `just build-hostd-release`，再用 `just test-hostd` 测试。可通过 `WUWEI_HOSTD_BIN` 指定本机可执行文件的绝对路径。

在 macOS 或 Linux 上运行 `just test-ws`，可用隔离的 Herdr 实例验证终端输入输出、MCP 回连和断线重连。

开发时只需运行一次 `just setup`，之后用 `just dev` 构建桌面前端并启动开发版。

Apple 芯片 Mac 的产物位于 `build/darwin-arm64/Wuwei.app`。MyGo 会从 [Go 入口](../cmd/desktop/main.go) 生成前端绑定并嵌入 `viewer/dist-desktop`。桌面版在用户缓存目录的 `Wuwei/desktop` 单独保存每个库的索引，在用户配置目录的 `Wuwei/desktop.json` 记录最近打开的 10 个文件夹和指定的模型目录。画布位置和阅读路径按库保存在本机。首次启动可向应用的可执行文件传入 `-root` 和 `-model`，也可以之后再选择文件夹。

## 网页版

从仓库根目录运行以下命令，在浏览器中体验 CS329Z 示例库。如果已在这个仓库运行过 `just setup`，可跳过第一步。

```sh
just setup
just web examples/CS329Z
```

打开 [本地 Viewer](http://127.0.0.1:5173/)。启动命令会同时运行 HTTP API 和 Viewer。画布操作、端口设置和 Windows 启动方式见 [Viewer 指南](../viewer/README.md)。

### 手机 Herdr 控制台

用手机打开已能访问的网页版知识库。窗口宽度不超过 640 像素时自动进入手机版，也可在任意宽度下打开 `/?view=herdr` 或 `/?view=mobile`，用 `/?view=inbox` 查看通知。`just web` 默认只监听本机回环地址，这些入口不会开启远程访问。

在「会话」里选择机器，点「新建会话」，也可从顶部在线机器列表直接新建。工作目录可填目标机器上的绝对路径，或点选已有会话的目录。首条命令可填 `cd ~/work` 等跳转命令，点「创建并运行」后会进入同一个交互式终端。留空并点「打开终端」即可从空白 Shell 开始。返回列表后会话继续运行。

点「工作目录」可浏览目标机器的子目录。输入目录名前缀缩小范围，点子目录继续向下，点上箭头返回上一级，点 `~` 回到主目录。点路径栏可将当前目录填为绝对路径。目录提示只列出单层目录名，每次最多 32 项。以点开头的目录在输入 `.` 后显示。远端机器需要 hostd 0.1.4 或更高版本，提示不可用时仍可手填路径。

选择会话，在「动态」中查看回复、展开实时工具调用。「终端」显示实时输出，输入框和快捷键会向所选会话发送操作。未确认送达时，先核对终端再重试。查看 Codex、Claude Code 和 agy 的工具详情需要会话所在机器安装 Python 3 并能读取对应的 CLI 日志。

## 快速开始

[Stanford CS329Z · Engineering AI Agents 示例库](../examples/CS329Z/README.md) 包含 15 篇 Markdown 笔记、176 张配图和 [6 个共享学习视图](../examples/CS329Z/.wuwei/views.yaml)。在桌面版点击「体验 CS329Z 示例库」，等待索引完成。

在桌面版或网页版按 `⌘K`（Windows/Linux 为 `Ctrl+K`）搜索 `CS329Z 学习首页`，打开首页并点击 [01 · Agent Architecture](../examples/CS329Z/lectures/01.Agent-Architecture.md)。在第 01 讲的卡片中选择「关联笔记 → 直连 → 反向链接」，打开 [04 · 工具调用与 MCP](../examples/CS329Z/lectures/04.Tool-Use-and-MCP.md)。第 04 讲在 `depends_on` 中列出了前置课程第 01 讲。按 `0` 可同时查看三张卡片。

在新建的示例库中打开「快捷视图 → 待开始讲次」，可以看到全部 11 讲，初始进度均为 0%。在第 01 讲的「属性」里将 `study_status` 改为 `in_progress`，再切换到「正在学习」查看该讲。勾选 `needs_review` 后，它也会出现在「待复习与薄弱点」中。可在[学习进度看板](../examples/CS329Z/learning/Progress.md)记录下次续读的位置。

### 试用 HTTP API（可选）

要通过 HTTP API 试用全文检索，请使用 [go.mod](../go.mod) 指定的 Go 版本，在仓库根目录运行以下命令，无需安装向量模型。

```sh
CGO_ENABLED=0 go build -o bin/wuwei .
./bin/wuwei -root examples/CS329Z
```

Windows 上用 `go build -o bin/wuwei.exe .` 构建，再运行 `.\bin\wuwei.exe -root examples\CS329Z`。要检索自己的笔记，把 `examples/CS329Z` 换成本机 Markdown 文件夹路径。服务默认监听 `127.0.0.1:4317`。

打开库后，通过 `GET /api/status` 确认 `indexing: false`，且 `error` 为空或未返回。所有 POST、PUT 和 DELETE 请求均需携带 `X-Wuwei-Request: 1`。

```sh
curl -s http://127.0.0.1:4317/api/status
curl -s http://127.0.0.1:4317/api/query \
  -H 'X-Wuwei-Request: 1' \
  -H 'Content-Type: application/json' \
  -d '{"mode":"keyword","q":"CS329Z 学习首页"}'
```

第一条结果是课程首页 [README.md](../examples/CS329Z/README.md)。

单独启动[网页版](#网页版)和 HTTP API 时，给服务命令加上 `-viewer-origin http://127.0.0.1:5173`，允许来自 Viewer 的浏览器请求。

Wuwei 用库内相对路径标识笔记，标题取第一个一级标题，缺省时使用去掉扩展名的文件名。每个库的 SQLite 索引都可以重建，默认位于用户缓存目录。用 `-data` 可指定库外的索引目录。要在运行时选库，可省略 `-root`，随后通过 `POST /api/library` 的 `root` 字段传入本机绝对路径。

[完整示例](#完整示例) · [schema.yaml 配置参考](#schemayaml-配置参考) · [Agent 工作流](#agent-工作流)

## 共享视图

打开[项目与任务工作区](../examples/Workspace/README.md)，点击左下角「快捷视图」，选择「进行中的任务」。下方列表会显示[设计开箱即用的快捷视图](../examples/Workspace/projects/wuwei-onboarding/tasks/design-quick-views.md)。切换视图时，画布上已经打开的卡片保持原样。

| 入口 | 显示范围 |
| --- | --- |
| 侧栏「快捷视图」 | 默认「全部」。可切换到「近 3 天」或「近 7 天」，按本地自然日计算。 |
| 搜索（`⌘K` 或 `Ctrl+K`） | 选中共享视图后可继续调整查询条件。 |
| MCP `query_vault` 和 HTTP `POST /api/query` | 使用库内保存的条件和本次请求的范围。即使侧栏选了「近 3 天」，[按项目查询](#按项目查询共享视图)仍会匹配更早的任务。 |

如果库根目录是 Git 仓库，Wuwei 根据本地提交记录判断已提交笔记的更新时间。仅移动或改名且内容相同的笔记保留原来的更新时间。对于未提交的改动和未跟踪的文件，Wuwei 使用文件修改时间。无法读取 Git 历史时也使用文件修改时间。

### 保存和共享

1. 按 `⌘K`（Windows/Linux 为 `Ctrl+K`）打开搜索。在「实体检索」中展开「条件」，或切换到「关联检索」，设置筛选条件。若输入了搜索词，请选择「全文」才能共享。
2. 输入「视图名称」，点击「保存为共享视图」。Wuwei 会直接将查询写入库根目录的 [`.wuwei/views.yaml`](../examples/Workspace/.wuwei/views.yaml)。「保存到本机」则仅在当前客户端保留查询。
3. 要修改视图，在搜索中选中已有视图，调整条件后点击「更新共享视图」。若要保留原视图，换个名称再保存。
4. 要删除视图，打开「设置 → 知识库 → 知识库结构（Schema）→ 快捷视图」，点击视图名旁的垃圾桶图标，再点击「确认删除」。匹配的笔记仍保留在库中。

`.wuwei/views.yaml` 是普通 YAML 文件，可以纳入 Git 版本控制、随库共享或手动编辑。若文件中已有 `views:`，只需追加列表项。旧版配置可将 `schema.yaml` 中的整个 `views:` 段移到这个文件。

例如，使用下方[任务规则](#schemayaml-配置参考)的库可以添加一个待办视图。

```yaml
views:
  - name: 待处理任务
    entity: task
    where:
      status: todo
    ancestors: true
```

保存后，MCP 客户端可向 `query_vault` 传入 `{"view":"待处理任务"}`。修改视图无需重建索引。「快捷视图」会提示视图配置错误，也可在库根目录运行 `wuwei lint --views --strict` 检查笔记和视图。

## 实体工作流

单击画布左下角的「工作流」，在左侧查看状态。点击侧栏顶部的「工作流设计器」打开编辑窗口。图标右上角显示运行中的数量，下方的琥珀色和红色圆点分别提示待审批和未处理的失败。悬停可查看各状态的数量。侧栏列出执行进度和定时计划，点击具体记录可查看详情。在 [Workspace 示例库](../examples/Workspace/.wuwei/workflows.yaml) 中选择第一个工作流，点击「模拟运行 → 运行测试」，即可预览新建项目时生成的任务和智能体提示。要体验级联，可在示例库的副本中把两个任务的状态都改为 `done`。最后一个任务完成时，Wuwei 会归档父项目，再发出复盘提示。

点击或拖入组件，从输出端口拖到输入端口即可连线，也可在检查器中选择「上一步」。拖动画布空白处可平移，工具栏可缩放、适应画布或自动布局。选中节点或连线即可删除。点击工作流名称可编辑设置。切换到 YAML 可编辑完整配置。保存时会检查当前库的 Schema 和文件版本。

- 每个工作流有唯一 `id`、可选的 `name` 和 `description`、一个 `trigger`、可选的 `guard` 和一组 `actions`。默认启用且自动执行。设置 `enabled: false` 可停用，`mode: preview` 则只记录计划。
- `transition` 监听标量属性 `field`（默认为 `status`）的实际变化，`from` 和 `to` 均可省略。`created` 只需指定实体。移动、重命名或归档笔记会产生新路径，也可能触发 `created` 工作流。首次建索引只建立基准，之后通过校验的外部修改也可触发。草稿校验和被拒绝的文件不会产生事件。
- 条件将 `field`（默认 `status`）与 `value` 比较。`property` 检查触发笔记，`all_related` 检查指定关系指向的笔记，`all_siblings` 检查通过该关系指向同一父笔记的所有同类笔记。集合须非空，可用 `entity` 筛选。
- 默认目标是触发笔记。`via` 指定出向关系时须有唯一目标，可用 `target_entity` 限定目标类型。`scaffold` 按 `entity` 创建笔记，通过 `relation` 指向目标，可设置 `folder`、`title` 和 `properties`。`set_property` 写入 `field` 和 `value`。两者都经过标准写入校验。标量值以字符串填写，Wuwei 按 Schema 转换。
- `agent_prompt` 记录给人或智能体的提示。标题和提示支持 `{{title}}`、`{{path}}`、`{{entity}}`、`{{status}}` 和 `{{target}}`。命令钩子 `exec` 默认禁用。仅在环境变量 `WUWEI_WORKFLOW_EXEC` 与 `command` 的绝对路径完全一致时运行。请使用库外可信程序。程序从标准输入读取一次 JSON 事件，不接收参数，五秒超时。
- `ui.positions` 保存节点坐标，节点 ID 为 `trigger`、`guard` 或动作 ID（默认 `action-1` 等）。无 `ui.edges` 时，动作按列表顺序独立执行。显式的 `{from, to}` 连线构成树，每个动作有一个输入。动作失败会跳过下游步骤，其他分支可继续，已提交的写入会保留。
- 同一级联共享 `causation_id`，默认执行深度 0 至 4，可在全库设置 `max_depth`（1 至 32）。同一规则、路径和状态变化只执行一次，每次级联最多执行 256 个动作。
- 「最近活动」在内存中保留当前库最近 50 次完整的因果追踪。每个步骤在追踪树中有独立的 `id`，`parent_id` 指向触发它的步骤。点击步骤可在画布上定位对应动作。HTTP 和 MCP 写入结果可包含 `workflow_actions`。若工作流也修改了原笔记，再次编辑前请重新读取。

## 完整示例

先将[示例 Schema](../examples/agent-workflow/schema.yaml) 复制到库根目录。创建以下文件，并为 `Roadmap.md`、`Cache.md` 和 `Legacy.md` 各写一个与文件名主体相同的一级标题。

```text
vault/
├── schema.yaml
├── Navigation.md
├── Roadmap.md
├── Cache.md
├── Legacy.md
└── projects/
    └── Index.md
```

**`Navigation.md`**

```markdown
---
entity: moc
---
# Navigation

- [[Roadmap]]
  - Backend
    - [[/projects/Index.md]]
```

**`projects/Index.md`**

```markdown
---
tags: [work/backend]
tree_scope: project:roadmap
parent: "[[Roadmap]]"
supersedes: "[[Legacy]]"
---
# Index

depends_on:: [[Cache]]

The index uses a cache for repeated reads.
```

```mermaid
flowchart LR
    Nav["Navigation.md"] -->|links_to| Road["Roadmap.md"]
    Nav -->|links_to| Idx["projects/Index.md"]
    Idx -->|"parent · moc:Navigation.md"| Road
    Idx -->|"parent · project:roadmap"| Road
    Idx -->|depends_on| Cache["Cache.md"]
    Idx -->|supersedes| Old["Legacy.md"]
```

两条 `parent` 边都从子节点指向父节点。大纲关系由 `Navigation.md` 声明，属性关系由 `projects/Index.md` 声明。查询可以通过作用域选择其中一棵树。行内属性生成 `depends_on` 边。`Legacy.md` 保留在图中，默认从检索结果排除。

## schema.yaml 配置参考

普通 Markdown 写作、双链和搜索都可以用内置规则。需要按任务状态筛选时，在库根目录新建 `schema.yaml`，写入下面的规则即可。

```yaml
entities:
  - entity: task
    properties:
      status: {type: enum, values: [todo, done], default: todo}
```

Frontmatter 中有 `kind: task` 的笔记会归为任务。新建任务时，Wuwei 会填入 `status: todo`。插件添加的其他字段可以保留，只有开启 `lint.enforce` 才会检查未知字段。

要复用按状态筛选任务的查询，请将[共享视图](#共享视图)保存在库根目录的 `.wuwei/views.yaml` 中。

全库可以只维护根目录的一份 `schema.yaml`。用 `match.path` 为不同目录指定规则。首次扫描确认没有局部配置后，Wuwei 在同步时会重新读取根配置。如果目录没有变化且系统提供可靠的变更时间，就可以跳过逐层查找配置文件的步骤。

子目录中也可以放置局部 `schema.yaml`，为该目录新增或覆盖 `entities`、`properties`、`relations`、`hierarchies`、`keys` 和 `guidelines`（更深层目录优先，局部 `match.path` 相对该目录解析，省略时默认为 `<dir>/**`）。[默认配置](../internal/index/default.yaml) 提供物理路径忽略规则（含 `.wuwei/**`）、通用元数据键和目录层级。

| 字段 | 行为 |
| --- | --- |
| `entities` | 每条规则声明 `entity`，可选 `description` 和 `match`。根目录的规则省略 `match` 时，按 `kind` 等于实体名匹配。首条全部匹配的规则生效，未命中的笔记归为 `note`。 |
| `relations` | `name` 直接用作 Frontmatter 或行内属性键。边从声明笔记指向被链接的笔记。 |
| `guidelines` | 可选纯文本，用于记录如何更新状态边、查询时如何过滤实体等约定。用实体和关系的 `description` 说明各自的使用边界。 |
| `properties` | 定义可校验、可查询的 Frontmatter 标量属性，属性名自动加入允许列表。 |
| `constraints` | 用 `when` 匹配字段值，满足条件时用 `require` 要求字段非空或用 `forbid` 禁止字段。可写在根目录、子目录或实体规则中。子目录规则与父级规则叠加，作用于该目录及其后代。 |
| `keys` | 在 `entity`、`title`、`aliases`、`tags`、`tree_scope`、`created_at`、`archived_at` 的基础上增加属性键。匹配键、必填键和关系名自动加入。 |
| `ignore.paths` | 添加库内路径 glob，索引、监听和实时 grep 会跳过这些路径。 |
| `hierarchies` | 默认启用 `folder_tree`，来源为 `filesystem_path`。每条 `indented_list` 规则可用 `only_in_entities` 限定实体。空列表关闭大纲提取和目录范围查询。 |
| `supersession_relation` | 可选，指定一条已声明关系。它指向的笔记视为已替代，用于查询过滤和过时链接诊断。 |
| `lint.enforce` | 默认为 false。启用后，创建、编辑或归档笔记会在写前校验，磁盘变更也会在发布索引前校验。 |

`match.path` 接受库内 glob，`filename_regex` 对文件名应用 Go 正则，`tag_prefix` 匹配标签前缀（同时覆盖 Frontmatter `tags` 和正文中的行内 `#标签`），`frontmatter: {key: ..., equals: ...}` 匹配顶层标量。Frontmatter 的键不区分大小写，值按原样匹配。`required_keys` 指定必须填写的 Frontmatter 字段，`required_headings` 指定正文必须包含的标题（创建脚手架时自动生成 `## <标题>`）。实体也可以声明专属的 `properties`（跨实体同名属性须保持类型兼容）。`protected_blocks` 将区块名映射到固定 Markdown 内容。

关系的 `from` 和 `to` 各接受单个实体名或列表。省略的一端允许任意实体。`is_hierarchy: true` 让边参与层级查询，`acyclic: true` 让诊断把该关系的环路列入 `relation_cycles`。层级检查按 `tree_scope` 分组，同一作用域内的不同层级关系一起检查，包括大纲边。显式声明 `acyclic: true` 时，另按关系名跨作用域检查全库环路。共享 `exclusive_group` 的关系在同一笔记中最多只能有一条属性出边。

修改 Schema 后，Wuwei 在下一次扫描中重新分类并更新链接。第 6 版缓存会从 Markdown 重建到新的 SQLite 文件，旧缓存保留。需要语义检索时请重新生成向量。

### 实体命名和目录

`match` 负责识别实体。希望文件名写错时也能报告问题，可用 `kind` 识别实体，再用 `naming` 校验名称。
例如，下面的规则允许同一迭代中的每个任务按需创建阶段笔记。

```yaml
entities:
  - entity: task
    match: {path: "sprints/**", frontmatter: {key: kind, equals: task}}
    naming:
      filename: README.md
      parent_dir_regex: '^[0-9]{2}\.[a-z][a-zA-Z0-9]*$'
      unique_parent_prefix_regex: '^[0-9]{2}\.'
    layout:
      directories: "sprints/*/*"
      optional_files: [00.问题.md, 01.根因.md]
      allowed_directories: [evidence]
      allow_extra_files: false
```

- `naming.filename` 指定入口文件全名。也可以单独使用 `naming.filename_regex` 检查普通笔记的文件名，包含扩展名。正则使用 Go 语法。父目录正则只检查直接上级名称，前缀正则匹配到的非空开头在同级目录内须唯一。
- `layout` 需要固定的 `naming.filename`。可选的 `directories` 是相对当前配置目录的 glob。只要匹配的目录下有可见的 Markdown 笔记，即使只有嵌套笔记，也会检查入口是否存在并命中本规则。省略 glob 时只检查已识别入口所在的目录。
- `optional_files` 列出入口旁允许的其他笔记。默认禁止额外文件，设置 `allow_extra_files: true` 可放开同级文件名。子目录始终按 `allowed_directories` 匹配第一层名称。Wuwei 检查纳入索引范围的 Markdown 路径，忽略空目录和非笔记附件。
- 可选的实体字段 `paths_since` 接受本地可用的完整 Git 提交号。该提交中已有的相同路径可沿用原名，旧序号仍占用。入口、属性、链接照常检查。新路径也在旧目录中受检。未配置该字段时，无需 Git 历史。

可将规则放入根配置、子目录配置，或只含 `entities` 的 `.wuwei/schema.yaml`。后者从库根匹配，优先于根配置，优先级低于子目录配置。每篇笔记仍采用首条命中的完整规则。旧客户端会跳过该补充文件。

用 `wuwei schema prompt --entity task` 查看规则，`wuwei lint` 或 `lint_vault` 查看诊断。启用 `lint.enforce` 时，通过 `batch_edit` 一起创建入口和阶段笔记可以校验整组结果。

### 属性类型与查询

用 `properties` 声明 YAML Frontmatter 中的标量字段。下面截取了[科研示例库](../examples/research/schema.yaml)中的三个字段。

```yaml
properties:
  status: {type: enum, values: [draft, active, completed], default: draft}
  priority: {type: integer, min: 1, max: 5}
  confidence: {type: number, min: 0, max: 1}
```

- 支持 `string`、`enum`（`values` 为不重复的字符串列表）、`boolean`、`integer`、`number`、`date`（YYYY-MM-DD）和 `datetime`（带时区的 RFC 3339 时间）。时间戳统一按 UTC 比较。数值上下限均包含边界，只允许有限数，整数绝对值须小于 2⁵³。Frontmatter 里的数字和布尔值不要加引号。
- 属性名不区分大小写，不能占用 `entity`、`tags`、`tree_scope` 或关系名。必填项由实体的 `required_keys` 指定。有类型的属性写在 Frontmatter 中，关系仍支持行内写法。
- `wuwei new` 和 `scaffold_note` 会把字符串参数转换成对应类型，并为省略的字段写入配置的默认值。打开、索引或直接创建和编辑 Markdown 都不会自动补值。未开启强制校验时，非法值仍会产生 lint 诊断，并从笔记详情的 `properties` 中省略。
- 所有检索模式和上下文请求都支持 `where`。各条件同时生效，直接写值等同于 `eq`。所有类型支持 `eq` 和 `ne`，数值和日期时间还支持 `gt`、`gte`、`lt`、`lte`。缺少字段时所有比较均不命中，包括 `ne`。未声明的属性、非法值或不支持的操作符返回 HTTP 400 或 MCP 错误。筛选只限制直接命中，补充的关联上下文可以包含其他笔记。

在仓库根目录执行 `wuwei lint --root examples/research`，再用 `wuwei -root examples/research` 打开示例库。将下面的请求发给 `POST /api/query` 或 `query_vault`，会命中 `experiments/Cache.md`。要按主题查看同一项实验，把锚点改为 `topics/Caching.md`，并把 `tree_scope` 改为 `subjects`。

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["projects/Wuwei.md"],
    "direction": "descendants",
    "tree_scope": "projects"
  },
  "include_entities": ["experiment"],
  "where": {
    "status": "active",
    "priority": {"gte": 3},
    "confidence": {"gte": 0.8}
  }
}
```

### Schema 命令

```sh
wuwei schema prompt --entity agent_session --relations parent,depends_on
wuwei new --entity agent_session --parent '[[/sessions/release/Orchestrator.md]]' sessions/release/Research.md
wuwei lint
wuwei lint --strict --views
wuwei doctor --strict
wuwei lint --since HEAD
wuwei version
```

在 Git 库中，`--since` 比较指定提交和当前磁盘的全库诊断，包含新增笔记和未修改页面的断链。
按路径、字段、规则来源、问题代码、消息、警告级别和出现次数比较，忽略行号变化。自动提交环境应使用修改前记录的提交号。
`--strict` 让警告也返回失败。`--views` 额外校验当前共享视图，视图错误直接返回失败。
诊断只统计笔记链接，附件和目录应另行核对。`wuwei version` 显示当前构建及可用的 Git 版本信息。

命令默认以当前目录为库根，也可以用 `--root DIR` 指定目录。提示包含匹配条件、描述、协作约定和最多两组通过 lint 的示例笔记。创建脚手架时用可重复的 `--set KEY=VALUE` 填写字段。该实体只有一种适用的出向层级关系时，可以使用 `--parent`。有多种时直接设置对应的关系属性。

`wuwei lint` 校验属性、必填字段、必填标题（`required_headings`）、受保护区块、断链（含库内 Markdown 链接）、标题 `#锚点`、关系端点、互斥组、环路以及指向已替代笔记的过时链接，并给出文件与行号。`wuwei doctor` 列出孤立笔记。可通过 MCP 的 `lint_vault` 预检草稿。开启校验时，API 会即时返回拒绝写入的结构化问题。外部变更也要通过索引校验。未通过校验的文件在索引中保留上次通过的版本。

属性可设置 `unique: true` 要求同名字段的值唯一。枚举属性可以声明 `transitions`。例如 `{draft: [active], active: [done], done: []}` 要求从草稿进入进行中，完成后不能再切换状态。未列出的起始状态不限制下一步。开启严格校验后，外部编辑也会与上次通过校验的状态比较。首次建索引没有可比较的历史状态。

### 从 Markdown 到图边

```mermaid
flowchart TD
    Files["库内 Markdown 文件"] --> Ignore{"路径是否被忽略？"}
    Rules["内置规则与 schema.yaml"] --> Ignore
    Ignore -->|是| Skip["跳过文件或目录"]
    Ignore -->|否| Parse["读取 Frontmatter 并解析 Markdown AST"]
    Rules --> Parse
    Parse --> Node["分类并提取检索文本"]
    Parse --> Links["提取正文、属性和大纲链接"]
    Links --> Resolve{"两端能否解析为库内笔记？"}
    Resolve -->|能| Link["记录解析后的两个端点"]
    Resolve -->|不能| Issue["保留原始引用和解析状态"]
    Node --> Store["提交 SQLite 索引"]
    Link --> Store
    Issue --> Store
    Store --> Graph["根据已解析链接发布图谱"]
```

| 声明方式 | 抽取规则和方向 |
| --- | --- |
| 正文链接 | 库内的普通 Markdown 链接、引用式链接、Wiki 链接或 Wiki 嵌入会生成 `源 → 目标` 的 `links_to` 边。代码示例中的链接会跳过。 |
| Frontmatter 属性 | 值由一个完整的 Wiki 链接组成时，例如 `parent: "[[Roadmap]]"`，会生成从当前笔记指向目标笔记的属性边。列表可包含多个链接值。 |
| 行内属性 | 段落行首或列表项开头的关系声明可连续指向多个 Wiki 链接，支持空格、制表符、英文逗号、中文逗号和顿号分隔。在 `depends_on:: [[Cache]]、[[Queue]] 另见 [[Guide]]` 中，只有前两个链接是依赖。行中可写 `请找 [owner:: [[Lee]]]`，同一行的每个括号字段单独校验。行中未加括号的 `等待 depends_on:: [[Cache]]` 仍生成 `links_to` 边。 |
| 缩进大纲 | 对命中大纲规则的笔记，每个列表项的第一个库内正文链接代表该项。带链接的子项向最近带链接的上级项生成 `parent` 边。纯文本分组会沿用最近带链接的上级。边的 `hierarchy` 记录规则名，`tree_scope` 为 `moc:<声明文件路径>`。顶层列表项里的链接仍生成普通正文边。 |

Frontmatter 和行内关系默认继承笔记顶层的 `tree_scope`。在 `relations` 的某项中设置 `tree_scope` 可以覆盖该关系的作用域。大纲边仍按声明文件独立分组。默认 `lint.enforce: false` 时，未声明关系的属性键按自身的小写名称生成非层级关系。启用 `lint.enforce: true` 后，`wuwei lint` 会报告未知属性键，这类错误会阻止新索引版本发布。

Wiki 链接中的裸名称依次匹配文件名（去掉扩展名）、标题和 Frontmatter 的 `aliases`。带目录的 `[[sub/Note]]` 优先匹配库内路径，再匹配唯一的路径后缀。要指向特定文件，可以使用库根路径，例如 `[[/projects/Index.md]]`。缺失或歧义的引用保留在笔记详情和巡检报告中。图谱接口返回不同笔记之间解析成功的边。同一条边的多处声明在图中合并，笔记详情仍按 `origin` 保留声明记录。大纲边的 `origin` 可以与两个端点都不同。

## Agent 工作流

[示例 Schema](../examples/agent-workflow/schema.yaml) 定义编排笔记和会话实体，并为工作流启用大纲。

在示例库的 `sessions/release/` 下创建这些文件，并为 `Findings.md` 写入标题 `# Findings`。

**`sessions/release/Orchestrator.md`**

```markdown
---
entity: agent_orchestrator
---
# Release orchestration

- [[/sessions/release/Orchestrator.md]]
  - [[/sessions/release/Research.md]]
  - [[/sessions/release/Review.md]]
```

**`sessions/release/Research.md`**

```markdown
---
entity: agent_session
tree_scope: session:release
parent: "[[/sessions/release/Orchestrator.md]]"
reads_from: "[[/projects/Index.md]]"
produces: "[[/sessions/release/Findings.md]]"
hands_off_to: "[[/sessions/release/Review.md]]"
---
# Research
```

**`sessions/release/Review.md`**

```markdown
---
entity: agent_session
tree_scope: session:release
parent: "[[/sessions/release/Orchestrator.md]]"
depends_on: "[[/sessions/release/Research.md]]"
reads_from: "[[/sessions/release/Findings.md]]"
reviews: "[[/projects/Index.md]]"
distills_to: "[[/Cache.md]]"
---
# Review
```

两篇子笔记在 `session:release` 中声明父关系。大纲在 `moc:sessions/release/Orchestrator.md` 中声明同样的父关系，并标记 `hierarchy: agent_swarm`。顶层自引用将子列表挂到 `Orchestrator.md` 下。笔记详情保留这条 `links_to` 声明。图谱接口过滤自环，`hierarchy_cycles` 和 `relation_cycles` 也会跳过这条普通链接。查询可选择其中一个作用域。例如，以下请求列出编排笔记下的两个 Agent 会话。

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["sessions/release/Orchestrator.md"],
    "direction": "descendants",
    "tree_scope": "session:release",
    "include_relations": ["parent"]
  }
}
```

### 关系环路检查

`diagnose_vault` 和 `GET /api/diagnose` 按配置中每条 `acyclic: true` 的关系分别判环，沿声明方向检查整个库。每个有环的强连通分量返回一条首尾相同的 `paths`，并附上 `relation`。关闭写入校验时，在 Review 中添加一条指回 Research 的 `hands_off_to`，索引后会得到以下结果。启用校验时，lint 会在发布前拒绝环路。

```json
{
  "relation_cycles": {
    "total": 1,
    "items": [
      {
        "relation": "hands_off_to",
        "paths": ["sessions/release/Research.md", "sessions/release/Review.md", "sessions/release/Research.md"]
      }
    ]
  }
}
```

## 检索方式

`POST /api/query` 和 MCP `query_vault` 使用同一组查询字段。HTTP 请求体上限为 64 KiB。`mode` 决定怎样找，`scope` 和笔记过滤字段决定在哪里找。

### 按项目查询共享视图

让 MCP 客户端连接 [Workspace 示例库](../examples/Workspace)，例如问它「示例项目有哪些进行中的任务？请核对任务原文。」客户端可以按以下步骤查询。

1. 调用 `describe_schema`，传入 `{}`。在 `Saved Views` 中找到「进行中的任务」，确认它筛选的是 `task` 和 `status: in_progress`。
2. 调用 `query_vault`，传入下方参数。已知项目目录时，`scope.folder` 会包含所有子目录，末尾的 `/` 可省略。

   ```json
   {
     "view": "进行中的任务",
     "scope": {"folder": "projects/wuwei-onboarding/"}
   }
   ```

3. 从 `items` 读取匹配项，将每项的 `path` 传给 `read_note`。示例库返回一条[进行中的任务](../examples/Workspace/projects/wuwei-onboarding/tasks/design-quick-views.md)。查询不会修改任务状态。

如果只知道项目名称，用 `{"mode":"keyword","q":"知识库上手体验","include_entities":["project"]}` 查找项目入口，再将返回的路径填入 `scope.anchors`。这样可以沿层级关系找到归属于项目的任务，即使任务存放在其他目录。

```json
{
  "view": "进行中的任务",
  "scope": {"anchors": ["projects/wuwei-onboarding/README.md"]}
}
```

Wuwei 每次查询都会从 `.wuwei/views.yaml` 读取同名视图。带 `q` 的视图使用 `keyword`，其他视图使用 `graph_only`。请求中只需传入准确的 `view` 名称，可选 `scope`、`limit` 和 `enrich`。请省略 `mode`、`q` 和其他筛选条件。视图名不存在或请求与视图的范围冲突时会返回错误。

### 检索模式

普通查询也接受 `mode: "text"`，结果中的模式为 `keyword`。

| 模式 | 适用场景 | 数据来源与匹配方式 |
| --- | --- | --- |
| `keyword` | 查找已知术语、标识符或短语 | 对已索引的路径、标题和内容做不区分大小写的字面子串匹配。查询达到三个 Unicode 字符时，先用内存中的三元组索引筛选候选，再核对完整短语。更短的查询直接查找子串。标题命中优先。 |
| `semantic` | 按含义查找措辞不同的内容 | 用本机模型向量化查询，按每篇笔记最佳分块的余弦相似度排名。模型或向量不可用时，HTTP 返回 `409`。 |
| `hybrid`（默认） | 同时查找确切用词和相关概念 | 用倒数排名融合全文与语义结果。模型或向量不可用时使用全文结果。 |
| `grep` | 按大小写或正则查找原文 | 每篇 UTF-8 Markdown 返回首个匹配行，区分大小写。设置 `regex: true` 可使用 Go 正则。实时搜索会跳过含无效 UTF-8 或单行超过 1 MiB 的文件。省略范围、实体、属性和标签过滤时，尚未入索引的新文件也可命中。开启 `lint.enforce` 时，grep 只搜索上次通过校验的快照。 |
| `graph_only` | 按关系、目录或过滤条件列出笔记 | 直接返回符合条件的已索引笔记，按距离及路径排列。可以省略 `q`。 |

语义检索支持部分向量覆盖，参与检索的是已为当前模型生成向量的分块。模型通过 `-model`、`WUWEI_MODEL_DIR` 或本机默认目录指定。已验证 BAAI/bge-small-zh-v1.5 的 ONNX 导出。用 `POST /api/vectors` 补齐缺失向量，或以 `-auto-vectors` 启动，在索引后自动补齐。覆盖情况见 `GET /api/status` 的 `vectors.indexed/total`。

### 查询执行流程

```mermaid
flowchart TD
    Query["查询请求"] --> View["如指定 view，读取共享视图条件"]
    View --> Scope["计算图范围与目录范围"]
    Scope --> Candidates["按类型、属性、标签和替代关系筛选"]
    Candidates --> Mode{"选择检索模式"}
    Mode -->|keyword| Text["内存子串检索"]
    Mode -->|semantic| Vec["计算分块相似度"]
    Mode -->|hybrid| Fusion["融合全文与向量名次"]
    Mode -->|grep| Disk["扫描磁盘文件"]
    Mode -->|graph_only| Graph["列出候选笔记"]
    Text --> Rank["计分、排序、取前若干条"]
    Vec --> Rank
    Fusion --> Rank
    Disk --> Rank
    Graph --> Rank
    Rank --> Enrich["按需补充祖先、关联笔记和证据"]
    Enrich --> Result["返回 mode 和 items"]
```

### 范围和过滤条件

省略 `scope` 时从全库开始。图查询用 `scope.anchors` 指定库内相对路径，例如 `Roadmap.md`。有多个锚点时，默认 `combine: "union"` 取并集，`combine: "intersect"` 取交集，两者均使用结果到各锚点的最短距离。

| `scope.direction` | 遍历方式 |
| --- | --- |
| `self`（普通查询默认） | 只选择锚点，深度为 0。 |
| `ancestors` | 从子节点沿层级边的出边向上找父节点。 |
| `descendants` | 从父节点沿层级边的入边向下找子节点。共享视图指定锚点且未指定方向和关系时默认使用此方向。 |
| `siblings` | 通过共同的直接父节点找同级笔记，深度为 2。 |
| `outgoing` | 从锚点沿出边向外遍历，默认一跳。 |
| `incoming` | 沿指向锚点的入边反向遍历，默认一跳。 |
| `neighbors` | 沿入边和出边遍历，默认一跳。 |

后六种方向默认省略锚点。设 `include_self: true` 可把锚点加入结果。`max_depth` 限制距离。省略或设为 `0` 时，祖先和后代遍历可覆盖全部可达节点，`outgoing`、`incoming` 和 `neighbors` 仍默认一跳。`max_depth` 为 1 时不会返回同级笔记。

- **选择树和边。** `tree_scope` 选一棵逻辑树，例如 `moc:Navigation.md`。`include_relations` 和 `exclude_relations` 使用规范关系名，`include_hierarchies` 和 `exclude_hierarchies` 使用层级规则名，例如 `moc_outline`。`is_hierarchy` 为 `true` 时选择层级边，为 `false` 时选择普通边。每个包含列表匹配其中任一名字，不同过滤字段同时生效，排除优先。祖先、后代和同级遍历使用层级边。
- **选择目录。** 启用 `filesystem_path` 规则后，可直接使用 `"scope":{"folder":"projects"}`。也可用 `folder` 裁剪图查询结果。要按命名目录层级查询，将层级规则名设为 `tree_scope`，在 `anchors` 中传入目录路径，并使用 `descendants`。锚点目录下的直接文件深度为 1。用 `.` 表示库根。
- **筛选笔记。** `include_entities` 匹配任一列出的实体，`exclude_entities` 排除列出的实体，`tags` 要求全部匹配。配置的替代关系所指向的笔记默认从结果中排除，设置 `include_superseded: true` 可纳入。范围、实体和标签从已索引路径中选候选，对 `grep` 也适用。

图接口用重复的 URL 查询参数表示列表类型的边过滤字段，例如 `GET /api/graph?center=Roadmap.md&include_relations=parent`。指定中心笔记时，遍历和输出都使用过滤条件。全库图保留全部节点，按条件筛边。MCP `inspect_graph` 在参数顶层接收边过滤字段。

### 查询示例

在 `Roadmap.md` 的大纲后代中检索 `cache`，只保留标记为 `work/backend` 的笔记。对示例库，这会返回深度为 1 的 `projects/Index.md`。`related` 中可以看到 `Cache.md` 及作为证据的 `depends_on` 声明。

```json
{
  "q": "cache",
  "mode": "keyword",
  "scope": {
    "anchors": ["Roadmap.md"],
    "direction": "descendants",
    "tree_scope": "moc:Navigation.md"
  },
  "tags": ["work/backend"],
  "enrich": {"ancestors": true, "related": 1, "relations": ["depends_on"]}
}
```

沿 `project:roadmap` 作用域内的 Frontmatter 关系查找 `Roadmap.md` 的直接子节点。

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["Roadmap.md"],
    "direction": "descendants",
    "tree_scope": "project:roadmap",
    "include_relations": ["parent"],
    "max_depth": 1
  }
}
```

使用目录层级列出 `projects` 下的直接文件。

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["projects"],
    "direction": "descendants",
    "tree_scope": "folder_tree",
    "max_depth": 1
  }
}
```

沿 `depends_on` 出边查找 `projects/Index.md` 两跳以内的前置依赖：

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["projects/Index.md"],
    "direction": "outgoing",
    "include_relations": ["depends_on"],
    "max_depth": 2
  }
}
```

将 `direction` 改为 `"incoming"` 则可反向查找依赖该目标的笔记。

用 `{"mode":"grep","q":"depends_on:: [[Cache]]"}` 查找磁盘上声明 `Cache` 依赖的行。

### 排序与关联上下文

返回结构为 `{mode, items}`；多词 `keyword` 全匹配为 0 而降级为部分命中时会附带 `fallback` 说明；在限定图/目录范围时会附带 `entity_counts`，在限定范围或筛选实体时会附带 `property_counts`（统计 `where` 条件应用前的范围内候选分布）。每项包含路径、标题、得分、深度和 `total_lines`，适用时还附带 `snippet`、`line`、`heading_path`、`section_start`/`section_end`、`match_count` 以及跨多章节的 `matches` 列表，可直接配合 `read_note` 做局部窗口读取。`limit` 默认 25，可取 1–100。同分按路径排序。文本检索的 `q` 接受 1–1,000 个 Unicode 字符。

- `keyword` 支持空格分隔的多词 AND 检索（双引号包裹的短语保持精确连续匹配），将 Frontmatter `aliases` 与标题同等高优加权，并按词项累加 BM25 得分；AND 为 0 时自动降级为高覆盖度部分词项命中；最终得分取名次倒数，名次从 1 开始。`hybrid` 对每个命中的排名列表累加 `1 / (60 + rank)`。`semantic` 的基础分是最佳分块的余弦相似度。`grep` 和 `graph_only` 的基础分为 1。
- 限定查询范围时，深度系数为 `1 + 1/(1+depth)`。正分乘以该系数，负分除以该系数，零分保持。得分用于同一请求内排序。
- `enrich.ancestors: true` 按查询的树作用域与边过滤条件补齐最多六层逻辑祖先。`enrich.related` 从各命中笔记继续遍历一到两跳，每项最多补充 50 篇关联笔记。它沿用边过滤字段，也可用 `enrich.relations` 进一步限制关系类型。关联遍历可以超出查询指定的树作用域和候选范围，默认跳过被替代的笔记。`via` 是上一跳笔记，`evidence` 包含声明文件、关系、作用域和原文片段。证据方向为 `out` 时从 `via` 指向关联笔记，为 `in` 时指向 `via`。

要把查询结果整理成 Markdown 上下文，可调用 `POST /api/context` 或 MCP `pack_context`。传入 `query` 和可选的 `max_chars`。字符预算默认 6,000，可取 1–50,000 个 Unicode 字符。打包包括命中、祖先和关联证据，并去除重复引文。关联证据默认查一跳，可显式指定两跳。响应包含 `context`、`characters` 和 `truncated`。

## HTTP API

路径等 URL 查询参数需要编码。同步请求遇到 SQLite 锁冲突时会返回 `503`，并附 `Retry-After: 1`。

| 方法和路径 | 用途 |
| --- | --- |
| `POST /api/library` | 传入绝对路径 `root` 打开笔记库并启动索引，返回 `202`。 |
| `GET /api/status` | 查看当前库、索引状态、修订号、错误和向量覆盖。`watchError` 记录文件监听错误。 |
| `GET /api/events` | 通过 SSE 订阅索引更新和 `agent` 事件。 |
| `GET /api/mcp/status` | 查看服务端 MCP 状态、在线客户端、离线记录和版本设置。 |
| `GET /api/hostd/installers` | 查看已签名的可用平台、版本和直连设置。 |
| `GET /api/hostd/download/{platform}` | 下载当前目标版本 ZIP，包含程序、公钥和按需配置的 CA 根证书。 |
| `POST /api/hostd/pair` | 提交唯一的 `name`，签发 5 分钟有效的一次性配对码。 |
| `POST /api/hostd/service` | 指定 `name`、`connected_ms` 和 `action`。支持 `doctor`、`logs`、`restart`。 |
| `POST /api/hostd/upgrade` | 传入 `devices` 数组，每项包含 `name`、`connected_ms`、`version`、`sha256`。在 `GET /api/mcp/status` 查看进度。 |
| `POST /api/hostd/devices` | 指定 `device_id`，使用 `action=profile` 更新 `label/group/note`，或使用 `disable/enable/revoke` 管理授权。设置目标版本（`action=version`，`version` 留空恢复默认），或移除离线记录（`action=forget`，需提供 `name` 和 `last_seen_ms`）。 |
| `POST /api/mcp/probe` | 提交 `client` 和 `machine` 检查 Wuwei 接入。服务端使用空机器名。只返回状态，不修改配置。 |
| `POST /api/mcp/install` | 为目标机器上的指定应用写入 Wuwei MCP 配置。 |
| `POST /api/agent/skills` | 选择 `machine`、`client` 和 `action`，列出、预览、安装、同步、移除或恢复 Skill。服务端用空机器名。同步需要指定来源及两端的版本。 |
| `GET /api/agent/capabilities?kind=mcp`、`GET /api/agent/capabilities?kind=skill` | 按智能体列出本机服务名或 Skill 名。 |
| `GET /api/agent/providers`、`GET /api/agent/proxy`、`GET /api/agent/config` | 查看本机 Agent、代理和配置。用 `POST /api/agent/config` 保存配置。 |
| `POST /api/agent/start`、`prompt`、`cancel`、`close` | 共用 `/api/agent/` 前缀，分别用于启动会话、提问、取消本轮和关闭会话。提问返回 `202`，可按 `card_id` 和 `turn_id` 匹配流式事件。 |
| `POST /api/agent/policy`、`POST /api/agent/permission` | 设置会话权限策略或回应 ACP 授权请求。 |
| `GET /api/agent/herdr`、`POST /api/agent/herdr/focus` | 列出活跃终端、聚焦或预览终端。启动会话时用 `terminal` 指定要连接的终端地址。 |
| `GET /api/agent/herdr/inbox` | 列出各机器的终端。保留选中行的快照，供观察和发送输入时使用。 |
| `GET /api/personal/execution?id=…&replies=1` | 读取会话动态。可选的 `replies=1` 会带上主机上报的近期助手回复。`tools` 列出最近最多 40 次工具调用的状态、时间及脱敏后的参数和输出预览。`tools_issue` 说明详情不可用的原因（`unidentified`、`ambiguous`、`missing` 或 `reader`）。 |
| `GET /api/agent/herdr/watch` | 将收件箱选中行的 `terminal.address`、`terminal.pid` 和 `created_ms` 分别作为 `terminal`、`pid` 和 `created_ms` 传入，缺失的数值填零。只读 SSE 流先发送含 `cols` 和 `rows` 的 JSON 帧，随后用 `data` 传递 Base64 数据。收到 `ended` 或断开时关闭流，重新连接前刷新会话。 |
| `POST /api/agent/herdr/keys` | 从收件箱操作时，传入 `terminal` 地址和 `instance` 快照（`pid`、`created_ms`、`turn`、`status`、`group_id`、`vault`、`kind`、`message`）。另传非空白的 `text`（必须带 `instance`，按原文粘贴并回车提交）或 `keys` 数组（如 `["esc"]`），二选一。终端实例或提示已变化时，请刷新并核对后再试。 |
| `POST /api/agent/herdr/watch` | 传入 `card_id`、`generation`、每次连接唯一的 `watch_id` 和 `action`。先 `open`，再依次 `read`，最后 `close`。按返回的 `cols` 和 `rows` 创建终端，依次写入 Base64 解码后的 `data`。空帧继续读，`ended` 表示结束。共享事件流只传递 Herdr 会话状态。默认只读。尺寸帧带有 `can_control: true` 时，可用新的 ID 和 `control: true`、`cols`、`rows` 重新 `open` 接管同一终端。接管期间可按顺序发送 `input`（Base64 编码的 `data`，解码后每次最多 32 KiB）和 `resize`（`cols`、`rows`）。`close` 仅断开连接。 |
| `POST /api/reindex` | 将索引与磁盘重新核对，返回 `202`。 |
| `GET /api/graph` | 返回图节点和满足过滤条件的有向边。指定 `center` 可查询局部图，`hops` 支持 0–6，`limit` 为 1–5,000 个节点，含中心节点。 |
| `GET /api/neighbors?path=...` | 分页查询一跳邻居。`direction` 可取 `in`、`out` 或 `both`，`total` 为去重后的邻居笔记数。 |
| `GET /api/ancestors?path=...` | 查询最多六层逻辑祖先，按距离由远及近排列。传入 `scope` 可选一棵树，省略时跨树遍历。 |
| `GET /api/parent-cycle` | 查找指定树中的环路。`cycle` 首尾路径相同，无环时为空。省略 `path` 时检查整棵树，省略 `scope` 时检查未指定作用域的边。 |
| `GET /api/note?path=...` | 读取已索引的正文、`content_hash`、标题位置和链接声明。可选传 `section`、`fragment`、`from_line`、`to_line` 仅读取局部章节或行窗口，并保留全文 `content_hash`。 |
| `GET /api/workflows` | 读取工作流、`yaml` 原文、`content_hash`、配置错误和最近活动。 |
| `PUT /api/workflows` | 提交包含 `yaml` 或 `workflows` 列表与可选 `max_depth` 的 JSON。可用 `expected_hash` 检测冲突。 |
| `POST /api/workflows/simulate` | 如 `{"entity":"task","from":"todo","to":"done"}`。可用 `path` 读取实际关系、`properties` 模拟属性、`yaml` 测试未保存的配置。返回本次事件的 `matched` 和 `actions`，不执行命令、不写入、不推演下游提交。 |
| `POST /api/note` | 用 `expected_hash` 校验后编辑已有笔记。 |
| `POST /api/note/create` | 在未占用的库内路径创建笔记，返回 `201`。 |
| `POST /api/note/archive` | 用 `expected_hash` 校验后将笔记移动到未占用的库内路径。 |
| `POST /api/canvas/view-paths` | 返回侧栏视图匹配的全部相对路径，供客户端排序和分页。请求包含当前库的 `root` 和 `note` 对象。 |
| `POST /api/canvas/*` | 其他画布接口按当前库 `root` 校验，支持编辑与创建笔记（`edit`、`create`、`new`）、查看库和笔记规则（`workspace`、`schema`、`explain`）、检查草稿（`lint`）及读取和上传附件（`asset`、`upload`）。 |
| `POST /api/query` | 按名称运行[共享视图](#按项目查询共享视图)，或按全文、向量、图范围、实时磁盘内容检索。 |
| `POST /api/context` | 将检索结果和证据打包成 Markdown。 |
| `GET /api/diagnose?limit=100` | 返回指定索引快照的链接问题、层级环路、无环关系中的环路、孤立笔记和过时链接，并附 `graph_revision`。 |
| `POST /api/vectors` | 异步生成缺失向量，中断后可续建。 |

调用 `POST /api/canvas/view-paths` 时，使用 `GET /api/status` 返回的 `root`。例如 `{"root":"/path/to/Workspace","note":{"name":"进行中的任务","recent_days":3}}`。`recent_days` 可取 `3`、`7` 或 `0`，省略或传 `0` 表示不限时间。依赖当前笔记的视图可在 `note.active_note` 传入笔记的库内相对路径。

### 索引事件

`GET /api/events` 在首次连接和重连时发送 `status` 快照。SQLite 事务提交且内存图更新后发送 `index`，重试失败时发送 `index_error`。切换库会关闭旧连接。

事件包括库 `root`、本次打开以来的扫描 `revision`、持久化的 `graph_revision`、索引状态 `indexing` 和最多 1,024 个已提交的 `paths`。节点、边或目录范围发生变化时，`topology_changed` 为 true。路径超出上限或其他进程更新共享缓存时，`paths_incomplete: true` 提示刷新完整视图。

### 笔记写入

编辑或归档前，从笔记详情读取 `content_hash`，作为请求的 `expected_hash`。编辑需传 `path`，并提供完整的 UTF-8 Markdown `content`，或提供 `old_text` 和 `new_text`。旧文本须恰好出现一次。新文本为空时删除匹配片段。成功返回 `path`、`content_hash` 和 `updated`。哈希冲突返回 `409` 和当前哈希。全文替换冲突还会返回 `current_content` 和从 `start_line` 开始的 `difference`。

Wuwei 在准备临时文件前和替换前均校验磁盘内容的哈希。共享缓存的 Wuwei 进程会串行执行替换和归档，外部编辑器仍可能与最后一次校验发生竞态。

创建需传 `path` 和 `content`。归档需传源 `path`、`destination` 和 `expected_hash`，返回目标 `path`、原 `source_path` 和 `content_hash`。两者均校验目标路径和忽略规则，创建缺失的父目录，目标已存在时返回 `409`。若文件系统拒绝硬链接，创建可能改用独占创建，其他程序可能读到尚未写完的文件。归档要求硬链接支持，创建目标后再移除源路径，中断时可能保留两条路径。写入后可通过 SSE 确认索引更新。

## MCP

在桌面版按[接入 AI 客户端](#接入-ai-客户端)选择机器和客户端。「接入 Wuwei」会将动态 HTTP 服务写入客户端的 `wuwei` 配置。接入前确认目标机器和当前知识库。远端接入需要客户端的 hostd 在线。

已配置的客户端可点击「检测连接」验证 MCP 握手。若地址或凭证不匹配，请先查看客户端连接状态，再点击「一键修复」。Wuwei 会验证新连接，备份配置并更新该条目。可按机器和应用开启「自动修复」。

桌面版已内置 MCP 服务。使用命令行时，将下方的可执行文件和知识库路径替换为实际绝对路径，再运行对应客户端的命令。macOS 版的可执行文件位于 `Wuwei.app/Contents/MacOS/Wuwei`。

```sh
claude mcp add wuwei -- "/path/to/wuwei" mcp -root "/path/to/notes"
codex mcp add wuwei -- "/path/to/wuwei" mcp -root "/path/to/notes"
```

也可以手动配置 stdio MCP。将以下示例中的可执行文件和知识库路径替换为实际绝对路径。`wuwei mcp` 同样接受 `-data`、`-model` 和 `-auto-vectors`。

**Codex** 使用 `~/.codex/config.toml`。

```toml
[mcp_servers.wuwei]
command = "/path/to/wuwei"
args = ["mcp", "-root", "/path/to/notes"]
```

**Claude Code** 使用 `~/.claude.json` 或项目的 `.mcp.json`，**Cursor** 使用 `~/.cursor/mcp.json` 或项目的 `.cursor/mcp.json`。其他支持 `mcpServers` 的客户端也可使用以下 JSON。若文件中已有 `mcpServers`，只需合并其中的 `wuwei` 条目。

```json
{
  "mcpServers": {
    "wuwei": {
      "command": "/path/to/wuwei",
      "args": ["mcp", "-root", "/path/to/notes"]
    }
  }
}
```

接入全库服务后，在客户端新开会话，让 AI 先调用 `describe_schema` 读取知识库规则，再调用 `query_vault`（`{"mode":"graph_only","limit":5}`）列出笔记标题和路径。

| 工具 | 用途 |
| --- | --- |
| `describe_schema` | 首次查询或写入前传入 `{}`，获取当前规则、Frontmatter 示例、目录和共享视图。可用 `entity` 或 `relations` 单独查看规则。 |
| `query_vault` | 使用与 `POST /api/query` 相同的字段查询。可按名称运行视图，示例见[按项目查询共享视图](#按项目查询共享视图)。 |
| `read_note` | 按路径读取已索引的笔记和全文 `content_hash`。可选传 `section`、`fragment`（标题文本、slug 或 `父标题 > 子标题` 路径）或 1-based `from_line`/`to_line` 按需读取长文档局部窗口（返回 `truncated`、`total_lines`、`from_line`、`to_line`、`heading_path`）。 |
| `inspect_graph` | 按 `center` 和可选的 `hops`、`limit` 与边过滤字段读取局部图。 |
| `lint_vault` | 使用 `wuwei lint` 的规则检查磁盘文件或预检内存草稿。 |
| `scaffold_note` | 按 Schema 校验并创建笔记，生成实体字段和受保护区块。 |
| `create_related_note` | 校验源笔记的哈希，创建新笔记并按指定方向写入关联。 |
| `create_note` | 使用与 `POST /api/note/create` 相同的字段创建笔记。 |
| `edit_note` | 使用与 `POST /api/note` 相同的字段编辑笔记。 |
| `batch_edit` | 在 `operations` 中组合 `create` 和 `edit`。每个路径只能出现一次，编辑需要 `expected_hash`。严格模式先校验整组草稿。 |
| `move_note` | 用 `expected_hash` 校验后重命名或移动笔记，并自动更新全库的双链、关系属性与相对 Markdown 链接。 |
| `archive_note` | 使用与 `POST /api/note/archive` 相同的字段归档笔记，不改写指向它的链接。 |
| `pack_context` | 使用与 `POST /api/context` 相同的字段打包上下文。 |
| `diagnose_vault` | 报告缺失、歧义、无效或越界链接，以及标题锚点异常、层级环路、无环关系中的环路、孤立笔记和指向已替代笔记的链接。每组含有 `total`，最多返回 `limit` 项。`limit` 默认为 100，可取 1–1,000。 |

`scaffold_note` 接受 `path`，以及可选的 `entity`、`title`、`parent` 和字符串值的 `properties`。它复用 `wuwei new` 的脚手架，创建成功后返回 `path`、`content_hash` 和 `updated`。若新笔记校验失败，会在写入前返回结构化的 `issues`。

先用 `read_note` 获取源笔记的 `content_hash`，将它作为 `expected_hash` 传给 `create_related_note`。例如，传入 `{"source":"Plan.md","expected_hash":"<content_hash>","path":"Summary.md","relation":"links_to","reverse":true,"body":"摘要正文"}`，会在新笔记末尾写入指向源笔记的双链。设为 `reverse: false` 则在源笔记末尾追加指向新笔记的链接。也可以指定已声明的关系名，以及可选的 `entity` 和字符串值的 `properties`。源笔记已更改时，先重新读取并检查内容再重试。

调用 `lint_vault` 时，传 `{}` 可检查整个库，只传 `path` 则返回归属于该文件的诊断。再传入完整的 `content`，即可在调用 `create_note` 或 `edit_note` 前预检新建或替换草稿。草稿可能影响其他笔记的链接，因此预检返回全库诊断。每条诊断包含 `path`、`line`、`code`、`message` 和 `warning`。lint 直接读取磁盘文件，索引失败后仍可调用。MCP 初始化会附上简短的 Schema 摘要。首次读写或查询前可用 `describe_schema` 获取完整契约。启用 `lint.enforce: true` 时，`create_note`、`edit_note` 和 `archive_note` 在写盘前校验，失败时返回结构化的 `issues`。相同的 HTTP 写入会返回 422。

严格模式会在内存中模拟归档，校验移动后的全库，并拦截会使原本已解析的笔记链接失效或指向其他文件的移动，包括 Markdown 链接和嵌入。归档不会自动改写引用。可先将路径引用改为移动后仍能唯一解析的文件名链接，再尝试归档。

如果外部修改未通过 lint，MCP `read_note` 可读取上次已索引的笔记，并用 `index_warning` 标明当前问题。用 `lint_vault` 检查磁盘版本，`edit_note` 仍会校验磁盘哈希和修复后的全库。全文编辑冲突时，先核对 `current_content` 和 `content_hash`，再合并修改。首次建索引就失败且没有可用快照时，需要先修复磁盘文件。

用 `lint_vault` 的 `drafts` 一次预检多篇笔记。键是库内相对路径，值是完整 Markdown。设 `incremental: true` 后只返回修改文件的问题及新引入的跨文件问题。诊断可包含 `field`、`actual`、`expected`、`rule_source` 和 `suggestions`。订阅 `wuwei://diagnostics` 或 `wuwei://diagnostics/Plan.md`，收到更新通知后重新读取资源。

严格模式下，如果无关的外部修改仍有错误，Wuwei 会将已校验的写入与上次通过的快照合并，再校验整个候选快照。只有规则版本一致且校验通过才发布这些写入，`read_note` 仍会带上 `index_warning`。批量写入失败时，Wuwei 会尝试回滚。若某个文件已被外部保存或替换，Wuwei 会保留该文件，并在有备份时报告备份路径。

WS 在线表示 hostd 已连接服务端。要验证所选应用，在「设置 → Agent → MCP」选择机器和应用，点击「检测连接」。网页和加载网页的桌面窗口会先核对 Wuwei 地址和凭证，匹配后才向该机器的回环端口发起 MCP 握手。检测不写入配置，不调用工具，跳过自定义地址和 stdio 命令。

本地桌面版还提供配置管理。「接入配置一致」表示客户端保存的地址和凭证与当前桌面版一致。点击「检测连接」可用客户端配置验证 MCP 握手，不调用工具。如果地址或凭证不匹配，点击「一键修复」会先备份，再更新该客户端的 Wuwei 地址和凭证并验证连接。验证成功后重新打开客户端会话。已停用的服务、自定义地址和 stdio 配置不会自动改写。

远端客户端可以单独开启「自动修复」。桌面版会在 hostd 连接服务端时检查该客户端，打开 MCP 设置发现不匹配时也会检查。只有新地址和凭证通过握手后，才备份并更新已有配置，随后用保存的配置再次验证。

桌面版的动态 HTTP MCP 会话在切库后可继续读取和订阅当前库。写入前需要重新连接并调用 `describe_schema`，切回原库也一样。设置中复制的全库配置会授予全库访问权限，请勿将它用于需要隔离的终端。

#### 设置 → MCP

在「全部支持的智能体」下选择工作组访问范围。默认提供卡片信息与正文。「仅卡片信息」会从服务端移除 `read_note`，保留 `inspect_workspace` 和工作组资源。「关闭」会停止提供工作组凭据和提示上下文。该设置仅针对工作组，独立工作流不会获得工作组凭据。

外部服务支持 Codex、Claude Code 和 Antigravity。选择「仅使用所选」后勾选服务，留空会排除所有用户配置中的服务。在 Codex 下还可按服务输入工具名，用逗号分隔。已有的工具限制仍然有效。列表读取本机用户配置中的服务名，不启动服务。远端按执行机器的同名配置匹配。Claude Code 和 Antigravity 将选中的服务定义放入临时配置，进程退出后清理。请只选可信的服务。

#### 设置 → Agent → Skill

在「机器与终端」点设备旁的 Skill，也可从手机顶部的在线数量进入。选择目标设备和 Codex 或 Claude Code。「已安装」显示用户目录中的 Skill。短标识来自整个目录的文件内容。「检查版本」读取入口声明的版本和配置问题，点击名称可预览 `SKILL.md`。点击 `wuwei-skill` 旁的「安装」可安装内置指南。

在「对比与同步」选择来源设备。点击两端同名的 Skill 可对比入口正文和变化的文件名。选中一个或多个项目，核对确认窗口中的来源、目标和版本，再点「同步」。两台客户端之间的文件由服务端中转，无需安装到服务端。批量任务逐项执行，遇错停止并显示已完成数量。更新、移除和恢复前会备份目标目录。可在「版本历史」中恢复，恢复时原版本会移出历史。

管理范围为用户目录中的 `.codex/skills`、`.agents/skills` 和 `.claude/skills`。同步跳过 `.git`，不复制符号链接、特殊文件或超过 16 MiB 或 2048 个文件的目录。WS 单条消息上限为 4 MiB，含编码后的文件和元数据。只同步可信来源的目录。

#### 设置 → Agent → 加载规则 → Skill

为 Codex 或 Claude Code 选择「仅使用所选」「禁用所选」或「全部禁用」。列表扫描 Codex 用户目录下的 `skills`、用户及项目的 `.agents/skills` 和 Claude 的用户及项目 `.claude/skills` 中的直接子目录。启动时按执行机器和工作目录重新发现。内置、插件及其他目录的 Skill 不在扫描范围内。Claude Code 的「全部禁用」还会关闭斜杠命令。

#### 批量下发和删除配置

在 MCP 或 Skill 页面选择来源，修改或选用已有配置，点击「下发配置」。每一行对应全局或当前库的一个工作组，每一列对应默认配置或单个智能体。「全选工作组」仅选中该列的工作组，不勾选全局。下发会复制本页明确设置的选项，已有的同类选项会被覆盖。工作组访问权限只写入默认列，工具白名单只可下发到 Codex。未保存的修改也可下发。只有勾选「同时保存来源配置」才会同时保存来源的修改。

下发生成独立副本。展开「已配置的目标」并选择一项，点击「删除配置」并确认即可移除本页的覆盖。删除后按上级配置或默认行为启动，不会删除服务定义、Skill 文件或其他目标的覆盖。两页分别保存和删除。

优先级从低到高为全局、全局指定智能体、当前工作组、工作组指定智能体。工作流节点可分别覆盖对应智能体的全局设置，按本机库路径、工作流 ID、节点 ID 和智能体匹配，不写入 YAML。更改后请新开终端。自定义 Codex 筛选需要 Python 3.11 或更高版本。设置只控制 Wuwei 启动器和工作组接口，无法限制文件系统、其他 CLI、插件或项目额外加载的工具。

#### 工作组终端的上下文与 PDF 导航

桌面工作组 MCP 在有正文权限时支持本组已加载、未最小化的 PDF。将卡片的完整相对路径传入 `path`。

- `read_pdf_chapter` 读取当前小节或指定的 `chapter`，每次最多五页，使用返回的 `next_page` 作为 `from_page` 续读。无目录时读取当前页，需要 PDF 有文本层。
- `navigate_pdf` 会改变阅读位置。从 `page`、`chapter` 和 `query` 中指定一项，可跳到页码、唯一匹配的标题或首次出现的文字。点击卡片工具栏的后退可返回。

在工作组新开的 Herdr Shell 中运行 `codex`、`claude` 或 `agy` 即可接入 `wuwei_workspace`，无需把设置中的全库 MCP 配置复制给它们。首次使用仍需完成各 CLI 自己的登录和信任确认。启动器需要执行端安装 Python 3.8 或更新版本，Windows 使用 `python.exe`，macOS 和 Linux 使用 `python3`。

- Codex 通过进程级配置读取 `WUWEI_MCP_URL` 和 `WUWEI_MCP_TOKEN`，并停用用户配置中名为 `wuwei`、`theforest` 或指向本机全库服务的条目。不要另外配置使用其他名字的全库工具，也不要占用 `wuwei_workspace` 这个名称。
- Claude Code 在本次会话使用专属 MCP 配置，默认不加载其他常规 MCP 配置。Antigravity CLI 使用独立进程、临时主目录及 stdio 桥接，沿用已有的 Antigravity 应用目录。它看不到通常主目录下的其他全局配置。
- 新终端的 PATH 优先使用 Wuwei 启动器。全局 PATH、Shell 初始化文件和项目配置都不会改动。请使用普通命令名，绝对路径、别名或自行重设 PATH 可能绕过启动器。工作组令牌不会写进启动参数或 MCP 文件。
- 远端终端通过本机的 hostd 访问工作组 MCP。请求和订阅通知复用同一条 WebSocket 连接。工作组凭证与终端所在的机器和工作组绑定。

- 每轮先调用 `inspect_workspace`。它返回创建终端时绑定的工作组 ID、名称、当前笔记、卡片、内容哈希、本组终端和版本。PDF 卡片的 `pdf_page` 表示当前页码，从 1 开始。切换前台工作组不会改变绑定。
- 订阅 `wuwei://workspace`。收到更新后重新读取资源，比较 `version` 和各卡片的 `content_hash`，按需用 `read_note` 读取发生变更的正文。未订阅的客户端需主动刷新。正文以最近成功保存并完成索引的版本为准。索引失败时暂停读取。
- 置顶或最小化仍算打开。卡片关闭后立即从下一次同步的允许列表中移除。若两个组都打开同一笔记，两个组都可以读取其共享正文。终端不能通过该接口遍历反向链接、全库查询或写入。
- 普通 PowerShell 可用 `Invoke-RestMethod -Uri $env:WUWEI_CONTEXT_URL -Headers @{Authorization="Bearer $env:WUWEI_MCP_TOKEN"}` 读取当前快照。界面每 30 秒刷新一次有效期，超过两分钟未收到同步时暂停提供上下文。
- 删除工作组、取消关联、结束终端、切库或退出应用都会使原绑定失效。旧终端或外部接入的进程不会自动换凭据，请在目标工作组新开终端。此机制限制 Wuwei 发放的上下文权限，无法撤回已读信息，也不限制操作系统文件权限、手动配置的其他工具或独立的全库工作流。

## 索引运行与开发

- Linux 和 macOS 通过 fsnotify 监听库，Windows 通过 `ReadDirectoryChangesW` 递归监听。各平台都会合并事件，普通编辑按路径和内容哈希核对，目录结构变化和事件溢出触发全量核对。Linux 和 macOS 可使用 `SIGTERM` 正常关闭。
- 笔记、链接、分块和向量共用带格式版本的 SQLite 缓存。Wuwei 使用 WAL、一个写连接和最多四个读连接，每个连接的页缓存目标约为 4 MiB。启动时从 SQLite 加载有序路径、图边、标签和类型化属性到内存。扫描成功提交后才会发布更新。缓存格式更新后会从 Markdown 重建索引。如需保留向量，运行中可使用 SQLite 的在线备份接口，也可在服务正常关闭并写回 WAL 后复制缓存。
- 数据库基线见 [001_base.sql](../internal/dbsql/sql/migrations/001_base.sql)。SQLite 查询和对应的 Go 字段映射在 [internal/dbsql](../internal/dbsql) 中一同维护。关键词索引由 [graph.go](../internal/index/graph.go) 在内存中构建，[query.go](../internal/index/query.go) 负责核对命中和排序。交叉构建时使用 `CGO_ENABLED=0` 并设置目标 `GOOS` 和 `GOARCH`。
- 每个已打开的库有 4,096 个缓存槽位，供符合条件的关键词和图查询使用。复用结果时会核对查询条件、上限和索引版本。Wuwei 最多缓存 64 个查询向量，每次语义检索都会对当前分块重新排名。[实时 grep](../internal/index/grep.go) 复用文件内容前会检查大小、修改时间和元数据变更时间。无法取得变更时间时会重读文件。
- 用 `go test ./...` 运行后端测试。已安装本机模型时，设置 `WUWEI_TEST_BGE_DIR` 后运行 `go test -count=1 ./internal/semantic` 可验证真实推理。
- 用 `go test ./internal/index -run '^$' -bench '^BenchmarkQuery$' -benchmem -benchtime=600ms -count=3` 运行[检索基准](../internal/index/benchmark_test.go)。基准生成一万篇笔记，计时范围为建索引后的 `Store.Query`。两项 `Repeated` 包含缓存命中，`Unique` 轮换标识符，`Scoped` 同时切换短语和目录。耗时不含网络传输和模型推理。
- 用 `go test ./internal/index -run '^$' -bench '^BenchmarkEditAndQuery$' -benchtime=11x -benchmem` 测量五万篇笔记中单篇正文改动后的表现。基准分别报告增量同步、首次关键词查询和首次实时 grep 的平均耗时，单位为微秒。
