import time

import sysstats

H = 3600


def system_rows(path, rows):
    path.write_text("".join("\t".join(str(x) for x in r) + "\n" for r in rows))


def mem_row(t, mb, rx):
    return {"t": t, "mb": mb, "cpu": 1.0, "rx": rx, "tx": rx}


def test_reads_old_and_new_system_lines(tmp_path):
    t = time.time()
    system_rows(tmp_path / "system.tsv", [
        [t - 600, 5, 9000, 0, 0, 0, 50000, 200000, 0, 10, 20],             # before 1.6.0: 11 columns
        [t - 300, 6, 9000, 0, 0, 0, 80000, 200000, 0, 30, 40, 30000],      # 1.6.0: Emby's conversion files
    ])
    rows = sysstats.read_system(tmp_path)
    assert rows[0]["conv"] is None and rows[1]["conv"] == 30000
    assert rows[1]["dused"] == 80000


def test_conversion_files_dont_look_like_the_disk_filling_up():
    t0 = time.time() - 3 * 86400
    rows = []
    for i in range(3 * 24 * 12):                    # three days, every 5 minutes
        t = t0 + i * 300
        evening = 19 <= (i * 5 // 60) % 24 <= 23
        conv = 30000 if evening else 0                # 30 GB on each evening, gone by night
        rows.append({"t": t, "dused": 56000 + conv, "dsize": 240000, "conv": conv})
    assert sysstats.disk_trend(rows)["state"] == "steady"
    assert sysstats.disk_trend([{**r, "conv": None} for r in rows])["per_day"] != 0


def test_emby_falling_back_after_a_conversion_is_no_restart():
    t0 = time.time() - 3 * 86400
    rows = [mem_row(t0 + i * 300, 2500 if i % 48 < 6 else 400, 1000 + i) for i in range(3 * 288)]
    assert sysstats.app_trend(rows, 6144)["state"] == "steady"


def test_a_restart_starts_the_count_again():
    t0 = time.time() - 3 * 86400
    rows = [mem_row(t0 + i * 300, 400, 1000 + i) for i in range(3 * 288)]
    rows[-12:] = [mem_row(r["t"], 400, i) for i, r in enumerate(rows[-12:])]   # network counter back at 0
    assert sysstats.app_trend(rows, 6144)["state"] == "collecting"


def test_steady_growth_is_found():
    t0 = time.time() - 4 * 86400
    rows = [mem_row(t0 + i * 300, 500 + i * 300 / 86400 * 200, 1000 + i) for i in range(4 * 288)]   # +200 MB a day
    tr = sysstats.app_trend(rows, 2048)
    assert tr["state"] == "growing" and 180 <= tr["per_day"] <= 220


def checks_on(tmp_path, monkeypatch, live, rows):
    monkeypatch.setattr(sysstats, "live", lambda: live)
    system_rows(tmp_path / "system.tsv", rows)
    return sysstats.checks(tmp_path, {}, lambda g, label, status, detail="", fix=None: {"label": label, "status": status})


def test_a_healthy_server_adds_no_rows(tmp_path, monkeypatch):
    t = time.time()
    rows = [[t - i * 300, 4, 17000, 0, 0.01, 0, 56000, 240000, 0, 1, 1, 0] for i in range(288)]
    assert checks_on(tmp_path, monkeypatch, {"wait_some": 0.0, "swap_mb": 4096, "swap_used_mb": 0}, rows) == []


def test_swap_held_all_day_warns(tmp_path, monkeypatch):
    t = time.time()
    rows = [[t - i * 300, 4, 500, 3000, 0.5, 0, 56000, 240000, 0, 1, 1, 0] for i in range(288)]
    out = checks_on(tmp_path, monkeypatch, {"wait_some": 0.5, "swap_mb": 4096, "swap_used_mb": 3000}, rows)
    assert [c["label"] for c in out] == ["Swap"] and out[0]["status"] == "warn"


def test_traffic_counts_a_counter_that_restarted(tmp_path):
    rows = [{"t": 0, "rx": 100, "tx": 10}, {"t": 300, "rx": 150, "tx": 20}, {"t": 600, "rx": 30, "tx": 5}]
    assert sysstats.transferred(rows, 0) == {"in": 80, "out": 15}
