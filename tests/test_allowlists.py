"""What Dojo may ask the host for is written down twice on purpose: in Dojo (Python) and in the host's
bash, which checks every request again. The two lists must say the same."""
import ast
import re
import shlex
import subprocess
from pathlib import Path

import common
import jobs

ROOT = Path(__file__).resolve().parent.parent


def py_set(name):
    tree = ast.parse((ROOT / "dojo" / "jobs.py").read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == name for t in node.targets):
            return set(ast.literal_eval(node.value))
    raise AssertionError(f"{name} not found in dojo/jobs.py")


def bash(script):
    return subprocess.run(["bash", "-c", f'ROOT="{ROOT}"; for l in core backup drive versions jobs; do . "{ROOT}/lib/$l.sh"; done; {script}'],
                          capture_output=True, text=True)


def test_settings_dojo_may_change_are_the_same_on_both_sides():
    out = bash('printf "%s\\n" "${DOJO_KEYS[@]}"').stdout.split()
    assert set(out) == common.DOJO_KEYS


def test_every_plain_job_dojo_queues_is_one_the_host_runs():
    for job in sorted(py_set("ALLOWED_JOBS")):
        r = bash(f"job_command {job}")
        assert r.returncode == 0 and r.stdout.strip(), f"lib/jobs.sh refuses '{job}', which Dojo queues"


def test_services_dojo_may_restart_are_the_same_on_both_sides():
    out = bash('printf "%s" "$JOB_SERVICES"').stdout.split()
    assert set(out) == set(common.SERVICES)


def test_the_host_runs_no_plain_job_dojo_doesnt_know():
    jobs = (ROOT / "lib" / "jobs.sh").read_text()
    plain = set(re.search(r"^\s+(wire\|[a-z|-]+)\)", jobs, re.M).group(1).split("|")) | {"apply", "settings"}
    assert plain == py_set("ALLOWED_JOBS")


def test_jobs_that_name_something_are_checked_the_same_on_both_sides(tmp_path):
    (tmp_path / "ninjarr-20260101-033000.tar.gz").touch()          # the host also looks whether that backup is there
    good = ["restart emby", "restore ninjarr-20260101-033000.tar.gz", "delete-backup ninjarr-20260101-033000.tar.gz", "restore-drive ninjarr-20260101-033000.tar.gz.gpg",
            "try-version sonarr 4.0.1", "revert-version sonarr", "replace-file 0123456789ab", "keep-file 0123456789ab", "report-replace 0123456789abcdef",
            "report-dismiss 0123456789abcdef", "debug c29tZSBmaWxt 24"]
    assert {line.split()[0] for line in good} == set(jobs.JOBS_WITH)
    bad = ["", "restart", "restart nginx", "restart emby emby", "backup now", "restore ../x.tar.gz", "restore-drive x", "try-version sonarr", "try-version sonarr a;b",
           "replace-file 0123", "report-replace 0123456789ab", "debug c29t 25", "debug $(id) 24", "rm -rf"]
    for line in good + bad:
        host = bash(f"BACKUP_DIR='{tmp_path}'; job_command {shlex.quote(line)} >/dev/null")
        assert jobs.allowed(line) == (host.returncode == 0) == (line in good), line


def test_every_job_has_words_in_dojo():
    """The job window's title; a job without one would only say "Working"."""
    js = (ROOT / "dojo" / "static" / "jobs.js").read_text()
    table = re.search(r"^const JOBS = \{\n(.*?)^\};", js, re.M | re.S)[1]
    known = {a or b for a, b in re.findall(r"""(?:"([\w-]+)"|\b([\w-]+)): (?=["(\w])""", table)}
    assert {j.split()[0] for j in py_set("ALLOWED_JOBS")} | set(jobs.JOBS_WITH) <= known


def test_every_page_script_is_loaded():
    page = (ROOT / "dojo" / "templates" / "index.html").read_text()
    there = {p.name for p in (ROOT / "dojo" / "static").glob("*.js")} - {"report.js", "sw.js"}
    assert set(re.findall(r"static/([\w-]+\.js)", page)) == there
