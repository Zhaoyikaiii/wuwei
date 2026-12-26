package index

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"iter"
	"maps"
	"math"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf8"
	"unique"
	"wuwei.local/app/internal/dbsql"
)

const (
	relationLinksTo = "links_to"
	relationParent  = "parent"
)

type EdgeFilter struct {
	IncludeRelations   []string `json:"include_relations,omitempty" jsonschema:"Only use these canonical relation names"`
	ExcludeRelations   []string `json:"exclude_relations,omitempty" jsonschema:"Skip these canonical relation names"`
	IncludeHierarchies []string `json:"include_hierarchies,omitempty" jsonschema:"Only use these schema hierarchy rule names"`
	ExcludeHierarchies []string `json:"exclude_hierarchies,omitempty" jsonschema:"Skip these schema hierarchy rule names"`
	IsHierarchy        *bool    `json:"is_hierarchy,omitempty" jsonschema:"Filter by whether an edge defines a hierarchy"`
}

func (f EdgeFilter) active() bool {
	return len(f.IncludeRelations)+len(f.ExcludeRelations)+len(f.IncludeHierarchies)+len(f.ExcludeHierarchies) > 0 || f.IsHierarchy != nil
}

type edgeKind struct {
	relation, hierarchy, scope string
	isHierarchy, isProperty    bool
}
type edgeMatch func(edgeKind) bool

func (m edgeMatch) allows(k edgeKind) bool { return m == nil || m(k) }
func (m edgeMatch) inTree(scope string) edgeMatch {
	if scope == "" {
		return m
	}
	return func(k edgeKind) bool { return k.scope == scope && m.allows(k) }
}
func (f EdgeFilter) matcher() edgeMatch {
	if !f.active() {
		return nil
	}
	set := func(ns []string) map[string]bool {
		m := make(map[string]bool, len(ns))
		for _, n := range ns {
			m[n] = true
		}
		return m
	}
	rel, exRel, hier, exHier := set(f.IncludeRelations), set(f.ExcludeRelations), set(f.IncludeHierarchies), set(f.ExcludeHierarchies)
	return func(k edgeKind) bool {
		return (f.IsHierarchy == nil || k.isHierarchy == *f.IsHierarchy) &&
			(len(rel) == 0 || rel[k.relation]) && !exRel[k.relation] && (len(hier) == 0 || hier[k.hierarchy]) && !exHier[k.hierarchy]
	}
}

type graphEdge struct {
	target string
	kind   unique.Handle[edgeKind]
}
type rawEvidence struct {
	origin, snippet string
	kind            unique.Handle[edgeKind]
}
type docNode struct {
	Node
	content      string
	contentHash  string
	lowerPath    string
	lowerTitle   string
	lowerAliases []string
	lowerContent string
	bodyStart    int
	bodyLowerOff int
	lineCount    int
	runeLen      uint32
	slashCount   uint16
	superseded   bool
	propMask     uint64
	aliases      []string
	tags         []string
	properties   map[string]any
	headings     []Heading
}
type propCol struct {
	byStr   map[string][]uint32
	byBool  [2][]uint32
	nums    []float64
	present []uint32
}
type graphSnap struct {
	revision     int64
	viewRevision int64
	stamp        [3]uint64
	stampValid   bool
	graphMetadata
	docs        []docNode
	avgRuneLen  float64
	trigramMu   sync.Mutex
	trigrams    map[uint32][]uint32
	cachedGraph atomic.Pointer[Graph]
}

// Immutable once published. Body-only edits can share the graph, evidence
// and filter indexes with readers of the previous snapshot.
type graphMetadata struct {
	folderHierarchies    []string
	supersessionRelation string
	properties           map[string]PropertyRule
	propNames            []string
	ordered              []string
	pathToID             map[string]uint32
	out, in              map[string][]graphEdge
	superseded           map[string]bool
	byTag                map[string][]uint32
	byEntity             map[string][]uint32
	propIdx              map[string]*propCol
	evidence             map[[2]string][]rawEvidence
	byOriginEv           map[string][]Evidence
	defaultActiveItems   []QueryItem
	defaultAllItems      []QueryItem
}

