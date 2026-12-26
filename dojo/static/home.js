// Home: the to-do list (every page shows its share of it), the jump pad to the apps, the health checks.
"use strict";

const CHAIN = [
  ["Request", "Seerr", ["Seerr", "Playback/Seerr signed in through Emby"]],
  ["Search", "Prowlarr", ["Prowlarr", "Search/Indexers"]],
  ["Grab", "Sonarr · Radarr", ["Sonarr", "Radarr", "Streaming chain/Sonarr → AIOStreams", "Streaming chain/Radarr → AIOStreams",
    "Streaming chain/Sonarr library folder", "Streaming chain/Radarr library folder"]],
  ["Stream", "AIOStreams", ["AIOStreams", "Streaming chain/Sonarr sees the AIOStreams library", "Streaming chain/Radarr sees the AIOStreams library"],
    { iptv: ["AIOStreams · Dispatcharr", ["Live TV/Dispatcharr channels", "Live TV/Dispatcharr", "Live TV/Emby's tuner"]] }],
  ["Play", "Emby · Bazarr", ["Emby", "Bazarr", "Playback/Emby libraries", "Playback/Subtitle providers"]],
];
function fixButton(f) {
  if (!f) return "<span></span>";
  if (f.job) return `<button class="btn" data-job="${esc(f.job)}">${esc(f.label)}</button>`;
  if (f.go) return `<button class="btn" data-goto="${esc(f.go)}">${esc(f.label)}</button>`;
  if (f.open) return `<a class="btn" href="${esc(lanUrl(f.open) + (f.path || ""))}" target="_blank" rel="noopener">${esc(f.label)}</a>`;
  return "<span></span>";
}

