"""Home's health checks: every app answering, the streaming chain joined up end to end (Seerr →
Prowlarr → Sonarr/Radarr → AIOStreams → Emby), and the server underneath. Each check is a row
from common.check(); a failing one carries the job or link that fixes it."""
import json
import re
import shutil
import time
from datetime import datetime

import requests

import history
import sysstats
from common import (APPS, DATA, SERVICES, STATE, T, backup_path, cached, call, check, drive_state, env_read, get_json,
                    host_status, login_behind, player_key, quality_dismissed, list_backups, parallel, uptime)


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
    try:
        lines = (STATE / "namefix.tsv").read_text(errors="replace").splitlines()
    except OSError:
        return out
    for ln in lines:
        p = ln.split("\t")
        if len(p) == 5 and p[0].isdigit() and int(p[0]) >= since and p[2] in ("fixed", "partly"):
            out.append({"at": int(p[0]), "app": p[1], "state": p[2], "title": release_title(p[3]),
                        "files": int(p[4]) if p[4].isdigit() else 0})
    return sorted(out, key=lambda e: -e["at"])


def _state_rows(name):
    try:
        return [ln.split() for ln in (STATE / name).read_text(errors="replace").splitlines() if ln.strip()]
    except OSError:
        return []


STUCK_STATES = ("importPending", "importing", "importBlocked")


