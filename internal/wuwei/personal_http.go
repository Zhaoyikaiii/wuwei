package wuwei

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"wuwei.local/app/internal/acp"
	"wuwei.local/app/internal/personal"
)

const profileBudget = 16 << 10

func (h *libraryHost) personalRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/personal/config", h.personalConfig)
	mux.HandleFunc("POST /api/personal/config", h.personalConfig)
	mux.HandleFunc("POST /api/personal/init", h.personalInit)
	mux.HandleFunc("GET /api/personal/skills", h.withPersonal(h.personalSkills))
	mux.HandleFunc("GET /api/personal/context", h.withPersonal(h.personalContext))
	mux.HandleFunc("GET /api/personal/draft", h.withPersonal(h.personalPreview))
	mux.HandleFunc("POST /api/personal/review", h.personalReview)
	mux.HandleFunc("GET /api/personal/threads", h.personalChatThreads)
	mux.HandleFunc("DELETE /api/personal/threads/{id}", h.personalChatHistory)
	mux.HandleFunc("GET /api/personal/events", h.personalEvents)
	mux.HandleFunc("POST /api/personal/stop", h.personalStop)
	mux.HandleFunc("POST /api/personal/queue/cancel", h.personalCancelQueued)
	mux.HandleFunc("POST /api/personal/tracking", h.withPersonal(h.boardTracking))
	mux.HandleFunc("POST /api/personal/plan", h.withPersonal(h.personalPlan))
	mux.HandleFunc("POST /api/personal/plan/validate", h.withPersonal(h.validateProjectPlan))
	mux.HandleFunc("POST /api/personal/tracking/execution", h.boardTrackingExecution)
	mux.HandleFunc("POST /api/personal/tracking/stop", h.withPersonal(h.stopBoardTracking))
	mux.HandleFunc("GET /api/personal/agents", h.withPersonal(h.personalAgents))
	mux.HandleFunc("GET /api/personal/execution", h.personalExecution)
	mux.HandleFunc("POST /api/personal/session", h.personalSessionAction)
	mux.HandleFunc("GET /api/personal/overview", h.withPersonal(h.personalOverview))
	mux.HandleFunc("POST /api/personal/topic", h.personalTopic)
	mux.HandleFunc("GET /api/personal/chat", h.personalChatHistory)
	mux.HandleFunc("DELETE /api/personal/chat", h.personalChatHistory)
	mux.HandleFunc("POST /api/personal/session-images", h.sessionImages)
	mux.HandleFunc("POST /api/personal/chat-images", h.withPersonal(h.personalChat))
	mux.HandleFunc("POST /api/personal/chat", h.withPersonal(h.personalChat))
	mux.HandleFunc("POST /api/personal/run-skill", h.withPersonal(h.personalRunSkill))
	mux.HandleFunc("POST /api/personal/sync", h.personalSync)
}

func (h *libraryHost) withPersonal(next func(http.ResponseWriter, *http.Request, personal.Config)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		cfg, err := personal.LoadConfig(h.workspaceStateDir())
		if err != nil {
			apiError(w, http.StatusInternalServerError, err)
			return
		}
		if !personal.ValidMachine(botMachine(r)) {
			apiError(w, http.StatusBadRequest, errors.New("无效的机器名"))
			return
		}
		next(w, r, cfg)
	}
}

func (h *libraryHost) personalConfig(w http.ResponseWriter, r *http.Request) {
	dir := h.workspaceStateDir()
	if r.Method == http.MethodPost {
		// Decode over the current config so partial updates keep the binding
		// and privacy settings. Serialize with the init-and-bind operation.
		h.personalMu.Lock()
		defer h.personalMu.Unlock()
	}
	cfg, err := personal.LoadConfig(dir)
	if err != nil {
		apiError(w, http.StatusInternalServerError, err)
		return
	}
	if r.Method == http.MethodPost {
		if !agentBody.decode(w, r, &cfg) {
			return
		}
		if err := personal.SaveConfig(dir, cfg); err != nil {
			apiError(w, http.StatusBadRequest, err)
			return
		}
		cfg, err = personal.LoadConfig(dir)
		if err != nil {
			apiError(w, http.StatusInternalServerError, err)
			return
		}
	}
	st := personalGitStatus(r.Context(), cfg)
	st.ChangeID = personalSyncID(st, cfg)
	st.Files = slices.DeleteFunc(st.Files, func(f GitFileStatus) bool { return personal.IsIgnored(f.Path, cfg.IgnoredPaths) })
	st.SuggestedMessage = gitCommitSubject(st.Files)
	writeJSON(w, http.StatusOK, map[string]any{
		"config": cfg, "initialized": personal.Initialized(cfg.MemoryRoot), "git_status": st,
		"local_bot_clis": acp.LocalBotCLIs(),
	})
}

