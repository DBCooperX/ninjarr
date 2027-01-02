// Watching: who watched what, and does it play well? The period at a glance; every play, a person and a title have
// their own pages (plays.js, person.js, title.js).
"use strict";

// what the page shows: its view (stats, history, person, title) with what that one is about, and the switches' positions
const W = { view: "stats", page: 1, q: "", kind: "", user: "", why: "", metric: "plays", top: "series", rank: "hours" };
const WATCH_PERIODS = ["24h", "7d", "30d", "90d", "all"];
async function pageWatching() {
  const { view } = W, show = { stats: watchStats, history: watchHistory, person: watchPerson, title: watchTitle }[view];
  if (view === "stats" || view === "person") periodBar("watching", WATCH_PERIODS);
  const shapes = { stats: [92, [22, "18%"], 300, [22, "18%"], 110], history: [42, 560], person: [[88, "40%"], 92, [22, "18%"], 210, 300], title: [[252, "100%"], [22, "18%"], 320] }[view];
  poll(await draw(skeleton(...shapes), async () => {
    const html = await show();
    return html == null ? null : { html, bind(el, reload) { bindWatching(el, reload); bindActions(el, reload); } };
  }), 60000);
}
const watchPeriod = () => periodOf("watching", WATCH_PERIODS);
const noHistory = message => `<div class="empty"><h3>No watch history</h3><p>${esc(message || "")}</p></div>`;
// one meaning per colour: what was watched in colour; how it played in greys, with conversion in amber
const SER = { Episodes: "var(--s1)", Movies: "var(--s2)", "Live TV": "var(--s3)", "Direct play": "var(--n1)", "Direct stream": "var(--n2)", Transcode: "var(--warn)", File: "var(--n1)", "On screen": "var(--n2)" };
const PLAYED = { "Direct play": "Played as is", "Direct stream": "Repackaged", Transcode: "Converted" };
const first = text => text ? text[0].toUpperCase() + text.slice(1) : "";

async function watchStats() {
  const win = watchPeriod(), span = spanOf(win);
  const [d, home] = await Promise.all([api(`/api/watching?window=${win}`), api("/api/home").catch(() => null)]);
  if (!d.ok) return d.message ? noHistory(d.message) : null;
  const playing = (home && home.now) || [], T = d.totals;
  const since = `Recorded since ${esc(whenIn(d.since))}.${T.from_log ? ` ${plural(T.from_log, "play")} in this period came from Emby's activity log (start and stop only, so no pauses or stream details).` : ""}`;
  const now = playing.length ? sec("Playing now") + playingCards(playing) : "";
  if (!T.plays) return `${now}<div class="empty"><h3>Nothing watched in ${span}</h3><p>${since} Plays of a minute or more count, in Emby and straight from Dispatcharr.</p></div>`;
  const heavy = d.reasons.find(x => reasonHelp(x.reason).load === "heavy"), because = heavy && esc(heavy.reason.replace(/^the device /, "it "));
  return `${now}${playing.length ? `<div class="gap"></div>` : ""}
    ${stats([
      [hrs(T.hours), `watched in ${span} · ${plural(T.plays, "play")}`],
      [T.viewers, `${T.viewers === 1 ? "person" : "people"} watched · ${plural(T.titles, "different title")}`],
      [`${T.transcode_pct}%`, `of the time Emby had to convert${because ? ` · mostly: ${because.toLowerCase()}` : ""}`, { tone: T.transcode_pct >= 30 ? "meh" : "", pct: T.transcode_pct }]])}
    <div class="toprow">${topTitles(d.cards)}<section>${sec("People")}${peopleCards(d.cards.people.map(x => ({ ...x, right: `${hrs(x.hours)} · ${plural(x.plays, "play")}` })))}</section></div>
    ${sec("Details")}${folds([whenFold(d), playbackFold(d, because),
      `<a class="fold linkfold" href="#plays"><span class="tile">${icon("list")}</span><h3>All plays</h3><div class="sum">${plural(T.plays, "play")} in ${span} · search by person, title or player</div>${icon("go", "chev")}</a>`])}
    <p class="note">${since}</p>`;
}