func prepDocText(d *docNode) {
	d.lowerPath = strings.ToLower(d.Path)
	d.lowerTitle = strings.ToLower(d.Title)
	if len(d.aliases) > 0 {
		d.lowerAliases = make([]string, 0, len(d.aliases))
		for _, a := range d.aliases {
			if la := strings.ToLower(strings.TrimSpace(a)); la != "" {
				d.lowerAliases = append(d.lowerAliases, la)
			}
		}
	}
	d.lowerContent = strings.ToLower(d.content)
	_, d.bodyStart = frontmatter(d.content)
	if d.bodyStart > 0 {
		if len(d.lowerContent) == len(d.content) {
			d.bodyLowerOff = d.bodyStart
		} else {
			d.bodyLowerOff = len(strings.ToLower(d.content[:d.bodyStart]))
		}
	}
	d.lineCount = countLines(d.content)
	d.runeLen = uint32(max(1, utf8.RuneCountInString(d.lowerContent)))
	d.slashCount = uint16(strings.Count(d.Path, "/"))
}

// 三元组仅用于筛选候选，最终命中由 keywordCandidates 逐项核对原文。
// 将键空间限制在 2^17 个桶，避免为每个低频中文片段单独分配倒排表。
const trigramBits = 17

func trigramBucket(key uint64) uint32 {
	return uint32(key * 0x9e3779b97f4a7c15 >> (64 - trigramBits))
}

func appendTrigrams(dst []uint32, s string) []uint32 {
	var r0, r1 rune
	n := 0
	for _, r := range s {
		switch n {
		case 0:
			r0, n = r, 1
		case 1:
			r1, n = r, 2
		default:
			key := uint64(r0) | uint64(r1)<<21 | uint64(r)<<42
			dst = append(dst, trigramBucket(key))
			r0, r1 = r1, r
		}
	}
	return dst
}
func (d *docNode) trigrams(buf []uint32) []uint32 {
	buf = appendTrigrams(buf[:0], d.lowerPath)
	buf = appendTrigrams(buf, d.lowerTitle)
	for _, a := range d.lowerAliases {
		buf = appendTrigrams(buf, a)
	}
	buf = appendTrigrams(buf, d.lowerContent)
	slices.Sort(buf)
	return slices.Compact(buf)
}

func (g *graphSnap) ensureTrigrams() map[uint32][]uint32 {
	g.trigramMu.Lock()
	defer g.trigramMu.Unlock()
	if g.trigrams == nil {
		g.buildTrigrams()
	}
	return g.trigrams
}

// Both keyword and live grep postings are sorted by document ID. A published
// graph may still have readers, so its posting slices must remain immutable.
func updatePostings(idx map[uint32][]uint32, id uint32, old, next []uint32, shared bool) {
	for len(old) > 0 || len(next) > 0 {
		if len(old) > 0 && len(next) > 0 && old[0] == next[0] {
			old, next = old[1:], next[1:]
			continue
		}
		var key uint32
		remove := len(next) == 0 || len(old) > 0 && old[0] < next[0]
		if remove {
			key, old = old[0], old[1:]
		} else {
			key, next = next[0], next[1:]
		}
		ids := idx[key]
		at, found := slices.BinarySearch(ids, id)
		if found != remove {
			continue
		}
		switch {
		case remove && len(ids) == 1:
			delete(idx, key)
		case remove && shared:
			idx[key] = slices.Concat(ids[:at], ids[at+1:])
		case remove:
			idx[key] = slices.Delete(ids, at, at+1)
		default:
			if shared {
				ids = slices.Clip(ids)
			}
			idx[key] = slices.Insert(ids, at, id)
		}
	}
}

