// Watching: who watched what, and does it play well?
"use strict";

async function pageWatching() {
  S.win = pref("period.stats", "7d");
  if (!["24h", "7d", "30d", "90d", "all"].includes(S.win)) S.win = "7d";
  const head = W.view === "stats" || W.view === "person" ? `<div class="subnav end">${periodSeg(["24h", "7d", "30d", "90d", "all"])}</div>` : "";
  const view = { person: watchPerson, title: watchTitle, history: watchHistory, stats: watching }[W.view];
  poll(await draw(head + `<div class="sk-stack">${sk(76)}${sk(30, "45%")}${sk(140)}${sk(120)}</div>`, async () => {
    const html = await view();
    return html == null ? null : { html: head + html, bind(el, reload) { bindWatching(el, reload); bindActions(el, reload); } };
  }), 60000);
}

// ───────────────────────── Watching: Dojo's own watch history
// Views, each with its own address: stats (the period at a glance), history (every play, filterable), a person, a title.
const W = { view: "stats", page: 1, q: "", kind: "", user: "", why: "", metric: "plays", top: "series", rank: "hours" };
// one meaning per colour: what was watched in colour; how it played in greys, with conversion in amber
const SER = { Episodes: "var(--s1)", Movies: "var(--s2)", "Live TV": "var(--s3)", "Direct play": "var(--n1)", "Direct stream": "var(--n2)", Transcode: "var(--warn)", File: "var(--n1)", "On screen": "var(--n2)" };
const HOWN = { "Direct play": "Played as is", "Direct stream": "Repackaged", Transcode: "Converted" };
const dayOf = t => new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const hrs = h => h == null ? "–" : h >= 100 ? `${Math.round(h)} h` : h >= 1 ? `${h} h` : `${Math.round(h * 60)} min`;
const mins = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`;
const initials = n => esc((n || "?").replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join("").toUpperCase() || "?");
const poster = (id, cls = "poster", label = "") => id
  ? `<span class="${cls}"><img src="/api/art/${esc(id)}" alt="" loading="lazy" onerror="this.parentNode.classList.add('none');this.remove()"><span class="ph">${initials(label)}</span></span>`
  : `<span class="${cls} none"><span class="ph">${initials(label)}</span></span>`;
const avatar = (name, id, cls = "avatar") => id
  ? `<span class="${cls}"><img src="/api/art/${esc(id)}?user=1" alt="" loading="lazy" onerror="this.parentNode.classList.add('none');this.remove()"><span class="ph">${initials(name)}</span></span>`
  : `<span class="${cls} none"><span class="ph">${initials(name)}</span></span>`;
const toPerson = name => `<a href="#${esc(atPerson(name))}" class="wlink">${esc(name)}</a>`;
const toTitle = (grp, via, text) => `<a href="#${esc(atTitle(grp, via))}" class="wlink">${text ?? esc(grp)}</a>`;
// a title in a sentence or a list, by whatever name an app gave it: its page finds out which one it is (/api/title)
const toStory = name => `<a href="#${esc(atTitle(name))}" class="src" title="Its story: requests, releases, plays, problems">${esc(name)}</a>`;
const titleList = list => list.map(x => `${toStory(x.title)}${x.n > 1 ? ` <span class="meta">(${x.unit ? plural(x.n, x.unit) : x.n})</span>` : ""}`).join(" · ");
// how a play reached the player, in plain words: Emby's own terms ("direct play", "transcoding") mean little to most people
const HOW = {
  "direct play": ["Plays as is", "The player plays the file as it is. Nothing is converted."],
  "direct stream": ["Repackaged", "Emby repacks the file into a container the player opens. Picture and sound stay untouched; almost no work for the server."],
  "transcoding": ["Converted", "The player can't play the file as it is, so Emby converts the video while you watch. That's real work for the server."],
  "audio transcoding": ["Sound converted", "Emby converts only the sound for this player. The picture plays untouched; little work for the server."],
  "live TV": ["Live TV", "A live TV channel."],
};
const howWords = m => { const x = HOW[m]; return x ? { short: x[0], long: x[1] } : { short: m || "", long: "" }; };
const howTag = m => !m ? "" : `<span class="how how-${m === "direct play" ? "dp" : m === "direct stream" ? "ds" : m === "live TV" ? "live" : "tc"}" title="${esc(howWords(m).long)}">${esc(howWords(m).short)}</span>`;

async function watching() {
  const [st, home] = await Promise.all([watchStats(), api("/api/home").catch(() => null)]);
  const now = (home && home.now) || [];
  return st == null ? null : (now.length ? `<div class="sec first"><h2>Playing now</h2></div>${playingCards(now)}<div style="height:22px"></div>` : "") + st;
}

// Why Emby converts, heaviest first, in plain words: what happened, how much work it is for the
// server, and what you can do about it. A row opens those plays.
const LOAD = { heavy: ["meh", "Heavy for the server"], light: ["good", "Light for the server"], setting: ["", "Caused by a setting"] };
function reasonHelp(reason) {
  const r = reason.toLowerCase();
  const rules = [
    [/subtitle/, "heavy", "These subtitles are pictures (usually from a Blu-ray) that the player can't show, so Emby paints them into the video while you watch.",
      "Pick text subtitles (SRT) instead, or let Bazarr fetch them."],
    [/audio channels/, "light", "The sound has more channels than the player handles (for example 7.1 on a stereo TV), so Emby mixes it down. The picture plays untouched.",
      "Nothing to do; it costs almost nothing."],
    [/audio/, "light", "The player can't play this sound format (often DTS or TrueHD), so Emby converts only the sound. The picture plays untouched.",
      "If a soundbar or receiver is connected, turn on audio passthrough in the player's settings."],
    [/file type/, "light", "The player can't open this kind of file, so Emby repacks it into one it can. Nothing is re-encoded.",
      "Nothing to do; it costs almost nothing."],
    [/bitrate/, "setting", "The file needs more bandwidth than the player is allowed to use, so Emby makes a smaller version.",
      "In the Emby app's playback settings, set quality to Auto or Maximum. Away from home, your internet upload speed may be the limit."],
    [/hdr/, "heavy", "The screen can't show this kind of HDR (often Dolby Vision), so Emby converts the picture to normal colours. Colours can look flat.",
      "Turn on tone mapping in Emby → Transcoding for better colours, or play it on a screen that supports HDR."],
    [/resolution/, "heavy", "The player can't show this resolution (usually 4K), so Emby shrinks the picture while you watch.",
      "Play 4K titles on a 4K device."],
    [/video codec/, "heavy", "The player can't decode the file's video format (often AV1), so Emby re-encodes the whole picture while you watch.",
      "Library → Picture → Look for better swaps AV1 files for a format most players handle."],
    [/./, "heavy", "The video is encoded in a way this player can't handle (for example 10-bit or an unusual profile), so Emby re-encodes the picture while you watch.",
      "Usually only fixed by a different version of the file or a newer player."],
  ];
  const [, load, what, help] = rules.find(([re]) => re.test(r));
  return { load, what, help };
}
function reasonsTable(reasons) {
  return `<div class="tablewrap"><table class="rtable"><thead><tr><th>Reason</th><th>Plays</th><th>Players</th><th>What happens</th><th>What helps</th></tr></thead>
