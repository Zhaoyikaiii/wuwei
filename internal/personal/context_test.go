package personal

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestIsIgnored(t *testing.T) {
	for name, want := range map[string]bool{
		"": true, "./local": true, "local//draft.md": true, "PRIVATE\\secret.md": true, "./profile/../private/a.md": true,
		"local-news/file": false, "./profile/local/a.md": false, "private.md": false, "../../etc": true, "/home/me/file": true, "C:\\files": true,
	} {
		if got := IsIgnored(name, nil); got != want {
			t.Errorf("%q ignored=%v", name, got)
		}
	}
	if !IsIgnored("profile/x/note.md", []string{"profile\\x/"}) || IsIgnored("profile/xx.md", []string{"profile/x"}) {
		t.Error("prefix checks must match path components")
	}
}

func TestProfileBudgetAndPrivacy(t *testing.T) {
	root := t.TempDir()
	put(t, root, "profile/a.md", "one")
	put(t, root, "profile/b.md", "secret")
	put(t, root, "profile/hide/data.md", "secret")
	put(t, root, "profile/nested/x.md", "你好 world")
	put(t, root, "profile/pic.jpg", "secret")
	put(t, root, "profile/z.md", "more")
	files, err := ReadProfileSummary(root, []string{"profile/b.md", "profile/hide/"}, 7)
	if err != nil || len(files) != 2 || files[0].Content != "one" || files[1].Content != "你" || !files[1].Truncated || !utf8.ValidString(files[1].Content) {
		t.Fatalf("files=%+v err=%v", files, err)
	}
	if files, err := ReadProfileSummary(root, []string{"profile/"}, 2048); err != nil || len(files) != 0 {
		t.Fatalf("ignored profile %+v %v", files, err)
	}
}

func TestInboxDrafts(t *testing.T) {
	root := t.TempDir()
	const title = "私密: note\nstatus: accepted"
	first, err := WriteInboxDraft(root, "remember", title, "测试正文")
	if err != nil || !strings.HasPrefix(first, "inbox/") || !strings.HasSuffix(first, ".md") {
		t.Fatalf("draft %q %v", first, err)
	}
	second, err := WriteInboxDraft(root, "remember", "another", "different content")
	if err != nil || second == first {
		t.Fatalf("duplicate draft %q %v", second, err)
	}
	put(t, root, "inbox/done.md", "---\r\nstatus: accepted\r\n---\r\n")
	put(t, root, "inbox/bad.md", "---\nstatus: pending")
	put(t, root, "inbox/skip.txt", "private")
	put(t, root, "inbox/drafts/private.md", "secret")
	items, err := ListInbox(root, []string{"inbox/drafts", second})
	if err != nil || len(items) != 1 || items[0].Path != first || items[0].Title != title || items[0].Status != "pending" || items[0].CreatedAt == "" {
		t.Fatalf("inbox %+v: %v", items, err)
	}
	for _, slug := range []string{"..", "./x", "a/b", "..\\x", "", "x\x00y", strings.Repeat("a", 300)} {
		if _, err := WriteInboxDraft(root, slug, "unsafe", "content"); err == nil {
			t.Errorf("accepted %q", slug)
		}
	}
}

func TestMemorySymlinks(t *testing.T) {
	root := t.TempDir()
	put(t, root, "private/hidden.md", "secret")
	for _, name := range []string{"profile", "inbox"} {
		if err := os.Symlink("private", filepath.Join(root, name)); err != nil {
			t.Skip(err)
		}
	}
	if files, err := ReadProfileSummary(root, nil, 300); err != nil || len(files) > 0 {
		t.Fatalf("followed profile link %+v %v", files, err)
	}
	if items, err := ListInbox(root, nil); err != nil || len(items) > 0 {
		t.Fatalf("followed inbox link %+v %v", items, err)
	}
	if _, err := WriteInboxDraft(root, "test", "draft", "content"); err == nil {
		t.Fatal("followed inbox symlink")
	}
	if _, err := InitRepo(root, false); err == nil {
		t.Fatal("followed template symlink")
	}
}
