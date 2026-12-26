// Library: are my files healthy and complete?
"use strict";

async function pageLibrary() {
  S.win = pref("period.library", "7d");
  if (!["24h", "7d", "30d"].includes(S.win)) S.win = "7d";
  const win = S.win;
  $("#pact").innerHTML = `<button class="btn" data-job="check-library" title="AIOStreams' full check starts over on every release, within 5 minutes. Takes a few hours; what's playing goes first.">Check whole library</button>`;
  $("#pact [data-job]").onclick = () => runJob("check-library");
  const head = `<div class="subnav end">${periodSeg(["24h", "7d", "30d"])}</div>`;
  poll(await draw(head + `<div class="sk-stack">${sk(80)}${sk(24, "24%")}${sk(220)}</div>`, async () => {
    const [T, d] = await Promise.all([collectTodos(), api(`/api/stack?window=${win}`)]);
    if (!d.flow) return null;
    return { html: head + libraryPage(d, T, win), bind(el, reload) {
      bindLibButtons(el); bindActions(el, reload); bindCharts(el);
      el.querySelectorAll("[data-w]").forEach(b => b.onclick = () => { setPref("period.library", b.dataset.w); pageLibrary(); });
      el.querySelectorAll("[data-lf]").forEach(b => b.onclick = () => { S.lf = b.dataset.lf; reload(); });
      const more = $("#ledmore", el); if (more) more.onclick = () => { S.ledAll = true; reload(); };
    } };
  }), 60000);
}

// every damaged copy in 30 days, however it was found, newest first; a season pack on one row
function fixedRows(fc) {
  const day = 86400, rows = [], App = x => x === "radarr" ? "Radarr" : "Sonarr";
  for (const r of fc.aio ? fc.aio.repairs : [])
    rows.push({ at: r.at || 0, name: r.name, files: [r.release], by: "AIOStreams' check", why: r.reason === "failed" ? "Gone from usenet" : "Parts missing",
      what: r.state === "done" ? `<span class="tag2 ok">Replaced</span>` : r.state === "failed" ? `<span class="tag2 meh">Couldn't be replaced</span>` : `<span class="tag2">Finding another copy</span>`,
      stuck: r.state === "failed" });
  for (const e of fc.events || []) {
    const by = { playback: "Playback, then full read", report: "Viewer report", you: "You" }[e.by];
    const r = rows.find(x => x.by === by && x.name === e.title && x.kind === e.state && Math.abs(x.at - e.at) < day);
    if (r) { r.files.push(e.file); continue; }
    rows.push({ at: e.at, name: e.title, files: [e.file], kind: e.state, by,
      why: { playback: "Broke while playing", report: "Checked and confirmed", you: "Replaced from Needs you" }[e.by],
      what: e.state === "replaced" ? `<span class="tag2 ok">Replaced</span>` : `<span class="tag2 meh" title="${App(e.app)} has no record of grabbing it; pick another release there with Interactive Search">Pick another in ${App(e.app)}</span>`,
      stuck: e.state !== "replaced" });
  }
  const KIND = { stops: "Stops or hangs", language: "Wrong language", wrong: "Wrong movie or episode" };
  for (const r of (fc.reports || []).filter(r => r.status !== "waiting"))
    rows.push({ at: r.at, name: r.title, by: `Viewer report (${esc(r.name)})`, why: KIND[r.kind] || "Reported", viewer: true, note: r.note, details: r.details && r.id,
      what: reportResult(r), stuck: ["manual", "failed"].includes(r.status) });
  return rows.sort((x, y) => y.at - x.at);
}
function reportResult(r) {
  const ok = t => `<span class="tag2 ok">${t}</span>`, meh = t => `<span class="tag2 meh">${t}</span>`, plain = t => `<span class="tag2">${t}</span>`;
  const scope = r.scope === "season" ? ` · season ${r.season ?? ""}` : r.scope === "series" ? " · whole series" : "";
  return ({ replaced: ok((r.by_admin ? "Replaced by you" : "Replaced") + scope), manual: meh("Pick another in Sonarr or Radarr"), dismissed: plain("Kept by you"),
    gone: plain("Already replaced"), failed: meh("Replace failed"), checking: plain("Being checked"),
    replacing: plain("Being replaced"), no_language: plain("No copy with the language yet, kept") }[r.status])
    || plain({ damaged: "Damaged, kept", fine: "File is fine, kept", language_missing: "No language, kept", language_none: "No copy with the language yet, kept", language_ok: "Language is there", unknown: "Couldn't tell" }[r.verdict] || "–");
}

