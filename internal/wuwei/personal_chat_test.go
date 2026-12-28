package wuwei

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"wuwei.local/app/internal/acp"

	"wuwei.local/app/internal/personal"
)

type chatResult struct {
	State     string                 `json:"state"`
	User      personal.ChatMessage   `json:"user_message"`
	Assistant personal.ChatMessage   `json:"assistant_message"`
	Messages  []personal.ChatMessage `json:"messages"`
}

type personalCall func(string, any, int, any) string

func waitChatIdle(t *testing.T, call personalCall) chatResult {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var result chatResult
		call("chat", nil, 200, &result)
		if result.State == "idle" {
			return result
		}
		if time.Now().After(deadline) {
			t.Fatalf("still working: %+v", result)
		}
		time.Sleep(time.Millisecond)
	}
}

func awaitChat(t *testing.T, call personalCall, body any, out *chatResult) {
	t.Helper()
	var ack personalAccepted
	call("chat", body, http.StatusAccepted, &ack)
	result := waitChatIdle(t, call)
	if len(result.Messages) < 2 {
		t.Fatalf("missing turn: %+v", result)
	}
	result.User = result.Messages[len(result.Messages)-2]
	result.Assistant = result.Messages[len(result.Messages)-1]
	if result.User.ID != ack.User.ID || result.Assistant.TurnID != ack.User.ID {
		t.Fatalf("wrong turn: %+v", result)
	}
	if out != nil {
		*out = result
	}
}

func chatModel(t *testing.T, h *libraryHost, reply func(string) string) {
	t.Helper()
	h.botFactory = func(string, personal.Engine) (personalRunner, error) {
		return func(_ context.Context, prompt string, _ func(string)) (string, error) { return reply(prompt), nil }, nil
	}
}

func writeChatSkill(t *testing.T, root, dir, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
		t.Fatal(err)
	}
	writeLibraryFile(t, root, dir+"/SKILL.md", content)
}

func TestPersonalChatAutomaticSkills(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	writeLibraryFile(t, memory, "profile/preferences.md", "profile preference")
	writeChatSkill(t, h.activeRoot(), ".wuwei/skills/organize", "---\nname: organize\ndescription: organize notes\n---\nVault instructions")
	home, _ := os.UserHomeDir()
	writeChatSkill(t, home, ".agents/skills/unused", "---\nname: unused\ndescription: not needed\n---\nUnselected instructions")
	var prompts []string
	chatModel(t, h, func(prompt string) string {
		prompts = append(prompts, prompt)
		switch len(prompts) {
		case 1:
			return `{"triggered_skills":[{"id":"personal-memory","reason":"preference"},{"id":"organize"},{"id":"organize"},{"id":"bogus"}]}`
		case 2:
			return "```json\n" + `{"reply":"**Ready** for review","triggered_skills":[{"id":"organize","name":"fake","source":"fake","draft_path":"outside","reason":"tidy notes"}],"draft":{"skill_id":"personal-memory","title":"Writing style","content":"Lead with conclusions."}}` + "\n```"
		default:
			return `{"reply":"You're welcome.","triggered_skills":[]}`
		}
	})
	var result chatResult
	awaitChat(t, call, map[string]any{"message": "记住我的偏好并整理笔记", "active_note": "plan.md", "group_id": "group", "selection": "CONCLUSION"}, &result)
	if len(prompts) != 2 || strings.Contains(prompts[0], "Vault instructions") || !strings.Contains(prompts[1], "Vault instructions") ||
		!strings.Contains(prompts[1], "# 记住这件事") {
		t.Fatalf("unexpected routing: %v", prompts)
	}
	for _, prompt := range prompts {
		for _, want := range []string{"profile preference", "group", "plan.md", "CONCLUSION", "记住我的偏好", "skill_catalog", "organize notes", "/remember", "unused", "wuwei-skill"} {
			if !strings.Contains(prompt, want) {
				t.Fatalf("missing %q: %s", want, prompt)
			}
		}
		for _, secret := range []string{memory, h.activeRoot(), "Unselected instructions", "fake-key", ".wuwei/skills/"} {
			if strings.Contains(prompt, secret) {
				t.Fatalf("unexpected %q in prompt", secret)
			}
		}
	}
	if result.User.Role != "user" || result.User.ActiveNote != "plan.md" || result.Assistant.Role != "assistant" ||
		result.Assistant.BotEngine == nil || result.Assistant.Content != "**Ready** for review" ||
		!reflect.DeepEqual(result.Messages, []personal.ChatMessage{result.User, result.Assistant}) {
		t.Fatalf("turn: %+v", result)
	}
	for _, m := range result.Messages {
		if _, err := time.Parse(time.RFC3339, m.Time); err != nil || m.ID == "" || result.User.ID == result.Assistant.ID {
			t.Fatalf("identity and time: %+v %v", m, err)
		}
	}
	skills := result.Assistant.TriggeredSkills
	if len(skills) != 2 || skills[0].Source != "personal" || skills[0].Reason != "preference" || !strings.HasPrefix(skills[0].DraftPath, "inbox/") ||
		skills[1] != (personal.TriggeredSkill{ID: "organize", Name: "organize", Source: "vault", Reason: "tidy notes"}) {
		t.Fatalf("skills: %+v", skills)
	}
	draft, err := os.ReadFile(filepath.Join(memory, skills[0].DraftPath))
	if err != nil || !strings.Contains(string(draft), "title: Writing style") || !strings.Contains(string(draft), "status: pending") || !strings.Contains(string(draft), "Lead with conclusions.") {
		t.Fatalf("draft: %s %v", draft, err)
	}
	var history chatResult
	raw := call("chat", nil, 200, &history)
	if !reflect.DeepEqual(result.Messages, history.Messages) || strings.Contains(raw, "CONCLUSION") || strings.Contains(raw, "Vault instructions") {
		t.Fatalf("history: %s", raw)
	}
	var followup chatResult
	awaitChat(t, call, map[string]any{"message": "Thanks", "exclude_context": true}, &followup)
	if len(prompts) != 3 || !strings.Contains(prompts[2], "Ready") || !strings.Contains(prompts[2], "记住我的偏好") || strings.Contains(prompts[2], "plan.md") || strings.Contains(prompts[2], "CONCLUSION") ||
		len(followup.Messages) != 4 || len(followup.Assistant.TriggeredSkills) != 0 {
		t.Fatalf("follow-up: %+v, prompt: %s", followup, prompts[len(prompts)-1])
	}
}

