// Library: are my files healthy and complete?
"use strict";

const LIBRARY_PERIODS = ["24h", "7d", "30d"];
async function pageLibrary() {
  $("#pact").innerHTML = `<button class="btn" data-job="check-library" title="AIOStreams' full check starts over on every release, within 5 minutes. Takes a few hours; what's playing goes first.">Check whole library</button>`;
  $("#pact [data-job]").onclick = () => runJob("check-library");
  periodBar("library", LIBRARY_PERIODS);
  poll(await draw(skeleton(92, [22, "18%"], 210, [22, "18%"], 380), async () => {
    const win = periodOf("library", LIBRARY_PERIODS);
    const [T, d] = await Promise.all([collectTodos(), api(`/api/stack?window=${win}`)]);
    return d.flow ? { html: libraryPage(d, T, SPANS[win]), bind: bindLibrary } : null;
  }), 60000);
}
function bindLibrary(el, reload) {
  bindActions(el, reload);
  el.querySelectorAll("[data-lf]").forEach(b => b.onclick = () => { S.lf = b.dataset.lf; reload(); });
  const more = $("#ledmore", el); if (more) more.onclick = () => { S.ledAll = true; reload(); };
  el.querySelectorAll("[data-libs]").forEach(b => b.onclick = async () => {
    if (b.dataset.confirm === "replace" && !(await ask({ title: "Replace the broken files?", ok: "Replace", danger: true,
        body: "Each release with missing parts or gone from usenet goes on Sonarr's or Radarr's blocklist, so it's never grabbed again. Its file is removed and a search starts for another release. Until one is found, the title shows under “Not found yet”." }))) return;
    b.disabled = true;
    const answers = await Promise.all(b.dataset.libs.split(" ").map(x => api(`/api/library/${x}`, { method: "POST" }).catch(() => ({ ok: false }))));
    const failed = answers.find(r => !r.ok);
    if (failed) toast(failed.message || "That didn't work.", "fail");
    else toast(answers.map(r => r.message).filter(m => m && !/^(Nothing|Everything)/.test(m)).join(" ") || "Asked Sonarr and Radarr.");
    b.disabled = false;
  });
}

// how long something took or has been going on, from minutes
const lasted = m => m == null ? "–" : m < 2 ? "within a minute" : m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
const howMany = M => [M.episodes && plural(M.episodes, "episode"), M.movies && plural(M.movies, "movie")].filter(Boolean).join(" and ");

function libraryPage(d, T, span) {
  const f = d.flow, L = d.library, H = d.healing, files = T.files, silent = d.no_answer;
  if (!silent.length && !(f.requested || f.grabs || d.indexers.length || H.failed || L.files)) return `<div class="empty"><h3>Nothing in the library yet</h3>
    <p>Request something in Seerr. It shows up here as it moves through the stack.</p><a class="btn" href="${lanUrl(PORTS.Seerr)}" target="_blank" rel="noopener">Open Seerr</a></div>`;
  const P = L.plays, M = L.missing, broken = P ? P.degraded + P.dead : 0, missing = M.episodes + M.movies;
  const unsure = M.episodes == null || M.movies == null;       // Sonarr or Radarr didn't answer
  const good = P && P.files ? Math.floor(1000 * (P.files - broken) / P.files) / 10 : null;
  const mine = T.list.filter(x => x.page === "library"), tv = d.livetv;
  return `${silent.length ? `<p class="notice" role="status">${andList(silent)} ${silent.length === 1 ? "isn't" : "aren't"} answering, so what ${silent.length === 1 ? "it knows" : "they know"} is missing from this page. Dojo keeps asking.</p>` : ""}
    ${stats([
      good == null ? ["–", "AIOStreams didn't answer, so whether files play well is unknown"]
        : [`${good}%`, `of ${plural(P.files, "file")} play well`, { tone: broken ? "meh" : "good", pct: good }],
      unsure ? [missing || "–", missing ? "wanted but not found yet, maybe more" : "what's still missing is unknown right now"]
        : [missing || icon("check"), missing ? "wanted but not found yet" : "nothing wanted is missing", { tone: missing ? "" : "good" }],
      f.requested ? [`${f.available} / ${f.requested}`, `requests ready${f.minutes_to_play_median != null ? ` · usually ${lasted(f.minutes_to_play_median)} after asking` : ""}`, { pct: 100 * f.available / f.requested }]
        : ["–", `no requests in the last ${span}`]])}
    ${mine.length ? sec("Needs you") + todoList(mine) : ""}
    ${files ? ledger(files) : ""}
    ${sec("Details")}${folds([
      missing || f.stuck.length ? missingFold(f, M, missing) : "",
      L.files ? qualityFold(L, span) : "",
      f.requested || f.grabs ? requestsFold(f, span) : "",
      d.indexers.length ? indexersFold(d) : "",
      H.failed ? failedFold(H, span) : "",
      files ? checksFold(files, P, broken) : ""])}
    ${!tv || tv.ok ? "" : `<p class="note">${{ "no-key": "Connect Dojo to Dispatcharr in Settings → Live TV to see live TV in Dojo.",
      rejected: "Dispatcharr turned down Dojo's API key. Connect again in Settings → Live TV.", down: "Dispatcharr isn't answering." }[tv.reason] || ""}</p>`}`;
}

