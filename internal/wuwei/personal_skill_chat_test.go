package wuwei

import (
	"encoding/json"
	"strings"
	"testing"

	"wuwei.local/app/internal/personal"
)

func TestChatInvokeSkillWithoutCommand(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	const skillBody = "---\nname: outline\ndescription: Prepare sections\n---\nOnly the selected outline instructions."
	writeChatSkill(t, h.activeRoot(), ".agents/skills/outline", skillBody)
	writeChatSkill(t, h.activeRoot(), ".wuwei/skills/other", "---\nname: other\n---\nSecret body of the other skill.")
	var prompts []chatPrompt
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		prompts = append(prompts, p)
		if strings.Contains(text, "Secret body of the other skill.") {
			t.Error("unrelated skill instructions disclosed")
		}
		return `{"reply":"Result"}`
	})
	for _, req := range []map[string]string{
		{"skill_id": "outline", "message": "Plan"},
		{"message": "$outline Plan"},
		{"message": "/skill outline Plan"},
		{"message": "请用 outline 技能：Plan"},
		{"message": "使用「outline」Plan"},
		{"message": "请帮我用outline技能：Plan"},
		{"message": "use Outline Plan"},
		{"message": "用 outline\nPlan"},
	} {
		n := len(prompts)
		var result chatResult
		awaitChat(t, call, req, &result)
		if result.Assistant.Content != "Result" || result.User.SkillID != "outline" || result.User.SkillName != "outline" || result.User.Content != "Plan" || len(result.Assistant.TriggeredSkills) != 1 || result.Assistant.TriggeredSkills[0].Source != "vault" {
			t.Fatal(result.User, result.Assistant)
		}
		if len(prompts) != n+1 {
			t.Fatalf("expected one pinned execution, got %d", len(prompts)-n)
		}
		p := prompts[n]
		if p.SkillID != "outline" || p.Message != "Plan" || p.Instructions["outline"] != skillBody || len(p.Instructions) != 1 {
			t.Fatal("pin did not reach actual skill prompt")
		}
	}
	var next chatResult
	awaitChat(t, call, map[string]string{"message": "ordinary follow-up"}, &next)
	if next.User.SkillID != "" || len(prompts[len(prompts)-1].Instructions) > 0 || len(next.Assistant.TriggeredSkills) > 0 {
		t.Fatal("skill leaked into the next turn")
	}
}

func TestChatSkillListAndUnknownSkillDoNotUseModel(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	for _, q := range []string{"有哪些技能？", "/skills"} {
		got := askPersonal(t, call, q)
		if !got.SkillList || !strings.Contains(got.Content, "可用技能") {
			t.Fatal(got)
		}
	}
	writeChatSkill(t, h.activeRoot(), ".wuwei/skills/private", "---\nname: private\n---\nHidden instructions")
	call("config", map[string]any{"ignored_paths": []string{".wuwei/skills/private"}}, 200, nil)
	for _, req := range []map[string]string{
		{"message": "Plan", "skill_id": "private"},
		{"message": "$missing Plan"},
		{"message": "Plan", "skill_id": "no-such-skill"},
		{"message": "Plan", "skill_id": "../secrets"},
		{"message": "Plan", "skill_id": "host-awareness", "mode": "research"},
	} {
		call("chat", req, 400, nil)
	}
	if len(waitChatIdle(t, call).Messages) != 4 {
		t.Fatal("failed validation was added to history")
	}
}

func TestChatSkillPicksResolvedLayerAndKeepsSelection(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		if p.Collaboration == nil || p.Collaboration.Mode != "custom" || p.SkillID != "outline" || p.Selection != "Passage" || p.Vault.ActiveNote != "Review.md" || p.Message != "/agents" || !strings.Contains(p.Instructions["outline"], "From vault.") {
			t.Error("skill context or selected layer missing")
		}
		return `{"reply":"Outline"}`
	})
	writeChatSkill(t, h.activeRoot(), ".agents/skills/old", "---\nname: outline\n---\nOld instructions.")
	writeChatSkill(t, h.activeRoot(), ".wuwei/skills/outline", "---\nname: outline\n---\nFrom vault.")
	writeLibraryFile(t, h.activeRoot(), ".wuwei/skills/outline/wuwei.yaml", "collaboration:\n  mode: custom\n  label: 结构整理\n")
	var result chatResult
	awaitChat(t, call, map[string]string{"message": "用「结构整理」/agents", "active_note": "Review.md", "selection": "Passage"}, &result)
	if result.User.SkillName != "结构整理" || result.Assistant.HostSnapshot || result.Assistant.Content != "Outline" {
		t.Fatal(result)
	}
}

func TestChatSkillNameAmbiguity(t *testing.T) {
	shared := &personal.SkillCollaboration{Label: "检查"}
	catalog := []personal.Skill{{ID: "left", Collaboration: shared}, {ID: "right", Collaboration: shared}}
	if _, err := findChatSkill(catalog, "检查", true); err == nil {
		t.Fatal("ambiguous label must not select a random skill")
	}
	if s, err := findChatSkill(catalog, "left", false); err != nil || s == nil || s.ID != "left" {
		t.Fatal(s, err)
	}
	for _, text := range []string{"价格是 $5", "$100 per day", "邮件名称 user@test.com", "/pause foo", "文字里有 $left 但不执行"} {
		if q := parseSkillInvocation(text); q.name != "" || q.explicit {
			t.Fatal(text, q)
		}
	}
}

func TestChatSkillConversationalNames(t *testing.T) {
	catalog := []personal.Skill{
		{ID: "reading", Name: "Reading Notes", Collaboration: &personal.SkillCollaboration{Label: "研读与整理"}},
		{ID: "short", Name: "研读"},
		{ID: "analyze", Name: "研读整理"},
	}
	for _, tc := range []struct{ sentence, name, task string }{
		{"用研读与整理帮我对比两段话", "研读与整理", "帮我对比两段话"},
		{"使用研读与整理总结这一段", "研读与整理", "总结这一段"},
		{"请用研读整理这段文字", "研读", "整理这段文字"},
		{"请用研读整理分析这段文字", "研读整理", "分析这段文字"},
		{"请用「研读与整理」对比第一段\n和第二段", "研读与整理", "对比第一段\n和第二段"},
		{"use Reading Notes: summarize", "Reading Notes", "summarize"},
		{"用研读材料里的时间线", "", ""},
		{"使用工具搜索", "", ""},
	} {
		invocation := parseSkillInvocation(tc.sentence)
		if invocation.prose != "" {
			invocation.matchProse(catalog)
		}
		if invocation.name != tc.name || invocation.input != tc.task {
			t.Errorf("input %q got %+v", tc.sentence, invocation)
		}
	}
}

func TestChatSkillNativeViewsWithoutModel(t *testing.T) {
	h := lookupLibrary(t)
	installMockHost(t)
	call := personalTestAPI(t, h)
	var got chatResult
	awaitChat(t, call, map[string]string{"message": "用工作区查看 Herdr 工作区状态"}, &got)
	if got.User.SkillID != "host-awareness" || !got.Assistant.HostSnapshot || len(got.Assistant.Agents) != 1 {
		t.Fatal(got)
	}
	awaitChat(t, call, map[string]string{"message": "有哪些待处理草稿", "skill_id": "personal-memory"}, &got)
	if got.User.SkillID != "personal-memory" || got.Assistant.HostSnapshot || !strings.Contains(got.Assistant.Content, "记忆") && !strings.Contains(got.Assistant.Content, "草稿") {
		t.Fatal(got)
	}
}