func TestPersonalChatCollaboration(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	const content = "---\nname: critique\ndescription: local review\n---\nCompare the claims with the evidence."
	writeChatSkill(t, h.activeRoot(), ".wuwei/skills/critique", content)
	writeLibraryFile(t, h.activeRoot(), ".wuwei/skills/critique/wuwei.yaml", `collaboration:
  mode: research
  label: Review
  style: Question assumptions
  preferred_skills: [critique, daily-briefing]
  starters: [Start a review]`)
	var catalog struct{ Skills []personal.Skill }
	raw := call("skills", nil, 200, &catalog)
	s := personal.CollaborationSkill(catalog.Skills, "research")
	if s == nil || s.ID != "critique" || s.Collaboration.Label != "Review" || strings.Contains(raw, "Compare the claims") {
		t.Fatalf("unexpected mode in public catalog: %+v", s)
	}
	var prompts []chatPrompt
	chatModel(t, h, func(text string) string {
		var p chatPrompt
		if err := json.Unmarshal([]byte(text[strings.LastIndex(text, "\n")+1:]), &p); err != nil {
			t.Error(err)
		}
		prompts = append(prompts, p)
		if len(prompts) == 1 {
			return `{"triggered_skills":["critique","personal-memory","missing"]}`
		}
		return `{"reply":"Reviewed."}`
	})
	var res chatResult
	awaitChat(t, call, map[string]any{"message": "Compare these", "mode": "research"}, &res)
	if len(prompts) != 2 || len(prompts[0].Instructions) != 1 || len(prompts[1].Instructions) != 2 ||
		!strings.Contains(prompts[1].Instructions["personal-memory"], "# 记住这件事") {
		t.Fatalf("expected one additional non-preferred skill: %+v", prompts)
	}
	want := &chatCollaboration{Mode: "research", SkillID: "critique", Style: "Question assumptions", PreferredSkills: []string{"critique", "daily-briefing"}}
	for _, p := range prompts {
		if !reflect.DeepEqual(p.Collaboration, want) || p.Instructions["critique"] != content || len(p.Catalog) != len(catalog.Skills) {
			t.Fatalf("missing collaboration or catalog: %+v", p)
		}
	}
	skills := res.Assistant.TriggeredSkills
	if res.User.Mode != "research" || res.Assistant.Mode != "research" || len(skills) != 2 || skills[0].ID != "critique" || skills[0].Source != "vault" || skills[1].ID != "personal-memory" {
		t.Fatalf("turn metadata: %+v", res)
	}
	var history chatResult
	raw = call("chat", nil, 200, &history)
	if !reflect.DeepEqual(history.Messages, []personal.ChatMessage{res.User, res.Assistant}) || strings.Contains(raw, "Compare the claims") || strings.Contains(raw, "preferred_skills") {
		t.Fatalf("history: %s", raw)
	}
	var next chatResult
	awaitChat(t, call, map[string]any{"message": "Thanks", "mode": "auto"}, &next)
	if len(prompts) != 3 || prompts[2].Collaboration != nil || len(prompts[2].Instructions) > 0 || next.User.Mode != "" || next.Assistant.Mode != "" {
		t.Fatalf("mode leaked into auto: %+v", next)
	}
}

func TestPersonalChatModeWithSlashAndDraft(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	call("init", map[string]any{"dir": t.TempDir(), "bind": true}, 200, nil)
	var prompts []string
	chatModel(t, h, func(prompt string) string {
		prompts = append(prompts, prompt)
		return `{"reply":"Preview","draft":{"skill_id":"personal-memory","content":"A decision."}}`
	})
	for _, invalid := range []string{"missing", "daily-briefing"} {
		call("chat", map[string]any{"message": "Hello", "mode": invalid}, 400, nil)
	}
	var res chatResult
	awaitChat(t, call, map[string]any{"message": "/briefing today", "mode": "personal-memory"}, &res)
	if len(prompts) != 1 || !strings.Contains(prompts[0], "# 记住这件事") || !strings.Contains(prompts[0], "# 每日简报") ||
		!strings.Contains(prompts[0], `"preferred_skills":["personal-memory","daily-briefing"]`) {
		t.Fatalf("expected the mode and slash skill in one call: %v", prompts)
	}
	skills := res.Assistant.TriggeredSkills
	if res.User.Mode != "memory" || res.Assistant.Mode != "memory" || len(skills) != 2 || skills[0].DraftPath == "" || skills[1].ID != "daily-briefing" {
		t.Fatalf("mode by skill ID: %+v", res)
	}
}

func TestPersonalChatTriggerModeRespectsIgnoredPaths(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	writeChatSkill(t, memory, "skills/coach", "Ask one question at a time.")
	writeLibraryFile(t, memory, "skills/coach/wuwei.yaml", "triggers: [{type: mode}]")
	var prompts []string
	chatModel(t, h, func(prompt string) string {
		prompts = append(prompts, prompt)
		return `{"reply":"What is your goal?"}`
	})
	req := map[string]any{"message": "Help me get started", "mode": "coach"}
	var res chatResult
	awaitChat(t, call, req, &res)
	if res.Assistant.Mode != "coach" || len(res.Assistant.TriggeredSkills) != 1 || res.Assistant.TriggeredSkills[0].Source != "personal" ||
		len(prompts) != 1 || !strings.Contains(prompts[0], "Ask one question at a time.") {
		t.Fatalf("direct mode reply: %+v", res)
	}
	call("config", map[string]any{"ignored_paths": []string{"skills/coach"}}, 200, nil)
	call("chat", req, 400, nil)
	if len(prompts) != 1 {
		t.Fatal("ignored mode sent to model")
	}
}

func TestPersonalChatSlashPrivacyAndFallback(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	writeLibraryFile(t, memory, "profile/private.md", "HIDDEN profile")
	writeLibraryFile(t, memory, "profile/identity.md", "visible profile")
	writeChatSkill(t, h.activeRoot(), ".wuwei/skills/secret", "---\nname: HIDDEN\n---\nHIDDEN skill")
	call("config", map[string]any{"ignored_paths": []string{"private/", "profile/private.md", "INBOX/", ".wuwei/skills/secret"}}, 200, nil)
	if err := SaveWorkspaceState(h.data, WorkspaceStateSnapshot{Root: h.activeRoot(), Groups: []WorkspaceGroupSnapshot{
		{ID: "active-group", Selected: true, ActiveNote: "private/HIDDEN.md", Cards: []WorkspaceCardSnapshot{{Path: "visible.md"}, {Path: "private/HIDDEN.md"}}},
		{ID: "other", Cards: []WorkspaceCardSnapshot{{Path: "HIDDEN.md"}}},
	}}); err != nil {
		t.Fatal(err)
	}
	var prompts []string
	response := `{"reply":"Draft","draft":{"skill_id":"personal-memory","title":"Test","content":"Don't write this"}}`
	chatModel(t, h, func(prompt string) string { prompts = append(prompts, prompt); return response })
	var res chatResult
	awaitChat(t, call, map[string]any{"message": " /remember a preference", "active_note": "Private\\HIDDEN.md", "selection": "HIDDEN"}, &res)
	if len(prompts) != 1 || !strings.Contains(prompts[0], "# 记住这件事") || !strings.Contains(prompts[0], "visible.md") || res.User.ActiveNote != "" ||
		len(res.Assistant.TriggeredSkills) != 1 || res.Assistant.TriggeredSkills[0].ID != "personal-memory" || res.Assistant.TriggeredSkills[0].DraftPath != "" {
		t.Fatalf("slash: %+v %v", res, prompts)
	}
	response = "# Hello\n\nPlain **Markdown**"
	var plain chatResult
	awaitChat(t, call, map[string]any{"message": "/briefing", "active_note": "stale.md", "selection": "stale", "group_id": "active-group", "exclude_context": true}, &plain)
	if len(prompts) != 2 || !strings.Contains(prompts[1], "# 每日简报") || strings.Contains(prompts[1], "visible.md") || strings.Contains(prompts[1], "active-group") || strings.Contains(prompts[1], "stale") ||
		plain.Assistant.Content != response || len(plain.Assistant.TriggeredSkills) != 1 || plain.Assistant.TriggeredSkills[0].ID != "daily-briefing" || plain.User.ActiveNote != "" {
		t.Fatalf("opt-out: %+v %v", plain, prompts)
	}
	var normal chatResult
	awaitChat(t, call, map[string]any{"message": "/remembered is not a command", "selection": "HIDDEN"}, &normal)
	if len(prompts) != 3 || normal.Assistant.Content != response || len(normal.Assistant.TriggeredSkills) != 0 {
		t.Fatalf("plain text: %+v", normal)
	}
	for _, prompt := range prompts {
		if strings.Contains(prompt, "HIDDEN") || !strings.Contains(prompt, "visible profile") || strings.Contains(prompt, h.activeRoot()) {
			t.Fatalf("privacy: %s", prompt)
		}
	}
	if got, err := personal.ListInbox(memory, nil); err != nil || len(got) != 0 {
		t.Fatalf("unexpected drafts: %+v %v", got, err)
	}
}

