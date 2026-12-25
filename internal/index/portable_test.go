package index

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPortableArchive(t *testing.T) {
	for _, tc := range []struct {
		value string
		valid bool
	}{
		{`{"id":"a","name":"A","tiling":"columns"},{"id":"b","name":"B","tiling":"rows"},{"id":"c","name":"C","tiling":"grid"}`, true},
		{`{"id":"a","name":"A","tiling":"unknown"}`, false},
		{`{"id":"a","name":"A"},{"id":"b","name":"B","archivedAt":1234}`, true},
		{`{"id":"a","name":"A","archivedAt":1234}`, false},
		{`{"id":"a","name":"A"},{"id":"b","name":"B","archivedAt":-1}`, false},
	} {
		if err := validatePortable(`{"version":1,"groups":[` + tc.value + `]}`); (err == nil) != tc.valid {
			t.Fatalf("%s: %v", tc.value, err)
		}
	}
}

func TestPortableWorkspace(t *testing.T) {
	var s Store
	root := t.TempDir()
	read := PortableRequest{Root: root}
	base, err := s.PortableWorkspace(root, read)
	if err != nil || base.Content != "" || base.ContentHash == "" {
		t.Fatal(base, err)
	}
	save := PortableRequest{Root: root, ExpectedHash: base.ContentHash, Content: `{"version":1,"groups":[{"id":"default","name":"Work","items":[{"path":"x.md"}],"hops":[],"snapshots":[]}]}`}
	want, err := s.PortableWorkspace(root, save)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := s.PortableWorkspace(root, read); err != nil || got != want || got.Content != save.Content {
		t.Fatal(got, err)
	}
	if _, err := s.PortableWorkspace(root, save); err == nil {
		t.Fatal("stale write")
	}
	for _, extra := range []string{`"launch":{"yolo":true}`, `"cwd":"x"`, `"items":[{"path":"../note.md"}]`, `"items":[{"path":"D:/a.md"}]`, `"items":[{"path":"private.local.md"}]`} {
		if validatePortable(`{"version":1,"groups":[{"id":"g","name":"n",`+extra+`}]}`) == nil {
			t.Fatal(extra)
		}
	}
	other := t.TempDir()
	if os.Symlink(filepath.Join(root, ".wuwei"), filepath.Join(other, ".wuwei")) == nil {
		if _, err := s.PortableWorkspace(other, PortableRequest{Root: other}); err == nil {
			t.Fatal("followed link")
		}
	}
}
