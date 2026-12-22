package index

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxSectionMatches = 5
	maxTermScanHits   = 256
)

// NoteSliceRequest selects a heading section/fragment and/or 1-based inclusive
// line window from a note.
type NoteSliceRequest struct {
	Section  string `json:"section,omitempty"`
	Fragment string `json:"fragment,omitempty"`
	FromLine int    `json:"from_line,omitempty"`
	ToLine   int    `json:"to_line,omitempty"`
}

// Active reports whether any slicing constraint was requested.
func (r NoteSliceRequest) Active() bool {
	return strings.TrimSpace(r.Section) != "" || strings.TrimSpace(r.Fragment) != "" || r.FromLine != 0 || r.ToLine != 0
}

// NoteSlice holds the sliced content and its 1-based line coordinates within
// the full note.
type NoteSlice struct {
	Content     string
	TotalLines  int
	FromLine    int
	ToLine      int
	Section     string
	HeadingPath []string
	Truncated   bool
}

func countLines(s string) int {
	if s == "" {
		return 0
	}
	n := strings.Count(s, "\n")
	if s[len(s)-1] != '\n' {
		n++
	}
	return n
}

func sliceLines(content string, fromLine, toLine int) string {
	if content == "" || fromLine < 1 || toLine < fromLine {
		return ""
	}
	startByte, endByte := 0, len(content)
	line := 1
	if fromLine > 1 {
		for i := 0; i < len(content); i++ {
			if content[i] == '\n' {
				line++
				if line == fromLine {
					startByte = i + 1
					break
				}
			}
		}
		if line < fromLine {
			return ""
		}
	}
	for i := startByte; i < len(content); i++ {
		if content[i] == '\n' {
			if line == toLine {
				endByte = i + 1
				break
			}
			line++
		}
	}
	return content[startByte:endByte]
}

func headingBreadcrumb(headings []Heading, idx int) []string {
	if idx < 0 || idx >= len(headings) {
		return nil
	}
	cur := headings[idx]
	trail := make([]string, 0, max(1, cur.Level))
	trail = append(trail, cur.Text)
	minLevel := cur.Level
	for i := idx - 1; i >= 0 && minLevel > 1; i-- {
		if headings[i].Level < minLevel {
			trail = append(trail, headings[i].Text)
			minLevel = headings[i].Level
		}
	}
	slices.Reverse(trail)
	return trail
}

// headingSectionAt binary-searches sorted headings for the innermost heading
// section containing a 1-based line number.
func headingSectionAt(headings []Heading, totalLines, line int) (headingPath []string, startLine, endLine int) {
	if line <= 0 || totalLines <= 0 {
		return nil, 0, 0
	}
	if len(headings) == 0 {
		return nil, 1, totalLines
	}
	idx := sort.Search(len(headings), func(i int) bool { return headings[i].Line > line }) - 1
	if idx < 0 {
		end := max(1, min(headings[0].Line-1, totalLines))
		return nil, 1, end
	}
	startLine = headings[idx].Line
	endLine = totalLines
	if idx+1 < len(headings) {
		endLine = max(startLine, headings[idx+1].Line-1)
	}
	return headingBreadcrumb(headings, idx), startLine, endLine
}

// sectionSubtreeEnd returns the inclusive 1-based end line of headings[idx],
// including all nested subheadings until the next heading of equal or higher
// level.
func sectionSubtreeEnd(headings []Heading, idx, totalLines int) int {
	if idx < 0 || idx >= len(headings) {
		return totalLines
	}
	lvl := headings[idx].Level
	for j := idx + 1; j < len(headings); j++ {
		if headings[j].Level <= lvl {
			return max(headings[idx].Line, headings[j].Line-1)
		}
	}
	return totalLines
}

func cleanHeadingQuery(s string) string {
	s = strings.TrimSpace(s)
	s = strings.TrimLeft(s, "#")
	return strings.TrimSpace(s)
}

func headingMatchesQuery(headingText, rawQuery, lowerQuery, slugQuery string) bool {
	if strings.EqualFold(headingText, rawQuery) {
		return true
	}
	hs := slug(headingText)
	return hs == lowerQuery || (slugQuery != "" && hs == slugQuery)
}