func TestPersonalChatClearAndValidation(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	call("chat", map[string]any{"message": " "}, 400, nil)
	call("chat", map[string]any{"message": "hello", "tier": "unknown"}, 400, nil)
	call("chat?bot=offline", map[string]any{"message": "hello"}, 409, nil)
	chatModel(t, h, func(string) string { return "Hi!" })
	awaitChat(t, call, map[string]any{"message": "hello"}, nil)
	handler := h.handler("4317", "http://localhost:5173")
	remove := func(header bool) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "http://127.0.0.1:4317/api/personal/chat", nil)
		if header {
			r.Header.Set("X-Wuwei-Request", "1")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	if w := remove(false); w.Code != 403 || !strings.Contains(call("chat", nil, 200, nil), "Hi!") {
		t.Fatalf("unguarded delete: %d", w.Code)
	}
	if w := remove(true); w.Code != 200 || !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("clear: %s", w.Body)
	}
	if raw := call("chat", nil, 200, nil); !strings.Contains(raw, `"messages":[]`) {
		t.Fatal(raw)
	}
}

func TestPersonalChatOnlyWritesForExecutedSkills(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	memory := t.TempDir()
	call("init", map[string]any{"dir": memory, "bind": true}, 200, nil)
	chatModel(t, h, func(prompt string) string {
		if strings.Contains(prompt, "skill_markdown") {
			return `{"reply":"Let's review.","triggered_skills":[{"id":"daily-briefing","draft_path":"elsewhere"}],"draft":{"skill_id":"daily-briefing","content":"Wrong skill"}}`
		}
		return `{"triggered_skills":["personal-memory"]}`
	})
	var res chatResult
	awaitChat(t, call, map[string]any{"message": "remember this"}, &res)
	skills := res.Assistant.TriggeredSkills
	if len(skills) != 1 || skills[0].ID != "personal-memory" || skills[0].DraftPath != "" || res.Assistant.Content != "Let's review." {
		t.Fatalf("untrusted execution metadata: %+v", res)
	}
	if got, err := personal.ListInbox(memory, nil); err != nil || len(got) != 0 {
		t.Fatalf("unexpected drafts: %+v %v", got, err)
	}
}

func TestPersonalChatRechecksDraftDestination(t *testing.T) {
	for _, change := range []string{"rebind", "ignore"} {
		t.Run(change, func(t *testing.T) {
			h := testLibrary(t, nil, "", false)
			call := personalTestAPI(t, h)
			first, second := t.TempDir(), t.TempDir()
			call("init", map[string]any{"dir": first, "bind": true}, 200, nil)
			calls := streamingModel(t, h)
			call("chat", map[string]string{"message": "/remember Short replies"}, 202, nil)
			stream := nextChatStream(t, calls)
			if change == "rebind" {
				call("init", map[string]any{"dir": second, "bind": true}, 200, nil)
			} else {
				call("config", map[string]any{"ignored_paths": []string{"inbox/"}}, 200, nil)
			}
			stream.send(t, `{"reply":"Preview","draft":{"skill_id":"personal-memory","content":"Short replies."}}`, "stop")
			messages := waitChatIdle(t, call).Messages
			for _, dir := range []string{first, second} {
				if got, err := personal.ListInbox(dir, nil); err != nil || len(got) != 0 {
					t.Fatalf("stale draft written: %+v %v", got, err)
				}
			}
			if len(messages) != 2 || messages[1].Content != "Preview" || messages[1].Error == "" || len(messages[1].Drafts) != 0 {
				t.Fatal(messages)
			}
		})
	}
}

func TestPersonalChatHistoryPerVault(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	dir := h.personalChatDir(h.activeRoot())
	if _, err := personal.AppendChatMessages(dir,
		personal.ChatMessage{Role: "user", Content: "earlier request", ActiveNote: "Notes/previous.md"},
		personal.ChatMessage{Role: "assistant", Content: "earlier answer"},
		personal.ChatMessage{Role: "user", Content: "visible history"},
		personal.ChatMessage{Role: "assistant", Content: "visible answer"},
	); err != nil {
		t.Fatal(err)
	}
	if err := personal.AppendChat(h.personalChatDir(t.TempDir()), personal.ChatMessage{Role: "user", Content: "HIDDEN other vault"}); err != nil {
		t.Fatal(err)
	}
	chatModel(t, h, func(prompt string) string {
		if strings.Contains(prompt, "HIDDEN") || !strings.Contains(prompt, "earlier answer") || !strings.Contains(prompt, "visible answer") {
			t.Errorf("wrong history: %s", prompt)
		}
		return "OK"
	})
	awaitChat(t, call, map[string]any{"message": "Continue"}, nil)
}

