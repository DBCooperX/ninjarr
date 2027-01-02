"""What Dojo and the report page have in common as web pages: the server they run on, the headers
every answer carries, the pages themselves, and the code, icons and fonts in static/."""
import hashlib
from pathlib import Path

from flask import Response, abort, request, send_file

HERE = Path(__file__).parent
STATIC = HERE / "static"
CODE = {f.name for kind in ("js", "css") for f in STATIC.glob(f"*.{kind}")}
# changes whenever a page or its code changes, so a browser fetches the new files and an open tab can tell it's out of date
BUILD = hashlib.sha1(b"".join(f.read_bytes() for f in (*sorted(HERE.glob("*.py")), *sorted(HERE.glob("templates/*.html")), *(STATIC / name for name in sorted(CODE))))).hexdigest()[:12]
FONTS = {"fonts/fonts.css", "fonts/inter-latin.woff2", "fonts/inter-latin-ext.woff2",
         "fonts/bricolage-latin.woff2", "fonts/bricolage-latin-ext.woff2"}
KINDS = {".webmanifest": "application/manifest+json", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2"}


def page(name):
    """A function that answers with templates/NAME. The browser always asks for it, so an update shows up on the next load."""
    text = (HERE / "templates" / name).read_text().replace("{{BUILD}}", BUILD)
    return lambda: Response(text, mimetype="text/html", headers={"Cache-Control": "no-cache"})


def static_answer(name, allowed):
    """One of the ALLOWED files or a font, nothing else from the folder."""
    if name not in allowed and name not in FONTS:
        abort(404)
    r = send_file(STATIC / name, mimetype=KINDS.get(Path(name).suffix))
    # css and js are asked for with ?v=<build>: a new build is a new address, so this one can be kept long
    r.headers["Cache-Control"] = "public, max-age=31536000, immutable" if request.args.get("v") else "public, max-age=86400"
    return r


def number(name, default):
    """A whole number from the address (?page=2). Anything else in there counts as DEFAULT."""
    try:
        return max(0, int(request.args.get(name, default)))
    except ValueError:
        return default


def headers(r):
    """No other site can show this page inside its own, and no browser guesses what a file is."""
    r.headers.setdefault("X-Frame-Options", "DENY")
    r.headers.setdefault("X-Content-Type-Options", "nosniff")
    r.headers.setdefault("Referrer-Policy", "same-origin")
    return r


def serve(app, port, threads):
    """Waitress: a fixed number of threads, so a flood of visits can't take the machine down. Each open Dojo
    page keeps one for its live updates. send_bytes=1: those go out at once instead of being collected;
    channel_request_lookahead=1: a closed page is noticed while its thread waits."""
    import waitress
    waitress.serve(app, host="0.0.0.0", port=port, threads=threads, send_bytes=1, channel_request_lookahead=1, ident=None,
                   # whether X-Forwarded-For is to be believed is checked per request (only from Caddy)
                   clear_untrusted_proxy_headers=False)
