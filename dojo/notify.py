"""Push notifications: who gets which, and the watchers that notice what's worth one. Each phone or browser
that turns them on picks its own topics; see push.py for how they travel."""
import threading
import time
from urllib.parse import urlsplit

from flask import Blueprint, jsonify, request

import push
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
    ps = live_snapshot(force=True)["playing"]     # the recorder keeps the shared snapshot fresh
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


def watch_for_push():
    """The slow watchers: health every 5 minutes, backups and restarts every 15, updates every hour.
    Each fact is announced once (remembered in push.json across restarts), and again only after it
    changed. Something broken has to fail two checks in a row, and checks pause while a job runs —
    an update or a re-apply restarts apps on purpose."""
    pending, n = set(), 0
    while True:
        time.sleep(60)
        n += 1
        try:
            env = env_read()
            if setup_mode(env) or not PUSH.devices():
                continue
            if n % 5 == 0 and _notifier[0].wanted("broken"):
                if running_job():
                    pending = set()
                else:
                    fails = {f"{c['label']}": c["detail"] for c in shared_health(env) if c["status"] == "fail"}
                    announced = set(PUSH.seen("broken", []))
                    new = (set(fails) & pending) - announced
                    fixed = announced - set(fails)
                    if new:
                        lines = [f"{k}: {fails[k]}" if fails[k] else k for k in sorted(new)]
                        notify("broken", "Something's wrong" if len(new) == 1 else f"{len(new)} things are wrong",
                               "; ".join(lines), "/#home", tag="broken")
                    elif fixed and not (announced - fixed):
                        notify("broken", "All good again", "; ".join(sorted(fixed)) + " — working again.", "/#home", tag="broken")
                    if new or fixed:
                        PUSH.mark("broken", sorted((announced - fixed) | new))
                    pending = set(fails)
            if n % 5 == 0 and _notifier[0].wanted("broken"):
                # the VM itself: short of memory, an app growing towards its ceiling, swap held all day,
                # the disk filling — each said once, and again only after it cleared
                sysw = {c["label"]: c["detail"] for c in shared_health(env)
                        if c["status"] == "warn" and c["label"] in ("Waiting for memory", "Memory trend", "Swap", "Disk")}
                told = set(PUSH.seen("system", []))
                fresh = [k for k in sysw if k not in told]
                if fresh:
                    k = fresh[0]
                    notify("broken", {"Waiting for memory": "The VM is short of memory", "Memory trend": "An app keeps growing",
                                      "Swap": "The VM is short of memory", "Disk": "The disk is filling up"}[k],
                           sysw[k], "/#server", tag="system")
                if set(sysw) != told:
                    PUSH.mark("system", sorted(sysw))
            if n % 5 == 0 and _notifier[0].wanted("broken"):
                # an import the host un-stuck (broken file names), or one it had to leave to you
                es = namefix_entries(1)
                last = PUSH.seen("namefix", None)
                fresh = [e for e in es if last is not None and e["at"] > last]
                if fresh:
                    e = fresh[0]
                    if e["state"] == "fixed":
                        k = e["files"]
                        notify("broken", "Fixed a stuck import",
                               f"{e['title']}: " + (f"{'a file' if k == 1 else f'{k} files'} had broken names; " if k else "")
                               + "it's in the library now.", "/#home", tag="namefix")
                    else:
                        notify("broken", "An import needs you", f"{e['title']}: some files have broken names. Home has what to do.",
                               "/#home", tag="namefix")
                if es and (last is None or es[0]["at"] > last):
                    PUSH.mark("namefix", es[0]["at"])     # first look only remembers; later ones announce
                elif last is None:
                    PUSH.mark("namefix", 0)
            if n % 5 == 0 and _notifier[0].wanted("broken"):
                # a damaged copy, replaced by the host or left to you
                es = cutcheck_entries(1)
                last = PUSH.seen("cutcheck", None)
                fresh = [e for e in es if last is not None and e["at"] > last]
                if fresh:
                    e = fresh[0]
                    if e["state"] == "replaced" and e["by"] == "report":
                        notify("broken", "A viewer had a copy replaced",
                               f"{e['title']}: they reported it and the check confirmed it. {e['app'].capitalize()} is getting another copy.",
                               "/#library", tag="cutcheck")
                    elif e["state"] == "replaced" and e["by"] != "you":
                        notify("broken", "Replaced a damaged copy",
                               f"{e['title']} broke while playing, and again when read from start to end. {e['app'].capitalize()} is getting another copy.",
                               "/#library", tag="cutcheck")
                    elif e["state"] == "manual":
                        notify("broken", "A file needs you", f"{e['title']} is damaged. Library has what to do.",
                               "/#library", tag="cutcheck")
                if es and (last is None or es[0]["at"] > last):
                    PUSH.mark("cutcheck", es[0]["at"])
                elif last is None:
                    PUSH.mark("cutcheck", 0)
            if _notifier[0].wanted("broken"):
                # a viewer says it's the wrong movie or episode: only you can tell (every minute, they wait)
                asks = [r for r in viewer_reports(7) if r["status"] == "waiting"]
                last = PUSH.seen("reports", None)
                fresh = [r for r in asks if last is not None and r["at"] > last]
                if fresh:
                    r = fresh[0]
                    notify("broken", "A viewer reported a problem", f"{r['name']} says {r['title']} is the wrong movie or episode. "
                           "Dojo → Library has Replace and Keep.", "/#library", tag="reports")
                if asks and (last is None or asks[0]["at"] > last):
                    PUSH.mark("reports", asks[0]["at"])
                elif last is None:
                    PUSH.mark("reports", 0)
            if n % 15 == 0:
                backups = list_backups(env)
                if backups and env.get("BACKUP_SCHEDULE", "daily") != "off":
                    newest = backups[0]
                    late = time.time() - newest["mtime"] > 30 * 3600
                    if late and PUSH.seen("backup_late") != newest["name"]:
                        notify("backup", "No backup last night",
                               f"The newest one is from {newest['when']}. Dojo → Server → Back up now shows what's wrong.",
                               "/#server", tag="backup")
                        PUSH.mark("backup_late", newest["name"])
                dr = drive_state(env)
                if dr and dr["ok"] is False and dr["at"] and PUSH.seen("drive_fail") != dr["at"]:
                    notify("backup", "Backup didn't reach Google Drive", (dr["message"] or "The upload failed.")[:180],
                           "/#server", tag="drive")
                    PUSH.mark("drive_fail", dr["at"])
                hs = host_status() or {}
                due = bool(hs.get("reboot_required"))
                if due and not PUSH.seen("restart"):
                    pk = ", ".join(hs.get("reboot_packages") or [])
                    notify("restart", "A restart is due", ("A security update" + (f" ({pk})" if pk else "") + " needs one. ")
                           + ("It restarts by itself at about 04:45." if env.get("AUTO_REBOOT") == "yes" else "Home → Restart now."),
                           "/#home", tag="restart")
                if due != bool(PUSH.seen("restart")):
                    PUSH.mark("restart", due)
                # an app stopped and restarted for running out of memory (the VM kept running)
                ooms = [o for o in ((hs.get("memory") or {}).get("oom") or []) if o.get("app") in SERVICES]
                seen_at = PUSH.seen("oom", None)
                fresh = [o for o in ooms if seen_at is not None and o["at"] > seen_at]
                if fresh and _notifier[0].wanted("broken"):
                    o = fresh[-1]
                    notify("broken", f"{sysstats.nice(o['app'])} ran out of memory",
                           "It was cut off at its memory ceiling and everything else kept running. Dojo → Server shows which app uses how much.", "/#server", tag="oom")
                if ooms and (seen_at is None or ooms[-1]["at"] > seen_at):
                    PUSH.mark("oom", ooms[-1]["at"])     # first look only remembers; later ones announce
                elif seen_at is None:
                    PUSH.mark("oom", 0)
            if n % 60 == 1 and _notifier[0].wanted("update"):
                news = news_for(git_head(), current_tags(env))
                if news and news.get("behind") and news.get("sha") and PUSH.seen("update") != news["sha"]:
                    first = (news.get("changes") or [{}])[0].get("title", "")
                    notify("update", f"ninjarr {news.get('version') or 'update'} is out",
                           (first.split(": ", 1)[-1] if first else "") + " — Dojo → Server → Update.", "/#server", tag="update")
                    PUSH.mark("update", news["sha"])
        except Exception as e:  # a watcher must never die: log and look again next minute
            print(f"push watcher: {type(e).__name__}: {e}", flush=True)


def start():
    _notifier.append(push.Notifier(PUSH, log=lambda m: print(m, flush=True)))
    threading.Thread(target=watch_for_push, daemon=True, name="push-watch").start()
