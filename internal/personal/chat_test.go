package personal

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
	"testing/synctest"
	"time"
)

func TestChatPersistenceAndClear(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	if messages, err := LoadChat(dir, 8); err != nil || messages == nil || len(messages) != 0 {
		t.Fatalf("empty chat: %+v %v", messages, err)
	}
	user := ChatMessage{ID: "u", Role: "user", Content: "one\ntwo", ActiveNote: "Plan.md", Time: "2026-03-02T12:00:00Z"}
	assistant := ChatMessage{ID: "a", Role: "assistant", Content: "**ok**", Time: user.Time, BotEngine: &Engine{Provider: "codex", Model: "bot-1"},
		TriggeredSkills: []TriggeredSkill{{ID: "remember", Name: "Remember", Source: "personal", Reason: "preference", DraftPath: "inbox/item.md"}}}
	for _, msg := range []ChatMessage{user, assistant} {
		if err := AppendChat(dir, msg); err != nil {
			t.Fatal(err)
		}
	}
	name := filepath.Join(dir, chatFile)
	if info, err := os.Stat(name); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatalf("chat permissions: %v %v", info, err)
	}
	if raw, err := os.ReadFile(name); err != nil || bytes.Count(raw, []byte("\n")) != 2 {
		t.Fatalf("expected two JSON lines: %s %v", raw, err)
	}
	for limit, want := range map[int][]ChatMessage{0: {user, assistant}, 1: {assistant}, 8: {user, assistant}} {
		if got, err := LoadChat(dir, limit); err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("limit %d: %+v %v", limit, got, err)
		}
	}
	for range 2 {
		if err := ClearChat(dir); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := LoadChat(dir, 0); err != nil || len(got) != 0 {
		t.Fatalf("clear: %+v %v", got, err)
	}
}

func TestChatRetention(t *testing.T) {
	dir := t.TempDir()
	for i := range 52 {
		if _, err := AppendChatMessages(dir, ChatMessage{Role: "user", ID: fmt.Sprint(i)}, ChatMessage{Role: "assistant", Content: "ok"}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := LoadChat(dir, 0)
	if err != nil || len(got) != 100 || got[0].ID != "2" || got[98].ID != "51" {
		t.Fatalf("retention: %+v %v", got, err)
	}
}

func TestChatRejectsInvalidHistory(t *testing.T) {
	dir := t.TempDir()
	if err := AppendChat(dir, ChatMessage{Role: "system"}); err == nil {
		t.Fatal("accepted invalid role")
	}
	put(t, dir, chatFile, "{")
	if err := AppendChat(dir, ChatMessage{Role: "user"}); err == nil {
		t.Fatal("overwrote damaged history")
	}
	if err := ClearChat(dir); err != nil {
		t.Fatal(err)
	}
	put(t, dir, "other", "")
	if err := os.Symlink("other", filepath.Join(dir, chatFile)); err != nil {
		t.Skip(err)
	}
	if _, err := LoadChat(dir, 0); err == nil {
		t.Fatal("followed chat symlink")
	}
}

func TestChatThreads(t *testing.T) {
	synctest.Test(t, testChatThreads)
}

func testChatThreads(t *testing.T) {
	dir := t.TempDir()
	if got, err := ListChatThreads(dir); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty threads: %+v %v", got, err)
	}
	if err := AppendChat(dir, ChatMessage{Role: "user", Content: "old\nchat"}); err != nil {
		t.Fatal(err)
	}
	// The headerless default uses the filesystem clock. Align it with the
	// virtual clock to exercise the ID tie-break even on fine-grained clocks.
	stamp := time.Now()
	if err := os.Chtimes(filepath.Join(dir, chatFile), stamp, stamp); err != nil {
		t.Fatal(err)
	}
	first, second := "z-"+NewThreadID(), "other-"+NewThreadID()
	const title = "一二三四五六七八九十一二三四五六七八九十测试标题"
	appendTurn := func(id, text string) ChatThread {
		t.Helper()
		thread, _, err := AppendChatThread(dir, id, ChatMessage{Role: "user", Content: text}, ChatMessage{Role: "assistant", Content: "ok"})
		if err != nil {
			t.Fatal(err)
		}
		return thread
	}
	a := appendTurn(first, title+"更多")
	if a.Title != title || a.ID != first || a.MessageCount != 2 || a.UpdatedAt.IsZero() {
		t.Fatalf("thread metadata: %+v", a)
	}
	tied, err := ListChatThreads(dir)
	if err != nil || len(tied) != 2 || tied[0].ID != DefaultThread || tied[0].UpdatedAt != a.UpdatedAt || tied[1] != a {
		t.Fatalf("threads with identical timestamps: %+v %v", tied, err)
	}
	time.Sleep(time.Second) // Advance only the virtual clock.
	b := appendTurn(second, "Other")
	time.Sleep(time.Second)
	for range 50 {
		a = appendTurn(first, "Follow-up")
	}
	got, err := ListChatThreads(dir)
	if err != nil || len(got) != 3 || got[0] != a || a.Title != title || a.MessageCount != 100 || got[1] != b ||
		got[2].ID != DefaultThread || got[2].Title != "old chat" {
		t.Fatalf("threads: %+v %v", got, err)
	}
	if msgs, err := LoadChatThread(dir, second, 0); err != nil || len(msgs) != 2 || msgs[0].Content != "Other" {
		t.Fatalf("switched thread: %+v %v", msgs, err)
	}
	if err := DeleteChatThread(dir, first); err != nil {
		t.Fatal(err)
	}
	if got, err := ListChatThreads(dir); err != nil || len(got) != 2 || got[0] != b {
		t.Fatalf("delete: %+v %v", got, err)
	}
	for _, id := range []string{"", "new", "../other", "a/b", "a\\b"} {
		if _, err := LoadChatThread(dir, id, 0); err != ErrThreadID || DeleteChatThread(dir, id) != ErrThreadID {
			t.Fatalf("accepted %q", id)
		}
	}
}
