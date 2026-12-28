"""Run with Python Playwright and Chromium, using the same styles as the viewer."""
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def check_controls(page):
    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    root = page.locator("main")
    expect(root).to_have_css("background-color", "rgb(255, 255, 255)")
    for attr, value in [("class", "dark"), ("data-theme", "dark")]:
        root.evaluate("(el, pair) => el.setAttribute(...pair)", [attr, value])
        expect(root).to_have_css("background-color", "rgb(23, 23, 23)")
        expect(button("Details")).to_have_css("color", "rgba(255, 255, 255, 0.88)")
        root.evaluate("(el, name) => el.removeAttribute(name)", attr)
    expect(button("Details")).to_have_css("border-radius", "7px")
    active = page.locator(".ui-badge:has([data-pulse])")
    expect(active).to_have_count(1)
    expect(active).to_have_text("Current")
    button("Details").click()
    expect(active).to_have_text("Agent")
    expect(active.locator("[data-pulse]")).to_have_css("animation-name", "ui-badge-breathe")
    button("Saving").press("Enter")
    expect(page.locator("output")).to_be_empty()

    field = page.get_by_role("textbox", name="Filter")
    field.fill("!")
    expect(field).to_have_attribute("aria-invalid", "true")
    expect(field).to_have_accessible_description("Invalid filter")
    field.press("Escape")
    expect(field).to_have_value("")
    expect(field).to_be_focused()

    view = page.get_by_role("radio", name="Messages")
    terminal = page.get_by_role("radio", name="Terminal")
    view.press("ArrowRight")
    expect(terminal).to_be_checked()
    expect(terminal).to_be_focused()
    page.wait_for_function("""() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect()
        const mark = box('.ui-seg-mark'), picked = box('[aria-checked=true]')
        return Math.abs(mark.x - picked.x) < 1 && Math.abs(mark.width - picked.width) < 1
    }""")
    terminal.press("Home")
    expect(view).to_be_checked()

    menu = button("Actions")
    menu.press("ArrowUp")
    last = page.get_by_role("menuitem", name="Open")
    first = page.get_by_role("menuitem", name="Save")
    expect(last).to_be_focused()
    last.press("ArrowDown")
    expect(first).to_be_focused()
    first.press("Escape")
    expect(menu).to_be_focused()
    menu.press("Enter")
    expect(first).to_be_focused()
    first.press("o")
    expect(last).to_be_focused()
    last.press("Enter")
    expect(page.locator("output")).to_have_text("opened")
    expect(menu).to_be_focused()
    menu.press("Space")
    expect(first).to_be_focused()
    first.press("Tab")
    expect(button("Rename")).to_be_focused()
    expect(menu).to_have_attribute("aria-expanded", "false")

    rename = button("Rename")
    rename.press("Enter")
    expect(page.get_by_role("dialog", name="Rename")).to_be_visible()
    title = page.get_by_role("textbox", name="Title")
    expect(title).to_be_focused()
    title.press("Escape")
    expect(rename).to_be_focused()
    rename.click()
    button("Apply").click()
    expect(rename).to_be_focused()
    rename.click()
    expect(title).to_be_focused()
    field.click()
    expect(rename).to_have_attribute("aria-expanded", "false")
    expect(field).to_be_focused()

    msg = page.get_by_role("textbox", name="Message")
    msg.fill("First")
    msg.press("Shift+Enter")
    msg.press_sequentially("Second")
    msg.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    expect(msg).to_have_value("First\nSecond")
    msg.press("Enter")
    expect(msg).to_have_value("")
    expect(page.locator("output")).to_have_text("First Second")

    handle = page.get_by_role("separator")
    expect(handle).to_be_visible()
    handle.press("ArrowRight")
    expect(handle).to_have_attribute("aria-valuenow", "37")
    box = handle.bounding_box()
    x = box["x"] + box["width"] / 2
    page.mouse.move(x, box["y"] + 10)
    page.mouse.down()
    page.mouse.move(x + 82, box["y"] + 10)
    page.mouse.up()
    expect(handle).to_have_attribute("aria-valuenow", "47")

    # Keep the viewport wide. Only the pane's container gets narrower.
    page.emulate_media(reduced_motion="reduce")
    root.evaluate("el => el.style.width = '290px'")
    expect(handle).to_have_attribute("aria-orientation", "horizontal")
    expect(handle).to_be_visible()
    handle.press("ArrowUp")
    expect(handle).to_have_attribute("aria-valuenow", "42")
    assert root.evaluate("el => el.scrollWidth <= el.clientWidth")
    expect(page.locator(".ui-seg-mark")).to_have_css("transition-duration", "0s")
    expect(active.locator("[data-pulse]")).to_have_css("animation-name", "none")


with TemporaryDirectory() as folder, sync_playwright() as playwright:
    output = Path(folder)
    subprocess.run(["node_modules/.bin/esbuild", "tests/browser/primitives.tsx", "--bundle", "--jsx=automatic",
                    f"--outfile={output / 'app.js'}"], cwd=Path(__file__).resolve().parents[2], check=True)
    index = output / "index.html"
    index.write_text('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="app.css">'
                     '<div id="app"></div><script src="app.js"></script>', encoding="utf8")
    browser = playwright.chromium.launch()
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(index.as_uri())
    check_controls(page)
    assert not errors, errors
    browser.close()
    print("Primitive checks passed")