func TestPersonalChatPinsDisplayedVault(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	other := t.TempDir()
	root := h.activeRoot()
	if err := personal.AppendChat(h.personalChatDir(root), personal.ChatMessage{Role: "user", Content: "private"}); err != nil {
		t.Fatal(err)
	}
	for _, stale := range []string{other, ""} {
		call("chat", map[string]string{"root": stale, "message": "/skills"}, 409, nil)
		call("topic", map[string]string{"root": stale}, 409, nil)
		for _, endpoint := range []string{"chat", "threads", "events"} {
			if body := call(endpoint+"?root="+url.QueryEscape(stale), nil, 409, nil); strings.Contains(body, "private") || !strings.Contains(body, "知识库") {
				t.Fatal(body)
			}
		}
		req := httptest.NewRequest(http.MethodDelete, "http://127.0.0.1:4317/api/personal/chat?root="+url.QueryEscape(stale), nil)
		req.Header.Set("X-Wuwei-Request", "1")
		w := httptest.NewRecorder()
		h.handler("4317", "").ServeHTTP(w, req)
		if w.Code != http.StatusConflict {
			t.Fatal(w.Code, w.Body)
		}
	}
	if len(h.personalRuntime.subscribers) != 0 {
		t.Fatal("stale event subscription")
	}
	alias := root + string(filepath.Separator) + "."
	if runtime.GOOS == "windows" {
		alias = strings.ToUpper(filepath.ToSlash(alias))
	}
	board := boardChat(alias)
	if err := board.BoardFollow.validate(root, personal.Config{}, board); err != nil {
		t.Fatal(err)
	}
	call("tracking", map[string]string{"root": alias}, 200, nil)
	var history personalSnapshot
	call("chat?root="+url.QueryEscape(alias), nil, 200, &history)
	if len(history.Messages) != 1 || history.Messages[0].Content != "private" {
		t.Fatal(history)
	}
	call("topic", map[string]string{"root": alias}, 200, nil)
	awaitChat(t, call, map[string]string{"root": alias, "message": "/skills"}, nil)
}

func TestPersonalChatPreflight(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	r := httptest.NewRequestWithContext(t.Context(), http.MethodOptions, "http://127.0.0.1:4317/api/personal/chat", nil)
	r.Header.Set("Origin", "http://localhost:5173")
	r.Header.Set("Access-Control-Request-Method", http.MethodDelete)
	w := httptest.NewRecorder()
	h.handler("4317", "http://localhost:5173").ServeHTTP(w, r)
	if w.Code != http.StatusNoContent || !strings.Contains(w.Header().Get("Access-Control-Allow-Methods"), http.MethodDelete) {
		t.Fatalf("DELETE preflight: %d %v", w.Code, w.Header())
	}
}

type chatChunk struct{ text, finish string }
type chatStream struct {
	ctx    context.Context
	chunks chan chatChunk
	prompt string
}

func (s chatStream) send(t *testing.T, text, finish string) {
	t.Helper()
	select {
	case s.chunks <- chatChunk{text, finish}:
	case <-s.ctx.Done():
		t.Fatal("cancelled")
	}
}
func streamingModel(t *testing.T, h *libraryHost) <-chan chatStream {
	t.Helper()
	calls := make(chan chatStream, 4)
	h.botFactory = func(string, personal.Engine) (personalRunner, error) {
		return func(ctx context.Context, prompt string, onDelta func(string)) (string, error) {
			s := chatStream{ctx, make(chan chatChunk), prompt}
			calls <- s
			var b strings.Builder
			for {
				select {
				case <-ctx.Done():
					return "", ctx.Err()
				case c, ok := <-s.chunks:
					if !ok {
						return "", io.ErrUnexpectedEOF
					}
					b.WriteString(c.text)
					onDelta(c.text)
					if c.finish != "" {
						return b.String(), nil
					}
				}
			}
		}, nil
	}
	return calls
}

func nextChatStream(t *testing.T, calls <-chan chatStream) chatStream {
	t.Helper()
	select {
	case s := <-calls:
		return s
	case <-time.After(5 * time.Second):
		t.Fatal("model did not start")
		return chatStream{}
	}
}

func subscribeChat(t *testing.T, server *httptest.Server) (func(string, any), func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, "GET", "http://127.0.0.1:4317/api/personal/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	closeStream := func() { cancel(); res.Body.Close() }
	t.Cleanup(closeStream)
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream" || res.Header.Get("Cache-Control") != "no-cache" || res.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("invalid SSE response: %v", res)
	}
	reader := bufio.NewReader(res.Body)
	return func(want string, out any) {
		t.Helper()
		event, err := reader.ReadString('\n')
		if err != nil || event != "event: "+want+"\n" {
			t.Fatalf("waiting for %s, got %q: %v", want, event, err)
		}
		line, err := reader.ReadString('\n')
		if err != nil || !strings.HasPrefix(line, "data: ") {
			t.Fatalf("event data: %q %v", line, err)
		}
		if out != nil {
			if err := json.Unmarshal([]byte(line[6:]), out); err != nil {
				t.Fatal(err)
			}
		}
		if blank, _ := reader.ReadString('\n'); blank != "\n" {
			t.Fatalf("event separator: %q", blank)
		}
	}, closeStream
}

func TestPersonalChatBackgroundSSE(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	personalTestAPI(t, h)
	server := httptest.NewTestServer(t, h.handler("4317", ""))
	calls := streamingModel(t, h)
	read, disconnect := subscribeChat(t, server)
	var snapshot personalSnapshot
	read("snapshot", &snapshot)
	if snapshot.State != "idle" || snapshot.Messages == nil || len(snapshot.Messages) != 0 {
		t.Fatalf("initial snapshot: %+v", snapshot)
	}

	// A real HTTP request ends (and its server context is cancelled) while
	// the model is still blocked on its very first token.
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", "http://127.0.0.1:4317/api/personal/chat", strings.NewReader(`{"message":"Hello"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Wuwei-Request", "1")
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var ack personalAccepted
	if err := json.NewDecoder(res.Body).Decode(&ack); err != nil || res.StatusCode != 202 || ack.Status != "running" || ack.State != "working" || ack.ActiveTurnID != ack.User.ID || len(ack.Messages) != 1 {
		t.Fatalf("not accepted immediately: %v %+v %v", res.Status, ack, err)
	}
	cancel()
	dir := h.personalChatDir(h.activeRoot())
	if rows, err := personal.LoadChat(dir, 0); err != nil || !reflect.DeepEqual(rows, ack.Messages) {
		t.Fatalf("user was not durable before acknowledgement: %v %v", rows, err)
	}
	var user, assistant personal.ChatMessage
	var state personalState
	read("message", &user)
	read("state", &state)
	read("activity", nil)
	if user.ID != ack.User.ID || state.State != "working" || state.Activity == "" {
		t.Fatalf("start: %+v %+v", user, state)
	}
	s := nextChatStream(t, calls)
	s.send(t, `{"reply":"**Hello`, "")
	var delta struct{ Delta string }
	read("delta", &delta)
	if delta.Delta != "**Hello" {
		t.Fatal(delta)
	}
	disconnect()
	read, _ = subscribeChat(t, server)
	read("snapshot", &snapshot)
	if snapshot.StreamingText != "**Hello" || snapshot.ActiveTurnID != ack.User.ID || snapshot.State != "working" || !reflect.DeepEqual(snapshot.Messages, ack.Messages) {
		t.Fatalf("reconnect: %+v", snapshot)
	}
	s.send(t, ` world**","triggered_skills":[]}`, "stop")
	read("delta", &delta)
	read("message", &assistant)
	read("state", &state)
	if delta.Delta != " world**" || assistant.Content != "**Hello world**" || assistant.Status != "done" || state.State != "idle" || state.ActiveTurnID != "" {
		t.Fatalf("finish: %+v %+v %+v", delta, assistant, state)
	}
	fresh := &libraryHost{ctx: t.Context(), data: h.data, current: h.current}
	var saved personalSnapshot
	personalTestAPI(t, fresh)("chat", nil, 200, &saved)
	if saved.State != "idle" || len(saved.Messages) != 2 || saved.Messages[0].Status != "done" || !reflect.DeepEqual(saved.Messages[1], assistant) {
		t.Fatalf("reloaded: %+v", saved)
	}
}

