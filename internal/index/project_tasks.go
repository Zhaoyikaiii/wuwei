package index

import (
	"context"
	"os"
	"slices"
)

// ProjectTask is a read-only projection. Inaccessible prerequisites block
// scheduling without exposing the hidden note's path or title.
type ProjectTask struct {
	BoardItem
	Project      string   `json:"project,omitempty"`
	Dependencies []string `json:"dependencies,omitempty"`
	Unresolved   bool     `json:"unresolved,omitempty"`
	Modified     int64    `json:"modified,omitempty"`
}

type ProjectList struct {
	Tasks    []ProjectTask     `json:"tasks"`
	Projects map[string]string `json:"projects"`
}

// InvalidTaskDraft runs the same entity matching as indexing, even when
// lint enforcement is disabled. It does not create files or directories.
func InvalidTaskDraft(ctx context.Context, root string, notes []CreateRequest) (string, error) {
	return withVault(root, func(_ *os.Root, rules *Schema) (string, error) {
		for _, note := range notes {
			if err := ctx.Err(); err != nil {
				return "", err
			}
			if note.Content == nil || validateNotePath(note.Path) != nil {
				return "", ErrInvalidEdit
			}
			if rules.IsIgnored(note.Path) || rules.parseNote(note.Path, []byte(*note.Content), false).note.Entity != "task" {
				return note.Path, nil
			}
		}
		return "", nil
	})
}

func (s *Store) ProjectTasks(ctx context.Context, root string, dates bool, allow func(string) bool) (ProjectList, error) {
	result := ProjectList{Tasks: []ProjectTask{}, Projects: map[string]string{}}
	g, err := s.ensureFresh(ctx)
	if err != nil {
		return result, err
	}
	var dir *os.Root
	if dates {
		dir, err = os.OpenRoot(root)
		if err != nil {
			return result, err
		}
		defer dir.Close()
	}
	for _, id := range g.byEntity["project"] {
		d := &g.docs[id]
		if !d.superseded && allow(d.Path) {
			result.Projects[d.Path] = d.Title
		}
	}
	missing := map[string]bool{}
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT CASE WHEN source='' THEN origin ELSE source END FROM links WHERE relation='depends_on' AND target=''`)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return result, err
		}
		missing[name] = true
	}
	if err := rows.Err(); err != nil {
		return result, err
	}
	visible := map[string]bool{}
	for _, id := range g.byEntity["task"] {
		d := &g.docs[id]
		if !d.superseded && allow(d.Path) {
			visible[d.Path] = true
		}
	}
	for _, id := range g.byEntity["task"] {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		d := &g.docs[id]
		if !visible[d.Path] {
			continue
		}
		t := ProjectTask{BoardItem: BoardItem{Path: d.Path, Title: d.Title, Entity: d.Entity, Value: d.Status, ContentHash: d.contentHash}, Unresolved: missing[d.Path]}
		for _, e := range g.out[d.Path] {
			switch e.kind.Value().relation {
			case "belongs_to":
				if _, ok := result.Projects[e.target]; ok && t.Project == "" {
					t.Project = e.target
				}
			case "depends_on":
				if !visible[e.target] {
					t.Unresolved = true
				} else if !slices.Contains(t.Dependencies, e.target) {
					t.Dependencies = append(t.Dependencies, e.target)
				}
			}
		}
		if dates {
			if at, _, err := reviewDate(dir, *d); err == nil {
				t.Modified = at.UnixMilli()
			}
		}
		result.Tasks = append(result.Tasks, t)
	}
	return result, nil
}

func (p ProjectList) ByPath() map[string]*ProjectTask {
	tasks := make(map[string]*ProjectTask, len(p.Tasks))
	for i := range p.Tasks {
		tasks[p.Tasks[i].Path] = &p.Tasks[i]
	}
	return tasks
}

func (t *ProjectTask) Waiting(tasks map[string]*ProjectTask) bool {
	return t.Unresolved || slices.ContainsFunc(t.Dependencies, func(dep string) bool {
		return tasks[dep] == nil || tasks[dep].Value != "done"
	})
}

func (t *ProjectTask) ready(tasks map[string]*ProjectTask, version string) bool {
	return t != nil && version != "" && t.ContentHash == version && t.Value != "done" && !t.Waiting(tasks)
}

func (p ProjectList) Ready(name, version string) bool {
	tasks := p.ByPath()
	return tasks[name].ready(tasks, version)
}

// Match the exact snapshot that supplied the prerequisite states. The index
// can lag an external save or deletion, even immediately after a query.
func (p ProjectList) ReadyOnDisk(ctx context.Context, root, name, version string) bool {
	tasks := p.ByPath()
	item := tasks[name]
	if !item.ready(tasks, version) {
		return false
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return false
	}
	defer dir.Close()
	current := func(t *ProjectTask) bool {
		if ctx.Err() != nil {
			return false
		}
		_, _, err := readEditableNote(dir, t.Path, t.ContentHash, nil)
		return err == nil
	}
	for _, dep := range item.Dependencies {
		if !current(tasks[dep]) {
			return false
		}
	}
	return current(item)
}
