package acp

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestRunTextIsolatedTurn(t *testing.T) {
	m := newMockManager(t, PolicyYOLO, nil)
	defer m.Retire()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	var stream strings.Builder
	got, err := RunTextStream(ctx, m.config(), ProviderGemini, "", "NEED_SHELL", func(delta string) { stream.WriteString(delta) })
	if err != nil || got != "mcp= args= wuwei=cancelled shell=cancelled" || stream.String() != got {
		t.Fatalf("unexpected MCP, permissions, or reasoning in reply %q: %v", got, err)
	}
}
