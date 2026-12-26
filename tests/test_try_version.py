"""lib/versions.sh: a tried app version goes back only for what worked before it."""
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.parametrize("before,after,stays", [
    ([], [], True),
    ([], ["sonarr: not running (x:2) — docker logs sonarr"], False),
    (["Prowlarr → Sample: the indexer refused (HTTP 401) — open Prowlarr"], ["Prowlarr → Sample: the indexer refused (HTTP 429) — open Prowlarr"], True),
    (["Prowlarr → Sample: refused — open Prowlarr"], ["Prowlarr → Sample: refused — open Prowlarr", "Library: folder missing"], False),
])
def test_only_new_failures_count(tmp_path, before, after, stays):
    (tmp_path / "data/appdata/sonarr").mkdir(parents=True)
    (tmp_path / "versions.env").write_text("SONARR_TAG='1.0'\n")
    for n, lines in (("before", before), ("after", after)):
        (tmp_path / n).write_text("".join(f"{x}\n" for x in lines))
    out = subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; LOG="{tmp_path}/log"; ANIMATE=0; NINJARR_DATA="{tmp_path}/data"; TERM=dumb
. "{ROOT}/lib/ui.sh"; . "{ROOT}/lib/core.sh"; . "{ROOT}/lib/backup.sh"; . "{ROOT}/lib/doctor.sh"; . "{ROOT}/lib/versions.sh"
env_load() {{ ENV_KEYS=(TZ); TZ=UTC; }}; env_save() {{ :; }}; docker() {{ :; }}; app_up() {{ :; }}; shuriken() {{ :; }}
doctor() {{ D_FAILED=(); local f=$ROOT/after l; [[ -f "$ROOT/seen" ]] || f=$ROOT/before; touch "$ROOT/seen"
  while IFS= read -r l; do d_fail "$l"; done <"$f"; (( ${{#D_FAILED[@]}} == 0 )); }}
try_version sonarr 2.0"""], capture_output=True, text=True, check=False)
    assert (out.returncode == 0) is stays, out.stdout + out.stderr
    assert ("Sonarr runs 2.0" in out.stdout) is stays and ("going back to 1.0" in out.stdout) is not stays
    assert ("not working already" in out.stdout) is bool(before)
    assert not stays or not (tmp_path / ".state/tries/sonarr.failed.json").exists()
