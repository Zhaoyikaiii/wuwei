package auxiliary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// TranslatePublic only looks up a short selection. Never reuse model credentials,
// and do not return transport errors that may contain the selection in the URL.
func (a *Assistant) TranslatePublic(ctx context.Context, root, source, target, text string) (string, error) {
	if err := a.checkRoot(root); err != nil {
		return "", err
	}
	if languages[source] == "" || languages[target] == "" || source == target {
		return "", errors.New("请选择不同的原文语言和目标语言")
	}
	if strings.TrimSpace(text) == "" || len(text) > 500 {
		return "", errors.New("MyMemory 每次最多翻译 500 字节，请缩短选文")
	}
	q := url.Values{"q": {text}, "langpair": {source + "|" + target}}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.mymemory.translated.net/get?"+q.Encode(), nil)
	if err != nil {
		return "", errors.New("无法创建 MyMemory 请求")
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New("无法连接 MyMemory")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("MyMemory 请求失败 (HTTP %d)", resp.StatusCode)
	}
	var result struct {
		Status        int  `json:"responseStatus"`
		QuotaFinished bool `json:"quotaFinished"`
		Data          struct {
			Translation string `json:"translatedText"`
		} `json:"responseData"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&result); err != nil {
		return "", errors.New("MyMemory 响应格式异常")
	}
	if result.QuotaFinished || result.Status == http.StatusTooManyRequests {
		return "", errors.New("MyMemory 今日额度已用完")
	}
	if result.Status != http.StatusOK || strings.TrimSpace(result.Data.Translation) == "" {
		return "", errors.New("MyMemory 未返回译文")
	}
	return result.Data.Translation, nil
}
