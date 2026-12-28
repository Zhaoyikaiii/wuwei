package acp

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	hostv2 "wuwei.local/app/internal/hostpb/wuwei/host/v2"
)

// AgentHost pins routes for one operation (including a board/session
// preflight). Local gRPC is optional when an outbound host is available.
type AgentHost struct {
	manager *Manager
	peers   map[string]*wsPeer
	mu      sync.Mutex
	checked map[string]*herdrTermSnap
}

func (m *Manager) AgentHost(ctx context.Context) (*AgentHost, error) {
	if m.isRetired() {
		return nil, errHerdrRetired
	}
	a := &AgentHost{manager: m, peers: map[string]*wsPeer{}, checked: map[string]*herdrTermSnap{}}
	for _, p := range m.opts.Hub.executionPeers() {
		a.peers[p.machine.Name] = p
	}
	// A collector or its retained history can serve the events API even when
	// there is no local daemon or execution peer.
	if len(a.peers) == 0 && !m.opts.Hub.HasPeers() && !m.opts.Hub.HasEvents() {
		if _, err := m.HostClient(ctx); err != nil {
			return nil, err
		}
	}
	return a, nil
}

func wsAgent(t herdrTermSnap) *hostv2.AgentInstance {
	state, msg, kind := herdrStatus(t.Status)
	program := firstNonEmpty(t.Agent, t.Template, t.Labels["wuwei_kind"], terminalProgram(t))
	a := &hostv2.AgentInstance{
		AgentId: t.Address, Address: t.Address, Machine: terminalMachine(t.Address), Kind: strings.TrimSuffix(program, ".exe"),
		Source: hostv2.AgentSource_AGENT_SOURCE_MANAGED_HERDR, Transport: hostv2.TransportMode_TRANSPORT_MODE_HERDR_PTY,
		Pid: uint32(max(t.PID, 0)), CreatedMs: t.CreatedMS, Turn: uint64(max(t.Turn, 0)),
		Name: t.Name, Title: t.Title, State: cmp.Or(t.State, "live"), Cwd: terminalCwd(t), Argv: t.Argv,
		Status: &hostv2.AgentStatus{State: state, Message: msg, Kind: kind},
		Labels: t.Labels, VaultRoot: t.Labels["wuwei_vault"], GroupId: t.Labels["wuwei_group"],
		Cols: uint32(max(t.Cols, 0)), Rows: uint32(max(t.Rows, 0)),
	}
	if t.ExitCode != nil {
		a.HasExitCode = true
		a.ExitCode = int32(*t.ExitCode)
	}
	a.Controllable = a.State == "live" && !a.HasExitCode
	return a
}

func (a *AgentHost) terminal(id string) *wsTerminal {
	if strings.Contains(id, "/") && !strings.HasPrefix(id, "codex-structured:") {
		a.mu.Lock()
		defer a.mu.Unlock()
		return &wsTerminal{peer: a.peers[terminalMachine(id)], checked: a.checked[id]}
	}
	return nil
}

func (a *AgentHost) GetAgent(ctx context.Context, id string) (*hostv2.AgentInstance, error) {
	if c := a.terminal(id); c != nil {
		t, err := c.getTerminal(ctx, id)
		if err != nil {
			return nil, err
		}
		a.mu.Lock()
		a.checked[id] = &t
		a.mu.Unlock()
		return wsAgent(t), nil
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return nil, err
	}
	return c.GetAgent(ctx, id)
}

func (a *AgentHost) machines(local []*hostv2.MachineInfo) []*hostv2.MachineInfo {
	local = slices.DeleteFunc(local, func(m *hostv2.MachineInfo) bool { return !m.GetLocal() })
	for _, name := range slices.Sorted(maps.Keys(a.peers)) {
		m := a.peers[name].status()
		local = append(local, &hostv2.MachineInfo{Name: name, Host: m.Host, Version: m.Version, State: m.State})
	}
	return local
}

func (a *AgentHost) ListMachines(ctx context.Context) ([]*hostv2.MachineInfo, error) {
	var machines []*hostv2.MachineInfo
	c, err := a.manager.HostClient(ctx)
	if err == nil {
		machines, err = c.ListMachines(ctx)
	}
	if err != nil && len(a.peers) == 0 && !a.manager.opts.Hub.HasPeers() {
		return nil, err
	}
	return a.machines(machines), nil
}

