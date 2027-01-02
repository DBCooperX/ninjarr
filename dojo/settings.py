"""Settings: what the page shows, what a save changes in ninjarr.env, and which job makes it so."""
import json
import re
import time
from pathlib import Path

from flask import Blueprint, jsonify, request

from common import JOBS, env_read, env_write, login_behind, setup_mode
from jobs import job_info, queue_job, running_job
from login import same, sign_in
from probe import SITE_NAME, site_target

bp = Blueprint("settings", __name__)

LANGUAGES = ["German", "French", "Spanish", "Italian", "Dutch", "Portuguese", "Polish", "Swedish", "Danish",
             "Norwegian", "Finnish", "Czech", "Hungarian", "Turkish", "Russian", "Japanese", "Korean",
             "Chinese", "Greek", "English"]
_catalog = {}


def catalog():
    if not _catalog:
        here = Path(__file__).parent / "catalog"
        for name, key in (("providers.json", "providers"), ("indexers.json", "indexers")):
            try:
                _catalog[key] = json.loads((here / name).read_text())[key]
            except (OSError, ValueError, KeyError):
                _catalog[key] = []
    return _catalog


@bp.get("/api/catalog")
def api_catalog():
    return jsonify(catalog())


def settings_view(env):
    providers = json.loads(env.get("USENET_PROVIDERS") or "[]")
    indexers = json.loads(env.get("INDEXERS") or "[]")
    return {
        "setup": setup_mode(env),
        "admin_user": env.get("ADMIN_USER", ""),
        "tz": env.get("TZ", ""),
        "providers": [{k: p.get(k) for k in ("host", "port", "tls", "username", "maxConnections", "isBackup")}
                      | {"has_password": bool(p.get("password"))} for p in providers],
        # main providers on one priority share the load; different priorities mean "in order"
        "usenet_balanced": len({p.get("priority", 0) for p in providers if not p.get("isBackup")}) <= 1,
        "indexers": [{"name": i.get("name"), "url": i.get("url"), "preset": i.get("preset", ""), "apiPath": i.get("apiPath", "/api"),
                      "has_key": bool(i.get("apikey"))} for i in indexers],
        "language": env.get("PREFERRED_LANGUAGE", "German"),
        "require_language": env.get("REQUIRE_LANGUAGE", "no") == "yes",
        "wait_minutes": int(env.get("LANGUAGE_WAIT_MINUTES") or 0),
        # a language set by hand (or in the terminal) that isn't on the list stays selectable, so saving
        # another setting never quietly switches the language off
        "languages": LANGUAGES + ([env.get("PREFERRED_LANGUAGE")] if env.get("PREFERRED_LANGUAGE", "none").lower() != "none"
                                 and env.get("PREFERRED_LANGUAGE") not in LANGUAGES else []),
        "opensubtitles_user": env.get("OPENSUBTITLES_USER", ""),
        "has_opensubtitles_pass": bool(env.get("OPENSUBTITLES_PASS")),
        "iptv": env.get("IPTV", "no") == "yes",
        "iptv_type": env.get("IPTV_TYPE", ""),
        "iptv_url": env.get("IPTV_URL", ""),
        "iptv_user": env.get("IPTV_USER", ""),
        "has_iptv_pass": bool(env.get("IPTV_PASS")),
        "has_dispatcharr_key": bool(env.get("DISPATCHARR_API_KEY")),
        "auto_reboot": env.get("AUTO_REBOOT", "no") == "yes",
        "iptv_epg_url": env.get("IPTV_EPG_URL", ""),
        "iptv_max_streams": int(env.get("IPTV_MAX_STREAMS") or 1),
        "discord_webhook": env.get("DISCORD_WEBHOOK", ""),
        "domain": env.get("DOMAIN", ""),
        "acme_email": env.get("ACME_EMAIL", ""),
        "dojo_https": env.get("DOJO_HTTPS", "no") == "yes",
        "backup_keep": int(env.get("BACKUP_KEEP") or 7),
        "backup_schedule": env.get("BACKUP_SCHEDULE", "daily"),
        "sites": [{"host": x.get("host", ""), "target": x.get("target", ""), "home_only": x.get("home_only") is True}
                  for x in proxy_sites(env)],
        "reports": env.get("REPORTS", "no") == "yes",
        "auto_replace": env.get("AUTO_REPLACE", "yes") != "no",
        "text_subtitles": env.get("TEXT_SUBTITLES", "yes") != "no",
        "full_quality": env.get("FULL_QUALITY", "yes") != "no",
        "login_behind": login_behind(),
    }


