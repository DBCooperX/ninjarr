"""A made-up ninjarr folder for the browser tests and the README pictures: settings, a week of the
server's numbers, a month of plays, repairs, reports and backups. No real names, no real library."""
import json
import os
import shutil
import time
from pathlib import Path
from random import Random

from apps import FILMS, IN_EMBY, MISSING, SHOWS, STORY

REPO = Path(__file__).resolve().parents[2]
NOW = time.time()
DAY = 86400
LOGIN = ("admin", "sample-password-1")
SETUP_CODE = "123456"
# app: usual memory, ceiling (MB)
APPS = {"aiostreams": (1500, 4096), "emby": (900, 6144), "sonarr": (420, 2048), "radarr": (390, 2048), "seerr": (310, 2048), "prowlarr": (210, 1024),
        "bazarr": (260, 2048), "dojo": (90, 1024), "caddy": (40, 512), "reports": (45, 256)}
SETTINGS = {
    "TZ": "Europe/Berlin", "NINJARR_DATA": "/opt/ninjarr", "ADMIN_USER": LOGIN[0], "ADMIN_PASSWORD": LOGIN[1], "PREFERRED_LANGUAGE": "German", "REQUIRE_LANGUAGE": "no",
    "LANGUAGE_WAIT_MINUTES": "0", "IPTV": "no", "DOMAIN": "example.org", "ACME_EMAIL": "admin@example.org", "DOJO_HTTPS": "yes", "REPORTS": "yes", "AUTO_REBOOT": "no",
    "SONARR_API_KEY": "a", "RADARR_API_KEY": "b", "PROWLARR_API_KEY": "c", "EMBY_API_KEY": "d", "BAZARR_API_KEY": "e", "ARR_CLIENT_PASSWORD": "f",
    "USENET_PROVIDERS": json.dumps([{"id": "p1", "name": "Sample Usenet", "host": "news.example.org", "port": 563, "tls": True, "username": "me", "password": "secret",
                                     "maxConnections": 40, "priority": 0, "isBackup": False, "enabled": True}]),
    "INDEXERS": json.dumps([{"name": "Sample Indexer", "url": "https://indexer.example.com", "apikey": "k"}, {"name": "Second Indexer", "url": "https://second.example.org", "apikey": "k"}])}
VIEWERS = [("guest", "u1", "Living room TV", "Emby for Samsung"), ("kids", "u2", "Kids' tablet", "Emby for Android"), ("admin", "u3", "Chrome", "Emby Web"), ("sam", "u4", "iPad", "Emby for iOS")]


def tsv(f, rows):
    f.write_text("".join("\t".join(map(str, r)) + "\n" for r in rows))


def new(root):
    """A server that isn't set up yet: only the time zone is known, and the code the terminal shows."""
    (root / ".state/jobs/queue").mkdir(parents=True)
    for f in ("bootstrap.sh", "versions.env"):
        shutil.copy(REPO / f, root)
    (root / "ninjarr.env").write_text("TZ='Europe/Berlin'\n")
    (root / ".state/setup-code").write_text(SETUP_CODE)


def fill(root, data, history):
    """ROOT is ninjarr's folder, DATA its data folder, HISTORY Dojo's history module."""
    new(root)
    (root / "ninjarr.env").write_text("".join(f"{k}='{v}'\n" for k, v in SETTINGS.items()))
    state, dice = root / ".state", Random(7)
    for d in (state / "reports/out", state / "dojo", data / "backups", data / "library/tv"):
        d.mkdir(parents=True)
    server(state, dice)
    plays(history, dice)
    repairs(state)
    for d in range(5):
        t = NOW - d * DAY - 40000
        f = data / "backups" / time.strftime("ninjarr-%Y%m%d-033012.tar.gz", time.localtime(t))
        f.write_bytes(b"x" * (4_200_000 + d * 3000))
        os.utime(f, (t, t))


def server(state, dice):
    (state / "host.json").write_text(json.dumps({
        "os": "Debian GNU/Linux 13 (trixie)", "kernel": "6.12.57-amd64", "uptime_s": 1300000, "last_update_packages": ["linux-image-amd64"], "auto_reboot": False,
        "last_check": NOW - 3600, "written": NOW, "auto": True, "reboot_required": True, "reboot_packages": ["linux-image-amd64"], "last_update": NOW - DAY,
        "lan_ip": "192.168.1.10", "gpu": "intel", "gpu_ready": True, "emby_gpu": True,
        "memory": {"total_mb": 16000, "available_mb": 9800, "oom": [], "apps": [{"name": a, "mb": mb, "limit_mb": top, "cpu": 3} for a, (mb, top) in APPS.items()]}}))
    n = 7 * 288         # every five minutes, for a week
    at = [int(NOW - (n - 1 - i) * 300) for i in range(n)]
    evening = [19 <= time.gmtime(t).tm_hour <= 22 for t in at]
    tsv(state / "system.tsv", ([t, 8 + dice.random() * 6 + 35 * e, 9800 - 1500 * e, 0, 0, 0, 21000 + i, 80000, i * 30_000_000, i * 20_000_000, 0] for i, (t, e) in enumerate(zip(at, evening))))
    tsv(state / "memory.tsv", ([t, a, round(mb * (.9 + dice.random() * .12) + (i * .12 if a == "bazarr" else 0)), round(dice.random() * 4, 1),
                                round(i * (20 if a in ("aiostreams", "emby") else .2), 1), round(i * (12 if a == "emby" else .2), 1)]
                               for a, (mb, _) in APPS.items() for i, t in enumerate(at)))


