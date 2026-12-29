package personal

import (
	"bytes"
	"cmp"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	chatFile        = "personal-chat.jsonl"
	maxChatMessages = 100
	maxChatBytes    = 16 << 20
)

type TriggeredSkill struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Source    string `json:"source"`
	Reason    string `json:"reason"`
	DraftPath string `json:"draft_path,omitempty"`
}

// Sources are assigned by the host, never by the provider. Excerpts are transient.
type ChatSource struct {
	Version string `json:"version,omitempty"`
	Kind    string `json:"kind"`
	Path    string `json:"path"`
}

type ToolCall struct {
	CallID      string `json:"call_id,omitempty"`
	Summary     string `json:"summary,omitempty"`
	Args        string `json:"args,omitempty"`
	Output      string `json:"output,omitempty"`
	Name        string `json:"name"`
	State       string `json:"state"`
	StartedMS   int64  `json:"started_ms"`
	CompletedMS int64  `json:"completed_ms,omitempty"`
}

type ChatMessage struct {
	ImageCount   int          `json:"image_count,omitempty"`
	Tools        []ToolCall   `json:"tools,omitempty"`
	HostSnapshot bool         `json:"host_snapshot,omitempty"`
	Expression   string       `json:"expression,omitempty"`
	Sources      []ChatSource `json:"sources,omitempty"`
	LookupStatus string       `json:"lookup_status,omitempty"`

	ID              string           `json:"id"`
	Role            string           `json:"role"`
	Content         string           `json:"content"`
	Time            string           `json:"time"`
	Status          string           `json:"status,omitempty"`
	TurnID          string           `json:"turn_id,omitempty"`    // originating user ID for interleaved replies
	RequestID       string           `json:"request_id,omitempty"` // client submission, separate from the server ID
	BoardPath       string           `json:"board_path,omitempty"` // explicitly requested local progress destination
	BoardStatus     string           `json:"board_status,omitempty"`
	BoardMachine    string           `json:"board_machine,omitempty"`
	BoardCreated    uint64           `json:"board_created_ms,omitempty"`
	BoardVersion    string           `json:"board_version,omitempty"`
	HandoffFrom     string           `json:"handoff_from,omitempty"`
	HandoffVersion  string           `json:"handoff_version,omitempty"`
	ActiveNote      string           `json:"active_note,omitempty"`
	AgentID         string           `json:"agent_id,omitempty"`
	SkillID         string           `json:"skill_id,omitempty"`
	SkillName       string           `json:"skill_name,omitempty"`
	SkillList       bool             `json:"skill_list,omitempty"`
	Mode            string           `json:"mode,omitempty"`
	TriggeredSkills []TriggeredSkill `json:"triggered_skills,omitempty"`
	BotMachine      string           `json:"bot_machine,omitempty"`
	BotEngine       *Engine          `json:"bot_engine,omitempty"`
	Error           string           `json:"error,omitempty"`
	Tasks           []ChatTask       `json:"tasks,omitempty"`
	Agents          []ChatAgent      `json:"agents,omitempty"`
	Drafts          []ChatDraftRef   `json:"drafts,omitempty"`
	Review          *ChatReview      `json:"review,omitempty"`
	ReviewHint      bool             `json:"review_hint,omitempty"`
	DraftList       bool             `json:"draft_list,omitempty"`
}

// Chat stores references only. A preview is fetched separately and must
// match the version captured at the time the list was displayed.
type ChatDraftRef struct {
	Path    string `json:"path"`
	Version string `json:"version"`
}

type ChatReview struct {
	For    string `json:"for"`
	Index  int    `json:"index"`
	Action string `json:"action"`
}

// Structured lookup results the viewer renders as cards next to the reply.
type ChatTask struct {
	Path   string `json:"path"`
	Title  string `json:"title,omitempty"`
	Status string `json:"status"`
}

type ChatAgent struct {
	CreatedMS  uint64 `json:"created_ms,omitempty"`
	Herdr      bool   `json:"herdr,omitempty"`
	OtherVault bool   `json:"other_vault,omitempty"`
	Workspace  string `json:"workspace,omitempty"`
	Directory  string `json:"directory,omitempty"`
	GroupID    string `json:"group_id,omitempty"`
	GroupName  string `json:"group_name,omitempty"`
	LinkedNote string `json:"linked_note,omitempty"`
	ID         string `json:"id"`
	Provider   string `json:"provider"`
	Machine    string `json:"machine"`
	State      string `json:"state"`
	Title      string `json:"title,omitempty"`
	Progress   uint32 `json:"progress,omitempty"`
}