def stuck_imports(env):
    """Downloads Sonarr/Radarr finished but haven't imported, with where the host's fix is with each
    (lib/namefix.sh writes namefix.seen/.pending every 5 minutes), and the ones it fixed this past hour."""
    seen = {(r[0], r[1]): r for r in _state_rows("namefix.seen") if len(r) >= 3}
    pend = {(r[0], r[1]): r for r in _state_rows("namefix.pending") if len(r) >= 5}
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
        port = 8989 if e["app"] == "sonarr" else 7878
        return [check("Streaming chain", "Broken file names", "warn",
                      f"{e['title']}: some files have broken names and couldn't be imported for you. "
                      f"In {e['app'].capitalize()}, use Manual Import on that download, or remove it from the queue with \"Blocklist release\" ticked.",
                      {"open": port, "path": "/activity/queue", "label": f"Open {e['app'].capitalize()}"},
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
    try:
        lines = (STATE / "cutcheck.tsv").read_text(errors="replace").splitlines()
    except OSError:
        return out
    for ln in lines:
        p = ln.split("\t")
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
        try:
            r = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if not isinstance(r, dict) or not isinstance(r.get("at"), int) or r["at"] < since:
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
    try:
        d = json.loads((STATE / "libcheck.json").read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(d, dict) or not isinstance(d.get("releases"), int):
        return None
    sec = lambda v: int(v) // 1000 if isinstance(v, (int, float)) and v > 0 else None
    out = {k: d.get(k) if isinstance(d.get(k), int) else 0
           for k in ("releases", "checked", "swept", "due", "last_night", "degraded", "parked")}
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
    out = []
    es = [e for e in cutcheck_entries() if e["by"] != "you"]
    left = [e for e in es if e["state"] == "manual"]
    if left:
        e = left[0]
        App = e["app"].capitalize()
        port = 8989 if e["app"] == "sonarr" else 7878
        out.append(check("Streaming chain", "Damaged copies", "warn",
                         f"{e['title']} is damaged. ninjarr couldn't replace it for you: in {App}, open it, "
                         f"delete the file and search for another release.",
                         {"open": port, "path": "/", "label": f"Open {App}"}))
        return out
    done = [e for e in es if e["state"] == "replaced"]
    if done:
        n = len(done)
        out.append(check("Streaming chain", "Damaged copies", "ok",
                         f"{'one damaged copy' if n == 1 else f'{n} damaged copies'} replaced this week, latest: {done[0]['title']}"))
    return out


HEALTH_TTL = 20   # every open page and the push watcher share one result; a finished job clears it


def shared_health(env=None):
    return cached("health", HEALTH_TTL, lambda: health_checks(env or env_read()))


gb = sysstats.gb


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
                      "settings for the server and for each user.", {"open": 8096, "path": "/web/index.html#!/dashboard", "label": "Open Emby"},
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
    out = []
    restart = lambda s: {"job": f"restart {s}", "label": f"Restart {sysstats.nice(s)}"}
    rewire = {"job": "wire", "label": "Re-apply settings"}

    status_paths = {"sonarr": "/api/v3/system/status", "radarr": "/api/v3/system/status",
                    "prowlarr": "/api/v1/system/status", "emby": "/emby/System/Info",
                    "seerr": "/api/v1/status", "bazarr": "/api/system/status"}

    def aio_answers():
        try:
            return requests.get(APPS["aiostreams"] + "/api/v1/sabnzbd/api", timeout=T, params={
                "mode": "version", "output": "json", "apikey": f"arr:{env.get('ARR_CLIENT_PASSWORD', '')}"}).ok
        except requests.RequestException:
            return False
    got = parallel({**{name: (lambda n=name, p=path: get_json(n, p, env)) for name, path in status_paths.items()},
                    "aiostreams": aio_answers})
    up = {"aiostreams": got["aiostreams"]}
    for name in status_paths:
        js = got[name]
        up[name] = js is not None
        ver = (js or {}).get("version") or (js or {}).get("Version") or ((js or {}).get("data") or {}).get("bazarr_version")
        out.append(check("Apps", name.capitalize(), "ok" if js is not None else "fail",
                         f"version {ver}" if ver else ("" if js is not None else "not answering"),
                         None if js is not None else restart(name), todo=f"{name.capitalize()} isn't answering"))
    out.append(check("Apps", "AIOStreams", "ok" if up["aiostreams"] else "fail",
                     "answers Sonarr and Radarr" if up["aiostreams"] else "not answering",
                     None if up["aiostreams"] else restart("aiostreams"), todo="AIOStreams isn't answering"))

    def arr_checks(name):
        """Sonarr's or Radarr's part of the chain: its checks, and what it warns about itself."""
        out = []
        label = name.capitalize()
        fs = get_json(name, "/api/v3/filesystem?path=/mnt/aiostreams/usenet/completed/&allowFoldersWithoutTrailingSlashes=true", env)
        mounted = isinstance(fs, dict) and "directories" in fs
        out.append(check("Streaming chain", f"{label} sees the AIOStreams library", "ok" if mounted else "fail",
                         "" if mounted else "new downloads can't reach the library until it's back", None if mounted else restart("aiostreams"),
                         todo=f"{label} can't see the AIOStreams library"))
        clients = get_json(name, "/api/v3/downloadclient", env, []) or []
        client = next((c for c in clients if c.get("name") == "AIOStreams"), None)
        if not client:
            out.append(check("Streaming chain", f"{label} → AIOStreams", "fail", f"{label} isn't set up to download through AIOStreams", rewire,
                             todo=f"{label} can't download through AIOStreams"))
        else:
            try:
                r = call(name, "/api/v3/downloadclient/test", env, "POST", json=client, timeout=20)
                good = r.ok
            except requests.RequestException:
                good = False
            out.append(check("Streaming chain", f"{label} → AIOStreams", "ok" if good else "fail",
                             f"{label} can download through AIOStreams" if good else f"{label} can't reach AIOStreams to download", None if good else restart("aiostreams"),
                             todo=f"{label} can't download through AIOStreams"))
        roots = get_json(name, "/api/v3/rootfolder", env, []) or []
        good = bool(roots) and all(r.get("accessible") for r in roots)
        out.append(check("Streaming chain", f"{label} library folder", "ok" if good else "fail",
                         ", ".join(r.get("path", "") for r in roots) if good else "the folder is missing or can't be opened", None if good else rewire,
                         todo=f"{label} can't open its library folder"))
        return out, [h.get("message", "") for h in get_json(name, "/api/v3/health", env, []) or []]

    app_warnings = {}
    for name, (rows, msgs) in parallel({n: (lambda n=n: arr_checks(n)) for n in ("sonarr", "radarr") if up[n]}).items():
        out += rows
        app_warnings[name.capitalize()] = msgs

    out += namefix_checks()
    out += cutcheck_checks()

    if up["prowlarr"]:
        idx = get_json("prowlarr", "/api/v1/indexer", env, []) or []
        st = get_json("prowlarr", "/api/v1/indexerstatus", env, []) or []
        names = {i["id"]: i.get("name") for i in idx}
        out.append(check("Search", "Indexers", "ok" if idx else "warn",
                         f"{len(idx)} in Prowlarr" if idx else "None yet, so nothing can be searched.",
                         None if idx else {"go": "settings/indexers", "label": "Add an indexer"}, todo="No indexer is set up yet"))
        if not idx:   # Sonarr and Radarr say the same four ways; the line above covers it
            app_warnings = {k: [m for m in v if not m.startswith("No indexers available")] for k, v in app_warnings.items()}
        for s in st:
            if s.get("disabledTill"):
                out.append(check("Search", f"Indexer {names.get(s.get('indexerId'), '?')}", "warn",
                                 f"Prowlarr paused it after errors, until {s['disabledTill'][:16].replace('T', ' ')}",
                                 todo=f"Indexer {names.get(s.get('indexerId'), '?')} is paused"))

    # what Sonarr/Radarr report themselves: one line per app
    for label, msgs in app_warnings.items():
        if msgs:
            out.append(check("Warnings", f"{label} reports", "warn", msgs[0] + (f" (and {len(msgs) - 1} more)" if len(msgs) > 1 else ""),
                             {"open": {"Sonarr": 8989, "Radarr": 7878}[label], "path": "/system/status", "label": f"Open {label}"}, todo=f"{label} has a warning"))

    if up["emby"]:
        libs = get_json("emby", "/emby/Library/VirtualFolders", env, []) or []
        out.append(check("Playback", "Emby libraries", "ok" if len(libs) >= 2 else "fail",
                         ", ".join(l.get("Name", "") for l in libs) or "missing", None if len(libs) >= 2 else rewire, todo="Emby's libraries are missing"))
    if up["seerr"]:
        pub = get_json("seerr", "/api/v1/settings/public", env, {}) or {}
        good = pub.get("initialized") and pub.get("mediaServerType") == 3
        out.append(check("Playback", "Seerr signed in through Emby", "ok" if good else "fail", "", None if good else rewire,
                         todo="Nobody can sign in to Seerr with their Emby login"))
    if up["emby"]:
        out += quality_cap_check(env)
    if up["bazarr"]:
        prov = ((get_json("bazarr", "/api/system/settings", env, {}) or {}).get("general") or {}).get("enabled_providers") or []
        out.append(check("Playback", "Subtitle providers", "ok" if prov else "warn", ", ".join(prov) or "none", None if prov else rewire, todo="Bazarr has no subtitle provider"))

    if env.get("IPTV") == "yes":
        try:
            m3u = requests.get(APPS["dispatcharr"] + "/output/m3u", timeout=T).text
            n = m3u.count("#EXTINF")
            out.append(check("Live TV", "Dispatcharr channels", "ok" if n else "warn",
                             f"{n} channel(s) for Emby" if n else "None yet. Pick the channels you want in Dispatcharr.",
                             None if n else {"open": 9191, "label": "Open Dispatcharr"}, todo="No live TV channels are picked yet"))
            tuners = (get_json("emby", "/emby/System/Configuration/livetv", env, {}) or {}).get("TunerHosts") or []
            tuner = any("dispatcharr" in (t.get("Url") or "") for t in tuners)
            out.append(check("Live TV", "Emby's tuner", "ok" if tuner else "fail", "Emby gets its channels from Dispatcharr" if tuner else "Emby isn't set up to get channels from Dispatcharr",
                             None if tuner else rewire, todo="Emby doesn't get its live TV from Dispatcharr"))
            if not env.get("DISPATCHARR_API_KEY"):
                out.append(check("Live TV", "Live TV in Dojo", "warn",
                                 "Dojo can't see what's playing through Dispatcharr yet.",
                                 {"go": "settings/livetv", "label": "Connect"}, todo="Dojo can't see live TV yet"))
        except requests.RequestException:
            out.append(check("Live TV", "Dispatcharr", "fail", "not answering", restart("dispatcharr"), todo="Dispatcharr isn't answering"))

    behind = login_behind()
    if behind:
        who = " and ".join(behind)
        out.append(check("Apps", "Your password", "warn", f"{who} still {'has' if len(behind) == 1 else 'have'} the one from before. "
                         "If trying again doesn't help, set the new one there by hand.", {"job": "wire", "label": "Try again"},
                         todo=f"{who} didn't take your new password"))

    hs = host_status()
    out += host_check(hs)
    if hs is None or not hs.get("auto"):
        out.append(check("Server", "Security updates", "warn", "Not automatic yet. Updating ninjarr sets them up.",
                         {"job": "update", "label": "Update"}, todo="Security updates aren't automatic yet"))
    elif hs.get("reboot_required"):
        pk = ", ".join(hs.get("reboot_packages") or [])
        out.append(check("Server", "Security updates", "warn", "A restart finishes a security update" + (f" ({pk})" if pk else "") + ".",
                         {"job": "reboot", "label": "Restart now"}, todo="The server needs a restart"))
    else:
        out.append(check("Server", "Security updates", "ok", "installed automatically"
                         + (f", last on {datetime.fromtimestamp(hs['last_update']).strftime('%d %b')}" if hs.get("last_update") else "")))

    gpu = (hs or {}).get("gpu")
    if gpu:
        name = {"intel": "Intel", "amd": "AMD"}.get(gpu, gpu)
        if not hs.get("gpu_ready"):
            # the restart button is on the line about the security update, when there is one
            need = {"job": "update", "label": "Update"} if not hs.get("reboot_required") else None if hs.get("auto") else {"job": "reboot", "label": "Restart now"}
            out.append(check("Server", "Hardware transcoding", "warn",
                             f"The {name} GPU's driver loads after a restart." if hs.get("reboot_required")
                             else f"An {name} GPU is here, but without a driver. Updating ninjarr installs it.", need,
                             todo=f"Emby can't use the {name} GPU yet"))
        elif not hs.get("emby_gpu"):
            out.append(check("Server", "Hardware transcoding", "warn", f"The {name} GPU is ready, but Emby doesn't have it yet.",
                             {"job": "apply", "label": "Give it to Emby"}, todo=f"Emby can't use the {name} GPU yet"))
        else:
            enc = get_json("emby", "/emby/System/Configuration/encoding", env, {}) if up.get("emby") else {}
            off = (enc or {}).get("HardwareAccelerationMode") == 0
            out.append(check("Server", "Hardware transcoding", "warn" if off else "ok",
                             f"Emby has the {name} GPU, but hardware acceleration is off in its Transcoding settings." if off
                             else f"Emby transcodes on the {name} GPU",
                             {"open": 8096, "path": "/web/index.html#!/transcoding", "label": "Open Emby"} if off else None,
                             todo=f"Emby doesn't use the {name} GPU"))
    out.append(memory_check(hs))
    out += sysstats.checks(STATE, hs, check)
    du = shutil.disk_usage(DATA)
    pct = round(du.used * 100 / du.total)
    note, full_in = sysstats.disk_note(STATE)
    conv = sysstats.conversion_mb(STATE) or 0
    out.append(check("Server", "Disk", "ok" if pct < 90 and (full_in is None or full_in > 14) else "warn",
                     f"{pct}% full" + (f" ({gb(conv)} of that is Emby converting what's being watched; it clears by itself)" if conv >= 1024 else "")
                     + f", {du.free // 2**30} GB free" + (f" · {note}" if note else ""),
                     {"go": "server", "label": "Details"} if full_in is not None and full_in <= 14 else None,
                     todo=f"The disk is {pct}% full" if pct >= 90 else "The disk is filling up"))
    backups = list_backups(env)
    if not backups and backup_path(env) is None:
        # kept in a folder Dojo can't see (BACKUP_DIR elsewhere): the host notes each one it makes
        try:
            m = re.search(r"ninjarr-(\d{8}-\d{6})\.tar\.gz", (STATE / "last-backup").read_text())
            t = datetime.strptime(m.group(1), "%Y%m%d-%H%M%S").timestamp() if m else None
        except (OSError, ValueError):
            t = None
        if t:
            backups = [{"mtime": t, "when": datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M")}]
    if not backups:
        out.append(check("Server", "Backups", "warn", "none yet", {"job": "backup", "label": "Back up now"}, todo="There's no backup yet"))
    else:
        age, nightly = (time.time() - backups[0]["mtime"]) / 86400, env.get("BACKUP_SCHEDULE") != "off"
        late = nightly and age > 2
        out.append(check("Server", "Backups", "warn" if late else "ok", f"last one {backups[0]['when']}" + ("" if nightly else ", the nightly backup is off"),
                         {"job": "backup", "label": "Back up now"} if late else None, todo=f"No backup for {int(age)} days"))
    dr = drive_state(env)
    if dr is not None:
        good = dr["ok"] is True and dr["last_ok"] and time.time() - dr["last_ok"] <= 2 * 86400
        when_ok = datetime.fromtimestamp(dr["last_ok"]).strftime("%Y-%m-%d %H:%M") if dr["last_ok"] else None
        detail = (f"last copy {when_ok}, {dr['count']} there" if good
                  else (dr["message"] or "no copy yet") + (f" · last good copy {when_ok}" if when_ok else ""))
        out.append(check("Server", "Google Drive", "ok" if good else "warn", detail,
                         None if good else {"go": "server", "label": "Backups"},
                         todo="The last backup isn't on Google Drive"))
    return out
