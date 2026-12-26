"""Live updates: open pages reload when something happens.

Sonarr, Radarr and Seerr call /hook/<app> on every event (ninjarr wires them with a token); playback comes
from the watch-history recorder, which looks every few seconds anyway (Emby only sends webhooks with
Premiere). Each open page listens on /api/events and reloads what it shows."""
import json
import queue
import threading

from flask import Blueprint, Response, abort, request

from common import STATE, _cache
from login import same
from notify import notify

bp = Blueprint("live", __name__)

_listeners, _live_lock = set(), threading.Lock()


def hook_token():
    """Made by bootstrap.sh when it wires the webhooks (lib/arr.sh); without one, no hook is accepted."""
    try:
        return (STATE / "hook-token").read_text().strip()
    except OSError:
        return ""


THREADS, MAX_LIVE = 48, 32     # what Dojo answers at the same time, and how many of those may be open pages' live updates


def publish(ev, library=False):
    # a start, stop or pause changes nothing Library shows: only app events reset its numbers
    if ev.get("src") != "play":
        for k in [k for k in list(_cache) if k.startswith("stack-") or (library and k == "library")]:
            _cache.pop(k, None)
    with _live_lock:
        for q in list(_listeners):
            try:
                q.put_nowait(ev)
            except queue.Full:
                pass


def episodes_label(b):
    eps = b.get("episodes") or []
    if not eps:
        return ""
    e = eps[0]
    first = f"S{e.get('seasonNumber', 0):02d}E{e.get('episodeNumber', 0):02d}"
    return f" {first}" + (f" (+{len(eps) - 1})" if len(eps) > 1 else "")


def describe_hook(src, b):
    """(message for a toast or None, whether the library changed) for one event."""
    kind = b.get("eventType") or ""
    if src in ("sonarr", "radarr"):
        title = ((b.get("series") or {}).get("title") or "?") + episodes_label(b) if src == "sonarr" \
            else (b.get("movie") or {}).get("title") or "?"
        if kind == "Grab":
            return f"Grabbed: {title}", False
        if kind == "Download":
            return (f"Upgraded: {title}" if b.get("isUpgrade") else f"Ready to watch: {title}"), True
        if kind in ("Health",):
            return f"{src.capitalize()}: {b.get('message') or 'a health warning'}", False
        if kind == "ManualInteractionRequired":
            return f"{src.capitalize()} needs a hand with {title}", False
        return None, kind in ("Rename", "ImportComplete", "SeriesAdd", "SeriesDelete", "EpisodeFileDelete", "MovieAdded",
                              "MovieDelete", "MovieFileDelete", "HealthRestored")
    if src == "seerr":
        t, subj = b.get("type") or "", b.get("subject") or "?"
        if t in ("MEDIA_PENDING", "MEDIA_AUTO_APPROVED", "MEDIA_AUTO_REQUESTED"):
            return f"Requested: {subj}", False
        if t == "MEDIA_FAILED":
            return f"Request failed: {subj}", False
        if t == "MEDIA_AVAILABLE":
            return f"Ready to watch: {subj}", True
    return None, False


@bp.post("/hook/<src>")
def hook(src):
    token = hook_token()
    if src not in ("sonarr", "radarr", "seerr") or not token or not same(request.args.get("t", ""), token):
        abort(403)
    b = request.get_json(silent=True) or {}
    if (b.get("eventType") or b.get("type")) not in ("Test", "TEST_NOTIFICATION"):
        msg, lib = describe_hook(src, b)
        publish({"src": src, "toast": msg}, library=lib)
        if src == "seerr" and b.get("type") == "MEDIA_AVAILABLE":
            who = (b.get("requestedBy") or "").strip()
            notify("ready", f"Ready to watch: {b.get('subject') or 'your request'}",
                   f"Requested by {who}" if who and "{{" not in who else "It's in Emby now.", "/#library", tag="ready")
    return "", 204


@bp.get("/api/events")
def api_events():
    q = queue.Queue(maxsize=50)
    with _live_lock:
        if len(_listeners) >= MAX_LIVE:      # each keeps a thread; a page without live updates looks again by itself
            return Response(status=204)
        _listeners.add(q)

    gone = request.environ.get("waitress.client_disconnected", lambda: False)

    def stream():
        quiet = 0
        try:
            yield "retry: 5000\n\n"
            while not gone():
                try:
                    ev = q.get(timeout=5)
                except queue.Empty:
                    quiet += 1
                    if quiet % 4 == 0:
                        yield ": still here\n\n"
                    continue
                yield f"data: {json.dumps(ev)}\n\n"
        finally:
            with _live_lock:
                _listeners.discard(q)
    r = Response(stream(), mimetype="text/event-stream")
    r.headers["Cache-Control"] = "no-cache"
    r.headers["X-Accel-Buffering"] = "no"
    return r
