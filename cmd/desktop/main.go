package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"wuwei.local/app/examples"
	"wuwei.local/app/internal/acp"
	"wuwei.local/app/internal/auxiliary"
	"wuwei.local/app/internal/wuwei"
)

var (
	indexEvents      = mygo.NewEvent[wuwei.IndexEvent]("wuwei:index")
	personalEvents   = mygo.NewEvent[PersonalFrame]("wuwei:personal")
	commands         = mygo.NewEvent[string]("wuwei:command")
	agentEvents      = mygo.NewEvent[acp.Event]("wuwei:agent")
	herdrEvents      = mygo.NewEvent[bool]("wuwei:herdr")
	workspaceActions = mygo.NewEvent[wuwei.WorkspaceGroupAction]("wuwei:workspace")
	pdfRequests      = mygo.NewEvent[wuwei.PDFRequest]("wuwei:pdf")
)

type settings struct {
	Recent []string   `json:"recent,omitempty"`
	Root   string     `json:"root"`
	Model  string     `json:"model,omitempty"`
	ACP    acp.Config `json:"acp,omitempty"`
}

type Agent struct {
	desktop *Desktop
	manager *acp.Manager
	mcpInfo *acp.MCPInfo
	winMu   sync.RWMutex
	window  *mygo.Window
}

func newAgent(d *Desktop) *Agent {
	a := &Agent{desktop: d}
	notify := func() {
		a.winMu.RLock()
		w := a.window
		a.winMu.RUnlock()
		if w != nil {
			_ = herdrEvents.Emit(w, true)
		}
	}
	var cacheDir string
	if dir, err := os.UserCacheDir(); err == nil && dir != "" {
		cacheDir = filepath.Join(dir, "wuwei")
	}
	a.manager = acp.NewManager(acp.Options{
		Workspace:     wuwei.WorkspaceAccess(d.library),
		Hub:           wuwei.HostdHub(d.library, notify),
		HerdrOnly:     true,
		ModelCacheDir: cacheDir,
		MCPTarget: func() (string, string, string, error) {
			exe, err := os.Executable()
			if err != nil {
				return "", "", "", err
			}
			p := d.Preferences()
			return exe, p.Root, p.Model, nil
		},
		MCPInfo: func() *acp.MCPInfo {
			if a.mcpInfo == nil {
				return nil
			}
			cp := *a.mcpInfo
			cp.VaultRoot = d.Preferences().Root
			return &cp
		},
		Config: func() acp.Config { return d.Preferences().ACP },
		Emit: func(ev acp.Event) {
			a.winMu.RLock()
			w := a.window
			a.winMu.RUnlock()
			if w != nil {
				_ = agentEvents.Emit(w, ev)
			}
		},
		OnHerdrChange: func() {
			wuwei.NotifyWorkspaceTerminals(d.library)
			a.manager.WarmupModels()
			notify()
		},
	})
	a.manager.WarmupModels()
	return a
}

func (a *Agent) Providers() []acp.ProviderInfo { return a.manager.Providers() }
func (a *Agent) Usage(ctx context.Context) acp.AgentUsageSnapshot {
	return a.manager.Usage(ctx)
}
func (a *Agent) HerdrModels(ctx context.Context, provider, machine string) ([]acp.ModelChoice, error) {
	return a.manager.HerdrModelsForMachine(ctx, machine, provider, false)
}
func (a *Agent) RefreshHerdrModels(ctx context.Context, provider, machine string) ([]acp.ModelChoice, error) {
	return a.manager.HerdrModelsForMachine(ctx, machine, provider, true)
}
func (a *Agent) Proxy() acp.ProxyInfo { return a.manager.Proxy() }
func (a *Agent) Config() acp.Config   { return acp.CleanConfig(a.desktop.Preferences().ACP) }
func (a *Agent) CapabilityCatalog(ctx context.Context, kind, machine string) (map[string]acp.CapabilityCatalog, error) {
	return acp.DiscoverCapabilitiesForMachine(acp.WithHostManager(ctx, a.manager), kind, a.desktop.Preferences().Root, machine)
}
func (a *Agent) SaveConfig(cfg acp.Config) error {
	if err := cfg.ValidateCapabilities(); err != nil {
		return err
	}
	return a.desktop.saveACPConfig(acp.CleanConfig(cfg))
}
func (a *Agent) Herdr(vaultRoot, groupID string) acp.HerdrStatus {
	st := a.manager.Herdr(cmp.Or(strings.TrimSpace(vaultRoot), a.desktop.Preferences().Root), groupID)
	return st
}
func (a *Agent) SessionReports(ctx context.Context, req acp.SessionReportRequest) ([]acp.SessionReport, error) {
	return a.manager.SessionReports(ctx, a.desktop.Preferences().Root, req)
}

