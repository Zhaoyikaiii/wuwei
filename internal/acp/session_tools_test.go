package acp

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unicode/utf8"
)

const toolSID = "00000000-1111-2222-3333-444444444444"
const toolStart = 1767225600000

func TestSessionReaderSeparatesLargeUTF8SourceAndPayload(t *testing.T) {
	script := "# " + strings.Repeat("会话", 20000) + "\r\nsys.stdout.buffer.write(sys.stdin.buffer.read())"
	payload := []byte(`{"prompt":"中文\nprint('data')"}`)
	raw, err := runSessionReader(t.Context(), script, payload)
	if err != nil || string(raw) != string(payload) {
		t.Fatalf("reader lost the boundary between embedded source and JSON: %q (%v)", raw, err)
	}
}

func toolFile(t *testing.T, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(content), 0700); err != nil {
		t.Fatal(err)
	}
}

func toolFixture(t *testing.T, provider, log string) (SessionToolRequest, string) {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	t.Setenv("CODEX_HOME", root)
	t.Setenv("CLAUDE_CONFIG_DIR", root)
	path := map[string]string{
		"codex":  "sessions/2026/01/01/rollout-date-" + toolSID + ".jsonl",
		"claude": "projects/project/" + toolSID + ".jsonl",
		"agy":    ".gemini/antigravity-cli/brain/" + toolSID + "/.system_generated/logs/transcript.jsonl",
	}[provider]
	toolFile(t, filepath.Join(root, path), log)
	return SessionToolRequest{Provider: provider, Thread: toolSID, Created: toolStart}, root
}

func readToolFixture(t *testing.T, provider, log string, count int) SessionTools {
	t.Helper()
	req, _ := toolFixture(t, provider, log)
	payload, _ := json.Marshal(req)
	// Check the bytes emitted by the owning machine, including any fields
	// that Go's JSON decoder would silently discard.
	raw, err := runSessionReader(t.Context(), toolReader, payload)
	if err != nil || strings.Contains(string(raw), "PRIVATE") {
		t.Fatalf("reader failed or emitted sensitive data: %v", err)
	}
	var data SessionTools
	if err := json.Unmarshal(raw, &data); err != nil || data.Issue != "" || len(data.Calls) != count {
		t.Fatalf("reader returned %s (%v)", raw, err)
	}
	return data
}

func TestSessionToolsCodex(t *testing.T) {
	data := readToolFixture(t, "codex", `{"timestamp":"2025-12-31T23:59:59Z","type":"response_item","payload":{"type":"function_call","call_id":"old","name":"PRIVATE"}}
{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"a","arguments":"{\"cmd\":\"go test ./... --api-key PRIVATE\",\"env\":{\"GITHUB_TOKEN\":\"PRIVATE\"}}"}}
{"timestamp":"2026-01-01T00:00:00.100Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"b","input":"*** Begin Patch\n*** Update File: src/main.go\n+password=PRIVATE"}}
{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"b","output":[{"type":"input_text","text":"updated `+"sk-"+"PRIVATE1234567"+`"},{"type":"image","text":"PRIVATE"}]}}
{"timestamp":"2026-01-01T00:00:01.200Z","type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":"Process exited with code 1\nfailed\nAuthorization: Basic PRIVATE\nBearer PRIVATE"}}
{"timestamp":"2026-01-01T00:00:02Z","type":"event_msg","payload":{"type":"exec_command_begin","call_id":"c","command":["/bin/zsh","-lc","git status"]}}
{"timestamp":"2026-01-01T00:00:03Z","type":"event_msg","payload":{"type":"exec_command_end","call_id":"c","exit_code":0,"duration":{"secs":0,"nanos":200000000},"aggregated_output":"clean"}}
{"timestamp":"2026-01-01T00:00:04Z","type":"response_item","payload":{"type":"function_call","name":"Read","call_id":"d","arguments":{"path":"README.md"}}}
{"timestamp":"2026-01-01T00:00:04Z","type":"response_item","payload":{"type":"reasoning","content":"PRIVATE"}}
{"type":"response_item"`, 4)
	a, b, c, d := data.Calls[0], data.Calls[1], data.Calls[2], data.Calls[3]
	if a.State != "failed" || a.StartedMS != toolStart || a.CompletedMS-a.StartedMS != 1200 || !strings.Contains(a.Summary, "go test") ||
		!strings.Contains(a.Output, "failed") || !strings.Contains(a.Args, "•••") || !json.Valid([]byte(a.Args)) ||
		b.State != "completed" || b.Summary != "src/main.go" || b.Output != "updated •••" || b.CompletedMS-b.StartedMS != 900 ||
		c.Summary != "git status" || c.CompletedMS-c.StartedMS != 200 || c.Output != "clean" ||
		d.State != "started" || d.CompletedMS != 0 || d.Summary != "README.md" {
		t.Fatalf("%+v", data)
	}
}