def proxy_sites(env):
    try:
        sites = json.loads(env.get("PROXY_SITES") or "[]")
    except ValueError:
        return []
    return [x for x in sites if isinstance(x, dict)] if isinstance(sites, list) else []


@bp.get("/api/settings")
def api_settings():
    return jsonify(settings_view(env_read()))


def new_password(pw):
    """The rules for ninjarr's password: Emby's and Seerr's logins face the internet with it, and it's
    stored in single quotes (ninjarr.env) and in a comma list (AIOStreams)."""
    if len(pw) < 12 or re.search(r"[,'\n]", pw) or pw != pw.strip():
        raise ValueError("password: 12+ characters, no comma or apostrophe, no space at either end")
    return pw


@bp.post("/api/password")
def api_password():
    """Changes the one login: Dojo takes it at once, the host sets it in every app (lib/core.sh, login_before)."""
    b = request.get_json(silent=True) or {}
    env = env_read()
    if setup_mode(env):
        return jsonify(ok=False), 404
    if running_job():
        return jsonify(ok=False, message="A job is still running. Try again when it's done."), 409
    if not same(b.get("current", ""), env.get("ADMIN_PASSWORD", "\0")):
        time.sleep(1)
        return jsonify(ok=False, message="The current password isn't right."), 400
    try:
        pw = new_password(str(b.get("new", "")))
    except ValueError as e:
        return jsonify(ok=False, message=f"The new {e}."), 400
    if same(pw, env.get("ADMIN_PASSWORD", "")):
        return jsonify(ok=False, message="That's already your password."), 400
    env_write({"ADMIN_PASSWORD": pw})
    sign_in(env_read())       # this device stays signed in; every other one signs in with the new password
    try:
        return jsonify(ok=True, id=queue_job("apply"))
    except RuntimeError:
        return jsonify(ok=False, message="Dojo has the new password. Another job started just now, so the apps get it when you press Re-apply under Server → Tools."), 409


def text(form, key, default=""):
    return str(form.get(key) or default).strip()


def whole(form, key, default, what, low=0, high=99999):
    try:
        return min(high, max(low, int(form.get(key) or default)))
    except (TypeError, ValueError):
        raise ValueError(f"{what} has to be a whole number") from None


def build_updates(b, env):
    """Turns the settings form into ninjarr.env values; raises ValueError with a readable message."""
    yes = lambda on: "yes" if on else "no"
    compact = lambda rows: json.dumps(rows, separators=(",", ":"))
    domain = re.sub(r"^https?://", "", text(b, "domain").lower()).strip("/")
    if domain and not re.fullmatch(r"^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}", domain):
        raise ValueError("that doesn't look like a domain (e.g. example.com)")
    mail = text(b, "acme_email") if domain else ""
    if domain and "@" not in mail:
        raise ValueError("with a domain, an e-mail for Let's Encrypt is needed")
    hook = text(b, "discord_webhook")
    if hook and not hook.startswith("https://discord.com/api/webhooks/"):
        raise ValueError("a Discord webhook starts with https://discord.com/api/webhooks/")
    language = text(b, "language", "none")
    if language.lower() == "none":
        language = "none"
    elif language not in LANGUAGES and language != env.get("PREFERRED_LANGUAGE"):
        raise ValueError("pick a language from the list")
    only = bool(b.get("require_language")) and language != "none"
    subtitles = text(b, "opensubtitles_user")

    u = {"USENET_PROVIDERS": compact(providers_from(b, env)), "INDEXERS": compact(indexers_from(b, env)),
         "PREFERRED_LANGUAGE": language, "REQUIRE_LANGUAGE": yes(only),
         "LANGUAGE_WAIT_MINUTES": "0" if only else str(whole(b, "wait_minutes", 0, "the wait for your language")),
         "OPENSUBTITLES_USER": subtitles, "OPENSUBTITLES_PASS": b.get("opensubtitles_pass") or (env.get("OPENSUBTITLES_PASS", "") if subtitles else ""),
         **livetv_from(b, env), "DISCORD_WEBHOOK": hook, "DOMAIN": domain, "ACME_EMAIL": mail,
         "BACKUP_KEEP": str(whole(b, "backup_keep", 7, "the number of backups to keep", 1, 60)),
         "BACKUP_SCHEDULE": "off" if b.get("backup_schedule") == "off" else "daily"}
    # the setup pages don't have these: left as they are
    for field in ("dojo_https", "auto_reboot", "reports", "auto_replace", "text_subtitles", "full_quality"):
        if field in b:
            u[field.upper()] = yes(b.get(field) and (domain or field != "dojo_https"))
    if "sites" in b:
        u["PROXY_SITES"] = compact(sites_from(b, domain))
    if setup_mode(env):  # the login is set once, here; the time zone can change any time (below)
        user = text(b, "admin_user")
        if not re.fullmatch(r"[A-Za-z0-9._-]+", user):
            raise ValueError("username: letters, digits, dot, dash and underscore only")
        u |= {"ADMIN_USER": user, "ADMIN_PASSWORD": new_password(b.get("admin_password") or "")}
    if tz := text(b, "tz"):
        if not re.fullmatch(r"^[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+){0,2}", tz):
            raise ValueError("pick a time zone from the list")
        u["TZ"] = tz
    return u


