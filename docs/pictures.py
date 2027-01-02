"""Takes the README's pictures of Dojo, from the made-up server in tests/browser/serve.py.

Run: python3 docs/pictures.py   (needs: pip install playwright flask requests cryptography waitress && playwright install chromium)"""
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

DOCS = Path(__file__).resolve().parent


def serve(what, port):
    p = subprocess.Popen([sys.executable, DOCS.parent / "tests/browser/serve.py", what, str(port)])
    while p.poll() is None:
        try:
            socket.create_connection(("127.0.0.1", port), 1).close()
            break
        except OSError:
            time.sleep(.2)
    return p


def settled(p):
    p.wait_for_function("() => !document.querySelector('.sk')")
    p.wait_for_timeout(1500)      # the posters


def dojo(b, name, size=None, at="home", phone=None):
    c = b.new_context(**(phone or {"viewport": {"width": size[0], "height": size[1]}, "device_scale_factor": 2}), locale="en-GB", timezone_id="Europe/Berlin")
    p = c.new_page()
    p.goto("http://127.0.0.1:5110/")
    p.fill("#u", "admin")
    p.fill("#p", "sample-password-1")
    p.click(".gate .btn")
    p.wait_for_selector(".status")
    if at != "home":
        p.goto(f"http://127.0.0.1:5110/#{at}")
        p.wait_for_function("() => document.querySelector('#ptitle').textContent !== 'Home'")
    p.mouse.move(0, 0)            # nothing lit up under it
    settled(p)
    p.screenshot(path=DOCS / name)
    c.close()


def setup(b):
    c = b.new_context(viewport={"width": 760, "height": 700}, device_scale_factor=2, locale="en-GB")
    p = c.new_page()
    p.goto("http://127.0.0.1:5111/")
    p.fill("#code", "123456")
    p.click(".gate .btn")
    p.fill("[name=admin_user]", "admin")
    p.fill("[name=admin_password]", "sample-password-1x")
    p.click("#next")
    p.select_option("[data-provider] select", label="Eweka")
    p.fill("[name=username]", "me")
    p.wait_for_timeout(400)
    p.screenshot(path=DOCS / "setup.png", full_page=True)
    c.close()


if __name__ == "__main__":
    running = [serve("dojo", 5110), serve("setup", 5111)]
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
            phone = {k: v for k, v in pw.devices["iPhone 13"].items() if k != "default_browser_type"}
            dojo(b, "dojo.png", (1080, 1085))
            dojo(b, "library.png", (1080, 860), "library")
            dojo(b, "title.png", (900, 930), "title/Emberfall")
            dojo(b, "home-phone.png", phone=phone)
            setup(b)
            b.close()
    finally:
        for p in running:
            p.terminate()