// Home's jump pad: one click into each app. Opened over HTTPS, an app with a public address uses it.
function jumpPad(a) {
  const list = ((a && a.apps) || []).filter(x => x.name !== "Dojo" && x.port);
  if (!list.length) return "";
  const url = x => location.protocol === "https:" && x.remote ? x.remote : lanUrl(x.port);
  return `<div class="sec"><h2>Your apps</h2><a href="#server">Addresses →</a></div>
    <div class="jumppad">${list.map(x => `<a class="jump" href="${esc(url(x))}" target="_blank" rel="noopener" title="Open ${esc(x.name)}: ${esc(x.job || "")}">${appIcon(x.name, x.icon)}<span><b>${esc(x.name)}</b><small>${esc(x.job || "")}</small></span></a>`).join("")}</div>`;
}
// Now playing: a card per stream (poster, who, where, how far, how it plays)
function playingCards(now) {
  return `<div class="playing">${now.map(x => {
    const art = x.art ? `style="--art:url('/api/art/${esc(x.art)}')"` : "";
    const how = x.via === "livetv" ? "live TV" : x.method;
    return `<div class="pcard" ${art} title="${esc(howWords(how).long)}">${poster(x.art, "poster", x.grp)}
      <div class="pc-b"><a href="#${esc(x.grp ? atTitle(x.grp, x.via) : "watching")}" class="wlink pc-t">${esc(x.title)}</a>
        <div class="pc-w">${avatar(x.user, x.user_id, "avatar sm")}${toPerson(x.user)}${x.paused ? `<span class="muted">&nbsp;· paused</span>` : ""}</div>
        <div class="pc-d">${esc([x.client, x.device].filter((v, i, l) => v && l.indexOf(v) === i).join(" on "))}</div>
        <div class="pc-f">${x.pct != null ? `<span class="pbar"><span style="width:${x.pct}%"></span></span>` : `<span style="flex:1"></span>`}${howTag(how)}</div></div></div>`;
  }).join("")}</div>`;
}
// ───────────────────────── the to-do list
// Everything that waits for you, from every page, in one list: each item with the button that deals
// with it. Home shows all of it; each page shows its own share at the top; the rail counts per page.
// What fixes itself (AIOStreams' replacements, Sonarr and Radarr looking again) and what only a
// player's own app can change (its quality setting) never goes on it.
const TODO_PAGE = { Server: "server" };
async function collectTodos() {
  const [h, home, fc, v] = await Promise.all([api("/api/health"), api("/api/home"), api("/api/filecheck"), api("/api/versions")]
    .map(p => p.then(d => d.ok === false ? null : d).catch(() => null)));
  // what couldn't be looked at just now: without it, "all good" would be a guess
  const unseen = [[h, "your apps"], [home, "stuck imports"], [fc, "damaged copies", "viewer reports"], [v, "updates"]].filter(([d]) => !d).flatMap(([, ...n]) => n);
  const out = [];
  const stuck = ((home && home.stuck) || []).filter(r => importInfo(r).st !== "ok");
  for (const r of stuck) {
    const x = importInfo(r);
    out.push({ page: "library", tag: "Library", title: `${toStory(r.title)} isn't moving into the library`, detail: esc(x.detail), actions: fixButton(x.fix) });
  }
  if (fc) {
    const App = x => x === "radarr" ? "Radarr" : "Sonarr";
    for (const r of (fc.reports || []).filter(r => r.status === "waiting"))
      out.push({ page: "library", tag: "Library", title: `Is ${toStory(r.title)} the right ${/S\d\dE\d\d/.test(r.title) ? "episode" : "movie"}?`,
        detail: `${esc(r.name)} says it's the wrong one${r.note ? `: “${esc(r.note)}”` : ""}. Only a person can tell: play a minute of it.`,
        actions: `<button class="btn primary" data-qjob="report-replace ${esc(r.id)}" data-what="${esc(r.title)}" data-file="${esc(r.file)}" data-scope="${esc(r.scope)}" title="Blocklist this release and fetch another">Replace</button> <button class="btn" data-qjob="report-dismiss ${esc(r.id)}" title="It's the right one: leave it">Keep</button>` });
    const held = fc.paused === "off" ? "you asked to decide yourself (Settings → Damaged copies)" : "today's automatic replacements are used up";
    for (const r of (fc.review || []).filter(r => r.check === "unclear" || r.check === "damaged"))
      out.push({ page: "library", tag: "Library", title: `${toStory(r.title)} ${r.check === "damaged" ? "is damaged" : "may be damaged"}`,
        detail: r.check === "damaged" ? `It broke while playing and again when read from start to end. It isn't replaced by itself because ${held}. Replace fetches another copy now.`
          : "It broke while playing, and reading the whole file couldn't finish (Emby busy or away). Replace fetches another copy; Keep leaves it.",
        actions: `<button class="btn primary" data-qjob="replace-file ${esc(r.id)}" data-what="${esc(r.title)}" data-file="${esc(r.file)}" title="Blocklist this release in ${App(r.app)} and fetch another">Replace</button> <button class="btn" data-qjob="keep-file ${esc(r.id)}" title="It plays fine: leave it, read again in 30 days">Keep</button>` });
    const seen = new Set();
    for (const e of (fc.events || []).filter(e => e.state === "manual")) {
      if (seen.has(e.title)) continue; seen.add(e.title);
      const port = e.app === "radarr" ? 7878 : 8989;
      out.push({ page: "library", tag: "Library", title: `Pick another copy of ${toStory(e.title)}`,
        detail: `It's damaged, and ${App(e.app)} has no record of grabbing it, so ninjarr can't swap it by itself. In ${App(e.app)}, use Interactive Search on it.`,
        actions: `<a class="btn" href="${esc(lanUrl(port))}" target="_blank" rel="noopener">Open ${App(e.app)}</a>` });
    }
    for (const r of (fc.aio ? fc.aio.repairs : []).filter(r => r.state === "failed"))
      out.push({ page: "library", tag: "Library", title: `${toStory(r.name)} couldn't be replaced`,
        detail: `It's damaged and no other copy was found${r.error ? ` (${esc(r.error)})` : ""}. Search for it again in Sonarr or Radarr.`, actions: "" });
  }
  for (const c of (h && h.checks) || []) {
    if (c.status !== "fail" && c.status !== "warn") continue;
    if (c.label === "Damaged copies") continue;                 // the Library items above say it, with their buttons
    if (c.label === "Broken file names" && stuck.length) continue;
    const page = TODO_PAGE[c.group] || "home";
    out.push({ page, tag: page === "server" ? "Server" : "Apps", tone: c.status, title: esc(c.todo || c.label), detail: esc(c.detail || ""), actions: fixButton(c.fix) });
  }
  if (v && v.update_available === true) {
    const n = v.news || {};
    out.push({ page: "server", tag: "Server", title: `ninjarr ${esc(n.version || "")} is ready`.replace("  ", " "),
      detail: `${n.changes ? plural(n.changes.length, "change") + ". " : ""}A backup is made first; streams stop for a minute or two.`,
      actions: `<button class="btn primary" data-job="update">Update</button>` });
  }
  // fails first, then what waits on a click, then the rest
  out.sort((a, b) => (b.tone === "fail") - (a.tone === "fail"));
  S.todo = { at: Date.now(), list: out, h, home, fc, v, unseen };
  setBadges(out);
  return S.todo;
}
function setBadges(list) {
  document.querySelectorAll(".rail [data-badge]").forEach(b => {
    const n = list.filter(t => t.page === b.dataset.badge && b.dataset.badge !== "home").length;
    b.hidden = !n; b.textContent = n;
  });
}
const todoList = (list, tags = true) => !list.length ? "" : `<div class="todo">${list.map(t => `<div class="t ${t.tone || ""}">
    <div><h3><span>${t.title}</span>${tags && t.tag ? `<span class="where">${t.tag}</span>` : ""}</h3>${t.detail ? `<p>${t.detail}</p>` : ""}</div>
    <div class="actions">${t.actions || ""}</div></div>`).join("")}</div>`;