func (a *Agent) HerdrInbox(ctx context.Context) ([]acp.HerdrInboxItem, error) {
	return a.manager.HerdrInbox(ctx, a.desktop.Preferences().Root)
}

func (a *Agent) ExternalHerdr(vaultRoot, groupID string) ([]acp.HerdrTerminal, error) {
	return a.manager.ExternalHerdr(cmp.Or(strings.TrimSpace(vaultRoot), a.desktop.Preferences().Root), groupID)
}
func (a *Agent) BindHerdr(ctx context.Context, req acp.BindHerdrRequest) (acp.HerdrTerminal, error) {
	if req.VaultRoot == "" {
		req.VaultRoot = a.desktop.Preferences().Root
	}
	return a.manager.BindHerdr(ctx, req)
}
func (a *Agent) UnbindHerdr(ctx context.Context, terminal string) error {
	return a.manager.UnbindHerdr(ctx, terminal)
}
func (a *Agent) MCPInfo() *acp.MCPInfo {
	if a.mcpInfo == nil {
		return nil
	}
	cp := *a.mcpInfo
	cp.VaultRoot = a.desktop.Preferences().Root
	return &cp
}
func (a *Agent) SpawnHerdr(ctx context.Context, req acp.SpawnHerdrRequest) (acp.HerdrTerminal, error) {
	if req.VaultRoot == "" {
		req.VaultRoot = a.desktop.Preferences().Root
	}
	return a.manager.SpawnHerdr(ctx, req)
}
func (a *Agent) KillHerdr(ctx context.Context, terminal string) error {
	return a.manager.KillHerdr(ctx, terminal)
}
func (a *Agent) KillIdleHerdr(ctx context.Context, req acp.KillIdleHerdrRequest) (bool, error) {
	return a.manager.KillIdleHerdr(ctx, req)
}
func (a *Agent) WatchHerdr(ctx context.Context, req acp.HerdrWatchRequest) (acp.HerdrFrame, error) {
	return a.manager.WatchHerdr(ctx, req)
}
func (a *Agent) FocusHerdr(terminal, mode string) error { return a.manager.FocusHerdr(terminal, mode) }

// SendInboxInput uses the same session and prompt checks as the web inbox.
func (a *Agent) SendInboxInput(ctx context.Context, terminal string, instance acp.HerdrInboxInput, text string, keys []string) error {
	return a.manager.SendInboxInput(ctx, terminal, instance, text, keys)
}

func (a *Agent) SendHerdrKeys(t string, keys []string) error { return a.manager.SendHerdrKeys(t, keys) }
func (a *Agent) Cancel(cardID, turnID string) error          { return a.manager.Cancel(cardID, turnID) }
func (a *Agent) SetPolicy(cardID, policy string) error       { return a.manager.SetPolicy(cardID, policy) }
func (a *Agent) RespondPermission(reqID, optID string) error {
	return a.manager.RespondPermission(reqID, optID)
}
func (a *Agent) Close(cardID string) error { return a.manager.Close(cardID) }
func (a *Agent) CloseAll()                 { a.manager.CloseAll() }

func (a *Agent) Start(ctx context.Context, req acp.StartRequest) (acp.SessionInfo, error) {
	if req.VaultRoot == "" {
		return acp.SessionInfo{}, errors.New(uiText("请重新打开知识库后再试", "Reopen the vault and try again."))
	}
	return a.manager.Start(ctx, req)
}

func (a *Agent) Prompt(ctx context.Context, req acp.PromptRequest) error {
	if req.VaultRoot == "" {
		return errors.New(uiText("请重新打开知识库后再试", "Reopen the vault and try again."))
	}
	return a.manager.Prompt(ctx, req)
}

type Desktop struct {
	pdfPending     sync.Map
	library        *wuwei.Library
	agent          *Agent
	dataDir        string
	configPath     string
	config         settings
	opening        sync.Mutex
	configMu       sync.RWMutex
	uiMu           sync.Mutex
	window         *mygo.Window
	workspaceReady bool
	guardClose     bool
	closePending   bool
}

// A desktop close must wait for the renderer to save drafts and finish Git I/O.
func (d *Desktop) GuardClose(ready bool) {
	d.uiMu.Lock()
	defer d.uiMu.Unlock()
	d.guardClose = ready
}