type ChatThread struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	UpdatedAt    time.Time `json:"updated_at"`
	MessageCount int       `json:"message_count"`
}

const DefaultThread = "default"

var (
	chatWriteMu   sync.Mutex
	threadID      = regexp.MustCompile(`^[a-z0-9_-]{1,64}$`)
	ErrThreadID   = errors.New("对话 ID 无效")
	errChatFormat = errors.New("个人助手对话记录格式错误")
)

func NewThreadID() string { return strings.ToLower(rand.Text()) }

func threadFile(id string) (string, error) {
	if id == DefaultThread {
		return chatFile, nil
	}
	if id == "new" || !threadID.MatchString(id) {
		return "", ErrThreadID
	}
	return "personal-chat-" + id + ".jsonl", nil
}

func chatTitle(messages []ChatMessage) string {
	for _, m := range messages {
		if m.Role == "user" {
			title := []rune(strings.Join(strings.Fields(m.Content), " "))
			return string(title[:min(len(title), 24)])
		}
	}
	return ""
}

// New transcripts start with a small metadata record, atomically replaced
// with the messages. Only the original default transcript has no header.
func readThread(stateDir, id string, summaryOnly bool) (ChatThread, []ChatMessage, error) {
	thread := ChatThread{ID: id}
	messages := []ChatMessage{}
	name, err := threadFile(id)
	if err != nil || stateDir == "" {
		return thread, messages, err
	}
	file := filepath.Join(stateDir, name)
	info, err := os.Lstat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return thread, messages, nil
	}
	if err != nil {
		return thread, nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxChatBytes {
		return thread, nil, errors.New("个人助手对话必须是 16 MiB 以内的普通文件")
	}
	f, err := os.Open(file)
	if errors.Is(err, fs.ErrNotExist) {
		return thread, messages, nil // Deleted since Lstat.
	}
	if err != nil {
		return thread, nil, err
	}
	defer f.Close()
	dec := json.NewDecoder(f)
	if id != DefaultThread {
		if dec.Decode(&thread) != nil || thread.ID != id || thread.MessageCount <= 0 || thread.MessageCount > maxChatMessages {
			return thread, nil, errChatFormat
		}
		if summaryOnly {
			return thread, nil, nil
		}
	}
	for {
		var msg ChatMessage
		err := dec.Decode(&msg)
		if err == io.EOF {
			break
		}
		if err != nil || (msg.Role != "user" && msg.Role != "assistant") {
			return thread, nil, errChatFormat
		}
		messages = append(messages, msg)
	}
	if id == DefaultThread {
		thread.Title = chatTitle(messages)
		thread.MessageCount = len(messages)
		thread.UpdatedAt = info.ModTime().UTC()
	} else if thread.MessageCount != len(messages) {
		return thread, nil, errChatFormat
	}
	return thread, messages, nil
}

func ListChatThreads(stateDir string) ([]ChatThread, error) {
	threads := []ChatThread{}
	if stateDir == "" {
		return threads, nil
	}
	entries, err := os.ReadDir(stateDir)
	if errors.Is(err, fs.ErrNotExist) {
		return threads, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		id := DefaultThread
		if entry.Name() != chatFile {
			id = strings.TrimSuffix(strings.TrimPrefix(entry.Name(), "personal-chat-"), ".jsonl")
			if name, err := threadFile(id); err != nil || name != entry.Name() {
				continue
			}
		}
		thread, _, err := readThread(stateDir, id, true)
		if err != nil {
			return nil, err
		}
		if thread.MessageCount > 0 {
			threads = append(threads, thread)
		}
	}
	slices.SortFunc(threads, func(a, b ChatThread) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), strings.Compare(a.ID, b.ID))
	})
	return threads, nil
}

// LoadChatThread returns the newest limit messages in chronological order.
// A nonpositive limit reads the entire retained thread.
func LoadChatThread(stateDir, id string, limit int) ([]ChatMessage, error) {
	_, messages, err := readThread(stateDir, id, false)
	if limit > 0 && len(messages) > limit {
		messages = messages[len(messages)-limit:]
	}
	return messages, err
}

