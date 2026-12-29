"""Run in viewer with Playwright and Chromium. Set SCREENSHOTS to save visual checks."""
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def check(page, url, width, theme, reduced):
    page.set_viewport_size({"width": 1000, "height": 800})
    page.emulate_media(reduced_motion="reduce" if reduced else "no-preference")
    page.goto(url)
    main = page.locator("main")
    main.evaluate("""(el, [width, theme]) => {
        el.style.width = width + 'px'
        if (theme === 'dark') document.documentElement.dataset.theme='dark'
        else document.documentElement.className=theme === 'class' ? 'dark' : ''
    }""", [width, theme])
    expect(page.locator(".console-toggle")).to_have_count(2)
    assert main.evaluate("el=>el.scrollWidth<=el.clientWidth")
    toggle = page.locator(".console-toggle").first
    expect(toggle).to_have_css("border-top-width", "0px")
    expect(toggle).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    expect(toggle.locator("svg, .call-dot, .console-token")).to_have_count(0)
    first, second = page.locator(".console-toggle").all()
    second_y = second.bounding_box()["y"]
    expect(first.locator(".console-duration")).to_have_css("font-variant-numeric", "tabular-nums")
    page.wait_for_function("document.querySelector('.console-duration').textContent.includes('s')")
    assert second.bounding_box()["y"] == second_y
    if reduced:
        for selector in [".console-tool-fold", ".trace-fold", ".decision-fold", ".usage-meter b"]:
            expect(page.locator(selector).first).to_have_css("transition-duration", "0s")
    if "SCREENSHOTS" in os.environ:
        main.screenshot(path=Path(os.environ["SCREENSHOTS"]) / f"workbench-{theme}-{width}.png")
    first.press("Enter")
    expect(first).to_have_attribute("aria-expanded", "true")
    page.get_by_text("Finish", exact=True).click()
    expect(first).to_have_attribute("aria-expanded", "false")
    expect(first.locator(".console-duration")).to_have_text("1.8s")
    expect(page.locator(".console-detail")).to_have_count(0)
    assert abs(second.bounding_box()["y"] - second_y) < 1
    second.press("Enter")
    expect(page.locator(".console-detail pre").first).to_contain_text("go test")
    retry = page.get_by_role("button", name="重试", exact=True)
    retry.click()
    feedback = page.locator(".console-detail [role=status]")
    expect(feedback).to_contain_text("发送失败")
    expect(retry).to_be_enabled()
    retry.click()
    expect(feedback).to_have_text("已发送")
    expect(retry).to_be_disabled()
    expect(page.locator("#retry")).to_contain_text("exec_command")
    expect(page.locator("#retry")).not_to_contain_text("go test")
    second.press("Escape")
    expect(second).to_be_focused()
    expect(second).to_have_attribute("aria-expanded", "false")
    decision = page.locator(".decision-row")
    decision.locator("summary").click()
    expect(decision.locator('[data-delta="+"]')).to_contain_text("Reviewed")
    decision.press("y")
    expect(decision).to_have_attribute("data-state", "resolved")
    expect(decision.locator("time")).to_be_visible()
    expect(decision.locator(".decision-fold")).to_have_css("grid-template-rows", "0px")
    expect(page.get_by_role("dialog")).to_have_count(0)
    spans = page.locator(".trace-line")
    root, branch = spans.all()
    assert branch.locator(".trace-track i").evaluate("el=>[el.style.left, el.style.width]") == ["25%", "50%"]
    tracks = page.locator(".trace-track").all()
    assert tracks[0].bounding_box()["x"] == tracks[1].bounding_box()["x"]
    assert tracks[0].bounding_box()["width"] == tracks[1].bounding_box()["width"]
    root.press("ArrowDown")
    expect(branch).to_be_focused()
    page.keyboard.press("ArrowLeft")
    expect(root).to_be_focused()
    root.press("ArrowLeft")
    expect(spans).to_have_count(1)
    root.press("ArrowRight")
    expect(spans).to_have_count(2)
    expect(page.get_by_role("meter")).to_have_attribute("aria-valuenow","42.5")
    expect(page.locator(".usage-meter [data-kind]")).to_have_count(4)
    expect(page.locator(".vault-problems li")).to_have_count(2)
    fix = page.get_by_role("button", name="修复 required_heading · docs/release.md:7")
    page.evaluate("document.body.dataset.revision='changed'")
    fix.click()
    expect(page.get_by_role("alert")).to_contain_text("文件已变化")
    assert not page.evaluate("document.body.dataset.saved")
    page.evaluate("delete document.body.dataset.revision")
    fix.click()
    expect(page.locator(".vault-problems p[role=status]")).to_contain_text("已修复")
    assert page.evaluate("JSON.parse(document.body.dataset.saved)") == {
        "path": "docs/release.md", "content": "# Release\n\n## Review\n"
    }
    page.get_by_role("searchbox").fill("test.md")
    expect(page.locator(".vault-problems li")).to_have_count(1)
    page.locator(".problem-anchor").click()
    assert page.url.endswith("#docs/test.md")


with TemporaryDirectory() as folder, sync_playwright() as playwright:
    output = Path(folder)
    subprocess.run(["node_modules/.bin/esbuild", "tests/browser/workbench.tsx", "--bundle", "--jsx=automatic", "--loader:.woff2=dataurl",
                    '--define:WUWEI_API_ORIGIN=""', "--minify", "--outfile=" + str(output / "app.js")], cwd=Path(__file__).resolve().parents[2], check=True)
    index = output / "index.html"
    index.write_text('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="app.css">'
                     '<div id="app"></div><script src="app.js"></script>', encoding="utf8")
    browser = playwright.chromium.launch()
    page = browser.new_page(locale="zh-CN")
    page.set_default_timeout(4000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    def respond(route):
        url = route.request.url
        if url.startswith("http://workbench.test/api/note?"):
            return route.fulfill(json={"path":"docs/release.md", "content":"# Release", "content_hash":"original"})
        if url.endswith("/api/canvas/lint"):
            body = route.request.post_data_json
            assert body["root"] == "fixture" and body["note"]["path"] == "docs/release.md"
            if body["note"].get("incremental"):
                assert body["note"]["content"] == "# Release\n\n## Review\n"
                return route.fulfill(json=[])
            return route.fulfill(json=[{
                "path":"docs/release.md", "line":7, "warning":False, "severity":"error",
                "code":"required_heading", "message":"Missing heading",
                "suggestions":[{"action":"add_heading", "value":"## Review"}],
            }])
        file = url.split("/")[-1]
        return route.fulfill(path=output / file) if file in ("app.js", "app.css", "index.html") else route.abort()

    page.route("http://workbench.test/**", respond)
    for theme, width, reduced in [("light", 850, False), ("dark", 320, True), ("dark", 850, False), ("light", 320, True), ("class", 460, True)]:
        check(page, "http://workbench.test/index.html", width, theme, reduced)
    assert not errors, errors
    browser.close()
    print("Workbench checks passed")
