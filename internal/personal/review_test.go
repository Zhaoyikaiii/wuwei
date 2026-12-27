package personal

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMemoryReviewPreservesMarkdownFormat(t *testing.T) {
	for _, tc := range []struct{ bom, eol, action string }{
		{"\ufeff", "\r\n", "fact"}, {"", "\r\n", "decision"}, {"\ufeff", "\n", "dismiss"}, {"", "\n", "fact"},
	} {
		cfg := Config{MemoryRoot: t.TempDir()}
		const name = "inbox/Note.MD"
		raw := tc.bom + strings.ReplaceAll("---\nentity: inbox\nstatus: pending\n---\n# Body\nLast line", "\n", tc.eol)
		put(t, cfg.MemoryRoot, name, raw)
		p, err := PreviewDraft(cfg, name)
		if err != nil || p.Body != "# Body\nLast line" {
			t.Fatal(err, p)
		}
		target, err := ReviewDraft(cfg, DraftReview{name, p.Version, tc.action})
		if err != nil {
			t.Fatal(err)
		}
		check := func(path, entity, status string) {
			t.Helper()
			want := strings.Replace(strings.Replace(raw, "inbox", entity, 1), "pending", status, 1)
			got, err := os.ReadFile(filepath.Join(cfg.MemoryRoot, path))
			if err != nil || string(got) != want {
				t.Fatalf("%s: %q, want %q: %v", path, got, want, err)
			}
		}
		if tc.action == "dismiss" {
			check(name, "inbox", "dismissed")
		} else {
			check(name, "inbox", "accepted")
			check(target, map[string]string{"fact": "memory", "decision": "decision"}[tc.action], "accepted")
		}
	}
}

func TestMemoryReviewRollback(t *testing.T) {
	for _, mode := range []string{"new", "existing", "modified", "replaced"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			root, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer root.Close()
			const name, data = "facts/note.md", "accepted"
			put(t, dir, "facts/.keep", "")
			if mode == "existing" {
				put(t, dir, name, data)
			}
			want := data
			err = acceptCopy(root, name, []byte(data), func() error {
				switch mode {
				case "modified":
					want = "modified"
					put(t, dir, name, want)
				case "replaced":
					if err := root.Rename(name, "old"); err != nil {
						t.Fatal(err)
					}
					put(t, dir, name, data)
				}
				return errDraftChanged
			})
			if !errors.Is(err, errDraftChanged) {
				t.Fatal(err)
			}
			if strings.Contains(err.Error(), name) != (mode == "modified" || mode == "replaced") {
				t.Fatalf("unexpected rollback report: %v", err)
			}
			got, err := root.ReadFile(name)
			if mode == "new" {
				if !os.IsNotExist(err) {
					t.Fatalf("left accepted copy: %q %v", got, err)
				}
			} else if err != nil || string(got) != want {
				t.Fatalf("lost user file: %q %v", got, err)
			}
		})
	}
}

func TestReviewAndRecall(t *testing.T) {
	cfg := Config{MemoryRoot: t.TempDir()}
	for _, action := range []string{"fact", "decision", "dismiss"} {
		name, err := WriteInboxDraft(cfg.MemoryRoot, "memory", "中文写作", "先给结论 "+action)
		if err != nil {
			t.Fatal(err)
		}
		p, err := PreviewDraft(cfg, name)
		if err != nil || !strings.Contains(p.Body, "先给结论") {
			t.Fatal(err, p)
		}
		req := DraftReview{name, p.Version, action}
		target, err := ReviewDraft(cfg, req)
		if err != nil {
			t.Fatal(err)
		}
		if action == "dismiss" && target != "" {
			t.Fatal(target)
		}
		if _, err := ReviewDraft(cfg, req); err == nil {
			t.Fatal("repeated approval")
		}
	}
	if inbox, err := ListInbox(cfg.MemoryRoot, nil); err != nil || len(inbox) != 0 {
		t.Fatal(inbox, err)
	}
	matches, _, err := Recall(t.Context(), cfg, "我的写作习惯是什么", false)
	if err != nil || len(matches) != 2 {
		t.Fatal(matches, err)
	}
	for _, m := range matches {
		if strings.Contains(m.Content, "dismiss") || !strings.Contains(m.Content, "status: accepted") {
			t.Fatal(m)
		}
	}
	decisions, _, err := Recall(t.Context(), cfg, "", true)
	if err != nil || len(decisions) != 1 || !strings.Contains(decisions[0].Content, "entity: decision") {
		t.Fatal(decisions, err)
	}
	cfg.IgnoredPaths = []string{"memory/decisions"}
	if got, _, err := Recall(t.Context(), cfg, "", true); err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
}