func (g *graphSnap) reuseTrigrams(prev *graphSnap, changed map[string]bool) {
	// IDs are path ranks. An insertion, deletion or rename can renumber
	// every later document, so let the next query rebuild in that case.
	if len(changed) > 32 || !slices.Equal(g.ordered, prev.ordered) {
		return
	}
	prev.trigramMu.Lock()
	idx := prev.trigrams
	prev.trigramMu.Unlock()
	if idx == nil {
		return
	}
	g.trigrams = maps.Clone(idx)
	var before, after []uint32
	for p := range changed {
		id, ok := g.pathToID[p]
		if !ok {
			continue
		}
		before = prev.docs[id].trigrams(before)
		after = g.docs[id].trigrams(after)
		updatePostings(g.trigrams, id, before, after, true)
	}
}

func (g *graphSnap) buildTrigrams() {
	g.trigrams = buildPostings(len(g.docs), func(i int, buf []uint32) []uint32 {
		return g.docs[i].trigrams(buf)
	})
}

func buildPostings(n int, trigrams func(int, []uint32) []uint32) map[uint32][]uint32 {
	// 小库直接追加，避免为少量文件分配整个桶计数表。
	if n < 128 {
		idx := make(map[uint32][]uint32, n*32)
		var buf []uint32
		for i := range n {
			buf = trigrams(i, buf)
			for _, k := range buf {
				idx[k] = append(idx[k], uint32(i))
			}
		}
		return idx
	}
	workers := min(runtime.GOMAXPROCS(0), max(1, (n+255)/256))
	// 文档位置就是 ID，构建阶段只需保存去重后的桶号。
	keys := make([][]uint32, n)
	var wg sync.WaitGroup
	for w := range workers {
		wg.Go(func() {
			var buf []uint32
			for i := w; i < n; i += workers {
				buf = trigrams(i, buf)
				keys[i] = slices.Clone(buf)
			}
		})
	}
	wg.Wait()
	// 两遍扫描精确分配每个桶，避免逐次扩容和每个词条的哈希表写入。
	counts := make([]int, 1<<trigramBits)
	total, used := 0, 0
	for _, list := range keys {
		total += len(list)
		for _, k := range list {
			counts[k]++
		}
	}
	for _, n := range counts {
		if n > 0 {
			used++
		}
	}
	idx := make(map[uint32][]uint32, used)
	ids := make([]uint32, total)
	start := 0
	for k, size := range counts {
		if size > 0 {
			end := start + size
			idx[uint32(k)] = ids[start:end:end]
			counts[k] = start
			start = end
		}
	}
	for i, list := range keys {
		for _, k := range list {
			ids[counts[k]] = uint32(i)
			counts[k]++
		}
	}
	return idx
}
func (g *graphSnap) finalize(eagerTrigrams bool) {
	n := len(g.docs)
	g.ordered = make([]string, n)
	g.pathToID = make(map[string]uint32, n)
	g.in = make(map[string][]graphEdge, len(g.out))
	g.superseded = make(map[string]bool)
	g.byTag = make(map[string][]uint32)
	g.byEntity = make(map[string][]uint32)
	g.propNames = slices.Sorted(maps.Keys(g.properties))
	propBit := make(map[string]uint64, len(g.propNames))
	g.propIdx = make(map[string]*propCol, len(g.propNames))
	for i, k := range g.propNames {
		if i < 64 {
			propBit[k] = 1 << i
		}
		col := &propCol{}
		switch g.properties[k].Type {
		case "integer", "number":
			col.nums = make([]float64, n)
			for j := range col.nums {
				col.nums[j] = math.NaN()
			}
		case "boolean":
		default:
			col.byStr = make(map[string][]uint32)
		}
		g.propIdx[k] = col
	}
	for i := range g.docs {
		p := g.docs[i].Path
		g.ordered[i] = p
		g.pathToID[p] = uint32(i)
	}
	for _, p := range g.ordered {
		for _, e := range g.out[p] {
			g.in[e.target] = append(g.in[e.target], graphEdge{p, e.kind})
		}
	}
	if g.supersessionRelation != "" {
		for target, edges := range g.in {
			for _, e := range edges {
				if k := e.kind.Value(); e.target != target && k.isProperty && k.relation == g.supersessionRelation {
					g.superseded[target] = true
					break
				}
			}
		}
	}
	var totalRunes uint64
	g.defaultActiveItems = make([]QueryItem, 0, min(100, n))
	g.defaultAllItems = make([]QueryItem, 0, min(100, n))
	for i := range g.docs {
		d := &g.docs[i]
		id := uint32(i)
		d.superseded = g.superseded[d.Path]
		totalRunes += uint64(d.runeLen)
		ent := d.Entity
		if ent == "" {
			ent = "note"
		}
		g.byEntity[ent] = append(g.byEntity[ent], id)
		for _, t := range d.tags {
			g.byTag[t] = append(g.byTag[t], id)
		}
		var mask uint64
		for k, v := range d.properties {
			col := g.propIdx[k]
			if col == nil {
				continue
			}
			mask |= propBit[k]
			col.present = append(col.present, id)
			if col.nums != nil {
				if f, ok := v.(float64); ok {
					col.nums[i] = f
				}
			} else if col.byStr != nil {
				if s, ok := v.(string); ok {
					col.byStr[s] = append(col.byStr[s], id)
				}
			} else if b, ok := v.(bool); ok {
				if b {
					col.byBool[1] = append(col.byBool[1], id)
				} else {
					col.byBool[0] = append(col.byBool[0], id)
				}
			}
		}
		d.propMask = mask
		if len(g.defaultAllItems) < 100 {
			g.defaultAllItems = append(g.defaultAllItems, QueryItem{Hit: Hit{Path: d.Path, Title: d.Title, Score: 1, TotalLines: d.lineCount}})
		}
		if !d.superseded && len(g.defaultActiveItems) < 100 {
			g.defaultActiveItems = append(g.defaultActiveItems, QueryItem{Hit: Hit{Path: d.Path, Title: d.Title, Score: 1, TotalLines: d.lineCount}})
		}
	}
	if n > 0 {
		g.avgRuneLen = max(1, float64(totalRunes)/float64(n))
	} else {
		g.avgRuneLen = 1
	}
	g.evidence = make(map[[2]string][]rawEvidence)
	for _, list := range g.byOriginEv {
		for _, ev := range list {
			pair := [2]string{ev.Source, ev.Target}
			g.evidence[pair] = append(g.evidence[pair], rawEvidence{
				origin: ev.Origin, snippet: ev.Snippet, kind: unique.Make(edgeKind{relation: ev.Relation, hierarchy: ev.Hierarchy, scope: ev.TreeScope, isHierarchy: ev.Direction == "1"}),
			})
		}
	}
	if eagerTrigrams {
		g.buildTrigrams()
	}
}
func scanDocs(ctx context.Context, tx *sql.Tx, paths string) ([]docNode, error) {
	q := "SELECT path, title, entity, aliases, tags, properties, content, content_hash, headings FROM notes"
	var args []any
	if paths != "" {
		q += " WHERE path IN (SELECT value FROM json_each(?))"
		args = []any{paths}
	}
	q += " ORDER BY path"
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var docs []docNode
	for rows.Next() {
		var path, title, entity, aliases, tags, props, content, hash, headings string
		if err := rows.Scan(&path, &title, &entity, &aliases, &tags, &props, &content, &hash, &headings); err != nil {
			return nil, err
		}
		d := docNode{Node: Node{Path: path, Title: title, Entity: unique.Make(entity).Value()}, content: content, contentHash: hash}
		if aliases != "[]" {
			if err := json.Unmarshal([]byte(aliases), &d.aliases); err != nil {
				return nil, err
			}
		}
		if tags != "[]" {
			if err := json.Unmarshal([]byte(tags), &d.tags); err != nil {
				return nil, err
			}
		}
		if props != "{}" {
			if err := json.Unmarshal([]byte(props), &d.properties); err != nil {
				return nil, err
			}
			d.Status, _ = d.properties["status"].(string)
		}
		if headings != "[]" {
			if err := json.Unmarshal([]byte(headings), &d.headings); err != nil {
				return nil, err
			}
		}
		docs = append(docs, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	workers := min(runtime.GOMAXPROCS(0), max(1, (len(docs)+255)/256))
	if workers <= 1 {
		for i := range docs {
			prepDocText(&docs[i])
		}
	} else {
		var wg sync.WaitGroup
		chunk := (len(docs) + workers - 1) / workers
		for w := range workers {
			lo, hi := w*chunk, min(len(docs), (w+1)*chunk)
			if lo >= hi {
				break
			}
			wg.Add(1)
			go func(lo, hi int) {
				defer wg.Done()
				for i := lo; i < hi; i++ {
					prepDocText(&docs[i])
				}
			}(lo, hi)
		}
		wg.Wait()
	}
	return docs, nil
}
func scanEdgesAndEvidence(ctx context.Context, tx *sql.Tx, paths string) (map[string][]graphEdge, map[string][]Evidence, error) {
	eq, evq := dbsql.GraphEdges, dbsql.AllEvidence
	var args []any
	if paths != "" {
		eq, evq, args = dbsql.GraphEdgesFrom, dbsql.EvidenceFrom, []any{paths}
	}
	out := make(map[string][]graphEdge)
	rows, err := tx.QueryContext(ctx, eq, args...)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var src, dst string
		var k edgeKind
		if err := rows.Scan(&src, &dst, &k.relation, &k.hierarchy, &k.scope, &k.isHierarchy, &k.isProperty); err != nil {
			rows.Close()
			return nil, nil, err
		}
		out[src] = append(out[src], graphEdge{dst, unique.Make(k)})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	byOrigin := make(map[string][]Evidence)
	evRows, err := tx.QueryContext(ctx, evq, args...)
	if err != nil {
		return nil, nil, err
	}
	for evRows.Next() {
		var e Evidence
		var hier bool
		if err := evRows.Scan(&e.Source, &e.Target, &e.Relation, &e.Hierarchy, &e.TreeScope, &hier, &e.Snippet, &e.Origin); err != nil {
			evRows.Close()
			return nil, nil, err
		}
		if hier {
			e.Direction = "1"
		}
		byOrigin[e.Origin] = append(byOrigin[e.Origin], e)
	}
	evRows.Close()
	return out, byOrigin, evRows.Err()
}
func loadGraph(ctx context.Context, tx *sql.Tx, eagerTrigrams bool) (*graphSnap, error) {
	g := &graphSnap{}
	var err error
	if g.docs, err = scanDocs(ctx, tx, ""); err != nil {
		return nil, err
	}
	if g.out, g.byOriginEv, err = scanEdgesAndEvidence(ctx, tx, ""); err != nil {
		return nil, err
	}
	vault, err := dbsql.New(tx).BoundVault(ctx)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		rules, err := compileSchema(nil)
		if err != nil {
			return nil, err
		}
		g.folderHierarchies = rules.folders
	case err != nil:
		return nil, err
	default:
		g.revision = vault.GraphRevision
		g.supersessionRelation = vault.SupersessionRelation
		if err := json.Unmarshal([]byte(vault.FolderHierarchies), &g.folderHierarchies); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(vault.PropertySchema), &g.properties); err != nil {
			return nil, err
		}
	}
	g.finalize(eagerTrigrams)
	return g, nil
}
func (g *graphSnap) withTextEdits(docs []docNode, ev map[string][]Evidence) *graphSnap {
	for i := range docs {
		d := &docs[i]
		old := &g.docs[g.pathToID[d.Path]]
		if d.Node != old.Node || !slices.Equal(d.tags, old.tags) || !reflect.DeepEqual(d.properties, old.properties) ||
			!slices.Equal(ev[d.Path], g.byOriginEv[d.Path]) {
			return nil
		}
		d.propMask, d.superseded = old.propMask, old.superseded
	}
	next := &graphSnap{graphMetadata: g.graphMetadata, docs: slices.Clone(g.docs)}
	for _, d := range docs {
		next.docs[g.pathToID[d.Path]] = d
	}
	var total uint64
	for i := range next.docs {
		total += uint64(next.docs[i].runeLen)
	}
	next.avgRuneLen = float64(total) / float64(max(1, len(next.docs)))
	return next
}