func (d *Desktop) requestClose(e *mygo.CloseEvent) {
	d.uiMu.Lock()
	defer d.uiMu.Unlock()
	if !d.guardClose || d.window != e.Window {
		return
	}
	if !d.closePending {
		if err := commands.Emit(e.Window, "close-vault"); err != nil {
			return
		}
		d.closePending = true
	}
	e.PreventDefault()
}

func (d *Desktop) FinishClose(allow bool) {
	d.uiMu.Lock()
	if !d.closePending {
		d.uiMu.Unlock()
		return
	}
	d.closePending = false
	w := d.window
	if allow {
		d.guardClose = false
	}
	d.uiMu.Unlock()
	if allow && w != nil {
		w.Close()
	}
}

func (d *Desktop) SyncWorkspaceState(snap wuwei.WorkspaceStateSnapshot) error {
	return wuwei.SyncWorkspaceState(d.library, snap)
}

func (d *Desktop) UpgradeDevices(req wuwei.UpgradeRequest) (wuwei.MCPStatusSnapshot, error) {
	return wuwei.UpgradeDevices(d.library, req)
}

func (d *Desktop) HostdService(req wuwei.ServiceRequest) (wuwei.ServiceReport, error) {
	return wuwei.HostdService(d.library, req)
}

func (d *Desktop) HostdMetrics(ctx context.Context, deviceID string) (wuwei.DeviceMetrics, error) {
	return wuwei.HostdMetrics(ctx, d.library, deviceID)
}

func (d *Desktop) SetMonitorRules(rules wuwei.MonitorRules) (wuwei.MCPStatusSnapshot, error) {
	return wuwei.SetMonitorRules(d.library, rules)
}

func (d *Desktop) SuggestDirectories(ctx context.Context, req wuwei.DirectoryQuery) (wuwei.DirectoryResult, error) {
	return wuwei.SuggestDirectories(ctx, d.library, req)
}

func (d *Desktop) Installers() wuwei.HostdInstallers {
	return wuwei.Installers(d.library)
}

func (d *Desktop) PairDevice(req wuwei.PairRequest) (acp.PairCode, error) {
	return wuwei.PairDevice(d.library, req)
}

func (d *Desktop) UpdateDevice(req wuwei.DeviceRequest) (wuwei.MCPStatusSnapshot, error) {
	return wuwei.UpdateDevice(d.library, req)
}

func (d *Desktop) MCPStatus() wuwei.MCPStatusSnapshot {
	return wuwei.MCPStatus(d.library)
}

type PersonalFrame struct {
	Key   string `json:"key"`
	Frame string `json:"frame"`
}

func (d *Desktop) WatchPersonal(ctx context.Context, key, machine string) error {
	return wuwei.WatchPersonal(ctx, d.library, machine, func(frame string) error {
		d.uiMu.Lock()
		w := d.window
		d.uiMu.Unlock()
		if w == nil {
			return errors.New("个人助手窗口已关闭")
		}
		return personalEvents.Emit(w, PersonalFrame{Key: key, Frame: frame})
	})
}

func (d *Desktop) GitStatus(ctx context.Context) wuwei.GitStatus {
	return wuwei.InspectGitStatus(ctx, d.Preferences().Root)
}

func (d *Desktop) GitDiff(ctx context.Context) wuwei.GitDiffResult {
	return wuwei.InspectGitDiff(ctx, d.Preferences().Root)
}

func (d *Desktop) GitSync(ctx context.Context, target wuwei.GitSyncTarget) wuwei.GitActionResult {
	return wuwei.RunGitSync(ctx, d.Preferences().Root, target)
}

func (d *Desktop) GitPull(ctx context.Context) wuwei.GitActionResult {
	return wuwei.RunGitPull(ctx, d.Preferences().Root)
}

func (d *Desktop) GitCommit(ctx context.Context, message string, files []string) wuwei.GitActionResult {
	return wuwei.RunGitCommit(ctx, d.Preferences().Root, message, files)
}

func (d *Desktop) GitPush(ctx context.Context) wuwei.GitActionResult {
	return wuwei.RunGitPush(ctx, d.Preferences().Root)
}

type pdfReply struct {
	data    wuwei.PDFResponse
	message string
}