func TestReviewGuards(t *testing.T) {
	cfg := Config{MemoryRoot: t.TempDir()}
	name, err := WriteInboxDraft(cfg.MemoryRoot, "memory", "Read", "Original")
	if err != nil {
		t.Fatal(err)
	}
	p, err := PreviewDraft(cfg, name)
	if err != nil {
		t.Fatal(err)
	}
	req := DraftReview{name, p.Version, "fact"}
	for _, ignored := range []string{"inbox", "memory/facts", "memory", name} {
		cfg.IgnoredPaths = []string{ignored}
		if _, err := ReviewDraft(cfg, req); err == nil {
			t.Fatal("ignored", ignored)
		}
	}
	cfg.IgnoredPaths = nil
	put(t, cfg.MemoryRoot, "memory/facts/"+filepath.Base(name), "do not replace")
	if _, err := ReviewDraft(cfg, req); err == nil {
		t.Fatal("overwrote a memory")
	}
	req.Action = "dismiss"
	put(t, cfg.MemoryRoot, name, "---\nentity: inbox\nstatus: pending\n---\nChanged")
	if _, err := ReviewDraft(cfg, req); err == nil {
		t.Fatal("stale preview")
	}
	for _, bad := range []string{"inbox/../private/a.md", "private/a.md", "inbox\\a.md", "/inbox/a.md"} {
		if _, err := PreviewDraft(cfg, bad); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestRecallRejectsSymlinkAndPending(t *testing.T) {
	cfg := Config{MemoryRoot: t.TempDir()}
	put(t, cfg.MemoryRoot, "private/decisions/secret.md", "# HIDDEN")
	put(t, cfg.MemoryRoot, "inbox/a.md", "---\nentity: inbox\nstatus: pending\n---\nHIDDEN")
	if err := os.Symlink("private", filepath.Join(cfg.MemoryRoot, "memory")); err != nil {
		t.Skip(err)
	}
	if got, _, err := Recall(t.Context(), cfg, "HIDDEN", false); err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
	if err := os.Symlink("../private", filepath.Join(cfg.MemoryRoot, "inbox", "linked")); err != nil {
		t.Fatal(err)
	}
	if _, err := PreviewDraft(cfg, "inbox/linked/decisions/secret.md"); err == nil {
		t.Fatal("followed link")
	}
	cfg.MemoryRoot = t.TempDir()
	put(t, cfg.MemoryRoot, "memory/facts/a.md", "---\nstatus: pending\n---\nHIDDEN")
	put(t, cfg.MemoryRoot, "journal/b.md", "HIDDEN")
	if got, _, err := Recall(t.Context(), cfg, "HIDDEN", false); err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
}

func TestRecallMatchedWindow(t *testing.T) {
	cfg := Config{MemoryRoot: t.TempDir()}
	const name = "memory/facts/long.md"
	body := strings.Repeat("unrelated content\n", 220) + "写作时先给结论"
	put(t, cfg.MemoryRoot, name, body)
	matches, _, err := Recall(t.Context(), cfg, "写作", false)
	if err != nil || len(matches) != 1 || !matches[0].Truncated || !strings.Contains(matches[0].Content, "先给结论") {
		t.Fatal(matches, err)
	}
}