// ───────────────────────── one list of every bad copy in 30 days, however it was found, and what came of it
function ledger(files) {
  const all = ledgerRows(files), show = S.lf || "all";
  const shown = all.filter(r => show === "all" || (show === "viewers" ? r.viewer : r.stuck)), cut = S.ledAll ? shown : shown.slice(0, 12);
  const row = r => `<tr><td class="muted">${r.at ? esc(when(r.at)) : "–"}</td>
      <td class="c-title"${r.files && r.files.length === 1 ? ` title="${esc(r.files[0])}"` : ""}>${toStory(r.name)}${r.files && r.files.length > 1 ? ` <span class="muted small" title="${esc(r.files.join("\n"))}">· ${plural(r.files.length, "file")}</span>` : ""}${r.note ? `<div class="muted small">“${esc(r.note)}”</div>` : ""}</td>
      <td class="muted" data-l="Problem">${r.why}</td><td class="muted" data-l="Found by">${r.by}</td>
      <td class="c-end">${r.what}${r.details ? `<button class="btn plain small" data-details="${esc(r.details)}" title="Every app's logs on this title, with names, keys and addresses blanked out: paste it into a bug report or a chat">Copy details</button>` : ""}</td></tr>`;
  return `${sec(`What ninjarr did ${helpBtn("checks")}`, all.length ? seg("data-lf", show, [["all", "All"], ["viewers", "From viewers"], ["stuck", "Couldn't fix"]], "Show") : "")}
    ${cut.length ? `<div class="tablewrap panel"><table class="cards"><thead><tr><th>When</th><th>Title</th><th>What was wrong</th><th>Found by</th><th class="c-end">Result</th></tr></thead><tbody>${cut.map(row).join("")}</tbody></table>
        ${shown.length > cut.length ? `<button class="showall" id="ledmore">Show all ${shown.length}</button>` : ""}</div>`
      : `<div class="empty"><p>${show === "all" ? "No damaged copies in the last 30 days." : "Nothing here in the last 30 days."}</p></div>`}
    <p class="note">Every damaged or wrong copy that was found in the last 30 days, and what came of it. AIOStreams' check, playback (confirmed by a full read) and reports from viewers find them.${files.reports_on ? "" : " The viewers' Report a problem page is off (Settings → Report a problem)."}</p>`;
}
// newest first; a season pack on one row
function ledgerRows(d) {
  const BY = { playback: "Playback, then full read", report: "Viewer report", you: "You" };
  const WHY = { playback: "Broke while playing", report: "Checked and confirmed", you: "Replaced from Needs you" };
  const KIND = { stops: "Stops or hangs", language: "Wrong language", wrong: "Wrong movie or episode" };
  const rows = (d.aio ? d.aio.repairs : []).map(r => ({ at: r.at || 0, name: r.name, files: [r.release], by: "AIOStreams' check", why: r.reason === "failed" ? "Gone from usenet" : "Parts missing",
    what: { done: pill("Replaced", "good"), failed: pill("Couldn't be replaced", "meh") }[r.state] || pill("Finding another copy"), stuck: r.state === "failed" }));
  for (const e of d.events || []) {
    const pack = rows.find(x => x.by === BY[e.by] && x.name === e.title && x.kind === e.state && Math.abs(x.at - e.at) < 86400);
    if (pack) { pack.files.push(e.file); continue; }
    const { name } = arr(e.app), done = e.state === "replaced";
    rows.push({ at: e.at, name: e.title, files: [e.file], kind: e.state, by: BY[e.by], why: WHY[e.by], stuck: !done,
      what: done ? pill("Replaced", "good") : pill(`Pick another in ${name}`, "meh", `${name} has no record of grabbing it; pick another release there with Interactive Search`) });
  }
  for (const r of (d.reports || []).filter(r => r.status !== "waiting"))
    rows.push({ at: r.at, name: r.title, by: `Viewer report (${esc(r.name)})`, why: KIND[r.kind] || "Reported", viewer: true, note: r.note, details: r.details && r.id,
      what: reportResult(r), stuck: ["manual", "failed"].includes(r.status) });
  return rows.sort((x, y) => y.at - x.at);
}
function reportResult(r) {
  const scope = r.scope === "season" ? ` · season ${r.season ?? ""}` : r.scope === "series" ? " · whole series" : "";
  const [text, tone] = { replaced: [(r.by_admin ? "Replaced by you" : "Replaced") + scope, "good"], manual: ["Pick another in Sonarr or Radarr", "meh"], failed: ["Replace failed", "meh"],
    dismissed: ["Kept by you"], gone: ["Already replaced"], checking: ["Being checked"], replacing: ["Being replaced"], no_language: ["No copy with the language yet, kept"] }[r.status]
    || { damaged: ["Damaged, kept"], fine: ["File is fine, kept"], language_missing: ["No language, kept"], language_none: ["No copy with the language yet, kept"],
      language_ok: ["Language is there"], unknown: ["Couldn't tell"] }[r.verdict] || ["–"];
  return pill(text, tone);
}

