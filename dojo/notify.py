"""Push notifications: who gets which, and the watchers that notice what's worth one. Each phone or browser
that turns them on picks its own topics; see push.py for how they travel."""
import threading
import time
from urllib.parse import urlsplit

from flask import Blueprint, jsonify, request

import push
import subtitles
import sysstats
from common import OWN, SERVICES, drive_state, env_read, host_status, list_backups, setup_mode
from health import cutcheck_entries, namefix_entries, shared_health, viewer_reports
from jobs import running_job
from versions import current_tags, git_head, news_for
from watching import live_snapshot

bp = Blueprint("notify", __name__)

PUSH = push.Store(OWN / "push.json")
_notifier = []      # set by start(); without it (doctor, tests) nothing is sent


def notify(topic, title, body="", url="/", tag=None):
    if _notifier:
        _notifier[0].notify(topic, title, body, url, tag)


@bp.get("/api/push")
def api_push():
    return jsonify(key=PUSH.public_key(), topics=push.TOPICS,
                   devices=[{k: d.get(k) for k in ("endpoint", "name", "topics", "added")} for d in PUSH.devices()])


@bp.post("/api/push/subscribe")
def api_push_subscribe():
    b = request.get_json(silent=True) or {}
    sub = b.get("subscription") or {}
    if not (str(sub.get("endpoint", "")).startswith("https://") and (sub.get("keys") or {}).get("p256dh")
            and sub["keys"].get("auth")):
        return jsonify(ok=False, message="That browser didn't hand over a push address."), 400
    dev = PUSH.upsert(sub, str(b.get("name") or "")[:60], b.get("topics") or push.TOPICS)
    return jsonify(ok=True, topics=dev["topics"])


@bp.post("/api/push/topics")
def api_push_topics():
    b = request.get_json(silent=True) or {}
    dev = next((d for d in PUSH.devices() if d["endpoint"] == b.get("endpoint")), None)
    if not dev:
        return jsonify(ok=False, message="This device isn't signed up any more. Turn notifications on again."), 404
    PUSH.upsert({"endpoint": dev["endpoint"], "keys": dev["keys"]}, dev.get("name"), b.get("topics") or [])
    return jsonify(ok=True)


@bp.post("/api/push/remove")
def api_push_remove():
    PUSH.remove((request.get_json(silent=True) or {}).get("endpoint"))
    return jsonify(ok=True)


@bp.post("/api/push/test")
def api_push_test():
    """Sent right away (not queued), so the page can say whether the push service took it."""
    ep = (request.get_json(silent=True) or {}).get("endpoint")
    with push._lock:
        d = PUSH.load()
        key = PUSH.key(d)
        dev = next((x for x in d["devices"] if x["endpoint"] == ep), None)
    if not dev:
        return jsonify(ok=False, message="This device isn't signed up any more. Turn notifications on again."), 404
    res = push.send_one(key, dev, {"title": "Dojo can reach you", "body": "This is how ninjarr's notifications look.",
                                   "url": "/#settings", "tag": "test"}, "high")
    if res == "gone":
        PUSH.remove(ep)
        return jsonify(ok=False, message="The browser's push service says this device unsubscribed. Turn notifications on again.")
    return jsonify(ok=res == "ok", message="Sent. It should pop up within a few seconds." if res == "ok"
                   else f"The push service refused it ({res})." if res.startswith("HTTP")
                   else f"Dojo couldn't reach this browser's push service ({urlsplit(ep).netloc}: {res}). Can this machine reach the internet?")


# who started watching: the recorder's samples, compared with the last half hour (so a short
# hiccup in Emby's session list doesn't announce the same play twice)
_plays_seen, _plays_primed = {}, []