// the buttons in a to-do list (and anywhere else they appear)
function bindActions(el, reload) {
  el.querySelectorAll("[data-job]").forEach(b => b.onclick = async () => {
    const v = S.todo && S.todo.v;
    if (b.dataset.job === "update" && v && v.update_available === true && v.news) {
      const n = v.news, to = n.version && n.version !== v.ninjarr ? ` to ${n.version}` : "";
      if (!(await ask({ title: `Update ninjarr${to}?`, ok: "Update",
          body: `${plural(n.changes.length, "change")}${n.apps.length ? `, ${plural(n.apps.length, "app")} on a new version` : ""}. A backup is made first, so you can go back with Restore. Streams stop for a minute or two while the apps restart.` }))) return;
    }
    runJob(b.dataset.job);
  });
  el.querySelectorAll("[data-goto]").forEach(b => b.onclick = () => go(b.dataset.goto));
  el.querySelectorAll("[data-qjob]").forEach(b => b.onclick = async () => {
    const { what, file, scope } = b.dataset, more = { season: " The viewer asked for the whole season, so all of its files go.", series: " The viewer asked for the whole series, so all of its files go." }[scope] || "";
    if (/replace/.test(b.dataset.qjob) && !(await ask({ title: `Replace ${what}?`, ok: "Replace",
        body: `${file ? `${file}\n\n` : ""}This copy is deleted and its release never picked again. Sonarr or Radarr then looks for another one; until it's found, nobody can watch it.${more}` }))) return;
    b.parentNode.querySelectorAll("button").forEach(x => x.disabled = true);
    const done = await quietJob(b.dataset.qjob);
    toast(done ? (/replace/.test(b.dataset.qjob) ? "Blocklisted; another copy is on its way." : "Kept.") : "That didn't go through. Try again in a minute.", done ? "ok" : "fail");
    reload && reload();
  });
  el.querySelectorAll("[data-details]").forEach(b => b.onclick = async () => {
    const d = await api(`/api/reports/${b.dataset.details}/details`);
    if (!d.ok) { toast(d.message || "Couldn't load the details.", "fail"); return; }
    toast(await copyText(d.text) ? "Copied. Paste it wherever you ask for help." : "Your browser didn't allow copying.", "ok");
  });
  el.querySelectorAll("[data-help]").forEach(b => b.onclick = () => showHelp(b.dataset.help));
}
// "?" next to a heading: how a part of Dojo works, in a panel instead of on the page every visit
function showHelp(key) {
  const h = HELP[key]; if (!h) return;
  const d = $("#helpdlg");
  $("#helptitle").textContent = h[0]; $("#helpbody").innerHTML = h[1];
  $("#helpclose").onclick = () => d.close();
  d.showModal();
}
const HELP = {
  checks: ["How damaged copies are found", `<p>Some copies on usenet are damaged: they skip, stop early or jump to the end. ninjarr finds them in three ways and has Sonarr or Radarr fetch a working copy, so you don't have to.</p>
    <h4>Full check, by AIOStreams</h4><p>Asks your usenet providers for every part of each release. Finds damage anywhere in a release, even in parts nobody has watched yet. New releases are checked often, ones older than a month once a month.</p>
    <h4>While playing, by ninjarr</h4><p>Some releases have every part on usenet, yet one part holds zeros, or pieces that don't fit together, so the video breaks at the same spot. ninjarr reads AIOStreams' log every 5 minutes and finds the file it was serving.</p>
    <h4>Then a full read</h4><p>A break while playing can be a one-off, so ninjarr then reads that whole file through Emby's own player, one file at a time and only while nobody watches. Only if the video breaks there too is the release replaced (at most 10 a day). If it plays through, it stays. If it can't finish, it waits for you under Needs you.</p>
    <h4>Reports from viewers</h4><p>The people who watch can report a title on the Report a problem page (Settings → Report a problem). ninjarr checks the file and replaces it when it's damaged; a wrong movie or episode waits for you.</p>`],
};
const helpBtn = key => `<button type="button" class="help" data-help="${key}" aria-label="How this works">?</button>`;