func TestSessionProgressIsOptInAndOnlyPublic(t *testing.T) {
	req, _ := toolFixture(t, "codex", `{"timestamp":"2025-12-31T23:59:59Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"PRIVATE old"}]}}
{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"正在检查服务状态。"},{"type":"reasoning","text":"PRIVATE"}]}}
{"timestamp":"2026-01-01T00:00:02Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"PRIVATE final"}]}}
{"timestamp":"2026-01-01T00:00:03Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","channel":"analysis","content":[{"type":"output_text","text":"PRIVATE channel"}]}}
{"timestamp":"2026-01-01T00:00:04Z","type":"response_item","payload":{"type":"message","role":"user","phase":"commentary","content":[{"type":"output_text","text":"PRIVATE user"}]}}
{"timestamp":"2026-01-01T00:00:05Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"TOKEN=PRIVATE"}]}}
{"timestamp":"2026-01-01T00:00:06Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"PRIVATE unmarked"}]}}`)
	for _, optIn := range []bool{false, true} {
		req.Progress = optIn
		payload, _ := json.Marshal(req)
		raw, err := runSessionReader(t.Context(), toolReader, payload)
		var data SessionTools
		if err != nil || strings.Contains(string(raw), "PRIVATE") || json.Unmarshal(raw, &data) != nil || data.Issue != "" {
			t.Fatalf("invalid or unsafe progress response: %v", err)
		}
		if optIn {
			if len(data.Progress) != 1 || data.Progress[0].At != toolStart+1000 || data.Progress[0].Text != "正在检查服务状态。" {
				t.Fatal("expected only the public progress message")
			}
		} else if strings.Contains(string(raw), "progress") {
			t.Fatal("tool-only request included progress")
		}
	}
}

func TestSessionToolsClaude(t *testing.T) {
	data := readToolFixture(t, "claude", `{"timestamp":"2026-01-01T00:00:00Z","type":"assistant","isSidechain":true,"message":{"content":[{"type":"tool_use","id":"side","name":"PRIVATE"}]}}
{"timestamp":"2026-01-01T00:00:00Z","type":"assistant","message":{"content":[{"type":"thinking","thinking":"PRIVATE"},{"type":"tool_use","name":"Bash","id":"cmd","input":{"command":"npm test","password":"PRIVATE"}},{"type":"tool_use","name":"Edit","id":"file","input":{"file_path":"viewer/a.ts","new_string":"accessToken=PRIVATE"}},{"type":"tool_use","name":"Grep","id":"search","input":{"path":"src/","pattern":"needle"}}]}}
{"timestamp":"2026-01-01T00:00:01.234Z","type":"user","message":{"content":[{"type":"text","text":"PRIVATE"},{"type":"tool_result","tool_use_id":"file","content":"updated"},{"type":"tool_result","tool_use_id":"cmd","is_error":true,"content":[{"type":"text","text":"bad test\nAPI_KEY=PRIVATE"}]}]}}`, 3)
	a, b, c := data.Calls[0], data.Calls[1], data.Calls[2]
	if a.State != "failed" || a.CompletedMS-a.StartedMS != 1234 || a.Summary != "npm test" || !strings.Contains(a.Output, "bad test") ||
		b.Summary != "viewer/a.ts" || b.Output != "updated" || b.State != "completed" || c.Summary != "needle" || c.State != "started" {
		t.Fatalf("%+v", data)
	}
}

const agyTools = `{"type":"PLANNER_RESPONSE","step_index":12,"source":"MODEL","created_at":"2026-01-01T00:00:01Z","thinking":"PRIVATE","tool_calls":[{"name":"run_command","args":{"CommandLine":"\"make lint\"","toolSummary":"\"verify\""}},{"name":"edit_file","args":{"Path":"\"src/main.go\"","Replacement":"password=PRIVATE"}}]}
{"type":"GENERIC","step_index":14,"source":"MODEL","status":"DONE","created_at":"2026-01-01T00:00:03Z","content":"updated"}
{"type":"GENERIC","step_index":13,"source":"MODEL","status":"DONE","exit_code":1,"created_at":"2026-01-01T00:00:04Z","content":"failure: Bearer PRIVATE"}
{"type":"USER_INPUT","step_index":15,"created_at":"2026-01-01T00:00:05Z","content":"PRIVATE"}`

