package index

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"strings"
)

const portablePath = ".wuwei/workspace.json"
const portableLimit = 2 << 20

type PortableRequest struct {
	Root         string `json:"root"`
	Content      string `json:"content,omitempty"`
	ExpectedHash string `json:"expected_hash,omitempty"`
}

type PortableFile struct {
	Content     string `json:"content"`
	ContentHash string `json:"content_hash"`
}

// Keep the wire format independent of the local workspace and terminal state.
type portableLayout struct {
	Items []struct {
		Path, TabGroup                         string
		Pinned, Minimized, LockedSize, TabHost bool
		X, Y, W, H                             float64
		OriginalSize                           *struct{ W, H float64 }
	}
	Hops []struct{ From, To string }
}

func validatePortable(content string) error {
	var file struct {
		Version  int
		Selected string
		Groups   []struct {
			ID, Name   string
			ArchivedAt *int64
			Color      int
			Active     string
			Tiling     string
			Plan       *struct {
				Goal     string
				Archived bool
				Tasks    []struct {
					Text string
					Done bool
				}
			}
			Camera  *struct{ X, Y, Zoom float64 }
			Reading []struct {
				Path string
				Top  float64
			}
			portableLayout
			Snapshots []struct {
				Name string
				Time int64
				portableLayout
			}
		}
		Preferences *struct {
			LeaderKey, Theme, Palette string
			Keybindings               map[string]string
			Writing                   struct {
				Family               string
				Font, Leading, Width int
			}
		}
	}
	invalid := errors.New("工作区文件格式无效或版本不受支持")
	dec := json.NewDecoder(strings.NewReader(content))
	dec.DisallowUnknownFields()
	if len(content) > portableLimit || !json.Valid([]byte(content)) || dec.Decode(&file) != nil || file.Version != 1 || len(file.Groups) == 0 {
		return invalid
	}
	open := false
	for _, g := range file.Groups {
		switch g.Tiling {
		case "", "columns", "rows", "grid":
		default:
			return invalid
		}
		if g.ArchivedAt == nil {
			open = true
		} else if *g.ArchivedAt <= 0 || *g.ArchivedAt > 8640000000000000 {
			return invalid
		}
		if g.ID == "" || g.Name == "" || len(g.Snapshots) > 12 {
			return invalid
		}
		layouts := []portableLayout{g.portableLayout}
		visible := make(map[string]bool)
		for _, c := range g.Items {
			visible[c.Path] = true
		}
		if g.Active != "" && !visible[g.Active] {
			return invalid
		}
		for _, pos := range g.Reading {
			if !visible[pos.Path] || pos.Top < 0 {
				return invalid
			}
		}
		for _, snap := range g.Snapshots {
			layouts = append(layouts, snap.portableLayout)
		}
		for _, layout := range layouts {
			paths := map[string]bool{}
			for _, c := range layout.Items {
				path := strings.ToLower(c.Path)
				if !fs.ValidPath(path) || path == "." || strings.ContainsAny(path, "\\:") || strings.HasSuffix(path, ".local.md") || strings.Contains("/"+path+"/", "/.local/") || paths[c.Path] {
					return invalid
				}
				paths[c.Path] = true
			}
			for _, h := range layout.Hops {
				if !paths[h.From] || !paths[h.To] {
					return invalid
				}
			}
		}
	}
	if !open {
		return invalid
	}
	return nil
}

func (s *Store) PortableWorkspace(root string, req PortableRequest) (PortableFile, error) {
	var out PortableFile
	if root == "" || root != req.Root {
		return out, errors.New("知识库已切换")
	}
	s.activity.saveMu.Lock()
	defer s.activity.saveMu.Unlock()
	dir, err := os.OpenRoot(root)
	if err != nil {
		return out, err
	}
	defer dir.Close()
	for _, name := range []string{".wuwei", portablePath} {
		info, err := dir.Lstat(name)
		if errors.Is(err, os.ErrNotExist) {
			break
		}
		if err != nil {
			return out, err
		}
		if name == ".wuwei" && info.IsDir() {
			continue
		}
		if name != portablePath || !info.Mode().IsRegular() || info.Size() > portableLimit {
			return out, errors.New("工作区路径异常或文件超过 2 MiB")
		}
		data, err := dir.ReadFile(name)
		if err != nil {
			return out, err
		}
		out.Content = string(data)
		if err := validatePortable(out.Content); err != nil {
			return PortableFile{}, err
		}
	}
	out.ContentHash = digest([]byte(out.Content))
	if req.Content == "" {
		return out, nil
	}
	if req.ExpectedHash != out.ContentHash {
		return PortableFile{}, &HashConflict{Path: portablePath, ContentHash: out.ContentHash}
	}
	if err := validatePortable(req.Content); err != nil {
		return PortableFile{}, err
	}
	if out.Content == req.Content {
		return out, nil
	}
	if err := dir.MkdirAll(".wuwei", 0755); err != nil {
		return PortableFile{}, err
	}
	tmp, err := stageNote(dir, portablePath, req.Content, 0644)
	if err != nil {
		return PortableFile{}, err
	}
	defer dir.Remove(tmp)
	if err := dir.Rename(tmp, portablePath); err != nil {
		return PortableFile{}, err
	}
	return PortableFile{Content: req.Content, ContentHash: digest([]byte(req.Content))}, nil
}
