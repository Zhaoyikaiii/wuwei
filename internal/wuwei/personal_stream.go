package wuwei

import (
	"bytes"
	"encoding/json"
	"strings"
)

// The model emits JSON, sometimes fenced. Project only the top-level reply
// string into the live view. The full response still goes through parseChatReply
// for skill validation and saving. Never stream routing or draft metadata.
type replyStream struct {
	emit                       func(string)
	buf                        []byte
	plain, object, reply, done bool
	search                     int
}

func (s *replyStream) write(chunk string) {
	if s.done || chunk == "" {
		return
	}
	if s.plain {
		s.emit(chunk)
		return
	}
	s.buf = append(s.buf, chunk...)
	if !s.object {
		raw := bytes.TrimLeft(s.buf, " \t\r\n")
		if len(raw) == 0 {
			return
		}
		if raw[0] == '`' { // Possible Markdown fence.
			header, body, ok := bytes.Cut(raw, []byte("\n"))
			if !ok {
				return
			}
			if lang := strings.ToLower(strings.TrimSpace(string(header))); lang == "```json" || lang == "```" {
				raw = bytes.TrimLeft(body, " \t\r\n")
				if len(raw) == 0 {
					return
				}
			}
		}
		if raw[0] != '{' {
			s.plain = true
			s.emit(string(s.buf))
			s.buf = nil
			return
		}
		s.object, s.buf = true, raw
	}
	if !s.reply && !s.findReply() {
		return
	}
	s.decode()
}

func (s *replyStream) findReply() bool {
	key := []byte(`"reply"`)
	for {
		i := bytes.Index(s.buf[s.search:], key)
		if i < 0 {
			s.search = max(0, len(s.buf)-len(key)+1)
			return false
		}
		s.search += i
		rest := bytes.TrimLeft(s.buf[s.search+len(key):], " \t\r\n")
		if len(rest) == 0 {
			return false
		}
		if rest[0] == ':' {
			rest = bytes.TrimLeft(rest[1:], " \t\r\n")
			if len(rest) == 0 {
				return false
			}
			// Closing the value and object must produce a valid document.
			// This rejects nested keys and quoted occurrences of "reply".
			if rest[0] == '"' && json.Valid(append(bytes.Clone(s.buf[:len(s.buf)-len(rest)]), '"', '"', '}')) {
				s.buf, s.reply = rest[1:], true
				return true
			}
		}
		s.search += len(key)
	}
}

// Decode only complete escape sequences. In particular a surrogate pair
// may span several provider chunks.
func (s *replyStream) decode() {
	n := 0
	for n < len(s.buf) {
		switch s.buf[n] {
		case '"':
			s.done = true
		case '\\':
			if n+1 == len(s.buf) {
				break
			}
			size := 2
			if s.buf[n+1] == 'u' {
				size = 6
				if n+size <= len(s.buf) && (s.buf[n+2] == 'd' || s.buf[n+2] == 'D') && strings.ContainsRune("89abAB", rune(s.buf[n+3])) {
					size = 12
				}
			}
			if n+size > len(s.buf) {
				break
			}
			n += size
			continue
		default:
			n++
			continue
		}
		break
	}
	if n == 0 {
		return
	}
	raw := append([]byte{'"'}, s.buf[:n]...)
	var text string
	if json.Unmarshal(append(raw, '"'), &text) != nil {
		s.done = true
		return
	}
	s.emit(text)
	s.buf = s.buf[n:]
}