func TestSessionToolsAgy(t *testing.T) {
	data := readToolFixture(t, "agy", agyTools, 2)
	a, b := data.Calls[0], data.Calls[1]
	if a.State != "failed" || a.Summary != "make lint" || a.CompletedMS-a.StartedMS != 3000 || a.Output != "failure: •••" ||
		b.Summary != "src/main.go" || b.Output != "updated" || b.State != "completed" {
		t.Fatalf("%+v", data)
	}
}

func TestSessionToolsAgyEncodedPreviews(t *testing.T) {
	quote := func(text string) string {
		b, _ := json.Marshal(text)
		return string(b)
	}
	command := "node --input-type=module <<'NODE'\n" + strings.Repeat("console.log(\"hello\");\n", 40)
	cut := strings.TrimSuffix(quote(command), `"`) + "\\u0\n<truncated 2292 bytes>"
	args := []map[string]string{
		{"CommandLine": cut, "toolSummary": quote("Capture screenshots")},
		{"CommandLine": quote(quote("echo \"ok\"\nTOKEN=PRIVATE"))},
		{"Path": quote("src/test.ts"), "Target": quote("line 1\nline 2"), "Replacement": quote("password=PRIVATE")},
	}
	calls := []any{}
	for _, fields := range args {
		calls = append(calls, map[string]any{"name": "run_command", "args": fields})
	}
	event, _ := json.Marshal(map[string]any{"type": "PLANNER_RESPONSE", "step_index": 1,
		"created_at": "2026-01-01T00:00:01Z", "tool_calls": calls})
	output, _ := json.Marshal(map[string]any{"type": "GENERIC", "step_index": 2, "status": "DONE",
		"created_at": "2026-01-01T00:00:02Z", "content": quote(quote("done\nsecond line"))})
	data := readToolFixture(t, "agy", string(event)+"\n"+string(output), 3)
	want := []string{command + "\n<truncated 2292 bytes>", "echo \"ok\"\n•••", ""}
	for i, call := range data.Calls {
		var fields map[string]string
		if json.Unmarshal([]byte(call.Args), &fields) != nil || fields["CommandLine"] != want[i] ||
			strings.HasPrefix(call.Summary, `"`) || i == 2 && (fields["Target"] != "line 1\nline 2" || fields["Replacement"] != "•••") {
			t.Fatalf("invalid preview for call %d", i)
		}
	}
	if data.Calls[0].Output != "done\nsecond line" || !strings.HasPrefix(data.Calls[0].Summary, "node --input-type") {
		t.Fatal("command or output is still encoded")
	}
}

func TestSessionToolsLimitAndRedaction(t *testing.T) {
	var log strings.Builder
	for i := 0; i < 41; i++ {
		fmt.Fprintf(&log, `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"call%d","arguments":{"cmd":"echo %d","args":["--password","PRIVATE"],"data":"%s","client_secret":"PRIVATE"}}}`+"\n", i, i, strings.Repeat("界", 8500))
	}
	log.WriteString(`{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call40","output":"` + strings.Repeat("字", 585) + ` token=PRIVATE123456789012345\n` + strings.Repeat("字", 100) + `"}}`)
	data := readToolFixture(t, "codex", log.String(), 40)
	last := data.Calls[39]
	if data.Calls[0].Summary != "echo 1" || last.Summary != "echo 40" || utf8.RuneCountInString(last.Args) != 8192 || !json.Valid([]byte(last.Args)) ||
		utf8.RuneCountInString(last.Output) != 600 || !strings.Contains(last.Output, "•••") || !strings.HasSuffix(last.Output, "…") {
		t.Fatal(last)
	}
}

func TestSessionToolsRejectAmbiguous(t *testing.T) {
	req, root := toolFixture(t, "claude", "")
	toolFile(t, filepath.Join(root, "projects/other", toolSID+".jsonl"), "")
	if data := ReadSessionTools(t.Context(), req); data.Issue != "ambiguous" || len(data.Calls) > 0 {
		t.Fatal(data)
	}
	req.Thread = "../" + toolSID
	if data := ReadSessionTools(t.Context(), req); data.Issue != "unidentified" || len(data.Calls) > 0 {
		t.Fatal(data)
	}
}

