package index

import (
	"fmt"
	"os"
	"slices"
	"strconv"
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
	if !allowed {
		return "", fmt.Errorf("%w: invalid tracker status edit", ErrInvalidEdit)
	}
	return withVault(root, func(_ *os.Root, rules *Schema) (string, error) {
		return rules.boardEnumEdit(path, content, "task", "status", expected, next)
	})
}

func (rules *Schema) boardEnumEdit(path, content, entity, field, from, to string) (string, error) {
	if rules.IsIgnored(path) || !utf8.ValidString(content) || entity == "" || from == "" || from == to || strings.ContainsAny(from+to, "\r\n") {
		return "", fmt.Errorf("%w: invalid board move", ErrInvalidEdit)
	}
	before := rules.parseNote(path, []byte(content), false)
	if before.note.Entity != entity || before.note.Properties[field] != from || len(rules.lintFields(before)) != 0 {
		return "", fmt.Errorf("%w: expected an unambiguous card with matching %q", ErrInvalidEdit, field)
	}
	rule, ok := rules.propertyRule(before.entityRule, path, field)
	if !ok || rule.Type != "enum" || !slices.Contains(rule.Values, to) {
		return "", fmt.Errorf("%w: invalid target for enum %q", ErrInvalidEdit, field)
	}
	if targets, restricted := rule.Transitions[from]; restricted && !slices.Contains(targets, to) {
		return "", fmt.Errorf("%w: schema disallows this %q transition", ErrInvalidEdit, field)
	}
	for _, f := range before.fields {
		if normalizeKey(f.key) != field {
			continue
		}
		if edited, ok := replaceBoardScalar(content, f, from, to); ok {
			after := rules.parseNote(path, []byte(edited), false)
			if after.entityRule == before.entityRule && after.note.Properties[field] == to && len(rules.lintFields(after)) == 0 {
				return edited, nil
			}
		}
		break
	}
	return "", fmt.Errorf("%w: cannot safely edit %q", ErrInvalidEdit, field)
}

// Replace only the literal token. YAML columns count runes, not bytes.
func replaceBoardScalar(content string, f noteField, from, to string) (string, bool) {
	v := f.value
	if v == nil || v.Kind != yaml.ScalarNode || v.Anchor != "" || v.ShortTag() != "!!str" || v.Value != from || v.Line+1 != f.line {
		return "", false
	}
	header, _ := frontmatter(content)
	rows := lineStarts([]byte(header))
	if v.Line < 1 || v.Line > len(rows) || v.Column < 1 {
		return "", false
	}
	at := rows[v.Line-1]
	for col := 1; col < v.Column && at < len(header); col++ {
		_, n := utf8.DecodeRuneInString(header[at:])
		at += n
	}
	singleQuote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	switch v.Style {
	case 0:
		// Quoting protects flow mappings and string values such as "true".
		var scalar any
		if !fieldName.MatchString(to) || yaml.Unmarshal([]byte(to), &scalar) != nil || scalar != to {
			to = singleQuote(to)
		}
	case yaml.SingleQuotedStyle:
		from, to = singleQuote(from), singleQuote(to)
	case yaml.DoubleQuotedStyle:
		from, to = strconv.Quote(from), strconv.Quote(to)
	default:
		return "", false
	}
	if !strings.HasPrefix(header[at:], from) {
		return "", false
	}
	at += strings.IndexByte(content, '\n') + 1
	return content[:at] + to + content[at+len(from):], true
}
