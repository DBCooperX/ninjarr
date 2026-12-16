"""The Caddyfile ninjarr writes (lib/host.sh write_caddyfile) and how the stack publishes its ports."""
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def caddyfile(tmp_path, **env):
    (tmp_path / ".state" / "caddy").mkdir(parents=True)
    script = f'''set -euo pipefail
ROOT="{tmp_path}"; ok() {{ :; }}; warn() {{ echo "$*" >&2; }}; info() {{ :; }}
eval "$(sed -n '/^write_caddyfile()/,/^# ═/p' "{ROOT}/lib/host.sh" | sed '$d')"
write_caddyfile'''
    base = {"DOMAIN": "example.org", "ACME_EMAIL": "a@example.org", "PATH": "/usr/bin:/bin"}
    subprocess.run(["bash", "-c", script], env={**base, **env}, check=True, capture_output=True, text=True)
    return (tmp_path / ".state" / "caddy" / "Caddyfile").read_text()


def sites(text):
    return dict(re.findall(r"^(\S+\.example\.org) \{\n(.*?)^\}", text, re.S | re.M))


def test_every_site_is_logged_and_https_only_and_aiostreams_dojo_stay_home(tmp_path):
    text = caddyfile(tmp_path, DOJO_HTTPS="yes", REPORTS="yes",
                     PROXY_SITES='[{"host":"wiki.example.org","target":"10.0.0.5:8080","home_only":true},'
                                 '{"host":"dnd.example.org","target":"10.0.0.6:80"}]')
    s = sites(text)
    assert set(s) == {"emby.example.org", "request.example.org", "stream.example.org", "dojo.example.org",
                      "help.example.org", "wiki.example.org", "dnd.example.org"}
    assert all("import site" in b for b in s.values())
    home = {h for h, b in s.items() if "import home_only" in b}
    assert home == {"stream.example.org", "dojo.example.org", "wiki.example.org"}
    assert "Strict-Transport-Security" in text and "replace api_key REDACTED" in text


def test_help_name_cannot_be_taken_by_another_web_app(tmp_path):
    text = caddyfile(tmp_path, REPORTS="yes", PROXY_SITES='[{"host":"help.example.org","target":"10.0.0.5:80"}]')
    assert text.count("help.example.org {") == 1


def test_every_port_is_published_on_ipv4_only():
    # over IPv6 Docker's own proxy hands the visit on with a home-network address
    stack = (ROOT / "compose" / "stack.yml").read_text()
    ports = re.findall(r'"([^"]*:\d+(?:/udp)?)"', "\n".join(l for l in stack.splitlines() if "ports:" in l))
    assert ports and all(p.startswith("0.0.0.0:") for p in ports)