func TestSessionToolsAgyProcess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX process metadata")
	}
	req, root := toolFixture(t, "agy", agyTools)
	req.Thread, req.PID = "", 42
	// Supply only the two process metadata reads. Real process discovery
	// would depend on local permissions and on the system time zone.
	const fakeProcess = `import subprocess, time
def process_info(args, **kwargs):
    assert args[args.index("-p") + 1] == "42"
    if args[0] == "ps":
        started = time.strftime("%a %b %d %H:%M:%S %Y", time.localtime(1767225600))
        return ("42 1 42 42 ttys007 " + started + " /bin/agy").encode()
    assert args[0] == "lsof"
    return os.environ["OPEN_FILES"].encode()
subprocess.check_output = process_info
`
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(root, ".gemini/antigravity-cli/presence", toolSID+".lock")
	other := strings.Replace(lock, "444444444444", "444444444445", 1)
	for _, tc := range []struct{ files, issue string }{
		{"", "unidentified"},
		{"n" + lock, ""},
		{"n" + lock + "\nn" + other, "ambiguous"},
	} {
		t.Setenv("OPEN_FILES", tc.files)
		payload, _ := json.Marshal(req)
		raw, err := runSessionReader(t.Context(), fakeProcess+toolReader, payload)
		var data SessionTools
		if err != nil || json.Unmarshal(raw, &data) != nil || data.Issue != tc.issue ||
			(tc.issue == "" && len(data.Calls) != 2) || (tc.issue != "" && len(data.Calls) > 0) {
			t.Fatalf("wanted issue %q, got %s, %v", tc.issue, raw, err)
		}
	}
}

func TestSessionToolsCodexExecAndCancellation(t *testing.T) {
	data := readToolFixture(t, "codex", `{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"custom_tool_call","name":"exec","call_id":"x","input":"text(await tools.exec_command({cmd:'make test'}))\ncurl --data '{\\\"password\\\":\\\"PRIVATE\\\"}'"}}
{"timestamp":"2026-01-01T00:00:02Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"x","output":[{"type":"input_text","text":"{\"exit_code\":3,\"output\":\"missing file\\nTOKEN=PRIVATE\"}"}]}}
{"timestamp":"2026-01-01T00:00:03Z","type":"response_item","payload":{"type":"function_call","name":"write_stdin","call_id":"y","arguments":{"chars":"PRIVATE"}}}
{"timestamp":"2026-01-01T00:00:04Z","type":"event_msg","payload":{"type":"turn_aborted"}}`, 2)
	x, y := data.Calls[0], data.Calls[1]
	if x.State != "failed" || x.Summary != "make test" || x.Output != "missing file\n•••" || y.State != "stopped" {
		t.Fatal(data)
	}
}

func TestSessionToolsCodexWrappedStdin(t *testing.T) {
	data := readToolFixture(t, "codex", `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"custom_tool_call","name":"exec","call_id":"x","input":"const value = 'PRIVATE'; await tools.write_stdin({chars:value})"}}`, 1)
	if call := data.Calls[0]; call.Summary != "write_stdin" || call.Args != "•••" {
		t.Fatal("wrapped stdin was not masked")
	}
}

func TestSessionToolsRejectMismatchedRolloutHeader(t *testing.T) {
	req, _ := toolFixture(t, "codex", `{"type":"session_meta","payload":{"id":"00000000-1111-2222-3333-444444444445"}}`+"\n"+
		strings.Repeat(" ", 8<<20)+"\n"+`{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","name":"Read","call_id":"a"}}`)
	if data := ReadSessionTools(t.Context(), req); data.Issue != "ambiguous" || len(data.Calls) != 0 {
		t.Fatal("accepted a different thread's rollout")
	}
}

// Exercise the same ps/lsof wire format on both platforms. The shell lives
// for an hour before starting the CLI. Another job on the same TTY is idle.
const shellProcesses = `import subprocess, time
from types import SimpleNamespace

# Keep platform overrides local to the reader. On Python 3.14, Path.as_uri()
# imports urllib.request, which loads the macOS-only _scproxy on Darwin.
sys = SimpleNamespace(**vars(sys))

def psrow(fields, offset, program):
    started = time.strftime("%a %b %d %H:%M:%S %Y", time.localtime(1767225600 + offset))
    return (fields + " pts/7 " + started + " " + program + "\n").encode()

def process_info(args, **kwargs):
    if args[:2] == ["ps", "-p"]:
        assert args[2] == "42"
        return psrow("42 1 42 71", 0, "/bin/zsh")
    if args[:2] == ["ps", "-t"]:
        assert args[2] == "pts/7"
        return (psrow("60 42 60 71", 12, "codex") +
                psrow("71 42 71 71", 3600, os.environ["CLI"]) +
                os.environ.get("EXTRA_PROCESS", "").encode())
    assert args[0] == "lsof" and args[args.index("-p") + 1] == "71"
    return os.environ["OPEN_FILES"].encode()
subprocess.check_output = process_info
`