// ───────────────────────── home
async function pageHome() {
  poll(await draw(`<div class="sk-stack">${sk(70, "50%")}${sk(160)}${sk(24, "24%")}${sk(110)}</div>`, async () => {
    const [T, st] = await Promise.all([collectTodos(), api("/api/stack?window=7d").catch(() => null)]);
    const checks = (T.h && T.h.checks) || [], a = await api("/api/apps").catch(() => null);
    const home = T.home || {}, now = home.now || [], wk = home.week || {};
    const todo = T.list, fails = todo.filter(t => t.tone === "fail");
    const unseen = T.unseen.length ? `Couldn't check ${andList(T.unseen)} just now; Dojo tries again by itself.` : "";
    const status = !todo.length && unseen
      ? `<div class="status"><span class="todomark" aria-hidden="true">?</span><div><p class="big">Couldn't check everything</p><p class="sub">${unseen}${checks.length ? " Nothing else needs you." : ""}</p></div></div>`
      : !todo.length
      ? `<div class="status"><span class="okmark" aria-hidden="true">✓</span><div><p class="big">All good</p><p class="sub">Nothing needs you.${now.length ? "" : " Nobody is watching right now."}</p></div></div>`
      : `<div class="status"><span class="todomark ${fails.length ? "fail" : ""}" aria-hidden="true">${todo.length}</span><div><p class="big">${todo.length === 1 ? "1 thing needs you" : `${todo.length} things need you`}</p>
          <p class="sub">${[fails.length ? "Something is broken: it's at the top." : unseen ? "" : "Everything else works.", unseen].filter(Boolean).join(" ")}${now.length ? "" : " Nobody is watching right now."}</p></div></div>`;
    // this week: what was watched, what ninjarr fixed by itself, what arrived
    const fixed = T.fc ? (T.fc.events || []).filter(e => e.state === "replaced" && e.by !== "you" && Date.now() / 1000 - e.at < 7 * 86400).length
      + ((T.fc.aio && T.fc.aio.repairs) || []).filter(r => r.state === "done" && Date.now() / 1000 - (r.at || 0) < 7 * 86400).length : null;
    const arrived = st && st.flow && !st.no_answer.some(x => x === "Sonarr" || x === "Radarr") ? st.flow.imports : null;
    const recap = `<div class="recap">
        <div><b>${wk.hours != null ? hrs(wk.hours) : "–"}</b><span>watched${wk.viewers ? ` by ${plural(wk.viewers, "person", "people")}` : ""}</span></div>
        <div><b>${fixed ?? "–"}</b><span>damaged ${fixed === 1 ? "copy" : "copies"} replaced by ${fixed === 1 ? "itself" : "themselves"}</span></div>
        <div><b>${arrived ?? "–"}</b><span>new episodes and films arrived</span></div></div>`;
    // the chain, one line: tap a step for its checks, or see them all
    const by = k => checks.find(c => c.label === k || `${c.group}/${c.label}` === k);
    const steps = CHAIN.map(([what, who, keys, extra]) => {
      if (extra && extra.iptv && a && a.iptv) keys = keys.concat(extra.iptv[1]);
      const cs = keys.map(by).filter(Boolean), s = cs.some(c => c.status === "fail") ? "fail" : cs.some(c => c.status === "warn") ? "warn" : "ok";
      return { what, who, s, cs };
    });
    const bad = checks.filter(c => c.status === "fail" || c.status === "warn").length;
    const row = c => `<div class="item ${c.status}"><span class="mark" aria-label="${c.status}"></span>
          <div><h3>${esc(c.label)}</h3>${c.detail ? `<div class="detail">${esc(c.detail)}</div>` : ""}</div>${fixButton(c.fix)}</div>`;
    const groups = [...new Set(checks.map(c => c.group))];
    const all = groups.map(g => `<div class="group-title">${esc(g)}</div><div class="checks">${checks.filter(c => c.group === g).map(row).join("")}</div>`).join("");
    // one step's checks at a time, or all of them; what's open stays open while the page updates itself
    const shown = k => S.open.has(`step:${k}`), box = (k, body) => `<div data-box="${k}" ${shown(k) ? "" : "hidden"}>${body}</div>`;
    const chain = !checks.length ? "" : `<div class="chainline" role="group" aria-label="The streaming chain">${steps.map((x, i) => `${i ? `<span class="arr" aria-hidden="true">→</span>` : ""}
        <button class="s ${x.s}" data-step="${i}" aria-expanded="${shown(i)}" title="${esc(x.who)}"><i aria-hidden="true"></i>${x.what}</button>`).join("")}
        <span class="cl-t">${bad ? `${plural(bad, "check")} of ${checks.length} need${bad === 1 ? "s" : ""} a look` : `All ${checks.length} checks pass`} · <button class="linkbtn" data-step="all" aria-expanded="${shown("all")}">See them</button></span></div>
        <div id="stepchecks">${steps.map((x, i) => box(i, `<div class="group-title">${x.what} · ${esc(x.who)}</div><div class="checks">${x.cs.map(row).join("")}</div>`)).join("")}${box("all", all)}</div>`;
    return { html: `${status}${todoList(todo)}${jumpPad(a)}
      ${now.length ? `<div class="sec"><h2>Playing now</h2><a href="#watching">Watching →</a></div>${playingCards(now)}` : ""}
      <div class="sec"><h2>This week</h2></div>${recap}${chain}`, bind(el, reload) {
      bindActions(el, reload);
      el.querySelectorAll("[data-step]").forEach(b => b.onclick = () => {
        const k = `step:${b.dataset.step}`, was = S.open.has(k);
        S.open.clear(); if (!was) S.open.add(k);
        el.querySelectorAll("[data-step]").forEach(x => x.setAttribute("aria-expanded", S.open.has(`step:${x.dataset.step}`)));
        el.querySelectorAll("[data-box]").forEach(x => { x.hidden = !S.open.has(`step:${x.dataset.box}`); });
      });
    } };
  }), 30000);
}

