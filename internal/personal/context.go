package personal

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

type ProfileFile struct {
	Path      string `json:"path"`
	Content   string `json:"content"`
	Truncated bool   `json:"truncated,omitempty"`
}

type InboxItem struct {
	Path      string `json:"path" yaml:"-"`
	Title     string `json:"title" yaml:"title"`
	Status    string `json:"status" yaml:"status"`
	CreatedAt string `json:"created_at,omitempty" yaml:"created_at,omitempty"`
}

// Compare whole path components, including on case-insensitive volumes.
// Untrusted absolute paths and paths escaping the vault are never eligible.
func IsIgnored(relPath string, ignored []string) bool {
	clean := func(name string) string {
		return strings.ToLower(path.Clean(strings.ReplaceAll(name, "\\", "/")))
	}
	p := clean(relPath)
	if !fs.ValidPath(p) || p == "." || strings.ContainsAny(p, ":\x00\r\n") {
		return true
	}
	if len(ignored) == 0 {
		ignored = defaultIgnores()
	}
	for _, prefix := range ignored {
		if dir := clean(prefix); p == dir || strings.HasPrefix(p, dir+"/") {
			return true
		}
	}
	return false
}

// Lstat each component. An intermediate link can point at a different
// (possibly ignored) folder even when os.Root keeps it inside the repository.
func checkMemoryDirs(root *os.Root, folder string) error {
	var prefix string
	for part := range strings.SplitSeq(folder, "/") {
		prefix = path.Join(prefix, part)
		info, err := root.Lstat(prefix)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fs.ErrNotExist
		}
	}
	return nil
}

func memoryVersion(root, name, content string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(root+"\x00"+name+"\x00"+content)))
}

func walkMarkdown(memoryRoot, folder string, ignored []string, visit func(*os.Root, string) error) error {
	if memoryRoot == "" || IsIgnored(folder, ignored) {
		return nil
	}
	root, err := openMemory(memoryRoot)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := checkMemoryDirs(root, folder); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	return fs.WalkDir(root.FS(), folder, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if IsIgnored(name, ignored) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() || !strings.EqualFold(path.Ext(name), ".md") {
			return nil
		}
		return visit(root, name)
	})
}

func readLimited(fsys fs.FS, name string, maxBytes int) (string, bool, error) {
	f, err := fsys.Open(name)
	if err != nil {
		return "", false, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, int64(maxBytes)+1))
	truncated := len(raw) > maxBytes
	if truncated {
		raw = raw[:maxBytes]
	}
	// Discard a partial rune at the end of a bounded read.
	return strings.ToValidUTF8(string(raw), ""), truncated, err
}

// maxBytes is a shared budget across the entire profile in lexical path order.
func ReadProfileSummary(memoryRoot string, ignored []string, maxBytes int) ([]ProfileFile, error) {
	files := []ProfileFile{}
	err := walkMarkdown(memoryRoot, "profile", ignored, func(root *os.Root, name string) error {
		if maxBytes <= 0 {
			return fs.SkipAll
		}
		content, truncated, err := readLimited(root.FS(), name, maxBytes)
		if err != nil {
			return err
		}
		files = append(files, ProfileFile{Path: name, Content: content, Truncated: truncated})
		if truncated {
			return fs.SkipAll
		}
		maxBytes -= len(content)
		return nil
	})
	return files, err
}

func decodeFrontmatter(markdown string, dst any) error {
	text := strings.ReplaceAll(strings.TrimPrefix(markdown, "\ufeff"), "\r\n", "\n")
	if !strings.HasPrefix(text, "---\n") {
		return nil
	}
	header, _, ok := strings.Cut(text[3:]+"\n", "\n---\n")
	if !ok {
		return errors.New("未闭合的 Markdown frontmatter")
	}
	return yaml.Unmarshal([]byte(header), dst)
}

func ListInbox(memoryRoot string, ignored []string) ([]InboxItem, error) {
	items := []InboxItem{}
	err := walkMarkdown(memoryRoot, "inbox", ignored, func(root *os.Root, name string) error {
		content, _, err := readLimited(root.FS(), name, 16<<10)
		if err != nil {
			return err
		}
		item := InboxItem{Path: name}
		if err := decodeFrontmatter(content, &item); err != nil {
			// A malformed or incomplete header isn't a confirmed pending item.
			return nil
		}
		item.Status = cmp.Or(item.Status, "pending")
		if item.Status == "pending" {
			item.Title = cmp.Or(item.Title, strings.TrimSuffix(path.Base(name), path.Ext(name)))
			items = append(items, item)
		}
		return nil
	})
	slices.Reverse(items)
	return items, err
}

func WriteInboxDraft(memoryRoot, slug, title, body string) (string, error) {
	if !validID(slug) || strings.TrimSpace(body) == "" {
		return "", errors.New("草稿名称或正文无效")
	}
	root, err := openMemory(memoryRoot)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := ensureDir(root, "inbox"); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	name := "inbox/" + now.Format("20060102-150405.000000000") + "-" + slug + "-" + rand.Text()[:8] + ".md"
	meta, err := yaml.Marshal(InboxItem{
		Title: cmp.Or(strings.TrimSpace(title), slug), Status: "pending", CreatedAt: now.Format(time.RFC3339),
	})
	if err != nil {
		return "", err
	}
	data := "---\nentity: inbox\n" + string(meta) + "---\n\n" + body + "\n"
	if err := createFile(root, name, []byte(data)); err != nil {
		return "", err
	}
	return name, nil
}