func shellReader(t *testing.T, req SessionToolRequest, setup, issue string, count int) SessionTools {
	t.Helper()
	payload, _ := json.Marshal(req)
	raw, err := runSessionReader(t.Context(), shellProcesses+setup+toolReader, payload)
	var data SessionTools
	if err != nil || strings.Contains(string(raw), "PRIVATE") || json.Unmarshal(raw, &data) != nil ||
		data.Issue != issue || len(data.Calls) != count {
		t.Fatalf("wanted %q and %d calls, got %q and %d calls (%v)", issue, count, data.Issue, len(data.Calls), err)
	}
	return data
}

func TestSessionToolsShellProcess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX process metadata")
	}
	req, root := toolFixture(t, "agy", agyTools)
	req.Thread, req.PID = "", 42
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CLI", "agy")
	t.Setenv("OPEN_FILES", "n"+filepath.Join(root, ".gemini/antigravity-cli/presence", toolSID+".lock"))
	shellReader(t, req, "", "", 2)
	req.Provider = "zsh"
	if data := shellReader(t, req, "", "", 2); data.Provider != "agy" {
		t.Fatal("shell did not report the foreground CLI")
	}
	req.Created += 15000
	shellReader(t, req, "", "unidentified", 0)
	req.Created -= 15000
	// A keep=true Herdr terminal can restart its shell hours after created_ms.
	// Only a direct child of the Herdr holder starting at or after created_ms matches.
	const restartedUnderHolder = `
Path.samefile = lambda self, other: str(self) == "/dev/pts/7" and other == "/proc/42/fd/0"
_orig_stat = Path.stat
Path.stat = lambda self, **kw: type("TTY", (), {"st_ctime": 1767225600 + 7200}) if str(self) == "/dev/pts/7" else _orig_stat(self, **kw)
def holder_info(args, **kwargs):
    if args[:2] == ["ps", "-p"] and args[2] == "42":
        return psrow("42 99 42 71", 7200, "/bin/zsh")
    if args[:2] == ["ps", "-p"] and args[2] == "99":
        return psrow("99 1 99 -1", -3600, os.environ["HOLDER_PROC"])
    if args[:2] == ["ps", "-t"]:
        return psrow("71 42 71 71", 10800, os.environ["CLI"])
    return process_info(args, **kwargs)
subprocess.check_output = holder_info
`
	t.Setenv("HOLDER_PROC", "herdr-core")
	shellReader(t, req, restartedUnderHolder, "", 2)
	t.Setenv("HOLDER_PROC", "sshd")
	shellReader(t, req, restartedUnderHolder, "unidentified", 0)
	t.Setenv("CLI", "vim")
	shellReader(t, req, "", "unidentified", 0)
	t.Setenv("CLI", "agy")
	t.Setenv("EXTRA_PROCESS", "72 42 71 71 pts/7 Thu Jan 1 01:00:01 2026 codex\n")
	shellReader(t, req, "", "ambiguous", 0)
	t.Setenv("EXTRA_PROCESS", "")
	shellReader(t, req, `def switched(args, **kwargs):
    row = process_info(args, **kwargs)
    if args[0] == "lsof":
        os.environ["CLI"] = "vim"
    return row
subprocess.check_output = switched
`, "ambiguous", 0)
}