func (d *Desktop) requestPDF(ctx context.Context, req wuwei.PDFRequest) (wuwei.PDFResponse, error) {
	d.uiMu.Lock()
	w := d.window
	d.uiMu.Unlock()
	if w == nil {
		return wuwei.PDFResponse{}, errors.New("PDF reader unavailable")
	}
	req.ID = rand.Text()
	done := make(chan pdfReply, 1)
	d.pdfPending.Store(req.ID, done)
	defer d.pdfPending.Delete(req.ID)
	if err := pdfRequests.Emit(w, req); err != nil {
		return wuwei.PDFResponse{}, err
	}
	select {
	case <-ctx.Done():
		return wuwei.PDFResponse{}, ctx.Err()
	case reply := <-done:
		if reply.message != "" {
			return wuwei.PDFResponse{}, errors.New(reply.message)
		}
		return reply.data, nil
	}
}

func (d *Desktop) AnswerPDF(id string, data wuwei.PDFResponse, message string) {
	if ch, ok := d.pdfPending.LoadAndDelete(id); ok {
		ch.(chan pdfReply) <- pdfReply{data, message}
	}
}

func (d *Desktop) ConsumeWorkspaceActions() []wuwei.WorkspaceGroupAction {
	d.uiMu.Lock()
	d.workspaceReady = true
	d.uiMu.Unlock()
	root := d.Preferences().Root
	actions, err := wuwei.DrainWorkspaceActions(d.dataDir, root)
	if err != nil {
		return nil
	}
	return actions
}

func (d *Desktop) flushWorkspaceActions() {
	d.uiMu.Lock()
	ready, w := d.workspaceReady, d.window
	d.uiMu.Unlock()
	if !ready || w == nil {
		return
	}
	root := d.Preferences().Root
	actions, err := wuwei.DrainWorkspaceActions(d.dataDir, root)
	if err != nil {
		return
	}
	for _, act := range actions {
		_ = workspaceActions.Emit(w, act)
	}
}

// Language returns the preference, which can differ from the displayed locale
// when the user follows the system language.
func (d *Desktop) Language() string {
	if tag := mygo.App.ChosenLocale(); tag != "" {
		return tag
	}
	return "system"
}

func (d *Desktop) SetLanguage(preference string) error {
	switch preference {
	case "system":
		mygo.App.SetLocale("")
	case "en", "zh-CN":
		mygo.App.SetLocale(preference)
	default:
		return errors.New("unsupported language")
	}
	return nil
}

// The viewer owns the saved preference. Match native controls and menus to it.
func (d *Desktop) SetTheme(preference string) error {
	switch source := mygo.ThemeSource(preference); source {
	case mygo.ThemeSystem, mygo.ThemeLight, mygo.ThemeDark:
		mygo.Theme.SetSource(source)
		return nil
	default:
		return errors.New("unsupported theme")
	}
}

// FileMenu only chooses an action. The viewer still owns draft checks and
// confirmations, and keeps the path in the vault that opened the menu.
func (d *Desktop) FileMenu(ctx context.Context, folder bool) string {
	win := mygo.CallerWindow(ctx)
	if win == nil {
		return ""
	}
	var action string
	item := func(label, id string) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Click: func(*mygo.MenuItem, *mygo.Window) { action = id }}
	}
	var items []*mygo.MenuItem
	if folder {
		items = []*mygo.MenuItem{
			item(uiText("在此新建笔记…", "New Note Here…"), "create"),
			item(uiText("新建子文件夹…", "New Subfolder…"), "mkdir"),
			mygo.Separator(),
			item(uiText("重命名或移动文件夹…", "Rename or Move Folder…"), "folder"),
		}
	} else {
		items = []*mygo.MenuItem{
			item(uiText("重命名或移动…", "Rename or Move…"), "move"),
			item(uiText("归档…", "Archive…"), "archive"),
			mygo.Separator(),
			item(uiText("移入回收站…", "Move to Trash…"), "trash"),
		}
	}
	mygo.NewMenu(items).Popup(win)
	return action
}

func uiText(zh, en string) string {
	// Locale may dispatch to the UI thread, which is unavailable before startup.
	if !mygo.App.IsReady() || strings.HasPrefix(mygo.App.Locale(), "zh") {
		return zh
	}
	return en
}

func (d *Desktop) CopyPath(path string) error { return mygo.Clipboard.Write(transfer.TextData(path)) }

func (d *Desktop) ExportAnnotations(ctx context.Context, markdown string) error {
	name, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: mygo.CallerWindow(ctx), Title: uiText("导出工作组标注", "Export group annotations"),
		DefaultPath: "annotations.md", Filters: []mygo.FileFilter{{Name: "Markdown", Extensions: []string{"md"}}},
	})
	if err != nil || name == "" || ctx.Err() != nil {
		return cmp.Or(err, ctx.Err())
	}
	if !strings.EqualFold(filepath.Ext(name), ".md") {
		return errors.New(uiText("请选择 Markdown 文件", "Choose a Markdown file"))
	}
	return os.WriteFile(name, []byte(markdown), 0600)
}

