package personal

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

type AgentLink struct {
	Path    string `json:"path"`
	Task    string `json:"task"`
	Machine string `json:"machine"`
	Created uint64 `json:"created_ms,omitempty"`
	Last    string `json:"last,omitempty"`
}

const linksFile = "herdr-links.json"

func LoadAgentLinks(dir string) (map[string]AgentLink, error) {
	links := map[string]AgentLink{}
	if dir == "" {
		return links, nil
	}
	data, err := os.ReadFile(filepath.Join(dir, linksFile))
	if errors.Is(err, fs.ErrNotExist) {
		return links, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(data, &links); err != nil {
		return nil, err
	}
	if links == nil {
		links = map[string]AgentLink{}
	}
	return links, nil
}

func SaveAgentLinks(dir string, links map[string]AgentLink) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	raw, err := json.Marshal(links)
	if err != nil {
		return err
	}
	return replaceFile(root, linksFile, raw)
}
