package wuwei

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"wuwei.local/app/internal/personal"
)

// A skill is a one-turn selection from the active catalog. It need not
// declare a slash command, collaboration mode or Wuwei-specific manifest.
type skillInvocation struct {
	name, input, prose string
	explicit           bool
}

var skillVerb = regexp.MustCompile(`(?s)^(?:(?:请|帮我|请帮我)?(?:使用|用|调用|运行|启用)|(?i:use|run)\s+)\s*(.*)$`)
var quotedSkill = regexp.MustCompile(`(?s)^[「“"《]([^」”"》]+)[」”"》](.*)$`)

func parseSkillInvocation(text string) skillInvocation {
	text = strings.TrimSpace(text)
	head, rest := splitArgument(text)
	if strings.EqualFold(head, "/skill") {
		name, input := splitArgument(rest)
		return skillInvocation{name: name, input: input, explicit: true}
	}
	if len(head) > 1 && strings.HasPrefix(head, "$") {
		name := head[1:]
		// Keep ordinary prices, expressions and addresses in conversational text.
		if rest != "" && strings.IndexFunc(name, unicode.IsLetter) >= 0 && !strings.ContainsAny(name, "/@{}()") {
			return skillInvocation{name: name, input: rest, explicit: true}
		}
		return skillInvocation{}
	}
	match := skillVerb.FindStringSubmatch(text)
	if match == nil {
		return skillInvocation{}
	}
	rest = strings.TrimLeft(match[1], "@$＠＄")
	if q := quotedSkill.FindStringSubmatch(rest); q != nil {
		return skillInvocation{name: q[1], input: skillTask(q[2])}
	}
	return skillInvocation{prose: rest}
}

func skillTask(text string) string {
	text = strings.TrimPrefix(strings.TrimSpace(text), "技能")
	return strings.TrimSpace(strings.TrimLeft(text, " ,，:："))
}

// Match the longest installed name before the task, including names with
// spaces. Chinese requests often omit the space between a name and a verb.
var taskBoundary = regexp.MustCompile(`^(?:[\s,，:：]|技能|帮我|为我|来|对比|比较|总结|整理|分析|提炼|提取|梳理|列出|处理|查看|看看|写一|复盘)`)

func (q *skillInvocation) matchProse(catalog []personal.Skill) {
	for _, skill := range catalog {
		for _, name := range []string{skill.ID, skill.Name, skillLabel(skill)} {
			n := len(name)
			if n <= len(q.name) || n >= len(q.prose) || !strings.EqualFold(q.prose[:n], name) {
				continue
			}
			rest := q.prose[n:]
			if taskBoundary.MatchString(rest) {
				q.name, q.input = q.prose[:n], skillTask(rest)
			}
		}
	}
}

func skillLabel(s personal.Skill) string {
	if s.Collaboration != nil && s.Collaboration.Label != "" {
		return s.Collaboration.Label
	}
	return cmp.Or(s.Name, s.ID)
}

func findChatSkill(catalog []personal.Skill, name string, allowLabel bool) (*personal.Skill, error) {
	for i := range catalog {
		if catalog[i].ID == name {
			return &catalog[i], nil
		}
	}
	var found *personal.Skill
	if allowLabel && name != "" {
		for i, s := range catalog {
			if !strings.EqualFold(name, s.ID) && !strings.EqualFold(name, s.Name) && !strings.EqualFold(name, skillLabel(s)) {
				continue
			}
			if found != nil {
				return nil, errors.New("技能名称有重复，请用技能 ID 指定")
			}
			found = &catalog[i]
		}
	}
	return found, nil
}

// Resolve explicit IDs before enqueuing so callers can correct errors in
// their draft. The worker checks the catalog again after a queued wait.
func resolveChatSkill(req *personalChatRequest, cfg personal.Config, root string) (*personal.Skill, error) {
	if req.AgentID != "" {
		return nil, nil
	}
	req.SkillID = strings.TrimSpace(req.SkillID)
	var invocation skillInvocation
	if req.SkillID == "" {
		if req.Mode != "" {
			return nil, nil
		}
		invocation = parseSkillInvocation(req.Message)
		if invocation.name == "" && invocation.prose == "" && !invocation.explicit {
			return nil, nil
		}
	} else if req.Mode != "" {
		return nil, errors.New("每条消息只能指定一个技能或协作模式")
	}
	catalog, err := discoverPersonal(cfg, root)
	if err != nil {
		return nil, err
	}
	if invocation.prose != "" {
		invocation.matchProse(catalog)
		if invocation.name == "" || invocation.input == "" {
			return nil, nil
		}
	}
	skill, err := findChatSkill(catalog, cmp.Or(req.SkillID, invocation.name), req.SkillID == "")
	if err != nil {
		return nil, err
	}
	if skill == nil {
		if req.SkillID != "" || invocation.explicit {
			return nil, errors.New("未找到该技能，请刷新技能列表")
		}
		return nil, nil
	}
	if req.SkillID == "" {
		if invocation.input == "" {
			return nil, errors.New("请补充要交给技能处理的内容")
		}
		req.Message = invocation.input
		req.SkillID = skill.ID
	}
	return skill, nil
}

// Keep the native workspace and draft views available when invoked from
// their own skills, even on machines without a configured language model.
func chatShortcut(message, skillID string) (chatAction, bool) {
	action, direct := directCommand(message)
	if !direct || skillID == "" {
		return action, direct
	}
	switch action.Kind {
	case "workspaces", "machines", "agents", "progress", "logs":
		return action, skillID == "host-awareness"
	case "drafts":
		return action, skillID == "personal-memory"
	}
	return action, false
}

func (t *personalTurn) listSkills() chatReply {
	catalog, err := discoverPersonal(t.defaults, t.root)
	if err != nil {
		return chatReply{Reply: "技能目录读取失败，请检查技能文件后重试。"}
	}
	return chatReply{skillList: true, Reply: fmt.Sprintf("有 %d 个可用技能。选择一个，或直接说“用「技能名」处理这段内容”。", len(catalog))}
}