<tbody>
    ${reasons.map(x => { const h = reasonHelp(x.reason), [cls, label] = LOAD[h.load];
      return `<tr data-why="${esc(x.reason)}" tabindex="0" title="Show these plays"><td>${esc(x.reason[0].toUpperCase() + x.reason.slice(1))}</td><td class="num">${x.n}</td>
        <td>${esc(x.players.join(", "))}${x.more_players ? ` <span class="muted">+${x.more_players}</span>` : ""}</td>
        <td><span class="${cls}">${label}.</span> <span class="muted">${esc(h.what)}</span></td><td class="muted"><b class="rlabel">What helps: </b>${esc(h.help)}</td></tr>`; }).join("")}
  </tbody></table></div>`;
}

// Players that asked Emby for less than the file has (their own quality setting). Only that player's
// Emby app can change it, so it's a note here, never "What needs you"; a player you can't change
// (a TV, a guest's phone) can be dismissed, and Home's health check leaves it out.
function qualityNote(q) {
  if (!q || !q.length) return "";
  const row = p => `<tr class="${p.dismissed ? "dimmed" : ""}"><td>${esc(p.device || p.app)}${p.device && p.app && p.device !== p.app ? `<div class="meta small">${esc(p.app)}</div>` : ""}</td>
    <td class="num">${hrs(p.hours)}</td><td class="muted">${p.away ? "Away from home" : "At home"}</td>
    <td class="actions">${p.dismissed
      ? `<span class="muted small">Dismissed</span> <button class="btn plain small" data-qdismiss="${esc(p.key)}" data-on="0">Show again</button>`
      : `<button class="btn small" data-qdismiss="${esc(p.key)}" data-on="1" title="You can't change this player: stop mentioning it">Dismiss</button>`}</td></tr>`;
  return `<h3 class="sub">Quality setting in the players</h3>
    <div class="tablewrap"><table class="ptable"><thead><tr><th>Player</th><th>Made smaller</th><th>Where</th><th></th></tr></thead>
    <tbody>${q.map(row).join("")}</tbody></table></div>
    <p class="cap">These players asked Emby for a lower quality than the file has, so Emby made a smaller copy while they watched. Only the player's own Emby app can change that: set its quality to the highest in its playback settings. Can't change one (a TV, a guest's phone)? Dismiss it and Home stops mentioning it.</p>`;
}

