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
        if (window.fail === method) throw Error('HTTP 429')
        if (method === 'Assistant.TranslatePublic') { window.publicArgs = args; return '公开译文' }
        window.request = args.slice(2)
        return '测试'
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