func TestPersonalChatQueue(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	var a, b personalAccepted
	call("chat", map[string]string{"message": "first"}, 202, &a)
	first := nextChatStream(t, calls)
	call("chat", map[string]string{"message": "second"}, 202, &b)
	if b.Status != "queued" || b.ActiveTurnID != a.User.ID || b.QueuedCount != 1 || len(b.Messages) != 2 || len(calls) != 0 {
		t.Fatalf("unexpected queue: %+v", b)
	}
	first.send(t, "answer one", "stop")
	second := nextChatStream(t, calls)
	if !strings.Contains(second.prompt, `"history":[{"role":"user","content":"first"},{"role":"assistant","content":"answer one"}],"message":"second"`) {
		t.Fatalf("wrong history: %s", second.prompt)
	}
	second.send(t, "answer two", "stop")
	result := waitChatIdle(t, call)
	m := result.Messages
	if len(m) != 4 || m[2].TurnID != a.User.ID || m[3].TurnID != b.User.ID || m[3].Content != "answer two" || m[1].Status != "done" {
		t.Fatalf("order: %+v", result)
	}
}

func TestPersonalChatRetriesOnlyPersistence(t *testing.T) {
	for _, detach := range []bool{false, true} {
		t.Run(fmt.Sprintf("detach=%v", detach), func(t *testing.T) {
			h := testLibrary(t, nil, "", false)
			call := personalTestAPI(t, h)
			calls := streamingModel(t, h)
			var first, second personalAccepted
			call("chat", map[string]string{"message": "first"}, 202, &first)
			model := nextChatStream(t, calls)
			call("chat", map[string]string{"message": "second"}, 202, &second)
			dir := h.personalChatDir(h.activeRoot())
			if err := os.Rename(dir, dir+".saved"); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(dir, []byte("offline"), 0600); err != nil {
				t.Fatal(err)
			}
			model.send(t, "completed once", "stop")
			rt := &h.personalRuntime
			deadline := time.Now().Add(5 * time.Second)
			var savedID string
			for {
				rt.mu.Lock()
				paused := !rt.worker && rt.pending != nil
				if paused {
					state := rt.stateLocked()
					if state.Error == "" || state.ActiveTurnID != first.User.ID || state.QueuedCount != 1 ||
						len(rt.pending.reply) != 1 || rt.pending.reply[0].Content != "completed once" {
						rt.mu.Unlock()
						t.Fatal("lost unsaved result or queue", state)
					}
					savedID = rt.pending.reply[0].ID
				}
				rt.mu.Unlock()
				if paused {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("worker did not pause")
				}
				time.Sleep(time.Millisecond)
			}
			retry := map[string]string{"turn_id": first.User.ID}
			call("stop", retry, 500, nil)
			call("chat", map[string]string{"message": "third"}, 409, nil)
			if detach {
				rt.mu.Lock()
				rt.detachLocked(h.ctx)
				rt.mu.Unlock()
			}
			if err := os.Remove(dir); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(dir+".saved", dir); err != nil {
				t.Fatal(err)
			}
			if !detach {
				var snap personalSnapshot
				call("chat", nil, 200, &snap)
				if snap.Error == "" || snap.QueuedCount != 1 || snap.StreamingText != "completed once" {
					t.Fatal(snap)
				}
				call("stop", retry, 200, nil)
				next := nextChatStream(t, calls)
				if !strings.Contains(next.prompt, `"message":"second"`) || !strings.Contains(next.prompt, "completed once") {
					t.Fatal("replayed or lost the first turn", next.prompt)
				}
				next.send(t, "next result", "stop")
			}
			m := waitChatIdle(t, call).Messages
			if len(calls) != 0 || len(m) < 3 || m[0].Status != "done" || m[2].ID != savedID || m[2].Content != "completed once" ||
				detach && (len(m) != 3 || m[1].Status != "stopped") || !detach && (len(m) != 4 || m[3].TurnID != second.User.ID) {
				t.Fatalf("unexpected recovery: %+v", m)
			}
		})
	}
}

func TestPersonalChatRequestID(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	const firstID = "abcd0123456789efabcd0123456789ef"
	const secondID = "1234567890abcdef1234567890abcdef"
	call("chat", map[string]string{"message": "same", "request_id": "bad id"}, 400, nil)
	var first, second, ack personalAccepted
	req := map[string]string{"message": "same", "request_id": firstID}
	call("chat", req, 202, &first)
	stream := nextChatStream(t, calls)
	if first.User.RequestID != firstID || first.User.ID == firstID || strings.Contains(stream.prompt, firstID) {
		t.Fatal("request ID missing, used as a turn ID or sent to the model")
	}
	call("chat", req, 202, &ack)
	if !reflect.DeepEqual(ack, first) {
		t.Fatalf("in-flight retry was not idempotent: %+v", ack)
	}
	call("chat", map[string]string{"message": "different", "request_id": firstID}, 409, nil)
	call("chat", map[string]string{"message": "same", "request_id": firstID, "agent_id": "other"}, 409, nil)
	next := map[string]string{"message": "same", "request_id": secondID}
	call("chat", next, 202, &second)
	call("chat", next, 202, &ack)
	if ack.User.ID == first.User.ID || ack.User.ID != second.User.ID || ack.QueuedCount != 1 || len(ack.Messages) != 2 {
		t.Fatalf("same text from two devices or queued retry: %+v", ack)
	}
	call("queue/cancel", map[string]string{"turn_id": second.User.ID}, 200, nil)
	call("chat", next, 202, &ack)
	if ack.Status != "stopped" || ack.QueuedCount != 0 || len(ack.Messages) != 2 {
		t.Fatal("withdrawn request was replayed")
	}
	stream.send(t, "answer", "stop")
	waitChatIdle(t, call)
	fresh := &libraryHost{ctx: t.Context(), data: h.data, current: h.current}
	personalTestAPI(t, fresh)("chat", req, 202, &ack)
	if ack.User.ID != first.User.ID || ack.Status != "done" || ack.State != "idle" || len(ack.Messages) != 3 || len(calls) != 0 {
		t.Fatalf("duplicate after restart: %+v", ack)
	}
}