func ambiguousSectionError(headings []Heading, query string, indices []int) error {
	var parts []string
	for _, idx := range indices[:min(len(indices), 5)] {
		parts = append(parts, fmt.Sprintf("%q (L%d)", strings.Join(headingBreadcrumb(headings, idx), " > "), headings[idx].Line))
	}
	return invalid("ambiguous section %q: matches %s; pass a heading path (e.g. 'Parent > Child') or from_line/to_line", query, strings.Join(parts, ", "))
}

func resolveSectionHeading(headings []Heading, query string) (int, error) {
	q := cleanHeadingQuery(query)
	if q == "" {
		return -1, invalid("section cannot be empty")
	}
	lq, sq := strings.ToLower(q), slug(q)
	var direct []int
	for i, h := range headings {
		if headingMatchesQuery(h.Text, q, lq, sq) {
			direct = append(direct, i)
		}
	}
	if len(direct) == 1 {
		return direct[0], nil
	}
	if len(direct) > 1 {
		return -1, ambiguousSectionError(headings, query, direct)
	}
	if strings.Contains(q, ">") {
		rawParts := strings.Split(q, ">")
		parts := make([]string, 0, len(rawParts))
		for _, p := range rawParts {
			if c := cleanHeadingQuery(p); c != "" {
				parts = append(parts, c)
			}
		}
		if len(parts) > 0 {
			var exact, suffix []int
			for i := range headings {
				bc := headingBreadcrumb(headings, i)
				if len(bc) < len(parts) {
					continue
				}
				off := len(bc) - len(parts)
				ok := true
				for j, p := range parts {
					if !headingMatchesQuery(bc[off+j], p, strings.ToLower(p), slug(p)) {
						ok = false
						break
					}
				}
				if ok {
					if off == 0 {
						exact = append(exact, i)
					} else {
						suffix = append(suffix, i)
					}
				}
			}
			candidates := exact
			if len(candidates) == 0 {
				candidates = suffix
			}
			if len(candidates) == 1 {
				return candidates[0], nil
			}
			if len(candidates) > 1 {
				return -1, ambiguousSectionError(headings, query, candidates)
			}
		}
	}
	if len(headings) == 0 {
		return -1, invalid("section %q not found: note has no headings", query)
	}
	var sample []string
	for _, h := range headings[:min(len(headings), 5)] {
		sample = append(sample, fmt.Sprintf("%q (L%d)", h.Text, h.Line))
	}
	return -1, invalid("section %q not found; headings include %s", query, strings.Join(sample, ", "))
}

// SliceContent extracts a heading section/fragment and/or 1-based line window
// from raw Markdown content while reporting the original note's line count.
func SliceContent(content string, headings []Heading, req NoteSliceRequest) (NoteSlice, error) {
	totalLines := countLines(content)
	if req.FromLine < 0 || req.ToLine < 0 {
		return NoteSlice{}, invalid("from_line and to_line must be positive 1-based line numbers")
	}
	if req.FromLine > 0 && req.ToLine > 0 && req.FromLine > req.ToLine {
		return NoteSlice{}, invalid("from_line (%d) cannot be greater than to_line (%d)", req.FromLine, req.ToLine)
	}
	sec := strings.TrimSpace(req.Section)
	frag := strings.TrimSpace(req.Fragment)
	if sec != "" && frag != "" && !strings.EqualFold(cleanHeadingQuery(sec), cleanHeadingQuery(frag)) {
		return NoteSlice{}, invalid("specify either section or fragment, not both")
	}
	secQuery := cmp.Or(sec, frag)
	if !req.Active() {
		return NoteSlice{Content: content, TotalLines: totalLines}, nil
	}
	lo, hi := 1, totalLines
	var secName string
	var secPath []string
	if secQuery != "" {
		idx, err := resolveSectionHeading(headings, secQuery)
		if err != nil {
			return NoteSlice{}, err
		}
		lo = headings[idx].Line
		hi = sectionSubtreeEnd(headings, idx, totalLines)
		secName = headings[idx].Text
		secPath = headingBreadcrumb(headings, idx)
	}
	if totalLines == 0 {
		return NoteSlice{}, invalid("line range %d..%d out of bounds for empty note", max(1, req.FromLine), max(1, req.ToLine))
	}
	if req.FromLine > 0 {
		if req.FromLine > totalLines {
			return NoteSlice{}, invalid("from_line (%d) exceeds total lines (%d)", req.FromLine, totalLines)
		}
		if secQuery != "" {
			lo = max(lo, req.FromLine)
		} else {
			lo = req.FromLine
		}
	}
	if req.ToLine > 0 {
		clamped := min(req.ToLine, totalLines)
		if secQuery != "" {
			hi = min(hi, clamped)
		} else {
			hi = clamped
		}
	}
	if lo > hi {
		return NoteSlice{}, invalid("requested line range is empty within section %q", secName)
	}
	if len(secPath) == 0 && len(headings) > 0 {
		secPath, _, _ = headingSectionAt(headings, totalLines, lo)
	}
	return NoteSlice{
		Content:     sliceLines(content, lo, hi),
		TotalLines:  totalLines,
		FromLine:    lo,
		ToLine:      hi,
		Section:     secName,
		HeadingPath: secPath,
		Truncated:   lo > 1 || hi < totalLines,
	}, nil
}

