package personal

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"regexp"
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
var draftDelimiter = regexp.MustCompile("(?m)^---\r?\n")

type draftDocument struct {
	meta           yaml.Node
	bom, eol, body string
}

// Only review drafts with a pending inbox header. Never allow a user- or
// model-supplied path to select a destination or follow a directory link.
func readPending(root *os.Root, cfg Config, name string) (DraftPreview, *draftDocument, error) {
	if !fs.ValidPath(name) || strings.Contains(name, "\\") || !strings.HasPrefix(name, "inbox/") || !strings.EqualFold(path.Ext(name), ".md") || IsIgnored(name, cfg.IgnoredPaths) {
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
	text := strings.TrimPrefix(raw, "\ufeff")
	marks := draftDelimiter.FindAllStringIndex(text, 2)
	if len(marks) != 2 || marks[0][0] != 0 {
		return DraftPreview{}, nil, errDraftChanged
	}
	doc := &draftDocument{bom: raw[:len(raw)-len(text)], eol: text[3:marks[0][1]], body: text[marks[1][1]:]}
	header := text[marks[0][1]:marks[1][0]]
	if yaml.Unmarshal([]byte(header), &doc.meta) != nil || len(doc.meta.Content) != 1 || doc.meta.Content[0].Kind != yaml.MappingNode {
		return DraftPreview{}, nil, errDraftChanged
	}
	var item struct{ Entity, Status, Title string }
	if doc.meta.Decode(&item) != nil || item.Entity != "inbox" || item.Status != "pending" || strings.TrimSpace(doc.body) == "" {
		return DraftPreview{}, nil, errDraftChanged
	}
	return DraftPreview{Title: item.Title, Body: strings.ReplaceAll(doc.body, "\r\n", "\n"), Version: memoryVersion(cfg.MemoryRoot, name, raw)}, doc, nil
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

func (doc *draftDocument) markdown(entity, status string) ([]byte, error) {
	items := doc.meta.Content[0].Content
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
	header, err := yaml.Marshal(&doc.meta)
	if err != nil {
		return nil, err
	}
	return []byte(doc.bom + strings.ReplaceAll("---\n"+string(header)+"---\n", "\n", doc.eol) + doc.body), nil
}

// The file identity distinguishes a replacement with identical bytes from
// our own copy. An identical copy from a previous attempt is never ours.
func checkAcceptedCopy(root *os.Root, name string, data []byte, created fs.FileInfo) error {
	if checkMemoryDirs(root, path.Dir(name)) != nil {
		return errDraftChanged
	}
	st, err := root.Lstat(name)
	if err != nil || !st.Mode().IsRegular() || st.Size() != int64(len(data)) ||
		created != nil && (!os.SameFile(created, st) || created.Mode() != st.Mode()) {
		return errDraftChanged
	}
	prev, cut, err := readLimited(root.FS(), name, len(data))
	if err != nil || cut || !bytes.Equal([]byte(prev), data) {
		return errDraftChanged
	}
	now, err := root.Lstat(name)
	if err != nil || !os.SameFile(st, now) || !st.ModTime().Equal(now.ModTime()) {
		return errDraftChanged
	}
	return nil
}

func acceptCopy(root *os.Root, name string, data []byte, updateInbox func() error) error {
	f, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, fs.ErrExist) {
		if err := checkAcceptedCopy(root, name, data, nil); err != nil {
			return err
		}
		return updateInbox()
	}
	if err != nil {
		return err
	}
	n, writeErr := f.Write(data)
	created, statErr := f.Stat()
	err = errors.Join(writeErr, statErr, f.Close())
	if err == nil {
		err = updateInbox()
	}
	if err == nil {
		return nil
	}
	rollback := statErr
	if rollback == nil {
		rollback = checkAcceptedCopy(root, name, data[:n], created)
	}
	if rollback == nil {
		rollback = root.Remove(name)
	}
	if rollback != nil {
		return fmt.Errorf("审核未完成，无法安全撤销记忆副本 %s，请手动核对：%w", name, errors.Join(err, rollback))
	}
	return err
}

// Called under the host's personal lock. The deterministic target is created
// exclusively. An interrupted review can finish if the copy is identical.
func ReviewDraft(cfg Config, req DraftReview) (string, error) {
	root, err := openMemory(cfg.MemoryRoot)
	if err != nil {
		return "", err
	}
	defer root.Close()
	draft, doc, err := readPending(root, cfg, req.Path)
	if err != nil || draft.Version != req.Version {
		return "", errDraftChanged
	}
	target, status := "", "dismissed"
	var data []byte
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
		data, err = doc.markdown(entity, status)
		if err != nil {
			return "", err
		}
	case "dismiss":
	default:
		return "", errors.New("未知的审核操作")
	}
	original, err := doc.markdown("inbox", status)
	if err != nil {
		return "", err
	}
	updateInbox := func() error {
		now, _, err := readPending(root, cfg, req.Path)
		if err != nil || now.Version != draft.Version {
			return errDraftChanged
		}
		return replaceFile(root, req.Path, original)
	}
	if target == "" {
		return "", updateInbox()
	}
	if err := acceptCopy(root, target, data, updateInbox); err != nil {
		return "", err
	}
	return target, nil
}