func (d *Desktop) SyncAnnotations(ctx context.Context, root string, paths []string) (bool, error) {
	dirs, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx), Directory: true, CreateDirectories: true,
		Title:       uiText("为当前库选择专用同步目录，将读写本组摘录和批注", "Choose a dedicated sync directory for this vault's quotes and comments"),
		ButtonLabel: uiText("双向同步", "Sync both ways"),
	})
	if err != nil || len(dirs) == 0 || ctx.Err() != nil {
		return false, cmp.Or(err, ctx.Err())
	}
	describe := func(m *wuwei.Annotation) string {
		if m == nil {
			return uiText("已删除", "Deleted")
		}
		place := fmt.Sprintf(uiText("第 %d 行", "Line %d"), m.Line)
		if m.Page > 0 {
			place = fmt.Sprintf(uiText("第 %d 页", "Page %d"), m.Page)
		}
		status := uiText("待解决", "Open")
		if m.Resolved {
			status = uiText("已解决", "Resolved")
		}
		detail := place + " · " + m.Color + " · " + status + "\n" + m.Note + "\n" + m.Quote
		if len(m.Replies) > 0 {
			detail += "\n" + m.Replies[len(m.Replies)-1].Answer
		}
		runes := []rune(detail)
		if len(runes) > 450 {
			detail = string(runes[:450]) + "…"
		}
		return detail
	}
	err = wuwei.SyncAnnotations(d.library, ctx, root, paths, dirs[0], func(path string, local, remote *wuwei.Annotation) (*wuwei.Annotation, error) {
		choice, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent: mygo.CallerWindow(ctx), Type: mygo.MessageQuestion,
			Title: uiText("标注同步冲突", "Annotation conflict"), Message: path,
			Detail:  uiText("本机", "Local") + "\n" + describe(local) + "\n\n" + uiText("共享目录", "Shared folder") + "\n" + describe(remote),
			Buttons: []string{uiText("跳过此文档", "Skip document"), uiText("采用本机版本", "Keep local"), uiText("采用共享版本", "Keep shared")},
		})
		if err != nil {
			return nil, err
		}
		switch choice.Button {
		case 1:
			return local, nil
		case 2:
			return remote, nil
		}
		return nil, errors.New(uiText("保留两端更改，已跳过此文档", "Kept both versions and skipped the document"))
	})
	return err == nil, err
}
func (d *Desktop) RevealPath(relPath string) error {
	return wuwei.RevealPath(d.Preferences().Root, relPath)
}
func (d *Desktop) MCPCommand() (string, error) { return os.Executable() }

func (d *Desktop) InstallMCP(clientID, cli string) (wuwei.MCPInstallResult, error) {
	prefs := d.Preferences()
	if strings.TrimSpace(prefs.Root) == "" {
		return wuwei.MCPInstallResult{}, errors.New(uiText("请先打开一个知识库", "Open a vault first."))
	}
	if strings.TrimSpace(cli) == "" {
		exe, err := os.Executable()
		if err != nil {
			return wuwei.MCPInstallResult{}, err
		}
		cli = exe
	}
	return wuwei.InstallMCPClient(clientID, cli, prefs.Root, prefs.Model)
}

func (d *Desktop) ManageSkills(ctx context.Context, req wuwei.SkillRequest) (wuwei.SkillResult, error) {
	return wuwei.ManageSkills(ctx, d.library, req)
}

func (d *Desktop) ManageAgentFiles(ctx context.Context, req wuwei.AgentFileRequest) (wuwei.AgentFileResult, error) {
	return wuwei.ManageAgentFiles(ctx, d.library, req)
}

func (d *Desktop) InstallHTTPMCP(ctx context.Context, clientID, machine string) (wuwei.MCPInstallResult, error) {
	return wuwei.InstallHTTPMCP(ctx, d.library, clientID, machine)
}

func (d *Desktop) ChooseFolder(ctx context.Context) (string, error) {
	if !d.opening.TryLock() {
		return "", nil
	}
	defer d.opening.Unlock()
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx), Directory: true, DefaultPath: d.config.Root,
		Title: uiText("打开 Markdown 文件夹", "Open a Markdown folder"), ButtonLabel: uiText("打开", "Open"), Message: uiText("选择要在 Wuwei 中阅读、编辑和检索的笔记文件夹", "Choose the notes folder to read, edit and search in Wuwei."),
	})
	if err != nil || len(paths) == 0 || ctx.Err() != nil {
		return "", cmp.Or(err, ctx.Err())
	}
	return d.open(paths[0])
}

