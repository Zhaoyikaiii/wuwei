"""Browser regression tests. Install playwright and run python -m playwright install chromium."""
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect


def check(page, url):
    # The simulated model records only the explicit request, never calls a network service.
    page.add_init_script("""window.mygo = {callWith: async (method, args) => {
      if (method === 'Assistant.Settings') return {configured:location.hash !== '#public', model:'fixture', base_url:'local'}
      if (method === 'Assistant.Run' || method === 'Assistant.TranslatePublic') {
        (window.calls ??= []).push(method)
        if (location.hash === '#pages') {
          (window.parts ??= []).push(args.at(-1))
          if (window.failAt === window.parts.length) throw Error('HTTP 429')
          if (window.delay) return new Promise(resolve => { window.finish = () => resolve('stale') })
          return args.at(-1).slice(0,6)
        }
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
        for key, target in [("Control+z", initial), ("Control+y", added)]:
            for _ in range(32):
                keyboard.press(key)
                if page.evaluate("getText()") == target:
                    break
            content(target)
        keyboard.press("Control+s")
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
    keyboard.press("Control+z")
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
    expect(page.locator(".auxiliary-dialog textarea")).to_have_value("ABC")
    assert page.evaluate("window.request") is None
    page.locator(".auxiliary-submit button").click()
    page.get_by_role("button", name="替换选文").click()
    assert page.evaluate("window.request") == ["translate", "zh-CN", "ABC"]
    content("测试\n\nDEF")
    expect(page.locator(".cm-content")).to_be_focused()
    keyboard.press("Control+z")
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
            page.evaluate("walk.close('c.md')")
            click("拉取并刷新")
        page.wait_for_function("window.walk?.group.id==='vault' && walk.active==='c.md'")
        assert page.evaluate("walk.items.map(c => c.path)") == ["b.md","c.md"]
        assert page.evaluate("!window.issue && !window.savedFile")
        expect(page.get_by_role("button",name="合并同名工作组")).to_have_count(0)
        expect(page.get_by_role("button",name="导入布局")).to_have_count(0)
    click("写入知识库")
    page.wait_for_function("!!window.savedFile")
    assert page.evaluate("JSON.parse(savedFile.content).groups.map(g => g.id)") == ["vault"]
    # Keep Herdr's snapshot identical. The first failed connection must schedule its own retry.
    page.goto(f"{url}?session#retry")
    expect(page.locator("#terminal")).to_have_text("ready", timeout=6500)
    assert page.evaluate("window.connections") == ["ssh:1", "ssh:1"]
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
        click(label)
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
    assert not errors, errors


with TemporaryDirectory() as folder, sync_playwright() as playwright:
    output = Path(folder)
    build = """import {build} from 'esbuild'
    await build({entryPoints:['tests/browser/entry.jsx'], bundle:true, jsx:'automatic',
                 minify:true, outfile:process.argv[1]})"""
    subprocess.run(["node", "--input-type=module", "-e", build, str(output / "app.js")],
                   cwd=Path(__file__).resolve().parents[2], check=True)
    index = output / "index.html"
    index.write_text('<meta charset="utf-8"><link rel="stylesheet" href="app.css">'
                     '<div id="app"></div><script src="app.js"></script>', encoding="utf8")
    browser = playwright.chromium.launch()
    check(browser.new_page(locale="zh-CN"), index.as_uri())
    browser.close()
    print("Browser checks passed")
