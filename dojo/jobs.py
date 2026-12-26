"""Jobs: what Dojo asks the host for (lib/jobs.sh runs them and checks every request again), and how far they are."""
import os
import re
import secrets
from datetime import datetime

from flask import Blueprint, abort, jsonify, request

from common import BACKUP_NAME, DRIVE_NAME, JOBS, SERVICES, _cache
from versions import UPSTREAM

bp = Blueprint("jobs", __name__)

ALLOWED_JOBS = {"apply", "wire", "update", "backup", "doctor", "reboot", "settings", "fix-imports", "check-library",
                "drive-connect", "drive-finish", "drive-off"}


def queue_job(line):
    cmd = line.split()
    if not cmd or not (cmd[0] in ALLOWED_JOBS and len(cmd) == 1
                       or cmd[0] == "restart" and len(cmd) == 2 and cmd[1] in SERVICES
                       or cmd[0] in ("restore", "delete-backup") and len(cmd) == 2 and BACKUP_NAME.match(cmd[1])
                       or cmd[0] == "restore-drive" and len(cmd) == 2 and DRIVE_NAME.match(cmd[1])
                       or cmd[0] == "try-version" and len(cmd) == 3 and cmd[1] in UPSTREAM and re.fullmatch(r"[A-Za-z0-9._-]{1,64}", cmd[2])
                       or cmd[0] == "revert-version" and len(cmd) == 2 and cmd[1] in UPSTREAM
                       or cmd[0] in ("replace-file", "keep-file") and len(cmd) == 2 and re.fullmatch(r"[0-9a-f]{12}", cmd[1])
                       or cmd[0] in ("report-replace", "report-dismiss") and len(cmd) == 2 and re.fullmatch(r"[0-9a-f]{16}", cmd[1])
                       or cmd[0] == "debug" and len(cmd) == 3 and re.fullmatch(r"[A-Za-z0-9.]{1,100}", cmd[1])
                       and cmd[2] in ("24", "72", "168")):
        raise ValueError("not a job Dojo can ask for")
    if running_job():
        raise RuntimeError("another job is still running. Try again when it's done.")
    jid = datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
    q = JOBS / "queue"
    q.mkdir(parents=True, exist_ok=True)
    tmp = q / f".{jid}"
    tmp.write_text(line + "\n")
    os.replace(tmp, q / jid)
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
    info = job_info(jid, True, int(request.args.get("offset", 0)))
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
