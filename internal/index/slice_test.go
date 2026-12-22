package index

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestLargeLectureSearchSectionsAndSlicing(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "examples", "CS329Z", "lectures", "01.Agent-Architecture.md"))
	if err != nil {
		t.Fatalf("read CS329Z lecture fixture: %v", err)
	}
	s, root := fixture(t)
	write(t, root, "lectures/01.Agent-Architecture.md", string(raw))
	syncNow(t, s, root)

	ctx := t.Context()
	res, err := s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "ReAct"}, nil)
	if err != nil || len(res.Items) != 1 {
		t.Fatalf("query ReAct: %+v, err=%v", res, err)
	}
	hit := res.Items[0]
	if hit.TotalLines < 1000 {
		t.Fatalf("expected >1000 total_lines, got %d", hit.TotalLines)
	}
	if hit.MatchCount < 5 {
		t.Fatalf("expected multiple matches, got %d", hit.MatchCount)
	}
	if len(hit.Matches) < 2 {
		t.Fatalf("expected multi-section matches, got %+v", hit.Matches)
	}
	if len(hit.HeadingPath) < 2 || !strings.Contains(hit.HeadingPath[len(hit.HeadingPath)-1], "ReAct") {
		t.Fatalf("expected primary hit to prioritize a ReAct heading section, got path=%v line=%d", hit.HeadingPath, hit.Line)
	}
	if hit.SectionStart <= 0 || hit.SectionEnd < hit.SectionStart || hit.Line < hit.SectionStart || hit.Line > hit.SectionEnd {
		t.Fatalf("invalid section range L%d-%d for line %d", hit.SectionStart, hit.SectionEnd, hit.Line)
	}

	full, err := s.Note(ctx, "lectures/01.Agent-Architecture.md")
	if err != nil {
		t.Fatal(err)
	}
	// Windowed read from hit coordinates should return a small slice while preserving full ContentHash.
	window, err := s.NoteSlice(ctx, hit.Path, NoteSliceRequest{FromLine: hit.SectionStart, ToLine: hit.SectionEnd})
	if err != nil {
		t.Fatal(err)
	}
	if !window.Truncated || window.TotalLines != full.TotalLines || window.FromLine != hit.SectionStart || window.ToLine != hit.SectionEnd {
		t.Fatalf("unexpected window metadata: %+v", window)
	}
	if window.ContentHash != full.ContentHash {
		t.Fatalf("sliced read changed ContentHash: got %s want %s", window.ContentHash, full.ContentHash)
	}
	if len(window.Content) == 0 || len(window.Content) > len(full.Content)/10 {
		t.Fatalf("expected compact slice, got %d bytes vs full %d bytes", len(window.Content), len(full.Content))
	}
	if !strings.Contains(full.Content, window.Content) {
		t.Fatalf("sliced window is not a verbatim substring of full note")
	}

	// Section read by H2 heading includes its nested H3/H4 subsections and stops before the next H2.
	sec, err := s.NoteSlice(ctx, hit.Path, NoteSliceRequest{Section: "六、记忆：经验、知识与技能分别怎样保存？"})
	if err != nil {
		t.Fatal(err)
	}
	if !sec.Truncated || !strings.Contains(sec.Content, "### 6.3 情景记忆") || !strings.Contains(sec.Content, "#### 读写机制与一次检索计算") || strings.Contains(sec.Content, "## 七、工具") {
		t.Fatalf("unexpected section slice L%d-%d (len=%d)", sec.FromLine, sec.ToLine, len(sec.Content))
	}

	// Breadcrumb path read for a nested H3 section.
	sub, err := s.NoteSlice(ctx, hit.Path, NoteSliceRequest{
		Section: "Agent Architecture > 六、记忆：经验、知识与技能分别怎样保存？ > 6.3 情景记忆：事件流与相关性检索",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(sub.Content, "#### 读写机制与一次检索计算") || strings.Contains(sub.Content, "### 6.4") {
		t.Fatalf("unexpected nested section slice L%d-%d", sub.FromLine, sub.ToLine)
	}
}

func TestNoteSliceEdgeCases(t *testing.T) {
	s, root := fixture(t)
	doc := strings.Join([]string{
		"---",
		"tags: [demo]",
		"---",
		"# Guide",
		"Intro text.",
		"## Part A",
		"Alpha line.",
		"### Examples",
		"Example A.",
		"## Part B",
		"Beta line.",
		"### Examples",
		"Example B.",
		"",
	}, "\n")
	write(t, root, "Guide.md", doc)
	write(t, root, "Empty.md", "")
	syncNow(t, s, root)
	ctx := t.Context()

	full, err := s.Note(ctx, "Guide.md")
	if err != nil {
		t.Fatal(err)
	}
	if full.TotalLines != 13 || full.Truncated {
		t.Fatalf("unexpected full note: total=%d truncated=%v", full.TotalLines, full.Truncated)
	}

	// Exact partitioning: slice(1..k) + slice(k+1..n) == full content.
	left, err := s.NoteSlice(ctx, "Guide.md", NoteSliceRequest{FromLine: 1, ToLine: 6})
	if err != nil {
		t.Fatal(err)
	}
	right, err := s.NoteSlice(ctx, "Guide.md", NoteSliceRequest{FromLine: 7, ToLine: 99}) // clamps ToLine
	if err != nil {
		t.Fatal(err)
	}
	if right.ToLine != 13 || left.Content+right.Content != full.Content {
		t.Fatalf("partition mismatch: left+right != full (right.ToLine=%d)", right.ToLine)
	}

	// Fragment alias and leading hashes work.
	frag, err := s.NoteSlice(ctx, "Guide.md", NoteSliceRequest{Fragment: "#part-a"})
	if err != nil {
		t.Fatal(err)
	}
	if frag.FromLine != 6 || frag.ToLine != 9 || !strings.Contains(frag.Content, "Example A.") || strings.Contains(frag.Content, "Part B") {
		t.Fatalf("fragment slice: %+v", frag)
	}

	// Duplicate heading name returns an ambiguous error, resolved via breadcrumb path.
	if _, err := s.NoteSlice(ctx, "Guide.md", NoteSliceRequest{Section: "Examples"}); !errors.Is(err, ErrInvalidQuery) || !strings.Contains(err.Error(), "ambiguous") {
		t.Fatalf("expected ambiguous error, got %v", err)
	}
	disamb, err := s.NoteSlice(ctx, "Guide.md", NoteSliceRequest{Section: "Part B > Examples"})
	if err != nil {
		t.Fatal(err)
	}
	if disamb.FromLine != 12 || disamb.ToLine != 13 || !strings.Contains(disamb.Content, "Example B.") {
		t.Fatalf("disambiguated slice: %+v", disamb)
	}

	// Section intersected with from_line/to_line.
	sub, err := s.NoteSlice(ctx, "Guide.md", NoteSliceRequest{Section: "## Part A", FromLine: 7, ToLine: 8})
	if err != nil {
		t.Fatal(err)
	}
	if sub.FromLine != 7 || sub.ToLine != 8 || sub.Content != "Alpha line.\n### Examples\n" {
		t.Fatalf("intersected slice: %+v", sub)
	}

	// Error cases.
	for _, bad := range []NoteSliceRequest{
		{FromLine: -1},
		{ToLine: -2},
		{FromLine: 10, ToLine: 5},
		{FromLine: 50},
		{Section: "Missing"},
		{Section: "Part A", Fragment: "Part B"},
		{Section: "Part A", FromLine: 10, ToLine: 12},
	} {
		if _, err := s.NoteSlice(ctx, "Guide.md", bad); !errors.Is(err, ErrInvalidQuery) {
			t.Fatalf("expected invalid query for %+v, got %v", bad, err)
		}
	}
	if _, err := s.NoteSlice(ctx, "Empty.md", NoteSliceRequest{FromLine: 1}); !errors.Is(err, ErrInvalidQuery) {
		t.Fatalf("expected invalid query on empty note, got %v", err)
	}
}

func TestMultiTermKeywordQuotedPhrasesAndFallback(t *testing.T) {
	s, root := fixture(t)
	write(t, root, "conn.md", "# Redis Pool\n\n## Overview\nRedis 连接池在高并发下出现 timeout 问题。\n\n## Details\n缓存系统在热点 key 下可能出现锁竞争。\n")
	write(t, root, "exact.md", "# Exact\n\nWe hit a redis timeout during failover and then retry succeeded.\n")
	write(t, root, "only_redis.md", "# Only Redis\n\nRedis is an in-memory data store.\n")
	write(t, root, "multi_sec.md", "# Multi Section\n\n## Sec A\nredis redis redis\n\n## Sec B\ntimeout timeout timeout\n\n## Sec C\nredis connection hit timeout here\n")
	syncNow(t, s, root)
	ctx := t.Context()

	// Non-contiguous multi-term AND (English + Chinese).
	res, err := s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "redis timeout"}, nil)
	if err != nil || res.Fallback != "" {
		t.Fatalf("redis timeout: %+v, err=%v", res, err)
	}
	paths := mapSlice(res.Items, func(it QueryItem) string { return it.Path })
	if !slices.Contains(paths, "conn.md") || !slices.Contains(paths, "exact.md") || !slices.Contains(paths, "multi_sec.md") || slices.Contains(paths, "only_redis.md") {
		t.Fatalf("unexpected AND paths: %v", paths)
	}
	// Exact contiguous phrase gets a boost over scattered terms; multi_sec prioritizes Sec C (both terms).
	for _, it := range res.Items {
		if it.Path == "multi_sec.md" {
			if !slices.Equal(it.HeadingPath, []string{"Multi Section", "Sec C"}) {
				t.Fatalf("expected Sec C (contains both terms) to win primary hit, got %+v", it)
			}
			if len(it.Matches) != 3 {
				t.Fatalf("expected 3 section matches in multi_sec.md, got %+v", it.Matches)
			}
		}
	}

	// Short CJK multi-term AND (2-rune + 3-rune).
	res, err = s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "缓存 锁竞争"}, nil)
	if err != nil || len(res.Items) != 1 || res.Items[0].Path != "conn.md" || res.Fallback != "" {
		t.Fatalf("cjk multi-term: %+v, err=%v", res, err)
	}

	// Quoted exact phrase + extra term.
	res, err = s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: `"redis timeout" retry`}, nil)
	if err != nil || len(res.Items) != 1 || res.Items[0].Path != "exact.md" || res.Fallback != "" {
		t.Fatalf("quoted phrase AND: %+v, err=%v", res, err)
	}

	// AND yields 0 -> graceful OR fallback with Fallback message and matched-term coverage ranking.
	res, err = s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "redis timeout nonexistentterm"}, nil)
	if err != nil || res.Fallback == "" || len(res.Items) == 0 {
		t.Fatalf("expected fallback results, got %+v, err=%v", res, err)
	}
	// Notes matching 2/3 terms (conn.md, exact.md, multi_sec.md) must rank ahead of 1/3 (only_redis.md).
	last := res.Items[len(res.Items)-1]
	if last.Path != "only_redis.md" {
		t.Fatalf("expected 1-term match only_redis.md last in fallback, got %v", mapSlice(res.Items, func(it QueryItem) string { return it.Path }))
	}

	// Zero match even after fallback -> empty items and no fallback message.
	res, err = s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "zzzz qqqq"}, nil)
	if err != nil || len(res.Items) != 0 || res.Fallback != "" {
		t.Fatalf("expected clean empty result, got %+v, err=%v", res, err)
	}
}