func (a *AgentHost) ListAgents(ctx context.Context, r *hostv2.ListAgentsRequest) (*hostv2.ListAgentsResponse, error) {
	result := &hostv2.ListAgentsResponse{}
	var localErr error
	var wg sync.WaitGroup
	names := slices.Sorted(maps.Keys(a.peers))
	lists := make([][]herdrTermSnap, len(names))
	errs := make([]error, len(names))
	if r.Machine != "" && r.Machine != "local" && a.peers[r.Machine] == nil {
		return nil, errWSOffline
	}
	for i, name := range names {
		if r.Machine != "" && name != r.Machine {
			continue
		}
		wg.Go(func() {
			read, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			lists[i], errs[i] = a.peers[name].terminals(read)
		})
	}
	if r.Machine == "" || r.Machine == "local" {
		c, err := a.manager.HostClient(ctx)
		localErr = err
		if err == nil {
			local, err := c.ListAgents(ctx, r)
			localErr = err
			if local != nil {
				result = local
			}
		}
	}
	wg.Wait()
	if localErr != nil && (len(names) == 0 && !a.manager.opts.Hub.HasPeers() || r.Machine == "local") {
		return nil, localErr
	}
	result.Machines = a.machines(result.Machines)
	result.Agents = slices.DeleteFunc(result.Agents, func(t *hostv2.AgentInstance) bool {
		return strings.Contains(t.GetAgentId(), "/") && !strings.HasPrefix(t.GetAgentId(), "codex-structured:")
	})
	for i, list := range lists {
		if r.Machine != "" && errs[i] != nil {
			return nil, errs[i]
		}
		for _, t := range list {
			agent := wsAgent(t)
			if (r.VaultRoot == "" || sameVaultPath(r.VaultRoot, agent.VaultRoot)) && (r.GroupId == "" || r.GroupId == agent.GroupId) && (r.IncludeFinished || agent.State != "finished") {
				result.Agents = append(result.Agents, agent)
			}
		}
	}
	return result, nil
}

func (a *AgentHost) ListRecentEvents(ctx context.Context, r *hostv2.ListRecentEventsRequest) (*hostv2.ListRecentEventsResponse, error) {
	var remote []*hostv2.HostEvent
	hub := a.manager.opts.Hub
	if hub != nil {
		remote = hub.events.list(r)
	}
	if hub.pairedMachine(r.Machine) || a.terminal(r.AgentId) != nil {
		return &hostv2.ListRecentEventsResponse{Events: remote}, nil
	}
	c, err := a.manager.HostClient(ctx)
	var events *hostv2.ListRecentEventsResponse
	if err == nil {
		events, err = c.ListRecentEvents(ctx, r)
	}
	if len(remote) == 0 {
		if err != nil && r.Machine == "" && (hub.HasPeers() || hub.HasEvents()) {
			return &hostv2.ListRecentEventsResponse{}, nil
		}
		return events, err
	}
	if events == nil {
		events = &hostv2.ListRecentEventsResponse{}
	}
	events.Events = append(events.Events, remote...)
	slices.SortStableFunc(events.Events, func(x, y *hostv2.HostEvent) int { return cmp.Compare(x.TimestampMs, y.TimestampMs) })
	if n := int(r.Limit); n > 0 && len(events.Events) > n {
		events.Events = events.Events[len(events.Events)-n:]
	}
	return events, nil
}

func (a *AgentHost) SendPrompt(ctx context.Context, r *hostv2.SendPromptRequest) (*hostv2.SendPromptResponse, error) {
	if c := a.terminal(r.AgentId); c != nil {
		var reply hostv2.SendPromptResponse
		err := c.do(ctx, "send", r.AgentId, map[string]any{"text": r.Text, "wait": r.Wait, "timeout": r.TimeoutSeconds, "allow_blocked": false, "force": r.Force}, &reply)
		return &reply, err
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return nil, err
	}
	return c.SendPrompt(ctx, r)
}

func (a *AgentHost) InterruptAgent(ctx context.Context, id string) error {
	if c := a.terminal(id); c != nil {
		return c.interruptTerminal(ctx, id)
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return err
	}
	return c.InterruptAgent(ctx, id)
}

func (a *AgentHost) KillAgent(ctx context.Context, id string) error {
	if c := a.terminal(id); c != nil {
		return c.killTerminal(ctx, id)
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return err
	}
	return c.KillAgent(ctx, id)
}

func (a *AgentHost) ReadOutput(ctx context.Context, r *hostv2.ReadOutputRequest) (*hostv2.ReadOutputResponse, error) {
	if c := a.terminal(r.AgentId); c != nil {
		text, err := c.readTerminal(ctx, r.AgentId, int(r.Lines))
		if r.StripAnsi {
			text = StripTerminalANSI(text)
		}
		return &hostv2.ReadOutputResponse{Text: text}, err
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return nil, err
	}
	return c.ReadOutput(ctx, r)
}

