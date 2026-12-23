package index

import "testing"

func TestReviewAndTrash(t *testing.T) {
	s, root := fixture(t)
	ctx := t.Context()
	for _, p := range []string{"A.md", "folder/B.md"} {
		write(t, root, p, "[[missing]]")
	}
	syncNow(t, s, root)
	report, err := s.ReviewVault(ctx, root)
	if err != nil || report.IsolatedTotal != 2 || report.BrokenTotal != 2 || report.DuplicateTotal != 1 || len(report.Duplicates[0]) != 2 {
		t.Fatal(err, report)
	}
	if notes, err := TrashList(ctx, root); err != nil || len(notes) > 0 {
		t.Fatal(notes, err)
	}
	if _, err := s.TrashNote(ctx, root, "folder/B.md", digest([]byte("[[missing]]"))); err != nil {
		t.Fatal(err)
	}
	notes, err := TrashList(ctx, root)
	if err != nil || len(notes) != 1 || notes[0].Path != "folder/B.md" {
		t.Fatal(notes, err)
	}
	body, err := TrashPreview(root, notes[0].ID)
	if err != nil || body != "[[missing]]" {
		t.Fatal(err, body)
	}
	for _, id := range []string{"../A.md", "a/../../A.md", "a/file.txt", "a/..\\A.md"} {
		if _, err := TrashPreview(root, id); err == nil {
			t.Fatal(id)
		}
	}
	req := CreateRequest{Path: notes[0].Path, Content: &body}
	if _, err := s.CreateNote(ctx, root, req); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateNote(ctx, root, req); err == nil {
		t.Fatal("overwrote existing file")
	}
}