// Automatic switches keep the supplied history in place. An explicit open
// moves the chosen folder to the front.
func (d *Desktop) open(path string, keepRecent ...string) (string, error) {
	prevRoot := d.config.Root
	dir, err := wuwei.OpenFolder(d.library, path)
	if err != nil {
		return "", err
	}
	next := d.config
	next.Root = dir
	next.Recent = keepRecent
	if keepRecent == nil {
		next.Recent = []string{dir}
		for _, prev := range d.config.Recent {
			if prev != dir && len(next.Recent) < 10 {
				next.Recent = append(next.Recent, prev)
			}
		}
	}
	// Prompts admitted after CloseAll must already see the new root.
	d.setPreferences(next)
	if d.agent != nil {
		if prevRoot != "" && prevRoot != dir {
			d.agent.CloseAll()
		}
		wuwei.ObserveIndex(d.library, func(ev wuwei.IndexEvent) {
			d.agent.winMu.RLock()
			w := d.agent.window
			d.agent.winMu.RUnlock()
			if w != nil {
				_ = indexEvents.Emit(w, ev)
			}
		})
	}
	if err := saveSettings(d.configPath, next); err != nil {
		if keepRecent != nil {
			return dir, err
		}
		log.Printf("Wuwei: 无法记录已打开的文件夹: %v", err)
	}
	return dir, nil
}

func (d *Desktop) saveACPConfig(cfg acp.Config) error {
	d.opening.Lock()
	defer d.opening.Unlock()
	next := d.config
	next.ACP = cfg
	if err := saveSettings(d.configPath, next); err != nil {
		return err
	}
	d.setPreferences(next)
	return nil
}

// A vault switch holds opening while waiting for retiring workflow jobs.
// Those jobs must still be able to read the last published preferences.
func (d *Desktop) setPreferences(next settings) {
	d.configMu.Lock()
	d.config = next
	d.configMu.Unlock()
}

func (d *Desktop) Preferences() settings {
	d.configMu.RLock()
	defer d.configMu.RUnlock()
	cfg := d.config
	cfg.Recent = slices.Clone(cfg.Recent)
	return cfg
}

func unchangedFolder(root string) bool {
	actual, err := filepath.EvalSymlinks(root)
	return err == nil && actual == root
}

func (d *Desktop) OpenRecent(root string) (string, error) {
	d.opening.Lock()
	defer d.opening.Unlock()
	if !slices.Contains(d.config.Recent, root) {
		return "", errors.New(uiText("请通过系统选择器授权该目录", "Choose the folder in the system dialog to grant access."))
	}
	if !unchangedFolder(root) {
		return "", errors.New(uiText("目录已变化，请重新选择", "The folder has changed. Choose it again."))
	}
	return d.open(root)
}

func (d *Desktop) RemoveRecent(root string) (string, error) {
	d.opening.Lock()
	defer d.opening.Unlock()
	next := d.Preferences()
	active := root == next.Root
	if !active && !slices.Contains(next.Recent, root) {
		return next.Root, nil
	}
	next.Recent = slices.DeleteFunc(next.Recent, func(r string) bool { return r == root })
	if active {
		for _, candidate := range next.Recent {
			if !unchangedFolder(candidate) {
				continue
			}
			// Once the library has switched, a settings error must not trigger another switch.
			if dir, err := d.open(candidate, next.Recent...); dir != "" {
				return dir, err
			}
		}
		next.Root, next.Recent = "", nil
	}
	if err := saveSettings(d.configPath, next); err != nil {
		return "", err
	}
	if active {
		wuwei.CloseFolder(d.library)
	}
	d.setPreferences(next)
	if active && d.agent != nil {
		d.agent.CloseAll()
	}
	return next.Root, nil
}