// ───────────────────────── the details, each in its own fold
const missingFold = (f, M, missing) => fold("lib.missing", "clock", "Not found yet",
  `${missing ? howMany(M) : "nothing missing"}${f.stuck.length ? ` · ${plural(f.stuck.length, "request")} waiting over 2 hours` : ""} · Sonarr and Radarr keep looking`, lines([
    missing && line({ title: `${howMany(M)} aired or came out, but no release is found yet`, text: titleList(M.titles), right: `<button class="btn" data-libs="sonarr/search-missing radarr/search-missing">Search now</button>` }),
    f.stuck.length && line({ title: `${plural(f.stuck.length, "request")} waiting over 2 hours`, text: `${f.stuck.map(x =>
      `${toStory(x.title)} <span class="meta">(${[x.by && esc(x.by), `${x.age_h} h`, x.link && src(x.link, `open in ${esc(x.link.app)}`)].filter(Boolean).join(", ")})</span>`).join(" · ")}<br>Usually nothing in your language or quality is out yet.` })]));

const failedFold = (H, span) => fold("lib.healing", "redo", "Downloads that failed", `${H.replaced} of ${H.failed} replaced by Sonarr and Radarr in ${span}${H.waiting_count ? ` · ${H.waiting_count} still missing` : ""}`, `
  <p class="lead-s">Releases that failed to download or vanished from usenet, and whether Sonarr and Radarr found another. A season pack counts once.</p>
  ${stats([[H.failed, `${H.failed === 1 ? "release" : "releases"} failed`], [H.replaced, "replaced with another", { tone: H.replaced === H.failed ? "good" : "" }],
    [H.waiting_count, `still missing${H.waiting.length ? `: ${H.waiting.map(x => toStory(x.title)).join(", ")}` : ""}`, { tone: H.waiting_count ? "meh" : "" }]])}`);