func TestAliasesReceiveTitleTierPriority(t *testing.T) {
	s, root := fixture(t)
	write(t, root, "alias_note.md", "---\naliases:\n  - 分布式缓存\n  - KV Cache Engine\n---\n# Storage Layer\n\nOverview of internal architecture.\n")
	write(t, root, "body_heavy.md", "# Random Log\n\n分布式缓存 分布式缓存 分布式缓存 分布式缓存 分布式缓存\n")
	syncNow(t, s, root)
	ctx := t.Context()

	res, err := s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "分布式缓存"}, nil)
	if err != nil || len(res.Items) != 2 {
		t.Fatalf("alias query: %+v, err=%v", res, err)
	}
	if res.Items[0].Path != "alias_note.md" {
		t.Fatalf("expected alias_note.md ranked #1 via alias title-tier boost, got %+v", res.Items)
	}

	// Multi-word alias match even when body prose never uses that phrase.
	res, err = s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "kv cache"}, nil)
	if err != nil || len(res.Items) != 1 || res.Items[0].Path != "alias_note.md" {
		t.Fatalf("multi-term alias query: %+v, err=%v", res, err)
	}
}

func TestGrepAndSemanticHeadingEnrichment(t *testing.T) {
	s, root := fixture(t)
	write(t, root, "doc.md", strings.Join([]string{
		"# Root Title",
		"## Chapter One",
		"```bash",
		"# not a heading",
		"```",
		"alpha token here",
		"## Chapter Two",
		"### Deep Leaf",
		"alpha token again",
		"another alpha line",
		"",
	}, "\n"))
	syncNow(t, s, root)
	ctx := t.Context()

	// Grep on synced file: first match at line 6 under Chapter One, plus multi-section Matches.
	res, err := s.Query(ctx, root, QueryRequest{Mode: "grep", Q: "alpha"}, nil)
	if err != nil || len(res.Items) != 1 {
		t.Fatalf("grep: %+v, err=%v", res, err)
	}
	hit := res.Items[0]
	if hit.Line != 6 || hit.TotalLines != 10 || hit.MatchCount != 3 || !slices.Equal(hit.HeadingPath, []string{"Root Title", "Chapter One"}) || hit.SectionStart != 2 || hit.SectionEnd != 6 {
		t.Fatalf("unexpected grep hit: %+v", hit)
	}
	if len(hit.Matches) != 2 || !slices.Equal(hit.Matches[1].HeadingPath, []string{"Root Title", "Chapter Two", "Deep Leaf"}) || hit.Matches[1].Count != 2 || hit.Matches[1].SectionStart != 8 || hit.Matches[1].SectionEnd != 10 {
		t.Fatalf("unexpected grep section matches: %+v", hit.Matches)
	}

	// Live unsynced edit on disk still extracts headings via scanHeadingsQuick while ignoring fenced code comments.
	write(t, root, "live.md", "# Live\n```\n# fake heading\n```\n## Real Section\nlive-needle\n")
	res, err = s.Query(ctx, root, QueryRequest{Mode: "grep", Q: "live-needle"}, nil)
	if err != nil || len(res.Items) != 1 {
		t.Fatalf("live grep: %+v, err=%v", res, err)
	}
	if !slices.Equal(res.Items[0].HeadingPath, []string{"Live", "Real Section"}) || res.Items[0].Line != 6 || res.Items[0].SectionStart != 5 || res.Items[0].SectionEnd != 6 {
		t.Fatalf("unexpected live grep hit: %+v", res.Items[0])
	}

	// Semantic hit enrichment resolves full breadcrumb and line from chunk heading + snippet.
	vec := &stubVectors{hits: []Hit{{Path: "doc.md", Title: "Root Title", Score: 0.9, HeadingPath: []string{"Deep Leaf"}, Snippet: "another alpha line"}}}
	res, err = s.Query(ctx, root, QueryRequest{Mode: "semantic", Q: "alpha"}, vec)
	if err != nil || len(res.Items) != 1 {
		t.Fatalf("semantic: %+v, err=%v", res, err)
	}
	sh := res.Items[0]
	if sh.Line != 10 || !slices.Equal(sh.HeadingPath, []string{"Root Title", "Chapter Two", "Deep Leaf"}) || sh.SectionStart != 8 || sh.SectionEnd != 10 || sh.TotalLines != 10 {
		t.Fatalf("unexpected enriched semantic hit: %+v", sh)
	}

	// PackContext includes heading path and line range for headed hits.
	packed, err := s.PackContext(ctx, root, ContextRequest{Query: QueryRequest{Mode: "keyword", Q: "alpha"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(packed.Context, "[Root Title > Chapter Two > Deep Leaf, L8-10]") {
		t.Fatalf("expected heading path and lines in packed context, got:\n%s", packed.Context)
	}

	// PackContext propagates OR fallback notice when multi-term AND yields zero hits.
	packedFB, err := s.PackContext(ctx, root, ContextRequest{Query: QueryRequest{Mode: "keyword", Q: "alpha nonexistentword"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(packedFB.Context, "> No note matched all terms") {
		t.Fatalf("expected fallback notice in packed context, got:\n%s", packedFB.Context)
	}
}

func TestIncrementalSyncUpdatesAliasesHeadingsAndCRLFSlice(t *testing.T) {
	s, root := fixture(t)
	ctx := t.Context()
	write(t, root, "a.md", "---\naliases: [Old Term]\n---\n# Alpha\r\n## First\r\nhello world\r\n## Second\r\nother text\r\n")
	write(t, root, "b.md", "# Beta\n\nNew Synonym New Synonym New Synonym\n")
	syncNow(t, s, root)

	// CRLF slicing preserves exact bytes and partitions cleanly.
	full, err := s.Note(ctx, "a.md")
	if err != nil || full.TotalLines != 8 {
		t.Fatalf("unexpected CRLF note: total=%d err=%v", full.TotalLines, err)
	}
	s1, err := s.NoteSlice(ctx, "a.md", NoteSliceRequest{FromLine: 1, ToLine: 6})
	if err != nil {
		t.Fatal(err)
	}
	s2, err := s.NoteSlice(ctx, "a.md", NoteSliceRequest{FromLine: 7, ToLine: 8})
	if err != nil {
		t.Fatal(err)
	}
	if s1.Content+s2.Content != full.Content {
		t.Fatalf("CRLF partition mismatch: %q + %q != %q", s1.Content, s2.Content, full.Content)
	}

	// Incremental SyncPaths after editing aliases & headings refreshes title-tier ranking and section coordinates.
	write(t, root, "a.md", "---\naliases: [New Synonym]\n---\n# Alpha\n## Renamed Section\nhello world\n")
	if err := s.SyncPaths(ctx, root, []string{"a.md"}); err != nil {
		t.Fatal(err)
	}
	res, err := s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "new synonym"}, nil)
	if err != nil || len(res.Items) != 2 || res.Items[0].Path != "a.md" {
		t.Fatalf("expected updated alias on a.md to rank #1, got %+v, err=%v", res.Items, err)
	}
	res, err = s.Query(ctx, root, QueryRequest{Mode: "keyword", Q: "hello"}, nil)
	if err != nil || len(res.Items) != 1 || !slices.Equal(res.Items[0].HeadingPath, []string{"Alpha", "Renamed Section"}) {
		t.Fatalf("expected updated heading path after incremental sync, got %+v, err=%v", res.Items, err)
	}
}
