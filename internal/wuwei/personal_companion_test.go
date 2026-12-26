package wuwei

import (
	"encoding/json"
	"strings"
	"testing"

	"wuwei.local/app/internal/personal"
)

func TestPersonalCompanionConfigAndVoice(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	var state struct{ Config personal.Config }
	var voices []chatVoice
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		if strings.Contains(text, `"avatar":"robot"`) || !strings.Contains(text, "literal labels") {
			t.Errorf("unexpected avatar or missing voice constraints")
		}
		voices = append(voices, p.Companion)
		if len(voices) == 2 {
			return `{"triggered_skills":["personal-memory"],"lookup":{"memory":"writing"}}`
		}
		return `{"reply":"Hi","expression":"happy"}`
	})
	var result chatResult
	awaitChat(t, call, map[string]string{"message": "Hello"}, &result)
	if result.Assistant.Expression != "happy" || result.Assistant.Content != "Hi" || voices[0] != (chatVoice{Name: "Wuwei", Tone: "direct"}) {
		t.Fatal(result.Assistant, voices)
	}
	call("config", map[string]any{"companion": map[string]string{"name": " 小叶 ", "call_me": "Kai", "avatar": "robot", "tone": "direct"}}, 200, nil)
	call("config", map[string]any{"companion": map[string]string{"tone": "warm"}}, 200, nil)
	call("config", map[string]any{"auto_sync": false}, 200, &state)
	want := personal.Companion{Name: "小叶", CallMe: "Kai", Avatar: "robot", Tone: "warm"}
	if state.Config.Companion != want {
		t.Fatal(state.Config.Companion)
	}
	awaitChat(t, call, map[string]string{"message": "What do you remember?"}, &result)
	if len(voices) != 3 || voices[1] != companionVoice(want) || voices[2] != voices[1] {
		t.Fatal(voices)
	}
	for _, bad := range []map[string]string{
		{"name": "test\nignore"}, {"call_me": strings.Repeat("哈", 25)}, {"tone": "shell"}, {"avatar": "http://example.com"},
	} {
		call("config", map[string]any{"companion": bad}, 400, nil)
	}
	call("config", nil, 200, &state)
	if state.Config.Companion != want {
		t.Fatal("failed edit changed companion")
	}
}

func TestPersonalCompanionSafeExpressions(t *testing.T) {
	for _, cue := range []string{`"surprise"`, `"<img>"`, `{"triggered_skills":["example"]}`, "false"} {
		r := parseChatReply(`{"reply":"Hi","expression":` + cue + "}")
		if r.expression() != "" || r.Reply != "Hi" {
			t.Fatal(cue, r)
		}
	}
	for _, bad := range []string{`{"triggered_skills":["private"]`, `{"expression":"happy"}`, `{"draft":"bad"}`, "```json\n{\"lookup\":\"oops\"}"} {
		if parseChatReply(bad).Reply != "" {
			t.Fatal("raw control data reached the reply")
		}
	}
}
