"""Jobs: what Dojo asks the host for (lib/jobs.sh runs them and checks every request again), and how far they are."""
import re
import secrets
from datetime import datetime

from flask import Blueprint, abort, jsonify, request

import files
import web
from common import BACKUP_NAME, DRIVE_NAME, JOBS, SERVICES, _cache
from versions import UPSTREAM

bp = Blueprint("jobs", __name__)

# the jobs that are one word, and the ones that name something, with what each word after them may be
ALLOWED_JOBS = {"apply", "wire", "update", "backup", "doctor", "reboot", "settings", "fix-imports", "check-library",
                "drive-connect", "drive-finish", "drive-off"}
BACKUP, FILE, REPORT = BACKUP_NAME.pattern, r"^[0-9a-f]{12}$", r"^[0-9a-f]{16}$"
VERSIONED = f"^({'|'.join(UPSTREAM)})$"
JOBS_WITH = {"restart": [f"^({'|'.join(SERVICES)})$"], "restore": [BACKUP], "delete-backup": [BACKUP], "restore-drive": [DRIVE_NAME.pattern],
             "try-version": [VERSIONED, r"^[A-Za-z0-9._-]{1,64}$"], "revert-version": [VERSIONED],
             "replace-file": [FILE], "keep-file": [FILE], "report-replace": [REPORT], "report-dismiss": [REPORT],
             "debug": [r"^[A-Za-z0-9.]{1,100}$", "^(24|72|168)$"]}


def allowed(line):
    cmd, *args = line.split() or [""]
    shapes = JOBS_WITH.get(cmd, [] if cmd in ALLOWED_JOBS else None)
    return shapes is not None and len(shapes) == len(args) and all(re.fullmatch(p, a) for p, a in zip(shapes, args))


def queue_job(line):
    if not allowed(line):
        raise ValueError("not a job Dojo can ask for")
    if running_job():
        raise RuntimeError("another job is still running. Try again when it's done.")
    jid = datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
    files.write(JOBS / "queue" / jid, line + "\n")
    return jid


def job_info(jid, with_log=False, offset=0):
    try:
        return _job_info(jid, with_log, offset)
    except OSError:          # the host's runner just took it from the queue or pruned it: look again
        return {"id": jid, "cmd": "", "status": "queued", "log": "", "offset": offset}


def _job_info(jid, with_log, offset):
    d = JOBS / jid
    if (JOBS / "queue" / jid).exists():
        return {"id": jid, "cmd": (JOBS / "queue" / jid).read_text().strip(), "status": "queued", "log": "", "offset": 0}
    if not d.is_dir():
        return None
    def read(n):
        try:
            return (d / n).read_text().strip()
        except OSError:
            return ""
    info = {"id": jid, "cmd": read("cmd"), "status": read("status") or "starting",
            "started": read("started"), "finished": read("finished")}
    if with_log and (d / "log").exists():
        data = (d / "log").read_bytes()
        # whole lines only while it runs, so a colour code or a multi-byte character is never cut in two
        end = len(data) if info["status"] in ("ok", "failed") else data.rfind(b"\n") + 1
        end = max(end, offset)
        info["log"] = data[offset:end].decode("utf-8", "replace")
        info["offset"] = end
    return info


def running_job():
    queue = JOBS / "queue"
    if queue.exists() and any(not p.name.startswith(".") for p in queue.iterdir()):
        return True
    for f in JOBS.glob("*/status") if JOBS.exists() else []:
        try:
            if f.read_text().strip() == "running":
                return True
        except OSError:
            pass
    return False


@bp.get("/api/jobs")
def api_jobs():
    ids = []
    if JOBS.exists():
        ids = [p.name for p in (JOBS / "queue").glob("*") if not p.name.startswith(".")] if (JOBS / "queue").exists() else []
        ids += sorted((p.name for p in JOBS.iterdir() if p.is_dir() and p.name != "queue"), reverse=True)[:20]
    return jsonify([j for j in (job_info(i) for i in ids) if j])


@bp.get("/api/jobs/<jid>")
def api_job(jid):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", jid):
        abort(404)
    info = job_info(jid, True, web.number("offset", 0))
    if info and info.get("status") in ("ok", "failed"):
        _cache.pop("health", None)   # a fix just ran: the next look should see its effect
    return jsonify(info) if info else (jsonify(ok=False), 404)


@bp.post("/api/jobs")
def api_job_new():
    body = request.get_json(silent=True) or {}
    try:
        return jsonify(ok=True, id=queue_job(str(body.get("cmd", ""))))
    except (ValueError, RuntimeError) as e:
        return jsonify(ok=False, message=str(e)), 409