// ApplySlice applies req in place to n, preserving ContentHash, Headings, and
// metadata so callers can follow a sliced read with a guarded edit_note patch.
func ApplySlice(n *Note, req NoteSliceRequest) error {
	sl, err := SliceContent(n.Content, n.Headings, req)
	if err != nil {
		return err
	}
	n.Content = sl.Content
	n.TotalLines = sl.TotalLines
	n.FromLine = sl.FromLine
	n.ToLine = sl.ToLine
	n.Section = sl.Section
	n.HeadingPath = sl.HeadingPath
	n.Truncated = sl.Truncated
	return nil
}

// NoteSlice loads an indexed note and optionally slices it to a heading
// section or line window while keeping the full note's ContentHash.
func (s *Store) NoteSlice(ctx context.Context, path string, req NoteSliceRequest) (Note, error) {
	n, err := s.Note(ctx, path)
	if err != nil {
		return Note{}, err
	}
	if err := ApplySlice(&n, req); err != nil {
		return Note{}, err
	}
	return n, nil
}

// scanHeadingsQuick extracts ATX headings from unsynced live Markdown content,
// skipping YAML frontmatter and fenced code blocks.
func scanHeadingsQuick(content string) []Heading {
	_, bodyStart := frontmatter(content)
	line := 1 + strings.Count(content[:bodyStart], "\n")
	var headings []Heading
	var fence byte
	fenceLen := 0
	for rem := content[bodyStart:]; len(rem) > 0; line++ {
		row, rest, _ := strings.Cut(rem, "\n")
		row = strings.TrimSuffix(row, "\r")
		rem = rest
		trimmed := strings.TrimLeft(row, " ")
		if len(row)-len(trimmed) <= 3 {
			if fence != 0 {
				n := 0
				for n < len(trimmed) && trimmed[n] == fence {
					n++
				}
				if n >= fenceLen && strings.TrimSpace(trimmed[n:]) == "" {
					fence, fenceLen = 0, 0
				}
				continue
			}
			if len(trimmed) >= 3 && (trimmed[0] == '`' || trimmed[0] == '~') {
				ch := trimmed[0]
				n := 0
				for n < len(trimmed) && trimmed[n] == ch {
					n++
				}
				if n >= 3 && (ch == '~' || !strings.ContainsRune(trimmed[n:], '`')) {
					fence, fenceLen = ch, n
					continue
				}
			}
			if len(trimmed) > 0 && trimmed[0] == '#' {
				lvl := 0
				for lvl < len(trimmed) && lvl < 6 && trimmed[lvl] == '#' {
					lvl++
				}
				if lvl > 0 && (lvl == len(trimmed) || trimmed[lvl] == ' ' || trimmed[lvl] == '\t') {
					text := strings.TrimSpace(trimmed[lvl:])
					// Strip optional ATX closing sequence of '#' preceded by whitespace.
					if end := strings.TrimRight(text, "#"); len(end) < len(text) && (end == "" || end[len(end)-1] == ' ' || end[len(end)-1] == '\t') {
						text = strings.TrimSpace(end)
					}
					headings = append(headings, Heading{Level: lvl, Text: text, Line: line})
				}
			}
		}
	}
	return headings
}

