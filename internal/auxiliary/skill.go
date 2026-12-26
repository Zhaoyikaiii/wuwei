package auxiliary

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
)

// SkillSettings checks only the active vault's credential. Listing skills
// must not attempt to import or unlock a legacy desktop credential.
func SkillSettings(a *Assistant, root string) (ModelSettings, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.checkRoot(root); err != nil {
		return ModelSettings{}, err
	}
	c, err := readCredential(root)
	return c.settings(), err
}

// RunSkill is a backend operation. Keep arbitrary prompts off the Assistant
// methods exposed by the desktop bridge and recheck the vault and destination.
func RunSkill(ctx context.Context, a *Assistant, root string, expected ModelSettings, prompt string) (string, error) {
	return RunSkillStream(ctx, a, root, expected, prompt, nil)
}

func RunSkillStream(ctx context.Context, a *Assistant, root string, expected ModelSettings, prompt string, onDelta func(string)) (string, error) {
	c, err := a.confirmed(root, expected)
	if err != nil {
		return "", err
	}
	return c.completeStream(ctx, "Follow the personal assistant task and response format specified before the input JSON. Use only supplied data. Never call tools, access files or claim to have modified files.", prompt, onDelta)
}

// Only accept completed Chat Completions streams. A truncated draft must
// never be mistaken for a successful skill result.
func readSkillStream(body io.Reader, onDelta func(string)) (string, error) {
	const limit = 2 << 20
	scanner := bufio.NewScanner(body)
	scanner.Buffer(nil, limit)
	var text strings.Builder
	for scanner.Scan() {
		data, ok := strings.CutPrefix(scanner.Text(), "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			if strings.TrimSpace(text.String()) != "" {
				return text.String(), nil
			}
			break
		}
		var event struct {
			Choices []struct {
				Delta  struct{ Content string }
				Finish string `json:"finish_reason"`
			}
			Error json.RawMessage
		}
		if json.Unmarshal([]byte(data), &event) != nil || event.Error != nil {
			return "", errors.New("服务未返回 Chat Completions 格式的结果")
		}
		if len(event.Choices) == 0 {
			continue
		}
		choice := event.Choices[0]
		if delta := choice.Delta.Content; delta != "" {
			if text.Len()+len(delta) > limit {
				return "", errors.New("智能体回复过长，请缩小任务范围")
			}
			text.WriteString(delta)
			onDelta(delta)
		}
		if choice.Finish == "length" {
			return "", errors.New("输出超过模型限制，请缩短原文后重试")
		}
		if choice.Finish != "" {
			if choice.Finish == "stop" && strings.TrimSpace(text.String()) != "" {
				return text.String(), nil
			}
			break
		}
	}
	return "", errors.New("辅助模型未返回完整文本")
}