func (s *Store) commitGraph(ctx context.Context, tx *sql.Tx, changed map[string]bool, refresh bool, revision int64) (bool, error) {
	prev := s.snap.Load()
	reload := refresh || len(changed) > 32 && len(changed) > len(prev.docs)/2
	var next *graphSnap
	var topology bool
	if reload {
		var err error
		if next, err = loadGraph(ctx, tx, true); err != nil {
			return false, err
		}
		topology = next.supersessionRelation != prev.supersessionRelation || !slices.Equal(next.folderHierarchies, prev.folderHierarchies) ||
			!slices.Equal(next.ordered, prev.ordered) || !maps.EqualFunc(next.out, prev.out, slices.Equal[[]graphEdge])
	} else {
		paths, err := dbsql.PathList(changed)
		if err != nil {
			return false, err
		}
		updDocs, err := scanDocs(ctx, tx, paths)
		if err != nil {
			return false, err
		}
		updOut, updEv, err := scanEdgesAndEvidence(ctx, tx, paths)
		if err != nil {
			return false, err
		}
		topology = len(updDocs) != len(changed)
		nodesChanged := false
		for _, d := range updDocs {
			id, exists := prev.pathToID[d.Path]
			nodesChanged = nodesChanged || !exists || d.Node != prev.docs[id].Node
			topology = topology || !exists || !slices.Equal(prev.out[d.Path], updOut[d.Path])
		}
		if !topology {
			next = prev.withTextEdits(updDocs, updEv)
		}
		if next == nil {
			updMap := make(map[string]docNode, len(updDocs))
			for _, d := range updDocs {
				updMap[d.Path] = d
			}
			merged := make([]docNode, 0, len(prev.docs)+len(updDocs))
			for i := range prev.docs {
				p := prev.docs[i].Path
				if !changed[p] {
					merged = append(merged, prev.docs[i])
				} else if d, ok := updMap[p]; ok {
					merged = append(merged, d)
					delete(updMap, p)
				}
			}
			for _, d := range updMap {
				merged = append(merged, d)
			}
			slices.SortFunc(merged, func(a, b docNode) int { return strings.Compare(a.Path, b.Path) })
			out := maps.Clone(prev.out)
			byEv := maps.Clone(prev.byOriginEv)
			for p := range changed {
				delete(out, p)
				delete(byEv, p)
			}
			maps.Copy(out, updOut)
			maps.Copy(byEv, updEv)
			next = &graphSnap{docs: merged, graphMetadata: graphMetadata{
				folderHierarchies: prev.folderHierarchies, supersessionRelation: prev.supersessionRelation,
				properties: prev.properties, out: out, byOriginEv: byEv,
			}}
			next.finalize(false)
		}
		// Editing the text around a link can change its evidence without
		// changing any of the nodes or edges sent to the canvas.
		if !topology && !nodesChanged {
			next.viewRevision = prev.viewRevision
			next.cachedGraph.Store(prev.cachedGraph.Load())
		}
		next.reuseTrigrams(prev, changed)
	}
	next.revision = revision
	if err := tx.Commit(); err != nil {
		return false, err
	}
	s.shm.Bump()
	s.publishGraph(ctx, next)
	return topology, nil
}
func (g *graphSnap) adjacent(path string, matches edgeMatch) iter.Seq2[string, EdgeDirection] {
	return func(yield func(string, EdgeDirection) bool) {
		consume := func(edges []graphEdge, peer string) ([]graphEdge, bool) {
			ok := false
			for len(edges) > 0 && edges[0].target == peer {
				ok = ok || matches.allows(edges[0].kind.Value())
				edges = edges[1:]
			}
			return edges, ok
		}
		out, in := g.out[path], g.in[path]
		for len(out) > 0 || len(in) > 0 {
			peer := ""
			if len(in) == 0 || (len(out) > 0 && out[0].target < in[0].target) {
				peer = out[0].target
			} else {
				peer = in[0].target
			}
			var inc, outg bool
			in, inc = consume(in, peer)
			out, outg = consume(out, peer)
			if peer == path || (!inc && !outg) {
				continue
			}
			dir := EdgeBoth
			if !inc {
				dir = EdgeOut
			} else if !outg {
				dir = EdgeIn
			}
			if !yield(peer, dir) {
				return
			}
		}
	}
}

