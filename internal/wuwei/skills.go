package wuwei

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

// An explicit empty machine selects the server. A missing or offline peer
// must never redirect a write to the server.
type SkillRequest struct {
	Action        string  `json:"action"`
	Client        string  `json:"client"`
	Machine       *string `json:"machine"`
	Source        *string `json:"source,omitempty"`
	Name          string  `json:"name,omitempty"`
	Expected      string  `json:"expected,omitempty"`
	SourceVersion string  `json:"source_version,omitempty"`
	BackupID      string  `json:"backup_id,omitempty"`
}

type SkillResult struct {
	Items       map[string]string   `json:"items,omitempty"`
	Sources     map[string]string   `json:"sources,omitempty"`
	Changes     map[string][]string `json:"changes,omitempty"`
	History     []AgentBackup       `json:"history,omitempty"`
	Preview     string              `json:"preview,omitempty"`
	Fingerprint string              `json:"fingerprint,omitempty"`
	BackedUp    bool                `json:"backed_up,omitempty"`
}

var errSkillChanged = errors.New("Skill 版本已变化，请刷新后重新比较")

func (h *libraryHost) skillHTTP(w http.ResponseWriter, r *http.Request) {
	var req SkillRequest
	if !agentBody.decode(w, r, &req) {
		return
	}
	result, err := h.manageSkills(r.Context(), req)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, errSkillChanged) {
			code = http.StatusConflict
		}
		apiError(w, code, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func ManageSkills(ctx context.Context, l *Library, req SkillRequest) (SkillResult, error) {
	return l.host.manageSkills(ctx, req)
}

type skillStore struct {
	dirs            mcpConfigDirs
	home            string
	peer            remoteFiles
	root            []string
	client, machine string
}

// Bind every read, transfer and verification to the same WS connection.
func (h *libraryHost) skillStore(ctx context.Context, client, machine string) (skillStore, error) {
	s := skillStore{dirs: mcpConfigDirs{runtime.GOOS, os.UserHomeDir, os.UserConfigDir}, client: client, machine: machine, root: skillRoots(client)}
	if machine != "" {
		peer, _, err := h.wsAgentFiles(ctx, machine)
		if err != nil {
			return s, errors.New("设备已断开，请重新连接")
		}
		s.peer = peer
		return s, nil
	}
	home, err := s.dirs.homeDir()
	if err != nil {
		return s, err
	}
	s.home = home
	return s, nil
}

func (s skillStore) file(action, name string) AgentFileRequest {
	return AgentFileRequest{Kind: "skill", Action: action, Name: name, Machine: s.machine, Local: s.peer == nil, Client: s.client}
}

func (h *libraryHost) manageSkills(ctx context.Context, req SkillRequest) (SkillResult, error) {
	var out SkillResult
	roots := skillRoots(req.Client)
	if req.Machine == nil || len(roots) == 0 || req.Source != nil && *req.Machine == *req.Source {
		return out, errors.New("请选择有效的设备与应用")
	}
	if req.Action != "list" && req.Action != "history" && !validSkillPath(roots, req.Name) {
		return out, errors.New("无效的 Skill 路径")
	}
	if req.Name != "" && !portableSkillPath(req.Name) {
		return out, errors.New("无效的 Skill 路径")
	}
	if req.Source != nil && req.Action != "list" && req.Action != "sync" {
		return out, errors.New("无效的 Skill 来源")
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	to, err := h.skillStore(ctx, req.Client, *req.Machine)
	if err != nil {
		return out, err
	}
	var from *skillStore
	if req.Source != nil {
		src, err := h.skillStore(ctx, req.Client, *req.Source)
		if err != nil {
			return out, err
		}
		from = &src
	}
	switch req.Action {
	case "list":
		return to.compare(ctx, from)
	case "preview":
		v, err := to.dirs.agentFiles(ctx, to.file("preview", req.Name), to.peer)
		if err != nil {
			return out, errors.New("无法预览所选 Skill 的 SKILL.md")
		}
		out.Preview, out.Fingerprint = v.Preview, v.Fingerprint
		return out, nil
	case "history":
		return to.history(ctx)
	case "sync", "install-wuwei", "remove", "restore":
		h.skillMu.Lock()
		defer h.skillMu.Unlock()
		if err := ctx.Err(); err != nil {
			return out, err
		}
		return to.change(ctx, req, from)
	default:
		return out, errors.New("不支持的 Skill 操作")
	}
}

func (s skillStore) history(ctx context.Context) (SkillResult, error) {
	out, err := s.compare(ctx, nil)
	if err != nil {
		return out, err
	}
	res, err := s.dirs.history(s.file("history", ""), s.peer)
	if err != nil {
		return out, errors.New("无法读取 Skill 版本历史")
	}
	for _, b := range res.History {
		if validSkillPath(s.root, b.Name) {
			out.History = append(out.History, b)
		}
	}
	return out, nil
}

// Inventory compares the entire tree, including scripts and supporting files.
// A nil hash map means that the entry exists but cannot safely be copied.
type skillInventory map[string]map[string]string

func (s skillStore) inventory(ctx context.Context) (skillInventory, error) {
	out := skillInventory{}
	if s.peer != nil {
		reply, err := s.peer(fileOp{Action: "list", Roots: s.root, Compare: true})
		if err != nil {
			return nil, errors.New("无法读取设备的 Skill 列表")
		}
		for _, n := range reply.Skills {
			if validSkillPath(s.root, n) {
				out[n] = reply.Hashes[n]
			}
		}
		return out, nil
	}
	names, err := s.dirs.agentFiles(ctx, s.file("list", ""), nil)
	if err != nil {
		return nil, errors.New("无法读取服务端的 Skill 列表")
	}
	for _, n := range names.Local {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		files, err := readSkill(filepath.Join(s.home, n))
		if err != nil {
			out[n] = nil
			continue
		}
		out[n] = skillHashes(files)
	}
	return out, nil
}

func skillRevision(hashes map[string]string) string {
	if hashes["SKILL.md"] == "" {
		return ""
	}
	raw, _ := json.Marshal(hashes)
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

func (i skillInventory) versions() map[string]string {
	versions := make(map[string]string, len(i))
	for name, files := range i {
		versions[name] = skillRevision(files)
	}
	return versions
}

func (s skillStore) compare(ctx context.Context, from *skillStore) (SkillResult, error) {
	var out SkillResult
	dest, err := s.inventory(ctx)
	if err != nil {
		return out, err
	}
	out.Items = dest.versions()
	if from == nil {
		return out, nil
	}
	source, err := from.inventory(ctx)
	if err != nil {
		return out, err
	}
	out.Sources = source.versions()
	out.Changes = map[string][]string{}
	for n, files := range source {
		if v := out.Items[n]; v != "" && out.Sources[n] != "" && out.Sources[n] != v {
			out.Changes[n] = changedKeys(files, dest[n])
		}
	}
	return out, nil
}

func (s skillStore) export(name string) ([]skillFile, error) {
	if s.peer == nil {
		return readSkill(filepath.Join(s.home, name))
	}
	reply, err := s.peer(fileOp{Action: "export", Path: name})
	if err != nil {
		return nil, errors.New("无法导出 Skill，请检查文件类型和 WS 消息大小")
	}
	return reply.Files, nil
}

var windowsDeviceName = regexp.MustCompile(`^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$`)

func portableSkillPath(name string) bool {
	if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "\\:\x00<>\"|?*") {
		return false
	}
	for _, part := range strings.Split(strings.ToLower(name), "/") {
		stem, _, _ := strings.Cut(part, ".")
		if part == ".git" || strings.TrimRight(part, ". ") != part || windowsDeviceName.MatchString(strings.TrimSpace(stem)) {
			return false
		}
	}
	return true
}

// An untrusted peer may return paths with platform-specific separators,
// reserved names or case collisions. Reject those before staging on any host.
func validateSkillFiles(files []skillFile) error {
	total := 0
	seen := map[string]bool{}
	hasSkill := false
	for _, f := range files {
		hasSkill = hasSkill || f.Name == "SKILL.md"
		key := strings.ToLower(f.Name)
		if !portableSkillPath(f.Name) || seen[key] {
			return errors.New("无效的 Skill 文件路径")
		}
		seen[key] = true
		total += len(f.Data)
		if total > 16<<20 || len(files) > 2048 {
			return errors.New("Skill 超过 16 MiB / 2048 个文件")
		}
	}
	if !hasSkill {
		return errors.New("未找到 SKILL.md")
	}
	return nil
}

func (s skillStore) change(ctx context.Context, req SkillRequest, from *skillStore) (SkillResult, error) {
	var out SkillResult
	var files []skillFile
	var want string
	switch req.Action {
	case "sync":
		if from == nil || req.SourceVersion == "" {
			return out, errors.New("请选择 Skill 来源版本")
		}
		var err error
		files, err = from.export(req.Name)
		if err != nil {
			return out, err
		}
		if err := validateSkillFiles(files); err != nil {
			return out, err
		}
		want = skillRevision(skillHashes(files))
		if want != req.SourceVersion {
			return out, errSkillChanged
		}
	case "install-wuwei":
		if req.Name != s.root[0]+"/wuwei-skill" {
			return out, errors.New("无效的内置 Skill")
		}
		files = builtinSkill()
		want = skillRevision(skillHashes(files))
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	current, err := s.inventory(ctx)
	if err != nil {
		return out, err
	}
	hashes, exists := current[req.Name]
	version := "missing"
	if exists {
		version = skillRevision(hashes)
	}
	if version == "" || req.Expected != version || (!exists && req.Action == "remove") {
		return out, errSkillChanged
	}
	if want == version {
		return out, nil
	}
	op := s.file(req.Action, req.Name)
	op.Replace, op.BackupID = exists, req.BackupID
	if req.Action == "restore" || req.Action == "remove" {
		_, err = s.dirs.agentFiles(ctx, op, s.peer)
	} else if s.peer == nil {
		op.Action = "pull"
		_, err = s.dirs.localSkill(op, filepath.Join(s.home, req.Name), "", files)
	} else {
		_, err = s.peer(fileOp{Action: "install", Path: req.Name, Files: files, Replace: exists, Entry: op.entry()})
	}
	if err != nil {
		if err.Error() == "hostd frame too large" {
			return out, errors.New("Skill 超过 WS 单条消息的 4 MiB 限制")
		}
		return out, errors.New("Skill 操作失败，请检查设备连接、目录权限和文件大小")
	}
	out.BackedUp = exists
	after, err := s.inventory(ctx)
	hashes, exists = after[req.Name]
	if err != nil || exists != (req.Action != "remove") || want != "" && skillRevision(hashes) != want {
		return out, errors.New("未能验证写入结果，请刷新目标设备后再试")
	}
	return out, nil
}
