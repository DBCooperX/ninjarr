"""What Dojo and the report page have in common as web pages: the server they run on, the headers
every answer carries, and the logo, icons and fonts in static/."""
from pathlib import Path

from flask import abort, request, send_file

STATIC = Path(__file__).parent / "static"
FONTS = {"fonts/fonts.css", "fonts/inter-latin.woff2", "fonts/inter-latin-ext.woff2",
         "fonts/bricolage-latin.woff2", "fonts/bricolage-latin-ext.woff2"}
KINDS = {".webmanifest": "application/manifest+json", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2"}


def static_answer(name, allowed):
    """One of the ALLOWED files or a font, nothing else from the folder."""
    if name not in allowed and name not in FONTS:
        abort(404)
    r = send_file(STATIC / name, mimetype=KINDS.get(Path(name).suffix))
    # Dojo's css and js are asked for with ?v=<build>, so a new Dojo is a new address and can be kept long
    r.headers["Cache-Control"] = "public, max-age=31536000, immutable" if request.args.get("v") else "public, max-age=86400"
    return r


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