func (d *Desktop) ChooseModel(ctx context.Context) (string, error) {
	d.opening.Lock()
	defer d.opening.Unlock()
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Directory: true, DefaultPath: d.config.Model, Title: uiText("选择 BGE 模型文件夹", "Choose a BGE model folder")})
	if err != nil || len(paths) == 0 {
		return "", err
	}
	model := paths[0]
	reg := func(file string) bool {
		f, err := os.Stat(filepath.Join(model, file))
		return err == nil && f.Mode().IsRegular()
	}
	if !reg("tokenizer.json") || (!reg("model.onnx") && !reg("onnx/model.onnx")) {
		return "", errors.New(uiText("需要 tokenizer.json 和 model.onnx", "The model requires tokenizer.json and model.onnx."))
	}
	next := d.config
	next.Model = model
	if err := saveSettings(d.configPath, next); err != nil {
		return "", err
	}
	d.setPreferences(next)
	wuwei.ConfigureModel(d.library, model)
	return model, nil
}

func (d *Desktop) CreateVault(ctx context.Context, name, template string) (string, error) {
	d.opening.Lock()
	defer d.opening.Unlock()
	if !filepath.IsLocal(name) || name == "." || strings.ContainsAny(name, "/\\") || strings.TrimSpace(name) == "" {
		return "", errors.New(uiText("请输入有效文件夹名", "Enter a valid folder name."))
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Directory: true, Title: uiText("选择新知识库的上级文件夹", "Choose a parent folder for the new vault")})
	if err != nil || len(paths) == 0 || ctx.Err() != nil {
		return "", cmp.Or(err, ctx.Err())
	}
	root, err := initVault(paths[0], name, template)
	if err != nil {
		return "", err
	}
	return d.open(root)
}

func initVault(parent, name, template string) (string, error) {
	root := filepath.Join(parent, name)
	switch template {
	case "", "blank":
		if err := os.Mkdir(root, 0700); err != nil {
			return "", err
		}
		return root, nil
	}
	var embedded fs.FS
	var subdir string
	switch template {
	case "personal":
		embedded, subdir = examples.Personal, "Personal"
	case "workspace":
		embedded, subdir = examples.Workspace, "Workspace"
	case "research":
		embedded, subdir = examples.Research, "research"
	case "cs329z":
		embedded, subdir = examples.CS329Z, "CS329Z"
	default:
		return "", errors.New(uiText("未知模板", "Unknown vault template"))
	}
	sample, err := fs.Sub(embedded, subdir)
	if err != nil {
		return "", err
	}
	if err := os.Mkdir(root, 0700); err != nil {
		return "", err
	}
	if err := os.CopyFS(root, sample); err != nil {
		return "", err
	}
	return root, nil
}

func (d *Desktop) TryDemo() (string, error) {
	d.opening.Lock()
	defer d.opening.Unlock()
	parent := filepath.Dir(d.configPath)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return "", err
	}
	root := filepath.Join(parent, "CS329Z")
	if info, err := os.Lstat(root); errors.Is(err, fs.ErrNotExist) {
		if _, err := initVault(parent, "CS329Z", "cs329z"); err != nil {
			return "", err
		}
	} else if err != nil || !info.IsDir() {
		return "", errors.New(uiText("无法打开示例目录", "Could not open the example folder."))
	}
	return d.open(root)
}