def sample_playing():
    snap = live_snapshot(force=True)              # the recorder keeps the shared snapshot fresh
    ps = snap["playing"]
    try:
        subtitles.check(snap["sessions"], env_read())   # picture subtitles burned in → their text twin
    except Exception:  # never let it stop the recorder
        pass
    now = time.time()
    for p in ps:
        if _plays_primed and p["key"] not in _plays_seen:
            how = "live TV" if p.get("via") == "livetv" else ""
            where = p.get("device") or p.get("client") or ""
            notify("playing", f"{p.get('user') or 'Someone'} is watching {p.get('title') or p.get('grp') or 'something'}",
                   " · ".join(x for x in (where, how) if x), "/#home", tag=f"playing-{p.get('user') or ''}")
        _plays_seen[p["key"]] = now
    for k in [k for k, t in _plays_seen.items() if now - t > 1800]:
        del _plays_seen[k]
    if not _plays_primed:
        _plays_primed.append(True)
    return ps


def news_since(key, events):
    """The EVENTS (newest first, each with its time under "at") that came after the last look. The very first look only
    remembers where things stand, so turning notifications on doesn't announce last week."""
    last = PUSH.seen(key)
    newest = max((e["at"] for e in events), default=0)
    if last is None or newest > last:
        PUSH.mark(key, newest)
    return [] if last is None else [e for e in events if e["at"] > last]


class Broken:
    """Checks on Home that fail: announced once they failed two looks in a row, and again when all is well."""
    def __init__(self):
        self.before = set()

    def look(self, env):
        if running_job():           # an update or a re-apply restarts apps on purpose
            self.before = set()
            return
        fails = {c["label"]: c["detail"] for c in shared_health(env) if c["status"] == "fail"}
        told = set(PUSH.seen("broken", []))
        new, fixed = (set(fails) & self.before) - told, told - set(fails)
        if new:
            notify("broken", "Something's wrong" if len(new) == 1 else f"{len(new)} things are wrong",
                   "; ".join(f"{k}: {fails[k]}" if fails[k] else k for k in sorted(new)), "/#home", tag="broken")
        elif fixed and told == fixed:
            notify("broken", "All good again", f"{'; '.join(sorted(fixed))}: working again.", "/#home", tag="broken")
        if new or fixed:
            PUSH.mark("broken", sorted((told - fixed) | new))
        self.before = set(fails)


SERVER_TITLES = {"Waiting for memory": "The VM is short of memory", "Memory trend": "An app keeps growing",
                 "Swap": "The VM is short of memory", "Disk": "The disk is filling up"}


def look_at_server(env):
    """Short of memory, an app growing towards its ceiling, the disk filling: each said once, and again only after it cleared."""
    warns = {c["label"]: c["detail"] for c in shared_health(env) if c["status"] == "warn" and c["label"] in SERVER_TITLES}
    told = set(PUSH.seen("system", []))
    for k in [k for k in warns if k not in told][:1]:
        notify("broken", SERVER_TITLES[k], warns[k], "/#server", tag="system")
    if set(warns) != told:
        PUSH.mark("system", sorted(warns))


def look_at_imports():
    """An import the host un-stuck (broken file names), or one it had to leave to a person."""
    for e in news_since("namefix", namefix_entries(1))[:1]:
        if e["state"] == "fixed":
            names = "" if not e["files"] else "a file had broken names; " if e["files"] == 1 else f"{e['files']} files had broken names; "
            notify("broken", "Fixed a stuck import", f"{e['title']}: {names}it's in the library now.", "/#home", tag="namefix")
        else:
            notify("broken", "An import needs you", f"{e['title']}: some files have broken names. Home has what to do.", "/#home", tag="namefix")


def look_at_copies():
    """A damaged copy, replaced by the host or left to a person (what someone replaced in Dojo themselves is no news)."""
    for e in news_since("cutcheck", cutcheck_entries(1))[:1]:
        app = sysstats.nice(e["app"])
        if e["state"] == "manual":
            notify("broken", "A file needs you", f"{e['title']} is damaged. Library has what to do.", "/#library", tag="cutcheck")
        elif e["by"] == "report":
            notify("broken", "A viewer had a copy replaced", f"{e['title']}: they reported it and the check confirmed it. {app} is getting another copy.",
                   "/#library", tag="cutcheck")
        elif e["by"] == "playback":
            notify("broken", "Replaced a damaged copy", f"{e['title']} broke while playing, and again when read from start to end. {app} is getting another copy.",
                   "/#library", tag="cutcheck")