function requestsFold(f, span) {
  const bar = (name, where, n, tone = "") => `<div class="bar"><span>${name}<small>${where}</small></span>${meter(f.requested ? 100 * n / f.requested : 0, tone)}<b>${n}</b></div>`;
  return fold("lib.requests", "inbox", "Requests", f.requested ? `${f.available} of ${f.requested} ready · ${f.watched} watched` : `none in the last ${span}`, `
    ${f.requested ? `<div class="bars">${bar("Requested", `in ${at("Seerr", "/requests", "Seerr")}`, f.requested)}${bar("Ready to watch", `in ${at("Emby", "/web/index.html", "Emby")}`, f.available, "good")}${bar("Watched", "played at least once", f.watched, "good")}</div>` : ""}
    <p class="note">In the last ${span} Sonarr and Radarr picked ${plural(f.grabs, "release")}: ${f.imports} landed in the library, ${f.failed} failed${f.minutes_to_play_worst != null ? `. The slowest request took ${lasted(f.minutes_to_play_worst)}` : ""}.
      Full history in ${at("Sonarr", "/activity/history", "Sonarr")} and ${at("Radarr", "/activity/history", "Radarr")}.</p>`);
}

function indexersFold(d) {
  const name = r => esc(r.indexer.replace(/ \(Prowlarr\)$/, "")), share = (p, good, meh) => p == null ? "–" : `<span class="${p >= good ? "good" : p >= meh ? "meh" : "bad"}">${p}%</span>`;
  const known = d.aio_releases, unmatched = d.indexers.every(r => r.complete_pct == null);
  return fold("lib.indexers", "list", "Indexers", `${plural(d.indexers.length, "indexer")} · most from ${name(d.indexers[0])}`, `
    <div class="tablewrap panel"><table class="cards"><thead><tr><th>Indexer</th><th>Releases picked</th><th>Became a file</th><th>Complete on usenet</th></tr></thead><tbody>
      ${d.indexers.map(r => `<tr><td class="c-title">${at("Prowlarr", "/indexers", name(r))}</td><td class="num" data-l="Picked">${at("Prowlarr", "/history", r.grabs)}</td>
        <td class="num" data-l="Became a file">${r.imported} · ${share(r.landed_pct, 90, 75)}</td>
        <td class="num" data-l="Complete">${share(r.complete_pct, 95, 85)}${r.dead_on_arrival ? ` <span class="meta">${r.dead_on_arrival} already gone</span>` : ""}</td></tr>`).join("")}</tbody></table></div>
    <p class="note"><b>Became a file</b>: picked releases that ended up in the library. <b>Complete on usenet</b>: releases AIOStreams' check found whole; “already gone” ones vanished from usenet before they could play.${
      unmatched ? ` <span class="meh">${known == null ? "AIOStreams didn't answer, so Complete on usenet is empty."
        : `None of these releases could be matched to AIOStreams' library (${known} releases there), so Complete on usenet is empty.`}</span>` : ""}</p>`);
}

