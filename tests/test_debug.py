"""lib/debug.sh: the title pattern and the cleaning that makes its report safe to paste."""
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib" / "debug.sh"


def bash(script, stdin=""):
    return subprocess.run(["bash", "-c", f'. "{LIB}"\n{script}'], input=stdin, capture_output=True, text=True, check=True).stdout


def test_the_pattern_finds_a_title_however_it_is_written():
    pat = bash('dbg_pattern "Firefly Wedding S01E10"')
    names = ["Firefly.Wedding.S01E10.Conviction.1080p", "Firefly Wedding - S01E10 - Conviction.mkv",
             "firefly_wedding_s01e10", "Firefly.Wedding.2026.S01E10.German", "Firefly Wedding (2026) - S01E10"]
    got = bash(f'grep -ciE -- "{pat}"', "\n".join(names + ["Firefly.Wedding.S01E07", "Other.Show.S01E10"]) + "\n")
    assert got.strip() == str(len(names))
    assert bash('''dbg_pattern "Bob's Burgers"''') and bash(f'grep -ciE -- "$(dbg_pattern "Bob\'s Burgers")"', "Bobs.Burgers.S01E01\n").strip() == "1"


def test_keys_passwords_mail_and_public_addresses_are_blanked():
    env = '''ENV_KEYS=(SONARR_API_KEY ADMIN_PASSWORD DOMAIN USENET_PROVIDERS TZ)
SONARR_API_KEY=abcdef0123456789; ADMIN_PASSWORD='pa(ss)+w|rd'; DOMAIN=media.example.org; TZ=Europe/Zurich
USENET_PROVIDERS='[{"host":"news.provider.example","username":"someone","password":"s3cr3tpw"}]'
'''
    text = ("key abcdef0123456789 pw pa(ss)+w|rd at https://media.example.org from 84.12.33.4 lan 192.168.1.5\n"
            "news.provider.example someone s3cr3tpw mail me@example.com ?apikey=zzzzzz999 Europe/Zurich\n")
    out = bash(env + "dbg_scrub", text)
    for secret in ("abcdef0123456789", "pa(ss)+w|rd", "media.example.org", "84.12.33.4", "news.provider.example",
                   "someone", "s3cr3tpw", "me@example.com", "zzzzzz999"):
        assert secret not in out
    assert "192.168.1.5" in out and "Europe/Zurich" in out
