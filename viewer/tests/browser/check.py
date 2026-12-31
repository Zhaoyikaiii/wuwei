"""Browser regression tests. Install playwright and run python -m playwright install chromium."""
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect


def check_mobile_approvals(page):
    page.set_viewport_size({"width": 320, "height": 568})
    page.emulate_media(reduced_motion="reduce", color_scheme="dark")
    page.goto("http://reader.test/index.html?kanban&briefing&review&projects&firstApproval#personal")
    page.locator(".mobile-new").tap()
    launch = page.locator(".mobile-launch")
    launch.locator("fieldset > label select").select_option("devbox")
    launch.get_by_role("button", name="Agent", exact=True).tap()
    agent = launch.get_by_role("button", name="选择 Agent")
    approval = launch.get_by_role("combobox", name="本次审批")
    agent.tap()
    bubble = page.get_by_role("dialog", name="选择 Agent 与模型")
    expect(bubble).to_be_visible()
    bubble.get_by_role("button", name=re.compile(r"^agy\b")).tap()
    bubble.get_by_role("option", name=re.compile("默认模型")).tap()
    approval.select_option("auto")
    expect(approval).to_have_value("auto")
    for width, theme in [(320, "dark"), (411, "light")]:
        page.emulate_media(color_scheme=theme)
        page.set_viewport_size({"width": width, "height": 568})
        assert launch.evaluate("""root => [root, ...root.querySelectorAll('.mobile-scroll,.mobile-launch-options')]
            .every(el => el.scrollWidth <= el.clientWidth)""")
        assert approval.bounding_box()["height"] >= 40
    agent.tap()
    expect(bubble).to_be_visible()
    bubble.get_by_role("button", name=re.compile(r"^gemini\b")).tap()
    bubble.get_by_role("option", name=re.compile("默认模型")).tap()
    expect(approval).to_have_value("default")
    expect(approval.locator("option[value=auto]")).to_have_count(0)
    launch.get_by_role("button", name="终端", exact=True).tap()
    expect(approval).not_to_be_attached()
    launch.get_by_role("button", name="返回").tap()


def check_mobile_approval_details(page):
    page.set_viewport_size({"width": 320, "height": 568})
    page.emulate_media(reduced_motion="reduce", color_scheme="dark")
    page.goto("http://reader.test/index.html?view=mobile&kanban&review&projects&briefing&firstApproval&workspaceTest&agentFlow#personal")
    page.evaluate("""() => {
        const id = 'devbox/t6c', machine = 'devbox', pid = 44, created_ms = 1200
        const terminal = {title:'检查授权正文', address:id, machine, pid, turn:3,
            state:'live', status:'blocked', program:'codex', group_id:'default'}
        agentFlow.sessions.unshift({current_vault:true, created_ms, machine_state:'connected', kind:'permission', terminal})
        kanban.executions[id] = {
            agent:{id, machine, state:'permission', provider:'codex', herdr:true, title:terminal.title},
            pid, created_ms, turn:3, events:[], observed_ms:Date.now(),
            messages:[{role:'assistant',text:'此前进度',at:1300}]}
    }""")
    page.locator(".mobile-row").filter(has_text="检查授权正文").tap(timeout=10000)
    panel = page.locator(".mobile-session")
    expect(panel.locator(".mobile-prompt")).to_contain_text("没有收到这次审批的内容")
    expect(panel.locator(".mdeck-key-allow")).to_be_disabled()
    terminal = panel.get_by_role("button", name="查看终端", exact=True)
    terminal.focus()
    expect(terminal).to_be_focused()
    expect(terminal).to_be_in_viewport()
    tabs = panel.locator(".mdeck-bottom-tabs")
    assert tabs.evaluate("""e => e.scrollWidth <= e.clientWidth &&
        [...e.querySelectorAll('button')].every(b => b.offsetHeight >= 44 && b.offsetWidth >= 44 && !!b.querySelector('svg.icon') && !!b.getAttribute('aria-label'))""")
    tabs.get_by_role("button", name="待处理").tap()
    expect(panel.locator(".mdeck-approval-allow")).to_be_disabled()
    expect(panel.locator(".mdeck-approval-note")).to_contain_text("没有收到这次审批的内容")
    prompt = "允许检查发布记录吗？" + "release/" * 35 + "最后一项"
    page.evaluate("""justification => {
        kanban.executions['devbox/t6c'].tools = [{call_id:'call-1',name:'exec_command',state:'started',
            started_ms:1400,args:JSON.stringify({justification})}]
    }""", prompt)
    panel.locator('.mobile-header [aria-label="刷新"]').tap()
    expect(panel.locator(".mdeck-approval-code")).to_have_text(prompt)
    expect(panel.locator(".mdeck-approval-allow")).to_be_enabled()
    tabs.get_by_role("button", name="对话").tap()
    for width, theme in [(320, "dark"), (390, "light")]:
        page.emulate_media(color_scheme=theme)
        page.set_viewport_size({"width": width, "height": 568})
        expect(panel.locator(".mobile-prompt")).to_have_text(prompt)
        expect(panel.locator(".mdeck-key-allow")).to_be_in_viewport()
        assert panel.evaluate("""root => [root, root.querySelector('.mobile-prompt')]
            .every(el => el.scrollWidth <= el.clientWidth)""")
        panel.get_by_role("button", name="查看全文", exact=True).tap()
        expect(panel.locator(".mdeck-approval-code")).to_have_text(prompt)
        panel.locator(".mdeck-approval-allow").scroll_into_view_if_needed()
        expect(panel.locator(".mdeck-approval-allow")).to_be_in_viewport()
        tabs.get_by_role("button", name="对话").tap()
    page.evaluate("""() => {
        const execution = kanban.executions['devbox/t6c']
        execution.approval_requests = [{at:1250, kind:'permission', turn:2,
            title:'允许查看上一轮的发布记录吗？' + 'app/'.repeat(50) + '结尾'}]
        execution.tools = [
          {name:'wait',call_id:'wait-1',state:'completed',started_ms:1250,completed_ms:1350,
            args:JSON.stringify({cell_id:'cell-5'}),output:'构建完成'},
          {name:'exec_command',call_id:'call-1',state:'started',started_ms:1400,
            args:JSON.stringify({justification:'允许读取工作区改动吗？',cmd:'git diff --stat'})}
        ]
    }""")
    panel.locator('.mobile-header [aria-label="刷新"]').tap()
    tabs.get_by_role("button", name="待处理").tap()
    expect(panel.locator('.mdeck-approval-input')).to_contain_text("git diff --stat")
    requests = panel.locator('.mah-row')
    expect(requests).to_have_count(1)
    requests.locator('button').tap()
    expect(requests.locator('pre')).to_contain_text("结尾")
    requests.locator('button').press("Escape")
    expect(requests.locator('button')).to_have_attribute("aria-expanded","false")
    tools = panel.locator('.mdeck-completed-rail')
    tools.locator('.console-toggle').tap()
    expect(tools.locator('.console-detail')).to_contain_text("构建完成")
    assert panel.locator('.mdeck-approvals-view').evaluate("el => el.scrollWidth <= el.clientWidth")
    panel.locator(".mobile-back").tap()
    expect(panel).not_to_be_attached()


def check_phone_workspace(page):
    page.set_viewport_size({"width": 375, "height": 730})
    page.emulate_media(reduced_motion="reduce", color_scheme="dark")
    page.goto("http://reader.test/index.html?view=mobile&kanban&projects&briefing&shell#personal")
    page.locator(".mobile-tabs").get_by_role("button", name="工作流").tap()
    nav = page.locator(".nav-phone")
    steps = page.locator(".wf-steps")
    expect(steps).to_contain_text("核对发布日志")
    expect(page.locator(".wf-canvas")).not_to_be_attached()
    expect(page.locator(".wf-details")).not_to_be_visible()
    for width,height,theme in [(375,730,"dark"), (780,390,"dark"), (320,568,"light")]:
        page.set_viewport_size({"width":width,"height":height})
        page.emulate_media(color_scheme=theme)
        expect(steps).to_be_visible()
        expect(nav).to_be_in_viewport()
        assert nav.bounding_box()["y"] >= height-68
        assert nav.evaluate("""e => e.scrollWidth <= e.clientWidth &&
            [...e.querySelectorAll(':scope > button')].every(b => b.offsetHeight >= 44 && b.offsetWidth >= 44 && !!b.querySelector('svg.icon') && !!b.getAttribute('aria-label'))""")
        assert page.locator(".wf-head").evaluate("e => e.scrollWidth <= e.clientWidth")
    steps.locator(".wf-steps-title").tap()
    expect(page.locator(".wf-list")).to_be_visible()
    expect(page.locator(".wf-main")).not_to_be_visible()
    page.locator(".wf-list-item > button").first.tap()
    steps.locator(".wf-step").first.tap()
    expect(page.locator(".wf-inspector")).to_contain_text("执行频率")
    assert page.locator(".wf-details").bounding_box()["width"] >= 300
    page.locator(".wf-pane-nav button").first.tap()
    steps.get_by_role("button", name="添加步骤").tap()
    expect(page.locator(".wf-block").last).to_be_in_viewport()
    page.locator(".wf-pane-nav button").first.tap()
    steps.get_by_role("button", name="画布").tap()
    expect(page.locator(".wf-canvas")).to_be_visible()
    page.locator(".wf-pane-nav button").first.tap()
    steps.get_by_role("button", name="工作流设置").tap()
    name = page.locator(".wf-inspector input").first
    name.fill("手机端编辑未保存的工作流")
    page.locator(".wf-pane-nav button").first.tap()
    expect(steps).to_contain_text("手机端编辑未保存的工作流")
    page.once("dialog",lambda dialog:dialog.dismiss())
    nav.locator("[data-nav=projects]").tap()
    expect(steps).to_be_visible()
    page.once("dialog",lambda dialog:dialog.accept())
    nav.locator("[data-nav=projects]").tap()
    segments = page.locator(".project-tabs [role=radio]")
    expect(segments).to_have_count(5)
    for item in segments.all():
        expect(item).to_be_in_viewport()
        assert item.bounding_box()["height"] >= 40
    segments.last.tap()
    expect(segments.last).to_have_attribute("aria-checked","true")
    nav.locator("[data-nav=projects]").press("ArrowRight")
    expect(nav.locator(":scope > button").last).to_be_focused()
    page.keyboard.press("Enter")
    expect(nav.get_by_role("menuitem", name="知识库")).to_be_visible()
    page.keyboard.press("Escape")
    nav.locator(".mobile-return").tap()
    expect(page.locator(".mobile-tabs")).to_be_visible()


def check_session_pause(page, permission=False):
    page.set_viewport_size({"width": 320, "height": 640})
    page.emulate_media(reduced_motion="reduce", color_scheme="dark")
    page.goto("http://reader.test/index.html?view=mobile&kanban&review&projects&briefing&firstApproval&workspaceTest&agentFlow#personal")
    page.evaluate("""permission => {
        const id = 'devbox/t6b', machine = 'devbox', pid = 43, created_ms = 1200
        const terminal = {title:'核对发布计划', address:id, machine, pid, turn:1,
            state:'live', status:'working', program:'codex', group_id:'default'}
        agentFlow.sessions.unshift({current_vault:true, created_ms, machine_state:'connected', terminal})
        const execution = kanban.executions[id] = {
            agent:{id, machine, state:'working', provider:'codex', herdr:true}, pid, created_ms, turn:1,
            tools_issue:'unidentified', controls:{version:'v1', pause:true, fork:'brief'},
            messages:[{role:'user',text:'检查移动端和桌面端',at:created_ms}], events:[], observed_ms:Date.now()}
        if (permission) {
            terminal.status = execution.agent.state = 'permission'
            execution.detail = agentFlow.sessions[0].message = '是否运行检查？'
            delete execution.tools_issue
        }
        const fetch = window.fetch
        window.turnRequests = []
        window.fetch = async (url, init) => {
            if (url === '/api/agent/herdr/keys') {
                turnRequests.push('unexpected input')
                return Response.json({ok:false})
            }
            if (url !== '/api/personal/session') return fetch(url, init)
            const req = JSON.parse(init.body)
            turnRequests.push(req)
            const paused = req.action === 'pause'
            terminal.status = execution.agent.state = paused ? 'idle' : 'working'
            delete execution.tools_issue
            delete execution.detail
            execution.controls = paused ? {version:'v2', resume:true, can_receive:true, fork:'brief'} : {version:'v3', pause:true, fork:'brief'}
            return Response.json({id, action:req.action})
        }
    }""", permission)
    page.locator(".mobile-row").filter(has_text="核对发布计划").tap(timeout=10000)
    panel = page.locator(".mobile-session")
    expect(panel.locator(".mobile-message")).to_contain_text("检查移动端和桌面端")
    expect(panel).not_to_contain_text("无法确认会话 ID")
    draft = panel.locator(".mobile-compose textarea")
    pause = panel.get_by_role("button", name="暂停", exact=True)
    expect(pause).to_be_enabled()
    primary = panel.locator(".mobile-compose .ui-compose-send")
    expect(primary).to_have_count(1)
    expect(panel.locator('.mobile-compose [type="submit"]')).to_have_count(0)
    assert pause.bounding_box()["height"] >= 40
    assert panel.locator(".mobile-compose").evaluate("el => el.scrollWidth <= el.clientWidth")
    pause.tap()
    dialog = page.get_by_role("dialog", name="确认暂停")
    expect(dialog).to_be_visible()
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    page.keyboard.press("Escape")
    expect(dialog).not_to_be_attached()
    expect(pause).to_be_focused()
    assert page.evaluate("turnRequests.length") == 0
    draft.fill("保留草稿")
    expect(primary).to_have_attribute("aria-label", "发送")
    expect(pause).not_to_be_attached()
    if permission:
        expect(panel.locator(".mdeck-key-allow")).to_be_enabled()
        panel.locator(".mdeck-bottom-tabs").get_by_role("button", name="待处理").tap()
        expect(panel.locator(".mdeck-approval-card .session-turn button")).to_be_enabled()
        assert panel.locator(".mdeck-approval-card").evaluate("el => el.scrollWidth <= el.clientWidth")
        pause.tap()
        expect(dialog).to_contain_text("不发送批准或拒绝")
        dialog.get_by_role("button", name="取消", exact=True).tap()
        panel.locator(".mdeck-bottom-tabs").get_by_role("button", name="对话").tap()
        expect(draft).to_have_value("保留草稿")
    panel.locator('.mobile-compose [aria-haspopup="menu"]').tap()
    panel.get_by_role("menuitem", name="暂停", exact=True).tap()
    dialog.get_by_role("button", name="确认暂停", exact=True).tap()
    page.emulate_media(color_scheme="light")
    page.set_viewport_size({"width": 390, "height": 700})
    expect(draft).to_have_value("保留草稿")
    expect(primary).to_have_attribute("aria-label", "发送")
    draft.fill("")
    expect(primary).to_have_attribute("aria-label", "继续")
    primary.tap()
    page.get_by_role("dialog", name="确认继续").get_by_role("button", name="确认继续").tap()
    expect(pause).to_be_enabled()
    expect(draft).to_have_value("")
    page.evaluate("""() => {
        agentFlow.sessions[0].terminal.status = 'done'
        const execution = kanban.executions['devbox/t6b']
        execution.agent.state = 'done'
        execution.controls = {version:'v4', can_receive:true, fork:'brief'}
        execution.messages.push({role:'assistant', text:'发布检查已完成', at:2000})
    }""")
    panel.locator('.mobile-header [aria-label="刷新"]').tap()
    expect(panel).to_contain_text("发布检查已完成")
    expect(primary).to_have_attribute("aria-label", "发送")
    expect(primary).to_be_disabled()
    expect(panel.get_by_role("button", name="继续", exact=True)).not_to_be_attached()
    page.evaluate(r"""() => {
        kanban.executions['devbox/t6b'].tools = [{
          name:'exec', state:'completed', started_ms:1500, completed_ms:1800,
          args:'await tools.apply_patch(`*** Begin Patch\n*** Update File: src/check.ts\n@@\n-old\n+new\n*** End Patch`)'
        }]
    }""")
    panel.locator('.mobile-header [aria-label="刷新"]').tap()
    panel.locator(".mdeck-bottom-tabs").get_by_role("button", name="变更").tap()
    expect(panel.locator(".mdeck-diff-file")).to_contain_text("src/check.ts")
    expect(panel.locator(".sc-diff-code")).to_contain_text("new")
    expect(panel.locator('a[href^="zed:"]')).to_have_count(0)
    assert page.evaluate("turnRequests") == [
        {"action": "pause", "id": "devbox/t6b", "version": "v1"},
        {"action": "resume", "id": "devbox/t6b", "version": "v2"},
    ]


def check_touch_terminal(page):
    page.set_viewport_size({"width": 320, "height": 480})
    page.emulate_media(reduced_motion="reduce", color_scheme="dark")
    page.goto("http://reader.test/index.html?view=mobile&kanban&review&projects&briefing&firstApproval&workspaceTest&agentFlow#personal")
    page.evaluate(r"""() => {
        const id = 'devbox/t3z', machine = 'devbox', pid = 42, created_ms = 1000
        agentFlow.sessions.push({current_vault:true, created_ms, machine_state:'connected',
            terminal:{title:'cd work', address:id, machine, pid, state:'live', program:'zsh', cols:66, rows:43}})
        kanban.executions[id] = {agent:{id, machine, state:'live', provider:'zsh', herdr:true}, pid, created_ms,
            events:[{kind:'lifecycle', state:'created', at:created_ms}], observed_ms:Date.now()}
        const fetch = window.fetch, watches = new Map(), BaseES = window.EventSource
        window.tty = {input:'', opened:[], closed:[], sizes:[], sent:[], observed:0, observedClosed:0}
        let activeObserver = null
        window.EventSource = class extends BaseES {
            constructor(url) {
                super(url)
                if (url.split('?')[0].endsWith('/api/agent/herdr/watch')) {
                    tty.observed++
                    activeObserver = this
                    queueMicrotask(() => {
                        this.onmessage?.({data: JSON.stringify({cols:66, rows:43})})
                        this.onmessage?.({data: JSON.stringify({data: btoa('~ % cd work\r\nwork % ')})})
                    })
                }
            }
            close() {
                if (activeObserver === this) { tty.observedClosed++; activeObserver = null }
                super.close?.()
            }
        }
        window.fetch = async (url, init) => {
            if (url === '/api/agent/herdr/keys') {
                const req = JSON.parse(init.body)
                tty.sent.push(req)
                if (activeObserver && req.text) {
                    activeObserver.onmessage?.({data: JSON.stringify({data: btoa(req.text + '\r\n/Users/demo/work\r\nwork % ')})})
                }
                return Response.json({ok:true})
            }
            if (url !== '/api/agent/herdr/shell') return fetch(url, init)
            const req = JSON.parse(init.body), key = req.watch_id
            if (req.terminal !== id || req.instance.pid !== pid || req.instance.created_ms !== created_ms)
                throw Error('Wrong terminal')
            if (req.action === 'open') {
                tty.opened.push(key)
                tty.sizes.push([req.cols,req.rows])
                watches.set(key, {pending:['~ % cd work\r\nwork % ']})
                return Response.json({cols:req.cols, rows:req.rows, can_control:true})
            }
            const stream = watches.get(key)
            if (req.action === 'read') {
                const chunk = stream.pending.shift() ?? await new Promise(resolve => stream.read = resolve)
                return Response.json(chunk ? {data:btoa(chunk)} : {ended:true})
            }
            if (req.action === 'close') {
                tty.closed.push(key)
                stream?.read?.('')
                watches.delete(key)
            }
            if (req.action === 'resize') tty.sizes.push([req.cols,req.rows])
            if (req.action === 'input') {
                const raw = atob(req.data)
                tty.input += raw
                const echo = raw.replaceAll('\r', '\r\n/Users/demo/work\r\nwork % ')
                if (stream.read) { stream.read(echo); delete stream.read }
                else stream.pending.push(echo)
            }
            return Response.json({})
        }
    }""")
    page.locator(".mobile-header").get_by_role("button", name="刷新").tap()
    page.locator(".mobile-row").filter(has_text="cd work").tap()
    detail = page.locator(".mobile-session")
    screen = detail.get_by_role("region", name="终端")
    rows = screen.locator(".xterm-rows")
    expect(rows).to_contain_text("work %")
    expect(detail.locator(".mobile-message,.ap-face,.mobile-compose,.mobile-switch")).to_have_count(0)
    # Default synced observer mode: sends command & keys without resizing remote PTY.
    cmd_input = detail.locator(".mpty-input")
    cmd_input.fill("pwd")
    cmd_input.press("Enter")
    expect(rows).to_contain_text("/Users/demo/work")
    for key in ["Tab", "向上键", "Ctrl+C", "Esc"]:
        detail.locator(".mpty-keys").get_by_role("button", name=key, exact=True).tap()
    page.wait_for_function("tty.sent.length === 5 && tty.opened.length === 0")
    assert detail.evaluate("e => e.scrollWidth <= e.clientWidth")
    # Switch to Direct PTY mode for raw interactive input (e.g., vim / TUIs).
    detail.locator(".mpty-keys").get_by_role("button", name="直输模式").tap()
    expect(rows).to_contain_text("work %")
    screen.tap()
    expect(screen.locator(".xterm-helper-textarea")).to_be_focused()
    page.keyboard.type("pwd")
    page.wait_for_function("tty.input === 'pwd'")
    expect(rows).to_contain_text("work % pwd")
    page.keyboard.press("Enter")
    expect(rows).to_contain_text("/Users/demo/work")
    for key in ["Tab", "向上键", "Ctrl+C", "Esc"]:
        detail.get_by_role("button", name=key, exact=True).tap()
    page.keyboard.press("Backspace")
    page.wait_for_function(r"tty.input === 'pwd\r\t\x1b[A\x03\x1b\x7f'")
    # Soft keyboards can commit text or delete a character without keydown.
    page.keyboard.insert_text("中文")
    screen.locator(".xterm-helper-textarea").evaluate("""el => {
        for (const inputType of ['deleteContentBackward', 'insertLineBreak'])
            el.dispatchEvent(new InputEvent('beforeinput', {inputType, cancelable:true}))
    }""")
    page.wait_for_function(r"new TextDecoder().decode(Uint8Array.from(tty.input, c => c.charCodeAt(0))).endsWith('中文\x7f\r')")
    assert detail.evaluate("e => e.scrollWidth <= e.clientWidth")
    # Opening the soft keyboard freezes remote PTY dimensions so PowerShell/TUIs do not collapse.
    page.set_viewport_size({"width":320, "height":380})
    expect(detail).to_have_attribute("data-keyboard", "true")
    page.wait_for_timeout(180)
    assert page.evaluate("tty.sizes.length === 1")
    # Dismissing the keyboard reconciles remote PTY rows to the current viewport.
    screen.locator(".xterm-helper-textarea").evaluate("el => el.blur()")
    page.wait_for_function("tty.sizes.at(-1)[1] < tty.sizes[0][1]")
    assert page.evaluate("tty.sizes.every(([cols]) => cols === tty.sizes[0][0])")
    page.evaluate("kanban.executions['devbox/t3z'].agent.provider = 'codex'")
    expect(detail.locator(".mobile-compose textarea")).to_be_visible()
    expect(detail.locator(".mobile-title strong")).to_contain_text("Codex")
    expect(screen).not_to_be_attached()
    assert page.evaluate("tty.opened.length === 1 && tty.opened[0] === tty.closed[0]")
    detail.locator(".mobile-compose textarea").fill("保留草稿")
    page.evaluate("kanban.executions['devbox/t3z'].agent.provider = 'zsh'")
    expect(rows).to_contain_text("work %")
    expect(detail.locator(".mobile-compose,.terminal-preview")).to_have_count(0)
    assert page.evaluate("tty.opened.length === 2")


