package wuwei

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"wuwei.local/app/internal/personal"
)

func TestPersonalToolLoopIsBounded(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	count := 0
	chatModel(t, h, func(string) string {
		count++
		return fmt.Sprintf(`{"triggered_skills":["wuwei-skill"],"mcp":[{"name":"query_vault","arguments":{"mode":"keyword","q":"step %d","limit":1}}]}`, count)
	})
	var res chatResult
	awaitChat(t, call, map[string]string{"message": "keep looking"}, &res)
	if count != maxToolSteps+1 || !strings.Contains(res.Assistant.Content, "我没能完成全部步骤") {
		t.Fatalf("calls=%d reply=%q", count, res.Assistant.Content)
	}
}

func TestPersonalToolPathsHonorIgnored(t *testing.T) {
	turn := &personalTurn{root: t.TempDir(), cfg: personal.Config{IgnoredPaths: []string{"private/"}}, lookupAllowed: true}
	for _, args := range []map[string]any{
		{"path": "private/a.md"},
		{"destination": "private/a.md"},
		{"paths": []any{"ok.md", "private/a.md"}},
		{"edits": []any{map[string]any{"path": "ok.md"}, map[string]any{"path": "private/a.md"}}},
	} {
		if !turn.hiddenArg(args) {
			t.Errorf("allowed %v", args)
		}
	}
	if turn.hiddenArg(map[string]any{"path": "ok.md", "edits": []any{map[string]any{"path": "notes/b.md"}}}) {
		t.Error("rejected visible paths")
	}
	got := turn.prune(map[string]any{
		"items": []any{map[string]any{"path": "private/a.md"}, map[string]any{"path": "a.md"}},
		"paths": []any{"private/b.md", "b.md"},
	})
	want := map[string]any{"items": []any{map[string]any{"path": "a.md"}}, "paths": []any{"b.md"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("prune: %v", got)
	}
}

func TestParseChatReplyIgnoresTrailingText(t *testing.T) {
	if r := parseChatReply("{\"reply\":\"Hi\"}\nHope this helps"); r.Reply != "Hi" {
		t.Fatal(r)
	}
}
