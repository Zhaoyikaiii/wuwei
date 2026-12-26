package personal

import (
	"cmp"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"gopkg.in/yaml.v3"
	"wuwei.local/app/skills"
)

type SkillTrigger struct {
	Type    string `yaml:"type" json:"type"`
	Command string `yaml:"command,omitempty" json:"command,omitempty"`
	Event   string `yaml:"event,omitempty" json:"event,omitempty"`
	Cron    string `yaml:"cron,omitempty" json:"cron,omitempty"`
}

type SkillRuntime struct {
	Tier     string `yaml:"tier" json:"tier"`
	Autonomy string `yaml:"autonomy" json:"autonomy"`
}

type SkillCollaboration struct {
	Mode            string   `yaml:"mode,omitempty" json:"mode,omitempty"`
	Label           string   `yaml:"label,omitempty" json:"label,omitempty"`
	Style           string   `yaml:"style,omitempty" json:"style,omitempty"`
	PreferredSkills []string `yaml:"preferred_skills,omitempty" json:"preferred_skills,omitempty"`
	Starters        []string `yaml:"starters,omitempty" json:"starters,omitempty"`
}

// Requirements are declarative. Discovery never runs tools or reads secrets.
type SkillRequires map[string]any

type Skill struct {
	ID            string              `json:"id" yaml:"id"`
	Name          string              `json:"name" yaml:"name"`
	Description   string              `json:"description" yaml:"description"`
	Layer         string              `json:"layer" yaml:"-"`
	Path          string              `json:"path" yaml:"-"`
	Content       string              `json:"-" yaml:"-"`
	Triggers      []SkillTrigger      `json:"triggers" yaml:"triggers"`
	Runtime       SkillRuntime        `json:"runtime" yaml:"runtime"`
	Requires      SkillRequires       `json:"requires,omitempty" yaml:"requires"`
	MemoryScope   string              `json:"memory_scope,omitempty" yaml:"memory_scope"`
	Collaboration *SkillCollaboration `yaml:"collaboration,omitempty" json:"collaboration,omitempty"`
}

type DiscoverOptions struct {
	UserDir      string
	MemoryRoot   string
	VaultRoot    string
	DefaultTier  string
	IgnoredPaths []string
}

func validID(id string) bool {
	if id == "" || len(id) > 128 || strings.HasPrefix(id, ".") {
		return false
	}
	for _, r := range id {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && !strings.ContainsRune("-_.", r) {
			return false
		}
	}
	return true
}

func parseSkill(name, content, sidecar, defaultTier string) (Skill, error) {
	var meta struct{ ID, Name, Description string }
	if err := decodeFrontmatter(content, &meta); err != nil {
		return Skill{}, err
	}
	s := Skill{ID: meta.ID, Name: meta.Name, Description: meta.Description, Content: content, Triggers: []SkillTrigger{}}
	if err := yaml.Unmarshal([]byte(sidecar), &s); err != nil {
		return Skill{}, err
	}
	s.Name = cmp.Or(strings.TrimSpace(s.Name), name)
	s.ID = cmp.Or(strings.TrimSpace(s.ID), s.Name)
	if !validID(s.ID) {
		return Skill{}, fmt.Errorf("无效的技能 ID %q", s.ID)
	}
	s.Runtime.Tier = cmp.Or(s.Runtime.Tier, defaultTier, "deep")
	if s.Runtime.Tier != "fast" && s.Runtime.Tier != "deep" {
		return Skill{}, fmt.Errorf("无效的运行层级 %q", s.Runtime.Tier)
	}
	s.Runtime.Autonomy = cmp.Or(s.Runtime.Autonomy, "preview")
	if s.Collaboration != nil {
		s.Collaboration.Mode = strings.TrimSpace(s.Collaboration.Mode)
	}
	if slices.ContainsFunc(s.Triggers, func(t SkillTrigger) bool { return t.Type == "mode" }) {
		if s.Collaboration == nil {
			s.Collaboration = &SkillCollaboration{}
		}
		s.Collaboration.Mode = cmp.Or(s.Collaboration.Mode, s.ID)
	}
	return s, nil
}

type registry struct {
	opts   DiscoverOptions
	skills []Skill
}

