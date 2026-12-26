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

// Ready checks the current note version and all prerequisites immediately
// before a queued assignment leaves the local assistant.
func (p ProjectList) Ready(name, version string) bool {
	states := map[string]string{}
	var item *ProjectTask
	for i := range p.Tasks {
		t := &p.Tasks[i]
		states[t.Path] = t.Value
		if t.Path == name {
			item = t
		}
	}
	return item != nil && version != "" && item.ContentHash == version && item.Value != "done" && !item.Unresolved &&
		!slices.ContainsFunc(item.Dependencies, func(dep string) bool { return states[dep] != "done" })
}
