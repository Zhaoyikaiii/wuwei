package acp

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGroupReportSources(t *testing.T) {
	root := t.TempDir()
	const label = "codex:id:00000000-1111-2222-3333-444444444444"
	for _, tc := range []struct {
		name, addr, vault, group, session string
		rows, machines                    int
	}{
		{"同机恢复去重", "t2", root, "g", label, 1, 1},
		{"机器不同独立统计", "work/t1", root, "g", label, 2, 2},
		{"其他库", "t2", t.TempDir(), "g", label, 1, 1},
		{"其他工作组", "t2", root, "b", label, 1, 1},
		{"不猜测同目录会话", "t2", "", "", label, 1, 1},
		{"无标识的终端保留但不计入", "t2", root, "g", "codex:id:../unsafe", 2, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			list := herdrListResult{Terminals: []herdrTermSnap{
				{Address: "t1", Labels: map[string]string{"wuwei_vault": root, "wuwei_group": "g", "alma.session": label}},
				{Address: tc.addr, Cwd: root, Labels: map[string]string{"wuwei_vault": tc.vault, "wuwei_group": tc.group, "alma.session": tc.session}},
			}}
			rows, machines := reportSources(list, root, "g")
			if len(rows) != tc.rows || len(machines) != tc.machines {
				t.Fatalf("%+v %+v", rows, machines)
			}
		})
	}
}

func TestReadSessionReports(t *testing.T) {
	const sid = "00000000-1111-2222-3333-444444444444"
	root := t.TempDir()
	t.Setenv("CODEX_HOME", root)
	t.Setenv("CLAUDE_CONFIG_DIR", root)
	for _, tc := range []struct {
		provider, path, log string
		total               int64
	}{
		{"codex", "sessions/2026/12/23/rollout-date-" + sid + ".jsonl", `{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":40}}}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":72}}}}
{"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"private"}]}}
{"type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"完成部署并通过验证。\npassword=private"}]}}
{"type":"event_msg","payload":{"type":"token_count"`, 72},
		{"claude", "projects/project/" + sid + ".jsonl", `{"type":"assistant","message":{"id":"a","usage":{"input_tokens":10,"output_tokens":12},"content":[{"type":"thinking","thinking":"private"}]}}
{"type":"assistant","message":{"id":"a","usage":{"input_tokens":10,"output_tokens":16,"cache_read_input_tokens":2},"content":[{"type":"text","text":"完成部署并通过验证。"}]}}
{"type":"assistant","message":{"id":"b","usage":{"input_tokens":1,"output_tokens":3}}}`, 32},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			p := filepath.Join(root, tc.path)
			if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(tc.log), 0600); err != nil {
				t.Fatal(err)
			}
			for _, highlights := range []bool{false, true} {
				rows, err := readSessionReports(t.Context(), "", []sessionSource{{tc.provider, sid}, {tc.provider, "00000000-1111-2222-3333-444444444445"}}, highlights)
				if err != nil {
					t.Fatal(err)
				}
				if rows[0].Tokens == nil || *rows[0].Tokens != tc.total || rows[1].Issue != "missing" || rows[1].Tokens != nil {
					t.Fatalf("unexpected usage %+v", rows)
				}
				want := ""
				if highlights {
					want = "完成部署并通过验证。"
				}
				if rows[0].Latest != want {
					t.Errorf("最近一条回复预览 = %q", rows[0].Latest)
				}
				if got := strings.Join(rows[0].Highlights, " "); got != want {
					t.Errorf("highlights = %q", got)
				}
			}
		})
	}
}
