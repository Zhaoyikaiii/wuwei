package personal

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func catalog(t *testing.T, opts DiscoverOptions) map[string]Skill {
	t.Helper()
	list, err := DiscoverSkills(opts)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]Skill{}
	last := ""
	for _, s := range list {
		if last >= s.ID || s.Content == "" || s.Name == "" {
			t.Fatalf("unexpected skill after %s: %+v", last, s)
		}
		got[s.ID] = s
		last = s.ID
	}
	return got
}

const builtinSkillCount = 6

func TestBuiltinSkills(t *testing.T) {
	opts := DiscoverOptions{UserDir: t.TempDir(), DefaultTier: "fast"}
	got := catalog(t, opts)
	if len(got) != builtinSkillCount || got["wuwei-skill"].Runtime.Tier != "fast" || got["wuwei-skill"].Description == "" {
		t.Fatalf("missing builtins: %d", len(got))
	}
	for id, want := range map[string][]SkillTrigger{
		"personal-memory":  {{Type: "slash", Command: "/drafts"}, {Type: "slash", Command: "/remember"}, {Type: "lifecycle", Event: "on_session_end"}},
		"daily-briefing":   {{Type: "slash", Command: "/briefing"}, {Type: "schedule", Cron: "0 8 * * *"}},
		"skill-creator":    {{Type: "slash", Command: "/new-skill"}},
		"research-partner": {},
	} {
		s := got[id]
		if s.Layer != "builtin" || s.Runtime.Autonomy != "preview" || (s.Runtime.Tier == "fast") != (id == "personal-memory") || !slices.Equal(s.Triggers, want) {
			t.Errorf("unexpected starter %+v", s)
		}
	}
	for id, want := range map[string]struct{ mode, label, other string }{
		"host-awareness":   {"workspace", "工作区", "wuwei-skill"},
		"personal-memory":  {"memory", "记忆与复盘", "daily-briefing"},
		"research-partner": {"research", "研读与整理", "wuwei-skill"},
		"skill-creator":    {"builder", "技能共创", "personal-memory"},
	} {
		c := got[id].Collaboration
		if c == nil || c.Mode != want.mode || c.Label != want.label || c.Style == "" || len(c.Starters) < 2 || len(c.Starters) > 3 ||
			!slices.Equal(c.PreferredSkills, []string{id, want.other}) {
			t.Errorf("unexpected collaboration for %s: %+v", id, c)
		}
	}
	opts.MemoryRoot = t.TempDir()
	if _, err := InitRepo(opts.MemoryRoot, false); err != nil {
		t.Fatal(err)
	}
	seeded := catalog(t, opts)
	for id, s := range got {
		local := seeded[id]
		if s.Content != local.Content || (local.Layer == "personal") != (id != "wuwei-skill") || !reflect.DeepEqual(s.Collaboration, local.Collaboration) {
			t.Errorf("inconsistent template %s", id)
		}
	}
}

func TestSkillCollaboration(t *testing.T) {
	opts := DiscoverOptions{UserDir: t.TempDir(), MemoryRoot: t.TempDir()}
	for id, manifest := range map[string]string{
		"editor": `collaboration:
  mode: review
  label: 文稿审阅
  style: 逐段检查
  preferred_skills: [editor, research-partner]
  starters: [检查论据, 精简文字]`,
		"coach":    "triggers: [{type: mode}]",
		"plain":    "collaboration: {label: No mode}",
		"reserved": "collaboration: {mode: auto}",
	} {
		put(t, opts.MemoryRoot, "skills/"+id+"/SKILL.md", "# Private instructions")
		put(t, opts.MemoryRoot, "skills/"+id+"/wuwei.yaml", manifest)
	}
	got := catalog(t, opts)
	editor := got["editor"]
	want := &SkillCollaboration{Mode: "review", Label: "文稿审阅", Style: "逐段检查",
		PreferredSkills: []string{"editor", "research-partner"}, Starters: []string{"检查论据", "精简文字"}}
	if editor.Layer != "personal" || !reflect.DeepEqual(editor.Collaboration, want) {
		t.Fatalf("custom mode: %+v", editor.Collaboration)
	}
	raw, err := json.Marshal(editor)
	if err != nil || !strings.Contains(string(raw), `"preferred_skills":["editor","research-partner"]`) || strings.Contains(string(raw), "Private instructions") {
		t.Fatalf("public metadata: %s %v", raw, err)
	}
	if c := got["coach"].Collaboration; c == nil || c.Mode != "coach" || got["plain"].Collaboration != nil || got["reserved"].Collaboration != nil {
		t.Fatal("only a mode declaration or mode trigger should opt in")
	}
}

