package wuwei

import (
	"encoding/json"
	"strings"
	"testing"

	"wuwei.local/app/internal/personal"
)

func TestPersonalReadCommands(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	root := t.TempDir()
	call("init", map[string]any{"dir": root, "bind": true}, 200, nil)
	writeLibraryFile(t, root, "memory/facts/pref.md", "# Preferences\nBrevity matters")
	var prompts []chatPrompt
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		prompts = append(prompts, p)
		return `{"reply":"OK","draft":{"skill_id":"wuwei-skill","title":"unwanted","content":"Do not save"}}`
	})
	for i, tc := range []struct {
		message, check  string
		notes, memories int
	}{
		{"/TASKS", "open_tasks", 4, 0},
		{"/search Roadmap", "keyword", 1, 0},
		{"/recall Brevity", "confirmed_memories", 0, 1},
	} {
		var got chatResult
		awaitChat(t, call, map[string]string{"message": tc.message}, &got)
		if len(prompts) != i+1 || got.Assistant.LookupStatus != "found" || len(got.Assistant.Sources) != tc.notes+tc.memories {
			t.Fatal(tc.message, got.Assistant)
		}
		e := prompts[i].Evidence
		if e == nil || len(e.Checked) != 1 || e.Checked[0] != tc.check || len(e.Memories) != tc.memories || len(e.Notes) != tc.notes {
			t.Fatal(tc.message, e)
		}
	}
	var disabled chatResult
	awaitChat(t, call, map[string]any{"message": "/search Roadmap", "exclude_context": true}, &disabled)
	if disabled.Assistant.LookupStatus != "disabled" || len(disabled.Assistant.Sources) > 0 {
		t.Fatal(disabled.Assistant)
	}
	if rows, err := personal.ListInbox(root, nil); err != nil || len(rows) > 0 {
		t.Fatal(err, rows)
	}
}

func TestPersonalTopicBoundary(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	var empty chatResult
	call("topic", struct{}{}, 200, &empty)
	if len(empty.Messages) != 0 {
		t.Fatal(empty)
	}
	model := streamingModel(t, h)
	call("chat", map[string]string{"message": "old private question"}, 202, nil)
	first := nextChatStream(t, model)
	call("topic", struct{}{}, 409, nil)
	first.send(t, `{"reply":"old answer"}`, "stop")
	waitChatIdle(t, call)
	for range 2 {
		var snap chatResult
		call("topic", struct{}{}, 200, &snap)
		if len(snap.Messages) != 3 || snap.Messages[2].Status != "topic" || snap.Messages[0].Content != "old private question" {
			t.Fatal(snap)
		}
	}
	rows, err := personal.LoadChat(h.personalChatDir(h.activeRoot()), 0)
	if err != nil || len(recentChat(rows)) != 0 {
		t.Fatal(rows, err)
	}
	call("chat", map[string]string{"message": "new topic"}, 202, nil)
	second := nextChatStream(t, model)
	if strings.Contains(second.prompt, "old private question") || strings.Contains(second.prompt, "old answer") || !strings.Contains(second.prompt, `"history":[]`) {
		t.Fatal("old conversation crossed the topic boundary")
	}
	second.send(t, `{"reply":"fresh idea"}`, "stop")
	got := waitChatIdle(t, call)
	if recent := recentChat(got.Messages); len(recent) != 2 || recent[1].Content != "fresh idea" {
		t.Fatal(recent)
	}
}