def episode(k, e):
    name = IN_EMBY.get(SHOWS[k], SHOWS[k])
    return {"kind": "episode", "title": f"{name} S01E{e:02d} — Part {e}", "grp": name, "group_id": f"g{k + 1}", "item_id": f"e{k}{e}", "season": 1, "episode": e, "runtime": 3000}


def plays(history, dice):
    c = history.connect()

    def played(i, viewer, t, seen, p, converted=False):
        user, uid, device, client = viewer
        p.update(id=str(i), user=user, user_id=uid, device=device, client=client, ip="192.168.1.2", via="usenet", method="transcoding" if converted else "direct play",
                 reasons="the bitrate is above the device's or connection's limit" if converted else "", src_res="2160p", stream_res="1080p" if converted else "2160p",
                 src_codec="HEVC", stream_codec="H264" if converted else "HEVC", bitrate=18000, audio="EAC3 5.1 ger", started=t, last=t + seen, watched=seen, paused=60, position=seen)
        c.execute(f"INSERT INTO plays ({','.join(p)}) VALUES ({','.join('?' * len(p))})", list(p.values()))

    for i in range(170):
        viewer = dice.choices(VIEWERS, [5, 4, 2, 2])[0]
        t = NOW - dice.random() * 30 * DAY
        t = min(t - (time.gmtime(t).tm_hour - dice.choice([17, 18, 19, 20, 21])) * 3600, NOW - 7200)      # in the evening
        if dice.random() < .75:
            k, e = dice.choices(range(12), [9, 7, 5, 5, 4, 3, 2, 2, 2, 1, 1, 0])[0], dice.randint(1, 10)
            p = episode(k, e)
        else:
            k = dice.choice([i for i in range(len(FILMS)) if i != MISSING])
            title, year = FILMS[k]
            p = {"kind": "movie", "title": title, "grp": f"{title} ({year})", "item_id": f"m{k + 1}", "year": year, "runtime": 6600}
        played(i, viewer, t, p["runtime"] * dice.choice([1, 1, 1, .97, .5, .2]), p, dice.random() < (.35 if viewer[0] == "kids" else .05))
    for i, (ago, seen) in enumerate([(52, 240), (28, 3000)]):      # apps.STORY: stopped, replaced, watched to the end
        played(f"story{i}", VIEWERS[0], NOW - ago * 3600, seen, episode(SHOWS.index(STORY[0]), STORY[1]))
    c.execute("UPDATE meta SET v=? WHERE k='since'", (str(NOW - 60 * DAY),))
    c.commit()


def repairs(state):
    """What ninjarr found and did: one file that waits for a decision, replaced ones, a viewer's report that needs an answer."""
    key = "ab" * 6
    tsv(state / "cutcheck.review", [(int(NOW - 20000), key, "/opt/ninjarr/library/tv/Copper Valley/Season 1/Copper Valley S01E05.mkv", "x", "breaks")])
    tsv(state / "cutcheck.verify", [(key, "unclear", int(NOW - 9000))])
    tsv(state / "cutcheck.tsv", ((int(NOW - d * DAY), app, "replaced", release, file, how) for d, app, release, file, how in [
        (1.2, "sonarr", "Midnight.Ferry.S01E02.German.2160p", "Midnight Ferry S01E02.mkv", "playback"), (3, "radarr", "Orbit.Nine.2022.German.2160p", "Orbit Nine.mkv", "report"),
        (6, "sonarr", "Northbound.S01.German.1080p", "Northbound S01E03.mkv", "playback"), (6, "sonarr", "Northbound.S01.German.1080p", "Northbound S01E04.mkv", "playback")]))
    tsv(state / "namefix.seen", [("sonarr", "stuck1", int(NOW - 5400), 0)])
    (state / "libcheck.json").write_text(json.dumps({
        "releases": 1450, "checked": 1310, "swept": 0, "due": 12, "last_night": 48, "degraded": 2, "parked": 9, "sized": 15, "at": NOW * 1000, "asked": None, "last_check": (NOW - 1800) * 1000,
        "repairs": [{"name": "The.Quiet.Division.S01E07.German.2160p.WEB-GRP", "state": "done", "reason": "degraded", "at": (NOW - 2 * DAY) * 1000},
                    {"name": "Low.Tide.S01E01.German.1080p.WEB-GRP", "state": "searched", "reason": "failed", "at": (NOW - 7200) * 1000}]}))
    for n, ago, name, kind, title, note, status, verdict in [
            (1, 5000, "kids", "wrong", "Paper Kingdoms S01E06", "this is a different episode", "waiting", "ask_admin"), (2, 90000, "sam", "stops", "Glasshouse S01E02", "", "done", "fine"),
            (3, 51.9 * 3600, "guest", "stops", f"{STORY[0]} S01E{STORY[1]:02d}", "freezes after a few minutes", "replaced", "damaged")]:
        (state / f"reports/out/{n}.json").write_text(json.dumps({"id": str(n) * 16, "at": int(NOW - ago), "name": name, "kind": kind, "title": title, "file": "x.mkv", "note": note,
                                                                 "status": status, "verdict": verdict, "findings": [],
                                                                 **({"replaced_at": int(NOW - ago + 900)} if status == "replaced" else {})}))
