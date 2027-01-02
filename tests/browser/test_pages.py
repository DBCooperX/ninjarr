"""Dojo and the report page in a real browser, on a desktop and on a phone, with made-up apps and data
(serve.py). A page that throws an error fails its test, whatever else the test looks at.

Run: python3 -m pytest tests/browser   (needs: pip install playwright && playwright install chromium)"""
import os
import re
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

sync = pytest.importorskip("playwright.sync_api")
HERE = Path(__file__).resolve().parent
SHOTS = Path(os.environ["SHOTS"]) if os.environ.get("SHOTS") else None      # a picture of every page goes there
PAGES = ["home", "library", "watching", "server", "settings"]


@pytest.fixture(scope="session")
def browser():
    with sync.sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
        yield b, p.devices["iPhone 13"]
        b.close()


@pytest.fixture(scope="module")
def serve():
    """serve("dojo") starts that sample server once and gives its address."""
    running, where = [], {}

    def start(what):
        if what in where:
            return where[what]
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        running.append(subprocess.Popen([sys.executable, HERE / "serve.py", what, str(port)]))
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), 1).close()
                break
            except OSError:
                assert running[-1].poll() is None, f"serve.py {what} stopped"
                time.sleep(.2)
        where[what] = f"http://127.0.0.1:{port}/"
        return where[what]
    yield start
    for p in running:
        p.terminate()


@pytest.fixture(params=["desktop", "phone"])
def page(request, browser):
    b, phone = browser
    how = {"viewport": {"width": 1360, "height": 900}} if request.param == "desktop" else {k: v for k, v in phone.items() if k != "default_browser_type"}
    c = b.new_context(**how, locale="en-GB", timezone_id="Europe/Berlin")
    p, errors = c.new_page(), []
    p.set_default_timeout(10000)
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("request", lambda r: errors.append(f"asks {r.url}") if not r.url.startswith(("http://127.0.0.1", "data:", "blob:")) else None)
    p.kind = request.param
    yield p
    c.close()
    assert not errors


def shot(p, name):
    if SHOTS:
        SHOTS.mkdir(parents=True, exist_ok=True)
        p.screenshot(path=SHOTS / f"{p.kind}-{name}.png", full_page=True)


def settled(p):
    p.wait_for_function("() => !document.querySelector('.sk')")
    p.wait_for_timeout(150)


def sign_in(p, base):
    p.goto(base)
    p.fill("#u", "admin")
    p.fill("#p", "sample-password-1")
    p.click(".gate .btn")
    p.wait_for_selector(".status")
    settled(p)


def open_page(p, name):
    p.click(f".rail [data-p={name}]")
    settled(p)


def address(p):
    return p.evaluate("decodeURIComponent(location.hash)")


def nothing_sticks_out(p):
    assert p.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth") <= 0


def test_every_page_opens(page, serve):
    sign_in(page, serve("dojo"))
    for name in PAGES:
        open_page(page, name)
        assert address(page) == f"#{name}"
        assert not page.locator("[data-again]").count(), f"{name}: couldn't load"
        page.evaluate("document.querySelectorAll('#page details').forEach(d => d.open = true)")
        page.wait_for_timeout(200)
        nothing_sticks_out(page)
        shot(page, name)
        words = page.inner_text("#page")
        assert not re.search(r"\b(undefined|NaN|null|\[object)\b", words), f"{name}: {re.search(r'.{0,40}(undefined|NaN|null|object).{0,40}', words)[0]}"


def test_home_lists_what_needs_you(page, serve):
    sign_in(page, serve("dojo"))
    todo = page.inner_text(".todo")
    assert "Copper Valley S01E05" in todo and "Paper Kingdoms S01E06" in todo
    # replacing a copy deletes it, so it asks first
    page.locator('[data-qjob^="replace-file"]').first.click()
    assert "Copper Valley S01E05" in page.inner_text("#asktitle")
    page.click("#askdlg [value=no]")
    assert page.evaluate("fetch('/api/jobs').then(r => r.json()).then(j => j.length)") == 0