func (a *AgentHost) SpawnAgent(ctx context.Context, r *hostv2.SpawnAgentRequest) (*hostv2.AgentInstance, error) {
	p := a.peers[r.Machine]
	if p == nil {
		if r.Machine != "" && r.Machine != "local" {
			return nil, errWSOffline
		}
		c, err := a.manager.HostClient(ctx)
		if err != nil {
			return nil, err
		}
		return c.SpawnAgent(ctx, r)
	}
	if len(r.Env) > 0 {
		return nil, errors.New("hostd does not accept arbitrary environment variables")
	}
	labels := map[string]string{}
	maps.Copy(labels, r.Labels)
	for k, v := range map[string]string{"wuwei_vault": r.VaultRoot, "wuwei_group": r.GroupId, "wuwei_card": r.CardId, "wuwei_kind": r.Kind} {
		if v != "" {
			labels[k] = v
		}
	}
	params := map[string]any{"labels": labels}
	env := map[string]string{}
	if g := r.WorkspaceGrant; g != nil {
		base := p.status().MCPURL()
		if base == "" {
			return nil, errors.New("客户端未启动 MCP 代理")
		}
		env = workspaceGrantEnv(&WorkspaceGrant{Token: g.McpToken, URL: base + "/workspace"}, g.WorkspaceId, CapabilityRuleFromProto(r.CapabilityRules[r.Kind]).Workspace)
	}
	if len(r.CapabilityRules) > 0 {
		rules := map[string]CapabilityRule{}
		for name, rule := range r.CapabilityRules {
			rules[name] = CapabilityRuleFromProto(rule)
		}
		raw, err := json.Marshal(rules)
		if err != nil {
			return nil, err
		}
		env["WUWEI_CLI_RULES"] = string(raw)
		if r.StandaloneCliMode || r.WorkspaceGrant == nil {
			env["WUWEI_CLI_MODE"] = "standalone"
		}
	}
	if len(env) > 0 {
		params["env"] = env
	}
	if r.Cwd != "" {
		params["cwd"] = r.Cwd
	}
	if r.Name != "" {
		params["name"] = r.Name
	}
	if cmd := cmp.Or(r.Command, r.Kind); cmd != "" && cmd != "shell" {
		argv := append([]string{cmd}, r.Args...)
		if r.Prompt != "" {
			if !herdrPromptFlag(argv[len(argv)-1]) && !slices.Contains(argv, "--") {
				if cmd == "agy" || cmd == "gemini" {
					argv = append(argv, "-i")
				} else {
					argv = append(argv, "--")
				}
			}
			argv = append(argv, r.Prompt)
		}
		params["argv"] = argv
	} else if len(r.Args) > 0 || r.Prompt != "" {
		return nil, errors.New("missing hostd WS command")
	}
	t, err := p.spawn(ctx, params)
	if err != nil {
		return nil, err
	}
	return wsAgent(t), nil
}

func (a *AgentHost) GetHostInfo(ctx context.Context) (*hostv2.HostInfo, error) {
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return nil, err
	}
	return c.GetHostInfo(ctx)
}

func (a *AgentHost) RespondPermission(ctx context.Context, r *hostv2.RespondPermissionRequest) error {
	if c := a.terminal(r.AgentId); c != nil {
		allow := r.Allow
		switch r.OptionId {
		case "yes", "allow":
			allow = true
		case "no", "deny":
			allow = false
		case "":
		default:
			return errors.New("unknown permission option")
		}
		key := "n"
		if allow {
			key = "y"
		}
		return c.sendKeys(ctx, r.AgentId, []string{key, "enter"})
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return err
	}
	return c.RespondPermission(ctx, r)
}

func (a *AgentHost) ReportHookEvent(ctx context.Context, r *hostv2.ReportHookEventRequest) error {
	if a.terminal(r.AgentId) != nil {
		return errors.New("remote hooks must originate at hostd")
	}
	c, err := a.manager.HostClient(ctx)
	if err != nil {
		return err
	}
	return c.ReportHookEvent(ctx, r)
}

func (a *AgentHost) ReadSessionTools(ctx context.Context, machine string, req SessionToolRequest) SessionTools {
	if machine == "" {
		return ReadSessionTools(ctx, req)
	}
	if a == nil || a.peers[machine] == nil {
		return SessionTools{Issue: "reader"}
	}
	ctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	raw, err := a.peers[machine].call(ctx, "host.tools", req)
	var data SessionTools
	if err != nil || json.Unmarshal(raw, &data) != nil {
		return SessionTools{Issue: "reader"}
	}
	return data
}
