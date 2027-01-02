"""Dojo with made-up apps and data, to look at or test: python3 tests/browser/serve.py [dojo|setup|report] [PORT]

dojo    set up and in use; sign in as admin / sample-password-1
setup   a new server, unlocked with the code 123456
report  the viewers' "Report a problem" page; sign in as guest / viewer-pass

Everything lives in a temporary folder and is gone when it stops."""
import os
import signal
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "dojo")]
import apps  # noqa: E402
import sample  # noqa: E402


def host(common):
    """Plays the host: takes each job Dojo asks for, and the settings it proposed."""
    while True:
        for f in sorted((common.JOBS / "queue").glob("2*")):
            done = common.JOBS / f.name
            done.mkdir()
            (done / "cmd").write_text(f.read_text())
            (done / "log").write_text("✓ done, on a server that doesn't exist\n")
            if common.PENDING.exists():
                env = {**common.env_parse(common.ENV_FILE), **common.env_parse(common.PENDING)}
                common.ENV_FILE.write_text("".join(f"{k}='{v}'\n" for k, v in env.items()))
                common.PENDING.unlink()
            (done / "status").write_text("ok")
            f.unlink()
        time.sleep(.1)


def dojo(folder, port, filled):
    for var in ("NINJARR_DIR", "DATA_DIR", "DOJO_DIR"):
        os.environ[var] = str(folder / var.lower())
        (folder / var.lower()).mkdir()
    import common
    import history
    common.APPS.update(apps.start())
    if filled:
        sample.fill(common.ROOT, common.DATA, history)
    else:
        sample.new(common.ROOT)
    import app
    import web
    threading.Thread(target=host, args=(common,), daemon=True).start()
    web.serve(app.app, port, 24)


def report(folder, port):
    for k in ("queue", "out", "page"):
        (folder / k).mkdir()
        os.environ[f"REPORTS_{k.upper()}"] = str(folder / k)
    os.environ["EMBY_URL"] = apps.start()["emby"]
    import report as page
    import web
    web.serve(page.app, port, 24)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())      # so the folder goes too
    what, port = (sys.argv[1:] + ["dojo", "5000"][len(sys.argv) - 1:])[:2]
    with tempfile.TemporaryDirectory(prefix="ninjarr-sample-") as d:
        print(f"{what}: http://127.0.0.1:{port}", flush=True)
        report(Path(d), int(port)) if what == "report" else dojo(Path(d), int(port), what == "dojo")