var ErrInvalidQuery = errors.New("invalid query")

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidQuery, fmt.Sprintf(format, args...))
}

type ScopeSpec struct {
	Anchors     []string         `json:"anchors,omitempty" jsonschema:"Vault-relative note paths. To scope a view to a project, pass its project note path and omit direction to include descendants."`
	Direction   ScopeDirection   `json:"direction,omitempty" jsonschema:"Traversal from anchors: self, ancestors, descendants, siblings, neighbors, outgoing or incoming. Use descendants for project tasks."`
	Combine     ScopeCombination `json:"combine,omitempty"`
	TreeScope   string           `json:"tree_scope,omitempty"`
	Folder      string           `json:"folder,omitempty" jsonschema:"Vault-relative directory, including subfolders. A trailing slash is optional. No anchors or direction needed."`
	MaxDepth    int              `json:"max_depth,omitempty"`
	IncludeSelf bool             `json:"include_self,omitempty"`
	EdgeFilter
}

func (s *Store) ResolveScope(spec ScopeSpec) (map[string]int, error) {
	g, err := s.ensureFresh(context.Background())
	if err != nil {
		g = s.snap.Load()
	}
	return g.scope(context.Background(), spec)
}
func validFolder(p string) bool { return fs.ValidPath(p) && !strings.Contains(p, "\\") }
func (g *graphSnap) folderRange(folder string) (lo, hi int, baseSlashes uint16) {
	if folder == "." {
		return 0, len(g.ordered), 0
	}
	lo, _ = slices.BinarySearch(g.ordered, folder+"/")
	hi, _ = slices.BinarySearch(g.ordered, folder+"0")
	return lo, hi, uint16(strings.Count(folder, "/") + 1)
}
func folderDistance(folder, p string) (int, bool) {
	rel := p
	if folder != "." {
		var ok bool
		if rel, ok = strings.CutPrefix(p, folder+"/"); !ok {
			return 0, false
		}
	}
	return strings.Count(rel, "/") + 1, true
}
func (g *graphSnap) folderPaths(folder string, maxDepth int) map[string]int {
	lo, hi, base := g.folderRange(folder)
	res := make(map[string]int, hi-lo)
	for i := lo; i < hi; i++ {
		d := int(g.docs[i].slashCount-base) + 1
		if maxDepth == 0 || d <= maxDepth {
			res[g.docs[i].Path] = d
		}
	}
	return res
}
func (g *graphSnap) scope(ctx context.Context, spec ScopeSpec) (map[string]int, error) {
	if spec.Combine != "" && spec.Combine != ScopeUnion && spec.Combine != ScopeIntersect {
		return nil, invalid("unknown scope combination %q", spec.Combine)
	}
	if spec.MaxDepth < 0 {
		return nil, invalid("negative max_depth")
	}
	if spec.Direction == "" {
		spec.Direction = ScopeSelf
	}
	switch spec.Direction {
	case ScopeSelf, ScopeAncestors, ScopeDescendants, ScopeSiblings, ScopeNeighbors, ScopeOutgoing, ScopeIncoming:
	default:
		return nil, invalid("unknown scope direction %q", spec.Direction)
	}
	if len(spec.Anchors) == 0 && (spec.Direction != ScopeSelf || spec.Combine != "" || spec.TreeScope != "") {
		return nil, invalid("scope traversal requires anchors")
	}
	if spec.Folder != "" {
		folder := strings.TrimSuffix(spec.Folder, "/")
		if len(g.folderHierarchies) == 0 || !validFolder(folder) {
			return nil, invalid("invalid or disabled folder scope %q", spec.Folder)
		}
		spec.Folder = folder
	}
	matches := spec.EdgeFilter.matcher()
	folderScope := slices.Contains(g.folderHierarchies, spec.TreeScope)
	treeMatches := matches.inTree(spec.TreeScope)
	var result map[string]int
	for _, p := range spec.Anchors {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var part map[string]int
		if folderScope {
			p = strings.TrimSuffix(p, "/")
			if spec.Direction != ScopeDescendants || !validFolder(p) {
				return nil, invalid("filesystem hierarchy %q requires directory anchors and descendants", spec.TreeScope)
			}
			part = map[string]int{}
			if matches.allows(edgeKind{hierarchy: spec.TreeScope, isHierarchy: true}) {
				part = g.folderPaths(p, spec.MaxDepth)
			}
		} else {
			if _, ok := g.pathToID[p]; !ok {
				return nil, fmt.Errorf("%s: %w", p, sql.ErrNoRows)
			}
			var err error
			if part, err = g.reachable(ctx, p, spec, treeMatches); err != nil {
				return nil, err
			}
		}
		if result == nil {
			result = part
			continue
		}
		if spec.Combine == ScopeIntersect {
			for k, d := range result {
				if other, ok := part[k]; !ok {
					delete(result, k)
				} else {
					result[k] = min(d, other)
				}
			}
		} else {
			for k, d := range part {
				if old, ok := result[k]; !ok || d < old {
					result[k] = d
				}
			}
		}
	}
	if spec.Folder != "" {
		if result == nil {
			return g.folderPaths(spec.Folder, spec.MaxDepth), nil
		}
		for p := range result {
			if _, ok := folderDistance(spec.Folder, p); !ok {
				delete(result, p)
			}
		}
	}
	return result, nil
}
func (g *graphSnap) step(id string, dir ScopeDirection, matches edgeMatch) iter.Seq[string] {
	return func(yield func(string) bool) {
		if dir == ScopeNeighbors {
			for p := range g.adjacent(id, matches) {
				if !yield(p) {
					return
				}
			}
			return
		}
		hierOnly := dir == ScopeAncestors || dir == ScopeDescendants
		edges := g.out[id]
		if dir == ScopeDescendants || dir == ScopeIncoming {
			edges = g.in[id]
		}
		var seen map[string]bool
		for _, e := range edges {
			k := e.kind.Value()
			if (hierOnly && !k.isHierarchy) || !matches.allows(k) {
				continue
			}
			if !hierOnly {
				if seen == nil {
					seen = map[string]bool{}
				}
				if seen[e.target] {
					continue
				}
				seen[e.target] = true
			}
			if !yield(e.target) {
				return
			}
		}
	}
}
func (g *graphSnap) reachable(ctx context.Context, start string, s ScopeSpec, matches edgeMatch) (map[string]int, error) {
	res := map[string]int{}
	if s.Direction == ScopeSelf || s.IncludeSelf {
		res[start] = 0
	}
	if s.Direction == ScopeSelf {
		return res, nil
	}
	if s.Direction == ScopeSiblings {
		if s.MaxDepth == 0 || s.MaxDepth >= 2 {
			for parent := range g.step(start, ScopeAncestors, matches) {
				for child := range g.step(parent, ScopeDescendants, matches) {
					if child != start {
						res[child] = 2
					}
				}
			}
		}
		return res, ctx.Err()
	}
	lim := s.MaxDepth
	if lim == 0 && (s.Direction == ScopeNeighbors || s.Direction == ScopeOutgoing || s.Direction == ScopeIncoming) {
		lim = 1
	}
	if lim == 0 {
		lim = len(g.docs)
	}
	g.walk(ctx, start, s.Direction, lim, matches, true, func(_, peer string, depth int) bool {
		res[peer] = depth
		return true
	})
	return res, ctx.Err()
}
func (g *graphSnap) walk(ctx context.Context, start string, dir ScopeDirection, limit int, matches edgeMatch, includeSuperseded bool, visit func(string, string, int) bool) {
	queue := []string{start}
	seen := map[string]bool{start: true}
	for depth := 1; len(queue) > 0 && depth <= limit; depth++ {
		var next []string
		for _, p := range queue {
			if ctx.Err() != nil {
				return
			}
			for peer := range g.step(p, dir, matches) {
				if seen[peer] || (!includeSuperseded && g.superseded[peer]) {
					continue
				}
				if !visit(p, peer, depth) {
					return
				}
				seen[peer] = true
				if depth < limit {
					next = append(next, peer)
				}
			}
		}
		queue = next
	}
}
