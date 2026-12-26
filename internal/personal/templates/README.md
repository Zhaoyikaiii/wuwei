# 个人记忆库 · Personal Memory

用 Wuwei 打开本目录。先编辑 `profile/` 中的身份、偏好和目标。每次对话时，助手会把未忽略的资料、近期对话、当前请求和技能目录发送给所选模型，并根据需要提供选中技能的指令。只填写愿意分享的内容。

- 在个人助手的「记忆与设置」中展开「待处理草稿」，预览后选择「存为事实」「存为决定」或「不采纳」。助手会更新 `inbox/` 中的草稿状态，只把采纳的内容写入 `memory/facts/` 或 `memory/decisions/`。审核不会自动提交或推送 Git 改动。
- 提问时，助手可按需把当前知识库的笔记和上述两个目录中的相关记忆摘录发给所选模型。移除输入框上方的笔记或知识库标签可关闭本轮检索。草稿和日记不参与长期记忆检索。
- 在 `journal/` 写日记，在 `skills/` 维护技能。`SKILL.md` 描述任务，`wuwei.yaml` 声明触发方式和运行设置。
- `local/` 和 `private/` 默认不参与同步和个人上下文。不要在库中保存密码或密钥。忽略规则无法清除已提交的历史。

## 在对话中使用技能

把带有名称、简介和具体步骤的 `SKILL.md` 放进 `skills/review/` 后，可以从输入框选择该技能。说「有哪些技能」可以查看目录。输入 `$review 核对这段话的论据` 可在本轮直接使用它，无需声明斜杠命令。通过 `POST /api/personal/chat` 调用时，将 `skill_id` 设为 `review`，在 `message` 中写任务内容。每轮最多指定一项技能或协作模式。

## 添加协作模式

在 `skills/review/SKILL.md` 中写明技能的名称、简介和协作步骤，可参考 `skills/research-partner/`。在对话中直接提出审阅需求，助手会根据技能描述自动选择。若要通过 API 指定「文稿审阅」模式，可在同一目录的 `wuwei.yaml` 中添加以下内容。

```yaml
collaboration:
  mode: review
  label: 文稿审阅
  style: 先确认读者，再检查论据和表达。
  preferred_skills: [review, research-partner]
  starters: [检查这段文字的论据, 帮我精简这篇草稿]
```

`mode` 是模式标识。也可以只声明 `triggers: [{type: mode}]`，此时使用技能 ID。相同模式按当前知识库、个人记忆库、用户目录、内置技能的顺序优先选用。选定模式后，助手会收到该技能的完整指令，也可以按需选择其他技能。在 `POST /api/personal/chat` 的请求体中传入 `"mode": "review"` 仅指定本轮模式。省略该字段或传入 `"auto"` 即可自动选择。

## 首次推送到 GitHub 私有仓库

在 GitHub 创建空仓库并确认可见性为 **Private**。在本目录打开终端。如果还没有 `.git`，先运行 `git init`。将下面的 OWNER 和 REPO 替换为自己的账号和仓库名。

```sh
git add .
git diff --cached --stat
```

确认暂存区没有敏感文件后，执行以下命令。

```sh
git commit -m "Initialize personal memory"
git branch -M main
git remote add origin git@github.com:OWNER/REPO.git
git push -u origin main
```

## 跨设备同步

在另一台设备执行 `git clone git@github.com:OWNER/REPO.git`，将克隆目录绑定为该设备的个人记忆库。每次编辑前先 `git pull --ff-only`，编辑后检查改动并提交，再 `git push`。也可以在设置上游分支后使用 Wuwei 的同步功能。遇到冲突时先手动检查并合并，不要强制推送。
