package wuwei

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"wuwei.local/app/internal/index"
	"wuwei.local/app/internal/personal"
)

// A draft has no capabilities. The model can only propose titles and steps.
// Paths, recipients, writes and dispatch all belong to subsequent user actions.
type plannedStep struct {
	Title string `json:"title"`
	Task  string `json:"task"`
}

func (h *libraryHost) validateProjectPlan(w http.ResponseWriter, r *http.Request, cfg personal.Config) {
	var req struct {
		Root  string                `json:"root"`
		Notes []index.CreateRequest `json:"notes"`
	}
	if !noteBody.decode(w, r, &req) {
		return
	}
	ctx, root, cancel := h.personalRunContext(r.Context())
	defer cancel()
	if root == "" || req.Root != root {
		apiError(w, http.StatusConflict, errLibraryChanged)
		return
	}
	if len(req.Notes) == 0 {
		reportError(w, index.ErrInvalidEdit)
		return
	}
	for _, note := range req.Notes {
		if note.Path == "" || note.Content == nil {
			reportError(w, index.ErrInvalidEdit)
			return
		}
		if !boardPathAllowed(root, cfg, note.Path) {
			writeJSON(w, http.StatusOK, map[string]string{"invalid_path": note.Path})
			return
		}
	}
	invalid, err := index.InvalidTaskDraft(ctx, root, req.Notes)
	if err != nil {
		reportError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"invalid_path": invalid})
}

func parsePlannedSteps(raw string) ([]plannedStep, error) {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "\x60\x60\x60") {
		_, raw, _ = strings.Cut(raw, "\n")
		raw = strings.TrimSpace(strings.TrimSuffix(raw, "\x60\x60\x60"))
	}
	var steps []plannedStep
	invalid := errors.New("未得到有效的子任务清单，请调整目标或使用本地拆解")
	if json.Unmarshal([]byte(raw), &steps) != nil || len(steps) < 1 || len(steps) > 20 {
		return nil, invalid
	}
	for i := range steps {
		step := &steps[i]
		step.Title = strings.Join(strings.Fields(step.Title), " ")
		step.Task = strings.TrimSpace(step.Task)
		if step.Title == "" || len(step.Title) > 320 || step.Task == "" || len(step.Task) > 4000 {
			return nil, invalid
		}
	}
	return steps, nil
}

func (h *libraryHost) personalPlan(w http.ResponseWriter, r *http.Request, _ personal.Config) {
	var req struct {
		Root string `json:"root"`
		Goal string `json:"goal"`
	}
	if !agentBody.decode(w, r, &req) {
		return
	}
	ctx, root, cancel := h.personalRunContext(r.Context())
	defer cancel()
	if root == "" || root != req.Root {
		apiError(w, 409, errLibraryChanged)
		return
	}
	if strings.TrimSpace(req.Goal) == "" || len(req.Goal) > 16000 {
		apiError(w, 400, errors.New("请填写简短的目标"))
		return
	}
	model := h.personalModel(root)
	run, err := model.runner("fast", personal.Config{}, h.getAgentConfig)
	if err != nil {
		apiError(w, 409, errors.New("请先配置辅助模型，或使用本地拆解"))
		return
	}
	raw, err := run(ctx, "Split the user's goal into 2–8 concrete tasks in execution order, using the user's language. Return only a JSON array of objects with title and task string fields. Each task includes a deliverable and a verification step. No commands or actions. Goal follows.\n"+req.Goal, nil)
	if err != nil {
		apiError(w, 502, errors.New("模型暂时无法拆解目标"))
		return
	}
	steps, err := parsePlannedSteps(raw)
	if err != nil {
		apiError(w, 502, err)
		return
	}
	if h.activeRoot() != root || ctx.Err() != nil {
		apiError(w, 409, errLibraryChanged)
		return
	}
	writeJSON(w, 200, map[string]any{"steps": steps})
}