// A download Sonarr/Radarr finished but didn't import, and where ninjarr's fix for broken file
// names is with it (lib/namefix.sh); shown on Home only while there's one, or one was just fixed
function importInfo(r) {
  const App = r.app === "radarr" ? "Radarr" : "Sonarr", port = r.app === "radarr" ? 7878 : 8989;
  const open = { open: port, path: "/activity/queue", label: `Open ${App}` };
  const what = `${App} · ${r.files} ${r.files === 1 ? "file" : r.app === "radarr" ? "files" : "episodes"}`;
  const mins = m => m < 1 ? "under a minute" : m === 1 ? "1 min" : m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
  const them = r.files === 1 ? "it" : "them";
  let st = "warn", detail, fix = null;
  switch (r.state) {
    case "broken":
      detail = `${what} · some file names are broken, so ${App} can't import ${them}. ninjarr imports ${them} by hand `
        + (r.fix_in_min > 0 ? `in about ${mins(r.fix_in_min)}` : "at its next check") + ".";
      fix = { job: "fix-imports", label: "Fix now" }; break;
    case "linked":
      detail = `${what} · ninjarr put ${r.linked === 1 ? "the file" : `${r.linked} files`} in the library by hand and is waiting for ${App} to pick ${them} up. The download leaves the queue by itself.`; break;
    case "gaveup":
      st = "fail"; detail = `${what} · some files never showed up in ${App}. Use Manual Import there, or remove it from the queue with "Blocklist release" ticked.`;
      fix = open; break;
    case "names-ok":
      if ((r.age_min || 0) < 30) { st = "ok"; detail = `${what} · moving into the library for ${mins(r.age_min || 0)}.`; break; }
      detail = `${what} · stuck for ${mins(r.age_min)}. Its file names are fine, so it's something else${r.why ? `: ${r.why}` : `, ${App}'s queue says what`}.`;
      fix = open; break;
    case "fixed":
      st = "ok"; detail = `${App} · fixed ${mins(r.ago_min)} ago: ${r.files ? `${r.files} ${r.files === 1 ? "file" : "files"} imported by hand` : "it was all in already"}.`; break;
    default:
      st = "ok"; detail = `${what} · moving into the library${r.why ? `: ${r.why}` : "."}`;
  }
  return { st, detail, fix };
}
