"""Home's health checks: every app answering, the streaming chain joined up end to end (Seerr →
Prowlarr → Sonarr/Radarr → AIOStreams → Emby), and the server underneath. Each check is a row
from common.check(); a failing one carries the job or link that fixes it."""
import re
import shutil
import time
from datetime import datetime

import requests

import files
import history
import sysstats
from common import (APPS, DATA, SERVICES, STATE, T, backup_path, backup_time, cached, call, check, drive_state, env_read, get_json,
                    host_status, list_backups, login_behind, parallel, player_key, plural, quality_dismissed, uptime)
from stack import APP_PORTS
from sysstats import gb

# the buttons a check comes with
RESTART = lambda app: {"job": f"restart {app}", "label": f"Restart {sysstats.nice(app)}"}
REWIRE = {"job": "wire", "label": "Re-apply settings"}
OPEN = lambda app, path: {"open": APP_PORTS[app][0], "path": path, "label": f"Open {APP_PORTS[app][1]}"}

VERSION_AT = {"sonarr": "/api/v3/system/status", "radarr": "/api/v3/system/status", "prowlarr": "/api/v1/system/status",
              "emby": "/emby/System/Info", "seerr": "/api/v1/status", "bazarr": "/api/system/status"}


def day(t):
    """"Fri 1 Jan", the way the pages write it."""
    d = datetime.fromtimestamp(t)
    return f"{d:%a} {d.day} {d:%b}"


def moment(t):
    return f"{day(t)}, {datetime.fromtimestamp(t):%H:%M}"


def release_title(t):
    """"The.Blacklist.S06.Complete.2019.GERMAN…" → "The Blacklist S06"; a movie → "Some Film (2001)"."""
    m = re.match(r"(.+?)[ ._-]+(S\d{1,2}(?:E\d{1,3})?)(?=[ ._-]|$)", t, re.I)
    if m:
        return f"{re.sub(r'[._]+', ' ', m.group(1)).strip()} {m.group(2).upper()}"
    m = re.match(r"(.+?)[ ._-]+\(?((?:19|20)\d{2})\)?(?=[ ._-]|$)", t)
    if m:
        return f"{re.sub(r'[._]+', ' ', m.group(1)).strip()} ({m.group(2)})"
    return re.sub(r"[._]+", " ", t).strip()


def namefix_entries(days=7):
    """Imports the host un-stuck because of broken file names (bootstrap.sh host-status, lib/namefix.sh),
    newest first: {at, app, state (fixed | partly), title, files}."""
    out, since = [], time.time() - days * 86400
    for p in files.read_rows(STATE / "namefix.tsv"):
        if len(p) == 5 and p[0].isdigit() and int(p[0]) >= since and p[2] in ("fixed", "partly"):
            out.append({"at": int(p[0]), "app": p[1], "state": p[2], "title": release_title(p[3]),
                        "files": int(p[4]) if p[4].isdigit() else 0})
    return sorted(out, key=lambda e: -e["at"])


STUCK_STATES = ("importPending", "importing", "importBlocked")