// parseQueryTerms splits a lowercased query into unique terms on whitespace,
// keeping double-quoted substrings intact as exact phrases. Queries without
// whitespace stay verbatim so literal quoted searches (e.g. `"needle"`) work.
func parseQueryTerms(s string) []string {
	if !strings.ContainsFunc(s, unicode.IsSpace) {
		if s == "" {
			return nil
		}
		return []string{s}
	}
	var terms []string
	seen := make(map[string]bool, 4)
	add := func(tok string) {
		if tok != "" && !seen[tok] {
			seen[tok] = true
			terms = append(terms, tok)
		}
	}
	for i := 0; i < len(s); {
		r, size := utf8.DecodeRuneInString(s[i:])
		if unicode.IsSpace(r) {
			i += size
			continue
		}
		if r == '"' {
			start := i + 1
			if closeRel := strings.IndexByte(s[start:], '"'); closeRel >= 0 {
				add(s[start : start+closeRel])
				i = start + closeRel + 1
				continue
			}
			add(strings.TrimSpace(s[start:]))
			break
		}
		start := i
		for i < len(s) {
			r, size = utf8.DecodeRuneInString(s[i:])
			if unicode.IsSpace(r) || r == '"' {
				break
			}
			i += size
		}
		add(s[start:i])
	}
	if len(terms) == 0 && s != "" {
		return []string{s}
	}
	return terms
}

func snippetFromOffset(body, folded string, at int) string {
	var slice string
	if at <= 0 {
		slice = body
	} else if len(folded) == len(body) && at <= len(body) && (at == len(body) || utf8.RuneStart(body[at])) {
		byteStart := at
		for range 45 {
			if byteStart == 0 {
				break
			}
			_, sz := utf8.DecodeLastRuneInString(body[:byteStart])
			byteStart -= sz
		}
		slice = body[byteStart:]
	} else {
		start := max(0, utf8.RuneCountInString(folded[:at])-45)
		slice = body[len(rangePrefix(body, start)):]
	}
	words := strings.Fields(rangePrefix(slice, 135))
	if len(words) == 1 {
		return strings.Clone(words[0])
	}
	return strings.Join(words, " ")
}

type sectionBucket struct {
	secIdx        int
	firstLine     int
	firstOff      int
	firstSnippet  string
	count         int
	distinctTerms int
	termMask      uint64
	inHeading     bool
}