function libraryPage(d, T, win) {
  const f = d.flow, L = d.library, H = d.healing, fc = T.fc;
  const span = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" }[win];
  const w = (x, of) => of && x ? Math.max(2, Math.round(100 * x / of)) : 0;
  const mins = m => m == null ? "–" : m < 2 ? "within a minute" : m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  const bar = (label, sub, val, of, cls = "") => `<div class="bar"><span class="label">${label}${sub ? `<small>${sub}</small>` : ""}</span>
      <span class="track"><span class="fill ${cls}" style="width:${w(val, of)}%"></span></span><span class="n">${val}</span></div>`;
  const pctTxt = (p, good, meh) => p == null ? "–" : `<span class="${p >= good ? "good" : p >= meh ? "meh" : "bad"}">${p}%</span>`;
  const P = L.plays, M = L.missing, broken = P ? P.degraded + P.dead : 0, missing = M.episodes + M.movies;
  const unsure = M.episodes == null || M.movies == null;       // Sonarr or Radarr didn't answer
  const lt = d.livetv;
  const ltNote = !lt || lt.ok ? "" : `<p class="note">${{ "no-key": "Connect Dojo to Dispatcharr in Settings → Live TV to see live TV in Dojo.",
      rejected: "Dispatcharr turned down Dojo's API key. Connect again in Settings → Live TV.", down: "Dispatcharr isn't answering." }[lt.reason] || ""}</p>`;
  const silent = d.no_answer.length ? `<p class="notice" role="status">${andList(d.no_answer)} ${d.no_answer.length === 1 ? "isn't" : "aren't"} answering, so what ${d.no_answer.length === 1 ? "it knows" : "they know"} is missing from this page. Dojo keeps asking.</p>` : "";
  if (!silent && !(f.requested || f.grabs || d.indexers.length || H.failed || L.files)) return `<div class="empty"><h3>Nothing in the library yet</h3>
    <p>Request something in Seerr. It shows up here as it moves through the stack.</p><p><a class="btn" href="${lanUrl(5055)}" target="_blank" rel="noopener">Open Seerr</a></p></div>`;

  // 1 · three numbers
  const good = P && P.files ? Math.floor(1000 * (P.files - broken) / P.files) / 10 : null;
  const tiles = `<div class="now">
      <div><b class="${good == null ? "" : broken ? "meh" : "good"}">${good == null ? "–" : `${good}%`}</b><span>${good == null ? "AIOStreams didn't answer, so whether files play well is unknown" : `of ${plural(P.files, "file")} play well`}</span></div>
      ${unsure ? `<div><b>${missing || "–"}</b><span>${missing ? "wanted but not found yet, maybe more" : "what's still missing is unknown right now"}</span></div>`
        : `<div><b class="${missing ? "meh" : "good"}">${missing || "✓"}</b><span>${missing ? "wanted but not found yet" : "nothing wanted is missing"}</span></div>`}
      <div><b>${f.requested ? `${f.available} / ${f.requested}` : "–"}</b><span>${f.requested ? `requests ready${f.minutes_to_play_median != null ? ` · usually ${mins(f.minutes_to_play_median)} after asking` : ""}` : `no requests in the last ${span}`}</span></div>
    </div>`;

  // 2 · what waits for you here
  const mine = T.list.filter(x => x.page === "library");
  const needs = mine.length ? `<div class="sec"><h2>Needs you</h2></div>${todoList(mine, false)}` : "";

  // 3 · one list of every bad copy and what came of it
  let ledger = "";
  if (fc) {
    const all = fixedRows(fc), lf = S.lf || "all";
    const shown = all.filter(r => lf === "all" || (lf === "viewers" ? r.viewer : r.stuck));
    const cut = S.ledAll ? shown : shown.slice(0, 12);
    const files = r => r.files && r.files.length > 1 ? ` <span class="muted small" title="${esc(r.files.join("\n"))}">· ${plural(r.files.length, "file")}</span>` : "";
    ledger = `<div class="sec"><h2>What ninjarr did ${helpBtn("checks")}</h2>
        ${all.length ? `<div class="seg sm" role="group" aria-label="Show">${[["all", "All"], ["viewers", "From viewers"], ["stuck", "Couldn't fix"]].map(([k, n]) => `<button data-lf="${k}" aria-pressed="${lf === k}">${n}</button>`).join("")}</div>` : ""}</div>
      ${cut.length ? `<div class="tablewrap"><table class="ledger cards"><thead><tr><th>When</th><th>Title</th><th>What was wrong</th><th>Found by</th><th>Result</th></tr></thead><tbody>
        ${cut.map(r => `<tr><td class="muted">${r.at ? esc(when(r.at)) : "–"}</td><td class="c-title"${r.files && r.files.length === 1 ? ` title="${esc(r.files[0])}"` : ""}>${toStory(r.name)}${files(r)}${r.note ? `<div class="muted small">“${esc(r.note)}”</div>` : ""}</td>
          <td class="muted" data-l="Problem">${r.why}</td><td class="muted" data-l="Found by">${r.by}</td><td>${r.what}${r.details ? ` <button class="btn plain small" data-details="${esc(r.details)}" title="Every app's logs on this title, with names, keys and addresses blanked out: paste it into a bug report or a chat">Copy details</button>` : ""}</td></tr>`).join("")}
        </tbody></table></div>${shown.length > cut.length ? `<p class="note"><button class="linkbtn" id="ledmore">Show all ${shown.length}</button></p>` : ""}`
        : `<p class="lead-s">${lf === "all" ? "No damaged copies in the last 30 days." : "Nothing here in the last 30 days."}</p>`}
      <p class="note">Every damaged or wrong copy that was found in the last 30 days, and what came of it. AIOStreams' check, playback (confirmed by a full read) and reports from viewers find them.${fc.reports_on ? "" : " The viewers' Report a problem page is off (Settings → Report a problem)."}</p>`;
  }

  // 4 · details, folded
  const notFound = missing || f.stuck.length ? fold("lib.missing", "Not found yet",
      `${[M.episodes && plural(M.episodes, "episode"), M.movies && plural(M.movies, "movie")].filter(Boolean).join(" and ") || "nothing missing"}${f.stuck.length ? ` · ${plural(f.stuck.length, "request")} waiting over 2 hours` : ""} · Sonarr and Radarr keep looking`, `
      ${missing ? `<div class="task"><div><h3>${[M.episodes && plural(M.episodes, "episode"), M.movies && plural(M.movies, "movie")].filter(Boolean).join(" and ")} aired or came out, but no release is found yet</h3><p>${titleList(M.titles)}</p></div>
        <div class="actions"><button class="btn" data-libs="sonarr/search-missing radarr/search-missing">Search now</button></div></div>` : ""}
      ${f.stuck.length ? `<div class="task"><div><h3>${plural(f.stuck.length, "request")} waiting over 2 hours</h3><p>${f.stuck.map(x => `${toStory(x.title)} <span class="meta">(${[x.by && esc(x.by), `${x.age_h} h`, x.link && src(x.link, `open in ${esc(x.link.app)}`)].filter(Boolean).join(", ")})</span>`).join(" · ")}<br>Usually nothing in your language or quality is out yet.</p></div></div>` : ""}`) : "";
  const healing = H.failed ? fold("lib.healing", "Downloads that failed", `${H.replaced} of ${H.failed} replaced by Sonarr and Radarr in ${span}${H.waiting_count ? ` · ${H.waiting_count} still missing` : ""}`, `
      <p class="lead-s">Releases that failed to download or vanished from usenet, and whether Sonarr and Radarr found another by themselves. A season pack counts once.</p>
      <div class="panel"><ul class="list">
        <li><span>Releases that failed</span><span class="count">${H.failed}</span></li>
        <li><span>Replaced by themselves</span><span class="count ${H.replaced === H.failed ? "good" : ""}">${H.replaced}</span></li>
        <li><span>Episodes and films still missing${H.waiting.length ? `<div class="small muted">${H.waiting.map(x => toStory(x.title)).join(", ")}</div>` : ""}</span><span class="count ${H.waiting_count ? "meh" : ""}">${H.waiting_count}</span></li>
      </ul></div>`) : "";
  return `${silent}${tiles}${needs}${ledger}
    <div class="sec"><h2>Details</h2></div><div class="foldlist">
    ${notFound}
    ${L.files ? libraryDetails(L, span) : ""}
    ${requestsFold(f, span, mins, bar)}
    ${d.indexers.length ? indexersFold(d, pctTxt) : ""}
    ${healing}
    ${fc ? checksFold(fc, P, broken) : ""}
    </div>${ltNote}`;
}