func TestPersonalChatRequestIDRace(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	handler := h.handler("4317", "")
	const body = `{"message":"one action","request_id":"1234567890abcdef1234567890abcdef"}`
	results := make(chan *httptest.ResponseRecorder, 4)
	start := make(chan struct{})
	for range cap(results) {
		go func() {
			req := httptest.NewRequest("POST", "http://127.0.0.1:4317/api/personal/chat", strings.NewReader(body))
			req.Header.Set("X-Wuwei-Request", "1")
			w := httptest.NewRecorder()
			<-start
			handler.ServeHTTP(w, req)
			results <- w
		}()
	}
	close(start)
	id := ""
	for range cap(results) {
		res := <-results
		var ack personalAccepted
		if res.Code != 202 || json.Unmarshal(res.Body.Bytes(), &ack) != nil || ack.QueuedCount != 0 ||
			len(ack.Messages) != 1 || ack.User.ID == "" || id != "" && ack.User.ID != id {
			t.Fatalf("concurrent submission was not idempotent: %d %+v", res.Code, ack)
		}
		id = ack.User.ID
	}
	nextChatStream(t, calls).send(t, "once", "stop")
	if got := waitChatIdle(t, call); len(got.Messages) != 2 || len(calls) != 0 {
		t.Fatalf("expected only one action, got %+v", got)
	}
}

func TestPersonalChatCancelQueued(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	server := httptest.NewTestServer(t, h.handler("4317", ""))
	calls := streamingModel(t, h)
	var active, second, cancel, last personalAccepted
	call("chat", map[string]string{"message": "active"}, 202, &active)
	first := nextChatStream(t, calls)
	call("chat", map[string]string{"message": "second"}, 202, &second)
	call("chat", map[string]string{"message": "withdrawn"}, 202, &cancel)
	call("chat", map[string]string{"message": "last"}, 202, &last)
	read, closeStream := subscribeChat(t, server)
	read("snapshot", nil)
	first.send(t, "partial", "")
	read("delta", nil)
	const endpoint = "queue/cancel"
	call(endpoint, map[string]string{}, 400, nil)
	call(endpoint, map[string]string{"turn_id": "  "}, 400, nil)
	call(endpoint, map[string]any{"turn_id": second.User.ID, "clear_queue": true}, 400, nil)
	call(endpoint, map[string]string{"turn_id": "missing"}, 409, nil)
	call(endpoint, map[string]string{"turn_id": active.User.ID}, 409, nil)
	var ack struct {
		OK          bool   `json:"ok"`
		TurnID      string `json:"turn_id"`
		QueuedCount int    `json:"queued_count"`
	}
	body := map[string]string{"turn_id": cancel.User.ID}
	call(endpoint, body, 200, &ack)
	call(endpoint, body, 409, nil)
	var row personal.ChatMessage
	var state personalState
	read("message", &row)
	read("state", &state)
	closeStream()
	if !ack.OK || ack.TurnID != cancel.User.ID || ack.QueuedCount != 2 || row.ID != cancel.User.ID || row.Status != "stopped" ||
		row.Role != "user" || row.Content != "withdrawn" || state.ActiveTurnID != active.User.ID || state.QueuedCount != 2 {
		t.Fatal(ack, row, state)
	}
	var snap personalSnapshot
	call("chat", nil, 200, &snap)
	if snap.StreamingText != "partial" || first.ctx.Err() != nil || len(snap.Messages) != 4 || snap.Messages[2].Status != "stopped" {
		t.Fatalf("lost active output or cancelled row: %+v", snap)
	}
	first.send(t, " answer", "stop")
	for _, turn := range []personalAccepted{second, last} {
		stream := nextChatStream(t, calls)
		if strings.Contains(stream.prompt, "withdrawn") || !strings.Contains(stream.prompt, `"message":"`+turn.User.Content+`"`) {
			t.Fatalf("unexpected prompt for %s", turn.User.Content)
		}
		stream.send(t, "OK", "stop")
	}
	if m := waitChatIdle(t, call).Messages; len(m) != 7 || m[2].Status != "stopped" || m[5].TurnID != second.User.ID || m[6].TurnID != last.User.ID {
		t.Fatalf("wrong queue order: %+v", m)
	}
	call(endpoint, map[string]string{"turn_id": last.User.ID}, 409, nil)
}

func TestPersonalChatCancelQueuedRace(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	call("chat", map[string]string{"message": "first"}, 202, nil)
	first := nextChatStream(t, calls)
	var target personalAccepted
	call("chat", map[string]string{"message": "target"}, 202, &target)
	call("chat", map[string]string{"message": "last"}, 202, nil)
	// Two tabs race each other and the worker promoting the target.
	handler := h.handler("4317", "")
	results := make(chan int, 2)
	start := make(chan struct{})
	for range 2 {
		go func() {
			req := httptest.NewRequest("POST", "http://127.0.0.1:4317/api/personal/queue/cancel", strings.NewReader(`{"turn_id":"`+target.User.ID+`"}`))
			req.Header.Set("X-Wuwei-Request", "1")
			w := httptest.NewRecorder()
			<-start
			handler.ServeHTTP(w, req)
			results <- w.Code
		}()
	}
	close(start)
	first.send(t, "done", "stop")
	expected := "done"
	for range 2 {
		switch code := <-results; code {
		case 200:
			if expected == "stopped" {
				t.Fatal("both tabs withdrew the same turn")
			}
			expected = "stopped"
		case 409:
		default:
			t.Fatal(code)
		}
	}
	if expected == "done" {
		nextChatStream(t, calls).send(t, "target reply", "stop")
	}
	last := nextChatStream(t, calls)
	if !strings.Contains(last.prompt, `"message":"last"`) {
		t.Fatal("last request displaced")
	}
	last.send(t, "last reply", "stop")
	if m := waitChatIdle(t, call).Messages; m[0].Status != "done" || m[1].Status != expected || m[2].Status != "done" {
		t.Fatalf("wrong queue state: %+v", m)
	}
}

func TestPersonalChatStop(t *testing.T) {
	for _, clear := range []bool{true, false} {
		t.Run(fmt.Sprint("clear=", clear), func(t *testing.T) {
			h := testLibrary(t, nil, "", false)
			call := personalTestAPI(t, h)
			server := httptest.NewTestServer(t, h.handler("4317", ""))
			calls := streamingModel(t, h)
			call("chat", map[string]string{"message": "active"}, 202, nil)
			first := nextChatStream(t, calls)
			call("chat", map[string]string{"message": "queued"}, 202, nil)
			read, _ := subscribeChat(t, server)
			var snap personalSnapshot
			read("snapshot", &snap)
			if snap.QueuedCount != 1 {
				t.Fatal(snap)
			}
			first.send(t, `{"reply":"partial`, "")
			read("delta", nil)
			var stopped struct {
				OK    bool
				State string
			}
			call("stop", map[string]bool{"clear_queue": clear}, 200, &stopped)
			if !stopped.OK || stopped.State != "idle" {
				t.Fatal(stopped)
			}
			select {
			case <-first.ctx.Done():
			case <-time.After(3 * time.Second):
				t.Fatal("model context was not cancelled")
			}
			var partial personal.ChatMessage
			read("message", &partial)
			if partial.Status != "stopped" || partial.Content != "partial" {
				t.Fatal(partial)
			}
			if clear {
				read("message", nil)
			} else {
				nextChatStream(t, calls).send(t, "next", "stop")
			}
			read("state", &snap)
			if snap.State != "idle" {
				t.Fatal(snap)
			}
			m := waitChatIdle(t, call).Messages
			if len(m) < 3 || m[0].Status != "stopped" || m[2].Content != "partial" || m[2].Status != "stopped" ||
				(clear && (len(m) != 3 || m[1].Status != "stopped" || len(calls) != 0)) ||
				(!clear && (len(m) != 4 || m[3].Content != "next")) {
				t.Fatalf("stopped: %+v", m)
			}
		})
	}
}

