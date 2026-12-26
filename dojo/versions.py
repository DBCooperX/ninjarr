"""Versions: ninjarr's own, what an update would bring, and newer app versions than ninjarr tested.

ninjarr runs the versions in versions.env and moves them forward in its own releases, once they work
together. Dojo still shows when an app has published something newer, so you know."""
import json
import re
import time

import requests
from flask import Blueprint, jsonify, request

import upstream
from common import ENV_LINE, ROOT, STATE, _cache, cached, env_read
from stack import ts

bp = Blueprint("versions", __name__)


def ninjarr_version():
    try:
        m = re.search(r'^NINJARR_VERSION="([^"]+)"', (ROOT / "bootstrap.sh").read_text(), re.M)
        return m.group(1) if m else "?"
    except OSError:
        return "?"


def git_head():
    try:
        head = (ROOT / ".git/HEAD").read_text().strip()
        if head.startswith("ref: "):
            ref = ROOT / ".git" / head[5:]
            if ref.exists():
                return ref.read_text().strip()
            packed = (ROOT / ".git/packed-refs").read_text()
            m = re.search(rf"^([0-9a-f]{{40}}) {re.escape(head[5:])}$", packed, re.M)
            return m.group(1) if m else None
        return head
    except OSError:
        return None


def current_tags(env):
    """The version each app runs: versions.env, or the version tried in its place (ninjarr.env)."""
    tags = {}
    vf = ROOT / "versions.env"
    if vf.exists():
        for line in vf.read_text().splitlines():
            m = ENV_LINE.match(line)
            if m:
                tags[m.group(1).removesuffix("_TAG").lower()] = env.get(m.group(1)) or m.group(2)
    return tags


def news_for(head, tags, fresh=False):
    """whats_new for this copy, at most every 10 minutes (GitHub allows 60 calls an hour without a
    login), or every 30 seconds when someone presses "Check now"."""
    try:
        cfg = (ROOT / ".git/config").read_text()
    except OSError:
        return None
    m = re.search(r"url = https://github.com/([^/\s]+/[^/\s]+?)(?:\.git)?\s", cfg)
    if not (m and head):
        return None
    key = f"news-{head}"
    if fresh and time.time() - _cache.get(key, (0,))[0] > 30:
        _cache.pop(key, None)
    return cached(key, 600, lambda: whats_new(m.group(1), head, tags))


@bp.get("/api/versions")
def api_versions():
    env = env_read()
    tags = current_tags(env)
    head = git_head()
    news = news_for(head, tags, bool(request.args.get("fresh")))
    behind = news["behind"] if news else None
    tries = []
    for f in sorted((STATE / "tries").glob("*.json")) if (STATE / "tries").exists() else []:
        try:
            t = json.loads(f.read_text())
            tries.append({k: t.get(k) for k in ("app", "from", "to", "state", "when")})
        except (OSError, ValueError):
            pass
    trying = {t["app"]: t["to"] for t in tries if t["state"] in ("running", "trying")}
    # the list is from the last check: drop what an update or a try has caught up with since
    newer = [dict(u, running=tags[u["app"]]) for u in (_upstream["apps"] or [])
                if u["app"] in tags and trying.get(u["app"]) != u["newest"]
                and vkey(u["newest"]) > vkey(tags[u["app"]])]
    return jsonify(ninjarr=ninjarr_version(), commit=(head or "")[:7], update_available=behind, images=tags,
                   news=news if behind else None, upstream=newer, tries=tries)


UPSTREAM = upstream.REPOS
vkey = upstream.vkey
_upstream = {"t": 0, "apps": None}


def check_upstream():
    """Every 6 hours, and right away when the versions in use change (an update, a try): not on
    every settings save. A failure is logged and tried again later; the thread never ends."""
    seen = None
    while True:
        try:
            tags = current_tags(env_read())
            if tags != seen:
                seen, out = tags, []
                for app_, repo in UPSTREAM.items():
                    cur = tags.get(app_)
                    if not cur or cur == "latest":
                        continue
                    try:
                        new = upstream.newest(repo, cur, pages=30)
                    except Exception:        # a registry hiccup skips this app until the next look
                        continue
                    if new:
                        out.append({"app": app_, "running": cur, "newest": new})
                _upstream.update(t=time.time(), apps=out)
        except Exception as e:
            print(f"newer-versions check: {type(e).__name__}: {e}", flush=True)
        for _ in range(6 * 60):
            time.sleep(60)
            if current_tags(env_read()) != seen:
                break
        else:
            seen = None              # 6 hours passed: look again even if nothing changed here


TRAILER = re.compile(r"^(Co-Authored-By|Claude-Session|Signed-off-by|https://claude\.ai/)", re.I)


def whats_new(repo, head, tags):
    """What an update would bring: the changes since this copy (each commit's title and its
    explanation), the new ninjarr version, and which apps move to another version."""
    gh = {"Accept": "application/vnd.github+json"}
    try:
        r = requests.get(f"https://api.github.com/repos/{repo}/commits/main", timeout=8, headers=gh)
        if not r.ok:
            return None
        latest = r.json()
    except (requests.RequestException, ValueError):
        return None
    if latest.get("sha") == head:
        return {"behind": False}
    out = {"behind": True, "sha": latest.get("sha"), "changes": [], "version": None, "apps": []}
    try:
        c = requests.get(f"https://api.github.com/repos/{repo}/compare/{head}...{latest['sha']}", timeout=8, headers=gh)
        if c.status_code != 404 and not c.ok:
            return None                 # rate limit or an outage: couldn't check, say so
        commits = c.json().get("commits", []) if c.ok else None
    except (requests.RequestException, ValueError):
        return None
    if commits is None:      # 404: this copy's commit isn't on GitHub: the latest change alone
        commits = [latest]
    for cm in reversed(commits[-30:]):
        lines = [l for l in (cm.get("commit", {}).get("message") or "").splitlines() if not TRAILER.match(l.strip())]
        title = lines[0].strip() if lines else ""
        body = "\n".join(lines[1:]).strip()
        out["changes"].append({"title": title, "body": re.sub(r"\s*\n\s*(?!-)", " ", body)[:1200],
                               "when": ts(cm.get("commit", {}).get("committer", {}).get("date"))})
    try:
        raw = f"https://raw.githubusercontent.com/{repo}/{latest['sha']}"
        b = requests.get(f"{raw}/bootstrap.sh", timeout=8)
        m = re.search(r'^NINJARR_VERSION="([^"]+)"', b.text, re.M) if b.ok else None
        out["version"] = m.group(1) if m else None
        v = requests.get(f"{raw}/versions.env", timeout=8)
        if v.ok:
            for line in v.text.splitlines():
                mm = ENV_LINE.match(line)
                if mm:
                    app_ = mm.group(1).removesuffix("_TAG").lower()
                    if app_ in tags and tags[app_] != mm.group(2):
                        out["apps"].append({"app": app_, "from": tags[app_], "to": mm.group(2)})
    except requests.RequestException:
        pass
    return out