// the checks at work: AIOStreams' full check, the full reads, and files AIOStreams found damaged
function checksFold(d, P, broken) {
  const a = d.aio, day = 86400;
  const review = d.review || [], verified = d.verified || [];
  const pending = review.filter(r => r.check !== "unclear" && r.check !== "damaged");
  const relPct = a && a.releases ? Math.round(100 * Math.min(a.checked, a.releases) / a.releases) : null;
  const sweep = a && a.asked && a.at - a.asked < 14 * day;
  const rate = sweep && a.swept && a.at > a.asked ? a.swept / ((a.at - a.asked) / 3600) : 0;
  const eta = rate && a.swept < a.releases ? Math.max(1, Math.round((a.releases - a.swept) / rate)) : 0;
  const RESULT = { fine: "Played through: kept", replaced: "Broke: replaced", manual: `<span class="meh">Broke: pick another in Sonarr or Radarr</span>`,
    damaged: `<span class="meh">Broke: waits for you</span>`, unclear: `<span class="meh">Couldn't read to the end</span>` };
  const WHY = { zeros: "served zeros", breaks: "kept breaking at one spot", other: "broke" };
  const vn = k => verified.filter(v => v.result === k).length;
  const sum = [a && `AIOStreams checked ${plural(a.last_night, "release")} in 24 hours`,
    pending.length ? `${plural(pending.length, "file")} waiting for a full read` : "nothing waiting for a full read",
    d.paused === "off" ? "replacing: you decide" : ""].filter(Boolean).join(" · ");
  return fold("lib.checks", "Checks running", sum, `
    ${broken ? `<div class="task"><div><h3>${plural(broken, "file")} with parts missing or gone from usenet</h3><p>${P.items.map(x => `<span class="${x.dead ? "bad" : "meh"}">${toStory(x.title)}</span>`).join(" · ")}${P.more ? ` <span class="meta">and ${P.more} more</span>` : ""}<br>AIOStreams has them replaced by itself; Replace does it now.</p></div>
      <div class="actions"><button class="btn" data-libs="sonarr/replace-broken radarr/replace-broken" data-confirm="replace">Replace ${broken}</button></div></div>` : ""}
    <h3 class="sub">Full check, by AIOStreams</h3>
    ${a ? `<div class="wfacts">
      ${relPct != null ? `<span><b>${relPct}%</b> of ${plural(a.releases, "release")} fully checked${sweep && eta ? `, done in about ${plural(eta, "hour")}` : ""}</span>` : ""}
      <span><b>${a.last_night}</b> releases checked in the last 24 hours${a.last_check ? `, the last one ${esc(whenIn(a.last_check))}` : ""}; <b>${a.due}</b> waiting</span>
      ${a.degraded ? `<span>${plural(a.degraded, "release")} with a few parts missing still to be replaced: ${a.degraded === 1 ? "it plays" : "they play"}, skipping a few seconds</span>` : ""}
      ${a.parked ? `<span>${plural(a.parked, "replaced release")} no longer checked (kept in AIOStreams, marked damaged, so not offered again)</span>` : ""}
    </div>` : `<p class="lead-s">No numbers yet; they show up within 5 minutes.</p>`}
    <h3 class="sub">Broke while playing, then a full read, by ninjarr</h3>
    <div class="wfacts">
      ${pending.length ? pending.map(r => `<span>${toStory(r.title)} ${WHY[r.why] || WHY.other}: ${r.check === "reading" ? `being read now (since ${esc(whenIn(r.check_at))})` : "waits its turn (starts when nobody is watching)"}</span>`).join("") : `<span>Nothing waiting to be read.</span>`}
      ${verified.length ? `<span>In 30 days: ${plural(verified.length, "file")} read in full, ${vn("fine")} played through and stayed, ${vn("replaced") + vn("manual") + vn("damaged")} broke</span>` : ""}
      ${d.paused === "off" ? `<span>Damage found is not replaced by itself: it waits for you (Settings → Damaged copies).</span>` : ""}
    </div>
    ${verified.length ? `<div class="tablewrap"><table class="ptable"><thead><tr><th>When</th><th>File</th><th>Result</th><th>Took</th></tr></thead><tbody>
      ${verified.map(v => `<tr><td class="muted">${esc(when(v.at))}</td><td title="${esc(v.file)}">${toStory(v.title)}<div class="muted small">${esc(v.file)}</div></td><td>${RESULT[v.result]}</td><td class="muted">${v.seconds >= 60 ? `${Math.round(v.seconds / 60)} min` : `${v.seconds} s`}</td></tr>`).join("")}</tbody></table></div>` : ""}`);
}