def stuck_imports(env):
    """Downloads Sonarr/Radarr finished but haven't imported, with where the host's fix is with each
    (lib/namefix.sh writes namefix.seen/.pending every 5 minutes), and the ones it fixed this past hour."""
    seen = {(r[0], r[1]): r for r in files.read_rows(STATE / "namefix.seen", None) if len(r) >= 3}
    pend = {(r[0], r[1]): r for r in files.read_rows(STATE / "namefix.pending", None) if len(r) >= 5}
    now, out = time.time(), []
    for app_ in ("sonarr", "radarr"):
        q = get_json(app_, "/api/v3/queue?pageSize=1000", env, {}) or {}
        groups = {}
        for r in q.get("records") or []:
            if r.get("status") == "completed" and r.get("trackedDownloadState") in STUCK_STATES and r.get("downloadId"):
                groups.setdefault(r["downloadId"], []).append(r)
        for did, rs in groups.items():
            msgs = [m for r in rs for sm in r.get("statusMessages") or [] for m in sm.get("messages") or []]
            row = {"app": app_, "title": release_title(rs[0].get("title") or "?"), "files": len(rs),
                   "why": msgs[0] if msgs else "", "age_min": None, "state": "new"}
            s_, p_ = seen.get((app_, did)), pend.get((app_, did))
            if s_ and s_[2].isdigit():
                row["age_min"] = int((now - int(s_[2])) // 60)
                broken = len(s_) > 3 and s_[3] == "1"
                row["state"] = "broken" if broken else "names-ok"
                if broken:
                    row["fix_in_min"] = max(0, 15 - row["age_min"])
            if p_:
                row["state"] = "gaveup" if p_[4] == "gaveup" else "linked"
                row["linked"] = int(p_[3]) if p_[3].isdigit() else 0
            out.append(row)
    for e in namefix_entries(1):
        if e["at"] > now - 3600 and e["state"] == "fixed":
            out.append({"app": e["app"], "title": e["title"], "files": e["files"], "state": "fixed",
                        "ago_min": int((now - e["at"]) // 60)})
    order = {"gaveup": 0, "names-ok": 1, "broken": 2, "linked": 3, "new": 4, "fixed": 5}
    return sorted(out, key=lambda r: (order[r["state"]], -(r.get("age_min") or 0)))


def namefix_checks():
    """Shown only when something happened: a stuck import left for a person (2 days), or the ones fixed this week."""
    es = namefix_entries()
    left = [e for e in es if e["state"] == "partly" and e["at"] > time.time() - 2 * 86400]
    if left:
        e = left[0]
        return [check("Streaming chain", "Broken file names", "warn",
                      f"{e['title']}: some files have broken names and couldn't be imported for you. "
                      f"In {e['app'].capitalize()}, use Manual Import on that download, or remove it from the queue with \"Blocklist release\" ticked.",
                      OPEN(e["app"], "/activity/queue"),
                      todo=f"Part of {e['title']} couldn't be imported")]
    fixed = [e for e in es if e["state"] == "fixed"]
    if fixed:
        n = len(fixed)
        return [check("Streaming chain", "Broken file names", "ok",
                      f"{'one stuck import' if n == 1 else f'{n} stuck imports'} fixed this week, latest: {fixed[0]['title']}")]
    return []


def cutcheck_entries(days=7):
    """Episodes and movies the host found stopping early and had replaced (bootstrap.sh host-status,
    lib/cutcheck.sh), newest first: {at, app, state (replaced | manual), title, file, by (playback: broke
    while someone watched, confirmed by reading the whole file · report: a viewer's report · you: your
    Replace in Dojo)}."""
    out, since = [], time.time() - days * 86400
    for p in files.read_rows(STATE / "cutcheck.tsv"):
        if len(p) == 6 and p[0].isdigit() and int(p[0]) >= since and p[2] in ("replaced", "manual") and p[5] in ("playback", "report", "you"):
            out.append({"at": int(p[0]), "app": p[1], "state": p[2], "title": release_title(p[3]), "file": p[4], "by": p[5]})
    return sorted(out, key=lambda e: -e["at"])


REPORT_KINDS = ("stops", "language", "wrong")
REPORT_STATUS = ("checking", "done", "waiting", "replaced", "manual", "dismissed", "gone", "failed", "replacing", "no_language")
REPORT_VERDICTS = ("damaged", "fine", "language_missing", "language_none", "language_ok", "ask_admin", "unknown")


def viewer_reports(days=30):
    """Problem reports from the "Report a problem" page and the host's answer to each (lib/reports.sh),
    newest first. Every field is checked: the page that started them faces the internet."""
    out, since = [], time.time() - days * 86400
    d = STATE / "reports" / "out"
    for f in d.glob("*.json") if d.exists() else []:
        r = files.read_json(f)
        if not isinstance(r.get("at"), int) or r["at"] < since:
            continue
        if not re.fullmatch(r"[0-9a-f]{16}", str(r.get("id"))) or r.get("kind") not in REPORT_KINDS or r.get("status") not in REPORT_STATUS:
            continue
        findings = [{"code": str(x.get("code"))[:40], "detail": str(x.get("detail") or "")[:300]}
                    for x in r.get("findings") or [] if isinstance(x, dict)]
        out.append({"id": r["id"], "at": r["at"], "name": str(r.get("name") or "?")[:64], "kind": r["kind"],
                    "title": str(r.get("title") or "")[:200], "file": str(r.get("file") or "")[:300],
                    "note": str(r.get("note") or "")[:300], "status": r["status"],
                    "verdict": r.get("verdict") if r.get("verdict") in REPORT_VERDICTS else None, "findings": findings,
                    "replaced_at": r.get("replaced_at") if isinstance(r.get("replaced_at"), int) else None,
                    "by_admin": r.get("by_admin") is True,
                    "scope": r.get("scope") if r.get("scope") in ("season", "series") else "episode",
                    "season": r.get("season") if isinstance(r.get("season"), int) else None,
                    "replaced_n": r.get("replaced_n") if isinstance(r.get("replaced_n"), int) else None,
                    "details": (STATE / "reports" / "details" / f"{r['id']}.txt").exists()})
    return sorted(out, key=lambda r: -r["at"])


def library_check():
    """AIOStreams' own check of every part of every release (lib/libcheck.sh), times in seconds;
    None until the host has read it once."""
    d = files.read_json(STATE / "libcheck.json")
    if not isinstance(d.get("releases"), int):
        return None
    sec = lambda v: int(v) // 1000 if isinstance(v, (int, float)) and v > 0 else None
    out = {k: d.get(k) if isinstance(d.get(k), int) else 0
           for k in ("releases", "checked", "swept", "due", "last_night", "degraded", "parked", "sized")}
    out.update(at=sec(d.get("at")), asked=sec(d.get("asked")),
               last_check=sec(d.get("last_check")))
    repairs = []
    for r in d.get("repairs") or []:
        if not isinstance(r, dict) or r.get("state") not in ("pending", "blocklisted", "searched", "done", "failed"):
            continue
        name = str(r.get("name") or "")[:300]
        repairs.append({"name": release_title(name), "release": name, "state": r["state"],
                        "reason": "failed" if r.get("reason") == "failed" else "degraded",
                        "at": sec(r.get("at")), "error": str(r.get("error") or "")[:300]})
    out["repairs"] = repairs
    return out


def cutcheck_checks():
    """A damaged copy left for a person, or the ones replaced this week."""
    es = [e for e in cutcheck_entries() if e["by"] != "you"]
    left = [e for e in es if e["state"] == "manual"]
    if left:
        e = left[0]
        return [check("Streaming chain", "Damaged copies", "warn",
                      f"{e['title']} is damaged. ninjarr couldn't replace it for you: in {e['app'].capitalize()}, open it, "
                      f"delete the file and search for another release.", OPEN(e["app"], "/"))]
    done = [e for e in es if e["state"] == "replaced"]
    if done:
        n = len(done)
        return [check("Streaming chain", "Damaged copies", "ok",
                      f"{'one damaged copy' if n == 1 else f'{n} damaged copies'} replaced this week, latest: {done[0]['title']}")]
    return []


HEALTH_TTL = 20   # every open page and the push watcher share one result; a finished job clears it


def shared_health(env=None):
    return cached("health", HEALTH_TTL, lambda: health_checks(env or env_read()))


def memory_check(hs):
    """The VM's memory, from the host's status file: which apps use the most, and any app that was
    stopped and restarted for running out of memory (its ceiling, compose/stack.yml) this week."""
    m = (hs or {}).get("memory")
    if not m:
        return check("Server", "Memory", "ok", "")
    used = m["total_mb"] - m["available_mb"]
    top = ", ".join(f"{sysstats.nice(a['name'])} {gb(a['mb'])}" for a in sorted(m.get("apps") or [], key=lambda a: -a["mb"])[:3])
    oom = [o for o in m.get("oom") or [] if o.get("app") in SERVICES and time.time() - o["at"] < 7 * 86400]
    if oom:
        last = oom[-1]
        name = sysstats.nice(last["app"])
        lim = next((a["limit_mb"] for a in m.get("apps") or [] if a["name"] == last["app"]), None)
        what = f"hit its memory ceiling ({gb(lim)})" if last.get("ceiling") and lim else "ran out of memory"
        more = f" ({len(oom)} times this week)" if len(oom) > 1 else ""
        return check("Server", "Memory", "warn", f"{name} {what} on {datetime.fromtimestamp(last['at']).strftime('%a %d %b, %H:%M')}{more} "
                     f"and was cut off there; the rest of the VM kept running. If it keeps happening, raise it with "
                     f"{last['app'].upper()}_MEM in ninjarr.env.", todo=f"{name} ran out of memory")
    if m["available_mb"] < 0.1 * m["total_mb"]:
        return check("Server", "Memory", "warn", f"almost full: {gb(used)} of {gb(m['total_mb'])} in use · most: {top}",
                     todo="The server's memory is almost full")
    return check("Server", "Memory", "ok", f"{gb(used)} of {gb(m['total_mb'])} in use · most: {top}")


HOST_LATE = 20 * 60   # seconds without a sign of the host's 5-minute pass before it counts as stopped


def host_check(hs, now=None):
    """The host's 5-minute pass (bootstrap.sh host-status) writes the VM's numbers and does ninjarr's own
    repairs. When it stops, everything here just looks calm, so say it."""
    now = now or time.time()
    if not hs or not hs.get("written"):
        return []
    late = now - max(hs["written"], now - uptime())     # a VM that just started gets its time
    if late < HOST_LATE:
        return []
    when = datetime.fromtimestamp(hs["written"]).strftime("%a %d %b, %H:%M")
    return [check("Server", "The server's 5-minute check has stopped", "fail",
                  f"Last heard from {when}. Until it runs again, the server's numbers here are old, and stuck imports "
                  "and damaged files aren't fixed by themselves.", {"job": "apply", "label": "Start it again"})]


def quality_cap_check(env):
    """Emby converting only because a player asked for less than the file's bitrate. Emby's own limit
    is a setting here, so that one needs you. The player's quality setting isn't: it's in each
    player's Emby app, often on a TV or a guest's phone nobody can change, so that's only a note, and
    a player dismissed under Watching → How it plays leaves it out."""
    c = history.capped(time.time() - 7 * 86400)
    if not c or c["capped_h"] < 1 or c["pct"] < 15:
        return []
    conf = get_json("emby", "/emby/System/Configuration", env, {}) or {}
    users = get_json("emby", "/emby/Users", env, []) or []
    limited = bool(conf.get("RemoteClientBitrateLimit")) or any((u.get("Policy") or {}).get("RemoteClientBitrateLimit") for u in users)
    if limited:
        return [check("Playback", "Quality limit away from home", "warn",
                      f"Emby converted {c['pct']}% of this week's watch time ({c['capped_h']:g} h) to a lower quality, "
                      "because Emby has a bitrate limit for streams away from home. Raise or clear it in Emby's "
                      "settings for the server and for each user.", OPEN("emby", "/web/index.html#!/dashboard"),
                      todo="Emby lowers the quality away from home")]
    gone = quality_dismissed()
    players = [p for p in c["players"] if player_key(p) not in gone]
    h = round(sum(p["hours"] for p in players), 1)
    pct = round(100 * h / c["hours"]) if c["hours"] else 0
    if h < 1 or pct < 15:
        return []
    away = sum(p["hours"] for p in players if p["away"]) >= 0.8 * h
    names = [p["device"] or p["app"] for p in players[:3]]
    more = len(players) - len(names)
    return [check("Playback", "Quality setting in the players", "note",
                  f"Emby converted {pct}% of this week's watch time ({h:g} h) to a lower quality"
                  f"{', almost all of it away from home' if away else ''}, because these players asked for less than "
                  f"the file has: {', '.join(names)}{f' and {more} more' if more > 0 else ''}. Only each player's own "
                  "Emby app can change that (set its quality to the highest), so there's nothing to fix on the server. "
                  "Can't change a player? Dismiss it under Players and it's left out.",
                  {"go": "watching/playback", "label": "Players"})]


def health_checks(env):
    hs = host_status()
    out, up = app_checks(env)
    arrs = parallel({app: (lambda app=app: arr_checks(app, env)) for app in ("sonarr", "radarr") if up[app]})
    warnings = {app: said for app, (_, said) in arrs.items()}
    for rows, _ in arrs.values():
        out += rows
    out += namefix_checks() + cutcheck_checks()
    if up["prowlarr"]:
        rows, any_indexer = indexer_checks(env)
        out += rows
        if not any_indexer:   # Sonarr and Radarr say the same four ways; the line above covers it
            warnings = {app: [w for w in said if not w.startswith("No indexers available")] for app, said in warnings.items()}
    for app, said in warnings.items():
        if said:
            out.append(check("Warnings", f"{sysstats.nice(app)} reports", "warn", said[0] + (f" (and {len(said) - 1} more)" if len(said) > 1 else ""),
                             OPEN(app, "/system/status"), todo=f"{sysstats.nice(app)} has a warning"))
    out += playback_checks(env, up)
    if env.get("IPTV") == "yes":
        out += livetv_checks(env)
    return out + password_check() + host_check(hs) + [security_check(hs)] + gpu_check(env, hs, up["emby"]) + [memory_check(hs)] \
        + sysstats.checks(STATE, hs, check) + [disk_check(), backup_check(env)] + drive_check(env)


def app_checks(env):
    """Whether each app answers → (the checks, {app: whether it's up})."""
    def aiostreams_answers():
        try:
            return requests.get(APPS["aiostreams"] + "/api/v1/sabnzbd/api", timeout=T, params={
                "mode": "version", "output": "json", "apikey": f"arr:{env.get('ARR_CLIENT_PASSWORD', '')}"}).ok
        except requests.RequestException:
            return False
    got = parallel({**{app: (lambda app=app, path=path: get_json(app, path, env)) for app, path in VERSION_AT.items()}, "aiostreams": aiostreams_answers})
    out, up = [], {app: bool(said) if app == "aiostreams" else said is not None for app, said in got.items()}
    for app, said in got.items():
        name = sysstats.nice(app)
        version = None if app == "aiostreams" else (said or {}).get("version") or (said or {}).get("Version") or ((said or {}).get("data") or {}).get("bazarr_version")
        fine = "answers Sonarr and Radarr" if app == "aiostreams" else f"version {version}" if version else ""
        out.append(check("Apps", name, "ok" if up[app] else "fail", fine if up[app] else "not answering",
                         None if up[app] else RESTART(app), todo=f"{name} isn't answering"))
    return out, up


def arr_checks(app, env):
    """Sonarr's or Radarr's part of the chain → (the checks, what it warns about itself)."""
    name = sysstats.nice(app)
    def link(label, good, fine, broken, fix, todo):
        return check("Streaming chain", label, "ok" if good else "fail", fine if good else broken, None if good else fix, todo=todo)
    folder = get_json(app, "/api/v3/filesystem?path=/mnt/aiostreams/usenet/completed/&allowFoldersWithoutTrailingSlashes=true", env)
    out = [link(f"{name} sees the AIOStreams library", isinstance(folder, dict) and "directories" in folder, "",
                "new downloads can't reach the library until it's back", RESTART("aiostreams"), f"{name} can't see the AIOStreams library")]
    client = next((c for c in get_json(app, "/api/v3/downloadclient", env, []) or [] if c.get("name") == "AIOStreams"), None)
    try:
        good = bool(client) and call(app, "/api/v3/downloadclient/test", env, "POST", json=client, timeout=20).ok
    except requests.RequestException:
        good = False
    out.append(link(f"{name} → AIOStreams", good, f"{name} can download through AIOStreams",
                    f"{name} can't reach AIOStreams to download" if client else f"{name} isn't set up to download through AIOStreams",
                    RESTART("aiostreams") if client else REWIRE, f"{name} can't download through AIOStreams"))
    roots = get_json(app, "/api/v3/rootfolder", env, []) or []
    out.append(link(f"{name} library folder", bool(roots) and all(r.get("accessible") for r in roots), ", ".join(r.get("path", "") for r in roots),
                    "the folder is missing or can't be opened", REWIRE, f"{name} can't open its library folder"))
    return out, [h.get("message", "") for h in get_json(app, "/api/v3/health", env, []) or []]


def indexer_checks(env):
    """→ (the checks, whether there's an indexer at all)."""
    indexers = get_json("prowlarr", "/api/v1/indexer", env, []) or []
    names = {i["id"]: i.get("name") for i in indexers}
    out = [check("Search", "Indexers", "ok" if indexers else "warn", f"{len(indexers)} in Prowlarr" if indexers else "None yet, so nothing can be searched.",
                 None if indexers else {"go": "settings/indexers", "label": "Add an indexer"}, todo="No indexer is set up yet")]
    for s in get_json("prowlarr", "/api/v1/indexerstatus", env, []) or []:
        if s.get("disabledTill"):
            name = f"Indexer {names.get(s.get('indexerId'), '?')}"
            out.append(check("Search", name, "warn", f"Prowlarr paused it after errors, until {s['disabledTill'][:16].replace('T', ' ')}", todo=f"{name} is paused"))
    return out, bool(indexers)


def playback_checks(env, up):
    out = []
    if up["emby"]:
        libs = get_json("emby", "/emby/Library/VirtualFolders", env, []) or []
        good = len(libs) >= 2
        out.append(check("Playback", "Emby libraries", "ok" if good else "fail", ", ".join(x.get("Name", "") for x in libs) or "missing",
                         None if good else REWIRE, todo="Emby's libraries are missing"))
    if up["seerr"]:
        public = get_json("seerr", "/api/v1/settings/public", env, {}) or {}
        good = public.get("initialized") and public.get("mediaServerType") == 3
        out.append(check("Playback", "Seerr signed in through Emby", "ok" if good else "fail", "", None if good else REWIRE,
                         todo="Nobody can sign in to Seerr with their Emby login"))
    if up["emby"]:
        out += quality_cap_check(env)
    if up["bazarr"]:
        providers = ((get_json("bazarr", "/api/system/settings", env, {}) or {}).get("general") or {}).get("enabled_providers") or []
        out.append(check("Playback", "Subtitle providers", "ok" if providers else "warn", ", ".join(providers) or "none", None if providers else REWIRE,
                         todo="Bazarr has no subtitle provider"))
    return out


def livetv_checks(env):
    try:
        n = requests.get(APPS["dispatcharr"] + "/output/m3u", timeout=T).text.count("#EXTINF")
    except requests.RequestException:
        return [check("Live TV", "Dispatcharr", "fail", "not answering", RESTART("dispatcharr"), todo="Dispatcharr isn't answering")]
    out = [check("Live TV", "Dispatcharr channels", "ok" if n else "warn",
                 f"{plural(n, 'channel')} for Emby" if n else "None yet. Pick the channels you want in Dispatcharr.",
                 None if n else OPEN("dispatcharr", ""), todo="No live TV channels are picked yet")]
    tuners = (get_json("emby", "/emby/System/Configuration/livetv", env, {}) or {}).get("TunerHosts") or []
    good = any("dispatcharr" in (t.get("Url") or "") for t in tuners)
    out.append(check("Live TV", "Emby's tuner", "ok" if good else "fail", "Emby gets its channels from Dispatcharr" if good else "Emby isn't set up to get channels from Dispatcharr",
                     None if good else REWIRE, todo="Emby doesn't get its live TV from Dispatcharr"))
    if not env.get("DISPATCHARR_API_KEY"):
        out.append(check("Live TV", "Live TV in Dojo", "warn", "Dojo can't see what's playing through Dispatcharr yet.",
                         {"go": "settings/livetv", "label": "Connect"}, todo="Dojo can't see live TV yet"))
    return out


def password_check():
    behind = login_behind()
    if not behind:
        return []
    who = " and ".join(behind)
    return [check("Apps", "Your password", "warn", f"{who} still {'has' if len(behind) == 1 else 'have'} the one from before. "
                  "If trying again doesn't help, set the new one there by hand.", {"job": "wire", "label": "Try again"}, todo=f"{who} didn't take your new password")]


def security_check(hs):
    if not (hs or {}).get("auto"):
        return check("Server", "Security updates", "warn", "Not automatic yet. Updating ninjarr sets them up.",
                     {"job": "update", "label": "Update"}, todo="Security updates aren't automatic yet")
    if hs.get("reboot_required"):
        packages = ", ".join(hs.get("reboot_packages") or [])
        return check("Server", "Security updates", "warn", f"A restart finishes a security update{f' ({packages})' if packages else ''}.",
                     {"job": "reboot", "label": "Restart now"}, todo="The server needs a restart")
    return check("Server", "Security updates", "ok", "installed automatically" + (f", last on {day(hs['last_update'])}" if hs.get("last_update") else ""))


def gpu_check(env, hs, emby_up):
    """Whether Emby transcodes on the server's graphics chip, when it has one."""
    gpu = (hs or {}).get("gpu")
    if not gpu:
        return []
    name = {"intel": "Intel", "amd": "AMD"}.get(gpu, gpu)
    row = lambda status, detail, fix=None, todo=None: [check("Server", "Hardware transcoding", status, detail, fix, todo=todo)]
    if not hs.get("gpu_ready") and hs.get("reboot_required"):
        # with automatic updates, the line about the security update already has the restart button
        return row("warn", f"The {name} GPU's driver loads after a restart.", None if hs.get("auto") else {"job": "reboot", "label": "Restart now"}, f"Emby can't use the {name} GPU yet")
    if not hs.get("gpu_ready"):
        return row("warn", f"An {name} GPU is here, but without a driver. Updating ninjarr installs it.", {"job": "update", "label": "Update"}, f"Emby can't use the {name} GPU yet")
    if not hs.get("emby_gpu"):
        return row("warn", f"The {name} GPU is ready, but Emby doesn't have it yet.", {"job": "apply", "label": "Give it to Emby"}, f"Emby can't use the {name} GPU yet")
    encoding = (get_json("emby", "/emby/System/Configuration/encoding", env, {}) if emby_up else {}) or {}
    if encoding.get("HardwareAccelerationMode") == 0:
        return row("warn", f"Emby has the {name} GPU, but hardware acceleration is off in its Transcoding settings.",
                   OPEN("emby", "/web/index.html#!/transcoding"), f"Emby doesn't use the {name} GPU")
    return row("ok", f"Emby transcodes on the {name} GPU")


def disk_check():
    du, (note, full_in), converting = shutil.disk_usage(DATA), sysstats.disk_note(STATE), sysstats.conversion_mb(STATE) or 0
    full, soon = round(du.used * 100 / du.total), full_in is not None and full_in <= 14
    return check("Server", "Disk", "warn" if full >= 90 or soon else "ok",
                 f"{full}% full" + (f" ({gb(converting)} of that is Emby converting what's being watched; it clears by itself)" if converting >= 1024 else "")
                 + f", {du.free // 2**30} GB free" + (f" · {note}" if note else ""), {"go": "server", "label": "Details"} if soon else None,
                 todo=f"The disk is {full}% full" if full >= 90 else "The disk is filling up")


def backup_check(env):
    backups = list_backups(env)
    newest = backups[0]["mtime"] if backups else None
    if newest is None and backup_path(env) is None:       # kept in a folder Dojo can't see (BACKUP_DIR): the host notes each one it makes
        newest = backup_time("".join(" ".join(r) for r in files.read_rows(STATE / "last-backup", None)))
    fix = {"job": "backup", "label": "Back up now"}
    if newest is None:
        return check("Server", "Backups", "warn", "none yet", fix, todo="There's no backup yet")
    days, nightly = (time.time() - newest) / 86400, env.get("BACKUP_SCHEDULE") != "off"
    late = nightly and days > 2
    return check("Server", "Backups", "warn" if late else "ok", f"last one {moment(newest)}" + ("" if nightly else ", the nightly backup is off"),
                 fix if late else None, todo=f"No backup for {int(days)} days")


def drive_check(env):
    d = drive_state(env)
    if d is None:
        return []
    last = moment(d["last_ok"]) if d["last_ok"] else None
    good = d["ok"] is True and last and time.time() - d["last_ok"] <= 2 * 86400
    return [check("Server", "Google Drive", "ok" if good else "warn", f"last copy {last}, {d['count']} there" if good
                  else (d["message"] or "no copy yet") + (f" · last good copy {last}" if last else ""),
                  None if good else {"go": "server", "label": "Backups"}, todo="The last backup isn't on Google Drive")]