async function watchStats() {
  const d = await api(`/api/watching?window=${S.win}`);
  if (!d.ok && !d.message) return null;
  if (!d.ok) return `<div class="empty"><h3 class="sub">No watch history</h3><p>${esc(d.message || "")}</p></div>`;
  const T = d.totals, C = d.cards;
  const span = { "24h": "the last 24 hours", "7d": "the last 7 days", "30d": "the last 30 days", "90d": "the last 90 days", all: "all time" }[S.win];
  const since = `Recorded since ${esc(whenIn(d.since))}.${T.from_log ? ` ${plural(T.from_log, "play")} in this period came from Emby's activity log (start and stop only, so no pauses or stream details).` : ""}`;
  if (!T.plays) return `<div class="empty"><h3 class="sub">Nothing watched in ${span}</h3><p>${since} Plays of a minute or more count — in Emby, and straight from Dispatcharr.</p></div>`;

  // 1 · Overview: the numbers, the top titles (one card, switchable), people, the last play
  const kinds = [["series", "Series"], ["movies", "Movies"], ["channels", "Live TV"]].filter(([k]) => C[k].hours.length);
  if (!kinds.some(([k]) => k === W.top)) W.top = (kinds[0] || [])[0];
  const tops = W.top ? C[W.top][W.rank] : [];
  const metric = x => W.rank === "viewers" ? `${plural(x.viewers, "viewer")} · ${hrs(x.hours)}`
    : `${hrs(x.hours)} · ${W.top === "series" ? plural(x.plays, "episode") : plural(x.viewers, "viewer")}`;
  const seg = (attr, cur, opts, label) => `<div class="seg sm" role="group" aria-label="${label}">${opts.map(([k, n]) => `<button ${attr}="${k}" aria-pressed="${cur === k}">${n}</button>`).join("")}</div>`;
  const people = C.people, pmax = Math.max(...people.map(x => x.hours), 0.01);

  // 2 · When: the hour-by-hour grid with its totals along the edges
  const labels = d.by_time.map(b => b.label);
  const kindsT = ["Episodes", "Movies", "Live TV"].filter(k => d.by_time.some(b => b[W.metric][k]));
  const unit = d.step === 3600 ? "hour" : d.step === 86400 ? "day" : "week";

  // 3 · Playback: folded unless opened (remembered), with a one-line summary on the fold
  const hows = ["Direct play", "Direct stream", "Transcode"].filter(k => d.by_time.some(b => b.how[k]));
  const heavy = d.reasons.find(x => reasonHelp(x.reason).load === "heavy");
  const pbSum = [`Emby converted ${T.transcode_pct}% of the watch time`, d.devices.length && plural(d.devices.length, "player"),
    heavy && `mostly because ${heavy.reason.replace(/^the device /, "it ")}`].filter(Boolean).join(" · ");

  return `
    <div class="now">
      <div><b>${hrs(T.hours)}</b><span>watched in ${span} · ${plural(T.plays, "play")}</span></div>
      <div><b>${T.viewers}</b><span>${T.viewers === 1 ? "person" : "people"} watched · ${plural(T.titles, "different title")}</span></div>
      <div><b class="${T.transcode_pct >= 30 ? "meh" : ""}">${T.transcode_pct}%</b><span>of the time Emby had to convert${heavy ? ` · mostly: ${esc(heavy.reason.replace(/^the device /, "it ").toLowerCase())}` : ""}</span></div>
    </div>

    <div class="wover">
    ${kinds.length ? `<section class="wtop">
      <div class="wsec-h"><h2>Top ${esc((kinds.find(([k]) => k === W.top) || [, ""])[1].toLowerCase())}</h2>
        <div class="wtop-c">${kinds.length > 1 ? seg("data-wtop", W.top, kinds, "Kind") : ""}${seg("data-wrank", W.rank, [["hours", "Most time"], ["viewers", "Most people"]], "Rank by")}</div></div>
      <ol class="tops">${tops.map((x, i) => `<li><span class="tops-p">${poster(x.art, "poster", x.name)}<span class="rank">${i + 1}</span></span>
        <span class="tops-n" title="${esc(x.name)}">${toTitle(x.name, x.via)}</span><span class="tops-m">${metric(x)}</span></li>`).join("")}</ol>
    </section>` : ""}

    <div class="wgrid wpeople">
      <div><h2>People</h2><div class="panel plist">${people.map(x => `<div class="pl-r">${avatar(x.name, x.user_id, "avatar")}
          <div class="pl-b"><div class="pl-t">${toPerson(x.name)}<span class="muted">${hrs(x.hours)} · ${plural(x.plays, "play")}</span></div>
          <span class="hb-t"><span style="width:${Math.max(2, 100 * x.hours / pmax)}%"></span></span></div></div>`).join("")}</div></div>
    </div>
    </div>

    <div class="sec"><h2>Details</h2></div><div class="foldlist">
    ${fold("watch.when", "When", "by day, and hour by hour", `<div class="wfacts">
        <span>At most <b>${T.peak}</b> at the same time${T.peak_at ? ` (${esc(when(T.peak_at))})` : ""}</span>
        ${T.live_pct ? `<span><b>${T.live_pct}%</b> of the time was live TV</span>` : ""}
        ${T.finished_pct != null ? `<span><b>${T.finished_pct}%</b> of episodes and movies were watched to the end</span>` : ""}
        ${T.paused_h ? `<span><b>${hrs(T.paused_h)}</b> on pause</span>` : ""}
        ${d.longest ? `<span>Longest single play <b>${hrs(d.longest.hours)}</b> · ${esc(d.longest.user)}, ${esc(d.longest.title)}</span>` : ""}
      </div>
    <div class="wwhen"><div>
    <div class="wsec-h"><h3 class="sub">Over time</h3>${seg("data-wmetric", W.metric, [["plays", "Plays"], ["hours", "Hours"]], "Measure")}</div>
    <div class="panel wchart">${colChart({ labels, unit: W.metric === "hours" ? "h" : "", series: kindsT.map(k => ({ name: k, color: SER[k], values: d.by_time.map(b => b[W.metric][k]) })) })}
      <p class="cap">${W.metric === "plays" ? "How often something was played" : "Hours watched"} per ${unit}, split into episodes, movies and live TV.</p></div></div>
    <div><div class="wsec-h"><h3 class="sub">Hour by hour</h3></div>
    <div class="panel" style="padding:14px 16px">${heatGrid(d.heat, d.weekday, d.hour)}<p class="cap">Each square is one hour of one weekday; the brighter, the more was watched then. Hours per weekday on the right, per time of day along the bottom.</p></div></div>
    </div>`)}

    ${fold("watch.playback", "How it plays", esc(pbSum), `
      <div class="wgrid">
        ${hows.length ? `<div><h3 class="sub">How it plays</h3><div class="panel wchart">${colChart({ labels, unit: "h", height: 160, series: hows.map(k => ({ name: HOWN[k], color: SER[k], values: d.by_time.map(b => b.how[k]) })) })}
          <p class="cap">Hours per ${unit}. <b>Played as is</b>: the player handles the file. <b>Repackaged</b>: Emby only repacks it, almost no work. <b>Converted</b>: Emby converts the video while you watch, real work for the server.</p></div></div>` : ""}
        ${d.resolution.length ? `<div><h3 class="sub">Picture</h3><div class="panel wchart">${colChart({ labels: d.resolution.map(r => r.res), height: 160, every: 1, grouped: true,
            series: [{ name: "In the file", color: SER.File, values: d.resolution.map(r => r.source) }, { name: "Sent to the player", color: SER["On screen"], values: d.resolution.map(r => r.stream) }] })}
          <p class="cap">Plays by picture size: what the file has, and what Emby sent to the player. When the second is lower, Emby shrank the picture.</p></div></div>` : ""}
      </div>
      <h3 class="sub">Players</h3>
      <div class="tablewrap"><table class="ptable"><thead><tr><th>Player</th><th>Plays</th><th>Hours</th><th>Converted by Emby</th><th>Main reason</th></tr></thead><tbody>
        ${d.devices.map(x => `<tr><td>${esc(x.device)}</td><td class="num">${x.plays}</td><td class="num">${hrs(x.hours)}</td>
          <td class="num"><span class="${x.transcode_pct >= 50 ? "meh" : x.transcode_pct ? "" : "good"}">${x.transcode_pct}%</span></td>
          <td class="muted">${x.why ? esc(x.why[0].toUpperCase() + x.why.slice(1)) : "–"}</td></tr>`).join("")}</tbody></table></div>
      <p class="cap">Converted by Emby: the share of each player's watch time that Emby had to convert because the player can't handle the file.</p>
      ${qualityNote(d.quality)}
      ${d.reasons.length ? `<h3 class="sub">Why Emby converts</h3>${reasonsTable(d.reasons)}<p class="cap">Tap a row to see those plays.</p>` : ""}`)}
    <a class="fold linkfold" href="#plays"><span><h3>All plays</h3><span class="sum">${plural(T.plays, "play")} in ${span} · search by person, title or player</span></span><span aria-hidden="true">→</span></a>
    </div>
    <p class="note">${since}</p>`;
}