function bindLibButtons(el) {
  el.querySelectorAll("[data-libs]").forEach(b => b.onclick = async () => {
    if (b.dataset.confirm === "replace" && !(await ask({ title: "Replace the broken files?",
        body: "Each release with missing parts or gone from usenet goes on Sonarr's or Radarr's blocklist, so it's never grabbed again. Its file is removed and a search starts for another release. Until one is found, the title shows under “Not found yet”.", ok: "Replace" }))) return;
    b.disabled = true;
    const rs = await Promise.all(b.dataset.libs.split(" ").map(x => api(`/api/library/${x}`, { method: "POST" }).catch(() => ({ ok: false }))));
    const ok = rs.every(r => r.ok);
    toast(ok ? (rs.map(r => r.message).filter(m => m && !/^(Nothing|Everything)/.test(m)).join(" ") || "Asked Sonarr and Radarr.") : (rs.find(r => !r.ok).message || "That didn't work."), ok ? "ok" : "fail");
    b.disabled = false;
  });
}

function requestsFold(f, span, mins, bar) {
  if (!f.requested && !f.grabs) return "";
  return fold("lib.requests", "Requests", f.requested ? `${f.available} of ${f.requested} ready · ${f.watched} watched` : `none in the last ${span}`, `
    ${f.requested ? `<div class="funnel" style="margin-top:14px">
      ${bar("Requested", `in ${at("Seerr", "/requests", "Seerr")}`, f.requested, f.requested)}
      ${bar("Ready to watch", `in ${at("Emby", "/web/index.html", "Emby")}`, f.available, f.requested, "ok")}
      ${bar("Watched", "played at least once", f.watched, f.requested, "ok")}
    </div>` : ""}
    <p class="note">In the last ${span} Sonarr and Radarr picked ${plural(f.grabs, "release")}: ${f.imports} landed in the library, ${f.failed} failed${f.minutes_to_play_worst != null ? `. The slowest request took ${mins(f.minutes_to_play_worst)}` : ""}.
      Full history in ${at("Sonarr", "/activity/history", "Sonarr")} and ${at("Radarr", "/activity/history", "Radarr")}.</p>`);
}
function indexersFold(d, pctTxt) {
  const top = d.indexers[0];
  return fold("lib.indexers", "Indexers", `${plural(d.indexers.length, "indexer")} · most from ${esc(top.indexer.replace(/ \(Prowlarr\)$/, ""))}`, `
    <div class="tablewrap"><table><thead><tr><th>Indexer</th><th>Releases picked</th><th>Became a file</th><th>Complete on usenet</th></tr></thead><tbody>
      ${d.indexers.map(r => `<tr><td>${at("Prowlarr", "/indexers", esc(r.indexer.replace(/ \(Prowlarr\)$/, "")))}</td><td class="num">${at("Prowlarr", "/history", r.grabs)}</td>
        <td class="num">${r.imported} · ${pctTxt(r.landed_pct, 90, 75)}</td>
        <td class="num">${r.complete_pct == null ? "–" : pctTxt(r.complete_pct, 95, 85)}${r.dead_on_arrival ? ` <span class="meta">${r.dead_on_arrival} already gone</span>` : ""}</td></tr>`).join("")}</tbody></table></div>
    <p class="note"><b>Became a file</b>: picked releases that ended up in the library. <b>Complete on usenet</b>: releases AIOStreams' check found whole; “already gone” ones vanished from usenet before they could play.${
      d.indexers.every(r => r.complete_pct == null) && d.indexer_check ? ` <span class="meh">${d.indexer_check.aio == null ? "AIOStreams didn't answer, so Complete on usenet is empty."
        : `None of these releases could be matched to AIOStreams' library (${d.indexer_check.aio} releases there), so Complete on usenet is empty.`}</span>` : ""}</p>`);
}