func buildKeywordHit(d *docNode, terms []string) Hit {
	h := Hit{Path: d.Path, Title: d.Title, TotalLines: d.lineCount}
	body, folded := d.content[d.bodyStart:], d.lowerContent[d.bodyLowerOff:]
	if len(folded) == 0 {
		return h
	}
	bodyLineBase := 1 + strings.Count(d.lowerContent[:d.bodyLowerOff], "\n")
	var buckets []sectionBucket
	bucketBySec := make(map[int]int, 8)
	totalMatches := 0
	for termIdx, term := range terms {
		if term == "" {
			continue
		}
		pos, curLine, scanned := 0, bodyLineBase, 0
		for pos < len(folded) {
			rel := strings.Index(folded[pos:], term)
			if rel < 0 {
				break
			}
			hitOff := pos + rel
			curLine += strings.Count(folded[pos:hitOff], "\n")
			totalMatches++
			secIdx := -1
			if len(d.headings) > 0 {
				secIdx = sort.Search(len(d.headings), func(i int) bool { return d.headings[i].Line > curLine }) - 1
			}
			bi, ok := bucketBySec[secIdx]
			if !ok {
				bi = len(buckets)
				bucketBySec[secIdx] = bi
				buckets = append(buckets, sectionBucket{secIdx: secIdx, firstLine: curLine, firstOff: hitOff})
			}
			b := &buckets[bi]
			if hitOff < b.firstOff {
				b.firstOff, b.firstLine = hitOff, curLine
			}
			b.count++
			if termIdx < 64 {
				bit := uint64(1) << termIdx
				if b.termMask&bit == 0 {
					b.termMask |= bit
					b.distinctTerms++
				}
			} else {
				b.distinctTerms++
			}
			if secIdx >= 0 && curLine == d.headings[secIdx].Line {
				b.inHeading = true
			}
			nextPos := hitOff + len(term)
			curLine += strings.Count(folded[hitOff:nextPos], "\n")
			pos = nextPos
			scanned++
			if scanned >= maxTermScanHits {
				if extra := strings.Count(folded[pos:], term); extra > 0 {
					totalMatches += extra
				}
				break
			}
		}
	}
	if len(buckets) == 0 {
		// Matched only in title/aliases/path/frontmatter; keep leading body excerpt.
		h.Snippet = snippetFromOffset(body, folded, 0)
		return h
	}
	slices.SortFunc(buckets, func(a, b sectionBucket) int {
		if a.distinctTerms != b.distinctTerms {
			return cmp.Compare(b.distinctTerms, a.distinctTerms)
		}
		if a.inHeading != b.inHeading {
			return iff(a.inHeading, -1, 1)
		}
		if a.count != b.count {
			return cmp.Compare(b.count, a.count)
		}
		return cmp.Compare(a.firstLine, b.firstLine)
	})
	primary := buckets[0]
	h.Line = primary.firstLine
	h.HeadingPath, h.SectionStart, h.SectionEnd = headingSectionAt(d.headings, d.lineCount, primary.firstLine)
	h.Snippet = snippetFromOffset(body, folded, primary.firstOff)
	h.MatchCount = totalMatches
	if len(buckets) > 1 {
		limit := min(len(buckets), maxSectionMatches)
		h.Matches = make([]SectionMatch, 0, limit)
		for _, b := range buckets[:limit] {
			hp, sStart, sEnd := headingSectionAt(d.headings, d.lineCount, b.firstLine)
			h.Matches = append(h.Matches, SectionMatch{
				HeadingPath:  hp,
				Line:         b.firstLine,
				SectionStart: sStart,
				SectionEnd:   sEnd,
				Count:        b.count,
				Snippet:      snippetFromOffset(body, folded, b.firstOff),
			})
		}
	}
	return h
}

// enrichSemanticHit resolves a semantic hit's heading breadcrumb, line number,
// and section bounds using the in-memory docNode.
func enrichSemanticHit(h *Hit, d *docNode) {
	h.TotalLines = d.lineCount
	if d.lineCount == 0 {
		return
	}
	var chunkHeading string
	if len(h.HeadingPath) == 1 {
		chunkHeading = h.HeadingPath[0]
	}
	secIdx := -1
	if chunkHeading != "" && len(d.headings) > 0 {
		var cands []int
		for i, hd := range d.headings {
			if hd.Text == chunkHeading {
				cands = append(cands, i)
			}
		}
		if len(cands) == 1 {
			secIdx = cands[0]
		} else if len(cands) > 1 {
			secIdx = cands[0]
			probe := snippetProbe(h.Snippet)
			if probe != "" {
				for _, ci := range cands {
					lo := d.headings[ci].Line
					hi := d.lineCount
					if ci+1 < len(d.headings) {
						hi = max(lo, d.headings[ci+1].Line-1)
					}
					if strings.Contains(sliceLines(d.content, lo, hi), probe) {
						secIdx = ci
						break
					}
				}
			}
		}
	}
	probe := snippetProbe(h.Snippet)
	if secIdx >= 0 {
		lo := d.headings[secIdx].Line
		hi := d.lineCount
		if secIdx+1 < len(d.headings) {
			hi = max(lo, d.headings[secIdx+1].Line-1)
		}
		h.HeadingPath = headingBreadcrumb(d.headings, secIdx)
		h.SectionStart = lo
		h.SectionEnd = hi
		h.Line = lo
		if probe != "" {
			secText := sliceLines(d.content, lo, hi)
			if at := strings.Index(secText, probe); at >= 0 {
				h.Line = lo + strings.Count(secText[:at], "\n")
			}
		}
		return
	}
	if probe != "" {
		if at := strings.Index(d.content, probe); at >= 0 {
			h.Line = 1 + strings.Count(d.content[:at], "\n")
			h.HeadingPath, h.SectionStart, h.SectionEnd = headingSectionAt(d.headings, d.lineCount, h.Line)
		}
	}
}

func snippetProbe(snippet string) string {
	fields := strings.Fields(snippet)
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}
