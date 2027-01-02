"""Backups on the server and their encrypted copies on Google Drive (lib/backup.sh, lib/drive.sh)."""
import re
import time
from urllib.parse import parse_qs, urlsplit

from flask import Blueprint, abort, jsonify, request, send_file

import files
from common import BACKUP_NAME, DOJO_STATE, DRIVE_ID, DRIVE_NAME, DRIVE_SECRET, STATE, backup_path, drive_files, drive_json, drive_state, env_read, list_backups, setup_mode
from jobs import queue_job, running_job
from login import same

bp = Blueprint("backups", __name__)


def drive_auth():
    """Google's sign-in link while drive-connect's rclone waits for it (15 minutes)."""
    a = files.read_json(STATE / "drive" / "auth.json")
    if not str(a.get("url", "")).startswith("https://accounts.google.com/") or time.time() - (a.get("at") or 0) > 14 * 60:
        return None
    return {"url": a["url"], "until": a["at"] + 15 * 60}


@bp.post("/api/drive/app")
def api_drive_app():
    """The Google app to sign in with, for the next Connect: your own (Client ID and secret), or
    both empty for rclone's shared one. An empty secret with the same Client ID keeps the one there."""
    body = request.get_json(silent=True) or {}
    cid, secret = str(body.get("client_id", "")).strip(), str(body.get("client_secret", "")).strip()
    keeps = cid and not secret and cid == env_read().get("DRIVE_CLIENT_ID")
    if cid and not DRIVE_ID.match(cid):
        return jsonify(ok=False, message="That's not a Client ID. It looks like 123456789012-abc….apps.googleusercontent.com."), 400
    if (cid or secret) and not keeps and not DRIVE_SECRET.match(secret):
        return jsonify(ok=False, message="Paste the Client secret too. Google shows it next to the Client ID (GOCSPX-…)."), 400
    files.write(DOJO_STATE / "drive-app", f"{cid}\n{secret}\n", private=True)
    return jsonify(ok=True)


@bp.post("/api/drive/code")
def api_drive_code():
    """The address the browser landed on after Google's sign-in: its code goes to the host."""
    raw = str((request.get_json(silent=True) or {}).get("url", "")).strip()
    a = files.read_json(STATE / "drive" / "auth.json")
    if not a:
        return jsonify(ok=False, message="The sign-in ran out. Press Connect again."), 409
    q = parse_qs(urlsplit(raw).query) if "?" in raw else {}
    code, state = (q.get("code") or [""])[0], (q.get("state") or [""])[0]
    if q.get("error"):
        return jsonify(ok=False, message="Google says access wasn't allowed. Press Connect and allow it."), 400
    if not code or not re.fullmatch(r"[A-Za-z0-9/_.-]{10,512}", code):
        return jsonify(ok=False, message="That's not the address from after the sign-in. It starts with http://127.0.0.1:53682/ and has code= in it."), 400
    if not same(state, a.get("state", "")):
        return jsonify(ok=False, message="That address is from an older sign-in. Use the newest link above."), 400
    files.write(DOJO_STATE / "drive-code", code + "\n", private=True)
    try:
        return jsonify(ok=True, id=queue_job("drive-finish"))
    except (ValueError, RuntimeError) as e:
        return jsonify(ok=False, message=str(e)), 409


@bp.get("/api/drive/setup")
def api_drive_setup():
    """First-run setup on a fresh VM: Google Drive connected only to restore a backup from."""
    connected = (STATE / "drive" / "rclone.conf").is_file()
    return jsonify(auth=drive_auth(), connected=connected, files=drive_files(drive_json()) if connected else [],
                   client_id=env_read().get("DRIVE_CLIENT_ID", ""))


@bp.post("/api/drive/restore")
def api_drive_restore():
    """First-run setup: restore one of the backups on Drive with the passphrase typed here."""
    if not setup_mode():
        return jsonify(ok=False, message="This is for a new machine. Use Restore under Server → Backups."), 409
    body = request.get_json(silent=True) or {}
    name, pw = str(body.get("name", "")), str(body.get("passphrase", ""))
    if not DRIVE_NAME.match(name):
        return jsonify(ok=False, message="Pick a backup."), 400
    if name.endswith(".gpg") and not (0 < len(pw) <= 200) or "\n" in pw or "\r" in pw:
        return jsonify(ok=False, message="Type the passphrase for the backups on Drive."), 400
    if running_job():
        return jsonify(ok=False, message="Another job is still running. Try again when it's done."), 409
    files.write(DOJO_STATE / "drive-pass", pw + "\n", private=True)
    try:
        return jsonify(ok=True, id=queue_job(f"restore-drive {name}"))
    except (ValueError, RuntimeError) as e:
        (DOJO_STATE / "drive-pass").unlink(missing_ok=True)
        return jsonify(ok=False, message=str(e)), 409


@bp.get("/api/drive/passphrase")
def api_drive_passphrase():
    return jsonify(passphrase=env_read().get("DRIVE_PASSPHRASE", ""))


@bp.get("/api/backups")
def api_backups():
    env = env_read()
    return jsonify(backups=list_backups(env), visible=backup_path(env) is not None,
                   schedule=env.get("BACKUP_SCHEDULE", "daily"), keep=int(env.get("BACKUP_KEEP") or 7),
                   drive=drive_state(env), drive_auth=drive_auth())


@bp.get("/api/backups/<name>")
def api_backup_download(name):
    env = env_read()
    d = backup_path(env)
    if not BACKUP_NAME.match(name) or not d or not (d / name).is_file():
        abort(404)
    return send_file(d / name, as_attachment=True, download_name=name)