function historyTable(rows, opts = {}) {
  if (!rows.length) return `<div class="empty"><h3>No plays</h3><p>Nothing matches these filters.</p></div>`;
  const tr = r => {
    const k = `${r.started}-${r.user}`, open = S.open.has(`play:${k}`);
    const pct = r.runtime && r.position ? Math.min(100, Math.round(100 * r.position / r.runtime)) : null;
    const quality = r.src_res ? `${esc(r.src_res)}${r.stream_res && r.stream_res !== r.src_res ? ` → ${esc(r.stream_res)}` : ""}` : esc(r.source || "–");
    const det = [
      ["Started", when(r.started)], ["Stopped", when(r.last)], ["Time watched", mins(r.watched)], ["Paused for", r.paused ? mins(r.paused) : r.origin ? "–" : "0 min"],
      ["Player app", [r.client, r.app_version].filter(Boolean).join(" ")], ["Device", r.device], ["IP address", r.ip],
      ["The file", [r.src_res, r.src_codec, r.src_hdr].filter(Boolean).join(" · ")], ["Sent to the player", [r.stream_res, r.stream_codec].filter(Boolean).join(" · ")],
      ["Bitrate", r.bitrate ? `${(r.bitrate / 1000).toFixed(1)} Mbit/s` : ""], ["Audio", r.audio], ["Subtitles", r.subtitles],
      ["How it played", r.method ? `${howWords(r.method).short}: ${howWords(r.method).long}` : ""], ["Why Emby converted it", r.reasons], ["IPTV login", r.login],
      ["Recorded", r.origin === "emby-log" ? "from Emby's activity log (start and stop only)" : "by Dojo"],
    ].filter(([, v]) => v);
    return `<tr class="hrow ${open ? "open" : ""}" data-hrow="${esc(k)}">
        <td class="small muted nowrap t-when">${esc(when(r.started))}</td>
        ${opts.noUser ? "" : `<td class="nowrap t-who">${avatar(r.user, r.user_id, "avatar sm")}${toPerson(r.user)}</td>`}
        <td class="t-what"><div class="hwhat">${poster(r.group_id || r.item_id, "poster tiny", r.grp)}<span>${opts.noTitle ? esc(r.title) : toTitle(r.grp, r.via, esc(r.title))}
          <span class="meta small">${r.via === "livetv" ? "live TV" : r.kind === "movie" ? "movie" : r.kind === "episode" ? "episode" : ""}</span></span></div></td>
        <td class="small t-player">${esc(r.client || r.device || "–")}${r.device && r.client && r.device !== r.client ? `<div class="meta">${esc(r.device)}</div>` : ""}</td>
        <td class="small nowrap t-q ${quality === "–" && !r.method ? "nil" : ""}">${quality} ${howTag(r.method)}</td>
        <td class="num nowrap t-w">${mins(r.watched)}</td>
        <td class="prog t-p ${pct == null ? "nil" : ""}">${pct != null ? `<span class="pbar"><span style="width:${pct}%"></span></span><span class="small muted">${pct}%</span>` : `<span class="small muted">${r.via === "livetv" ? "live" : "–"}</span>`}</td>
        <td class="t-more"><button class="more" data-more="${esc(k)}" aria-expanded="${open}" aria-label="Details of this play"><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></button></td></tr>
      <tr class="hdet" ${open ? "" : "hidden"}><td colspan="${opts.noUser ? 7 : 8}"><dl>${det.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(String(v))}</dd></div>`).join("")}</dl></td></tr>`;
  };
  return `<div class="tablewrap"><table class="htable"><thead><tr><th>When</th>${opts.noUser ? "" : "<th>Who</th>"}<th>What</th><th>Player</th><th>Picture · how it played</th><th>Time watched</th><th>Reached</th><th></th></tr></thead>
    <tbody>${rows.map(tr).join("")}</tbody></table></div>`;
}

async function watchHistory() {
  const qs = new URLSearchParams({ page: W.page, size: 25, q: W.q, kind: W.kind, user: W.user, why: W.why || "" });
  const d = await api(`/api/watching/history?${qs}`);
  if (!d.ok && !d.message) return null;
  if (!d.ok) return `<div class="empty"><h3>No watch history</h3><p>${esc(d.message || "")}</p></div>`;
  const from = d.total ? (W.page - 1) * 25 + 1 : 0, to = Math.min(d.total, W.page * 25);
  return `${backLink()}<div class="hfilters">
      <input type="search" id="hq" placeholder="Search titles, people, players" value="${esc(W.q)}" aria-label="Search" data-typed>
      <select id="huser" aria-label="Person"><option value="">Everyone</option>${d.users.map(u => `<option ${u === W.user ? "selected" : ""}>${esc(u)}</option>`).join("")}</select>
      <div class="seg sm" role="group" aria-label="Kind">${[["", "All"], ["episode", "Episodes"], ["movie", "Movies"], ["channel", "Live TV"]].map(([k, n]) => `<button data-hkind="${k}" aria-pressed="${W.kind === k}">${n}</button>`).join("")}</div>
      ${W.why ? `<button class="chip" id="hwhy" title="Show all plays">Converted: ${esc(W.why)} <span aria-hidden="true">✕</span></button>` : ""}
    </div>
    ${historyTable(d.rows)}
    <div class="hpager"><span class="muted small">${from}–${to} of ${d.total}</span>
      <span><button class="btn plain" data-hpage="${W.page - 1}" ${W.page <= 1 ? "disabled" : ""}>Newer</button>
      <button class="btn plain" data-hpage="${W.page + 1}" ${to >= d.total ? "disabled" : ""}>Older</button></span></div>
    <p class="note">One row per play: each time someone started something. <b>Reached</b> is how far into it they got. Tap a row for the details: player and IP address, the file and what was sent to the player, audio, subtitles, and why Emby converted it.</p>`;
}

async function watchPerson() {
  const [d, h] = await Promise.all([api(`/api/watching/person?user=${encodeURIComponent(W.person)}&window=${S.win}`),
    api(`/api/watching/history?${new URLSearchParams({ user: W.person, size: 10 })}`).catch(() => null)]);
  const back = backLink();
  if (!d.ok && !d.message) return null;
  if (!d.ok) return back + `<div class="empty"><h3>No watch history</h3></div>`;
  const R = d.requests, P = d.totals || {}, all = d.periods.find(p => p.label === "All time");
  const span = { "24h": "the last 24 hours", "7d": "the last 7 days", "30d": "the last 30 days", "90d": "the last 90 days", all: "all time" }[S.win];
  const lc = t => /^(Today|Yesterday)/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
  return `${back}
    <div class="whead">${avatar(d.user, d.user_id, "avatar xl")}<div><h2>${esc(d.user)}</h2>
      <p class="muted small">${d.first ? `First play ${esc(dayOf(d.first))} · latest ${esc(lc(when(d.last)))}${all && S.win !== "all" ? ` · ${hrs(all.hours)} in all` : ""}` : ""}</p></div></div>

    <h3 class="sub" style="margin-top:4px">In ${span}</h3>
    <div class="now">
      <div><b>${hrs(P.hours || 0)}</b><span>watched</span></div>
      <div><b>${P.plays || 0}</b><span>${P.plays === 1 ? "time" : "times"} something was played${P.titles ? ` · ${plural(P.titles, "different title")}` : ""}</span></div>
      <div><b>${d.finished_pct != null ? d.finished_pct + "%" : "–"}</b><span>of episodes and movies watched to the end</span></div>
      <div><b>${P.plays ? d.transcode_pct + "%" : "–"}</b><span>of the time Emby had to convert the video</span></div>
    </div>

    ${d.recent.length ? `<h2>Recently watched</h2><div class="strip">${d.recent.map(x => `<div class="strip-i">${poster(x.art, "poster", x.grp)}
      <div class="strip-t">${toTitle(x.grp, x.via, esc(x.title))}</div><div class="strip-w muted small">${esc(when(x.when))}</div></div>`).join("")}</div>` : ""}

    <div class="wgrid">
      <div><h2>Most watched <span class="muted small">· ${span}</span></h2><div class="panel" style="padding:12px 16px">${d.top.length ? hbars(d.top, x => x.hours, x => `${poster(x.art, "poster tiny", x.name)}${toTitle(x.name, x.via)}`) : `<p class="muted small">Nothing in this period.</p>`}</div></div>
      <div><h2>When <span class="muted small">· ${span}</span></h2><div class="panel" style="padding:14px 16px">${heatGrid(d.heat)}<p class="cap">The brighter a square, the more was watched in that hour of that weekday.</p></div></div>
    </div>

    <div class="wgrid">
      <div><h2>Players <span class="muted small">· all time</span></h2><div class="tablewrap"><table><thead><tr><th>Player</th><th>Plays</th><th>Hours</th><th>Latest</th></tr></thead><tbody>
        ${d.players.map(x => `<tr><td>${esc(x.player)}${x.device && x.device !== x.player ? `<div class="meta small">${esc(x.device)}</div>` : ""}</td><td class="num">${x.plays}</td><td class="num">${hrs(x.hours)}</td><td class="small muted">${esc(when(x.last))}</td></tr>`).join("")}</tbody></table></div></div>
      <div><h2>Watched from <span class="muted small">· all time</span></h2>${d.ips.length ? `<div class="tablewrap"><table><thead><tr><th>IP address</th><th>Plays</th><th>Latest</th></tr></thead><tbody>
        ${d.ips.map(x => `<tr><td><span class="mono">${esc(x.ip)}</span><div class="meta small">${esc(x.player)}</div></td><td class="num">${x.plays}</td><td class="small muted">${esc(when(x.last))}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted small">None recorded yet.</p>`}</div>
    </div>

    ${R.n ? `<h2>Requests</h2><p class="note" style="margin-top:0">${esc(d.user)} asked for ${plural(R.n, "title")} in Seerr · ${R.ready} ${R.ready === 1 ? "is" : "are"} in the library · ${R.watched} of ${R.ready === 1 ? "it" : "those"} watched${R.ready ? ` (${Math.round(100 * R.watched / R.ready)}%)` : ""}</p>
      <div class="panel"><ul class="list">${R.latest.map(x => `<li><span>${toStory(x.title)}</span><span class="meta">${x.watched ? `<span class="good">watched</span>` : x.ready ? "not watched yet" : "not in the library yet"} · ${esc(dayOf(x.when))}</span></li>`).join("")}</ul></div>` : ""}

    <div class="wsec-h"><h2>Latest plays <span class="muted small">· all time</span></h2><a href="#${esc(atPlays({ user: d.user }))}" class="wlink small">All of ${esc(d.user)}'s plays →</a></div>
    ${h && h.ok ? historyTable(h.rows, { noUser: true }) : ""}`;
}

// a title's story across the apps, oldest first: asked for, picked, arrived, watched, broke, reported, replaced
function storyList(d) {
  if (!d.events.length) return "";
  const D = { info: "", good: "good", bad: "bad", you: "acc" };
  return `<div class="sec"><h2>Its story</h2></div>
    ${d.earlier ? `<p class="note" style="margin-top:0">${plural(d.earlier, "earlier release")} picked, imported or removed ${d.earlier === 1 ? "isn't" : "aren't"} shown.</p>` : ""}
    <ul class="story">${d.events.map(e => `<li><span class="w">${esc(when(e.t))}</span><span class="d ${D[e.tone] || ""}" aria-hidden="true"></span>
      <div><b>${e.ep ? `<span class="ep">${esc(e.ep)}</span>` : ""}${esc(e.what)}</b>${e.sub || e.since ? `<p>${esc([e.sub, e.since && `since ${dayOf(e.since)}`].filter(Boolean).join(" · "))}</p>` : ""}</div></li>`).join("")}</ul>`;
}
// Any title, watched or not, by whatever name it was asked for; the address then becomes the name it's filed under
async function watchTitle() {
  const d = await api(`/api/title?${new URLSearchParams({ name: W.grp, via: W.via })}`);
  if (!d.ok) return null;
  if (d.grp !== W.grp) { W.grp = d.grp; S.at = atTitle(d.grp, W.via); history.replaceState(history.state, "", `#${S.at}`); titled(d.grp); }
  const h = !d.watched ? null : await api(`/api/watching/history?${new URLSearchParams({ grp: d.grp, size: 15, kind: W.via === "livetv" ? "channel" : "" })}`).catch(() => null);
  const w = d.watched, live = d.kind === "channel", T = w && w.totals;
  const silent = d.no_answer && d.no_answer.length ? `<p class="notice" role="status">Not every app answered just now, so something may be missing here.</p>` : "";
  const facts = T ? `<p class="muted small">${T.first ? `First watched ${esc(dayOf(T.first))} · last ${esc(whenIn(T.last))}` : ""}</p>
      <div class="wfacts"><span>Played <b>${T.plays}</b> ${T.plays === 1 ? "time" : "times"}</span><span><b>${hrs(T.hours)}</b> watched</span><span>by <b>${T.viewers}</b> ${T.viewers === 1 ? "person" : "people"}</span><span class="muted">all time</span></div>`
    : `<p class="muted small">${!d.known ? "Sonarr, Radarr and Emby don't know a title by this name." : d.have === false ? "Not in the library yet." : "Nobody has watched it yet."}</p>`;
  const buttons = [...d.links.map(l => `<a class="btn" href="${esc(lanUrl(l.port) + l.path)}" target="_blank" rel="noopener">Open in ${esc(l.app)}</a>`),
    d.kind === "movie" && d.known ? `<button class="btn quiet" data-lookinto="${esc(d.grp)}" title="What every app logged about it in 7 days, with names, keys and addresses blanked out: for a bug report or a chat">Look into it</button>` : ""].join("");
  return `${backLink()}${silent}
    <div class="whead title">${poster(d.art || (w && w.art), "poster xl", d.grp)}<div>${d.known ? `<p class="muted small" style="margin:0">${live ? "Live TV channel" : d.kind === "movie" ? "Movie" : "Series"}</p>` : ""}<h2>${esc(d.grp)}</h2>
      ${facts}${buttons ? `<div class="actions" style="margin-top:14px">${buttons}</div>` : ""}</div></div>
    ${storyList(d)}
    ${!w ? "" : `<h2>Who watched</h2>
    <div class="tablewrap"><table><thead><tr><th>Who</th><th>Plays</th><th>Hours</th>${live ? "" : `<th title="Plays that reached 90% or more">Watched to the end</th>`}<th>Latest</th></tr></thead><tbody>
      ${w.viewers.map(v => `<tr><td class="nowrap">${avatar(v.user, v.user_id, "avatar sm")}${toPerson(v.user)}</td><td class="num">${v.plays}</td><td class="num">${hrs(v.hours)}</td>${live ? "" : `<td class="num">${v.done}</td>`}<td class="small muted">${esc(when(v.last))}</td></tr>`).join("")}</tbody></table></div>
    ${w.episodes.length ? `<h2>Episodes</h2><div class="tablewrap"><table><thead><tr><th>Episode</th><th>Started by</th><th>Finished by</th></tr></thead><tbody>
      ${w.episodes.map(e => `<tr><td>${esc(e.title.replace(d.grp + " ", ""))}</td><td class="small">${e.viewers.map(esc).join(", ")}</td><td class="small">${e.done.length ? e.done.map(esc).join(", ") : `<span class="muted">–</span>`}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <h2>Plays</h2>${h && h.ok ? historyTable(h.rows, { noTitle: true }) : ""}`}`;
}

// clicks inside Watching (called after each render)
function bindWatching(el, load) {
  bindCharts(el);
  // All plays: what's searched for is part of the address, so a reload or a copied link shows the same
  const filter = f => {
    Object.assign(W, { page: 1 }, f);
    S.at = atPlays({ user: W.user, kind: W.kind, q: W.q, why: W.why, page: W.page > 1 ? W.page : "" });
    history.replaceState(history.state, "", `#${S.at}`);
    load();
  };
  el.querySelectorAll("[data-w]").forEach(b => b.onclick = () => { setPref("period.stats", b.dataset.w); pageWatching(); });
  el.querySelectorAll("[data-wmetric]").forEach(b => b.onclick = () => { W.metric = b.dataset.wmetric; load(); });
  el.querySelectorAll("[data-wtop]").forEach(b => b.onclick = () => { W.top = b.dataset.wtop; load(); });
  el.querySelectorAll("[data-wrank]").forEach(b => b.onclick = () => { W.rank = b.dataset.wrank; load(); });
  // a play opens to its details: the whole row for a mouse, its last button for the keyboard
  el.querySelectorAll("[data-hrow]").forEach(r => r.onclick = e => {
    if (e.target.closest("a")) return;
    const k = `play:${r.dataset.hrow}`, on = !S.open.delete(k);
    if (on) S.open.add(k);
    r.nextElementSibling.hidden = !on; r.classList.toggle("open", on); $("button", r).setAttribute("aria-expanded", on);
  });
  el.querySelectorAll("[data-hkind]").forEach(b => b.onclick = () => filter({ kind: b.dataset.hkind }));
  el.querySelectorAll("[data-hpage]").forEach(b => b.onclick = () => { filter({ page: +b.dataset.hpage }); window.scrollTo(0, 0); });
  const u = $("#huser", el); if (u) u.onchange = () => filter({ user: u.value });
  const hw = $("#hwhy", el); if (hw) hw.onclick = () => filter({ why: "" });
  const q = $("#hq", el); if (q) { let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => filter({ q: q.value }), 350); }; }
  el.querySelectorAll("[data-qdismiss]").forEach(b => b.onclick = async () => { b.disabled = true;
    const r = await api("/api/quality/dismiss", { method: "POST", body: { key: b.dataset.qdismiss, dismissed: b.dataset.on === "1" } }).catch(() => null);
    if (!r || !r.ok) { b.disabled = false; return toast((r && r.message) || "Couldn't save that. Try again.", "fail"); }
    load(); });
  el.querySelectorAll("[data-why]").forEach(r => r.onclick = r.onkeydown = e => { if (e.type === "keydown" && e.key !== "Enter") return;
    go(atPlays({ why: r.dataset.why })); });
  el.querySelectorAll("[data-lookinto]").forEach(b => b.onclick = () => { const words = debugWords(b.dataset.lookinto); if (words) runJob(`debug ${words} 168`); });
}