def providers_from(b, env):
    """The usenet providers. A password left empty keeps the one saved for that server."""
    saved, out, mains = {p.get("host"): p for p in json.loads(env.get("USENET_PROVIDERS") or "[]")}, [], 0
    for n, p in enumerate(b.get("providers") or [], start=1):
        host = text(p, "host")
        if not host:
            continue
        old, backup = saved.get(host, {}), bool(p.get("isBackup")) and n > 1
        # sharing the load: every main provider on priority 0; in order: 0, 1, 2 … (backups after them)
        priority = 100 + n if backup else 0 if b.get("usenet_balanced", True) else mains
        mains += not backup
        out.append({"id": f"p{n}", "name": old.get("name") or host, "host": host, "port": whole(p, "port", 563, f"{host}: the port", 1, 65535),
                    "tls": bool(p.get("tls", True)), "username": text(p, "username"), "password": p.get("password") or old.get("password", ""),
                    "maxConnections": whole(p, "maxConnections", 20, f"{host}: the number of connections", 1), "priority": priority,
                    "isBackup": backup, "enabled": True})
    if not out:
        raise ValueError("add at least one usenet provider")
    return out


def indexers_from(b, env):
    """The indexers. A key left empty keeps the one saved for that address."""
    saved, out = {i.get("url"): i for i in json.loads(env.get("INDEXERS") or "[]")}, []
    for i in b.get("indexers") or []:
        url = text(i, "url").rstrip("/")
        if not url:
            continue
        entry = {"name": text(i, "name", url), "url": url, "apikey": i.get("apikey") or saved.get(url, {}).get("apikey", "")}
        preset, api_path = text(i, "preset"), text(i, "apiPath", "/api")
        if preset and any(c["name"] == preset for c in catalog()["indexers"]):
            entry["preset"] = preset            # Prowlarr's own definition for this indexer
        if api_path != "/api" and re.fullmatch(r"/[A-Za-z0-9/_-]{1,40}", api_path):
            entry["apiPath"] = api_path
        out.append(entry)
    return out


def livetv_from(b, env):
    if not b.get("iptv"):
        return {"IPTV": "no"}            # the login stays, for turning it on again
    kind, url = text(b, "iptv_type"), text(b, "iptv_url").rstrip("/")
    if kind not in ("xtream", "m3u", ""):
        raise ValueError("unknown IPTV type")
    if kind and not url:
        raise ValueError("Live TV: the provider URL is missing")
    login = kind == "xtream"
    return {"IPTV": "yes", "IPTV_TYPE": kind, "IPTV_URL": url, "IPTV_USER": text(b, "iptv_user") if login else "",
            "IPTV_PASS": b.get("iptv_pass") or env.get("IPTV_PASS", "") if login else "",
            "IPTV_EPG_URL": text(b, "iptv_epg_url") if kind == "m3u" else "",
            "IPTV_MAX_STREAMS": str(whole(b, "iptv_max_streams", 1, "Live TV: the number of streams", 1))}


