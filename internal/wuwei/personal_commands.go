package wuwei

import (
	"crypto/rand"
	"errors"
	"net/http"
	"strings"

	"wuwei.local/app/internal/personal"
)

func readShortcut(message string) personalLookup {
	if !strings.HasPrefix(message, "/") {
		return personalLookup{}
	}
	name := strings.Fields(message)[0]
	arg := strings.TrimSpace(message[len(name):])
	switch strings.ToLower(name) {
	case "/tasks":
		return personalLookup{Tasks: true}
	case "/search":
		return personalLookup{Query: arg}
	case "/recall":
		return personalLookup{Memory: arg}
	default:
		return personalLookup{}
	}
}

// A boundary in the existing per-vault timeline keeps previous turns readable
// while excluding them from subsequent prompts, even after a restart.
func (h *libraryHost) personalNewTopic(w http.ResponseWriter, r *http.Request) {
	if !agentBody.decode(w, r, &struct{}{}) {
		return
	}
	machine := botMachine(r)
	rt := h.botRuntime(machine)
	rt.mu.Lock()
	if rt.active != nil {
		rt.mu.Unlock()
		apiError(w, http.StatusConflict, errors.New("请等当前回复结束或先停止回复"))
		return
	}
	dir := botDir(h.personalChatDir(h.activeRoot()), machine)
	snapshot, err := rt.snapshotLocked(dir)
	if n := len(snapshot.Messages); err == nil && n > 0 && snapshot.Messages[n-1].Status != "topic" {
		row := personal.ChatMessage{BotMachine: machine, ID: rand.Text(), Time: chatTime(), Role: "user", Status: "topic"}
		snapshot.Messages, err = personal.AppendChatMessages(dir, row)
		if err == nil {
			rt.messageCount = len(snapshot.Messages)
			snapshot.personalState = rt.stateLocked()
			rt.broadcastLocked("message", row)
			rt.broadcastLocked("state", snapshot.personalState)
		}
	}
	rt.mu.Unlock()
	if err != nil {
		chatStorageError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}
