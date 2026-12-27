package wuwei

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	hostv1 "wuwei.local/app/internal/hostpb/wuwei/host/v1"
	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

// The model requests a lookup, never an arbitrary tool invocation.
// The host chooses the read operations and the scope for this turn.
type personalLookup struct {
	Host      string `json:"host,omitempty"`
	AgentID   string `json:"agent_id,omitempty"`
	Note      string `json:"note,omitempty"`
	Tasks     bool   `json:"tasks,omitempty"`
	Query     string `json:"query,omitempty"`
	Current   bool   `json:"current_note,omitempty"`
	Memory    string `json:"memory,omitempty"`
	Decisions bool   `json:"recent_decisions,omitempty"`
}

type personalEvidence struct {
	Host        *hostSummary           `json:"host,omitempty"`
	Notes       []personalNote         `json:"notes,omitempty"`
	Memories    []personal.MemoryMatch `json:"memories,omitempty"`
	Checked     []string               `json:"checked,omitempty"`
	Limited     bool                   `json:"limited,omitempty"`
	Unavailable []string               `json:"unavailable,omitempty"`
}

type personalNote struct {
	Path      string `json:"path"`
	Title     string `json:"title"`
	Status    string `json:"status,omitempty"`
	Excerpt   string `json:"excerpt,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

func (e *personalEvidence) sources() []personal.ChatSource {
	var refs []personal.ChatSource
	for _, note := range e.Notes {
		ref := personal.ChatSource{Kind: "vault", Path: note.Path}
		if !slices.Contains(refs, ref) {
			refs = append(refs, ref)
		}
	}
	for _, m := range e.Memories {
		refs = append(refs, personal.ChatSource{Kind: "memory", Path: m.Path, Version: m.Version})
	}
	return refs
}

// Open tasks found by a task lookup, in evidence order.
func (e *personalEvidence) tasks() []personal.ChatTask {
	if !slices.Contains(e.Checked, "open_tasks") {
		return nil
	}
	var out []personal.ChatTask
	for _, n := range e.Notes {
		if n.Status != "" && !closedTask(n.Status) {
			out = append(out, personal.ChatTask{Path: n.Path, Title: n.Title, Status: n.Status})
		}
	}
	return out
}

func (e *personalEvidence) agents() []personal.ChatAgent {
	if e.Host == nil {
		return nil
	}
	var out []personal.ChatAgent
	for _, a := range e.Host.Agents[:min(len(e.Host.Agents), 12)] {
		out = append(out, a.chat())
	}
	return out
}

func (a agentSummary) chat() personal.ChatAgent {
	return personal.ChatAgent{CreatedMS: a.Created, Herdr: a.Herdr, Workspace: a.Workspace, Directory: a.Directory, GroupID: a.Group, GroupName: a.GroupName, LinkedNote: a.LinkedNote, ID: a.ID, Provider: a.Kind, Machine: a.Machine, State: a.State, Title: cmp.Or(a.Task, a.Title), Progress: a.Progress}
}

// Current state of agents shown as cards. A session the host no longer
// knows is reported as removed, so the viewer stops refreshing it.
func (h *libraryHost) personalAgents(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	ids := r.URL.Query()["id"]
	ids = ids[:min(len(ids), 24)]
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	c, err := h.ensureAgent().HostClient(ctx)
	if err != nil {
		apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
		return
	}
	root := h.activeRoot()
	turn := personalTurn{root: root, cfg: cfg, dir: h.personalChatDir(root), lookupAllowed: r.URL.Query().Get("links") == "1"}
	info := &hostSummary{}
	// The @ picker requests the live Herdr roster across all connected machines.
	// Existing history cards ask for specific IDs, including finished sessions.
	herdr := r.URL.Query().Get("herdr") == "1"
	roster := herdr && len(ids) == 0
	found := map[string]*hostv1.AgentInstance{}
	if roster || len(ids) > 2 {
		list, err := c.ListAgents(ctx, &hostv1.ListAgentsRequest{IncludeUnmanaged: !herdr, IncludeFinished: !roster})
		if err != nil {
			apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
			return
		}
		for _, agent := range list.Agents {
			if agent.GetAgentId() == "" {
				continue
			}
			if roster && found[agent.AgentId] == nil {
				ids = append(ids, agent.AgentId)
			}
			found[agent.AgentId] = agent
		}
	} else {
		for _, id := range ids {
			agent, e := c.GetAgent(ctx, id)
			// The viewer stops polling removed sessions. Only a confirmed
			// absence should be terminal, as in personalExecution.
			if status.Code(e) == codes.NotFound {
				continue
			}
			if e != nil || agent == nil || agent.AgentId != id {
				apiError(w, http.StatusServiceUnavailable, errHostUnavailable)
				return
			}
			found[id] = agent
		}
	}
	for _, id := range ids {
		next := agentSummary{ID: id, State: "removed"}
		if agent := found[id]; agent != nil {
			if a, ok := personalAgent(agent); ok {
				next = a
			}
		}
		info.Agents = append(info.Agents, next)
	}
	turn.attachWorkspaces(h, info)
	out := make([]personal.ChatAgent, 0, len(ids))
	for _, a := range info.Agents {
		agent := a.chat()
		agent.OtherVault = roster && root != "" && a.vaultRoot != "" && !sameRoot(a.vaultRoot, root)
		out = append(out, agent)
	}
	writeJSON(w, http.StatusOK, map[string]any{"agents": out})
}

func clipPersonal(s string, size int) string {
	if len(s) <= size {
		return s
	}
	return strings.ToValidUTF8(s[:size], "")
}

func (t *personalTurn) canRead(name string) bool {
	if !t.lookupAllowed || t.hidden(name) || !strings.HasSuffix(strings.ToLower(name), ".md") {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") {
			return false
		}
	}
	return true
}

// Ignored paths, and a memory repository nested in the vault, stay out of
// lookups and tool calls alike.
func (t *personalTurn) hidden(name string) bool {
	if personal.IsIgnored(name, t.cfg.IgnoredPaths) {
		return true
	}
	if t.cfg.MemoryRoot != "" {
		rel, err := filepath.Rel(t.cfg.MemoryRoot, filepath.Join(t.root, filepath.FromSlash(name)))
		return err == nil && filepath.IsLocal(rel)
	}
	return false
}

type taskView struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}
type personalSchema struct {
	Views []taskView `json:"views"`
}
type personalQuery struct {
	View       string `json:"view,omitempty"`
	Query      string `json:"query,omitempty"`
	Checkboxes bool   `json:"checkboxes,omitempty"`
}
type personalHits struct {
	Paths   []personalPath `json:"paths"`
	Limited bool           `json:"limited,omitempty"`
}
type personalPath struct {
	Path string `json:"path"`
	Line int    `json:"line,omitempty"`
}

func closedTask(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "done", "closed", "archived", "completed", "cancelled", "canceled", "dismissed", "resolved", "已完成", "已取消", "已归档":
		return true
	}
	return false
}

// Lookups call the readers directly, pinned to the submitting app.
// taskViews lists unscoped open-status task views.
func (t *personalTurn) taskViews(a *application) (personalSchema, error) {
	out := personalSchema{Views: []taskView{}}
	if personal.IsIgnored(index.ViewsFilename, t.cfg.IgnoredPaths) || personal.IsIgnored(index.LegacyViewsFilename, t.cfg.IgnoredPaths) {
		return out, nil
	}
	views, err := index.SharedViews(a.root)
	if err != nil {
		return out, err
	}
	for _, v := range views {
		status, _ := v.Where["status"].(string)
		// Prefer unscoped status views. A sprint, project, or tag view
		// would silently restrict a question about all outstanding tasks.
		if v.Entity == "task" && status != "" && !closedTask(status) && len(v.Where) == 1 && v.Anchor == "" && v.Folder == "" && len(v.Tags) == 0 && v.Query == "" && v.Direction == "" && !v.IncludeSuperseded {
			out.Views = append(out.Views, taskView{v.Name, status})
		}
	}
	return out, nil
}

func (t *personalTurn) findNotes(ctx context.Context, a *application, in personalQuery) (personalHits, error) {
	out := personalHits{Paths: []personalPath{}}
	req := index.QueryRequest{Limit: 100}
	switch {
	case in.View != "":
		req.View = in.View
	case in.Query != "":
		req.Mode, req.Q = "keyword", clipPersonal(in.Query, 256)
	case in.Checkboxes:
		req.Mode, req.Regex, req.Q = "grep", true, `^\s*[-+*]\s+\[ \]\s+\S`
	default:
		// A vault may define an in-progress view but no todo view.
		// Filter completed tasks before applying the result cap.
		tasks, err := a.store.EntityNodes(ctx, "task")
		if err != nil {
			return out, err
		}
		for _, node := range tasks {
			if !closedTask(node.Status) && t.canRead(node.Path) {
				if len(out.Paths) >= req.Limit {
					out.Limited = true
					break
				}
				out.Paths = append(out.Paths, personalPath{Path: node.Path})
			}
		}
		return out, nil
	}
	res, err := query(a, ctx, req)
	if err != nil {
		return out, err
	}
	out.Limited = len(res.Items) == req.Limit
	for _, item := range res.Items {
		if t.canRead(item.Path) {
			out.Paths = append(out.Paths, personalPath{Path: item.Path, Line: item.Line})
		}
	}
	return out, nil
}

func (t *personalTurn) readExcerpt(ctx context.Context, a *application, in personalPath) (personalNote, error) {
	if !t.canRead(in.Path) {
		return personalNote{}, errors.New("note not available")
	}
	n, err := a.store.Note(ctx, in.Path)
	if err != nil {
		return personalNote{}, err
	}
	status, _ := n.Properties["status"].(string)
	// Center a bounded excerpt on the match, including hits deep in a note.
	body := n.Content
	if len(body) > 1200 && in.Line > 1 {
		for i := 1; i < in.Line; i++ {
			_, rest, ok := strings.Cut(body, "\n")
			if !ok {
				break
			}
			body = rest
		}
	}
	return personalNote{Path: n.Path, Title: clipPersonal(n.Title, 240), Status: clipPersonal(status, 80),
		Excerpt: clipPersonal(body, 1200), Truncated: len(n.Content) > 1200}, nil
}

func (t *personalTurn) vaultEvidence(h *libraryHost, plan personalLookup, out *personalEvidence) error {
	app, err := h.activeApp()
	if err != nil || !sameRoot(app.root, t.root) {
		return errLibraryChanged
	}
	if err := app.awaitIndex(t.ctx); err != nil {
		return err
	}
	schema, err := t.taskViews(app)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	add := func(hit personalPath, task bool) error {
		path := hit.Path
		if seen[path] || !t.canRead(path) {
			return nil
		}
		if len(out.Notes) >= 16 || len(seen) >= 72 {
			out.Limited = true
			return nil
		}
		seen[path] = true
		note, err := t.readExcerpt(t.ctx, app, hit)
		if err != nil {
			return err
		}
		if task && closedTask(note.Status) {
			return nil
		}
		out.Notes = append(out.Notes, note)
		return nil
	}
	find := func(q personalQuery, task bool) error {
		hits, err := t.findNotes(t.ctx, app, q)
		if err != nil {
			return err
		}
		out.Limited = out.Limited || hits.Limited
		for _, p := range hits.Paths {
			if err := add(p, task); err != nil {
				return err
			}
		}
		return nil
	}
	if plan.Note != "" {
		out.Checked = append(out.Checked, "note")
		if err := add(personalPath{Path: plan.Note}, false); err != nil {
			return err
		}
	}
	if plan.Current && t.vault.ActiveNote != "" {
		out.Checked = append(out.Checked, "current_note")
		if err := add(personalPath{Path: t.vault.ActiveNote}, false); err != nil {
			return err
		}
	}
	if plan.Tasks {
		out.Checked = append(out.Checked, "open_tasks")
		before := len(out.Notes)
		statuses := map[string]bool{}
		for _, v := range schema.Views {
			if statuses[v.Status] {
				continue
			}
			if len(statuses) >= 8 {
				out.Limited = true
				break
			}
			statuses[v.Status] = true
			if err := find(personalQuery{View: v.Name}, true); err != nil {
				return err
			}
		}
		if err := find(personalQuery{}, true); err != nil {
			return err
		}
		if len(statuses) == 0 && len(out.Notes) == before {
			out.Checked = append(out.Checked, "unchecked_markdown")
			if err := find(personalQuery{Checkboxes: true}, true); err != nil {
				return err
			}
		}
	}
	if plan.Query != "" {
		out.Checked = append(out.Checked, "keyword")
		return find(personalQuery{Query: plan.Query}, false)
	}
	return nil
}

func (t *personalTurn) lookup(h *libraryHost, plan personalLookup) (*personalEvidence, error) {
	plan.Query = clipPersonal(strings.TrimSpace(plan.Query), 256)
	plan.Memory = clipPersonal(strings.TrimSpace(plan.Memory), 256)
	out := &personalEvidence{}
	if plan.Host != "" {
		out.Checked = append(out.Checked, "host")
		done := h.personalRuntime.beginTool(t, "host_"+plan.Host)
		info, err := h.hostSnapshot(t.ctx, plan.Host, plan.AgentID)
		done(err)
		if err != nil {
			out.Unavailable = append(out.Unavailable, "host")
		} else {
			t.attachWorkspaces(h, info)
			out.Host = info
			out.Limited = info.Limited
		}
	}
	if !t.lookupAllowed {
		out.Unavailable = append(out.Unavailable, "lookup_disabled_for_turn")
		return out, nil
	}
	if plan.Tasks || plan.Query != "" || plan.Current || plan.Note != "" {
		h.personalRuntime.phase(t, "notes")
		done := h.personalRuntime.beginTool(t, "vault_lookup")
		err := t.vaultEvidence(h, plan, out)
		done(err)
		if err != nil {
			out.Unavailable = append(out.Unavailable, "vault")
		}
	}
	if plan.Memory != "" || plan.Decisions {
		h.personalRuntime.phase(t, "memory")
		out.Checked = append(out.Checked, "confirmed_memories")
		done := h.personalRuntime.beginTool(t, "memory_recall")
		rows, limited, err := personal.Recall(t.ctx, t.cfg, plan.Memory, plan.Decisions)
		done(err)
		if err != nil || t.cfg.MemoryRoot == "" {
			out.Unavailable = append(out.Unavailable, "memory")
		}
		out.Memories, out.Limited = rows, out.Limited || limited
	}
	return out, t.ctx.Err()
}

// Match only standalone summaries. A longer request can include a project,
// a quoted note or a negation and is routed by the model instead.
var taskSummary = regexp.MustCompile(`(?i)^(?:(?:目前|现在|今天|最近)?我?(?:目前|现在|今天|最近)?还?有(?:什么|哪些)(?:事情|事|待办|任务|工作)(?:要做|没做|没完成|未完成)?|what (?:are my (?:open |pending )?(?:tasks|todos)|is on my plate)|what's on my plate)$`)

func isTaskSummary(message string) bool {
	return taskSummary.MatchString(strings.Trim(message, " \t\n？?。.!！"))
}