func TestSessionToolsShellCodex(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX process metadata")
	}
	var log, markers strings.Builder
	for i := 1; i <= 3; i++ {
		fmt.Fprintf(&log, `{"timestamp":"2026-01-01T01:00:0%dZ","type":"response_item","payload":{"type":"message","role":"assistant","content":"PRIVATE"}}`+"\n", i)
		fmt.Fprintf(&markers, "2026-01-01T01:00:0%d.010000Z DEBUG ConsolidateAgentMessage: PRIVATE\n", i)
	}
	log.WriteString(`{"timestamp":"2026-01-01T01:00:04Z","type":"response_item","payload":{"type":"function_call","call_id":"a","name":"exec_command","arguments":{"cmd":"go test --password PRIVATE"}}}`)
	req, root := toolFixture(t, "codex", log.String())
	req.Thread, req.PID, req.Cwd = "", 42, "/work/project"
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	tui := filepath.Join(root, "log/tui/00000000-1111-2222-3333-444444444445.1.log")
	toolFile(t, tui, markers.String())
	t.Setenv("OPEN_FILES", "fcwd\nn/work/project\nf26\nn"+tui)
	t.Setenv("CLI", "codex")
	const index = `import sqlite3
db = sqlite3.connect(CODEX / "state_5.sqlite")
db.execute("CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY, created_at_ms INT, cwd TEXT, name TEXT, archived INT, thread_source TEXT)")
db.execute("INSERT OR IGNORE INTO threads VALUES ('` + toolSID + `',1767229201000,'/work/project','Release',0,'user')")
db.commit()
db.close()
sys.platform = "darwin"
`
	shellReader(t, req, index, "", 1)
	// A directory-only title is not a thread name. Missing process data on
	// the first sample must still require the same PID and all three markers.
	req.Provider, req.Title = "codex", "project"
	const transient = `seen = set()
def flaky(args, **kwargs):
    if args[0] not in seen:
        seen.add(args[0])
        raise subprocess.TimeoutExpired(args, .35)
    return process_info(args, **kwargs)
subprocess.check_output = flaky
`
	shellReader(t, req, index+transient, "", 1)
	shellReader(t, req, index+transient+`os.environ["EXTRA_PROCESS"] = ""
def changed(args, **kwargs):
    if "lsof" in seen:
        os.environ["CLI"] = "vim"
    return flaky(args, **kwargs)
subprocess.check_output = changed
`, "ambiguous", 0)
	t.Setenv("CLI", "codex")
	req.Title = ""
	toolFile(t, tui, strings.Replace(markers.String(), "03.010", "05.010", 1))
	shellReader(t, req, index, "ambiguous", 0)
	toolFile(t, tui, "PRIVATE")
	shellReader(t, req, index, "unidentified", 0)
	toolFile(t, tui, markers.String())
	shellReader(t, req, index+`db = sqlite3.connect(CODEX / "state_5.sqlite")
db.execute("INSERT INTO threads VALUES ('00000000-1111-2222-3333-444444444446',1767229202000,'/work/project','Other',0,'user')")
db.commit()
db.close()
`, "ambiguous", 0)

	// WSL can report an old launch cwd and a skewed ps start time. Only
	// the original PTY and current cwd plus an exact unique title suffice.
	req.Provider, req.Cwd, req.Title = "zsh", "/home/me", "Release | project"
	req.Created -= 600000
	t.Setenv("OPEN_FILES", "fcwd\nn/proc/71/cwd (readlink: Permission denied)")
	const wsl = `sys.platform = "linux"
original_readlink = os.readlink
def readlink(path, *args, **kwargs):
    if path == "/proc/42/cwd":
        return "/work/project"
    if path == "/proc/71/cwd":
        raise PermissionError()
    return original_readlink(path, *args, **kwargs)
os.readlink = readlink
Path.samefile = lambda self, other: str(self) == "/dev/pts/7" and other == "/proc/42/fd/0"
stat = Path.stat
Path.stat = lambda self, **kw: type("TTY", (), {"st_ctime": 1767225000}) if str(self) == "/dev/pts/7" else stat(self, **kw)
`
	if data := shellReader(t, req, wsl, "", 1); data.Provider != "codex" {
		t.Fatal("missing Codex provider")
	}
	// Status and spinner prefixes prepended by Codex CLI still bind to the
	// exact unique thread created for this terminal, even when an older
	// non-archived thread in the same cwd had the same name.
	const olderSameName = `import sqlite3
db = sqlite3.connect(CODEX / "state_5.sqlite")
db.execute("INSERT OR IGNORE INTO threads VALUES ('00000000-1111-2222-3333-444444444447',1767220000000,'/work/project','Release',0,'user')")
db.commit()
db.close()
`
	for _, prefixed := range []string{
		"[ ! ] Action Required | Release | project",
		"[ . ] Action Required | Release | project",
		"⠇ Release | project",
	} {
		req.Title = prefixed
		if data := shellReader(t, req, wsl+olderSameName, "", 1); data.Provider != "codex" {
			t.Fatalf("failed to bind prefixed Codex title %q", prefixed)
		}
	}
	req.Title = "[ ! ] Action Required | Release | other"
	shellReader(t, req, wsl+olderSameName, "unidentified", 0)
	req.Title = "Release | project"
	shellReader(t, req, wsl+"Path.samefile = lambda *args: False\n", "unidentified", 0)
	req.Title = "Release | other"
	shellReader(t, req, wsl, "unidentified", 0)
}

