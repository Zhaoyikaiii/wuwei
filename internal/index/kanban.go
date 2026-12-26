package index

import (
	"cmp"
	"context"
	"fmt"
	"strings"

	"gopkg.in/yaml.v3"
)

type BoardRequest struct {
	View      ViewRequest `json:"view"`
	Field     string      `json:"field,omitempty"`
	AllValues bool        `json:"all_values,omitempty"`
	Fields    []string    `json:"fields,omitempty"`
}

type BoardItem struct {
	ContentHash string            `json:"content_hash,omitempty"`
	Path        string            `json:"path"`
	Title       string            `json:"title"`
	Entity      string            `json:"entity"`
	Value       string            `json:"value"`
	Fields      map[string]string `json:"fields,omitempty"`
}

// TaskCards projects status and the matching edit version from a single
// snapshot. A task need not appear in a saved view to be followed.
func (s *Store) TaskCards(ctx context.Context, include func(Node) bool) ([]BoardItem, error) {
	g, err := s.ensureFresh(ctx)
	if err != nil {
		return nil, err
	}
	items := []BoardItem{}
	for _, id := range g.byEntity["task"] {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		d := &g.docs[id]
		if !d.superseded && include(d.Node) {
			items = append(items, BoardItem{Path: d.Path, Title: d.Title, Entity: d.Entity, Value: d.Status, ContentHash: d.contentHash})
		}
	}
	return items, nil
}

// queryProperties 合并全库同名属性，分组时还需确认该视图能覆盖声明枚举的实体或目录。
func (s *Schema) boardFieldAllowed(v ViewRule, key string) bool {
	if key == "kind" || s.queryProperties[key].Type != "enum" {
		return false
	}
	if _, ok := s.Properties[key]; ok {
		return true
	}
	overlaps := func(dir string) bool { return pathInDir(v.Folder, dir) || pathInDir(dir, v.Folder) }
	for _, scope := range s.scopedProperties {
		if _, ok := scope.Properties[key]; ok && overlaps(scope.Dir) {
			return true
		}
	}
	for _, e := range s.Entities {
		if _, ok := e.Properties[key]; ok && (v.Entity == "" || v.Entity == e.Entity) && overlaps(e.ScopeDir) {
			return true
		}
	}
	return false
}

// 不符合枚举的旧标量不在类型索引中。仅当快照头部含该键时读取原值，
// 用于移列前校验，避免把已有值当成空字段。
func boardValue(d *docNode, key string) string {
	if value, ok := d.properties[key].(string); ok {
		return value
	}
	if !strings.Contains(d.lowerContent[:d.bodyLowerOff], key) {
		return ""
	}
	header, _ := frontmatter(d.content)
	var raw map[string]any
	if yaml.Unmarshal([]byte(header), &raw) != nil {
		return ""
	}
	for k, v := range raw {
		if normalizeKey(k) == key {
			switch v.(type) {
			case string, bool, int, uint64, float64:
				return fmt.Sprint(v)
			}
		}
	}
	return ""
}

// 看板与列表共用同一份索引快照，避免为每张卡片重新读取 Markdown。
func (s *Store) BoardItems(ctx context.Context, root string, req BoardRequest) ([]BoardItem, error) {
	paths, g, err := s.viewMatches(ctx, root, req.View, &req)
	if err != nil {
		return nil, err
	}
	key := req.Field
	if g.properties[key].Type != "enum" {
		return nil, invalid("board needs an indexed enum property: %q", key)
	}
	items := make([]BoardItem, 0, len(paths))
	fields := map[string]bool{}
	for _, field := range req.Fields {
		field = normalizeKey(field)
		if _, ok := g.properties[field]; ok && field != key {
			fields[field] = true
		}
	}
	for _, path := range paths {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		id, ok := g.pathToID[path]
		if !ok {
			return nil, invalid("unknown note %q", path)
		}
		d := &g.docs[id]
		item := BoardItem{Path: path, Title: d.Title, Entity: d.Entity, Value: boardValue(d, key), ContentHash: d.contentHash}
		for field := range fields {
			if v, ok := d.properties[field]; ok {
				if item.Fields == nil {
					item.Fields = map[string]string{}
				}
				item.Fields[field] = fmt.Sprint(viewValue(g.properties[field], v))
			}
		}
		items = append(items, item)
	}
	return items, nil
}

func (v *ViewRule) compileBoardLayout() error {
	if v.Layout != "" && v.Layout != "list" && v.Layout != "kanban" {
		return fmt.Errorf("view %q: unknown layout %q", v.Name, v.Layout)
	}
	v.GroupBy = normalizeKey(v.GroupBy)
	if v.Layout == "kanban" && v.GroupBy == "" {
		v.GroupBy = "status"
	}
	if v.GroupBy == "kind" || (v.GroupBy != "" && !fieldName.MatchString(v.GroupBy)) {
		return fmt.Errorf("view %q: group_by requires an enum property, got %q", v.Name, v.GroupBy)
	}
	for i, key := range v.CardFields {
		key = normalizeKey(key)
		if !fieldName.MatchString(key) {
			return fmt.Errorf("view %q: invalid card field %q", v.Name, key)
		}
		v.CardFields[i] = key
	}
	return nil
}

// The request owns this copy of the loaded view. AllValues only loosens
// the selected grouping field and never changes the shared view on disk.
func (board *BoardRequest) configure(v *ViewRule, rules *Schema) error {
	board.Field = cmp.Or(normalizeKey(board.Field), v.GroupBy)
	if !rules.boardFieldAllowed(*v, board.Field) {
		return invalid("view %q: board needs an enum property in scope: %q", v.Name, board.Field)
	}
	if board.Fields == nil {
		board.Fields = v.CardFields
	}
	if board.AllValues {
		delete(v.Where, board.Field)
	}
	return nil
}
