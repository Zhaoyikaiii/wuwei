package personal

import (
	"cmp"
	"context"
	"io/fs"
	"os"
	"slices"
	"strings"
	"time"
	"unicode"
)

// Only a user's confirmed facts and decisions are eligible. In particular
// neither inbox drafts nor journal entries are part of the recall corpus.
type MemoryMatch struct {
	Version   string `json:"-"`
	Path      string `json:"path"`
	Content   string `json:"content"`
	Truncated bool   `json:"truncated,omitempty"`
}

type rankedMemory struct {
	MemoryMatch
	score    int
	modified time.Time
}

func memoryTerms(query string) []string {
	var terms []string
	for _, word := range strings.FieldsFunc(strings.ToLower(query), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}) {
		if len(terms) >= 40 {
			break
		}
		terms = append(terms, word)
		// Chinese questions rarely delimit words with spaces.
		r := []rune(word)
		for i := 1; len(r) > 2 && i < len(r) && len(terms) < 40; i++ {
			if unicode.Is(unicode.Han, r[i-1]) && unicode.Is(unicode.Han, r[i]) {
				terms = append(terms, string(r[i-1:i+1]))
			}
		}
	}
	slices.Sort(terms)
	return slices.Compact(terms)
}

// Recall reads a bounded amount from disk on demand, so revocations take
// effect immediately without maintaining another copy or a derived index.
func Recall(ctx context.Context, cfg Config, query string, recentDecisions bool) ([]MemoryMatch, bool, error) {
	if cfg.MemoryRoot == "" || IsIgnored("memory", cfg.IgnoredPaths) {
		return nil, false, nil
	}
	terms := memoryTerms(query)
	if len(terms) == 0 && !recentDecisions {
		return nil, false, nil
	}
	var best []rankedMemory
	remaining, scanned := 8<<20, 0
	limited := false
	for _, folder := range []string{"memory/decisions", "memory/facts"} {
		if recentDecisions && folder != "memory/decisions" {
			continue
		}
		err := walkMarkdown(cfg.MemoryRoot, folder, cfg.IgnoredPaths, func(dir *os.Root, name string) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if remaining <= 0 || scanned >= 1500 {
				limited = true
				return fs.SkipAll
			}
			scanned++
			body, cut, err := readLimited(dir.FS(), name, min(remaining, 16<<10))
			if err != nil {
				return err
			}
			remaining -= len(body)
			limited = limited || cut
			var meta struct{ Status string }
			if decodeFrontmatter(body, &meta) != nil {
				return nil
			}
			switch strings.ToLower(meta.Status) {
			case "", "accepted", "active", "confirmed":
			default:
				return nil
			}
			score, first := 0, len(body)
			lower := strings.ToLower(body)
			for _, term := range terms {
				if at := strings.Index(lower, term); at >= 0 {
					score++
					first = min(first, at)
				}
			}
			if len(terms) > 0 && score == 0 {
				return nil
			}
			st, err := dir.Lstat(name)
			if err != nil {
				return err
			}
			version := memoryVersion(cfg.MemoryRoot, name, body)
			if len(body) > 1536 {
				start := 0
				if score > 0 {
					start = min(len(body)-1536, max(0, first-384))
				}
				body = strings.ToValidUTF8(body[start:start+1536], "")
				cut = true
			}
			best = append(best, rankedMemory{MemoryMatch{Version: version, Path: name, Content: body, Truncated: cut}, score, st.ModTime()})
			slices.SortFunc(best, func(a, b rankedMemory) int {
				return cmp.Or(cmp.Compare(b.score, a.score), b.modified.Compare(a.modified), strings.Compare(a.Path, b.Path))
			})
			if len(best) > 5 {
				best = best[:5]
				limited = true
			}
			return nil
		})
		if err != nil {
			return nil, false, err
		}
	}
	items := make([]MemoryMatch, len(best))
	for i, m := range best {
		items[i] = m.MemoryMatch
	}
	return items, limited, ctx.Err()
}