func TestCollaborationPrecedence(t *testing.T) {
	opts := DiscoverOptions{UserDir: t.TempDir(), MemoryRoot: t.TempDir(), VaultRoot: t.TempDir()}
	for _, src := range []struct{ root, dir, id string }{
		{opts.UserDir, "user-mode", "user-mode"},
		{opts.MemoryRoot, "skills/personal-mode", "personal-mode"},
		{opts.VaultRoot, ".agents/skills/z", "z"},
		{opts.VaultRoot, ".wuwei/skills/a", "a"},
	} {
		put(t, src.root, src.dir+"/SKILL.md", "# Override")
		put(t, src.root, src.dir+"/wuwei.yaml", "collaboration: {mode: research}")
		list, err := DiscoverSkills(opts)
		if err != nil {
			t.Fatal(err)
		}
		mode := CollaborationSkill(list, "research")
		if mode == nil || mode.ID != src.id || CollaborationSkill(list, src.id) != mode {
			t.Fatalf("expected %s by mode and ID, got %+v", src.id, mode)
		}
		for _, s := range list {
			if s.Collaboration != nil && s.Collaboration.Mode == "research" && s.ID != src.id {
				t.Fatalf("duplicate mode on %s", s.ID)
			}
		}
	}
	opts.IgnoredPaths = []string{".wuwei/skills/", ".agents/skills/"}
	got := catalog(t, opts)
	if got["personal-mode"].Collaboration == nil || got["research-partner"].Content == "" || got["research-partner"].Collaboration != nil {
		t.Fatal("expected the personal mode and the built-in skill to remain available")
	}
}

func TestSkillPrecedenceAndMetadata(t *testing.T) {
	opts := DiscoverOptions{UserDir: t.TempDir(), MemoryRoot: t.TempDir(), VaultRoot: t.TempDir()}
	const standard = "---\r\nname: personal-memory\r\ndescription: |\r\n  standard skill\r\nlicense: MIT\r\n---\r\n# private instructions"
	put(t, opts.UserDir, "unrelated-dir/SKILL.md", standard)
	s := catalog(t, opts)["personal-memory"]
	if s.Layer != "user" || s.Runtime != (SkillRuntime{Tier: "deep", Autonomy: "preview"}) || len(s.Triggers) != 0 || strings.TrimSpace(s.Description) != "standard skill" {
		t.Fatalf("standard skill %+v", s)
	}
	put(t, opts.MemoryRoot, "skills/custom/SKILL.md", standard)
	put(t, opts.MemoryRoot, "skills/custom/wuwei.yaml", "id: remember-v2\nruntime: {tier: fast}\nrequires: {network: true}\nmemory_scope: personal\n")
	got := catalog(t, opts)
	if len(got) != builtinSkillCount || got["remember-v2"].Layer != "personal" || got["remember-v2"].MemoryScope != "personal" || got["remember-v2"].Requires["network"] != true {
		t.Fatalf("personal metadata %+v", got["remember-v2"])
	}
	put(t, opts.VaultRoot, ".agents/skills/k/SKILL.md", "---\nname: aliased\n---\n# Override")
	put(t, opts.VaultRoot, ".agents/skills/k/wuwei.yaml", "id: remember-v2\n")
	got = catalog(t, opts)
	if len(got) != builtinSkillCount || got["remember-v2"].Name != "aliased" || got["remember-v2"].Layer != "vault" {
		t.Fatalf("ID override %+v", got["remember-v2"])
	}
	put(t, opts.VaultRoot, ".wuwei/skills/final/SKILL.md", "---\nname: remember-v2\n---\n# private instructions")
	s = catalog(t, opts)["remember-v2"]
	if !strings.HasPrefix(s.Path, ".wuwei/") {
		t.Fatal(s.Path)
	}
	raw, err := json.Marshal(s)
	if err != nil || strings.Contains(string(raw), "private instructions") {
		t.Fatalf("instructions exposed %s %v", raw, err)
	}
	opts.IgnoredPaths = []string{".wuwei/skills/", ".agents/skills/k/SKILL.md", "skills/custom"}
	if got := catalog(t, opts); len(got) != builtinSkillCount || got["personal-memory"].Layer != "user" {
		t.Fatalf("ignored skills loaded")
	}
}

func TestSkillParseErrors(t *testing.T) {
	opts := DiscoverOptions{UserDir: t.TempDir()}
	put(t, opts.UserDir, "bad/SKILL.md", "---\nname: demo\n---\n# Demo")
	for _, manifest := range []string{"id: ../oops", "runtime: {tier: other}", "triggers: ["} {
		put(t, opts.UserDir, "bad/wuwei.yaml", manifest)
		if _, err := DiscoverSkills(opts); err == nil || !strings.Contains(err.Error(), "bad") {
			t.Errorf("manifest %q: %v", manifest, err)
		}
	}
}

func TestSkillSymlinksDoNotExposeIgnoredFiles(t *testing.T) {
	opts := DiscoverOptions{UserDir: t.TempDir(), VaultRoot: t.TempDir(), MemoryRoot: t.TempDir()}
	put(t, opts.VaultRoot, "private/skills/bad/SKILL.md", "---\nname: hidden\n---\nsecret")
	if err := os.Symlink("private", filepath.Join(opts.VaultRoot, ".agents")); err != nil {
		t.Skip(err)
	}
	put(t, opts.MemoryRoot, "private/data.md", "secret")
	dir := filepath.Join(opts.MemoryRoot, "skills", "linked")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../../private/data.md", filepath.Join(dir, "SKILL.md")); err != nil {
		t.Fatal(err)
	}
	if got := catalog(t, opts); len(got) != builtinSkillCount {
		t.Fatal("linked skill exposed")
	}
}