func TestPersonalChatStopTargetsOnlyRequestedTurn(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	var a, b personalAccepted
	call("chat", map[string]string{"message": "first"}, 202, &a)
	first := nextChatStream(t, calls)
	call("chat", map[string]string{"message": "second"}, 202, &b)
	call("chat", map[string]string{"message": "third"}, 202, nil)
	first.send(t, "done", "stop")
	second := nextChatStream(t, calls)
	// A stale click, possibly from another tab, cannot affect the new
	// active turn or drop its queued follow-ups.
	call("stop", map[string]any{"turn_id": a.User.ID, "clear_queue": true}, 409, nil)
	var snap personalSnapshot
	call("chat", nil, 200, &snap)
	if snap.ActiveTurnID != b.User.ID || snap.QueuedCount != 1 || second.ctx.Err() != nil {
		t.Fatalf("stale stop changed the queue: %+v", snap.personalState)
	}
	stop := map[string]any{"turn_id": b.User.ID, "clear_queue": true}
	call("stop", stop, 200, nil)
	call("stop", stop, 409, nil)
	if m := waitChatIdle(t, call).Messages; len(m) != 4 || m[0].Status != "done" || m[1].Status != "stopped" || m[2].Status != "stopped" {
		t.Fatalf("wrong stopped turns: %+v", m)
	}
}

func TestPersonalChatClearWhileRunning(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	server := httptest.NewTestServer(t, h.handler("4317", ""))
	calls := streamingModel(t, h)
	call("chat", map[string]string{"message": "active"}, 202, nil)
	first := nextChatStream(t, calls)
	read, _ := subscribeChat(t, server)
	read("snapshot", nil)
	r := httptest.NewRequest(http.MethodDelete, "http://127.0.0.1:4317/api/personal/chat", nil)
	r.Header.Set("X-Wuwei-Request", "1")
	w := httptest.NewRecorder()
	h.handler("4317", "").ServeHTTP(w, r)
	read("cleared", nil)
	read("state", nil)
	if w.Code != 200 || first.ctx.Err() == nil || len(waitChatIdle(t, call).Messages) != 0 {
		t.Fatal("clear did not cancel")
	}
	call("chat", map[string]string{"message": "fresh"}, 202, nil)
	close(nextChatStream(t, calls).chunks)
	m := waitChatIdle(t, call).Messages
	if len(m) != 2 || m[0].Content != "fresh" || m[1].Status != "error" || m[1].Error == "" {
		t.Fatalf("late result or missing persistent error: %+v", m)
	}
}

func TestPersonalReplyStream(t *testing.T) {
	for input, want := range map[string]string{
		`{"triggered_skills":["organize"],"draft":{"reply":"hidden","content":"secret"}}`: "",
		`{"reply":"one\n\"two\"\uD83D\uDE80","draft":{"content":"secret"}}`:               "one\n\"two\"🚀",
		"```json\n" + `{"triggered_skills":[],"reply": "word"}` + "\n```":                 "word",
		"plain **Markdown**": "plain **Markdown**",
	} {
		var output strings.Builder
		s := replyStream{emit: func(v string) { output.WriteString(v) }}
		for _, c := range input {
			s.write(string(c))
		}
		if output.String() != want {
			t.Errorf("%q -> %q, want %q", input, output.String(), want)
		}
	}
}