func (h *libraryHost) personalInit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Dir     string `json:"dir"`
		Git     bool   `json:"git"`
		GitInit bool   `json:"git_init"`
		Bind    bool   `json:"bind"`
	}
	if !agentBody.decode(w, r, &req) {
		return
	}
	h.personalMu.Lock()
	defer h.personalMu.Unlock()
	res, err := personal.InitRepo(req.Dir, req.Git || req.GitInit)
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	if req.Bind {
		dir := h.workspaceStateDir()
		cfg, err := personal.LoadConfig(dir)
		if err != nil {
			apiError(w, http.StatusInternalServerError, err)
			return
		}
		cfg.MemoryRoot = res.Dir
		if err := personal.SaveConfig(dir, cfg); err != nil {
			apiError(w, http.StatusBadRequest, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, res)
}

func discoverPersonal(cfg personal.Config, root string) ([]personal.Skill, error) {
	return personal.DiscoverSkills(personal.DiscoverOptions{
		VaultRoot: root, MemoryRoot: cfg.MemoryRoot, IgnoredPaths: cfg.IgnoredPaths,
	})
}

func (h *libraryHost) personalSkills(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	root := h.activeRoot()
	catalog, err := discoverPersonal(cfg, root)
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"skills": catalog})
}

type personalVault struct {
	hiddenFocus bool
	Root        string   `json:"root,omitempty"`
	Name        string   `json:"name"`
	GroupID     string   `json:"group_id,omitempty"`
	ActiveNote  string   `json:"active_note,omitempty"`
	OpenNotes   []string `json:"open_notes,omitempty"`
}

// Only include paths from the requested (or currently selected) group.
// Never copy a workspace snapshot, terminal metadata or other groups wholesale.
func (h *libraryHost) personalVault(root, groupID string, cfg personal.Config) personalVault {
	if root == "" {
		return personalVault{}
	}
	scope := personalTurn{root: root, cfg: cfg}
	v := personalVault{Root: root, Name: filepath.Base(root), GroupID: groupID}
	snap, err := ReadWorkspaceState(h.workspaceStateDir(), root)
	if err != nil || !snap.Available {
		return v
	}
	for _, group := range snap.Groups {
		if groupID != "" && group.ID != groupID || groupID == "" && !group.Selected && group.ID != snap.SelectedGroup {
			continue
		}
		v.GroupID = group.ID
		v.hiddenFocus = group.ActiveNote != "" && scope.hidden(group.ActiveNote)
		for _, card := range group.Cards {
			if card.Minimized || scope.hidden(card.Path) {
				continue
			}
			if len(v.OpenNotes) < 12 {
				v.OpenNotes = append(v.OpenNotes, card.Path)
			}
			if card.Path == group.ActiveNote {
				v.ActiveNote = card.Path
			}
		}
		break
	}
	return v
}

func (h *libraryHost) personalContext(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	profile, err := personal.ReadProfileSummary(cfg.MemoryRoot, cfg.IgnoredPaths, profileBudget)
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	inbox, err := personal.ListInbox(cfg.MemoryRoot, cfg.IgnoredPaths)
	if err != nil {
		apiError(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"memory_root": cfg.MemoryRoot, "initialized": personal.Initialized(cfg.MemoryRoot),
		"profile": profile, "inbox": inbox, "active_vault": h.personalVault(h.activeRoot(), r.URL.Query().Get("group_id"), cfg),
	})
}