// the titles watched most, one kind at a time
function topTitles(C) {
  const kinds = [["series", "Series"], ["movies", "Movies"], ["channels", "Live TV"]].filter(([k]) => C[k].hours.length);
  if (!kinds.length) return "";
  if (!kinds.some(([k]) => k === W.top)) W.top = kinds[0][0];
  const about = x => W.rank === "viewers" ? `${plural(x.viewers, "viewer")} · ${hrs(x.hours)}` : `${hrs(x.hours)} · ${W.top === "series" ? plural(x.plays, "play") : plural(x.viewers, "viewer")}`;
  return `<section>${sec(`Top ${W.top === "channels" ? "live TV" : W.top}`, `<div class="switches">${kinds.length > 1 ? seg("data-wtop", W.top, kinds, "Kind") : ""}${seg("data-wrank", W.rank, [["hours", "Most time"], ["viewers", "Most people"]], "Rank by")}</div>`)}
    <ol class="tops">${C[W.top][W.rank].map((x, i) => `<li><span class="tops-p">${poster(x.art, "poster", x.name)}<span class="rank">${i + 1}</span></span>
      <b title="${esc(x.name)}">${toTitle(x.name, x.via)}</b><small>${about(x)}</small></li>`).join("")}</ol></section>`;
}
// people side by side: [name, user_id, hours] with what stands at the RIGHT of the name and a line BELOW it
function peopleCards(people) {
  const most = Math.max(...people.map(x => x.hours), 0.01);
  return `<div class="people panel">${people.map(x => `<div>${avatar(x.name, x.user_id)}<div><div class="pl-t"><b>${toPerson(x.name)}</b><span>${x.right}</span></div>${meter(100 * x.hours / most, "live")}${x.below ? `<small>${x.below}</small>` : ""}</div></div>`).join("")}</div>`;
}

// when: day by day, and the week hour by hour
function whenFold(d) {
  const T = d.totals, unit = d.step === 3600 ? "hour" : d.step === 86400 ? "day" : "week", hours = W.metric === "hours";
  const kinds = ["Episodes", "Movies", "Live TV"].filter(k => d.by_time.some(b => b[W.metric][k]));
  return fold("watch.when", "calendar", "When", "by day, and hour by hour", `
    ${facts([`At most <b>${T.peak}</b> at the same time${T.peak_at ? ` (${esc(when(T.peak_at))})` : ""}`, T.live_pct && `<b>${T.live_pct}%</b> of the time was live TV`,
      T.finished_pct != null && `<b>${T.finished_pct}%</b> of episodes and movies were watched to the end`, T.paused_h && `<b>${hrs(T.paused_h)}</b> on pause`,
      d.longest && `Longest single play <b>${hrs(d.longest.hours)}</b> · ${esc(d.longest.user)}, ${esc(d.longest.title)}`])}
    <div class="cols">
      ${chartBox("Over time", colChart({ labels: d.by_time.map(b => b.label), unit: hours ? "h" : "", height: 200, series: kinds.map(k => ({ name: k, color: SER[k], values: d.by_time.map(b => b[W.metric][k]) })) }),
        `${hours ? "Hours watched" : "How often something was played"} per ${unit}, split into episodes, movies and live TV.`, seg("data-wmetric", W.metric, [["plays", "Plays"], ["hours", "Hours"]], "Measure"))}
      ${chartBox("Hour by hour", heatGrid(d.heat), "Each square is one hour of one weekday; the brighter, the more was watched then. Hours per weekday on the right, per time of day along the bottom.")}
    </div>`);
}

// how it plays: as is or converted, in which size, by player, and why
function playbackFold(d, because) {
  const unit = d.step === 3600 ? "hour" : d.step === 86400 ? "day" : "week", labels = d.by_time.map(b => b.label);
  const hows = Object.keys(PLAYED).filter(k => d.by_time.some(b => b.how[k]));
  const summary = [`Emby converted ${d.totals.transcode_pct}% of the watch time`, d.devices.length && plural(d.devices.length, "player"), because && `mostly because ${because}`].filter(Boolean).join(" · ");
  return fold("watch.playback", "convert", "How it plays", summary, `
    <div class="cols">
      ${hows.length ? chartBox("As is or converted", colChart({ labels, unit: "h", height: 170, series: hows.map(k => ({ name: PLAYED[k], color: SER[k], values: d.by_time.map(b => b.how[k]) })) }),
        `Hours per ${unit}. <b>Played as is</b>: the player handles the file. <b>Repackaged</b>: Emby only repacks it, almost no work. <b>Converted</b>: Emby converts the picture (real work for the server) or the sound (little) while you watch.`) : ""}
      ${d.resolution.length ? chartBox("Picture", colChart({ labels: d.resolution.map(r => r.res), height: 170, every: 1, grouped: true,
          series: [{ name: "In the file", color: SER.File, values: d.resolution.map(r => r.source) }, { name: "Sent to the player", color: SER["On screen"], values: d.resolution.map(r => r.stream) }] }),
        "Plays by picture size: what the file has, and what Emby sent to the player. When the second is lower, Emby shrank the picture.") : ""}
    </div>
    <h3 class="sub">Players</h3>
    <div class="tablewrap panel"><table class="cards"><thead><tr><th>Player</th><th>Plays</th><th>Hours</th><th>Converted by Emby</th><th>Main reason</th></tr></thead><tbody>
      ${d.devices.map(x => `<tr><td class="c-title">${esc(x.device)}</td><td class="num" data-l="Plays">${x.plays}</td><td class="num" data-l="Hours">${hrs(x.hours)}</td>
        <td class="num" data-l="Converted"><span class="${x.transcode_pct >= 50 ? "meh" : x.transcode_pct ? "" : "good"}">${x.transcode_pct}%</span></td>
        <td class="muted" ${x.why ? `data-l="Main reason"` : ""}>${x.why ? esc(first(x.why)) : `<span class="only-wide">–</span>`}</td></tr>`).join("")}</tbody></table></div>
    <p class="note">Converted by Emby: the share of each player's watch time that Emby had to convert because the player can't handle the file.</p>
    ${qualityNote(d.quality)}
    ${d.reasons.length ? `<h3 class="sub">Why Emby converts</h3>${reasonsTable(d.reasons)}<p class="note">Pick a row to see those plays.</p>` : ""}`);
}