def test_titles_plays_and_people_have_addresses(page, serve):
    base = serve("dojo")
    sign_in(page, base)
    page.click(".todo a.src")
    settled(page)
    assert address(page).startswith("#title/") and "Home" in page.inner_text(".wback")
    shot(page, "title")
    page.go_back()
    settled(page)
    assert address(page) == "#home"
    page.goto(base + "#plays")
    settled(page)
    page.fill("#hq", "copper")
    page.wait_for_function("() => location.hash.includes('copper')")
    settled(page)
    page.reload()
    page.wait_for_selector(".hrow")
    assert page.input_value("#hq") == "copper"
    page.locator(".t-who a").first.click()
    settled(page)
    assert address(page).startswith("#person/")
    shot(page, "person")
    # by its English name, though Emby has it under the German one
    page.goto(base + "#title/Second%20Sunrise")
    page.wait_for_function("() => document.querySelector('#ptitle').textContent === 'Zweiter Sonnenaufgang'")
    page.goto(base + "#title/Nothing%20Here")
    page.wait_for_function("() => /don't know a title/.test(document.querySelector('#page').textContent)")


def test_find_a_title(page, serve):
    sign_in(page, serve("dojo"))
    page.click("#find")
    page.keyboard.type("sun")
    page.wait_for_selector("#findlist li")
    assert "Second Sunrise" in page.inner_text("#findlist")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    page.wait_for_selector(".hero")
    assert address(page).startswith("#title/")


def test_a_page_that_fails_says_so(page, serve):
    sign_in(page, serve("dojo"))
    page.route("**/api/watching?*", lambda r: r.abort())
    page.click(".rail [data-p=watching]")
    page.wait_for_selector("[data-again]")
    page.unroute("**/api/watching?*")
    page.click("[data-again]")
    page.wait_for_selector(".stats")


def test_saving_a_setting(page, serve):
    sign_in(page, serve("dojo"))
    open_page(page, "settings")
    page.evaluate("document.querySelectorAll('#sf details').forEach(d => d.open = true)")
    new = "9" if page.kind == "desktop" else "8"
    page.fill("[name=backup_keep]", new)
    page.click("#save")
    page.wait_for_selector("#toasts .toast")
    assert "Saved" in page.inner_text("#toasts")
    page.reload()
    page.wait_for_selector("#sf")
    assert page.input_value("[name=backup_keep]") == new


def test_setup_keeps_the_answers(page, serve):
    page.goto(serve("setup"))
    page.fill("#code", "123456")
    page.click(".gate .btn")
    step = lambda: page.inner_text(".steps [aria-current]")
    page.fill("[name=admin_user]", "chief")
    page.fill("[name=admin_password]", "schöner-password-12")
    page.click("#next")
    page.fill("[name=host]", "news.example.org")
    page.fill("[name=username]", "me")
    page.click("#next")
    assert "Usenet" in step()               # no password yet: it stays here and says why
    page.fill("[name=password]", "secret-usenet")
    page.click("#next")
    assert "Indexers" in step()
    nothing_sticks_out(page)
    shot(page, "setup")
    page.reload()
    page.wait_for_selector(".setupwrap")
    assert page.input_value("[name=admin_user]") == "chief" and page.input_value("[name=host]") == "news.example.org"
    assert page.input_value("[name=admin_password]") == "" and "secret" not in page.evaluate("JSON.stringify(sessionStorage)")


def test_a_viewer_reports_a_problem(page, serve):
    page.goto(serve("report"))
    page.fill("#u", "guest")
    page.fill("#p", "viewer-pass")
    page.click("#lf .btn")
    page.wait_for_selector("#pick:not(.hidden)")
    page.fill("#q", "low")
    page.locator("[data-item]", has_text="Low Tide").first.click()
    page.wait_for_selector("#items .back")
    page.locator("[data-item]").nth(1).click()
    page.wait_for_selector("#ask:not(.hidden)")
    page.go_back()
    page.wait_for_selector("#items .back")
    page.locator("[data-item]").nth(1).click()
    page.click("[data-kind=stops]")
    nothing_sticks_out(page)
    shot(page, "report")
    page.click("#send")
    page.wait_for_selector("#result:not(.hidden)")
