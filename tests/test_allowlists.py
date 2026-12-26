"""What Dojo may ask the host for is written down twice on purpose: in Dojo (Python) and in the host's
bash, which checks every request again. The two lists must say the same."""
import ast
import re
import subprocess
from pathlib import Path

import common

ROOT = Path(__file__).resolve().parent.parent


def py_set(name):
    tree = ast.parse((ROOT / "dojo" / "jobs.py").read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == name for t in node.targets):
            return set(ast.literal_eval(node.value))
    raise AssertionError(f"{name} not found in dojo/jobs.py")


def bash(script):
    return subprocess.run(["bash", "-c", f'ROOT="{ROOT}"; . "{ROOT}/lib/core.sh"; . "{ROOT}/lib/jobs.sh"; {script}'],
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
