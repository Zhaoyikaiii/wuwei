---
name: skill-creator
description: 根据用户描述起草一项可复用的个人技能。
---

# 创建个人技能

明确技能的用途、输入、输出和隐私边界。给出建议的目录名，分别用代码块写出包含 name 和 description 的 SKILL.md 和声明 triggers、runtime 的 wuwei.yaml。默认使用 preview。不要执行命令或写文件，留待用户审核。

先请用户提供一次实际任务，再用这个例子模拟技能的输入和预期结果。根据反馈修改草稿。如果用户想把技能作为协作模式，在 wuwei.yaml 的 collaboration 下声明 mode（唯一标识，保留 auto）、label、style、preferred_skills 和两三个 starters。将具体的协作步骤写在 SKILL.md 中。