// The library in a few lines: what it holds, does it play, what's missing, language, picture, upgrades
// AV1 is only a problem for players that can't decode it (Apple TV, Nvidia Shield, TVs before about
// 2020), so the note goes by what the household's own players did with it in the last 30 days.
const players = o => Object.keys(o || {}).sort((a, b) => o[b] - o[a]);
const av1Converted = Q => Q.av1 && players((Q.av1_players || {}).converted).length;
function pictureNote(Q, t) {
  const notes = [];
  if (Q.av1) {
    const conv = players((Q.av1_players || {}).converted), direct = players((Q.av1_players || {}).direct);
    const names = l => l.length > 3 ? `${l.slice(0, 3).join(", ")} and ${l.length - 3} more` : l.join(" and ").replace(/ and (?=.* and )/g, ", ");
    notes.push(conv.length
      ? `<span class="meh">${plural(Q.av1, "file")} in AV1</span>: Emby had to convert AV1 ${plural(conv.reduce((n, x) => n + Q.av1_players.converted[x], 0), "time")} in the last 30 days because your ${esc(names(conv))} ${conv.length === 1 ? "player doesn't" : "players don't"} decode it. That's heavy on the CPU unless the GPU decodes AV1 (Intel 11th gen or newer). New grabs avoid AV1; <i>Look for better</i> replaces these: ${t(Q.av1_titles)}.`
      : direct.length
        ? `${plural(Q.av1, "file")} in AV1 — ${esc(names(direct))} ${direct.length === 1 ? "plays" : "play"} AV1 directly, so that's fine.`
        : `${plural(Q.av1, "file")} in AV1 — fine on most TVs from 2020 on, but Apple TV, Nvidia Shield and older TVs make Emby convert it. None of your players has played one in the last 30 days.`);
  }
  if (Q.dv_only) notes.push(`<span class="meh">${plural(Q.dv_only, "file")} in Dolby Vision without HDR</span>: only Dolby Vision screens show the right colours; everywhere else Emby converts it and it can look washed out: ${t(Q.dv_titles)}.`);
  return notes.length ? `<br>${notes.join("<br>")}` : "";
}
function libraryDetails(L, span) {
  const t = titleList;
  const row = (label, value, detail, action = "") => `<div class="lrow"><div class="llabel">${label}</div>
      <div><div class="lvalue">${value}</div>${detail ? `<div class="ldetail">${detail}</div>` : ""}</div><div class="actions">${action}</div></div>`;
  const G = L.language, Q = L.picture;
  const total = Q["2160p"] + Q["1080p"] + Q["720p"] + Q.lower || 1;
  const pctOf = n => Math.round(100 * n / total);
  return fold("lib.quality", "Language and picture", `${pctOf(Q["2160p"])}% in 4K${G ? ` · ${G.pct}% ${esc(G.name)}` : ""} · ${plural(L.upgrades.done, "upgrade")} in ${span}`, `<div class="panel lib" style="margin-top:12px">
    ${G ? row("Language", `${G.pct}% of files have ${esc(G.name)} audio`, G.other ? `${plural(G.other, "file")} without: ${t(G.titles)}` : "",
      G.other ? `<button class="btn" data-libs="sonarr/upgrade-language radarr/upgrade-language">Find ${esc(G.name)}</button>` : "") : ""}
    ${row("Picture", `${pctOf(Q["2160p"])}% in 4K <span class="muted">·</span> ${pctOf(Q.hdr)}% with HDR or Dolby Vision`,
      `${[Q["2160p"] && `${Q["2160p"]} in 4K`, Q["1080p"] && `${Q["1080p"]} in 1080p`, (Q["720p"] + Q.lower) && `${Q["720p"] + Q.lower} below 1080p`].filter(Boolean).join(" · ")}${pictureNote(Q, t)}`,
      Q.dv_only || av1Converted(Q) ? `<button class="btn" data-libs="sonarr/upgrade-hard radarr/upgrade-hard">Look for better</button>` : "")}
    ${row("Upgrades", `${plural(L.upgrades.done, "file")} swapped for a better release <span class="muted">in the last ${span}</span>`,
      L.upgrades.waiting ? `${L.upgrades.waiting} could still get better (your language in 4K). Sonarr and Radarr swap them by themselves when one appears.` : "")}
  </div>`);
}