func TestSessionToolsSensitivePreviews(t *testing.T) {
	var log strings.Builder
	args := []any{
		`{"chars":"PRIVATE`, "PRIVATE", `{"cmd":"PRIVATE`,
		"curl -u user:PRIVATE --user='name:PRIVATE data' -b 'id=PRIVATE; x=PRIVATE' --cookie=PRIVATE",
		"redis://:PRIVATE@example.invalid Cookie: id=PRIVATE; data=PRIVATE\nAuthorization: Basic PRIVATE",
		[]string{"curl", "-u", "user:PRIVATE", "--user", "name:PRIVATE", "-b", "id=PRIVATE", "--cookie", "PRIVATE"},
		[]string{"one", strings.Repeat("x\"\n", 5000)},
	}
	for i, arg := range args {
		name := "exec_command"
		if i < 2 {
			name = "write_stdin"
		}
		raw, _ := json.Marshal(arg)
		fmt.Fprintf(&log, `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","name":%q,"call_id":"c%d","arguments":%s}}`+"\n", name, i, raw)
	}
	got := readToolFixture(t, "codex", log.String(), len(args))
	last := got.Calls[len(args)-1].Args
	if !json.Valid([]byte(last)) || !strings.HasPrefix(last, `["one",`) || utf8.RuneCountInString(last) > 8192 {
		t.Fatal("invalid array preview")
	}
}

func TestSessionToolsLongRolloutIdentityAndBoundary(t *testing.T) {
	header := `{"type":"session_meta","payload":{"id":"` + toolSID + `"}}`
	record := `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"function_call","name":"Read","call_id":"a"}}`
	tail := record + "\n" + strings.Repeat(" ", (8<<20)-len(record)-1)
	for _, bad := range []string{header + strings.Repeat(" ", 256<<10), `{"type":"session_meta","payload":{}}`, "broken", "{}"} {
		req, _ := toolFixture(t, "codex", bad+"\n"+tail)
		if data := ReadSessionTools(t.Context(), req); data.Issue != "ambiguous" || len(data.Calls) != 0 {
			t.Fatal(data)
		}
	}
	readToolFixture(t, "codex", header+"\n"+tail, 1)
	readToolFixture(t, "codex", header+"\npartial"+tail, 0)
}

