"""lib/debug.sh: the title pattern and the cleaning that makes its report safe to paste."""
import json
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
    assert bash('''dbg_pattern "Bob's Burgers"''') and bash('grep -ciE -- "$(dbg_pattern "Bob\'s Burgers")"', "Bobs.Burgers.S01E01\n").strip() == "1"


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


SONARR = '[{"title":"The Lord of the Rings: The Rings of Power","tvdbId":367506,"tmdbId":84773,"alternateTitles":[{"title":"LOTR Rings of Power"}]},{"title":"Firefly Wedding","tvdbId":1}]'
RADARR = '[{"title":"Angry Birds","originalTitle":"The Angry Birds Movie","tmdbId":153518,"alternateTitles":[{"title":"Angry Birds - Der Film"}]},{"title":"The Lord of the Rings: The Fellowship of the Ring","tmdbId":120}]'
EMBY = ('{"Items":[{"Type":"Series","Name":"Der Herr der Ringe: Die Ringe der Macht","ProviderIds":{"Tvdb":"367506"}},'
        '{"Type":"Movie","Name":"Der Herr der Ringe: Die Gefährten","ProviderIds":{"Tmdb":"120"}}]}')


def resolve(name, *folders, tmp_path=None):
    import tempfile
    d = Path(tempfile.mkdtemp())
    for k, v in (("emby", EMBY), ("sonarr", SONARR), ("radarr", RADARR)):
        (d / k).write_text(v)
    args = " ".join(f"'{f}'" for f in folders)
    return bash(f"dbg_resolve '{name}' '{d}/emby' '{d}/sonarr' '{d}/radarr' {args}").splitlines()


def test_a_german_english_or_release_name_finds_every_name_of_the_title():
    german = resolve("Der Herr der Ringe Die Ringe der Macht")
    assert "The Lord of the Rings: The Rings of Power" in german and "LOTR Rings of Power" in german
    assert "Der Herr der Ringe: Die Ringe der Macht" in resolve("The.Lord.of.the.Rings.The.Rings.of.Power")
    assert "The Lord of the Rings: The Fellowship of the Ring" in resolve("Der Herr der Ringe Die Gefaehrten")
    assert "The Angry Birds Movie" in resolve("Angry Birds (2016)")
    # a release name: the library folder its link is filed under leads to the rest
    assert "Der Herr der Ringe: Die Ringe der Macht" in resolve("der herr", "The Lord of the Rings - The Rings of Power")
    assert resolve("Nothing Like It") == [] and bash("dbg_resolve x /nonexistent /dev/null /dev/null") == ""
    # the other Lord of the Rings titles don't come along
    assert not any("Fellowship" in n for n in resolve("The Lord of the Rings The Rings of Power"))


def test_each_name_is_looked_for_with_the_episode():
    assert bash('dbg_split "Der Herr der Ringe: Die Ringe der Macht S03E03"') == "Der Herr der Ringe: Die Ringe der Macht\t S03E03\n"
    assert bash('dbg_split "Some.Movie.2016"') == "Some.Movie.2016\t\n"
    pat = bash('dbg_patterns "Der Herr der Ringe Die Ringe der Macht S03E03" "The Lord of the Rings: The Rings of Power" "Die Brücke"')
    names = ["The Lord of the Rings - The Rings of Power - S03E03 - The Secret Fire.mkv",
             "der.herr.der.ringe.die.ringe.der.macht.s03e03.german.dl.2160p-grp.mkv", "Die.Bruecke.S03E03", "Die Brücke S03E03"]
    got = bash(f'grep -ciE -- "{pat}"', "\n".join(names + ["The.Lord.of.the.Rings.The.Rings.of.Power.S03E04"]) + "\n")
    assert got.strip() == str(len(names))


def test_a_big_library_and_a_missing_app_still_give_the_names(tmp_path):
    # Sonarr's list on a real library is hundreds of KB: more than one argument may hold (128 KB)
    big = [{"title": f"Show {i}", "tvdbId": i + 10, "overview": "x" * 600} for i in range(400)]
    big.append({"title": "The Lord of the Rings: The Rings of Power", "tvdbId": 367506})
    (tmp_path / "sonarr").write_text(json.dumps(big))
    (tmp_path / "emby").write_text(EMBY)
    (tmp_path / "radarr").write_text("<html>502 Bad Gateway</html>")
    out = bash(f"set -Eeuo pipefail; dbg_resolve 'Der Herr der Ringe Die Ringe der Macht' '{tmp_path}/emby' '{tmp_path}/sonarr' '{tmp_path}/radarr'")
    assert "The Lord of the Rings: The Rings of Power" in out.splitlines()


PEOPLE = r'''curl() { case "${*: -1}" in
  */Users) echo '[{"Name":"mara"},{"Name":"Jo"}]' ;;
  */Devices) echo '{"Items":[{"Name":"Maras-iPhone","LastUserName":"mara"},{"Name":"Chrome Android"},{"Name":"Samsung Smart TV"},{"Name":"Living room"}]}' ;;
  *) return 22 ;; esac; }
ROOT=/nonexistent; ENV_KEYS=()
'''


def test_people_their_devices_and_ipv6_are_blanked(tmp_path):
    names = tmp_path / "names"
    names.write_text(bash(PEOPLE + "dbg_people"))
    assert set(names.read_text().split("\n")) == {"mara", "Maras-iPhone", "Living room", ""}
    text = ('User mara stopped from 2001:db8:4a::17 on Maras-iPhone\nMARA (Living room) on Chrome Android at 12:30:45, 192.168.1.5\n'
            'Tamara.2024.S01E01 at 2026-12-26 10:00:00 [fe80::1]\n')
    out = bash(PEOPLE + f'dbg_scrub "{names}"', text).splitlines()
    assert out == ["User <person> stopped from <ip> on <person>", "<person> (<person>) on Chrome Android at 12:30:45, 192.168.1.5",
                   "Tamara.2024.S01E01 at 2026-12-26 10:00:00 [fe80::1]"]


def test_no_answer_from_emby_is_said():
    r = subprocess.run(["bash", "-c", f'. "{LIB}"\ncurl() {{ return 7; }}; ROOT=/nonexistent; dbg_people'], capture_output=True, text=True)
    assert r.returncode == 1 and r.stdout == ""