func (r *registry) add(s Skill, layer, file string) {
	s.Layer, s.Path = layer, file
	r.skills = slices.DeleteFunc(r.skills, func(prev Skill) bool {
		return prev.ID == s.ID || prev.Name == s.Name || prev.Name == s.ID || prev.ID == s.Name
	})
	r.skills = append(r.skills, s)
}

// Resolve modes after ID/name overrides, while the skills are still in layer
// order. A shadowed mode's skill remains available for ordinary routing.
func (r *registry) catalog() []Skill {
	claimed := map[string]bool{"auto": true, "": true}
	for i, s := range slices.Backward(r.skills) {
		if c := s.Collaboration; c != nil {
			if claimed[c.Mode] {
				r.skills[i].Collaboration = nil
			}
			claimed[c.Mode] = true
		}
	}
	slices.SortFunc(r.skills, func(a, b Skill) int { return strings.Compare(a.ID, b.ID) })
	return r.skills
}

// CollaborationSkill prefers a declared mode over another mode's skill ID.
func CollaborationSkill(catalog []Skill, mode string) *Skill {
	var alias *Skill
	for i, s := range catalog {
		if s.Collaboration == nil {
			continue
		}
		if s.Collaboration.Mode == mode {
			return &catalog[i]
		}
		if s.ID == mode {
			alias = &catalog[i]
		}
	}
	return alias
}

// DiscoverSkills resolves collisions before returning a stable, ID-sorted
// catalog. Wuwei-specific definitions win ties within the vault layer.
func DiscoverSkills(opts DiscoverOptions) ([]Skill, error) {
	if opts.UserDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		opts.UserDir = filepath.Join(home, ".agents", "skills")
	}
	r := registry{opts: opts}
	builtin, err := parseSkill("wuwei-skill", skills.Wuwei, "", opts.DefaultTier)
	if err != nil {
		return nil, err
	}
	r.add(builtin, "builtin", "wuwei-skill/SKILL.md")
	if err := r.scan(templates, "templates/skills", "builtin"); err != nil {
		return nil, err
	}
	for _, src := range []struct{ root, folder, layer string }{
		{opts.UserDir, ".", "user"},
		{opts.MemoryRoot, "skills", "personal"},
		{opts.VaultRoot, ".agents/skills", "vault"},
		{opts.VaultRoot, ".wuwei/skills", "vault"},
	} {
		if src.root == "" {
			continue
		}
		if err := r.scanDisk(src.root, src.folder, src.layer); err != nil {
			return nil, err
		}
	}
	return r.catalog(), nil
}

func (r *registry) scanDisk(dir, folder, layer string) error {
	root, err := openMemory(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	// Refuse symlinked skill trees, including an intermediate .agents or .wuwei.
	if folder != "." && IsIgnored(folder, r.opts.IgnoredPaths) {
		return nil
	}
	var prefix string
	for part := range strings.SplitSeq(folder, "/") {
		prefix = path.Join(prefix, part)
		info, err := root.Lstat(prefix)
		if errors.Is(err, fs.ErrNotExist) || err == nil && !info.IsDir() {
			return nil
		}
		if err != nil {
			return err
		}
	}
	return r.scan(root.FS(), folder, layer)
}

func (r *registry) scan(fsys fs.FS, folder, layer string) error {
	entries, err := fs.ReadDir(fsys, folder)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		dir := path.Join(folder, entry.Name())
		file, sidecar := dir+"/SKILL.md", dir+"/wuwei.yaml"
		if layer != "builtin" && (IsIgnored(file, r.opts.IgnoredPaths) || IsIgnored(sidecar, r.opts.IgnoredPaths)) {
			continue
		}
		content, err := skillFile(fsys, file)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		manifest, err := skillFile(fsys, sidecar)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		s, err := parseSkill(entry.Name(), content, manifest, r.opts.DefaultTier)
		if err != nil {
			return fmt.Errorf("%s %s: %w", layer, dir, err)
		}
		r.add(s, layer, strings.TrimPrefix(file, "templates/"))
	}
	return nil
}

func skillFile(fsys fs.FS, name string) (string, error) {
	info, err := fs.Lstat(fsys, name)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fs.ErrNotExist
	}
	text, truncated, err := readLimited(fsys, name, 256<<10)
	if truncated {
		return "", fmt.Errorf("%s 超过 256 KiB", name)
	}
	return text, err
}