func saveSettings(path string, config settings) error {
	data, err := json.Marshal(config)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".desktop-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		cache, err := os.UserCacheDir()
		if err != nil {
			return err
		}
		return wuwei.Run(append([]string{"mcp", "-data", filepath.Join(cache, "Wuwei", "desktop")}, os.Args[2:]...))
	}
	app := mygo.App
	app.SetName("Wuwei")
	app.SetLanguages("en", "zh-CN")
	if !app.RequestSingleInstanceLock() {
		return nil
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	dataDir := filepath.Join(cache, "Wuwei", "desktop")
	d := &Desktop{dataDir: dataDir, configPath: filepath.Join(config, "Wuwei", "desktop.json")}
	if data, err := os.ReadFile(d.configPath); err == nil && json.Unmarshal(data, &d.config) != nil {
		d.config = settings{}
	}
	flag.StringVar(&d.config.Root, "root", d.config.Root, "Markdown folder to open")
	flag.StringVar(&d.config.Model, "model", d.config.Model, "Local BGE model directory")
	flag.Parse()
	appCtx, cancelApp := context.WithCancel(context.Background())
	defer cancelApp()
	d.library = wuwei.NewLibrary(appCtx, dataDir, d.config.Model)
	d.agent = newAgent(d)
	mygo.Bind(d.library, d, d.agent, auxiliary.NewAssistant(func() string { return d.Preferences().Root }))
	// 生成绑定时 Run 直接返回，不执行 OnQuit。此路径不启动任何后台服务。
	if os.Getenv("MYGO_GENERATE") != "" {
		return app.Run()
	}
	wuwei.SetPDFHandler(d.library, d.requestPDF)
	d.agent.mcpInfo, err = wuwei.StartDynamicMCP(appCtx, d.library)
	if err != nil {
		log.Printf("Wuwei: 无法启动内置 HTTP MCP: %v", err)
	}
	go d.agent.manager.StartHostd(appCtx, d.config.Root)
	wuwei.SetAgentConfigSource(d.library, d.agent.Config)
	app.OnQuit(func() { cancelApp(); d.agent.manager.Retire(); wuwei.CloseLibrary(d.library) })
	_ = wuwei.WatchWorkspaceActions(appCtx, dataDir, d.flushWorkspaceActions)
	var window *mygo.Window
	var awaitingFirstShow bool
	focusWindow := func() {
		if window == nil || awaitingFirstShow || window.IsDestroyed() {
			return
		}
		if window.IsMinimized() {
			window.Restore()
		}
		window.Show()
		window.Focus()
	}
	app.OnSecondInstance(func(_ []string, _ string) { focusWindow() })
	app.OnActivate(func(visible bool) {
		if !visible {
			focusWindow()
		}
	})
	act := func(label, key, name string) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Accelerator: "CmdOrCtrl+" + key, Click: func(_ *mygo.MenuItem, w *mygo.Window) {
			if w != nil {
				_ = commands.Emit(w, name)
			}
		}}
	}
	setMenu := func() {
		appMenu := &mygo.MenuItem{Role: mygo.RoleAppMenu}
		settingsItem := act(uiText("设置…", "Settings…"), ",", "settings")
		viewItems := []*mygo.MenuItem{}
		sidebarKey := "\\"
		if runtime.GOOS == "darwin" {
			sidebarKey = "Ctrl+S"
			appMenu.Submenu = []*mygo.MenuItem{
				{Role: mygo.RoleAbout}, mygo.Separator(), settingsItem, mygo.Separator(),
				{Role: mygo.RoleServices}, mygo.Separator(),
				{Role: mygo.RoleHide}, {Role: mygo.RoleHideOthers}, {Role: mygo.RoleUnhide},
				mygo.Separator(), {Role: mygo.RoleQuit},
			}
		} else {
			viewItems = append(viewItems, settingsItem)
		}
		viewItems = append(viewItems, act(uiText("切换侧栏", "Toggle Sidebar"), sidebarKey, "sidebar"),
			mygo.Separator(), &mygo.MenuItem{Role: mygo.RoleToggleFullScreen})
		app.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
			appMenu,
			{Label: uiText("文件", "File"), Submenu: []*mygo.MenuItem{
				act(uiText("知识库…", "Vault…"), "O", "open"),
				act(uiText("新建笔记…", "New note…"), "N", "new"),
				act(uiText("搜索笔记…", "Search notes…"), "K", "search"),
				act(uiText("AI 助手面板", "AI assistant"), "J", "agent"),
				mygo.Separator(), {Role: mygo.RoleClose},
			}},
			{Role: mygo.RoleEditMenu},
			{Label: uiText("显示", "View"), Submenu: viewItems},
			{Role: mygo.RoleWindowMenu},
		}))
	}
	app.OnLocaleChanged(func(string) { setMenu() })
	app.WhenReady(func() {
		setMenu()
		var problem error
		if d.config.Root != "" {
			if root, err := filepath.Abs(d.config.Root); err == nil {
				_, problem = d.open(root)
			} else {
				problem = err
			}
		}
		window = mygo.NewWindow(mygo.WindowOptions{
			Title: "Wuwei", URL: "/", StateKey: "workspace", Width: 1440, Height: 920, MinWidth: 880, MinHeight: 560,
			TitleBarStyle: mygo.TitleBarHiddenInset, TitleBarHeight: 48,
			Hidden: true, Transparent: true, Vibrancy: mygo.VibrancySidebar,
			BackgroundColor: "light-dark(#fbfaf7, #21211f)",
		})
		awaitingFirstShow = true
		window.OnShow(func() { awaitingFirstShow = false })
		window.OnReadyToShow(window.Show)
		window.OnClose(d.requestClose)
		d.uiMu.Lock()
		d.window = window
		d.uiMu.Unlock()
		d.agent.winMu.Lock()
		d.agent.window = window
		d.agent.winMu.Unlock()
		window.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
			if e.URL != "mygo://localhost/" {
				e.PreventDefault()
			}
		})
		if problem != nil {
			go mygo.Dialog.Error(uiText("无法打开上次的笔记库", "Could not reopen your last vault"), problem.Error())
		}
	})
	return app.Run()
}