// the checks at work: AIOStreams' full check, the full reads, and files AIOStreams found damaged
function checksFold(d, P, broken) {
  const a = d.aio, verified = d.verified || [], pending = (d.review || []).filter(r => r.check !== "unclear" && r.check !== "damaged");
  const RESULT = { fine: "Played through: kept", replaced: "Broke: replaced", manual: `<span class="meh">Broke: pick another in Sonarr or Radarr</span>`,
    damaged: `<span class="meh">Broke: waits for you</span>`, unclear: `<span class="meh">Couldn't read to the end</span>` };
  const WHY = { zeros: "served zeros", breaks: "kept breaking at one spot" };
  const count = (...results) => verified.filter(v => results.includes(v.result)).length;
  const summary = [a && `AIOStreams checked ${plural(a.last_night, "release")} in 24 hours`, pending.length ? `${plural(pending.length, "file")} waiting for a full read` : "nothing waiting for a full read",
    d.paused === "off" ? "replacing: you decide" : ""].filter(Boolean).join(" · ");
  return fold("lib.checks", "shield", "Checks running", summary, `
    ${broken ? lines([line({ title: `${plural(broken, "file")} with parts missing or gone from usenet`,
      text: `${P.items.map(x => `<span class="${x.dead ? "bad" : "meh"}">${toStory(x.title)}</span>`).join(" · ")}${P.more ? ` <span class="meta">and ${P.more} more</span>` : ""}<br>AIOStreams has them replaced by itself; Replace does it now.`,
      right: `<button class="btn tint" data-libs="sonarr/replace-broken radarr/replace-broken" data-confirm="replace">Replace ${broken}</button>` })]) : ""}
    <h3 class="sub">Full check, by AIOStreams</h3>
    ${a ? fullCheckFacts(a) : `<p class="lead-s">No numbers yet; they show up within 5 minutes.</p>`}
    <h3 class="sub">Broke while playing, then a full read, by ninjarr</h3>
    ${facts([...(pending.length ? pending.map(r => `${toStory(r.title)} ${WHY[r.why] || "broke"}: ${r.check === "reading" ? `being read now (since ${esc(whenIn(r.check_at))})` : "waits its turn (starts when nobody is watching)"}`) : ["Nothing waiting to be read."]),
      verified.length && `In 30 days: ${plural(verified.length, "file")} read in full, ${count("fine")} played through and stayed, ${count("replaced", "manual", "damaged")} broke`,
      d.paused === "off" && "Damage found isn't replaced automatically: it waits for you (Settings → Damaged copies)."])}
    ${verified.length ? `<div class="tablewrap panel"><table class="cards"><thead><tr><th>When</th><th>File</th><th>Result</th><th>Took</th></tr></thead><tbody>
      ${verified.map(v => `<tr><td class="muted">${esc(when(v.at))}</td><td class="c-title">${toStory(v.title)}<div class="muted small wrap">${esc(v.file)}</div></td><td>${RESULT[v.result]}</td><td class="muted num">${v.seconds >= 60 ? `${Math.round(v.seconds / 60)} min` : `${v.seconds} s`}</td></tr>`).join("")}</tbody></table></div>` : ""}`);
}
function fullCheckFacts(a) {
  // going over the whole library again, asked for with "Check whole library": how long it still takes
  const sweep = a.asked && a.at - a.asked < 14 * 86400, perHour = sweep && a.swept && a.at > a.asked ? a.swept / ((a.at - a.asked) / 3600) : 0;
  const left = perHour && a.swept < a.releases ? Math.max(1, Math.round((a.releases - a.swept) / perHour)) : 0;
  return facts([a.releases && `<b>${Math.round(100 * Math.min(a.checked, a.releases) / a.releases)}%</b> of ${plural(a.releases, "release")} fully checked${left ? `, done in about ${plural(left, "hour")}` : ""}`,
    `<b>${a.last_night}</b> releases checked in the last 24 hours${a.last_check ? `, the last one ${esc(whenIn(a.last_check))}` : ""}; <b>${a.due}</b> waiting`,
    a.degraded && `${plural(a.degraded, "release")} with a few parts missing still to be replaced: ${a.degraded === 1 ? "it plays" : "they play"}, skipping a few seconds`,
    a.parked && `${plural(a.parked, "replaced release")} no longer checked (kept in AIOStreams, marked damaged, so not offered again)`,
    a.sized && `${plural(a.sized, "season-pack episode")} AIOStreams listed bigger than they are, set to their real size by ninjarr in 30 days, so TVs play them as is`]);
}