// Run this test binary as a minimal ACP peer. The test controls completion,
// proving the first chunk reaches the browser before session/prompt returns.
func TestPersonalACPHelper(t *testing.T) {
	release := os.Getenv("WUWEI_TEST_PERSONAL_ACP")
	if release == "" {
		return
	}
	dec := json.NewDecoder(os.Stdin)
	for {
		var req struct {
			ID     json.RawMessage
			Method string
		}
		if dec.Decode(&req) != nil {
			os.Exit(0)
		}
		switch req.Method {
		case "initialize":
			fmt.Printf(`{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1}}`+"\n", req.ID)
		case "session/new":
			fmt.Printf(`{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"chat"}}`+"\n", req.ID)
		case "session/prompt":
			chunk := func(kind, text string) {
				fmt.Printf(`{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"chat","update":{"sessionUpdate":%q,"content":{"type":"text","text":%q}}}}`+"\n", kind, text)
			}
			chunk("agent_thought_chunk", "private")
			chunk("agent_message_chunk", `{"reply":"first`)
			for {
				if _, err := os.Stat(release); err == nil {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			chunk("agent_message_chunk", ` and second","triggered_skills":[]}`)
			fmt.Printf(`{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}`+"\n", req.ID)
		}
	}
}

func TestPersonalChatDeepACPStream(t *testing.T) {
	h := &libraryHost{ctx: t.Context(), data: t.TempDir()}
	t.Cleanup(h.close)
	call := personalTestAPI(t, h)
	server := httptest.NewTestServer(t, h.handler("4317", ""))
	read, _ := subscribeChat(t, server)
	read("snapshot", nil)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	release := filepath.Join(t.TempDir(), "release")
	t.Setenv("WUWEI_TEST_PERSONAL_ACP", release)
	h.agentConfigSource = func() acp.Config {
		return acp.Config{DefaultProvider: acp.ProviderGemini, Providers: map[string]acp.ProviderConfig{
			acp.ProviderGemini: {Command: exe, Args: []string{"-test.run=^TestPersonalACPHelper$"}},
		}}
	}
	h.botFactory = func(string, personal.Engine) (personalRunner, error) {
		return func(ctx context.Context, text string, delta func(string)) (string, error) {
			return acp.RunTextStream(ctx, h.getAgentConfig(), "gemini", "", text, delta)
		}, nil
	}
	call("chat", map[string]string{"message": "Hello"}, 202, nil)
	read("message", nil)
	read("state", nil)
	read("activity", nil)
	var delta struct{ Delta string }
	read("delta", &delta)
	var mid personalSnapshot
	call("chat", nil, 200, &mid)
	if delta.Delta != "first" || mid.StreamingText != "first" || mid.State != "working" {
		t.Fatalf("missing or unfiltered live output: %v %+v", delta, mid)
	}
	if err := os.WriteFile(release, nil, 0600); err != nil {
		t.Fatal(err)
	}
	read("delta", &delta)
	var final personal.ChatMessage
	read("message", &final)
	read("state", nil)
	if delta.Delta != " and second" || final.BotMachine != "local" || final.Content != "first and second" || final.Status != "done" {
		t.Fatalf("deep reply: %v %+v", delta, final)
	}
}

func TestPersonalChatVaultSwitch(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	dir := h.personalChatDir(h.activeRoot())
	call("chat", map[string]string{"message": "old vault"}, 202, nil)
	s := nextChatStream(t, calls)
	call("chat", map[string]string{"message": "queued"}, 202, nil)
	if _, err := h.open(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if s.ctx.Err() == nil || len(waitChatIdle(t, call).Messages) != 0 || len(calls) != 0 {
		t.Fatal("cross-vault runtime or message leak")
	}
	rows, err := personal.LoadChat(dir, 0)
	if err != nil || len(rows) != 2 || rows[0].Status != "stopped" || rows[1].Status != "stopped" {
		t.Fatalf("old vault: %+v %v", rows, err)
	}
}

func TestPersonalChatReloadInterruptedAndLegacy(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	dir := h.personalChatDir(h.activeRoot())
	if _, _, err := personal.AppendChatThread(dir, "legacy", personal.ChatMessage{Role: "user", Content: "separate"}); err != nil {
		t.Fatal(err)
	}
	if _, err := personal.AppendChatMessages(dir, personal.ChatMessage{ID: "first", Role: "user", Content: "one", Status: "running"},
		personal.ChatMessage{ID: "second", Role: "user", Content: "two", Status: "queued"}); err != nil {
		t.Fatal(err)
	}
	saved := waitChatIdle(t, call)
	if len(saved.Messages) != 2 || saved.Messages[0].Status != "stopped" || saved.Messages[1].Status != "stopped" {
		t.Fatalf("reload: %+v", saved)
	}
	if !strings.Contains(call("chat?thread_id=legacy", nil, 200, nil), "separate") {
		t.Fatal("legacy transcript not available")
	}
	call("chat?thread_id=..%2Fbad", nil, 400, nil)
	call("chat", map[string]string{"thread_id": "legacy", "message": "bad"}, 400, nil)
}

func TestPersonalChatReportsPhases(t *testing.T) {
	h := testLibrary(t, nil, "", false)
	call := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	call("chat", map[string]string{"message": "hello"}, 202, nil)
	s := nextChatStream(t, calls)
	var snap personalSnapshot
	call("chat", nil, 200, &snap)
	if snap.State != "working" || !reflect.DeepEqual(snap.Phases, []string{"thinking"}) {
		t.Fatal(snap.personalState)
	}
	s.send(t, "done", "stop")
	waitChatIdle(t, call)
	var idle personalSnapshot
	call("chat", nil, 200, &idle)
	if idle.State != "idle" || len(idle.Phases) != 0 {
		t.Fatal(idle.personalState)
	}
}

func TestPersonalRunAndLegacyDeleteVaultGuards(t *testing.T) {
	h := lookupLibrary(t)
	call := personalTestAPI(t, h)
	root := h.activeRoot()
	dir := h.personalChatDir(root)
	if _, _, err := personal.AppendChatThread(dir, "legacy", personal.ChatMessage{Role: "user", Content: "protected"}); err != nil {
		t.Fatal(err)
	}
	remove := func(query, body string, code int) {
		t.Helper()
		req := httptest.NewRequest(http.MethodDelete, "http://127.0.0.1:4317/api/personal/threads/legacy"+query, strings.NewReader(body))
		req.Header.Set("X-Wuwei-Request", "1")
		rec := httptest.NewRecorder()
		h.handler("4317", "").ServeHTTP(rec, req)
		if rec.Code != code {
			t.Fatal(query, rec.Code, rec.Body)
		}
	}
	for _, stale := range []string{t.TempDir(), ""} {
		query := "?root=" + url.QueryEscape(stale)
		call("run-skill", map[string]string{"root": stale, "skill_id": "unknown"}, 409, nil)
		call("run-skill"+query, map[string]string{"skill_id": "unknown"}, 409, nil)
		remove(query, "", 409)
	}
	remove("", "", 409)
	remove("", `{"root":""}`, 409)
	if !strings.Contains(call("chat?thread_id=legacy", nil, 200, nil), "protected") {
		t.Fatal("deleted a thread from the wrong vault")
	}
	remove("?root="+url.QueryEscape(root), "", 200)
	call("run-skill", map[string]string{"root": root, "skill_id": "unknown"}, 404, nil)
}

func TestPersonalAmbientHidesNestedMemory(t *testing.T) {
	h := lookupLibrary(t)
	root := h.activeRoot()
	cfg := personal.Config{MemoryRoot: filepath.Join(root, "memory")}
	if err := SaveWorkspaceState(h.data, WorkspaceStateSnapshot{Root: root, Groups: []WorkspaceGroupSnapshot{
		{ID: "group", Selected: true, ActiveNote: "memory/profile.md", Cards: []WorkspaceCardSnapshot{{Path: "memory/profile.md"}, {Path: "Plan.md"}}},
	}}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"", "memory/profile.md", `memory\profile.md`} {
		vault, selected := h.personalAmbient(root, cfg, personalInput{ActiveNote: name, Selection: "secret"})
		if !vault.hiddenFocus || selected != "" || vault.ActiveNote != "" || len(vault.OpenNotes) != 1 || vault.OpenNotes[0] != "Plan.md" {
			t.Fatal(name, vault, selected)
		}
	}
}

func TestPersonalBotIsolation(t *testing.T) {
	h := lookupLibrary(t)
	api := personalTestAPI(t, h)
	calls := streamingModel(t, h)
	remote := func(path string, body any, status int, result any) string {
		return api(path+"?bot=devbox", body, status, result)
	}
	choices := personal.MachineModels{
		Bot:   personal.Engine{Provider: "claude", Model: "sonnet"},
		Agent: personal.Engine{Provider: "codex", Model: "build-1"},
	}
	api("config", map[string]any{"machines": map[string]personal.MachineModels{"devbox": choices}}, 200, nil)
	var saved struct{ Config personal.Config }
	api("config", map[string]any{"machines": map[string]personal.MachineModels{"local": {Bot: personal.Engine{Provider: "gemini"}, Agent: personal.Engine{Provider: "codex"}}}}, 200, &saved)
	if saved.Config.Models("devbox") != choices {
		t.Fatal(saved)
	}
	var a, b personalAccepted
	api("chat", map[string]string{"message": "local question"}, 202, &a)
	local := nextChatStream(t, calls)
	remote("chat", map[string]string{"message": "remote question"}, 202, &b)
	box := nextChatStream(t, calls)
	if a.User.ID == b.User.ID || len(b.Messages) != 1 || strings.Contains(box.prompt, "local question") || !strings.Contains(box.prompt, "remote question") {
		t.Fatal("cross-machine prompt", b, box.prompt)
	}
	api("stop", map[string]any{"turn_id": a.User.ID}, 200, nil)
	box.send(t, "remote answer", "stop")
	remoteResult := waitChatIdle(t, remote)
	localResult := waitChatIdle(t, api)
	if len(remoteResult.Messages) != 2 || len(localResult.Messages) != 1 || localResult.Messages[0].Status != "stopped" || local.ctx.Err() == nil {
		t.Fatal(localResult, remoteResult)
	}
	answer := remoteResult.Messages[1]
	if answer.BotMachine != "devbox" || answer.BotEngine == nil || *answer.BotEngine != choices.Bot || answer.Content != "remote answer" {
		t.Fatal(answer)
	}
}