def look_at_reports():
    """A viewer says it's the wrong movie or episode: only a person can tell."""
    for r in news_since("reports", [r for r in viewer_reports(7) if r["status"] == "waiting"])[:1]:
        notify("broken", "A viewer reported a problem", f"{r['name']} says {r['title']} is the wrong movie or episode. "
               "Dojo → Library has Replace and Keep.", "/#library", tag="reports")


def look_at_backups(env):
    newest = next(iter(list_backups(env)), None)
    if newest and env.get("BACKUP_SCHEDULE", "daily") != "off" and time.time() - newest["mtime"] > 30 * 3600 and PUSH.seen("backup_late") != newest["name"]:
        notify("backup", "No backup last night", f"The newest one is from {newest['when']}. Dojo → Server → Back up now shows what's wrong.", "/#server", tag="backup")
        PUSH.mark("backup_late", newest["name"])
    drive = drive_state(env)
    # once for each backup: the hourly tries of the same one don't ask again
    if drive and drive["ok"] is False and drive["at"] and PUSH.seen("drive_fail") != (drive["name"] or drive["at"]):
        notify("backup", "Backup didn't reach Google Drive", (drive["message"] or "The upload failed.")[:180], "/#server", tag="drive")
        PUSH.mark("drive_fail", drive["name"] or drive["at"])


def look_at_host(env):
    """A restart that's due, and an app stopped and restarted for running out of memory (the VM kept running)."""
    hs = host_status() or {}
    due, told = bool(hs.get("reboot_required")), bool(PUSH.seen("restart"))
    if due and not told:
        packages = ", ".join(hs.get("reboot_packages") or [])
        notify("restart", "A restart is due", f"A security update{f' ({packages})' if packages else ''} needs one. "
               + ("It restarts by itself at about 04:45." if env.get("AUTO_REBOOT") == "yes" else "Home → Restart now."), "/#home", tag="restart")
    if due != told:
        PUSH.mark("restart", due)
    for o in news_since("oom", [o for o in reversed((hs.get("memory") or {}).get("oom") or []) if o.get("app") in SERVICES])[:1]:
        notify("broken", f"{sysstats.nice(o['app'])} ran out of memory", "It was cut off at its memory ceiling and everything else kept running. "
               "Dojo → Server shows which app uses how much.", "/#server", tag="oom")


def look_for_update(env):
    news = news_for(git_head(), current_tags(env)) or {}
    if news.get("behind") and news.get("sha") and PUSH.seen("update") != news["sha"]:
        first = (news.get("changes") or [{}])[0].get("title", "").split(": ", 1)[-1]
        notify("update", f"ninjarr {news.get('version') or 'update'} is out", f"{first + '. ' if first else ''}Dojo → Server → Update.", "/#server", tag="update")
        PUSH.mark("update", news["sha"])


def watch_for_push():
    """The slow watchers, each every so many minutes. Each fact is announced once (remembered in push.json across
    restarts), and again only after it changed."""
    watchers = [(1, "broken", lambda env: look_at_reports()), (5, "broken", Broken().look), (5, "broken", look_at_server),
                (5, "broken", lambda env: look_at_imports()), (5, "broken", lambda env: look_at_copies()),
                (15, "backup", look_at_backups), (15, None, look_at_host), (60, "update", look_for_update)]
    minute = 0
    while True:
        time.sleep(60)
        minute += 1
        env = env_read()
        if setup_mode(env) or not PUSH.devices():
            continue
        for every, topic, look in watchers:
            if minute % every == (1 if every == 60 else 0) and (topic is None or _notifier[0].wanted(topic)):
                try:
                    look(env)
                except Exception as e:  # one that fails must not stop the others: log it and look again next time
                    print(f"push watcher: {type(e).__name__}: {e}", flush=True)


def start():
    _notifier.append(push.Notifier(PUSH, log=lambda m: print(m, flush=True)))
    threading.Thread(target=watch_for_push, daemon=True, name="push-watch").start()