// what the library holds: language, picture, upgrades
function qualityFold(L, span) {
  const G = L.language, Q = L.picture, total = Q["2160p"] + Q["1080p"] + Q["720p"] + Q.lower || 1, share = n => Math.round(100 * n / total);
  const sizes = [Q["2160p"] && `${Q["2160p"]} in 4K`, Q["1080p"] && `${Q["1080p"]} in 1080p`, (Q["720p"] + Q.lower) && `${Q["720p"] + Q.lower} below 1080p`].filter(Boolean).join(" · ");
  return fold("lib.quality", "picture", "Language and picture", `${share(Q["2160p"])}% in 4K${G ? ` · ${G.pct}% ${esc(G.name)}` : ""} · ${plural(L.upgrades.done, "upgrade")} in ${span}`, lines([
    G && line({ title: `${G.pct}% of files have ${esc(G.name)} audio`, text: G.other ? `${plural(G.other, "file")} without: ${titleList(G.titles)}` : "",
      right: G.other ? `<button class="btn" data-libs="sonarr/upgrade-language radarr/upgrade-language">Find ${esc(G.name)}</button>` : "" }),
    line({ title: `${share(Q["2160p"])}% in 4K <span class="muted">·</span> ${share(Q.hdr)}% with HDR or Dolby Vision`, text: [sizes, ...pictureNotes(Q)].join("<br>"),
      right: Q.dv_only || av1Converted(Q).length ? `<button class="btn" data-libs="sonarr/upgrade-hard radarr/upgrade-hard">Look for better</button>` : "" }),
    line({ title: `${plural(L.upgrades.done, "file")} swapped for a better release <span class="muted">in the last ${span}</span>`,
      text: L.upgrades.waiting ? `${L.upgrades.waiting} could still get better (your language in 4K). Sonarr and Radarr swap them by themselves when one appears.` : "" })]));
}
// AV1 is only a problem for players that can't decode it (Apple TV, Nvidia Shield, TVs before about
// 2020), so the note goes by what the household's own players did with it in the last 30 days.
const byUse = players => Object.keys(players || {}).sort((a, b) => players[b] - players[a]);
const av1Converted = Q => Q.av1 ? byUse((Q.av1_players || {}).converted) : [];
function pictureNotes(Q) {
  const notes = [], names = l => esc(l.length > 3 ? `${l.slice(0, 3).join(", ")} and ${l.length - 3} more` : andList(l));
  if (Q.av1) {
    const conv = av1Converted(Q), direct = byUse((Q.av1_players || {}).direct), files = `${plural(Q.av1, "file")} in AV1`;
    notes.push(conv.length
      ? `<span class="meh">${files}</span>: Emby had to convert AV1 ${plural(conv.reduce((n, x) => n + Q.av1_players.converted[x], 0), "time")} in the last 30 days because your ${names(conv)} ${conv.length === 1 ? "player doesn't" : "players don't"} decode it. That's heavy on the CPU unless the GPU decodes AV1 (Intel 11th gen or newer). New grabs avoid AV1; <i>Look for better</i> replaces these: ${titleList(Q.av1_titles)}.`
      : direct.length ? `${files}: ${names(direct)} ${direct.length === 1 ? "plays" : "play"} AV1 directly, so that's fine.`
      : `${files}: fine on most TVs from 2020 on, but Apple TV, Nvidia Shield and older TVs make Emby convert it. None of your players has played one in the last 30 days.`);
  }
  if (Q.dv_only) notes.push(`<span class="meh">${plural(Q.dv_only, "file")} in Dolby Vision without HDR</span>: only Dolby Vision screens show the right colours; everywhere else Emby converts it and it can look washed out: ${titleList(Q.dv_titles)}.`);
  return notes;
}