// Why Emby converts, heaviest first, in plain words: what happened, how much work it is for the
// server, and what you can do about it. A row opens those plays.
const LOAD = { heavy: ["meh", "Heavy for the server"], light: ["good", "Light for the server"], setting: ["", "Caused by a setting"] };
const REASONS = [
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
    "Library → Language and picture → Look for better swaps AV1 files for a format most players handle."],
  [/./, "heavy", "The video is encoded in a way this player can't handle (for example 10-bit or an unusual profile), so Emby re-encodes the picture while you watch.",
    "Usually only fixed by a different version of the file or a newer player."],
];
function reasonHelp(reason) {
  const [, load, what, help] = REASONS.find(([re]) => re.test(reason.toLowerCase()));
  return { load, what, help };
}
const reasonsTable = reasons => `<div class="tablewrap panel"><table class="cards rtable"><thead><tr><th>Reason</th><th>Plays</th><th>Players</th><th>What happens</th><th>What helps</th></tr></thead><tbody>
  ${reasons.map(x => { const h = reasonHelp(x.reason), [tone, label] = LOAD[h.load];
    return `<tr data-why="${esc(x.reason)}" tabindex="0" role="link"><td class="c-title">${esc(first(x.reason))}</td><td class="num" data-l="Plays">${x.n}</td>
      <td data-l="Players">${esc(x.players.join(", "))}${x.more_players ? ` <span class="muted">+${x.more_players}</span>` : ""}</td>
      <td data-l="What happens"><span class="${tone}">${label}.</span> <span class="muted">${esc(h.what)}</span></td><td class="muted" data-l="What helps">${esc(h.help)}</td></tr>`; }).join("")}</tbody></table></div>`;

// Players that asked Emby for less than the file has (their own quality setting). Only that player's
// Emby app can change it, so it's a note here, never "Needs you"; a player you can't change
// (a TV, a guest's phone) can be dismissed, and Home's health check leaves it out.
function qualityNote(players) {
  if (!players || !players.length) return "";
  return `<h3 class="sub">Quality setting in the players</h3>
    <div class="tablewrap panel"><table class="cards"><thead><tr><th>Player</th><th>Made smaller</th><th>Where</th><th></th></tr></thead><tbody>${players.map(p => `<tr class="${p.dismissed ? "dimmed" : ""}">
      <td class="c-title">${esc(p.device || p.app)}${p.device && p.app && p.device !== p.app ? ` <span class="meta small">${esc(p.app)}</span>` : ""}</td>
      <td class="num" data-l="Made smaller">${hrs(p.hours)}</td><td class="muted" data-l="Where">${p.away ? "Away from home" : "At home"}</td>
      <td class="c-end">${p.dismissed ? `<span class="muted small">Dismissed</span><button class="btn plain small" data-qdismiss="${esc(p.key)}" data-on="0">Show again</button>`
        : `<button class="btn quiet small" data-qdismiss="${esc(p.key)}" data-on="1" title="You can't change this player: stop mentioning it">Dismiss</button>`}</td></tr>`).join("")}</tbody></table></div>
    <p class="note">These players asked Emby for a lower quality than the file has, so Emby made a smaller copy while they watched. Only the player's own Emby app can change that: set its quality to the highest in its playback settings. Can't change one (a TV, a guest's phone)? Dismiss it and Home stops mentioning it.</p>`;
}

// clicks inside Watching and its pages (called after each render)
function bindWatching(el, reload) {
  bindCharts(el);
  const each = (attr, act) => el.querySelectorAll(`[data-${attr}]`).forEach(b => b.onclick = () => act(b));
  each("wmetric", b => { W.metric = b.dataset.wmetric; reload(); });
  each("wtop", b => { W.top = b.dataset.wtop; reload(); });
  each("wrank", b => { W.rank = b.dataset.wrank; reload(); });
  each("qdismiss", async b => {
    b.disabled = true;
    const r = await api("/api/quality/dismiss", { method: "POST", body: { key: b.dataset.qdismiss, dismissed: b.dataset.on === "1" } }).catch(() => ({}));
    if (!r.ok) { b.disabled = false; toast(r.message || "Couldn't save that. Try again.", "fail"); return; }
    reload();
  });
  el.querySelectorAll("[data-why]").forEach(r => r.onclick = r.onkeydown = e => { if (e.type === "click" || e.key === "Enter") go(atPlays({ why: r.dataset.why })); });
  each("lookinto", b => { const words = debugWords(b.dataset.lookinto); if (words) runJob(`debug ${words} 168`); });
  bindPlays(el, reload);
}