def check_touch_images(page):
    page.set_viewport_size({"width": 375, "height": 800})
    page.emulate_media(reduced_motion="reduce", color_scheme="light")
    page.goto("http://reader.test/index.html?view=mobile&kanban&review&projects&briefing&firstApproval&workspaceTest&agentFlow#personal")
    page.evaluate("kanban.executions['devbox/t33'].controls = {version:'busy', pause:true, fork:'brief'}")
    page.locator(".mdeck-agent").filter(has_text="构建验证").locator("button.ap-face").tap()
    spotlight = page.locator(".ap-spotlight")
    expect(spotlight).to_contain_text("65%")
    spotlight.locator(".ap-hero button").tap()
    expect(spotlight).to_contain_text("跳起来了")
    spotlight.get_by_text("继续对话").tap()
    form = page.locator(".mobile-compose")
    expect(form.locator(".ui-compose-send")).to_have_attribute("aria-label", "暂停")
    expect(page.locator(".mobile-title .ap-face")).to_be_visible()
    box = form.bounding_box()
    assert box["x"] >= 16 and box["x"] + box["width"] <= 359, box
    page.evaluate("""() => {
        const original = window.fetch
        window.imagesSent = []
        window.fetch = (path, init) => {
            if (path === '/api/personal/session-images') {
                imagesSent.push(JSON.parse(init.body))
                return Promise.resolve(Response.json({ok:imagesSent.length > 1}))
            }
            if (typeof path === 'string' && path.startsWith('/api/personal/chat-images')) {
                imagesSent.push(JSON.parse(init.body))
                return original(path.replace('chat-images','chat'),init)
            }
            return original(path, init)
        }
    }""")
    image = {"name":"test.png","mimeType":"image/png","buffer":page.screenshot()}
    form.locator("input[type=file]").set_input_files([image,image])
    expect(form.locator(".photos-strip img")).to_have_count(2)
    expect(form.locator(".ui-compose-send")).to_have_attribute("aria-label", "发送")
    expect(form.locator(".ui-compose-send")).to_be_enabled()
    form.locator(".photos-strip button").first.tap()
    form.locator("textarea").fill("查看图片")
    form.locator("[type=submit]").tap()
    expect(form.locator("[type=submit]")).to_have_attribute("aria-label","重试")
    expect(form.locator(".photos-strip img")).to_have_count(1)
    form.locator("[type=submit]").tap()
    expect(form.locator(".photos-strip img")).to_have_count(0)
    assert page.evaluate("""imagesSent.length === 2 && imagesSent.every(m => m.terminal === 'devbox/t33' &&
        m.text === '查看图片' && m.images.length === 1 && m.images[0].startsWith('/9j/'))""")
    page.locator(".mobile-session .mobile-back").tap()
    page.locator(".mdeck-brand button.ap-face").tap()
    spotlight.get_by_text("Personal Bot").tap()
    panel = page.locator(".personal-panel")
    panel.locator(".mw-bar .ap-face").tap()
    spotlight.get_by_text("继续对话").tap()
    panel.locator("input[type=file][accept='image/*']").set_input_files(image)
    expect(panel.locator(".photos-strip img")).to_have_count(1)
    panel.locator(".personal-send").tap()
    page.wait_for_function("imagesSent.length === 3")
    assert page.evaluate("imagesSent[2].message === '请查看图片' && imagesSent[2].images.length === 1")


def check_touch_handoff(page):
    """在隔离的会话和笔记接口上完成两次交接，中途整页刷新，验证新会话能续写原笔记。"""
    page.set_viewport_size({"width": 320, "height": 568})
    page.goto("http://reader.test/index.html?kanban&review&projects&briefing&workspaceTest&agentFlow#personal")
    history = {"prompts": [], "writes": []}
    for hop, theme in enumerate(["light", "dark", "dark"]):
        if hop:
            page.reload()
        page.emulate_media(reduced_motion="reduce", color_scheme=theme)
        page.evaluate(r"""state => {
            window.relay = state
            const {prompts, writes} = state
            function addSession(n) {
                const id = 'devbox/t' + (60 + n), machine = 'devbox', pid = 160 + n, created_ms = 10000 + n
                const agent = ['agy','codex','claude'][n]
                const terminal = {address:id, title:'接力回归' + n, machine, pid, agent, state:'live',
                  status:'done', turn:n ? 1 : 23, group_id:'default', cwd:'/work/project'}
                agentFlow.sessions.push({current_vault:true, created_ms, machine_state:'connected', terminal})
                kanban.executions[id] = {agent:{id, machine, state:'done', provider:agent, herdr:true},
                  pid, created_ms, turn:terminal.turn, events:[], observed_ms:Date.now(), messages:[]}
                return terminal
            }
            addSession(prompts.length)
            const fetch = window.fetch
            window.fetch = async (url, init) => {
                if (url === '/api/agent/herdr/keys') {
                    const body = JSON.parse(init.body)
                    const exec = kanban.executions[body.terminal]
                    exec.turn++
                    exec.messages.push({role:'assistant',at:Date.now(),text:'已完成\n'.repeat(13) +
                        'x'.repeat(90) + '\n下一步核对 ' + body.terminal})
                    return Response.json({ok:true})
                }
                if (url === '/api/agent/herdr/spawn') {
                    prompts.push(JSON.parse(init.body).prompt)
                    return Response.json(addSession(prompts.length))
                }
                if (url.startsWith('/api/note?') && url.includes('handoffs')) {
                    const path = new URL(url, location.origin).searchParams.get('path')
                    return writes.at(-1)?.path === path ? Response.json({...writes.at(-1), content_hash:'h' + writes.length})
                      : new Response('', {status:404})
                }
                if (url === '/api/canvas/create' || url === '/api/canvas/edit') {
                    const {note} = JSON.parse(init.body)
                    writes.push({...note, url})
                    return Response.json({path:note.path, content_hash:'h' + writes.length})
                }
                return fetch(url, init)
            }
        }""", history)
        page.locator(".mobile-header").get_by_role("button", name="刷新").tap()
        row = page.locator(".mobile-row").filter(has_text=f"接力回归{hop}")
        if not hop:
            row.scroll_into_view_if_needed()
            box = row.bounding_box()
            cdp = page.context.new_cdp_session(page)
            cdp.send("Input.dispatchTouchEvent", {"type":"touchStart", "touchPoints":[
                {"x":box["x"] + box["width"]/2, "y":box["y"] + box["height"]/2}]})
            action = page.get_by_role("button", name="交接 / 换模型")
            expect(action).to_be_visible()
            cdp.send("Input.dispatchTouchEvent", {"type":"touchEnd", "touchPoints":[]})
            cdp.detach()
            action.tap()
        else:
            row.tap()
            page.locator(".mobile-session .mobile-header").get_by_role("button", name="详情").tap()
            page.locator(".mobile-handoff-btn").tap()
        sheet = page.locator(".mobile-handoff")
        expect(sheet.locator(".sh-timeline-item")).to_have_count(hop)
        if hop:
            expect(sheet.locator(".sh-link .ui-path")).to_have_attribute("title", history["writes"][0]["path"])
            entry = sheet.locator(".sh-timeline-item").last
            expect(entry.locator("strong")).to_have_text(f"R{hop}")
            entry.locator("summary").press("Enter")
            expect(entry.locator("p")).to_be_visible()
            expect(entry.locator("p")).to_contain_text(f"下一步核对 devbox/t{59 + hop}")
        assert sheet.locator(".sh-drawer").evaluate("el => el.scrollWidth <= el.clientWidth")
        if hop == 2:
            page.keyboard.press("Escape")
            expect(sheet).not_to_be_attached()
            break
        sheet.get_by_role("button", name="一键交接").tap()
        expect(sheet).not_to_be_attached(timeout=8000)
        expect(page.locator(".mobile-session .mobile-title")).to_contain_text(f"接力回归{hop + 1}")
        history = page.evaluate("relay")
        note = history["writes"][-1]
        assert len(history["writes"]) == len(history["prompts"]) == hop + 1
        assert note["url"] == ("/api/canvas/edit" if hop else "/api/canvas/create")
        if hop:
            assert note["expected_hash"] == "h1"
        assert note["path"] == history["writes"][0]["path"]
        assert f'任务记录：{note["path"]}' in history["prompts"][-1]
        assert f"下一步核对 devbox/t{60 + hop}" in history["prompts"][-1]
        assert f"`devbox/t{60 + hop}` → `devbox/t{61 + hop}`" in note["content"]
    page.close()


def check_mobile_companion(page):
    page.set_viewport_size({"width": 411, "height": 792})
    page.goto("http://reader.test/index.html?kanban&briefing&review&projects&firstApproval#personal")
    shell = page.locator(".mobile-shell")
    expect(shell.locator(".mobile-row")).to_contain_text("签名授权")
    assert not page.evaluate("requests.includes('/api/graph')")
    shell.locator(".mobile-row").click()
    expect(shell.locator(".mobile-detail")).to_contain_text("等待授权")
    expect(shell.locator(".mobile-prompt")).to_contain_text("本地钥匙串")
    expect(shell.get_by_role("button", name="允许 (y)")).to_be_enabled()
    shell.locator(".mobile-session .mobile-header").get_by_role("button", name="详情", exact=True).click()
    shell.locator(".mdeck-info-actions").get_by_role("button", name="换模型", exact=True).click()
    handoff_sheet = shell.locator(".mobile-handoff")
    expect(handoff_sheet).to_be_visible()
    expect(handoff_sheet.get_by_role("combobox", name="本次审批")).to_have_value("default")
    assert handoff_sheet.evaluate("el => el.scrollWidth <= el.clientWidth")
    handoff_sheet.get_by_role("button", name="返回", exact=True).click()
    expect(handoff_sheet).not_to_be_attached()
    shell.locator(".mobile-compose textarea").fill("核对签名")
    shell.locator(".mobile-back").click()
    page.set_viewport_size({"width": 641, "height": 792})
    expect(shell).not_to_be_attached()
    page.set_viewport_size({"width": 411, "height": 792})
    shell.locator(".mobile-row").click()
    expect(shell.locator(".mobile-compose textarea")).to_have_value("核对签名")
    assert not page.evaluate("kanban.attached.length")
    shell.locator(".mobile-back").click()
    assert shell.locator(".mobile-tabs").evaluate("""e => e.scrollWidth <= e.clientWidth &&
        [...e.querySelectorAll(':scope > button')].every(b => b.offsetHeight >= 44 && b.offsetWidth >= 44 && !!b.querySelector('svg.icon') && !!b.getAttribute('aria-label'))""")
    for tab in ["通知", "任务", "笔记"]:
        if tab == "通知":
            shell.locator(".mobile-switch").get_by_text(tab).click()
        elif tab == "笔记":
            shell.locator(".mobile-tabs").get_by_role("button", name="更多").click()
            shell.locator(".mobile-tabs").get_by_role("menuitem", name="笔记").click()
        else:
            shell.locator(".mobile-tabs").get_by_role("button", name=tab).click()
        if tab == "任务":
            expect(shell.locator(".project-row")).to_have_count(6)
            expect(shell.locator(".project-hub header select")).not_to_be_focused()
        for width in [320, 411, 640]:
            page.set_viewport_size({"width": width, "height": 792})
            assert shell.evaluate("""s => [s, ...s.querySelectorAll('.mobile-scroll,.project-content,.project-row,.mobile-tabs')]
                .every(el => el.scrollWidth <= el.clientWidth)""")
    shell.locator(".mobile-workspace").click()
    expect(page.locator(".tab-workspace")).to_be_visible()
    expect(page.locator(".global-plot")).to_have_count(0)
    page.locator(".tw-heading").get_by_role("button", name="无限画布").click()
    expect(page.locator(".mobile-return")).to_be_visible()


def check_kanban(page):
    page.emulate_media(reduced_motion="reduce")
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/index.html?kanban&view=workspace#personal")
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    board = page.locator(".kanban-sheet")
    page.locator(".canvas-more").click()
    toolbar = page.get_by_role("button", name="打开默认看板", exact=True)
    expect(toolbar).to_be_enabled()
    assert "Tasks" in toolbar.get_attribute("title")
    toolbar.click()
    expect(board).to_have_accessible_name("看板 · Tasks")
    expect(board.locator(".kb-open")).to_contain_text("验证移列")
    page.keyboard.press("Escape")
    dock = page.locator(".walk-dock [data-dock-board]")
    expect(dock).to_be_visible()
    page.keyboard.press("g")
    page.keyboard.press("b")
    expect(board).to_be_visible()
    expect(dock).not_to_be_attached()
    page.keyboard.press("/")
    search = board.get_by_role("searchbox")
    expect(search).to_be_focused()
    search.fill("不存在")
    expect(board.locator(".kb-open")).not_to_be_attached()
    search.press("Escape")
    expect(search).to_have_value("")
    search.press("Escape")
    expect(board).to_be_focused()

    # A non-groupable first view must not hide the other available boards.
    page.keyboard.press("g")
    page.keyboard.press("v")
    picker = page.locator(".rel-picker-modal")
    picker.get_by_role("button", name="看板 · Tasks").press("Enter")
    expect(picker).not_to_be_attached()
    expect(board).to_have_accessible_name("看板 · Tasks")
    page.keyboard.press("g")
    page.keyboard.press("v")
    picker.get_by_role("tab", name="Team").click()
    picker.get_by_role("button", name="看板", exact=True).click()
    expect(board).to_have_accessible_name("看板 · Team")
    all_statuses = board.get_by_role("button", name="全部状态")
    all_statuses.click()
    board.get_by_role("button", name="固定到当前工作组").click()
    page.reload()
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    expect(board).to_have_accessible_name("看板 · Team")
    expect(all_statuses).to_have_attribute("aria-pressed", "true")
    page.locator(".canvas-more").click()
    assert "Team" in toolbar.get_attribute("title")
    if not page.locator(".canvas-explorer").is_visible():
        page.get_by_role("button", name="展开目录栏").click()
    page.get_by_role("button", name="视图选项 · Tasks").click()
    page.locator(".view-layout-options").get_by_role("button", name="看板").click()
    page.get_by_role("button", name="收起目录栏").click()
    expect(board).to_have_accessible_name("看板 · Tasks")
    board.get_by_role("button", name="关闭看板").click()
    expect(board).to_have_accessible_name("看板 · Team")

    # The note changed externally between the board read and the menu action.
    move = board.get_by_role("combobox", name="移动「验证移列」")
    expect(move).to_be_enabled()
    expect(move.locator('option[value="done"]')).not_to_be_attached()
    page.evaluate("kanban.note.content = kanban.note.content.replace('todo','done')")
    move.select_option("in_progress")
    expect(board.get_by_role("alert")).to_contain_text("属性已变化")
    assert page.evaluate("kanban.edits") == []
    page.evaluate("kanban.note.content = kanban.note.content.replace('done','todo')")
    board.get_by_role("button", name="刷新看板").click()
    move.select_option("in_progress")
    running = board.locator('[data-value="in_progress"] .kb-item')
    expect(running.locator(".kb-open")).to_be_focused()
    running.drag_to(board.locator('[data-value="done"] .kb-stack'))
    expect(board.locator('[data-value="done"] .kb-open')).to_contain_text("验证移列")
    expect(move).not_to_be_attached()
    assert page.evaluate("kanban.edits") == [
        {"path": "demo.md", "expected_hash": "v1", "content": "---\nstatus: in_progress\n---\n# 验证移列\n"},
        {"path": "demo.md", "expected_hash": "v2", "content": "---\nstatus: done\n---\n# 验证移列\n"},
    ]

    board.locator(".kb-open").click()
    note = page.locator('.walk-card[data-note-path="demo.md"]')
    expect(note).to_be_visible()
    expect(note).to_be_focused()
    page.locator(".tile-all").click()
    page.wait_for_function("""() => {
        const note = document.querySelector('.walk-card[data-note-path="demo.md"]').getBoundingClientRect()
        const board = document.querySelector('.kanban-sheet').getBoundingClientRect()
        return (note.right < board.left || board.right < note.left)
          && Math.abs(note.top - board.top) < 2 && Math.abs(note.width - board.width) < 2
    }""")
    page.locator(".dock-all").click()
    expect(dock).to_be_visible()
    dock.click()
    expect(board).to_be_visible()
    for width in [375, 320]:
        page.set_viewport_size({"width": width, "height": 812})
        page.wait_for_function("document.querySelector('.kanban-sheet').offsetWidth <= innerWidth")
        assert board.locator(".kb-controls").evaluate("e => e.scrollWidth <= e.clientWidth")
        assert page.locator(".canvas-toolbar").evaluate("e => e.scrollWidth <= e.clientWidth")
        expect(page.locator(".walk-dock .dock-note")).to_be_in_viewport(ratio=0.9)
    board.get_by_role("button", name="取消固定看板").click()
    page.keyboard.press("g")
    page.keyboard.press("v")
    expect(picker).to_be_visible()
    assert picker.locator(".qv-tabs-wrap").bounding_box()["width"] > 200
    assert page.evaluate("personalWrites") == []

    page.goto("http://reader.test/index.html?kanban&view=kanban#personal")
    expect(board).to_have_accessible_name("看板 · Tasks")
    expect(board.locator(".kb-open")).to_be_in_viewport()
    board.get_by_role("button", name="关闭看板").click()
    expect(board).not_to_be_attached()
    page.set_viewport_size({"width": 1280, "height": 800})
    expect(board).not_to_be_attached()
    assert page.evaluate("personalWrites") == []


def check_compact_kanban(page):
    page.set_viewport_size({"width": 320, "height": 640})
    page.goto("http://reader.test/index.html?kanban&tracking&stack&view=kanban#personal")
    board = page.locator(".kanban-sheet")
    strip = board.get_by_role("group", name="切换看板列")
    tabs = strip.get_by_role("button")
    lanes = board.locator(".kb-lanes")
    search = board.get_by_role("searchbox")
    expect(tabs).to_have_count(3)
    expect(tabs.first).to_have_attribute("aria-pressed", "true")
    expect(board.locator(".kb-lanes header")).to_have_count(0)
    tabs.last.click()
    expect(board.locator("[data-value=done]")).to_be_in_viewport(ratio=0.95)
    expect(board.get_by_role("button", name="在「已完成」中新建")).to_be_visible()
    tabs.last.press("ArrowLeft")
    expect(tabs.nth(1)).to_be_focused()
    expect(board.locator('[data-path="build.md"]')).to_be_in_viewport(ratio=0.95)
    # A scrollable stack in an offscreen column must not capture Tab.
    assert board.locator("[data-value=todo] .kb-stack").evaluate("el => el.scrollHeight > el.clientHeight")
    page.keyboard.press("Tab")
    expect(board.get_by_role("button", name="在「进行中」中新建")).to_be_focused()
    page.keyboard.press("Tab")
    expect(board.locator('[data-path="build.md"]')).to_be_focused()
    expect(tabs.nth(1)).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Shift+Tab")
    expect(board.get_by_role("button", name="在「进行中」中新建")).to_be_focused()
    tabs.nth(1).press("Home")
    expect(tabs.first).to_be_focused()

    # A search can reveal another column without stealing input focus.
    search.fill("验证构建")
    expect(tabs.nth(1)).to_have_attribute("aria-pressed", "true")
    expect(search).to_be_focused()
    expect(board.locator(".kb-open")).to_be_in_viewport(ratio=0.95)
    tabs.last.click()
    expect(tabs.last).to_have_attribute("aria-pressed", "true")
    search.clear()
    lanes.evaluate("el => { el.scrollLeft = 0 }")
    expect(tabs.first).to_have_attribute("aria-pressed", "true")
    expect(board.get_by_role("button", name="在「待处理」中新建")).to_be_visible()
    board.get_by_role("button", name="只看跟进").click()
    expect(board.locator(".kb-open")).to_have_count(2)
    assert page.evaluate("personalWrites.length + kanban.edits.length") == 0

    # Changing from a phone to a desktop restores simultaneous columns.
    page.set_viewport_size({"width": 1280, "height": 800})
    expect(strip).not_to_be_attached()
    expect(board.locator(".kb-lanes header")).to_have_count(3)
    expect(board.get_by_role("button", name="只看跟进")).to_have_attribute("aria-pressed", "true")
    assert lanes.evaluate("e => e.scrollWidth <= e.clientWidth")
    page.set_viewport_size({"width": 375, "height": 812})
    expect(tabs.first).to_have_attribute("aria-pressed", "true")
    assert board.locator(".kb-controls").evaluate("e => e.scrollWidth <= e.clientWidth")
    board.get_by_role("combobox", name="移动「验证移列」").select_option("in_progress")
    expect(tabs.nth(1)).to_have_attribute("aria-pressed", "true")
    expect(board.locator('[data-path="demo.md"]')).to_be_in_viewport(ratio=0.95)
    assert page.evaluate("kanban.edits.length") == 1