func LoadChat(stateDir string, limit int) ([]ChatMessage, error) {
	return LoadChatThread(stateDir, DefaultThread, limit)
}

func AppendChat(stateDir string, msg ChatMessage) error {
	_, err := AppendChatMessages(stateDir, msg)
	return err
}

func AppendChatMessages(stateDir string, turn ...ChatMessage) ([]ChatMessage, error) {
	return UpdateChat(stateDir, nil, turn...)
}

// DuplicateChatRequest carries the original receipt, even after a restart.
// Its lifetime is bounded by the retained messages in this one transcript.
type DuplicateChatRequest struct{ User ChatMessage }

func (*DuplicateChatRequest) Error() string { return "此消息已接收" }

// UpdateChat publishes status transitions and any new rows in one atomic
// replacement. A queued follow-up can precede the previous turn's reply.
func UpdateChat(stateDir string, statuses map[string]string, turn ...ChatMessage) ([]ChatMessage, error) {
	_, messages, err := updateThread(stateDir, DefaultThread, statuses, turn...)
	return messages, err
}

// AppendChatThread publishes both sides of a turn in one private, atomic
// replacement. Selections and raw model envelopes never enter the transcript.
func AppendChatThread(stateDir, id string, turn ...ChatMessage) (ChatThread, []ChatMessage, error) {
	return updateThread(stateDir, id, nil, turn...)
}

func updateThread(stateDir, id string, statuses map[string]string, turn ...ChatMessage) (ChatThread, []ChatMessage, error) {
	chatWriteMu.Lock()
	defer chatWriteMu.Unlock()
	if stateDir == "" {
		return ChatThread{}, nil, errors.New("未设置 Wuwei 状态目录")
	}
	thread, messages, err := readThread(stateDir, id, false)
	if err != nil || (len(turn) == 0 && len(statuses) == 0) {
		return thread, messages, err
	}
	// Check and append under the same writer lock. Never replay an already
	// accepted task, including one the user has since withdrawn.
	if len(turn) == 1 && turn[0].Role == "user" && turn[0].RequestID != "" {
		for _, m := range messages {
			if m.Role == "user" && m.RequestID == turn[0].RequestID {
				return thread, messages, &DuplicateChatRequest{User: m}
			}
		}
	}
	for i := range messages {
		if status, ok := statuses[messages[i].ID]; ok {
			messages[i].Status = status
		}
	}
	messages = append(messages, turn...)
	if thread.Title == "" {
		thread.Title = chatTitle(messages)
	}
	thread.UpdatedAt = time.Now().UTC()
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	for _, msg := range messages {
		if msg.Role != "user" && msg.Role != "assistant" {
			return thread, nil, errors.New("对话角色无效")
		}
		if err := enc.Encode(msg); err != nil {
			return thread, nil, err
		}
	}
	var header bytes.Buffer
	for {
		thread.MessageCount = len(messages)
		if id != DefaultThread {
			header.Reset()
			if err := json.NewEncoder(&header).Encode(thread); err != nil {
				return thread, nil, err
			}
		}
		if len(messages) <= maxChatMessages && header.Len()+buf.Len() <= maxChatBytes {
			break
		}
		if len(messages) <= len(turn) || messages[0].Status == "running" || messages[0].Status == "queued" {
			return thread, nil, errors.New("对话内容过长")
		}
		buf.Next(bytes.IndexByte(buf.Bytes(), '\n') + 1)
		messages = messages[1:]
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return thread, nil, err
	}
	dir, err := os.OpenRoot(stateDir)
	if err != nil {
		return thread, nil, err
	}
	defer dir.Close()
	name, _ := threadFile(id) // Validated by readThread.
	return thread, messages, replaceFile(dir, name, append(header.Bytes(), buf.Bytes()...))
}

func ClearChat(stateDir string) error {
	return DeleteChatThread(stateDir, DefaultThread)
}

func DeleteChatThread(stateDir, id string) error {
	chatWriteMu.Lock()
	defer chatWriteMu.Unlock()
	if stateDir == "" {
		return errors.New("未设置 Wuwei 状态目录")
	}
	name, err := threadFile(id)
	if err != nil {
		return err
	}
	err = os.Remove(filepath.Join(stateDir, name))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}