func TestSessionTranscriptDialogueIsOptInAndRedacted(t *testing.T) {
	cases := []struct {
		provider string
		log      string
		want     []SessionMessage
	}{
		{
			provider: "agy",
			log: `{"type":"USER_INPUT","step_index":1,"source":"USER_EXPLICIT","created_at":"2026-01-01T00:00:01Z","content":"<USER_REQUEST>\n可以推送远端\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nPRIVATE metadata\n</ADDITIONAL_METADATA>"}
{"type":"SYSTEM_MESSAGE","step_index":2,"source":"SYSTEM","created_at":"2026-01-01T00:00:02Z","content":"PRIVATE system"}
{"type":"PLANNER_RESPONSE","step_index":3,"source":"MODEL","created_at":"2026-01-01T00:00:03Z","thinking":"PRIVATE thought","content":"已推送到远端 TOKEN=PRIVATE"}`,
			want: []SessionMessage{
				{At: toolStart + 1000, Role: "user", Text: "可以推送远端"},
				{At: toolStart + 3000, Role: "assistant", Text: "已推送到远端 •••"},
			},
		},
		{
			provider: "codex",
			log: `{"timestamp":"2026-01-01T00:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions\nPRIVATE"},{"type":"input_text","text":"<environment_context>\nPRIVATE\n</environment_context>"}]}}
{"timestamp":"2026-01-01T00:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"检查构建并修复"}]}}
{"timestamp":"2026-01-01T00:00:02Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","channel":"analysis","content":[{"type":"output_text","text":"PRIVATE analysis"}]}}
{"timestamp":"2026-01-01T00:00:03Z","type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"构建通过 Bearer PRIVATE"}]}}`,
			want: []SessionMessage{
				{At: toolStart + 1000, Role: "user", Text: "检查构建并修复"},
				{At: toolStart + 3000, Role: "assistant", Text: "构建通过 •••"},
			},
		},
		{
			provider: "claude",
			log: `{"timestamp":"2026-01-01T00:00:00Z","type":"user","isMeta":true,"message":{"content":"PRIVATE meta"}}
{"timestamp":"2026-01-01T00:00:01Z","type":"user","message":{"content":[{"type":"text","text":"查看服务日志"}]}}
{"timestamp":"2026-01-01T00:00:02Z","type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"PRIVATE tool"}]}}
{"timestamp":"2026-01-01T00:00:03Z","type":"assistant","message":{"content":[{"type":"thinking","thinking":"PRIVATE"},{"type":"text","text":"日志正常 sk-PRIVATE1234"}]}}`,
			want: []SessionMessage{
				{At: toolStart + 1000, Role: "user", Text: "查看服务日志"},
				{At: toolStart + 3000, Role: "assistant", Text: "日志正常 •••"},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.provider, func(t *testing.T) {
			req, _ := toolFixture(t, tc.provider, tc.log)
			// Opt-out default must never emit dialogue turns.
			rawOff, err := runSessionReader(t.Context(), toolReader, mustJSON(t, req))
			if err != nil || strings.Contains(string(rawOff), "PRIVATE") || strings.Contains(string(rawOff), `"messages"`) {
				t.Fatalf("unexpected default output: %s (%v)", rawOff, err)
			}
			// Opt-in returns clean, redacted user + assistant turns only.
			req.Transcript = true
			rawOn, err := runSessionReader(t.Context(), toolReader, mustJSON(t, req))
			if err != nil || strings.Contains(string(rawOn), "PRIVATE") {
				t.Fatalf("unsafe transcript output: %s (%v)", rawOn, err)
			}
			var got SessionTools
			if err := json.Unmarshal(rawOn, &got); err != nil || got.Issue != "" || len(got.Messages) != len(tc.want) {
				t.Fatalf("got %+v (%s), want %+v", got, rawOn, tc.want)
			}
			for i := range tc.want {
				if got.Messages[i] != tc.want[i] {
					t.Fatalf("message[%d] = %+v, want %+v", i, got.Messages[i], tc.want[i])
				}
			}
		})
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestSessionToolsAgyBackgroundTaskLifecycle(t *testing.T) {
	const log = `{"type":"PLANNER_RESPONSE","step_index":10,"source":"MODEL","created_at":"2026-01-01T00:00:01Z","tool_calls":[{"name":"run_command","args":{"CommandLine":"\"npm test\"","toolSummary":"\"Run tests\""}},{"name":"run_command","args":{"CommandLine":"\"npm run test:browser\"","toolSummary":"\"Browser suite\""}}]}
{"type":"GENERIC","step_index":11,"source":"MODEL","status":"DONE","created_at":"2026-01-01T00:00:02Z","content":"Tool is running as a background task with task id: conv/task-11\nTask Description: npm test"}
{"type":"GENERIC","step_index":12,"source":"MODEL","status":"DONE","created_at":"2026-01-01T00:00:02Z","content":"Tool is running as a background task with task id: conv/task-12\nTask Description: npm run test:browser"}
{"type":"SYSTEM_MESSAGE","step_index":13,"source":"SYSTEM","created_at":"2026-01-01T00:00:10Z","content":"<SYSTEM_MESSAGE>Task id \"conv/task-11\" finished with result:\nCommand exited with code 0.\nPRIVATE output</SYSTEM_MESSAGE>"}`
	data := readToolFixture(t, "agy", log, 2)
	if data.Calls[0].State != "completed" || data.Calls[0].CompletedMS != toolStart+10000 {
		t.Fatalf("expected finished background task to complete, got %+v", data.Calls[0])
	}
	if data.Calls[1].State != "started" || data.Calls[1].CompletedMS != 0 {
		t.Fatalf("expected still-running background task to stay started, got %+v", data.Calls[1])
	}
}

func TestSessionToolsContextUsage(t *testing.T) {
	cases := []struct {
		provider string
		log      string
		want     SessionContext
	}{
		{
			provider: "agy",
			log:      `{"type":"PLANNER_RESPONSE","step_index":10,"source":"MODEL","created_at":"2026-01-01T00:00:01Z","model":"gemini-4-neon-xhigh","input_tokens":13157,"cache_read_tokens":213841,"output_tokens":883,"content":"done"}`,
			want:     SessionContext{Used: 226998, Window: 1000000, Model: "gemini-4-neon-xhigh"},
		},
		{
			provider: "codex",
			log: `{"type":"session_meta","timestamp":"2026-01-01T00:00:00Z","payload":{"id":"` + toolSID + `"}}
{"type":"turn_context","timestamp":"2026-01-01T00:00:01Z","payload":{"model":"gpt-6.3-astra"}}
{"type":"event_msg","timestamp":"2026-01-01T00:00:02Z","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":138714,"output_tokens":303,"total_tokens":139017},"model_context_window":258400}}}`,
			want: SessionContext{Used: 139017, Window: 258400, Model: "gpt-6.3-astra"},
		},
		{
			provider: "claude",
			log:      `{"type":"assistant","sessionId":"` + toolSID + `","timestamp":"2026-01-01T00:00:01Z","message":{"model":"claude-sonnet-4-6","usage":{"input_tokens":1200,"cache_creation_input_tokens":5000,"cache_read_input_tokens":42000,"output_tokens":350},"content":[{"type":"text","text":"ok"}]}}`,
			want:     SessionContext{Used: 48200, Window: 200000, Model: "claude-sonnet-4-6"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.provider, func(t *testing.T) {
			data := readToolFixture(t, tc.provider, tc.log, 0)
			if data.Context == nil || *data.Context != tc.want {
				t.Fatalf("context = %+v, want %+v", data.Context, tc.want)
			}
		})
	}
}