def check_kanban_batch(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/index.html?kanban&batch&view=kanban#personal")
    board = page.locator(".kanban-sheet")
    select = board.get_by_role("button", name="多选卡片", exact=True)
    cards = board.locator(".kb-open")
    demo = cards.filter(has_text="验证移列")
    expect(cards).to_have_count(3)
    select.click()
    demo.click()
    expect(demo).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Escape")
    expect(select).to_be_visible()
    expect(page.locator('.walk-card[data-note-path="demo.md"]')).not_to_be_attached()
    assert page.evaluate("kanban.batches.length + kanban.edits.length") == 0

    # Only the two visible tasks should move. Direct todo -> done is forbidden.
    search = board.get_by_role("searchbox")
    search.fill("核对")
    expect(cards).to_have_count(2)
    select.click()
    for title in ["核对构建", "核对文档"]:
        card = cards.filter(has_text=title)
        expect(card).to_have_attribute("aria-pressed", "false")
        card.click()
        expect(card).to_have_attribute("aria-pressed", "true")
    target = board.get_by_role("combobox", name="批量移至")
    expect(target.locator('option[value="done"]:enabled')).to_have_count(0)
    target.select_option("in_progress")
    assert page.evaluate("kanban.batches.length + kanban.edits.length") == 0
    board.get_by_role("button", name="确认移动").click()
    expect(board.locator('[data-value="in_progress"] .kb-open')).to_have_count(2)
    board.get_by_role("button", name="撤销移列").click()
    expect(board.locator('[data-value="in_progress"] .kb-open')).to_have_count(0)
    expect(board.locator('[data-value="todo"] .kb-open').filter(has_text="核对")).to_have_count(2)

    # Undo must use the new hash returned for each note.
    forward, undo = page.evaluate("kanban.batches")
    for request, source, dest, version in [(forward, "todo", "in_progress", 1), (undo, "in_progress", "todo", 2)]:
        assert request["root"] == "fixture-kanban"
        assert request["note"]["field"] == "status"
        assert sorted(request["note"]["moves"], key=lambda move: move["path"]) == [
            {"path": path, "entity": "task", "from": source, "to": dest, "expected_hash": f"{path}-v{version}"}
            for path in ["build.md", "docs.md"]
        ]

    # The phone layout must also let the user cancel without writing.
    search.clear()
    page.set_viewport_size({"width": 375, "height": 812})
    expect(board.get_by_role("group", name="切换看板列")).to_be_visible()
    expect(select).to_be_in_viewport()
    select.click()
    demo.click()
    expect(demo).to_have_attribute("aria-pressed", "true")
    board.get_by_role("button", name="取消多选").click()
    expect(select).to_be_visible()
    assert page.evaluate("kanban.batches.length") == 2
    assert page.evaluate("kanban.edits") == []
    assert page.evaluate("personalWrites") == []


def check_kanban_assistant(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/index.html?kanban&assistant#personal")
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    page.locator(".canvas-more").click()
    page.get_by_role("button", name="打开默认看板").click()
    board = page.locator(".kanban-sheet")
    assist = board.locator(".kb-assist")
    expect(assist).to_be_enabled()
    assert not page.evaluate("requests.some(p => p.startsWith('/api/personal/agents'))")
    panel = page.locator(".personal-panel")
    field = panel.locator(".personal-composer textarea")
    page.get_by_role("button", name="助手", exact=True).click()
    field.fill("原来的草稿")
    field.press("Escape")
    assist.click()
    prompt = "请梳理「验证移列」的进展和下一步。"
    expect(field).to_have_value(prompt)
    expect(panel.locator(".personal-context")).to_contain_text("demo.md")
    expect(panel.locator(".personal-unsent")).to_contain_text("原来的草稿")
    switch = panel.get_by_role("button", name="切换草稿")
    switch.click()
    expect(field).to_have_value("原来的草稿")
    expect(panel.locator(".board-follow")).not_to_be_attached()
    switch.click()
    expect(field).to_have_value(prompt)
    field.fill("请验证修复 @dev")
    panel.get_by_role("option", name="界面回归").click()
    expect(field).to_have_value("请验证修复")
    expect(panel.locator(".personal-context")).not_to_be_attached()
    record = panel.get_by_role("checkbox", name="将执行进度写回笔记")
    sync = panel.get_by_role("checkbox", name="同步任务状态")
    expect(record).not_to_be_checked()
    expect(sync).not_to_be_attached()
    record.check()
    expect(sync).not_to_be_checked()
    sync.check()
    expect(panel.locator(".board-follow")).to_contain_text("完成需手动确认")
    assert page.evaluate("personalWrites") == []
    panel.locator(".personal-send").click()
    page.wait_for_function("!!kanban.finish")
    chat, = page.evaluate("personalWrites")
    assert chat["path"] == "/api/personal/chat"
    body = chat["body"]
    assert len(body.pop("request_id")) == 32
    identity = {"root": "fixture-kanban", "path": "demo.md", "machine": "devbox", "created_ms": 1700000000000}
    assert body == {"message": "请验证修复", "agent_id": "devbox/t8", "exclude_context": True, "root": "fixture-kanban",
                    "board_follow": {**identity, "sync_status": "todo"}}
    page.evaluate("kanban.finish()")
    progress = board.locator(".kb-progress")
    expect(progress).to_contain_text("@devbox/t8")
    expect(progress).to_contain_text("40%")
    panel.get_by_role("button", name="恢复草稿").click()
    expect(field).to_have_value("原来的草稿")
    field.press("Escape")
    assist.click()
    expect(panel.locator(".board-follow-link")).to_contain_text("同步任务状态")
    panel.get_by_role("button", name="停止跟进").click()
    expect(panel.locator(".board-follow-link")).not_to_be_attached()
    expect(progress).not_to_be_attached()
    assert page.evaluate("personalWrites.slice(1)") == [
        {"path": "/api/personal/tracking/stop", "body": {**identity, "agent_id": "devbox/t8"}}
    ]
    assert page.evaluate("kanban.edits") == []


def check_kanban_tracking_filter(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/index.html?kanban&tracking#personal")
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    page.locator(".canvas-more").click()
    page.get_by_role("button", name="打开默认看板").click()
    board = page.locator(".kanban-sheet")
    cards = board.locator(".kb-open")
    toggle = board.get_by_role("button", name="只看跟进", exact=True)
    search = board.get_by_role("searchbox")
    expect(cards).to_have_count(3)
    # Count notes in this view, not sessions or links to other views.
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(toggle).to_contain_text("2")
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(cards).to_have_count(2)
    expect(cards.filter(has_text="整理文档")).not_to_be_attached()

    # These IDs share the same shortened label. One is a secondary link.
    search.fill("@devbox/review-alpha-12345")
    expect(cards).to_have_count(1)
    expect(cards).to_have_attribute("data-path", "demo.md")
    search.fill("整理文档")
    expect(cards).to_have_count(0)
    board.get_by_role("button", name="清除筛选").click()
    expect(search).to_have_value("")
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(cards).to_have_count(3)
    search.fill("@devbox/review-bravo-12345")
    expect(cards).to_have_count(1)
    expect(cards).to_have_attribute("data-path", "build.md")
    search.clear()

    # The active filter must remain dismissible after the last link disappears.
    toggle.click()
    page.evaluate("kanban.links.length = 0")
    board.get_by_role("button", name="刷新看板").click()
    expect(cards).to_have_count(0)
    expect(toggle).to_have_attribute("aria-pressed", "true")
    toggle.click()
    expect(cards).to_have_count(3)
    expect(toggle).not_to_be_attached()
    assert page.evaluate("personalWrites") == []
    assert page.evaluate("kanban.edits") == []


def check_kanban_review(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/index.html?kanban&review&view=kanban#personal")
    board = page.locator(".kanban-sheet")
    build = board.locator('.kb-item:has(.kb-open[data-path="build.md"]) button.kb-progress')
    docs = board.locator('.kb-item:has(.kb-open[data-path="docs.md"]) button.kb-progress')
    review = page.get_by_role("dialog", name="任务跟进")
    follow = review.get_by_role("button", name="继续跟进", disabled=False)
    accept = review.get_by_role("button", name="验收并完成", disabled=False)
    identity = {"root": "fixture-kanban", "machine": "devbox"}
    first = {**identity, "path": "build.md", "agent_id": "devbox/t8", "created_ms": 1700000000000}
    second = {**identity, "path": "build.md", "agent_id": "devbox/t9", "created_ms": 1700000000001}
    final = {**identity, "path": "docs.md", "agent_id": "devbox/t10", "created_ms": 1700000000002}

    # Opening the board only reads link summaries. Inspect one session at a time.
    expect(build).to_be_visible()
    expect(docs).to_be_visible()
    assert page.evaluate("kanban.inspections") == []
    assert not page.evaluate("requests.some(p => p.startsWith('/api/personal/execution'))")
    build.click()
    expect(review).to_contain_text("签名验证需要访问本地钥匙串")
    expect(accept).to_have_count(0)
    assert page.evaluate("kanban.inspections") == [first]
    expect(review.get_by_role("list", name="执行记录").locator("li")).to_have_count(2)
    sessions = review.get_by_role("combobox", name="跟进会话")
    expect(sessions).to_have_value("devbox/t8")
    sessions.select_option("devbox/t9")
    expect(review).to_contain_text("三个平台的校验和均一致")
    report = review.get_by_role("region", name="验收报告")
    expect(report).to_contain_text("未记录测试结果")
    expect(report).to_contain_text("未能确认本轮的执行记录")
    expect(review).not_to_contain_text("签名验证需要访问本地钥匙串")
    expect(accept).to_have_count(0)
    expect(review).to_contain_text("还有其他会话未完成")
    assert page.evaluate("kanban.inspections.at(-1)") == second

    follow.click()
    expect(review).not_to_be_visible()
    panel = page.locator(".personal-panel")
    expect(panel.get_by_role("button", name="更换会话 devbox/t9")).to_be_visible()
    field = panel.locator(".personal-composer textarea")
    expect(field).to_have_value("")
    expect(panel.locator(".personal-context")).not_to_be_attached()
    field.press("Escape")
    expect(panel).not_to_be_attached()

    # A completed turn remains in progress on the board until explicitly accepted.
    docs.click()
    expect(review).to_contain_text("已补齐安装步骤并验证全部示例命令")
    assert page.evaluate("kanban.inspections.at(-1)") == final
    expect(report).to_contain_text("docs/installation.md")
    expect(report).to_contain_text("go test · 命令成功")
    page.evaluate("""Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{
      writeText: async text => { window.copiedReport = text }
    }})""")
    report.get_by_role("button", name="复制报告").click()
    expect(report).to_contain_text("已复制")
    copied = page.evaluate("window.copiedReport")
    assert "更新安装文档" in copied and "@devbox/t10" in copied and "npm test" in copied and "docs/installation.md" in copied
    assert "devbox/t8" not in copied and "钥匙串" not in copied
    assert page.evaluate("personalWrites.length + kanban.edits.length + kanban.batches.length") == 0
    # Closing during the second read must prevent a late response moving the card.
    page.evaluate("kanban.pauseRead = true")
    accept.click()
    page.wait_for_function("!!kanban.resumeRead")
    page.keyboard.press("Escape")
    expect(docs).to_be_focused()
    page.evaluate("() => { kanban.pauseRead = false; kanban.resumeRead() }")
    docs.click()
    expect(review).to_contain_text("已补齐安装步骤并验证全部示例命令")
    assert page.evaluate("kanban.batches.length") == 0
    # Evidence can change even when the last status timestamp stays the same.
    page.evaluate("""() => {
        const data = kanban.executions['devbox/t10'].report
        data.tests[1].state = 'failed'
        data.failed = 1
        data.completed--
    }""")
    accept.click()
    expect(report).to_contain_text("npm test · 失败")
    expect(report).to_contain_text("1 次调用失败")
    expect(review).to_contain_text("会话有新进展")
    assert page.evaluate("kanban.batches.length") == 0
    # If a new turn ended since inspection, let the user read it before accepting.
    page.evaluate("""() => {
        const data = kanban.executions['devbox/t10']
        data.turn++
        data.detail = '已补充离线安装说明'
        data.report = {scoped:true,completed:1,failed:0,pending:0,tests:[{runner:'npm test',state:'completed'}]}
    }""")
    accept.click()
    expect(review).to_contain_text("会话有新进展")
    expect(review).to_contain_text("已补充离线安装说明")
    expect(report).not_to_contain_text("docs/installation.md")
    assert page.evaluate("kanban.batches.length") == 0
    accept.click()
    confirmation = {**final, "review": [{k: final[k] for k in ("agent_id", "machine", "created_ms")}]}
    assert page.evaluate("kanban.inspections.slice(-2)") == [confirmation, confirmation]
    expect(board.locator('[data-value="done"] .kb-open[data-path="docs.md"]')).to_be_visible()
    expect(board.locator('[data-value="in_progress"] .kb-open[data-path="build.md"]')).to_be_visible()
    assert page.evaluate("kanban.batches") == [{"root": "fixture-kanban", "note": {"field": "status", "review": True,
        "review_sessions": [{**confirmation["review"][0], "turn": 3}], "moves": [
        {"path": "docs.md", "entity": "task", "from": "in_progress", "to": "done", "expected_hash": "docs.md-v1"},
    ]}}]
    assert page.evaluate("personalWrites.length + kanban.edits.length") == 0

    # Reject both a stale link (HTTP 409) and an ID reused by another session (HTTP 200).
    for invalidate in ["kanban.inspectionConflict = true", """() => {
        const data = kanban.executions['devbox/t10']
        data.agent.created_ms = ++data.created_ms
    }"""]:
        page.reload()
        expect(docs).to_be_visible()
        page.evaluate(invalidate)
        docs.click()
        expect(review.get_by_role("alert")).to_be_visible()
        expect(review).not_to_contain_text("已补齐安装步骤并验证全部示例命令")
        expect(accept).to_have_count(0)
        expect(follow).to_have_count(0)
        assert page.evaluate("kanban.inspections.at(-1)") == final
        assert page.evaluate("personalWrites.length + kanban.edits.length + kanban.batches.length") == 0


def check_kanban_multi_review(page):
    page.goto("http://reader.test/index.html?kanban&review&multi&view=kanban#personal")
    board = page.locator(".kanban-sheet")
    build = board.locator('.kb-item:has(.kb-open[data-path="build.md"]) button.kb-progress')
    expect(build).to_be_visible()
    # The local watcher still reports both turns done. The first session
    # starts another turn while we are reading the second one's result.
    page.evaluate("""() => {
        kanban.links[0].state = 'done'
        kanban.executions['devbox/t8'].agent.state = 'done'
    }""")
    board.get_by_role("button", name="刷新看板").click()
    expect(build).to_have_attribute("data-stage", "done")
    build.click()
    review = page.get_by_role("dialog", name="任务跟进")
    review.get_by_role("combobox", name="跟进会话").select_option("devbox/t9")
    expect(review).to_contain_text("三个平台的校验和均一致")
    accept = review.get_by_role("button", name="验收并完成", disabled=False)
    for state in ["working", "permission"]:
        page.evaluate("state => kanban.executions['devbox/t8'].agent.state = state", state)
        accept.click()
        expect(review.get_by_role("alert")).to_contain_text("@devbox/t8")
        assert not page.evaluate("kanban.batches.length")
        expect(board.locator('[data-value="in_progress"] .kb-open[data-path="build.md"]')).to_be_visible()
    page.evaluate("kanban.executions['devbox/t8'].agent.state = 'done'")
    # Changing selection while the check is in flight cancels the old intent.
    page.evaluate("kanban.pauseRead = true")
    accept.click()
    page.wait_for_function("!!kanban.resumeRead")
    page.evaluate("kanban.pauseRead = false")
    review.get_by_role("combobox", name="跟进会话").select_option("devbox/t8")
    expect(review).to_contain_text("签名验证需要访问本地钥匙串")
    page.evaluate("kanban.resumeRead()")
    expect(accept).to_be_enabled()
    assert not page.evaluate("kanban.batches.length")
    accept.click()
    expect(board.locator('[data-value="done"] .kb-open[data-path="build.md"]')).to_be_visible()
    assert page.evaluate("kanban.batches.length") == 1
    assert page.evaluate("personalWrites.length + kanban.edits.length") == 0


def check_projects(page):
    page.set_viewport_size({"width": 320, "height": 640})
    page.goto("http://reader.test/index.html?kanban&briefing&review&projects&view=tasks#personal")
    hub = page.get_by_role("region", name="项目总览")
    def button(title):
        if title in ("任务清单", "批量分派", "拆解目标", "项目复盘", "任务提醒"):
            return hub.get_by_role("radio", name=title, exact=True).or_(page.locator(".project-index").get_by_role("button", name=title, exact=True))
        return hub.get_by_role("button", name=title, exact=True)
    row = lambda title: hub.locator(".project-row").filter(has=page.locator(".project-name", has_text=title))
    def failed_refresh():
        page.evaluate("kanban.projectError = true")
        button("刷新项目").click()
        expect(hub).to_contain_text("项目暂时不可用")
        page.evaluate("kanban.projectError = false")
        button("刷新项目").click()
        expect(hub).not_to_contain_text("项目暂时不可用")

    reminders = hub.locator("nav button").nth(1)
    expect(hub.locator(".project-row")).to_have_count(6)
    assert hub.evaluate("d=>[d,...d.querySelectorAll('.project-row,.project-content,nav')].every(t=>t.scrollWidth<=t.clientWidth)")
    assert not page.evaluate("kanban.inspections.length")
    expect(row("发布安装包")).to_contain_text("等待前置")
    expect(row("发布安装包").locator("select")).to_have_count(0)
    # A replaced request cannot open a terminal or send keys.
    page.evaluate("kanban.executions['devbox/t8'].agent.state='working'")
    button("查看授权终端").click()
    terminal = page.locator(".permission-terminal")
    expect(terminal).to_contain_text("无法核实")
    assert not page.evaluate("kanban.attached.length")
    terminal.get_by_role("button", name="关闭").click()
    page.evaluate("kanban.executions['devbox/t8'].agent.state='permission'")
    row("核对发布日程").locator(".task-delay").click()
    delay = page.locator(".project-delay")
    delay.locator("input").fill("2000-01-01T00:00")
    expect(delay.get_by_role("button", name="设定提醒")).to_be_disabled()
    delay.get_by_role("button", name="30 分钟后").click()
    expect(row("核对发布日程")).to_contain_text("推迟至")
    page.reload()
    expect(row("核对发布日程")).to_contain_text("推迟至")
    page.get_by_role("button", name="和 Bloub 互动").click()
    page.get_by_role("button", name="Personal Bot", exact=True).click()
    page.locator(".personal-brief").click()
    brief = page.locator(".personal-briefing")
    expect(brief.locator(".briefing-task")).to_have_count(3)
    expect(brief).not_to_contain_text("核对发布日程")
    brief.get_by_role("button", name="关闭").click()
    page.get_by_role("button", name="项目与任务", exact=True).click()
    reminders.click()
    hub.locator(".project-notice .task-delay").first.click()
    delay.get_by_role("button", name="取消推迟").click()
    expect(hub.locator(".project-notice")).to_have_count(0)
    button("任务清单").click()
    hub.get_by_label("更改状态 · 检查安装包").select_option("done")
    expect(hub.get_by_role("region", name="待办", exact=True)).to_contain_text("发布安装包")
    expect(row("发布安装包")).not_to_contain_text("等待前置")
    expect(reminders).to_contain_text("2")
    button("刷新项目").click()
    reminders.click()
    expect(hub.locator(".project-notice")).to_have_count(2)
    expect(hub).to_contain_text("前置已完成 · 发布安装包")
    button("全部已读").click()
    expect(reminders).to_have_text("任务提醒")
    button("项目复盘").click()
    expect(hub).to_contain_text("已更新且完成 · 1")
    button("本周").click()
    expect(hub).to_contain_text("docs/installation.md")
    expect(hub).to_contain_text("执行记录 · 3")
    page.evaluate("""() => {
        Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText:async text=>{window.recap=text}}})
        kanban.executions['devbox/t10'].report.files.push('updated.md')
    }""")
    button("刷新项目").click()
    expect(hub).to_contain_text("updated.md")
    button("复制复盘").click()
    expect(button("已复制")).to_be_visible()
    assert "updated.md" in page.evaluate("window.recap")
    assert hub.locator(".project-content").evaluate("t=>t.scrollWidth<=t.clientWidth")
    page.set_viewport_size({"width": 1280, "height": 800})
    button("任务清单").click()
    row("更新安装文档").get_by_role("button", name="交接").click()
    form = hub.locator(".project-assign")
    expect(form.locator("textarea")).to_have_value(re.compile(r"来源会话 · @devbox/t10[\s\S]+docs/installation.md[\s\S]+go test[\s\S]+待办事项"))
    assert "@devbox/t10" not in form.locator("select").inner_text()
    assert not page.evaluate("personalWrites.length")
    option = form.locator("option").filter(has_text="devbox/t11")
    form.locator("select").select_option(value=option.get_attribute("value"))
    form.locator("textarea").fill("保留我的交接草稿")
    failed_refresh()
    expect(form.locator("textarea")).to_have_value("保留我的交接草稿")
    expect(form.locator("select")).to_have_value(option.get_attribute("value"))
    button("核对派发内容").click()
    page.evaluate("kanban.executions['devbox/t10'].handoff_version='2'.repeat(64)")
    button("确认派发 1 项").click()
    expect(form).to_contain_text("来源会话有新进展")
    expect(form.locator("textarea")).to_have_value("保留我的交接草稿")
    assert not page.evaluate("personalWrites.length")
    button("任务清单").click()
    button("批量分派").click()
    for n, title in enumerate(["发布安装包", "检查更新日志"]):
        step = form.locator(".project-step").filter(has_text=title)
        step.get_by_role("checkbox").check()
        if n:
            expect(step.locator("option").filter(has_text="devbox/t11")).to_be_disabled()
        option = step.locator("option").filter(has_text="devbox/t" + str(11 + n))
        step.locator("select").select_option(value=option.get_attribute("value"))
        step.locator("textarea").fill("单独发送 " + title)
    button("核对派发内容").click()
    assert not page.evaluate("personalWrites.length")
    button("确认派发 2 项").click()
    expect(form.get_by_text("正在发送到 Herdr", exact=False)).to_have_count(2)
    failed_refresh()
    expect(form.get_by_text("正在发送到 Herdr", exact=False)).to_have_count(2)
    page.evaluate("kanban.receipt('devbox/t12',false); kanban.receipt('devbox/t11',true)")
    button("刷新回执").click()
    expect(form.locator(".project-step").filter(has_text="发布安装包")).to_contain_text("@devbox/t11 · 已送达并开启跟进")
    partial = form.locator(".project-step").filter(has_text="检查更新日志")
    expect(partial).to_contain_text("@devbox/t12 · 已送达，跟进未确认，请勿重发")
    expect(partial).to_contain_text("任务笔记已变化")
    expect(form.locator(".primary-button")).to_have_count(0)
    writes = page.evaluate("personalWrites.map(w=>w.body)")
    assert [w["agent_id"] for w in writes] == ["devbox/t11","devbox/t12"]
    assert [w["board_follow"]["path"] for w in writes] == ["ship.md","review.md"]
    assert all(w["board_follow"]["project_version"] and w["exclude_context"] and w["message"].startswith("单独发送") for w in writes)
    assert len({w["request_id"] for w in writes}) == 2
    button("拆解目标").click()
    plan = hub.locator(".project-plan")
    plan.locator("textarea").first.fill("安装验证\n发布说明")
    button("本地拆解").click()
    plan.get_by_label("任务名称").last.fill("整理发布说明")
    plan.locator("select").select_option("0")
    failed_refresh()
    expect(plan.get_by_label("任务名称").last).to_have_value("整理发布说明")
    expect(plan.locator("select")).to_have_value("0")
    folder = plan.get_by_label("任务目录")
    previous_folder = folder.input_value()
    folder.fill("notes")
    button("创建 2 条任务笔记").click()
    expect(plan).to_contain_text("请检查目录和任务模板")
    assert len(page.evaluate("kanban.planChecks")) == 2
    folder.fill(previous_folder)
    assert not page.evaluate("kanban.created.length")
    button("创建 2 条任务笔记").click()
    expect(hub.locator(".project-row")).to_have_count(6)
    created = page.evaluate("kanban.created")
    assert len(created) == 2 and created[1]["path"].endswith("整理发布说明.md")
    assert "[[/release.md]]" in created[0]["content"] and f"[[/{created[0]['path']}]]" in created[1]["content"]
    assert len(page.evaluate("personalWrites")) == 2
    row("更新安装文档").get_by_role("button", name="交接").click()
    expect(form.locator("textarea")).to_have_value("保留我的交接草稿")
    button("放弃草稿").click()
    button("确认放弃").press("Escape")
    expect(button("放弃草稿")).to_be_focused()
    expect(form.locator("textarea")).to_have_value("保留我的交接草稿")
    button("放弃草稿").click()
    button("确认放弃").click()
    expect(form.locator("textarea")).to_have_value(re.compile(r"docs/installation.md"))
    option = form.locator("option").filter(has_text="devbox/t12")
    form.locator("select").select_option(value=option.get_attribute("value"))
    button("核对派发内容").click()
    button("确认派发 1 项").click()
    expect(form).to_contain_text("正在发送到 Herdr")
    sent = page.evaluate("personalWrites.at(-1).body")
    assert sent["board_follow"]["handoff_from"] == "devbox/t10"
    assert sent["board_follow"]["handoff_version"] == "2"*64
    assert "docs/installation.md" in sent["message"]
    page.get_by_role("button", name="Personal Bot", exact=True).click()

    # Briefing must respect the same prerequisite gate as the project list.
    page.goto("http://reader.test/index.html?kanban&review&briefing&projects&blocked#personal")
    page.locator(".personal-brief").click()
    brief = page.locator(".personal-briefing")
    all_tasks = brief.get_by_role("button", name="全部 4")
    if all_tasks.is_visible():
        all_tasks.click()
    expect(brief).to_contain_text("等待前置")
    brief.locator(".briefing-task").filter(has_text="更新安装文档").click()
    expect(page.locator(".kb-verdict")).to_contain_text("不允许")
    expect(page.get_by_role("button", name="验收并完成")).to_have_count(0)
    assert not page.evaluate("kanban.batches.length")

    # On first observation the project watcher has no transition to announce.
    # A linked terminal's real inbox notification must still be visible.
    page.evaluate("""() => {
        localStorage.removeItem('wuwei.project.v1.fixture-projects')
        localStorage.removeItem('wuwei.inbox.v1.fixture-projects')
    }""")
    page.goto("http://reader.test/index.html?kanban&review&briefing&projects&firstApproval#personal")
    page.wait_for_function("!!localStorage.getItem('wuwei.project.v1.fixture-projects')")
    banner = page.locator(".inbox-banner")
    expect(banner).to_have_count(1)
    expect(banner).to_be_in_viewport()
    expect(banner).to_contain_text("签名授权")


def check_personal_briefing(page):
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/index.html?kanban&review&briefing&view=workspace#personal")
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    page.get_by_role("button", name="助手", exact=True).click()
    panel = page.locator(".personal-panel")
    field = panel.locator(".personal-composer textarea")
    page.get_by_role("combobox", name="目标机器").select_option("devbox")
    field.fill("保留这段草稿")
    summary = panel.locator(".personal-brief")
    expect(summary).to_contain_text("等待授权 1 · 需要处理 1 · 待验收 1 · 进行中 1")
    expect(page.locator(".kanban-sheet")).not_to_be_attached()
    assert not page.evaluate("kanban.inspections.length || requests.some(p => p.startsWith('/api/personal/agents'))")
    summary.click()
    briefing = page.get_by_role("dialog", name="今日简报")
    expect(briefing.locator(".briefing-task")).to_have_count(4)
    build = briefing.get_by_role("button", name="验证签名构建")
    expect(build).to_contain_text("@devbox/t8 +1")
    build.click()
    review = page.get_by_role("dialog", name="任务跟进")
    expect(review).to_contain_text("签名验证需要访问本地钥匙串")
    review.get_by_role("button", name="继续跟进").click()
    expect(briefing).not_to_be_visible()
    expect(panel.get_by_role("button", name="更换会话 devbox/t8")).to_be_visible()
    expect(field).to_have_value("")
    expect(panel.locator(".personal-unsent")).to_contain_text("保留这段草稿")
    panel.locator(".personal-unsent").get_by_role("button", name="切换草稿").click()
    expect(field).to_have_value("保留这段草稿")
    summary.click()
    docs = briefing.get_by_role("button", name="更新安装文档")
    docs.click()
    expect(review).to_contain_text("已补齐安装步骤并验证全部示例命令")
    expect(review.get_by_role("region", name="验收报告")).to_contain_text("README.md")
    assert page.evaluate("personalWrites.length + kanban.edits.length + kanban.batches.length") == 0
    review.get_by_role("button", name="验收并完成").click()
    expect(docs).not_to_be_attached()
    expect(briefing).to_contain_text("已移至「已完成」")
    expect(summary).not_to_contain_text("待验收")
    briefing.get_by_role("button", name="撤销移列").click()
    expect(docs).to_be_visible()
    expect(briefing).to_contain_text("已撤销移列")
    assert page.evaluate("kanban.batches.map(b => b.note.moves[0].expected_hash)") == ["docs.md-v1", "docs.md-v2"]
    assert page.evaluate("kanban.batches.map(b => !!b.note.review)") == [True, False]
    # A different editor changed the note after the summary was read.
    docs.click()
    page.evaluate("kanban.others.find(item => item.path === 'docs.md').content_hash = 'external'")
    review.get_by_role("button", name="验收并完成").click()
    expect(briefing.get_by_role("alert")).to_contain_text("笔记版本已变化，未移动卡片")
    expect(docs).to_be_visible()
    assert page.evaluate("kanban.others.find(item => item.path === 'docs.md').value") == "in_progress"
    page.set_viewport_size({"width": 375, "height": 640})
    assert briefing.evaluate("e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight")
    page.evaluate("kanban.briefingError = true")
    refresh = briefing.get_by_role("button", name="刷新简报")
    refresh.click()
    expect(briefing.get_by_role("alert")).to_contain_text("简报暂时不可用")
    expect(docs).not_to_be_attached()
    page.evaluate("kanban.briefingError = false")
    refresh.click()
    expect(docs).to_be_visible()
    page.keyboard.press("Escape")
    expect(briefing).not_to_be_attached()
    expect(summary).to_be_focused()
    expect(field).to_have_value("保留这段草稿")
    expect(summary).to_contain_text("变化 1")
    summary.click()
    expect(briefing.locator(".briefing-task")).to_have_count(1)
    expect(docs).to_contain_text("有更新")
    briefing.get_by_role("button", name="全部 4").click()
    briefing.get_by_role("button", name="核对发布日程").click()
    expect(panel).not_to_be_attached()
    expect(page.locator('.walk-card[data-note-path="local.md"]')).to_be_visible()
    assert page.evaluate("personalWrites.length + kanban.edits.length") == 0

    # Changing a task outside the dialog should survive polling, reloads and failed reads.
    page.reload()
    page.evaluate("""() => {
      kanban.others.find(item => item.path === 'running.md').value = 'done'
      kanban.others.find(item => item.path === 'docs.md').content_hash = 'external'
      kanban.links[0].state = 'done'
    }""")
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    page.get_by_role("button", name="助手", exact=True).click()
    expect(summary).to_contain_text("变化 2")
    summary.click()
    expect(briefing.locator(".briefing-task")).to_have_count(2)
    expect(build).to_contain_text("等待授权 → 待验收")
    expect(briefing.get_by_role("button", name="检查安装包")).to_contain_text("进行中 → 已完成")
    refresh.click()
    expect(briefing.get_by_role("button", name="变化 2")).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Escape")
    expect(summary).not_to_contain_text("变化")
    summary.click()
    briefing.get_by_role("button", name="变化 0").click()
    expect(briefing).to_contain_text("自上次查看后暂无变化")
    page.keyboard.press("Escape")


def check_briefing_permissions(page):
    page.set_viewport_size({"width": 320, "height": 640})
    page.goto("http://reader.test/personal?kanban&review&briefing&permission#personal")
    field = page.locator(".personal-composer textarea")
    field.fill("别把我发出去")
    summary = page.locator(".personal-brief")
    summary.click()
    briefing = page.get_by_role("dialog", name="今日简报")
    review = page.get_by_role("dialog", name="任务跟进")
    jump = briefing.get_by_role("button", name="处理授权 · @t8")
    expect(jump).to_be_visible()
    assert briefing.locator(".briefing-list").evaluate("e => e.scrollWidth <= e.clientWidth")
    page.evaluate("kanban.pauseRead = true")
    jump.click()
    page.wait_for_function("!!kanban.resumeRead")
    page.keyboard.press("Escape")
    expect(briefing).not_to_be_attached()
    page.evaluate("() => { kanban.pauseRead = false; kanban.resumeRead() }")
    summary.click()
    expect(jump).to_be_enabled()
    assert page.evaluate("kanban.focus") == []
    # Verify the current session again. A reused address or a resolved
    # permission must not focus a different terminal or answer anything.
    page.evaluate("kanban.executions['t8'].agent.created_ms++")
    jump.click()
    expect(briefing.get_by_role("alert")).to_contain_text("授权请求已变化")
    page.evaluate("kanban.executions['t8'].agent.created_ms--; kanban.executions['t8'].agent.state = 'working'")
    jump.click()
    expect(briefing.get_by_role("alert")).to_contain_text("授权请求已变化")
    page.evaluate("kanban.executions['t8'].agent.state = 'permission'; kanban.inspectionConflict = true")
    jump.click()
    expect(briefing.get_by_role("alert")).to_contain_text("无法核实授权请求")
    assert page.evaluate("kanban.focus") == []
    page.evaluate("kanban.inspectionConflict = false; kanban.focusError = true")
    jump.click()
    expect(briefing.get_by_role("alert")).to_contain_text("未能打开 Herdr")
    page.evaluate("kanban.focusError = false")
    jump.click()
    expect(jump).to_be_enabled()
    expect(briefing.get_by_role("alert")).not_to_be_attached()
    assert page.evaluate("kanban.focus") == [{"terminal":"t8", "mode":"focus"}] * 2
    expect(briefing).to_be_visible()
    briefing.get_by_role("button", name="验证签名构建").click()
    action = review.get_by_role("button", name="处理授权 · @t8")
    action.click()
    expect(action).to_be_enabled()
    assert page.evaluate("kanban.focus.length") == 3
    page.evaluate("""() => {
      kanban.executions['t8'].agent.state = kanban.links[0].state = 'working'
      window.dispatchEvent(new Event('focus'))
    }""")
    expect(action).not_to_be_attached()
    expect(review).to_contain_text("工作中")
    page.keyboard.press("Escape")
    expect(jump).not_to_be_attached()
    expect(field).to_have_value("别把我发出去")
    assert not page.evaluate("personalWrites.length || kanban.batches.length || requests.includes('/api/agent/herdr/keys')")


def check_kanban_assignment(page):
    page.set_viewport_size({"width": 320, "height": 640})
    page.goto("http://reader.test/index.html?kanban&review&view=kanban&compact#personal")
    board = page.locator(".kanban-sheet")
    toggle = board.get_by_role("button", name="只看跟进")
    toggle.click()
    stage = board.get_by_role("combobox", name="跟进状态")
    stage.select_option("attention")
    expect(board.locator(".kb-open")).to_have_count(1)
    expect(board.locator(".kb-progress")).to_contain_text("等待授权")
    stage.select_option("done")
    expect(board.locator(".kb-open")).to_have_count(2)
    expect(board.locator(".kb-progress").first).to_contain_text("@devbox/t9")
    board.get_by_role("searchbox").fill("@devbox/t8")
    expect(board.locator(".kb-open")).to_have_count(0)
    board.get_by_role("button", name="清除筛选").click()
    expect(stage).not_to_be_attached()
    assert not page.evaluate("requests.some(p => p.startsWith('/api/personal/agents'))")
    assert not page.evaluate("kanban.inspections.length")

    board.locator(".kb-tabs button").first.click()
    assign = board.locator(".kb-assign")
    picker = page.get_by_role("dialog", name="分派任务")
    field = page.locator(".personal-composer textarea")
    for address, previous, text in [("t9", "", "请核对这次构建"), ("t8", "", "检查签名"), ("t9", "请核对这次构建", "")]:
        assign.click()
        search = picker.get_by_role("searchbox")
        expect(search).to_be_focused()
        search.fill(address)
        expect(picker.locator(".personal-skill-option")).to_have_count(1)
        search.press("ArrowDown")
        expect(picker.locator(".personal-skill-option")).to_be_focused()
        page.keyboard.press("Enter")
        expect(picker).not_to_be_attached()
        expect(field).to_have_value(previous)
        expect(page.locator(".board-follow")).to_contain_text("本次仅发送正文")
        expect(page.locator(".board-follow input")).not_to_be_attached()
        if text:
            field.fill(text)
            field.press("Escape")
            expect(field).not_to_be_attached()
    assert page.evaluate("personalWrites.length + kanban.batches.length + kanban.edits.length") == 0
    page.locator(".personal-send").click()
    page.wait_for_function("!!kanban.finish")
    chat, = page.evaluate("personalWrites")
    assert chat["path"] == "/api/personal/chat?bot=devbox"
    body = chat["body"]
    assert len(body.pop("request_id")) == 32
    assert body == {"message": "请核对这次构建", "agent_id": "devbox/t9", "exclude_context": True, "root": "fixture-kanban",
                    "board_recipient": {"root": "fixture-kanban", "machine": "devbox", "created_ms": 1700000000001}}


def check_kanban_tracking_after_close(page):
    page.clock.install()
    page.set_viewport_size({"width": 375, "height": 812})
    page.goto("http://reader.test/index.html?kanban&assistant&view=kanban#personal")
    board = page.locator(".kanban-sheet")
    board.locator(".kb-assist").click()
    panel = page.locator(".personal-panel")
    panel.locator(".personal-composer textarea").fill("继续检查 @dev")
    panel.get_by_role("option", name="界面回归").click()
    panel.get_by_role("checkbox", name="将执行进度写回笔记").check()
    panel.locator(".personal-send").click()
    page.wait_for_function("!!kanban.finish")
    page.locator(".assistant-drawer").get_by_role("button", name="关闭", exact=True).first.click()
    expect(panel).not_to_be_attached()

    # The first link is created after the chat's event stream has closed.
    page.evaluate("kanban.finish()")
    progress = board.locator(".kb-progress")
    expect(progress).not_to_be_attached()
    page.clock.fast_forward(45_000)
    expect(progress).to_contain_text("40%")

    # Manual refresh must update progress even while the links cache is fresh.
    page.evaluate("kanban.links[0].progress = 70")
    board.get_by_role("button", name="刷新看板").click()
    expect(progress).to_contain_text("70%")
    assert page.evaluate("personalWrites.map(w => w.path)") == ["/api/personal/chat"]


def check_agent_feedback(page):
    page.set_viewport_size({"width": 1240, "height": 780})
    page.emulate_media(color_scheme="dark", reduced_motion="reduce")
    page.evaluate("localStorage.removeItem('wuwei.lastSessionMachine.v1')")
    page.goto("http://reader.test/index.html?activity#personal")
    page.get_by_role("button", name="Personal Bot", exact=True).click()
    # When local has no installed CLIs, default machine auto-selects an available peer.
    expect(page.locator(".mw-switch select")).to_have_value("devbox")
    page.locator(".mw-switch select").select_option("local")
    problem = page.locator(".personal-problem")
    expect(problem).to_contain_text("未检测到 Codex CLI")
    expect(problem).not_to_contain_text("herdr:codex")
    problem.get_by_role("button").press("Enter")
    expect(problem.locator("pre")).to_have_text("Herdr 智能体不可用 · herdr:codex")
    switch = page.locator(".bot-recovery").get_by_role("button", name="切换机器")
    switch.press("ArrowDown")
    expect(page.get_by_role("menuitem", name="devbox · Codex · 已安装")).to_be_visible()
    expect(page.get_by_role("menuitem", name="older · 需升级 hostd")).to_be_disabled()
    page.keyboard.press("Escape")
    expect(switch).to_be_focused()
    assert page.evaluate("personalWrites") == []
    page.locator(".mw-switch select").select_option("older")
    expect(page.locator(".bot-recovery")).to_contain_text("请升级这台机器的 wuwei-hostd")
    expect(page.locator(".bot-recovery")).not_to_contain_text("更换 CLI")
    page.locator(".mw-switch select").select_option("local")
    page.locator(".nav-sidebar").get_by_role("button", name="项目与任务").click()
    page.locator(".project-agents").get_by_role("button",name="全部会话").click()
    page.locator(".ps-open").first.click()
    log = page.locator(".si-log")
    expect(log).to_contain_text("我会检查服务状态")
    expect(log).to_contain_text("执行中… 检查远程服务状态 · cloud")
    expect(log).not_to_contain_text("eval(load")
    call = log.locator(".console-toggle").first
    expect(call).to_contain_text("检查 Git 工作区状态 · 读取 AGENT.md")
    call.press("Enter")
    expect(log.locator(".console-detail pre").first).to_contain_text("git status --short")
    page.keyboard.press("Escape")
    expect(call).to_be_focused()
    expect(call).to_have_attribute("aria-expanded", "false")


def check_web_layout(page):
    url = "http://reader.test/index.html#web-layout"
    save = page.get_by_role("button", name="写入知识库")
    auto = page.get_by_role("checkbox", name="自动同步工作区")

    def loaded(paths):
        expect(save).to_be_enabled()
        page.wait_for_function("window.walk?.group.id === 'vault'")
        assert page.evaluate("walk.items.map(c => c.path)") == paths
        assert page.evaluate("!window.issue && !writes.length")
        expect(auto).to_be_checked()

    def saved(paths):
        page.wait_for_function("paths => JSON.stringify(JSON.parse(disk().content).groups[0].items.map(c => c.path)) === JSON.stringify(paths)", arg=paths)
        expect(save).to_be_enabled()
        assert page.evaluate("!window.issue")

    page.goto(url)
    loaded(["b.md", "c.md"])
    page.evaluate("walk.close('c.md')")
    saved(["b.md"])
    assert page.evaluate("writes[0].expected_hash === 'base' && writes[0].keepalive && writes.length === 1")
    page.evaluate("sessionStorage.clear()")
    page.reload()
    loaded(["b.md"])
    page.evaluate("walk.close('b.md')")
    saved([])
    page.reload()
    loaded([])
    page.evaluate("walk.open('c.md')")
    saved(["c.md"])
    page.reload()
    loaded(["c.md"])

    # Another device changes the file while this page remains open.
    page.evaluate("changeDisk(vault); window.dispatchEvent(new Event('focus'))")
    page.wait_for_function("walk.items.length === 2")
    assert page.evaluate("writes.length === 0")
    page.evaluate("walk.togglePin('b.md'); window.hold = true")
    page.wait_for_function("walk.items[0].pinned")
    page.evaluate("walk.closeUnpinned()")
    page.wait_for_function("!!window.resume")
    page.evaluate("walk.close('b.md')")
    page.wait_for_function("walk.items.length === 0")
    assert page.evaluate("writes.length === 1")
    page.evaluate("resume()")
    saved([])
    assert page.evaluate("writes.length === 2 && writes[1].expected_hash !== writes[0].expected_hash")

    # A concurrent save must not resurrect the closed card or lose a new one.
    page.evaluate("changeDisk(vault); document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_function("walk.items.length === 2")
    page.evaluate("""() => {
      const other = structuredClone(vault)
      other.groups[0].items.push({...other.groups[0].items[0], path:'new.md'})
      changeDisk(other)
      walk.close('c.md')
    }""")
    saved(["b.md", "new.md"])
    page.wait_for_function("walk.items.at(-1).path === 'new.md'")
    assert page.evaluate("writes.length === 4")
    page.evaluate("changeDisk(vault)")
    page.wait_for_function("walk.active === 'c.md'", timeout=6500)
    assert page.evaluate("writes.length === 4")
    page.evaluate("walk.togglePin('b.md')")
    page.wait_for_function("walk.items[0].pinned")
    page.evaluate("window.dispatchEvent(new Event('pagehide'))")
    page.wait_for_function("writes.length === 5 && writes.at(-1).keepalive")
    assert page.evaluate("JSON.parse(disk().content).groups[0].items[0].pinned")
    auto.click()
    expect(auto).not_to_be_checked()
    page.evaluate("walk.close('c.md')")
    page.wait_for_function("walk.items.length === 1")
    page.evaluate("window.dispatchEvent(new Event('pagehide'))")
    assert page.evaluate("writes.length === 5")
    page.get_by_role("button", name="拉取并刷新").click()
    page.wait_for_function("walk.items.length === 2")

    # A read that started before a local change must not restore a stale card.
    auto.click()
    expect(auto).to_be_checked()
    page.evaluate("window.holdRead = true; window.dispatchEvent(new Event('focus'))")
    page.wait_for_function("!!window.finishRead")
    page.evaluate("walk.close('c.md')")
    saved(["b.md"])
    page.evaluate("finishRead()")
    page.wait_for_timeout(80)
    assert page.evaluate("walk.items.map(c => c.path)") == ["b.md"]

    # Retry the pending layout on reconnect, even when the file had been empty.
    page.evaluate("walk.flush(); sessionStorage.clear(); localStorage.setItem('fixture.file', JSON.stringify({content:'',content_hash:'empty'}))")
    page.reload()
    expect(save).to_be_enabled()
    page.evaluate("window.offline = true; walk.open('offline.md')")
    page.wait_for_function("window.issue === 'offline'")
    assert page.evaluate("disk().content === ''")
    page.evaluate("window.offline = false; window.issue = ''; window.dispatchEvent(new Event('online'))")
    saved(["offline.md"])
    assert page.evaluate("writes.length === 1 && writes[0].expected_hash === 'empty'")


def check_agent_flow(page):
    page.set_viewport_size({"width": 1366, "height": 840})
    page.emulate_media(color_scheme="light", reduced_motion="reduce")
    page.goto("http://reader.test/index.html?kanban&review&projects&briefing&firstApproval&workspaceTest&agentFlow#personal")
    nav = page.locator(".nav-sidebar")
    sessions = page.locator(".nav-coordinator")
    expect(sessions.locator(".al-open")).to_have_count(6)
    expect(sessions.locator(".nav-run")).to_contain_text("文档同步")
    expect(sessions.locator(".nav-run")).to_contain_text("待审批")
    sessions.locator(".al-open").first.press("ArrowDown")
    expect(sessions.locator(".al-open").nth(1)).to_be_focused()
    sessions.locator(".al-open").nth(1).press("Home")
    expect(sessions.locator(".al-open").first).to_be_focused()
    sessions.locator(".al-open").filter(has_text="构建验证").click()
    expect(page.locator(".si-status")).to_contain_text("65%")
    expect(page.locator(".si-title canvas")).not_to_be_attached()
    expect(page.locator(".si-log")).to_contain_text("Linux 安装包已通过签名检查。")
    expect(page.locator(".si-run")).to_contain_text("每周发布检查")
    page.locator(".si-run").click()
    expect(page.locator(".wf-run-item[data-active=true]")).to_contain_text("每周发布检查")
    nav.locator("[data-nav=agents]").click()
    sessions.locator(".nav-run").click()
    expect(page.locator(".wf-run-item[data-active=true]")).to_contain_text("文档同步")
    nav.locator("[data-nav=agents]").click()
    sessions.locator(".al-open").filter(has_text="文档整理").click()
    draft = page.locator(".si-compose textarea")
    draft.fill("保留这条草稿")
    expect(page.locator(".sw-open")).not_to_be_attached()
    page.get_by_role("button", name="关联工作区", exact=True).click()
    page.get_by_role("menuitem", name="发布检查").click()
    expect(page.locator(".sw-open")).to_contain_text("发布检查")
    assert page.evaluate("agentFlow.bindings") == [{"terminal":"devbox/t10","vault_root":"fixture-projects","group_id":"release"}]
    expect(draft).to_have_value("保留这条草稿")
    page.locator(".sw-open").click()
    expect(page.locator(".group-tab[data-current=true]")).to_contain_text("发布检查")
    expect(page.locator(".tw-strip").get_by_role("tab",selected=True)).to_contain_text("更新安装文档")
    nav.locator("[data-nav=agents]").click()
    sessions.locator(".al-open").filter(has_text="文档整理").click()
    expect(draft).to_have_value("保留这条草稿")
    sessions.get_by_role("button", name="筛选会话").click()
    sessions.get_by_role("combobox",name="按机器筛选").select_option("local")
    expect(sessions.locator(".al-open")).to_have_count(1)
    expect(sessions.locator(".al-open")).to_contain_text("索引检查")
    page.evaluate("agentFlow.recent.splice(0)")
    expect(sessions.locator(".nav-run")).not_to_be_attached()

    page.set_viewport_size({"width": 390, "height": 810})
    page.goto("http://reader.test/index.html?view=mobile&kanban&review&projects&briefing&firstApproval&workspaceTest&agentFlow#personal")
    page.evaluate("agentFlow.sessions.find(r => r.terminal.address === 'devbox/t33').terminal.cwd = '/work/project'")
    build = page.locator(".mobile-row").filter(has_text="构建验证")
    build.click()
    detail = page.locator(".mobile-detail")
    expect(detail.locator(".sw-task")).to_contain_text("检查安装包")
    detail.locator(".mobile-compose textarea").fill("继续核对")
    detail.locator(".sw-open").click()
    expect(nav).to_have_attribute("data-collapsed", "true")
    expect(page.locator(".tw-strip").get_by_role("tab", selected=True)).to_contain_text("检查安装包")
    page.locator(".tw-strip").get_by_role("tab").filter(has_text="构建验证").click()
    page.locator(".si-composer-tools").get_by_role("button", name="上下文", exact=True).click()
    expect(page.locator(".si-context-pane")).to_contain_text("/work/project")
    expect(page.locator('.si-zed-row, a[href^="zed:"]')).to_have_count(0)
    page.locator(".mobile-return").click()
    build.click()
    expect(detail.locator(".mobile-compose textarea")).to_have_value("继续核对")
    detail.locator(".mdeck-run-link").click()
    expect(page.locator(".wf-run-item[data-active=true]")).to_contain_text("每周发布检查")


def check_task_workspace(page):
    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto("http://reader.test/index.html?kanban&review&projects&briefing&firstApproval&workspaceTest#personal")
    nav = page.locator(".nav-sidebar")
    expect(page.locator(".app")).to_have_attribute("data-mode","agents")
    expect(page.locator(".nav-coordinator .al-open")).to_have_count(5)
    expect(page.locator(".nav-coordinator .al-open[aria-current=true]")).to_contain_text("签名授权")
    expect(page.locator(".si-status")).to_contain_text("待确认")
    expect(page.locator(".sw-open")).to_contain_text("发布检查")
    expect(page.locator(".sw-task")).to_have_text("验证签名构建")
    page.locator(".sw-open").click()
    expect(page.locator(".group-tab[data-current=true]")).to_contain_text("发布检查")
    expect(page.locator(".tw-reader:visible")).to_contain_text("更新日志")
    nav.get_by_role("button", name="项目与任务").click()
    expect(nav.get_by_role("button", name="项目与任务")).to_have_attribute("aria-current", "page")
    expect(nav.get_by_role("button", name="Agent 收件箱")).to_have_count(0)
    expect(nav.get_by_role("button", name="无限画布")).to_have_count(0)
    task = page.locator(".project-row").filter(has_text="验证签名构建")
    expect(task.locator(".project-agent")).to_contain_text("签名授权")
    expect(task.locator(".project-agent")).to_contain_text("钥匙串")
    expect(page.locator(".project-board,.dx-tasks-pane,.ps-list")).to_have_count(0)
    expect(page.locator(".project-group").first).to_contain_text("待处理")
    group = page.locator(".project-group").first.locator("button[aria-expanded]").first
    group.click()
    expect(task).to_have_count(0)
    group.click()
    page.locator(".project-agents").get_by_role("button",name="全部会话").click()
    sessions = page.locator(".ps-list .ps-row")
    expect(sessions.filter(has_text="发布验证")).to_contain_text("未关联任务")
    expect(sessions.filter(has_text="签名授权")).to_contain_text("验证签名构建")
    # A terminal address has been reused since the previous build.
    expect(sessions.filter(has_text="新会话")).to_contain_text("未关联任务")
    expect(task).not_to_contain_text("新会话")
    running = page.locator(".project-row").filter(has_text="构建验证")
    expect(running).to_contain_text("65%")
    expect(running.locator(".agent-running")).to_be_visible()
    page.get_by_role("searchbox", name="查找任务或会话").fill("构建验证")
    expect(page.locator(".project-row")).to_have_count(1)
    expect(sessions).to_have_count(1)
    page.get_by_role("searchbox", name="查找任务或会话").clear()
    task.locator(".project-agent").click()
    expect(page.locator(".session-inspector")).to_contain_text("签名授权")
    page.locator(".workspace-inspector").press("Escape")
    task.locator(".project-enter").click()
    tabs = page.locator(".tw-strip")
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("验证签名构建")
    expect(page.locator(".group-tab[data-current=true]")).to_contain_text("发布检查")
    expect(page.locator(".tw-reader:visible")).to_contain_text("更新日志")
    expect(page.locator(".global-plot")).to_have_count(0)
    modes = page.locator(".tw-reader:visible .note-modes")
    modes.get_by_role("button",name="源码").click()
    expect(page.locator(".tw-reader .cm-content")).to_contain_text("更新日志")
    modes.get_by_role("button",name="阅读").click()
    tabs.get_by_role("tab",name=re.compile("签名授权")).click()
    expect(page.locator(".tw-session")).to_contain_text("签名授权")
    page.keyboard.press("ControlOrMeta+w")
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("验证签名构建")
    tabs.get_by_role("tab",name=re.compile("签名授权")).click()
    tabs.get_by_role("tab",selected=True).press("Home")
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("验证签名构建")
    nav.get_by_role("button", name="知识库").click()
    page.locator(".know-doc-open").filter(has_text="核对发布日程").click()
    page.locator(".know-toolbar").get_by_role("button", name="打开笔记").click()
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("核对发布日程")
    expect(page.locator(".global-plot")).to_have_count(0)
    tabs.get_by_role("tab",selected=True).press("ArrowLeft")
    expect(page.locator(".tw-reader:visible")).to_contain_text("更新日志")
    page.locator(".tw-heading").get_by_role("button",name="无限画布").click()
    expect(page.locator(".global-plot")).to_be_visible()
    page.locator(".workspace-heading").get_by_role("button",name="标签页",exact=True).click()
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("验证签名构建")
    tabs.get_by_role("tab",selected=True).press("Delete")
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("核对发布日程")
    nav.get_by_role("button", name="项目与任务").click()
    page.locator(".project-agents").get_by_role("button",name="全部会话").click()
    page.locator(".ps-row").filter(has_text="发布验证").locator(".ps-workspace").click()
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("发布验证")
    page.locator(".group-tab[data-group-id=default] .group-select").click()
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("book")
    expect(page.locator(".tw-reader .pdf-window iframe")).to_be_visible()
    page.wait_for_function("typeof window.scrollPdf === 'function'")
    page.evaluate("scrollPdf(2)")
    expect(page.get_by_label("PDF 页码")).to_have_value("2")
    expect(page.locator(".global-plot")).to_have_count(0)
    # A tracked session without a Herdr group stays reachable alongside its own task.
    nav.get_by_role("button", name="项目与任务").click()
    page.locator(".project-agents").get_by_role("button",name="全部会话").click()
    sessions.filter(has_text="文档整理").locator(".ps-workspace").click()
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("文档整理")
    expect(tabs).to_contain_text("更新安装文档")
    page.set_viewport_size({"width": 390, "height": 830})
    page.goto("http://reader.test/index.html?kanban&review&projects&briefing&firstApproval&workspaceTest&view=tasks#personal")
    page.locator(".mobile-shell .project-row").filter(has_text="验证签名构建").locator(".project-enter").click()
    expect(tabs.get_by_role("tab",selected=True)).to_contain_text("验证签名构建")
    expect(page.locator(".tw-reader:visible")).to_contain_text("更新日志")


def check_notes_workbench(page):
    page.set_viewport_size({"width": 1440, "height": 900})
    page.emulate_media(reduced_motion="reduce", color_scheme="light")
    page.goto("http://reader.test/index.html?kanban&projects&briefing&shell&view=workspace#personal")
    nav = page.locator(".nav-sidebar")
    expect(nav).to_be_visible()
    book = "Books/Kubernetes in Action, Second Edition — Chapter 12.md"
    other = "projects/company/tencent/datalink/unifyQuery/00.esMappingCache.md"
    page.evaluate("""([path, other]) => {
      const time = Date.now()
      localStorage.setItem('wuwei.visits.v1.fixture-shell', JSON.stringify({
        opened: [{path, time}, {path, time: time-100}, {path:'gone.md', time}, {path:other, time:1e30}],
        closed: [{path:other, time}]
      }))
    }""", [book, other])
    nav.locator("[data-nav=workspace]").click()
    rows = page.locator(".ws-note")
    expect(rows).to_have_count(1)
    expect(rows.locator(".ui-path")).to_have_attribute("title", book)
    group = page.locator(".ws-group summary")
    group.press("Enter")
    expect(rows).to_be_hidden()
    group.press("Space")
    expect(rows).to_be_visible()
    page.get_by_role("radio", name="最近访问").press("ArrowRight")
    expect(rows.locator(".ui-path")).to_have_attribute("title", other)
    page.get_by_role("radio", name="最近关闭").press("ArrowLeft")
    rows.press("Enter")
    strip = page.locator(".tw-strip")
    expect(strip).to_have_attribute("aria-orientation", "vertical")
    tab = strip.get_by_role("tab", selected=True)
    expect(tab).to_have_attribute("title", book)
    expect(page.locator(".tw-reader .card-meta .tw-tools")).to_be_visible()
    nav.locator(".nav-toggle").click()
    expect(strip).to_have_attribute("aria-orientation", "horizontal")
    expect(page.locator(".tw-reader .tw-tools")).to_be_visible()
    nav.locator(".nav-toggle").click()
    tab.press("Delete")
    expect(page.locator(".ws-start .stage-actions button").first).to_be_focused()
    page.get_by_role("radio", name="最近关闭").click()
    expect(rows).to_have_count(2)
    expect(rows.first.locator(".ui-path")).to_have_attribute("title", book)
    page.get_by_role("button", name="浏览知识库").click()
    expect(page.locator(".know-tree")).to_be_visible()
    field = page.get_by_role("searchbox", name="过滤笔记")
    field.fill("KUBERNETES")
    notes = page.locator(".know-doc-open")
    expect(notes).to_have_count(1)
    expect(notes.locator(".ui-path")).to_have_attribute("title", book)
    field.press("Escape")
    expect(field).to_have_value("")
    page.get_by_role("combobox", name="笔记排序").select_option("path")
    field.press("ArrowDown")
    expect(notes.first).to_be_focused()
    notes.first.press("ArrowDown")
    expect(notes.nth(1)).to_be_focused()
    expect(notes.nth(1)).to_have_attribute("aria-current", "true")
    notes.nth(1).press("Enter")
    reader = page.locator(".know-reader")
    expect(reader).to_be_focused()
    reader.get_by_role("button", name="下一篇笔记").click()
    expect(notes.nth(2)).to_have_attribute("aria-current", "true")
    page.keyboard.press("Escape")
    expect(notes.nth(2)).to_be_focused()
    page.set_viewport_size({"width": 430, "height": 780})
    expect(page.locator(".know-tree")).to_be_hidden()
    field.fill("no-such-note")
    expect(page.locator(".know-empty")).to_be_visible()
    page.locator(".know-empty button").click()
    expect(field).to_be_focused()
    field.fill("Kubernetes")
    notes.tap()
    expect(reader).to_be_visible()
    expect(page.locator(".know-sidebar")).to_be_hidden()
    reader.get_by_role("button", name="返回列表").tap()
    expect(notes).to_be_focused()
    expect(page.locator(".know-doc-row .row-actions")).to_have_css("opacity", "1")
    notes.press("Control+Enter")
    expect(tab).to_have_attribute("title", book)
    expect(nav.locator("[aria-current=page]")).to_have_attribute("data-nav", "workspace")
    expect(page.locator(".tw-reader .tw-tools")).to_be_visible()


def check_workspace_navigation(page):
    page.set_viewport_size({"width": 680, "height": 820})
    page.emulate_media(reduced_motion="reduce")
    page.goto("http://reader.test/index.html?kanban&projects&briefing&shell#personal")
    page.locator("[data-nav=command]").click()
    machines = page.get_by_role("button", name="机器和会话")
    machines.click()
    expect(page.locator(".bot-rail").get_by_role("button", name="关闭")).to_be_focused()
    page.keyboard.press("Escape")
    expect(machines).to_be_focused()
    page.set_viewport_size({"width": 1440, "height": 820})
    nav = page.locator(".nav-sidebar")
    nav.get_by_role("button", name="工作流").press("Home")
    expect(nav.locator("[data-nav=agents]")).to_be_focused()
    sessions = page.locator(".nav-coordinator .al-section")
    nav.locator("[data-nav=agents]").click()
    more = sessions.get_by_role("button", name="会话操作")
    more.click()
    page.get_by_role("menuitem", name="事件日志").click()
    log = page.get_by_role("dialog", name="Herdr 收件箱")
    expect(log.get_by_role("searchbox")).to_be_focused()
    page.set_viewport_size({"width": 680, "height": 820})
    expect(log).to_be_in_viewport(ratio=1)
    page.keyboard.press("Escape")
    expect(log).to_be_hidden()
    expect(more).to_be_focused()
    page.set_viewport_size({"width": 1440, "height": 820})
    sessions.get_by_role("button", name="筛选会话").click()
    sessions.get_by_role("combobox",name="会话状态").select_option("working")
    expect(sessions.locator(".al-row")).to_have_count(1)
    sessions.locator(".al-open").click()
    expect(page.locator(".session-inspector")).to_be_visible()
    expect(page.locator(".si-status")).to_contain_text("运行中")
    expect(page.locator(".si-title canvas")).not_to_be_attached()
    sessions.get_by_role("combobox",name="会话状态").select_option("")
    sessions.locator(".al-open").first.press("ArrowDown")
    expect(sessions.locator(".al-open").nth(1)).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.locator(".si-name")).to_contain_text("验证安装包")
    expect(page.locator(".si-status")).to_contain_text("已完成")
    nav.get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布").click()
    expect(page.locator(".canvas-more")).to_have_attribute("aria-expanded", "false")
    page.locator(".global-plot").click(position={"x": 10, "y": 10})
    for stroke in ("Space", "w", "i"):
        page.keyboard.press(stroke)
    expect(log).to_be_in_viewport(ratio=1)
    expect(log.get_by_role("searchbox")).to_be_focused()
    page.keyboard.press("Escape")
    expect(log).to_be_hidden()
    expect(page.locator(".canvas-tools")).to_be_hidden()
    nav.get_by_role("button", name="知识库").click()
    note = page.locator(".know-doc-row").filter(has_text="Kubernetes 读书笔记")
    note.locator(".know-doc-open").click()
    expect(page.locator(".knowledge-preview .reading")).to_contain_text("Kubernetes 读书笔记")
    expect(note).to_be_visible()
    page.set_viewport_size({"width": 680, "height": 820})
    expect(page.locator(".knowledge-preview")).to_be_visible()
    expect(note).to_be_hidden()
    page.locator(".know-reader").press("Escape")
    expect(note.locator(".know-doc-open")).to_be_focused()
    page.set_viewport_size({"width": 1440, "height": 820})
    nav.get_by_role("button", name="工作流").click()
    search = page.get_by_role("searchbox", name="搜索工作流")
    search.fill("无匹配")
    expect(page.locator(".wf-library [role=status]")).to_have_text("没有匹配的工作流")
    search.clear()
    expect(page.locator(".wf-list-item").first).to_be_visible()
    split = page.get_by_role("separator", name="属性栏宽度")
    original_width = page.locator(".wf-details").bounding_box()["width"]
    split.press("ArrowLeft")
    assert page.locator(".wf-details").bounding_box()["width"] == original_width + 16
    split.press("Enter")
    assert page.locator(".wf-details").bounding_box()["width"] == original_width
    tabs = page.locator(".wf-mode-switch")
    tabs.get_by_role("tab", name="画布").press("ArrowRight")
    expect(tabs.get_by_role("tab", name="运行")).to_have_attribute("aria-selected", "true")
    page.goto("http://reader.test/index.html?kanban&review&projects&briefing#personal")
    nav.get_by_role("button", name="项目与任务").click()
    page.locator(".project-main").get_by_role("radio", name="看板").click()
    board = page.locator(".project-board")
    task = board.locator(".project-row").filter(has_text="检查更新日志")
    blocked = board.locator(".project-row").filter(has_text="发布安装包")
    local = board.locator(".project-name").filter(has_text="核对发布日程")
    local.click()
    expect(page.locator(".knowledge-preview .reading")).to_contain_text("核对发布日程")
    page.locator(".workspace-inspector").press("Escape")
    expect(local).to_be_focused()
    expect(blocked).to_have_attribute("draggable", "false")
    expect(task).to_have_attribute("draggable", "true")
    task.locator(".project-name").drag_to(board.get_by_role("region", name="已完成"))
    assert page.evaluate("kanban.batches.length") == 0
    task.drag_to(board.get_by_role("region", name="进行中"))
    expect(board.get_by_role("region", name="进行中")).to_contain_text("检查更新日志")
    assert page.evaluate("kanban.batches[0].note.moves[0].expected_hash") == "review-v1"
    assert page.evaluate("kanban.batches.length") == 1


def check_shell(page):
    page.emulate_media(color_scheme="dark", reduced_motion="reduce")
    page.set_viewport_size({"width": 1440, "height": 820})
    page.goto("http://reader.test/index.html?kanban&projects&briefing&shell#personal")

    def navigate(name):
        target = "项目与任务" if name == "项目" else name
        item = page.locator(".nav-sidebar").get_by_role("button", name=target, exact=True).first
        item.click()
        if name == "Agent 会话":
            expect(page.locator(".nav-coordinator")).to_be_visible()
            return page.locator(".nav-coordinator")
        active_item = page.locator(".nav-sidebar").get_by_role("button", name=target, exact=True).first
        expect(active_item).to_have_attribute("aria-current", "page")
        return active_item

    def tab(name):
        return page.locator(f".settings-tab[data-tab={name}]")

    def row(selector):
        item = page.locator(selector).first
        expect(item).to_be_visible()
        box = item.bounding_box()
        if selector == ".know-doc-row":
            assert 220 <= box["width"] < 360 and 52 <= box["height"] <= 70, box
        else:
            assert box["width"] == 820 and 44 <= box["height"] <= 48, (selector, box)
        return item

    def heading(title):
        header = page.locator(".editorial-header")
        h1 = header.locator("h1")
        expect(h1).to_have_text(title)
        expect(h1).to_have_css("font-size", "26px")
        expect(h1).to_have_css("font-weight", "600")
        expect(header).to_have_css("border-bottom-width", "0px")
        if title == "知识库":
            assert 240 <= header.bounding_box()["width"] <= 354
        else:
            assert header.bounding_box()["width"] == 820
        assert 44 <= header.bounding_box()["y"] - shell.bounding_box()["y"] <= 56

    def mono(item):
        expect(item).to_have_css("font-size", "12px")
        expect(item).to_have_css("font-variant-numeric", "tabular-nums")
        assert item.evaluate("e => getComputedStyle(e).fontFamily.startsWith('\"Geist Mono\"')")

    def path_label(selector):
        path = page.locator(selector).first
        mono(path)
        expect(path).to_have_text(re.compile(r"…/(unifyQuery/)?00.esMappingCache.md$"))
        expect(path).to_have_attribute("title", "projects/company/tencent/datalink/unifyQuery/00.esMappingCache.md")
        expect(path).to_have_css("white-space", "nowrap")
        assert path.evaluate("el => el.scrollWidth <= el.clientWidth")

    shell = page.locator(".app-shell")
    navigate("Personal Bot")
    expect(shell).to_have_css("margin", "8px 8px 8px 0px")
    expect(shell).to_have_css("border-radius", "12px")
    expect(shell).to_have_css("border-top", "1px solid rgb(44, 44, 41)")
    assert shell.evaluate("el => getComputedStyle(el).boxShadow.includes('inset')")
    expect(page.locator(".nav-sidebar")).to_have_css("background-color", "rgb(17, 17, 16)")
    expect(page.locator(".mw-bar")).to_have_css("background-color", "rgb(25, 25, 24)")
    expect(page.locator(".mw-bar")).to_have_css("height", "52px")
    mono(page.locator(".mw-switch span"))
    mono(page.locator(".bot-engine"))
    mono(page.locator(".nav-connection"))
    expect(page.locator(".nav-connection")).to_have_accessible_name("main · 1 MCP")
    expect(page.locator(".nav-sidebar")).to_have_css("width", "296px")
    rail_toggle = page.get_by_role("button", name="机器和会话")
    if rail_toggle.get_attribute("aria-expanded") == "false":
        rail_toggle.click()
    expect(page.locator(".nav-workbench .bot-rail .agent-running")).to_have_count(1)
    expect(page.locator(".personal-user").first).to_have_css("padding", "10px 16px")
    expect(page.locator(".personal-user").first).to_have_css("border-radius", "12px")
    chip = page.locator(".personal-composer .personal-context")
    expect(chip).to_be_visible()
    assert page.locator(".personal-composer").evaluate("el => getComputedStyle(el).boxShadow.includes('inset')")
    stream = page.locator(".personal-transcript").bounding_box()
    composer = page.locator(".personal-composer").bounding_box()
    assert stream["width"] == composer["width"] == 740 and stream["x"] == composer["x"]
    more = page.locator(".mw-tools").get_by_role("button", name="更多操作")
    more.press("ArrowDown")
    expect(page.get_by_role("menuitem", name="记忆与设置")).to_be_visible()
    page.keyboard.press("Escape")
    expect(more).to_be_focused()

    expect(page.locator(".nav-sidebar .nav-toggle")).to_be_visible()
    page.locator(".nav-sidebar .nav-toggle").click()
    expect(page.locator(".nav-sidebar")).to_have_css("width", "68px")
    page.locator(".nav-sidebar .nav-toggle").click()
    expect(page.locator(".nav-sidebar")).to_have_css("width", "296px")
    navigate("Agent 会话")
    coord = page.locator(".nav-coordinator")
    expect(coord).to_be_visible()
    page.get_by_role("button", name="收起导航栏").click()
    expect(coord).to_be_hidden()
    page.get_by_role("button", name="展开导航栏").click()
    expect(coord).to_be_visible()
    sidebar = page.locator(".al-section")
    active = sidebar.locator(".al-open[aria-current=true]")
    expect(active).to_contain_text("核对索引映射")
    assert active.evaluate("""el => {
        const mark = getComputedStyle(el.parentElement,'::before')
        return [mark.width,mark.height,mark.backgroundColor]
    }""") == ["2px", "14px", "rgb(135, 172, 255)"]
    active.press("ArrowDown")
    assert sidebar.locator(".al-open:focus-visible").evaluate("""e => {
        const shadow = getComputedStyle(e).boxShadow
        return shadow.includes('inset') && shadow.includes('0px 2px')
    }""")
    expect(sidebar.locator(".agent-running")).to_have_count(1)
    expect(sidebar.locator(".agent-running")).to_have_css("background-color", "rgb(135, 172, 255)")
    expect(sidebar.locator(".al-open")).to_have_count(20)
    expect(page.locator(".si-cwd-hint")).to_have_attribute("title", "projects/company/tencent/datalink/unifyQuery/00.esMappingCache.md")
    assert len(set(sidebar.locator(".al-row").evaluate_all("rows=>rows.map(e=>e.offsetHeight)"))) == 1
    item = sidebar.locator(".al-open").nth(1)
    expect(item).to_have_css("border-bottom-width","0px")
    item.hover()
    expect(item.locator("..")).to_have_css("background-color","rgb(36, 36, 33)")
    page.mouse.move(0, 0)
    assert page.locator(".al-list").evaluate("e=>e.scrollHeight > e.clientHeight")
    sidebar.get_by_role("button", name="筛选会话").click()
    machine = sidebar.get_by_role("combobox",name="按机器筛选")
    machine.select_option("vm-0-8-ubuntu")
    expect(sidebar.locator(".al-open")).to_have_count(10)
    machine.select_option("")
    sidebar.get_by_role("button", name="会话操作").press("ArrowUp")
    expect(page.get_by_role("menuitem", name="事件日志")).to_be_visible()
    expect(page.get_by_role("menuitem", name="批量删除")).to_be_focused()
    page.keyboard.press("Enter")
    expect(sidebar.get_by_role("checkbox").first).to_be_visible()
    sidebar.get_by_role("button", name="取消").click()
    search = sidebar.get_by_role("searchbox", name="搜索会话")
    search.fill("无匹配")
    expect(sidebar.locator(".al-row")).to_have_count(0)
    expect(sidebar.locator("[role=status]")).to_have_text("没有匹配的会话")
    search.clear()
    handoff_btn = page.locator(".si-composer-tools").get_by_role("button", name="换模型", exact=True)
    handoff_btn.click()
    handoff = page.locator(".sh-drawer")
    expect(handoff).to_be_visible()
    handoff.get_by_role("radio", name="基线重跑", exact=True).click()
    expect(handoff.get_by_placeholder("HEAD 或分支名")).to_be_visible()
    assert handoff.evaluate("el => el.scrollWidth <= el.clientWidth")
    page.locator(".si-split-tabs").get_by_role("tab", name="对比", exact=True).click()
    compare = page.locator(".sc-drawer")
    expect(compare).to_be_visible()
    assert compare.evaluate("el => el.scrollWidth <= el.clientWidth")
    page.locator(".si-split-close").get_by_role("button", name="关闭", exact=True).click()
    expect(compare).not_to_be_attached()
    coord.get_by_role("button", name="新建 Agent").click()
    expect(page.locator(".aw-launch")).to_be_visible()
    approval = page.locator(".aw-launch").get_by_role("combobox", name="本次审批")
    expect(approval).to_have_value("default")
    approval.press("Tab")
    agent = page.locator(".aw-launch").get_by_role("button", name="选择 Agent")
    expect(agent).to_be_focused()
    agent.press("Shift+Tab")
    expect(approval).to_be_focused()
    approval.select_option("auto")
    expect(approval).to_have_value("auto")
    agent.click()
    bubble = page.get_by_role("dialog", name="选择 Agent 与模型")
    expect(bubble).to_be_visible()
    bubble.get_by_role("button", name=re.compile(r"^agy\b")).click()
    bubble.get_by_role("option", name=re.compile("默认模型")).click()
    expect(approval).to_have_value("default")
    assert page.locator(".aw-launch .ui-seg-mark").evaluate("el => getComputedStyle(el).boxShadow.includes('inset')")
    assert page.locator(".aw-launch [type=submit]").evaluate("el => getComputedStyle(el).boxShadow.includes('inset')")

    navigate("设置")
    for name in ("appearance", "agent"):
        tab(name).click()
        expect(tab(name)).to_have_css("background-color", "rgb(37, 37, 34)")
        segment = page.locator(".settings-body .ui-seg").first
        assert segment.bounding_box()["width"] < 360
        expect(segment.get_by_role("radio").first).to_have_css("padding", "6px 14px")
    expect(page.locator(".terminal-settings select").first).to_have_css("width", "320px")
    tab("writing").click()
    expect(page.locator(".writing-fields input").first).to_have_css("width", "320px")
    tab("machines").click()
    row(".machine-row")
    navigate("工作流")
    switch = page.locator(".wf-switch input")
    expect(switch).to_be_checked()
    assert switch.evaluate("e => getComputedStyle(e,'::after').backgroundColor") == "rgb(135, 172, 255)"
    switch.uncheck()
    assert switch.evaluate("e => getComputedStyle(e,'::after').backgroundColor") != "rgb(135, 172, 255)"
    switch.check()
    mono(page.locator(".wf-cron-adv-toggle code"))
    for width in (760, 680):
        page.set_viewport_size({"width": width, "height": 820})
        assert page.locator(".wf-head").evaluate("e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight")
        assert page.locator(".wf-main").bounding_box()["width"] >= 480
    page.set_viewport_size({"width": 1440, "height": 820})
    # Leaving the designer for an agent must preserve an unsaved workflow on cancel.
    page.once("dialog", lambda dialog: dialog.dismiss())
    page.locator(".nav-sidebar [data-nav=agents]").click()
    expect(switch).to_be_checked()
    page.once("dialog", lambda dialog: dialog.accept())
    navigate("项目")
    page.locator(".project-main").get_by_role("radio",name="看板").click()
    assert page.locator(".editorial-header").bounding_box()["x"] == page.locator(".project-board").bounding_box()["x"]
    expect(page.locator(".project-board .work-lane")).to_have_count(4)
    expect(page.locator(".project-index")).to_be_visible()
    page.locator(".project-main").get_by_role("radio", name="列表").click()
    heading("任务清单")
    project = row(".project-row")
    actions = project.locator(".row-actions")
    expect(actions).to_have_css("opacity", "0")
    expect(actions).to_have_css("transition-duration", "0s")
    page.emulate_media(reduced_motion="no-preference")
    expect(actions).to_have_css("transition-property", "opacity")
    expect(actions).to_have_css("transition-duration", "0.12s")
    bounds = project.bounding_box()
    project.hover()
    expect(actions).to_have_css("opacity", "1")
    expect(project.locator(".project-name")).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    page.mouse.move(0, 0)
    expect(actions).to_have_css("opacity", "0")
    page.emulate_media(reduced_motion="reduce")
    project.locator(".project-name").focus()
    page.keyboard.press("Tab")
    expect(actions.locator("select")).to_be_focused()
    expect(actions).to_have_css("opacity", "1")
    assert project.bounding_box() == bounds, (project.bounding_box(), bounds)
    navigate("知识库")
    heading("知识库")
    row(".know-doc-row")
    path_label(".know-doc-path[title^=projects]")
    assert len(set(page.locator(".know-doc-row").evaluate_all("rows => rows.map(e=>e.offsetHeight)"))) == 1
    expect(page.locator(".know-tree")).to_be_visible()
    page.get_by_role("button", name="收起导航栏").click()
    expect(page.locator(".know-tree")).to_be_hidden()
    page.get_by_role("button", name="目录与视图").click()
    expect(page.locator(".know-tree")).to_be_visible()
    page.get_by_role("button", name="目录与视图").click()
    expect(page.locator(".know-tree")).to_be_hidden()
    page.get_by_role("button", name="展开导航栏").click()
    expect(page.locator(".know-tree")).to_be_visible()
    for width in (1440, 680):
        page.set_viewport_size({"width":width,"height":820})
        page.get_by_role("button", name="Schema 结构").press("Enter")
        expect(page.locator(".schema-workspace .schema-graph-split")).to_be_visible()
        assert page.locator(".schema-workspace-head").evaluate("el=>el.scrollWidth <= el.clientWidth")
        page.locator(".schema-close-btn").click()
    first = page.locator(".know-doc-open").first
    first.press("ArrowDown")
    second = page.locator(".know-doc-open").nth(1)
    expect(second).to_be_focused()
    second.press("Enter")
    expect(page.locator(".know-reader")).to_be_visible()
    expect(page.locator(".know-sidebar")).to_be_hidden()
    page.locator(".know-back").click()
    expect(second).to_be_focused()
    assert page.locator(".know-sidebar").evaluate("e => e.scrollWidth <= e.clientWidth")

    page.set_viewport_size({"width": 1440, "height": 820})
    navigate("工作区")
    page.locator(".tw-heading").get_by_role("button", name="无限画布").click()
    explorer = page.locator(".canvas-explorer")
    if not explorer.count():
        page.get_by_role("button", name="展开目录栏").click()
    grip = explorer.get_by_role("separator")
    expect(grip).to_be_empty()
    expect(explorer).to_have_css("border-right-width", "1px")
    width = explorer.bounding_box()["width"]
    grip.press("ArrowLeft")
    expect(explorer).to_have_css("width", f"{width - 24:g}px")
    grip.hover()
    x = grip.bounding_box()["x"] + 5
    page.mouse.down()
    page.mouse.move(x + 32, 300)
    page.mouse.up()
    expect(explorer).to_have_css("width", f"{width + 8:g}px")
    explorer.locator(".sidebar-note-open").filter(has_text="验证移列").first.click()
    expect(page.locator(".walk-card:visible .card-handle h2")).to_contain_text("验证移列")

    def check_reading():
        page.wait_for_function("""() => {
            const plot = document.querySelector('.map-area').getBoundingClientRect()
            const note = document.querySelector('.walk-card[data-note-path="demo.md"]').getBoundingClientRect()
            const title = document.querySelector('.walk-card .card-handle h2')
            const body = document.querySelector('.walk-card .card-body-scroll')
            const left = document.querySelector('.sidebar-browser')
            const start = body.getBoundingClientRect().left + parseFloat(getComputedStyle(body).paddingLeft)
            return Math.abs(start - title.getBoundingClientRect().left) < 1 &&
                note.left >= plot.left + 12 && note.right <= plot.right - 12 &&
                note.width >= Math.min(800, plot.width - 40) && title.scrollWidth <= title.clientWidth &&
                left.scrollWidth <= left.clientWidth
        }""")

    for width in (740, 680, 1440):
        page.set_viewport_size({"width": width, "height": 820})
        check_reading()
    page.get_by_role("button", name="助手", exact=True).click()
    drawer = page.locator(".assistant-drawer")
    expect(drawer).to_be_visible()
    assert page.locator(".map-area").bounding_box()["width"] >= 320
    check_reading()
    page.emulate_media(color_scheme="light")
    expect(page.locator(".nav-sidebar")).to_have_css("background-color", "rgb(242, 242, 240)")
    expect(page.locator(".global-plot")).to_have_css("background-color", "rgb(255, 255, 255)")
    assert drawer.evaluate("el => getComputedStyle(el).backgroundColor !== getComputedStyle(document.querySelector('.nav-sidebar')).backgroundColor")
    navigate("Agent 会话")
    page.locator(".al-open").first.click()
    expect(page.locator(".session-inspector")).to_be_visible()
    for mode, title in [("项目", "任务清单"), ("知识库", "知识库")]:
        item = navigate(mode)
        if mode == "项目":
            page.get_by_role("radio", name="列表", exact=True).click()
        heading(title)
        assert item.evaluate("el => getComputedStyle(el,'::before').backgroundColor") == "rgb(52, 100, 210)"
    page.locator(".know-doc-open").filter(has_text="Kubernetes 读书笔记").click()
    page.locator(".know-toolbar").get_by_role("button", name="打开笔记").click()
    navigate("Personal Bot")
    expect(chip.locator("code")).to_have_text("Kubernetes in Action, Second Edition — Chapter 12.md")
    expect(chip.locator("svg")).to_have_count(2)
    assert chip.bounding_box()["width"] <= 280
    assert chip.locator("code").evaluate("el => el.scrollWidth > el.clientWidth")
    expect(chip.locator("code")).to_have_css("text-overflow", "ellipsis")
    chip.get_by_role("button").click()
    expect(chip).not_to_be_attached()
    expect(page.locator(".personal-composer textarea")).to_be_focused()


def check_personal(page):
    page.emulate_media(reduced_motion="reduce")
    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto("http://reader.test/personal?canvas#personal")
    expect(page.locator(".nav-connection")).to_have_count(1)
    expect(page.locator(".status-bar, .mw-avatar")).to_have_count(0)
    expect(page.locator(".coord-top-nav .coord-nav-btn svg.icon")).to_have_count(6)
    composer = page.locator(".personal-composer")
    expect(composer.locator("textarea")).to_have_attribute("placeholder", "发消息...")
    expect(composer.locator(".personal-toolbar button:visible")).to_have_count(4)
    expect(composer.get_by_role("button", name="添加图片")).to_be_visible()
    composer.locator(".personal-add").click()
    expect(composer.get_by_role("menu")).to_be_visible()
    page.keyboard.press("Escape")
    expect(composer.locator(".personal-add")).to_be_focused()
    expect(composer).to_have_css("border-radius", "12px")
    expect(composer).to_have_css("padding", "16px 20px")
    expect(page.locator(".nav-sidebar")).to_have_css("width", "296px")
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    launch = page.get_by_role("button", name="助手", exact=True)
    canvas = page.locator(".global-plot")
    panel = page.locator(".personal-panel")
    field = panel.locator("textarea")
    page.locator(".canvas-more").click()
    expect(page.locator('[popovertarget="workspace-terminal-picker"]')).to_have_count(1)
    page.locator(".inbox-trigger").click()
    scopes = page.locator(".inbox-scopes")
    expect(scopes.locator("[aria-pressed=true]")).to_contain_text("通知")
    scopes.get_by_text("跨组会话").click()
    expect(page.locator(".inbox-filters")).to_be_visible()
    page.locator(".herdr-inbox").get_by_text("用量", exact=True).click()
    usage = page.locator(".agent-usage-modal")
    balance = usage.locator(".usage-balance strong")
    expect(balance).to_have_text("47,778.35")
    expect(usage.locator(".usage-metrics strong").nth(1)).to_have_text("0")
    expect(usage.get_by_role("meter")).to_have_count(2)
    expect(usage.get_by_role("meter", name="5 小时额度")).to_have_attribute("aria-valuenow", "80")
    expect(usage.get_by_role("meter", name="每周额度")).to_have_attribute("aria-valuenow", "0")
    expect(usage.locator(".usage-bucket strong").last).to_have_text("—")
    assert balance.evaluate("""el => parseFloat(getComputedStyle(el).fontSize) >
        parseFloat(getComputedStyle(el.closest('.usage-metrics').querySelector('span:nth-child(2) strong')).fontSize)""")
    page.keyboard.press("Escape")
    expect(usage).not_to_be_visible()
    page.locator(".inbox-trigger").click()
    page.keyboard.press("Escape")
    expect(page.locator(".herdr-inbox")).not_to_be_visible()
    before = canvas.bounding_box()
    launch.click()
    expect(panel.locator(".personal-assistant")).to_contain_text("Answer")
    after = canvas.bounding_box()
    assert before["x"] == after["x"] and after["width"] < before["width"]
    field.fill("/")
    expect(panel.locator(".personal-commands")).to_be_visible()
    field.press("Escape")
    expect(panel.locator(".personal-commands")).not_to_be_attached()
    field.fill("Draft")
    # The assistant inherits both surfaces and state colors during a live palette switch.
    for palette, theme in [("silver35", "light"), ("nord", "dark")]:
        assert panel.evaluate("""(panel, prefs) => {
          const root = document.documentElement
          Object.assign(root.dataset, prefs)
          const swatch = document.createElement('span')
          document.querySelector('.workspace').append(swatch)
          const matches = (element, token) => {
            swatch.style.backgroundColor = 'var(--aui-' + token + ')'
            return getComputedStyle(element).backgroundColor === getComputedStyle(swatch).backgroundColor
          }
          const reply = getComputedStyle(panel.querySelector('.personal-assistant .personal-markdown'))
          swatch.style.color = 'var(--aui-ink)'
          const ok = matches(panel, 'panel') && matches(panel.querySelector('.personal-composer'), 'compose')
            && reply.color === getComputedStyle(swatch).color && reply.backgroundColor === 'rgba(0, 0, 0, 0)'
            && matches(panel.querySelector('.personal-user'), 'control') && matches(panel.querySelector('.personal-send'), 'selected')
          swatch.remove()
          return ok
        }""", {"palette": palette, "theme": theme})
    nav = page.locator(".nav-phone")
    for width, height in [(1280, 800), (375, 812)]:
        page.set_viewport_size({"width": width, "height": height})
        if width == 375:
            # The media-query listener swaps the rail for a bottom bar on resize.
            expect(nav).to_be_visible()
        drawer = page.locator(".assistant-drawer")
        box = drawer.bounding_box()
        body = page.locator(".workspace-body").bounding_box()
        assert abs(box["x"] + box["width"] - body["x"] - body["width"] + (0 if width < 740 else 8)) < 1
        if width < 740:
            assert box["width"] == body["width"]
        else:
            assert box["width"] < body["width"] / 2
        assert panel.evaluate("p => p.scrollWidth <= p.clientWidth")
        assert panel.locator(".personal-user").bounding_box()["x"] > panel.locator(".personal-assistant .personal-markdown").bounding_box()["x"]
        assert field.bounding_box()["y"] > height / 2
    nav.get_by_role("button", name="更多", exact=True).click()
    nav.get_by_role("menuitem", name="Personal Bot", exact=True).click()
    expect(canvas).not_to_be_visible()
    expect(field).to_have_value("Draft")
    assert not page.evaluate("window.requests.some(p => p.startsWith('/api/personal/execution'))")
    panel.locator(".bot-engine").click()
    expect(page.get_by_role("dialog", name=re.compile("机器模型"))).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog", name=re.compile("机器模型"))).not_to_be_visible()
    panel.locator(".personal-add").click()
    panel.get_by_role("menuitem", name="选择 Herdr 会话").click()
    panel.get_by_role("combobox", name="搜索 Herdr 会话").fill("devbox")
    panel.get_by_role("option", name="界面回归").click()
    expect(panel.locator(".execution-line")).to_contain_text("40%")
    expect(panel.locator(".bot-engine")).not_to_be_attached()
    expect(panel.get_by_role("menuitem", name="选择 Herdr 会话", include_hidden=True)).not_to_be_attached()
    panel.get_by_role("button", name="更换会话 devbox/t8").click()
    panel.get_by_role("option", name="界面回归").click()
    panel.locator(".execution-line").click()
    dialog = page.locator(".execution-panel")
    expect(dialog).to_contain_text("界面回归")
    expect(dialog).to_contain_text("正在验证移动布局")
    dialog.get_by_role("button", name="暂停").click()
    dialog.get_by_role("button", name="取消").click()
    assert "/api/personal/session" not in page.evaluate("window.requests")
    dialog.get_by_role("button", name="关闭").press("Escape")
    expect(dialog).not_to_be_attached()
    expect(panel.locator(".execution-line")).to_be_focused()
    page.set_viewport_size({"width": 320, "height": 640})
    assert panel.evaluate("p => p.scrollWidth <= p.clientWidth")
    panel.locator(".personal-session-clear").click()
    expect(field).to_have_value("Draft")
    page.set_viewport_size({"width": 375, "height": 812})
    page.locator(".nav-sidebar").get_by_role("button", name="工作区", exact=True).click()
    page.locator(".tw-heading").get_by_role("button", name="无限画布", exact=True).click()
    expect(canvas).to_be_visible()
    launch.click()
    expect(panel).not_to_be_attached()
    launch.click()
    expect(field).to_have_value("Draft")
    field.press("Escape")
    expect(launch).to_be_focused()
    page.goto("http://reader.test/personal?mode=bubble#personal")
    expect(panel).to_be_visible()
    expect(page.locator(".assistant-drawer")).not_to_be_attached()
    page.goto("http://reader.test/personal#personal")
    expect(panel).to_be_visible()
    panel.locator(".personal-place").click()
    expect(panel).not_to_be_attached()
    expect(page.locator(".personal-reply")).to_contain_text("Answer")

    # Withdraw the second waiting turn on a narrow phone while the first reply streams.
    page.set_viewport_size({"width": 320, "height": 640})
    page.goto("http://reader.test/personal?queue#personal")
    live = panel.locator(".personal-live")
    waiting = panel.locator(".personal-queue")
    keep = panel.get_by_role("button", name="撤回排队消息「列出关键决定」")
    withdraw = panel.get_by_role("button", name="撤回排队消息「提取本周的待办事项和对应负责人」")
    fits = """panel => [document.documentElement, panel,
        ...panel.querySelectorAll('.personal-thread,.personal-queue,.personal-composer')
    ].every(el => el.scrollWidth <= el.clientWidth)"""
    expect(live).to_have_text("正在整理记录")
    expect(waiting).to_have_count(2)
    expect(keep).to_be_enabled()
    field.fill("未发送的草稿")
    assert panel.evaluate(fits)
    withdraw.click()
    expect(withdraw).not_to_be_attached()
    expect(waiting).to_have_count(1)
    expect(keep).to_be_enabled()
    expect(panel.locator(".personal-turn").filter(has_text="提取本周的待办事项")).to_contain_text("已停止")
    expect(panel.locator(".bot-tools [role=status]")).to_have_attribute("data-working", "true")
    page.evaluate("window.emitPersonal('delta', {turn_id:'active', delta:'，已找到三项决定'})")
    expect(live).to_have_text("正在整理记录，已找到三项决定")
    expect(field).to_have_value("未发送的草稿")
    assert panel.evaluate(fits)
    assert page.evaluate("window.personalWrites") == [
        {"path": "/api/personal/queue/cancel", "body": {"turn_id": "tasks"}}
    ]


def check(page, url):
    # The simulated model records only the explicit request, never calls a network service.
    page.add_init_script("""if (!['#personal', '#web-layout'].includes(location.hash)) window.mygo = {callWith: async (method, args) => {
      if (method === 'Desktop.CopyPath') { window.copied = args[0]; return }
      if (method === 'Assistant.ListModels') return ['fixture']
      if (method === 'Assistant.Settings') return {configured:location.hash !== '#public' && (location.hash !== '#navigation' || !!window.visionModel), model:'fixture', base_url:'local'}
      if (method === 'Library.PDFIndex' && !args[1].action.endsWith('-ocr')) {
        if (args[1].action === 'references' && location.hash === '#navigation' && args[1].paths.includes('demo.md')) {
          window.batches = (window.batches || 0) + 1
          return {notes:[{path:'demo.md', title:'Demo', content:'> Rollout\\n>\\n> — [Demo](/book.pdf#page=3&xy=5,180)'}]}
        }
        if (args[1].query === 'quasar') return {hits:[{path:'closed.pdf',page:9,snippet:'Quasar'}]}
        if (args[1].query === 'kubernetes') return {hits:[{path:'book.pdf',page:2,snippet:'Kubernetes runs applications'}]}
        return {}
      }
      if (method === 'Library.PDFChunk') return {data:'YQ==',size:1,modified:1,version:'v1'}
      if (method === 'Assistant.Recognize') {
        (window.recognition ??= []).push(args[2])
        if (!args[3].startsWith('data:image/png;base64,')) throw Error('no PNG')
        return args[2]==='formula' ? {text:'x^2'} : {text:'Scan',lines:[{text:'Scan',x0:0,y0:0,x1:1,y1:0.1}]}
      }
      if (method === 'Library.PDFIndex' && args[1].action === 'save-ocr') {
        window.layers=[{page:args[1].from,lines:args[1].lines}]
        return {}
      }
      if (method === 'Library.PDFIndex' && args[1].action === 'read-ocr') return {layers:window.layers}
      if (method === 'Library.SaveAsset' && args.at(-1).startsWith('iVBOR')) return 'Attachments/crop.png'
      if (location.hash === '#navigation' && method === 'Library.Annotations')
        return {items:[{id:'m1',page:3,quote:'Rollout',note:'观察部署',lines:[3,10,125,50,155]}]}
      if (location.hash === '#navigation' && method === 'Library.Query') {
        window.greps = (window.greps || 0) + 1
        return {items:[{path:'demo.md'}]}
      }
      if (location.hash === '#navigation' && method === 'Library.Note')
        return {path:'demo.md', title:'Demo', content:'> Rollout\\n>\\n> — [Demo](/book.pdf#page=3&xy=5,180)'}
      if (method === 'Assistant.Run' || method === 'Assistant.TranslatePublic') {
        (window.calls ??= []).push(method)
        ;(window.parts ??= []).push(args.at(-1))
        if (window.failAt === window.parts.length) throw Error('HTTP 429')
        if (window.delay) return new Promise(resolve => { window.finish = () => resolve('stale') })
        if (location.hash === '#pages') return args.at(-1).slice(0,6)
        if (window.fail === method) throw Error('HTTP 429')
        if (method === 'Assistant.TranslatePublic') { window.publicArgs = args; return '公开译文' }
        window.request = args.slice(2)
        return '测试'
      }
      if (method === 'Library.PortableWorkspace') {
        if (args[0].content) window.savedFile = {content:args[0].content,content_hash:'next'}
        return window.savedFile || {content:JSON.stringify(window.vault),content_hash:'base'}
      }
      if (method === 'Library.Query') return {items:[{title:'Kubernetes',path:'demo.md'}]}
      if (method === 'Library.Annotations') return {path:'demo.md',items:[{id:'comment',note:'Kubernetes',quote:'ABC',line:3}]}
      if (method === 'Agent.Start') {
        (window.connections ??= []).push(args[0].terminal)
        if (window.connections.length === 1) throw Error('EOF')
        return {session_id:'session',generation:1}
      }
      if (method === 'Agent.Close') return
      if (method === 'Agent.WatchHerdr') {
        const {action, generation, data, cols, rows} = args[0]
        if (action === 'open') return {cols, rows}
        if (action === 'input') window.typed = (window.typed || '') + atob(data)
        if (action === 'close') window.closedGeneration = generation
        if (action === 'read') {
          if (window.sent === generation) return new Promise(()=>{})
          window.sent = generation
          return {data:btoa('ready-' + generation)}
        }
        return {}
      }
      throw Error(method)
    }}""")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(5000)
    keyboard = page.keyboard

    def open_note(text, group):
        page.evaluate("t => window.name = t", text)
        page.goto(f"{url}?note={group}#{group}")
        page.locator(".reading").wait_for(state="attached")

    def edit():
        page.locator(".inline-block").first.click(position={"x": 5, "y": 8})
        keyboard.press("End")

    def content(expected):
        page.wait_for_function("s => getText() === s", arg=expected)

    for i, initial in enumerate(["A", "A\n\nB", "---\r\ntitle: test\r\n---\r\nA\r\n\r\nB"]):
        open_note(initial, i)
        edit()
        for n in range(30):
            keyboard.press("Shift+Enter" if n == 3 else "Enter")
        newline = "\r\n" if "\r" in initial else "\n"
        added = initial.replace("A", "A" + newline * 30)
        content(added)
        for key, target in [("ControlOrMeta+z", initial), ("ControlOrMeta+Shift+Z", added)]:
            for _ in range(32):
                keyboard.press(key)
                if page.evaluate("getText()") == target:
                    break
            content(target)
        keyboard.press("ControlOrMeta+s")
        page.reload()
        gap = page.locator(".reading-gap").first
        expect(gap).to_be_visible()
        assert gap.bounding_box()["height"] > 500
        gap.click(position={"x": 12, "y": 40})
        keyboard.insert_text("X")
        page.wait_for_function("getText().includes('X')")
        assert page.evaluate("getText()").replace("X", "") == added

    open_note("ABC\n\nDEF", "range")
    edit()
    keyboard.press("Shift+ArrowDown")
    keyboard.press("Shift+ArrowDown")
    keyboard.press("Shift+End")
    keyboard.press("Backspace")
    content("ABC")
    keyboard.press("ControlOrMeta+z")
    content("ABC\n\nDEF")
    keyboard.press("ArrowRight")
    keyboard.press("End")
    # Exercise CodeMirror's paste handler without touching the system clipboard.
    page.locator(".cm-content").evaluate("""el => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', '\\n\\nfirst\\n\\n- second')
      el.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles:true, cancelable:true}))
    }""")
    content("ABC\n\nDEF\n\nfirst\n\n- second")

    open_note("A", "ime")
    edit()
    cdp = page.context.new_cdp_session(page)
    cdp.send("Input.imeSetComposition", {"text": "zhong", "selectionStart": 5, "selectionEnd": 5})
    cdp.send("Input.insertText", {"text": "中"})
    content("A中")
    # The same note is edited at different offsets in two workgroups.
    for group, left in [("left", 1), ("right", 3)]:
        open_note("ABCDE", group)
        edit()
        for _ in range(left):
            keyboard.press("ArrowLeft")
        page.evaluate("dispatchEvent(new Event('wuwei:flush-reading'))")
        saved = page.evaluate("""JSON.parse(localStorage.getItem('wuwei.cursor.v1.' +
                                JSON.stringify(['demo', location.hash.slice(1), 'demo.md'])))""")
        assert saved == [5 - left, 5]
    open_note("ABCDE", "left")
    page.locator(".note-scroll").focus()
    keyboard.press("Enter")
    keyboard.insert_text("X")
    content("ABCDXE")
    open_note("ABC\n\nDEF", "model")
    edit()
    keyboard.press("Shift+Home")
    page.locator(".auxiliary-open").click()
    expect(page.locator(".translation-bubble textarea")).to_have_value("ABC")
    assert page.evaluate("window.request") is None
    page.locator(".auxiliary-submit button").click()
    page.get_by_role("button", name="替换选文").click()
    assert page.evaluate("window.request") == ["translate", "zh-CN", "ABC"]
    content("测试\n\nDEF")
    expect(page.locator(".cm-content")).to_be_focused()
    keyboard.press("ControlOrMeta+z")
    content("ABC\n\nDEF")
    # No public retry without explicit consent. Test both directions and check the original input.
    for primary, secondary in [("Run", "TranslatePublic"), ("TranslatePublic", "Run")]:
        open_note("Hello", primary)
        edit()
        keyboard.press("Shift+Home")
        page.locator(".auxiliary-open").click()
        if primary == "TranslatePublic":
            page.get_by_label("翻译服务").select_option("public")
        page.evaluate("method => window.fail = method", "Assistant." + primary)
        page.locator(".auxiliary-submit button").click()
        expect(page.get_by_role("alert")).to_contain_text("429")
        assert page.evaluate("window.calls") == ["Assistant." + primary]
        page.locator(".auxiliary-backup input").check()
        page.locator(".auxiliary-submit button").click()
        expect(page.locator(".auxiliary-result")).to_contain_text("公开译文" if secondary == "TranslatePublic" else "测试")
        page.get_by_role("button", name="对照阅读").click()
        expect(page.locator(".translation-pair > div").first).to_contain_text("Hello")
        expect(page.locator(".translation-pair > div").last).to_contain_text("公开译文" if secondary == "TranslatePublic" else "测试")
        page.get_by_role("button", name="返回翻译").click()
        assert page.evaluate("window.calls") == ["Assistant." + name for name in [primary, primary, secondary]]
        assert not page.locator(".auxiliary-backup input").is_checked()

    open_note("Hello", "public")
    edit()
    keyboard.press("Shift+Home")
    page.locator(".auxiliary-open").click()
    expect(page.get_by_label("翻译服务")).to_have_value("public")
    page.locator(".auxiliary-submit button").click()
    expect(page.locator(".auxiliary-result")).to_contain_text("公开译文")
    assert page.evaluate("window.publicArgs") == ["demo", "en", "zh-CN", "Hello"]
    page.get_by_label("待处理文本").fill("中" * 167)
    expect(page.locator(".auxiliary-submit button")).to_be_disabled()
    page.get_by_label("待处理文本").fill("Hello & ?#+")
    link = page.locator(".auxiliary-web a")
    assert link.evaluate("a => new URL(a.href).searchParams.get('text')") == "Hello & ?#+"
    page.context.route("https://translate.google.com/**", lambda route: route.fulfill(body="test"))
    with page.expect_popup() as popup:
        link.click()
    popup.value.close()
    page.get_by_label("粘贴译文").fill("译文")
    assert page.evaluate("window.calls") == ["Assistant.TranslatePublic"]
    page.goto(f"{url}?workspace#search")
    query = page.locator(".search-field input")
    query.fill("kubernetes")
    expect(page.get_by_role("option")).to_have_count(5)
    for label, kind in [("终端", "terminal"), ("工作组", "group"), ("高亮与批注", "mark"), ("PDF", "pdf")]:
        page.get_by_role("button", name=label, exact=True).click()
        expect(page.get_by_role("option")).to_have_count(1)
        keyboard.press("Enter")
        assert page.evaluate("window.hit.kind") == kind
    assert page.evaluate("window.hit.page") == 2
    query.fill("quasar")
    expect(page.get_by_role("option")).to_contain_text("closed.pdf")
    keyboard.press("Enter")
    assert page.evaluate("window.hit.page") == 9
    query.fill("no match")
    expect(page.get_by_role("option")).to_have_count(0)
    # 点击前不发送。公开服务第二段限流时，手动重试只补齐缺失的部分。
    page.goto(f"{url}?reader#pages")
    def click(label):
        page.get_by_role("button", name=label, exact=True).click()
    page.get_by_label("翻译服务").select_option("public")
    expect(page.get_by_role("status")).to_contain_text("2 次请求")
    assert page.evaluate("window.calls") is None
    page.evaluate("window.failAt = 2")
    click("翻译本页")
    expect(page.get_by_role("alert")).to_contain_text("429")
    click("重试")
    expect(page.get_by_role("status")).to_have_text("本页已翻译")
    assert page.evaluate("parts.length === 3 && parts[1] === parts[2] && parts[0] !== parts[1]")
    # 缓存按服务、语言和页码区分。跳过快速翻过的页和无文本页，后台卡片暂停。
    page.get_by_label("翻译服务").select_option("model")
    click("连续翻译")
    expect(page.locator(".page-result")).to_have_text("Page 1")
    click("P2")
    click("P3")
    expect(page.locator(".pdf-translation")).to_contain_text("没有可提取")
    click("focus")
    click("P2")
    expect(page.get_by_role("status")).to_contain_text("已暂停")
    page.wait_for_timeout(850)
    assert page.evaluate("parts.length") == 4
    click("focus")
    expect(page.locator(".page-result")).to_have_text("Page 2")
    click("P1")
    expect(page.locator(".page-result")).to_have_text("Page 1")
    assert page.evaluate("parts.length") == 5
    page.get_by_label("目标语言").select_option("ja")
    expect(page.locator(".page-result")).to_have_count(0)
    page.wait_for_timeout(850)
    assert page.evaluate("parts.length") == 5
    # 旧页迟到的响应不能覆盖新页。关闭后不继续排队。
    page.evaluate("window.delay = true")
    click("连续翻译")
    page.wait_for_function("!!window.finish")
    click("P4")
    page.evaluate("window.delay = false; window.finish()")
    expect(page.locator(".page-result")).to_have_text("Page 4")
    click("P2")
    click("关闭翻译")
    page.wait_for_timeout(850)
    assert page.evaluate("parts.length") == 7
    # 文件是唯一布局来源。重复打开或者再次拉取时，无需选择或合并同名工作组。
    page.goto(f"{url}?group#merge")
    for action in ["open", "reload", "pull"]:
        if action == "reload":
            page.reload()
        elif action == "pull":
            page.evaluate("walk.togglePin('b.md')")
            click("拉取并刷新")
        page.wait_for_function("window.walk?.group.id==='vault' && walk.active==='c.md'")
        assert page.evaluate("walk.items.map(c => c.path)") == ["b.md","c.md"]
        assert page.evaluate("!window.issue && !window.savedFile")
        expect(page.get_by_role("button",name="合并同名工作组")).to_have_count(0)
        expect(page.get_by_role("button",name="导入布局")).to_have_count(0)
    click("写入知识库")
    page.wait_for_function("!!window.savedFile")
    assert page.evaluate("JSON.parse(savedFile.content).groups.map(g => g.id)") == ["vault"]
    page.evaluate("walk.close('c.md')")
    page.wait_for_function("JSON.parse(savedFile.content).groups[0].items.length === 1")
    click("拉取并刷新")
    page.wait_for_function("walk.active === 'b.md'")
    assert page.evaluate("walk.items.map(c => c.path)") == ["b.md"]
    # Keep Herdr's snapshot identical. The first failed connection must schedule its own retry.
    page.goto(f"{url}?session#retry")
    expect(page.locator("#terminal")).to_have_text("ready", timeout=6500)
    assert page.evaluate("window.connections") == ["devbox/t1", "devbox/t1"]
    # Exercise xterm's real rendering, focus helpers and input across a reconnect.
    page.goto(f"{url}?terminal#screen")
    # A passing background terminal should not open a stream until the plane stops.
    assert page.locator(".walk-plane").evaluate("""async plane => {
        plane.toggleAttribute('data-camera-moving', true)
        for (let i=0; i<10; i++) {
          plane.style.transform = 'translateX(' + i*10 + 'px)'
          await new Promise(requestAnimationFrame)
        }
        const deferred = !plane.querySelector('.herdr-grid[data-mounted]') && !window.sent
        plane.removeAttribute('data-camera-moving')
        return deferred
    }""")
    rows = page.locator(".xterm-rows")
    expect(rows).to_contain_text("ready-1")
    expect(page.locator(".xterm-screen")).to_be_visible()
    expect(page.locator(".xterm-helper-textarea")).to_have_css("opacity", "0")
    assert page.evaluate("window.focusTerminal()")
    keyboard.press("a")
    page.wait_for_function("window.typed === 'a'")
    page.get_by_text("Reconnect").click()
    expect(rows).to_contain_text("ready-2")
    assert page.evaluate("window.closedGeneration === 1 && window.focusById('test')")
    keyboard.press("b")
    page.wait_for_function("window.typed === 'ab'")
    expect(page.locator(".herdr-grid[data-mounted]")).to_have_count(1)
    expect(page.locator(".xterm-helper-textarea")).to_have_count(1)
    # 平铺时笔记和终端都能锁定宽度。收起、关闭、恢复以及调整窗口尺寸都应触发补位。
    page.goto(f"{url}?layout#tiles")
    page.wait_for_function("window.terms?.visible.length === 1")
    page.evaluate("walk.open('a.md')")
    page.wait_for_function("walk.visible.length === 1")
    page.evaluate("walk.change('a.md', {x:0,y:0,w:350,h:400})")
    click("平铺卡片")
    page.wait_for_function("walk.visible[0].w === 350 && terms.visible[0].w > 400")
    def layout(label):
        click("自动平铺")
        page.get_by_role("menuitemradio", name=label, exact=True).click()
    layout("左右分栏")
    page.wait_for_function("walk.visible[0].h === terms.visible[0].h && walk.visible[0].w === 350")
    # 手动全屏期间先暂停自动平铺，还原后恢复分栏。
    page.evaluate("walk.toggleSize('a.md', 1200, 600)")
    page.wait_for_function("walk.visible[0].originalSize && walk.visible[0].w === 1200")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    assert page.evaluate("!!walk.visible[0].originalSize")
    page.evaluate("walk.toggleSize('a.md', 1200, 600)")
    page.wait_for_function("Math.abs(walk.visible[0].w - terms.visible[0].w) <= 1")
    page.evaluate("terms.minimize(terms.items[0].id)")
    page.wait_for_function("walk.visible[0].w === document.querySelector('.global-plot').clientWidth - 24")
    page.evaluate("terms.restore(terms.items[0].id)")
    page.wait_for_function("Math.abs(walk.visible[0].w - terms.visible[0].w) <= 1")
    page.evaluate("terms.move(terms.items[0].id, {x:0,y:0,w:330,h:400})")
    page.wait_for_function("terms.visible[0].w === 330 && walk.visible[0].w > 650")
    page.evaluate("walk.close('a.md')")
    page.wait_for_function("terms.visible[0].w === document.querySelector('.global-plot').clientWidth - 24")
    page.evaluate("walk.open('b.md')")
    page.wait_for_function("walk.visible.length === 1")
    page.evaluate("terms.attachToTabGroup(terms.items[0].id, 'tabs:b.md')")
    page.wait_for_function("walk.visible[0].w === document.querySelector('.global-plot').clientWidth - 24")
    page.evaluate("terms.detachFromTabGroup(terms.items[0].id)")
    page.wait_for_function("Math.abs(walk.visible[0].w - terms.visible[0].w) <= 1")
    layout("上下分栏")
    page.wait_for_function("walk.visible[0].y < terms.visible[0].y && walk.visible[0].w === terms.visible[0].w")
    layout("网格")
    page.wait_for_function("walk.visible[0].x < terms.visible[0].x")
    page.set_viewport_size({"width": 960, "height": 720})
    page.wait_for_function("walk.visible[0].w + terms.visible[0].w + 16 === document.querySelector('.global-plot').clientWidth - 24")
    layout("自由布局")
    before = page.evaluate("walk.visible[0].w")
    page.evaluate("terms.remove(terms.items[0].id)")
    page.wait_for_function("!terms.visible.length")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    assert page.evaluate("walk.visible[0].w") == before
    # 使用卡片的真实 iframe 接口，模拟书签、同页多处匹配、没有目录的 PDF。
    page.goto("http://reader.test/index.html#navigation")
    toolbar = page.locator(".pdf-controls")
    for name,hint in [("PDF 目录","章节目录"),("框选","框选后追加到笔记"),("摘录 1","摘录 1 · 查看引用此 PDF 的笔记")]:
        button = toolbar.get_by_role("button", name=name, exact=True)
        expect(button).to_have_attribute("title", hint)
        expect(button).to_have_text("")
        expect(button.locator("svg")).to_have_count(1)
    original = page.viewport_size
    frame = page.locator(".pdf-window iframe")
    assert page.locator(".pdf-primary").evaluate("e => parseFloat(getComputedStyle(e).paddingInline) >= 8")
    expect(page.locator(".pdf-window")).to_have_css("border-radius", "8px")
    expect(page.locator(".pdf-window")).not_to_have_css("box-shadow", "none")
    for theme, mat in [("dark", "rgb(20, 20, 19)"), ("light", "rgb(234, 234, 231)")]:
        page.evaluate("theme => document.documentElement.dataset.theme = theme", theme)
        expect(page.locator(".pdf-primary")).to_have_css("background-color", mat)
        page.wait_for_function("dark => window.pdfDark === dark", arg=theme == "dark")
    # The first page count reveals the toolbar without resizing the reader.
    assert frame.evaluate("el => el.contentWindow.initialHeight > 0 && el.contentWindow.innerHeight === el.contentWindow.initialHeight")
    # Recheck search membership, but only re-read changed Markdown.
    assert page.evaluate("[greps,batches]") == [1,1]
    page.evaluate("changeNote('unrelated.md')")
    page.wait_for_function("greps === 2")
    page.evaluate("changeNote('demo.md')")
    page.wait_for_function("greps === 3 && batches >= 2")
    assert page.evaluate("batches") == 2
    # A trackpad gesture crosses pages 2 and 3 repeatedly. Resolve the
    # final page's links only once and clear them on an immediate flush.
    page.evaluate("scrollPdf(2,3,2,3)")
    expect(page.get_by_label("PDF 页码")).to_have_value("3")
    page.wait_for_function("window.overlays?.length && overlays.at(-1)[0] === 'Rollout'")
    assert page.evaluate("overlays") == [["Rollout"]]
    page.evaluate("scrollPdf(2,1); dispatchEvent(new Event('wuwei:flush-reading'))")
    expect(page.get_by_label("PDF 页码")).to_have_value("1")
    page.wait_for_function("overlays.length === 2 && !overlays[1].length")
    assert page.evaluate("""JSON.parse(localStorage.getItem('wuwei.pdf.view.' + JSON.stringify(['demo','test','book.pdf']))).page""") == 1
    bubble = page.locator(".translation-bubble")
    translate = page.locator(".canvas-mark-tools .translate-selection")
    expect(toolbar.get_by_role("button", name="翻译", exact=True)).to_have_count(0)
    expect(translate).to_have_text("")
    expect(translate.locator("svg")).to_have_count(1)
    expect(translate).to_be_disabled()
    expect(toolbar.get_by_role("button", name="整页翻译")).to_have_count(0)
    click("更多 PDF 操作")
    click("整页翻译")
    expect(page.locator(".pdf-translation")).to_be_visible()
    expect(translate).to_be_disabled()
    page.evaluate("selectPdfText('Selected from the PDF')")
    frame.click(position={"x":120,"y":140})
    expect(page.locator(".mark-float")).to_be_visible()
    expect(page.get_by_role("button", name="翻译", exact=True)).to_have_count(1)
    assert page.evaluate("window.calls") is None
    translate.click()
    expect(page.locator(".pdf-translation")).to_have_count(0)
    expect(translate).to_have_attribute("aria-expanded", "true")
    expect(bubble.locator("select,textarea,.auxiliary-submit")).to_have_count(0)
    expect(page.locator("dialog[open]")).to_have_count(0)
    send = bubble.get_by_role("button", name="发送至 MyMemory")
    expect(send).to_have_accessible_description(re.compile("MyMemory 可能长期保存选文"))
    assert page.evaluate("window.calls") is None
    send.click()
    expect(bubble.locator(".auxiliary-result")).to_have_text("公开译文")
    assert page.evaluate("window.publicArgs") == ["demo","en","zh-CN","Selected from the PDF"]
    for width, height in [(1680,1400),(390,680)]:
        page.set_viewport_size({"width":width,"height":height})
        r = bubble.bounding_box()
        assert abs(r["x"] + r["width"]/2 - width/2) < 2 and r["height"] < 380, r
        assert 70 < height - r["y"] - r["height"] < 130, r
        assert bubble.evaluate("e => e.scrollWidth <= e.clientWidth")
        assert toolbar.evaluate("e => e.scrollWidth <= e.clientWidth")
    assert page.evaluate("window.calls") == ["Assistant.TranslatePublic"]
    expect(bubble.get_by_role("button",name="追加到笔记")).to_be_visible()
    frame.click(position={"x":12,"y":12})
    expect(bubble).to_have_count(0)
    page.evaluate("selectPdfText('')")
    expect(translate).to_be_disabled()
    page.evaluate("selectPdfText('Updated text')")
    for width, height in [(1680,1400),(390,680)]:
        page.set_viewport_size({"width":width,"height":height})
        expect(translate).to_be_in_viewport(ratio=1)
        translate.click(trial=True)
    translate.click()
    bubble.get_by_role("button",name="对照阅读").click()
    expect(page.locator(".translation-pair")).to_contain_text("Updated text")
    assert page.evaluate("window.calls") == ["Assistant.TranslatePublic"] * 2
    keyboard.press("Escape")
    expect(bubble).to_have_count(0)
    # Only retry the unfinished segment. Closing a pending translation stops the next request.
    page.evaluate("window.failAt = 4; selectPdfText('A'.repeat(500) + 'B')")
    translate.click()
    expect(bubble.get_by_role("alert")).to_contain_text("429")
    click("重试")
    expect(bubble.locator(".auxiliary-result")).to_contain_text("公开译文")
    assert page.evaluate("window.parts.slice(2)") == ["A"*500, "B", "B"]
    page.evaluate("window.delay=true; selectPdfText('C'.repeat(600))")
    keyboard.press("Escape")
    translate.click()
    page.wait_for_function("window.finish !== undefined")
    translate.click()
    expect(bubble).to_have_count(0)
    page.evaluate("window.delay=false; window.finish()")
    page.evaluate("selectPdfText('')")
    expect(translate).to_be_disabled()
    click("更多 PDF 操作")
    click("整页翻译")
    expect(page.locator(".pdf-translation")).to_be_visible()
    click("关闭翻译")
    assert page.evaluate("window.parts.slice(5)") == ["C"*500]
    # 开关导航和切换子面板时，宽窄两种布局都不能改变阅读器的视口。
    for width in [450, 1240]:
        page.set_viewport_size({"width":width, "height":800})
        assert toolbar.evaluate("e => e.scrollWidth === e.clientWidth")
        before = frame.bounding_box()
        for panel in ["PDF 目录","缩略图","书签","章节汇总","正文搜索"]:
            click(panel)
            expect(page.locator(".pdf-nav")).to_be_visible()
            assert frame.bounding_box() == before, (width,panel)
        page.locator(".pdf-nav").get_by_role("button", name="关闭", exact=True).click()
        assert frame.bounding_box() == before
        click("摘录 1")
        panel = page.locator(".pdf-references")
        expect(panel).to_be_visible()
        assert frame.bounding_box() == before
        click("仅本页")
        expect(panel).to_contain_text("没有找到匹配的结果")
        click("全部")
        field = panel.get_by_role("searchbox")
        for term, count in [("missing",0), ("Demo.md",1), ("rollOUT",1)]:
            field.fill(term)
            expect(panel.locator(".pdf-reference-row")).to_have_count(count)
        expect(panel.locator("mark")).to_have_text("Rollout")
        if width == 450:
            click("回到原文")
            page.wait_for_function("window.previewed?.[0] === 3 && previewed[2] === 'Rollout'")
        else:
            field.press("Enter")
            page.wait_for_function("window.linked?.line === 1 && linked.path === 'demo.md'")
        expect(panel).to_have_count(0)
        assert frame.bounding_box() == before
    page.set_viewport_size(original)
    click("PDF 目录")
    page.get_by_role("searchbox").fill("1.2")
    expect(page.locator(".pdf-heading-link")).to_have_count(2)
    page.locator(".pdf-heading-link").last.click()
    page.wait_for_function("window.target?.[0] === 3 && target[1] === 120")
    page.get_by_role("searchbox").clear()
    expect(page.locator(".pdf-heading[aria-current]")).to_contain_text("1.2")
    # 同一页内的标题、批注和手动书签都用页内坐标，历史回退后能再次前进。
    for name, n in [("PDF 后退","1"), ("PDF 前进","3")]:
        click(name)
        expect(page.get_by_label("PDF 页码")).to_have_value(n)
    click("书签")
    click("添加当前位置")
    page.get_by_label("书签名称").fill("部署策略")
    page.get_by_label("书签分组").fill("复习")
    click("保存")
    click("缩略图")
    expect(page.locator("canvas[data-page='1'][data-drawn]")).to_have_count(1)
    click("第 1 页")
    click("书签")
    expect(page.locator(".pdf-group-name")).to_have_text("复习")
    page.get_by_text("部署策略").click()
    page.wait_for_function("String(window.target) === '3,120'")
    click("删除书签")
    click("章节汇总")
    expect(page.locator(".pdf-summary .pdf-group-name")).to_have_text("1.2 Deploy")
    page.get_by_text("观察部署").click()
    page.wait_for_function("String(window.target) === '3,125'")
    assert page.evaluate("askPdf({})").get("chapter") == "1.2 Deploy"
    assert page.evaluate("askPdf({navigate:true,page:2})").get("page") == 2
    keyboard.press("ControlOrMeta+f")
    query = page.get_by_role("searchbox", name="搜索正文")
    query.fill("rollout")
    expect(page.locator(".pdf-page-result")).to_have_count(2)
    for key, target in [("Enter",[2,1,8]),("Enter",[2,12,19]),("Enter",[3,2,9]),("Shift+Enter",[2,12,19])]:
        keyboard.press(key)
        page.wait_for_function("t => String(window.target) === String(t)", arg=target)
    keyboard.press("Escape")
    expect(page.locator(".pdf-nav")).to_have_count(0)
    page.wait_for_function("String(window.target) === '0,0,0'")
    # 图表没有文字层时也保留四个坐标，纯文本偏好不能丢掉区域引用。
    for label, quote in [("区域文字","区域文字"), ("","框选区域")]:
        page.evaluate("text => {window.regionText=text;window.appended=null}",label)
        click("框选")
        area = page.locator(".pdf-area").bounding_box()
        page.mouse.move(area["x"]+30,area["y"]+30)
        page.mouse.down()
        page.mouse.move(area["x"]+180,area["y"]+120)
        page.mouse.up()
        page.wait_for_function("!!window.appended")
        assert page.evaluate("source.quote") == quote
        assert page.evaluate("source.hint") == [10,30,160,120]
        assert page.evaluate("appended.includes('![](/Attachments/crop.png)')")
        assert page.evaluate("appended.startsWith('Original') && !appended.includes('data:image')")
        click("查看笔记")
        page.wait_for_function("linked.quote === source.quote && linked.line === source.line")
    # OCR is opt-in, even when a model is configured. Saving restores the page layer.
    click("更多 PDF 操作")
    click("识别当前页文字")
    expect(page.locator(".pdf-recognition img")).to_be_visible()
    assert page.evaluate("window.recognition") is None
    click("开始识别")
    expect(page.get_by_label("识别结果")).to_have_value("Scan")
    page.get_by_label("识别结果").fill("Corrected")
    click("保存文字层")
    page.wait_for_function("window.ocr?.[1]?.[0] === 'Corrected'")
    assert page.evaluate("window.recognition") == ["local"]
    click("移除本机文字层")
    page.wait_for_function("window.ocr[1].length === 0")
    keyboard.press("Escape")
    click("更多 PDF 操作")
    page.evaluate("window.visionModel = true")
    click("框选识别文字或公式")
    area = page.locator(".pdf-area").bounding_box()
    page.mouse.move(area["x"]+30,area["y"]+30)
    page.mouse.down()
    page.mouse.move(area["x"]+180,area["y"]+120)
    page.mouse.up()
    page.get_by_label("识别方式").select_option("formula")
    assert page.evaluate("window.recognition") == ["local"]
    click("发送图片并识别")
    expect(page.get_by_label("识别结果")).to_have_value("x^2")
    assert page.evaluate("window.recognition") == ["local","formula"]
    click("追加到笔记")
    page.wait_for_function("appended.includes('$$') && appended.includes('x^2')")
    assert page.evaluate("source.hint") == [10,30,160,120]
    page.evaluate("window.noOutline = true")
    click("PDF 目录")
    expect(page.locator(".pdf-nav")).to_contain_text("此 PDF 没有内置目录")
    page.locator(".pdf-nav-empty button").click()
    query.fill("unknown")
    expect(page.locator(".pdf-find-steps")).to_contain_text("没有找到匹配的结果")
    # 用户先在笔记中指定插入位置，然后连续两次在 PDF 中拖选。
    page.evaluate("window.name='First paragraph\\n\\nNext paragraph'")
    page.set_viewport_size({"width":1660,"height":800})
    page.goto("http://reader.test/index.html?collect#navigation")
    expect(page.get_by_label("PDF 页码")).to_be_visible()
    page.get_by_text("First paragraph",exact=True).click()
    expect(page.locator(".cm-editor")).to_be_visible()
    click("从 PDF 连续摘录到此处")
    expect(page.locator(".pdf-receiving")).to_be_visible()
    expect(page.locator(".inline-block + .excerpt-anchor + .inline-block")).to_have_text("Next paragraph")
    rect = page.locator(".pdf-window iframe").bounding_box()
    def collect(text):
        page.evaluate("q=>window.picked=q",text)
        page.mouse.move(rect["x"]+40,rect["y"]+80)
        page.mouse.down()
        page.mouse.move(rect["x"]+180,rect["y"]+80,steps=4)
        page.mouse.up()
        page.wait_for_function("q=>getText().includes('> '+q)",arg=text)
    for text in ["Alpha","Beta"]:
        collect(text)
    collected = page.evaluate("getText()")
    assert collected.index("First paragraph") < collected.index("> Alpha") < collected.index("> Beta") < collected.index("Next paragraph")
    assert collected.count("#page=2&xy=") == 2
    expect(page.locator(".excerpt-anchor + .inline-block")).to_have_text("Next paragraph")
    # 重复摘录默认跳过。主动追加的副本可单独撤销，不能动原文和插入点。
    for action in ["定位已有摘录","仍然追加"]:
        collect("Alpha")
        expect(page.locator(".excerpt-notice")).to_contain_text("已有这条摘录")
        assert page.evaluate("getText()") == collected
        click(action)
        if action == "仍然追加":
            assert page.evaluate("getText()").count("> Alpha") == 2
            click("查看笔记")
            page.wait_for_function("linked.line === 11 && linked.quote === 'Alpha'")
            click("撤销上次摘录")
        else:
            assert page.evaluate("window.opened") == "demo.md"
            assert page.evaluate("linked.line") == 3
        assert page.evaluate("getText()") == collected
    page.mouse.click(rect["x"]+20,rect["y"]+80)
    # 在 PDF 内逐条撤销，然后从原插入点继续。移动标线后不再撤销前一个位置的摘录。
    keyboard.press("ControlOrMeta+z")
    page.wait_for_function("!getText().includes('> Beta')")
    assert "> Alpha" in page.evaluate("getText()")
    collect("Beta")
    click("撤销")
    click("撤销上次摘录")
    assert page.evaluate("getText()") == "First paragraph\n\nNext paragraph"
    for text in ["Alpha","Beta"]:
        collect(text)
    assert page.evaluate("getText()") == collected
    page.get_by_text("Next paragraph",exact=True).click()
    click("移动摘录位置")
    expect(page.get_by_role("button",name="撤销上次摘录")).to_have_count(0)
    collect("Gamma")
    assert page.evaluate("getText()").startswith(collected + "\n\n> Gamma")
    click("撤销")
    # 将键盘焦点交还给 PDF。
    page.mouse.click(rect["x"]+20,rect["y"]+80)
    keyboard.press("Escape")
    expect(page.locator(".pdf-receiving")).to_have_count(0)
    expect(page.locator(".excerpt-anchor")).to_have_count(0)
    for remaining in ["book.pdf", "demo.md"]:
        click("从 PDF 连续摘录到此处")
        expect(page.locator(".pdf-receiving")).to_be_visible()
        page.evaluate("path => showCards([path])", remaining)
        expect(page.locator(".pdf-receiving")).to_have_count(0)
        page.evaluate("showCards(['demo.md','book.pdf'])")
        expect(page.locator(".excerpt-receive")).to_have_attribute("aria-pressed", "false")
    assert page.evaluate("getText()") == collected
    click("从 PDF 连续摘录到此处")
    page.get_by_text("Next paragraph", exact=True).click()
    keyboard.press("End")
    keyboard.type("!")
    page.wait_for_function("getText().endsWith('!')")
    page.mouse.move(rect["x"]+40,rect["y"]+80)
    page.mouse.down()
    page.mouse.move(rect["x"]+180,rect["y"]+80,steps=4)
    page.mouse.up()
    expect(page.locator(".pdf-receiving")).to_have_count(0)
    assert "连续摘录已停止" in page.evaluate("window.issue")
    assert page.evaluate("getText()") == collected + "!"
    # 撤销前正文已变，不能按旧位置删除，也不能用整篇旧内容覆盖手动修改。
    page.evaluate("window.issue = ''")
    click("从 PDF 连续摘录到此处")
    collect("Delta")
    page.get_by_text("First paragraph", exact=True).click()
    keyboard.press("End")
    keyboard.type("?")
    page.wait_for_function("getText().startsWith('First paragraph?')")
    edited = page.evaluate("getText()")
    click("撤销上次摘录")
    expect(page.locator(".pdf-receiving")).to_have_count(0)
    assert "连续摘录已停止" in page.evaluate("window.issue")
    assert page.evaluate("getText()") == edited
    # Note text and its relations share one reading column, even on a large canvas.
    page.evaluate("t => window.name = t", "A paragraph.\n\nAnother paragraph.")
    page.goto("http://reader.test/index.html?note#reading")
    reading = page.locator(".live-reading")
    expect(reading).to_have_css("width", "720px")
    expect(reading.locator(".reading")).to_have_css("font-size", "14.5px")
    expect(reading.locator(".reading")).to_have_css("line-height", "25.375px")
    expect(page.locator(".card-body-scroll:visible")).to_have_css("padding-left", "64px")
    expect(page.locator(".card-body-scroll:visible")).to_have_css("padding-right", "64px")
    expect(reading.locator(".reading ~ .edge-section .edge-title")).to_have_text("Another note")
    expect(page.locator(".canvas-mark-tools")).to_be_hidden()
    expect(page.locator(".canvas-zoom")).to_be_hidden()
    page.mouse.move(0, 0)
    expect(page.locator(".card-tabs")).to_have_css("opacity", "0")
    page.locator(".card-handle h2").hover()
    expect(page.locator(".card-tabs")).to_have_css("opacity", "1")
    # Translation follows the active selection, including code and editor selections.
    page.evaluate("t => window.name = t", "Paragraph\n\n```yaml\nqueue:\n  - default,high_priority\n```\n")
    page.goto("http://reader.test/index.html?canvas#selection")
    expect(translate).to_have_count(1)
    expect(translate).to_be_disabled()
    code = page.get_by_text("default,high_priority", exact=True)
    modes = page.get_by_role("group", name="正文模式")
    expect(modes).to_have_text("")
    for label in ("阅读", "编辑", "源码"):
        button = modes.get_by_role("button", name=label, exact=True)
        expect(button).to_have_attribute("title", label)
        expect(button.locator("svg")).to_be_visible()
    expect(modes.get_by_role("button", name="阅读")).to_have_attribute("aria-pressed", "true")
    paragraph = page.get_by_text("Paragraph", exact=True)
    paragraph.click()
    code.click()
    expect(page.locator(".inline-source, .block-handle, .inline-append")).to_have_count(0)
    paragraph.evaluate("el => window.getSelection().selectAllChildren(el)")
    paragraph.dispatch_event("pointerup", {"button": 0})
    expect(page.locator(".mark-float .excerpt-split")).to_be_visible()
    click("复制代码")
    assert page.evaluate("window.copied") == "queue:\n  - default,high_priority"
    expect(page.locator(".copy-code")).to_have_attribute("aria-label", "已复制")
    page.evaluate("window.copied = null")
    code.evaluate("el => window.getSelection().selectAllChildren(el)")
    code.dispatch_event("pointerup", {"button": 0})
    expect(page.locator(".mark-float .excerpt-split, .mark-tools")).to_have_count(0)
    keyboard.press("ControlOrMeta+Shift+c")
    assert page.evaluate("window.copied") == "queue:\n  - default,high_priority"
    assert page.evaluate("getSelection().toString()") == "default,high_priority"
    click("填入终端")
    assert page.evaluate("window.sharedCode") == "default,high_priority"
    expect(page.locator(".inline-source")).to_have_count(0)
    code.evaluate("el => window.getSelection().selectAllChildren(el)")
    click("编辑")
    code.click()
    expect(page.locator(".inline-source")).to_be_visible()
    click("阅读")
    expect(page.locator(".inline-source")).to_have_count(0)
    code.evaluate("el => window.getSelection().selectAllChildren(el)")
    expect(translate).to_be_enabled()
    expect(translate).to_be_in_viewport(ratio=1)
    assert page.evaluate("window.calls") is None
    translate.click()
    expect(bubble.locator(".auxiliary-result")).to_have_text("测试")
    expect(page.locator(".mark-tools")).not_to_be_visible()
    expect(bubble.locator("textarea,select")).to_have_count(0)
    assert page.evaluate("window.request") == ["translate", "zh-CN", "default,high_priority"]
    assert page.evaluate("window.calls") == ["Assistant.Run"]
    translate.click()
    expect(bubble).to_have_count(0)
    frame.click(position={"x":340,"y":100})
    expect(translate).to_be_disabled()
    page.evaluate("selectPdfText('From the left card')")
    expect(translate).to_have_count(1)
    translate.click()
    expect(bubble.locator(".auxiliary-result")).to_have_text("测试")
    assert page.evaluate("window.request") == ["translate", "zh-CN", "From the left card"]
    keyboard.press("Escape")
    click("编辑")
    page.locator(".inline-block").first.click(position={"x":16,"y":12})
    keyboard.press("End")
    keyboard.press("Shift+Home")
    translate.click()
    expect(bubble.locator(".auxiliary-result")).to_have_text("测试")
    assert page.evaluate("window.request") == ["translate", "zh-CN", "Paragraph"]
    keyboard.press("Escape")
    click("源码")
    page.locator(".card-source .cm-content").focus()
    keyboard.press("ControlOrMeta+Home")
    keyboard.press("Shift+End")
    translate.click()
    expect(bubble.locator(".auxiliary-result")).to_have_text("测试")
    assert page.evaluate("window.calls") == ["Assistant.Run"] * 4
    keyboard.press("Escape")
    expect(page.locator(".card-source .cm-content")).to_be_focused()
    # The gear leads to vault-specific defaults. No selection is resent on configuration changes.
    translate.click()
    expect(bubble.locator(".auxiliary-result")).to_be_visible()
    click("翻译设置")
    expect(bubble).to_have_count(0)
    settings = page.locator(".settings-pane")
    settings.get_by_label("翻译服务").select_option("public")
    settings.get_by_label("原文语言").select_option("de")
    settings.get_by_label("目标语言").select_option("fr")
    assert page.evaluate("window.calls") == ["Assistant.Run"] * 5
    page.reload()
    code.evaluate("el => window.getSelection().selectAllChildren(el)")
    page.evaluate("window.fail='Assistant.TranslatePublic'")
    translate.click()
    expect(bubble.get_by_role("status")).to_contain_text("MyMemory 可能长期保存选文")
    assert page.evaluate("window.calls") is None
    click("发送至 MyMemory")
    expect(bubble.get_by_role("alert")).to_contain_text("429")
    assert page.evaluate("window.calls") == ["Assistant.TranslatePublic"]
    page.evaluate("window.fail=null")
    click("重试")
    expect(bubble.locator(".auxiliary-result")).to_have_text("公开译文")
    assert page.evaluate("window.publicArgs") == ["selection","de","fr","default,high_priority"]
    assert page.evaluate("window.calls") == ["Assistant.TranslatePublic"] * 2
    # Drag a note over the PDF, merge on release, then drag its tab back out.
    keyboard.press("Escape")
    title = page.locator('[data-note-path="demo.md"] .card-handle h2')
    pdf = page.locator('[data-note-path="book.pdf"]')
    wire = page.locator(".walk-edge")
    original = wire.get_attribute("d")
    assert original
    start, target = title.bounding_box(), pdf.bounding_box()
    title.hover()
    page.mouse.down()
    page.mouse.move(target["x"] + 40, target["y"] + 100, steps=5)
    expect(pdf).to_have_attribute("data-tab-drop-target", "true")
    expect(wire).not_to_have_attribute("d", original)
    page.mouse.up()
    tabs = page.locator('.card-tab-strip [role="tab"]')
    expect(tabs).to_have_count(2)
    expect(wire).to_have_count(0)
    tabs.filter(has_text="Reading").hover()
    page.mouse.down()
    page.mouse.move(start["x"], start["y"], steps=5)
    expect(page.locator(".tab-drag-ghost")).to_be_visible()
    page.mouse.up()
    expect(page.locator(".walk-card:visible")).to_have_count(2)
    expect(page.locator('.walk-edge[d^="M "]')).to_have_count(1)
    expect(page.locator(".tab-drag-ghost, [data-tab-drop-target], [data-dragging]")).to_have_count(0)
    # On a reading card, the hand tool must still pan on drag, but wheel
    # gestures belong to the note even at either end of its scroll range.
    page.goto(f"{url}?canvas#scroll")
    note = page.locator(".card-body-scroll:visible")
    note.wait_for()
    zoom = page.locator(".zoom-value")
    initial = zoom.inner_text()
    expect(zoom).to_be_hidden()
    page.locator(".canvas-more").click()
    click("平移画布")
    note.hover()
    page.mouse.wheel(0, 180)
    page.wait_for_function("document.querySelector('.card-body-scroll').scrollTop > 0")
    note.evaluate("e => e.scrollTop = e.scrollHeight")
    page.mouse.wheel(0, 180)
    page.mouse.wheel(0, -120)
    page.wait_for_function("() => {const n=document.querySelector('.card-body-scroll'); return n.scrollTop < n.scrollHeight - n.clientHeight - 1}")
    expect(zoom).to_have_text(initial)
    rect = note.bounding_box()
    page.mouse.down()
    page.mouse.move(rect["x"] + rect["width"]/2 + 60, rect["y"] + rect["height"]/2, steps=5)
    page.wait_for_function("document.querySelector('.walk-plane').hasAttribute('data-camera-moving')")
    page.mouse.up()
    page.wait_for_function("x => document.querySelector('.card-body-scroll').getBoundingClientRect().x > x + 40", arg=rect["x"])
    page.wait_for_function("!document.querySelector('.global-gl').style.transform && !document.querySelector('.walk-plane').hasAttribute('data-camera-moving')")
    click("选择节点")
    page.mouse.move(80, 210)
    # Horizontal trackpad panning must settle even without a pointerup.
    left = note.bounding_box()["x"]
    page.mouse.wheel(60, 0)
    page.wait_for_function("x => document.querySelector('.card-body-scroll').getBoundingClientRect().x < x - 40", arg=left)
    page.wait_for_function("!document.querySelector('.global-gl').style.transform && !document.querySelector('.walk-plane').hasAttribute('data-camera-moving')")
    expect(zoom).to_have_text(initial)
    page.mouse.wheel(0, 180)
    expect(zoom).not_to_have_text(initial)
    # A wheel transaction may still be addressed to the stage when the
    # cursor is over the note. Stop the zoom animation and scroll once.
    frozen = note.evaluate("""el => {
        el.scrollTop = 0
        const {x,y}=el.getBoundingClientRect()
        document.querySelector('.global-stage').dispatchEvent(new WheelEvent('wheel',
          {bubbles:true,cancelable:true,clientX:x+40,clientY:y+40,deltaY:80}))
        return document.querySelector('.zoom-value').textContent
    }""")
    assert note.evaluate("el => el.scrollTop") == 80
    page.wait_for_function("!document.querySelector('.walk-plane').hasAttribute('data-camera-moving')")
    expect(zoom).to_have_text(frozen)
    # A modifier is an explicit zoom request even when over the note.
    note.evaluate("""el => {
        const {x,y}=el.getBoundingClientRect()
        for (let i=0;i<5;i++) el.dispatchEvent(new WheelEvent('wheel',
          {bubbles:true,cancelable:true,clientX:x+40,clientY:y+40,ctrlKey:true,deltaY:210}))
    }""")
    page.wait_for_function("document.querySelector('.global-plot').dataset.overview === 'true'")
    note.evaluate("el => el.scrollTop = 0")
    page.locator(".open-sheet").hover()
    page.mouse.wheel(0, 100)
    page.wait_for_function("document.querySelector('.card-body-scroll').scrollTop > 0")
    check_mobile_companion(page)
    page.evaluate("localStorage.removeItem('wuwei.lastSessionMachine.v1')")
    check_kanban_assistant(page)
    check_kanban_tracking_filter(page)
    check_kanban_review(page)
    check_kanban_multi_review(page)
    check_personal_briefing(page)
    check_briefing_permissions(page)
    check_projects(page)
    check_kanban_assignment(page)
    check_kanban(page)
    check_compact_kanban(page)
    check_kanban_batch(page)
    check_personal(page)
    check_agent_feedback(page)
    check_kanban_tracking_after_close(page)
    check_shell(page)
    check_workspace_navigation(page)
    check_web_layout(page)
    check_task_workspace(page)
    check_agent_flow(page)
    assert not errors, errors


with TemporaryDirectory() as folder, sync_playwright() as playwright:
    output = Path(folder)
    build = """import {build} from 'esbuild'
    await build({entryPoints:['tests/browser/entry.jsx'], loader:{'.woff2':'dataurl'}, bundle:true, jsx:'automatic',
                 minify:true, outfile:process.argv[1]})"""
    subprocess.run(["node", "--input-type=module", "-e", build, str(output / "app.js")],
                   cwd=Path(__file__).resolve().parents[2], check=True)
    index = output / "index.html"
    frame = output / "assets/darkline/frame.html"
    frame.parent.mkdir(parents=True)
    frame.write_text("""<script>
      window.openPdf = async (_, initial, report, selection, edit, area) => {
        let pos=0
        const stack=[[initial,0]]
        const show = (page,top=0) => report(page,3,1,false,page,page,true,0,top,pos>0,pos<stack.length-1)
        window.initialHeight = innerHeight
        show(initial)
        parent.overlays = []
        parent.scrollPdf = (...pages) => pages.forEach(p => {
          window.dispatchEvent(new WheelEvent('wheel', {deltaY:120}))
          show(p)
        })
        parent.selectPdfText = text => {
          parent.picked = text
          report(initial,3,1,!!text,initial,initial,true,0,0,false,false)
        }
        return {
          set_appearance:dark=>{parent.pdfDark=dark},
          outline:()=>parent.noOutline ? [] : [{title:'Chapter',depth:0,page:1},{title:'1.2 Deploy',depth:1,page:3,top:120}],
          jump:(page,top=0)=>{ parent.target=[page,top]; stack.splice(++pos,Infinity,[page,top-24]); show(...stack[pos]) },
          history:forward=>{ pos+=forward?1:-1; show(...stack[pos]) },
          page_text:()=>'', page_box:()=>new Float32Array([0,0,540,720]),
          set_ocr:(page,texts)=>{parent.ocr=[page,texts]},
          thumbnail:()=>new ImageData(60,90), crop:()=>new ImageData(100,50), section_text:()=> 'example',
          area:()=>area(new Float32Array([3,10,30,160,120]),parent.regionText),
          capture:action=>selection(parent.picked,new Float32Array([2,10,30,160,120]),action,'',''),
          clear_selection(){},
          find_page:(page,q)=>page>1 && q==='rollout' ? {ranges:page===2?[1,8,12,19]:[2,9],match:q} : undefined,
          show_match:(...args)=>{ parent.target=args; if(args[0]) show(args[0]) },
          preview_excerpt:(...args)=>{ if (args[0]) parent.previewed=args },
          set_links(texts){parent.overlays.push(texts)}, set_marks(){}, search_quote(){}
        }
      }
    </script>""",encoding="utf8")
    index.write_text('<meta charset="utf-8"><link rel="stylesheet" href="app.css">'
                     '<div id="app"></div><script src="app.js"></script>', encoding="utf8")
    browser = playwright.chromium.launch()
    def open_page(*, touch=False):
        page = browser.new_page(locale="zh-CN", has_touch=touch)
        page.route("http://reader.test/assets/agent-portraits.webp",
               lambda route: route.fulfill(path=Path(__file__).resolve().parents[2] / "art/agent-portraits.webp", content_type="image/webp"))
        page.route("http://reader.test/assets/wuwei.svg",
               lambda route: route.fulfill(path=Path(__file__).resolve().parents[2] / "wuwei.svg", content_type="image/svg+xml"))
        # The card fetches the runtime before the simulated iframe opens the document.
        page.route("http://reader.test/assets/darkline/reader_bg.wasm",
                   lambda route: route.fulfill(body=b"\x00asm\x01\x00\x00\x00", content_type="application/wasm"))
        page.route("http://reader.test/assets/darkline/{standard-fonts.bin,cmaps.brotli}", lambda route: route.fulfill(body=b""))
        page.route("http://reader.test/personal*", lambda route: route.fulfill(path=index, content_type="text/html"))
        for file, mime in [(index,"text/html"), (frame,"text/html"), (output / "app.css","text/css"), (output / "app.js","text/javascript")]:
            page.route("http://reader.test/" + file.relative_to(output).as_posix() + ("*" if file == index else ""),
                       lambda route, request, f=file, m=mime: route.fulfill(path=f, content_type=m))
        return page

    page = open_page()
    check(page, index.as_uri())
    notes_page = open_page(touch=True)
    check_notes_workbench(notes_page)
    notes_page.close()
    touch = open_page(touch=True)
    touch.goto("http://reader.test/index.html?kanban&projects&briefing&shell#personal")
    touch.get_by_role("button", name="项目与任务", exact=True).tap()
    expect(touch.locator(".project-row .row-actions").first).to_have_css("opacity", "1")
    touch.locator("[data-nav=agents]").tap()
    expect(touch.locator(".nav-coordinator .al-open")).to_have_count(20)
    touch.locator(".nav-coordinator .al-open").nth(1).tap()
    expect(touch.locator(".si-name strong")).to_contain_text("验证安装包")
    check_mobile_approval_details(touch)
    phone_workspace = open_page(touch=True)
    check_phone_workspace(phone_workspace)
    phone_workspace.close()
    check_session_pause(touch)
    # The same session is restored on reload, including its open dialog and draft.
    approval_page = open_page(touch=True)
    check_session_pause(approval_page, permission=True)
    approval_page.close()
    check_mobile_approvals(touch)
    check_touch_terminal(touch)
    check_touch_images(open_page(touch=True))
    check_touch_handoff(open_page(touch=True))
    browser.close()
    print("Browser checks passed")
