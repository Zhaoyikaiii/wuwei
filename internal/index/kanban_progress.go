package index

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"
)

// TrackerStatusEdit returns a proposed edit for a tracked task. The caller
// owns the opt-in check and must save against the original content hash.
func TrackerStatusEdit(root, path, content, expected, next string) (string, error) {
	if err := validateNotePath(path); err != nil {
		return "", err
	}
	allowed := next == "in_progress" && (expected == "todo" || expected == "blocked") ||
		next == "blocked" && (expected == "todo" || expected == "in_progress")
	if !allowed || !utf8.ValidString(content) {
		return "", fmt.Errorf("%w: invalid tracker status edit", ErrInvalidEdit)
	}
	return withVault(root, func(_ *os.Root, rules *Schema) (string, error) {
		before := rules.parseNote(path, []byte(content), false)
		if rules.IsIgnored(path) || before.note.Entity != "task" || before.note.Properties["status"] != expected || len(rules.lintFields(before)) != 0 {
			return "", fmt.Errorf("%w: expected an unambiguous task with matching status", ErrInvalidEdit)
		}
		rule, ok := rules.propertyRule(before.entityRule, path, "status")
		if !ok || !allowsTaskTransition(rule, expected, next) {
			return "", fmt.Errorf("%w: schema disallows this status transition", ErrInvalidEdit)
		}
		for _, f := range before.fields {
			if normalizeKey(f.key) != "status" {
				continue
			}
			if at, ok := trackerStatusOffset(content, f, expected); ok {
				edited := content[:at] + next + content[at+len(expected):]
				after := rules.parseNote(path, []byte(edited), false)
				if after.entityRule == before.entityRule && after.note.Properties["status"] == next && len(rules.lintFields(after)) == 0 {
					return edited, nil
				}
			}
			break
		}
		return "", fmt.Errorf("%w: cannot safely edit task status", ErrInvalidEdit)
	})
}

func allowsTaskTransition(rule PropertyRule, from, to string) bool {
	if rule.Type != "enum" || !slices.Contains(rule.Values, to) {
		return false
	}
	targets, restricted := rule.Transitions[from]
	return !restricted || slices.Contains(targets, to)
}

// Replace only the literal token. YAML columns count runes, not bytes.
func trackerStatusOffset(content string, f noteField, expected string) (int, bool) {
	v := f.value
	if v == nil || v.Kind != yaml.ScalarNode || v.Anchor != "" || v.ShortTag() != "!!str" || v.Value != expected || v.Line+1 != f.line {
		return 0, false
	}
	var quote string
	switch v.Style {
	case 0:
	case yaml.SingleQuotedStyle:
		quote = "'"
	case yaml.DoubleQuotedStyle:
		quote = `"`
	default:
		return 0, false
	}
	header, _ := frontmatter(content)
	rows := lineStarts([]byte(header))
	if v.Line < 1 || v.Line > len(rows) || v.Column < 1 {
		return 0, false
	}
	at := rows[v.Line-1]
	for col := 1; col < v.Column && at < len(header); col++ {
		_, n := utf8.DecodeRuneInString(header[at:])
		at += n
	}
	if !strings.HasPrefix(header[at:], quote+expected+quote) {
		return 0, false
	}
	return strings.IndexByte(content, '\n') + 1 + at + len(quote), true
}