func personalGitStatus(ctx context.Context, cfg personal.Config) GitStatus {
	root := cfg.MemoryRoot
	if !personal.Initialized(root) {
		return GitStatus{Error: "请先初始化并绑定个人记忆库"}
	}
	// Don't inspect a parent repository when the vault has no .git of its own.
	info, err := os.Lstat(filepath.Join(root, ".git"))
	if err != nil || !(info.IsDir() || info.Mode().IsRegular()) {
		return GitStatus{Error: "请先在个人记忆库执行 git init"}
	}
	st := InspectGitStatus(ctx, root)
	if st.IsRepo && !sameRoot(root, st.RepoRoot) {
		return GitStatus{Error: "请直接绑定个人记忆库的 Git 根目录"}
	}
	return st
}

// An ignore-rule change can expose files that weren't in the displayed
// status even when Git's working tree ID hasn't changed.
func personalSyncID(st GitStatus, cfg personal.Config) string {
	if st.ChangeID == "" {
		return ""
	}
	state := fmt.Sprintf("%s:%d:%d:%q", st.ChangeID, st.Ahead, st.Behind, cfg.IgnoredPaths)
	return fmt.Sprintf("%x", sha256.Sum256([]byte(state)))
}

func (h *libraryHost) personalSync(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Root     string  `json:"root"`
		Branch   string  `json:"branch"`
		Upstream *string `json:"upstream"`
		ChangeID string  `json:"change_id"`
	}
	if r.ContentLength != 0 && !agentBody.decode(w, r, &req) {
		return
	}
	h.personalMu.Lock()
	defer h.personalMu.Unlock()
	cfg, err := personal.LoadConfig(h.workspaceStateDir())
	if err != nil {
		apiError(w, http.StatusInternalServerError, err)
		return
	}
	changed := errors.New("记忆库、分支或待同步的改动已变化，请刷新后重新确认")
	if req.Root == "" || cfg.MemoryRoot == "" || !sameRoot(req.Root, cfg.MemoryRoot) {
		apiError(w, http.StatusConflict, changed)
		return
	}
	st := personalGitStatus(r.Context(), cfg)
	if st.Error != "" {
		apiError(w, http.StatusConflict, errors.New(st.Error))
		return
	}
	if req.Branch == "" || req.Branch != st.Branch || req.Upstream == nil || *req.Upstream != st.Upstream ||
		req.ChangeID == "" || req.ChangeID != personalSyncID(st, cfg) {
		apiError(w, http.StatusConflict, changed)
		return
	}
	target := GitSyncTarget{Root: cfg.MemoryRoot, Branch: st.Branch, Upstream: st.Upstream, LocalOnly: st.Upstream == "", ExpectedChanges: st.ChangeID}
	for _, p := range cfg.IgnoredPaths {
		target.Scope.Exclude = append(target.Scope.Exclude, path.Clean(strings.ReplaceAll(p, "\\", "/")))
	}
	// Scope uses literal, case-sensitive names. Also exclude matching paths
	// with different casing and pin the set of changes through the fetch.
	for _, f := range st.Files {
		if personal.IsIgnored(f.Path, cfg.IgnoredPaths) {
			target.Scope.Exclude = append(target.Scope.Exclude, f.Path)
		}
	}
	result := RunGitSync(r.Context(), cfg.MemoryRoot, target)
	if result.OK && target.LocalOnly {
		result.Summary += " · 未设置上游分支，仅本地同步。请设置私有远端并运行 git push -u origin HEAD"
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *libraryHost) personalPreview(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	preview, err := personal.PreviewDraft(cfg, r.URL.Query().Get("path"))
	if err != nil {
		apiError(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, preview)
}

func (h *libraryHost) personalReview(w http.ResponseWriter, r *http.Request) {
	var req personal.DraftReview
	if !agentBody.decode(w, r, &req) {
		return
	}
	h.personalMu.Lock()
	defer h.personalMu.Unlock()
	cfg, err := personal.LoadConfig(h.workspaceStateDir())
	if err != nil {
		apiError(w, http.StatusInternalServerError, err)
		return
	}
	name, err := personal.ReviewDraft(cfg, req)
	if err != nil {
		apiError(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"path": name})
}