def sites_from(b, domain):
    """Other web apps Caddy serves too: each its own address, and where it runs."""
    taken, out = {f"{x}.{domain}" for x in ("emby", "request", "stream", "dojo", "help")}, []
    for x in b.get("sites") or []:
        host = re.sub(r"^https?://", "", text(x, "host").lower()).strip("/")
        if not host and not text(x, "target"):
            continue                        # an empty row
        target = site_target(x.get("target"))
        problem = f"'{host or '(empty)'}' isn't a web address (e.g. wiki.example.org)" if not SITE_NAME.fullmatch(host) \
            else f"{host} is already in use" if host in taken \
            else f"{host} needs where it runs as address:port (e.g. 192.168.1.50:8080)" if not target \
            else f"{host}: localhost would be Caddy itself. Use the machine's address on your network" if re.match(r"(https://)?(localhost|127\.)", target) else None
        if problem:
            raise ValueError(f"other web apps: {problem}")
        taken.add(host)
        out.append({"host": host, "target": target, "home_only": bool(x.get("home_only"))})
    if out and not domain:
        raise ValueError("other web apps need a domain under Away from home")
    return out


# What a changed setting needs. These only have to reach ninjarr.env (the next check reads them there) …
JUST_SAVED = {"AUTO_REPLACE", "BACKUP_KEEP", "TEXT_SUBTITLES", "FULL_QUALITY"}
# … and these are set in the apps, over their own APIs. Everything else changes a container or the server itself.
IN_THE_APPS = {"INDEXERS", "REQUIRE_LANGUAGE", "LANGUAGE_WAIT_MINUTES", "OPENSUBTITLES_USER", "OPENSUBTITLES_PASS", "DISCORD_WEBHOOK",
               "IPTV_TYPE", "IPTV_URL", "IPTV_USER", "IPTV_PASS", "IPTV_EPG_URL", "IPTV_MAX_STREAMS", "DISPATCHARR_API_KEY"}
UNSET = {"AUTO_REPLACE": "yes", "TEXT_SUBTITLES": "yes", "FULL_QUALITY": "yes", "BACKUP_KEEP": "7", "BACKUP_SCHEDULE": "daily", "PROXY_SITES": "[]"}      # what a setting missing from ninjarr.env means


def job_for(updates, env):
    """The lightest job that applies these settings: settings, wire or apply."""
    if setup_mode(env):
        return "apply"
    def plain(v):
        try:
            return json.loads(v) if v[:1] in "[{" and v else v
        except ValueError:
            return v
    changed = {k for k, v in updates.items() if plain(env.get(k) or UNSET.get(k, "no" if v == "no" else "")) != plain(v)}
    # one that didn't go through may have left more undone than what changed now
    done = [job_info(d.name) for d in sorted(JOBS.glob("2*"), reverse=True)[:20]] if JOBS.exists() else []
    last = next((j for j in done if j and j["cmd"] in ("apply", "wire", "update")), None)
    if last and last["status"] == "failed":
        return "apply"
    # the report page's container knows the language, too
    apps = IN_THE_APPS | ({"PREFERRED_LANGUAGE"} if updates.get("REPORTS", env.get("REPORTS")) != "yes" else set())
    return "settings" if changed <= JUST_SAVED else "wire" if changed <= JUST_SAVED | apps else "apply"


@bp.post("/api/settings")
def api_settings_save():
    b = request.get_json(silent=True) or {}
    env = env_read()
    if running_job():
        return jsonify(ok=False, message="A job is still running. Try again when it's done."), 409
    try:
        updates = build_updates(b, env)
        job = job_for(updates, env)
        env_write(updates)
    except (ValueError, TypeError) as e:
        return jsonify(ok=False, message=str(e)), 400
    try:
        jid = queue_job(job)
    except RuntimeError:     # a job started in the meantime: the settings wait for the next one
        return jsonify(ok=False, message="Saved. Another job started just now, so they're applied when you press Save and apply again after it."), 409
    return jsonify(ok=True, id=jid, job=job)
