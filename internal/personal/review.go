package personal

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path"
	"strings"

	"gopkg.in/yaml.v3"
)

type DraftPreview struct {
	Title   string `json:"title,omitempty"`
	Body    string `json:"body"`
	Version string `json:"version"`
}

type DraftReview struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Action  string `json:"action"`
}

var errDraftChanged = errors.New("草稿或记忆库已变化，请刷新后重新审核")

// Only review drafts with a pending inbox header. Never allow a user- or
// model-supplied path to select a destination or follow a directory link.
func readPending(root *os.Root, cfg Config, name string) (DraftPreview, *yaml.Node, error) {
	if !fs.ValidPath(name) || strings.Contains(name, "\\") || !strings.HasPrefix(name, "inbox/") || !strings.HasSuffix(name, ".md") || IsIgnored(name, cfg.IgnoredPaths) {
		return DraftPreview{}, nil, errDraftChanged
	}
	if checkMemoryDirs(root, path.Dir(name)) != nil {
		return DraftPreview{}, nil, errDraftChanged
	}
	st, err := root.Lstat(name)
	if err != nil || !st.Mode().IsRegular() {
		return DraftPreview{}, nil, errDraftChanged
	}
	raw, cut, err := readLimited(root.FS(), name, 2<<20)
	if err != nil || cut || int64(len(raw)) != st.Size() {
		return DraftPreview{}, nil, errDraftChanged
	}
	text := strings.TrimPrefix(strings.ReplaceAll(raw, "\r\n", "\n"), "\ufeff")
	header, body, ok := strings.Cut(strings.TrimPrefix(text, "---\n"), "\n---\n")
	var meta yaml.Node
	if !ok || !strings.HasPrefix(text, "---\n") || yaml.Unmarshal([]byte(header), &meta) != nil || len(meta.Content) != 1 || meta.Content[0].Kind != yaml.MappingNode {
		return DraftPreview{}, nil, errDraftChanged
	}
	var item struct{ Entity, Status, Title string }
	if meta.Decode(&item) != nil || item.Entity != "inbox" || item.Status != "pending" || strings.TrimSpace(body) == "" {
		return DraftPreview{}, nil, errDraftChanged
	}
	return DraftPreview{Title: item.Title, Body: body, Version: memoryVersion(cfg.MemoryRoot, name, raw)}, &meta, nil
}

func PreviewDraft(cfg Config, name string) (DraftPreview, error) {
	root, err := openMemory(cfg.MemoryRoot)
	if err != nil {
		return DraftPreview{}, err
	}
	defer root.Close()
	draft, _, err := readPending(root, cfg, name)
	return draft, err
}

func draftMarkdown(meta *yaml.Node, entity, status, body string) ([]byte, error) {
	items := meta.Content[0].Content
	values := map[string]string{"status": status, "entity": entity}
	for i := 0; i < len(items); i += 2 {
		if value, ok := values[items[i].Value]; ok {
			items[i+1].SetString(value)
			delete(values, items[i].Value)
		}
	}
	if len(values) > 0 {
		return nil, errDraftChanged
	}
	header, err := yaml.Marshal(meta)
	if err != nil {
		return nil, err
	}
	return []byte("---\n" + string(header) + "---\n" + body), nil
}

// Called under the host's personal lock. The deterministic target is created
// exclusively. An interrupted review can finish if the copy is identical.
func ReviewDraft(cfg Config, req DraftReview) (string, error) {
	root, err := openMemory(cfg.MemoryRoot)
	if err != nil {
		return "", err
	}
	defer root.Close()
	draft, meta, err := readPending(root, cfg, req.Path)
	if err != nil || draft.Version != req.Version {
		return "", errDraftChanged
	}
	target, status := "", "dismissed"
	switch req.Action {
	case "fact", "decision":
		folder, entity := "memory/facts", "memory"
		if req.Action == "decision" {
			folder, entity = "memory/decisions", "decision"
		}
		target, status = path.Join(folder, path.Base(req.Path)), "accepted"
		if IsIgnored(target, cfg.IgnoredPaths) {
			return "", errors.New("目标路径已忽略")
		}
		for _, dir := range []string{"memory", folder} {
			if err := ensureDir(root, dir); err != nil {
				return "", err
			}
		}
		data, err := draftMarkdown(meta, entity, status, draft.Body)
		if err != nil {
			return "", err
		}
		if err := createFile(root, target, data); err != nil {
			if !errors.Is(err, fs.ErrExist) {
				return "", err
			}
			st, err := root.Lstat(target)
			if err != nil || !st.Mode().IsRegular() || st.Size() != int64(len(data)) {
				return "", errDraftChanged
			}
			prev, err := root.ReadFile(target)
			if err != nil || !bytes.Equal(prev, data) {
				return "", errDraftChanged
			}
		}
	case "dismiss":
	default:
		return "", errors.New("未知的审核操作")
	}
	original, err := draftMarkdown(meta, "inbox", status, draft.Body)
	if err != nil {
		return "", err
	}
	now, _, err := readPending(root, cfg, req.Path)
	if err != nil || now.Version != draft.Version {
		return "", errDraftChanged
	}
	if err := replaceFile(root, req.Path, original); err != nil {
		return "", err
	}
	return target, nil
}
