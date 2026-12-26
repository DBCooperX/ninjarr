"""lib/jobs.sh: a job cut off by a restart doesn't keep Dojo from handing in new ones."""
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib"


def settle(tmp, before=""):
    script = f'set -Eeuo pipefail; ROOT="{tmp}"; . "{LIB}/jobs.sh"\n{before}\njobs_settle_idle'
    subprocess.run(["bash", "-c", script], check=True, capture_output=True, text=True)


def job(tmp, name, status):
    d = tmp / ".state" / "jobs" / name
    d.mkdir(parents=True)
    (d / "status").write_text(status + "\n")
    (d / "log").write_text("half way\n")
    return d


def test_a_job_cut_off_is_settled(tmp_path):
    cut, done = job(tmp_path, "a", "running"), job(tmp_path, "b", "ok")
    settle(tmp_path)
    assert (cut / "status").read_text() == "failed\n" and "cut off" in (cut / "log").read_text()
    assert (done / "status").read_text() == "ok\n" and (done / "log").read_text() == "half way\n"


def test_a_job_that_really_runs_is_left_alone(tmp_path):
    d = job(tmp_path, "a", "running")
    lock = tmp_path / ".state" / "jobs" / ".lock"
    holder = subprocess.Popen(["bash", "-c", f'exec 9>"{lock}"; flock 9; echo held; sleep 20'], stdout=subprocess.PIPE, text=True)
    try:
        assert holder.stdout.readline() == "held\n"
        settle(tmp_path)
        assert (d / "status").read_text() == "running\n"
    finally:
        holder.kill()


def test_no_jobs_yet(tmp_path):
    settle(tmp_path)
