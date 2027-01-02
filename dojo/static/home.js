// Home: does anything need me? The to-do list, the jump pad to the apps, who's watching, the week, the health checks.
"use strict";

async function pageHome() {
  poll(await draw(skeleton([64, "46%"], 190, [22, "20%"], 132, [22, "20%"], 104), async () => {
    const [T, st, apps] = await Promise.all([collectTodos(), api("/api/stack?window=7d").catch(() => null), api("/api/apps").catch(() => null)]);
    const now = (T.home && T.home.now) || [];
    return { html: `${statusLine(T, now)}${todoList(T.list, true)}${jumpPad(apps)}
      ${now.length ? sec("Playing now", `<a href="#watching">Watching ${icon("go")}</a>`) + playingCards(now) : ""}
      ${sec("This week")}${weekStats(T, st)}${chain((T.health && T.health.checks) || [], apps)}`, bind: bindHome };
  }), 30000);
}
function bindHome(el, reload) {
  bindActions(el, reload);
  // one step's checks at a time, or all of them; what's open stays open while the page updates itself
  el.querySelectorAll("[data-step]").forEach(b => b.onclick = () => {
    const key = `step:${b.dataset.step}`, was = S.open.has(key);
    S.open.clear(); if (!was) S.open.add(key);
    el.querySelectorAll("[data-step]").forEach(x => x.setAttribute("aria-expanded", S.open.has(`step:${x.dataset.step}`)));
    el.querySelectorAll("[data-box]").forEach(x => { x.hidden = !S.open.has(`step:${x.dataset.box}`); });
  });
}

// how things stand, in one line
function statusLine(T, now) {
  const n = T.list.length, broken = T.list.some(t => t.tone === "fail"), nobody = now.length ? "" : "Nobody is watching right now.";
  const unseen = T.unseen.length ? `Couldn't check ${andList(T.unseen)} just now; Dojo tries again by itself.` : "";
  const [tone, mark, big, sub] = n ? [broken ? "fail" : "needs", n, n === 1 ? "1 thing needs you" : `${n} things need you`, broken ? "Something is broken: it's at the top." : unseen ? "" : "Everything else works."]
    : unseen ? ["needs", "?", "Couldn't check everything", T.health ? "Nothing else needs you." : ""]
    : ["ok", icon("check"), "All good", "Nothing needs you."];
  return `<div class="status ${tone}"><span class="orb" aria-hidden="true">${mark}</span><div><h2 class="big">${big}</h2><p class="sub">${[sub, unseen, nobody].filter(Boolean).join(" ")}</p></div></div>`;
}

// One click into each app. Opened over HTTPS, an app with a public address uses it.
function jumpPad(a) {
  const list = ((a && a.apps) || []).filter(x => x.name !== "Dojo" && x.port);
  if (!list.length) return "";
  const url = x => location.protocol === "https:" && x.remote ? x.remote : lanUrl(x.port);
  // two even rows, or one when they fit
  return `${sec("Your apps", `<a href="#server">Addresses ${icon("go")}</a>`)}
    <div class="jumppad" style="--n:${list.length};--half:${Math.ceil(list.length / 2)}">${list.map(x => `<a class="jump panel" href="${esc(url(x))}" target="_blank" rel="noopener">${appIcon(x.name, x.icon)}
      <span><b>${esc(x.name)}</b><small>${esc(x.job || "")}</small></span>${icon("open")}</a>`).join("")}</div>`;
}

// a card per stream: poster, who, where, how far, how it plays
function playingCards(now) {
  return `<div class="playing">${now.map(x => {
    const how = x.via === "livetv" ? "live TV" : x.method;
    return `<div class="pcard panel" ${x.art ? `style="--art:url('/api/art/${esc(x.art)}')"` : ""}>${poster(x.art, "poster", x.grp)}
      <div class="pc-b"><a href="#${esc(x.grp ? atTitle(x.grp, x.via) : "watching")}" class="wlink pc-t">${esc(x.title)}</a>
        <div class="pc-w">${avatar(x.user, x.user_id, "avatar sm")}${toPerson(x.user)}${x.paused ? `<span class="muted">paused</span>` : ""}</div>
        <div class="pc-d">${esc([...new Set([x.client, x.device].filter(Boolean))].join(" on "))}</div>
        <div class="pc-f">${x.pct != null ? meter(x.pct, "live") : ""}${howTag(how)}</div></div></div>`;
  }).join("")}</div>`;
}

// this week: what was watched, what ninjarr fixed by itself, what arrived
function weekStats(T, st) {
  const week = (T.home && T.home.week) || {}, since = Date.now() / 1000 - 7 * 86400;
  const fixed = T.files ? (T.files.events || []).filter(e => e.state === "replaced" && e.by !== "you" && e.at > since).length
    + ((T.files.aio && T.files.aio.repairs) || []).filter(r => r.state === "done" && (r.at || 0) > since).length : null;
  const arrived = st && st.flow && !st.no_answer.some(x => x === "Sonarr" || x === "Radarr") ? st.flow.imports : null;
  return stats([
    [week.hours != null ? hrs(week.hours) : "–", `watched${week.viewers ? ` by ${plural(week.viewers, "person", "people")}` : ""}`],
    [fixed ?? "–", `damaged ${fixed === 1 ? "copy" : "copies"} replaced automatically`],
    [arrived ?? "–", "new episodes and films arrived"]]);
}

// From a request to the screen: the apps a title passes through, and the health checks behind each step
const CHAIN = [
  ["Request", "Seerr", ["Seerr", "Playback/Seerr signed in through Emby"]],
  ["Search", "Prowlarr", ["Prowlarr", "Search/Indexers"]],
  ["Grab", "Sonarr · Radarr", ["Sonarr", "Radarr", "Streaming chain/Sonarr → AIOStreams", "Streaming chain/Radarr → AIOStreams",
    "Streaming chain/Sonarr library folder", "Streaming chain/Radarr library folder"]],
  ["Stream", "AIOStreams", ["AIOStreams", "Streaming chain/Sonarr sees the AIOStreams library", "Streaming chain/Radarr sees the AIOStreams library"],
    ["Live TV/Dispatcharr channels", "Live TV/Dispatcharr", "Live TV/Emby's tuner"]],
  ["Play", "Emby · Bazarr", ["Emby", "Bazarr", "Playback/Emby libraries", "Playback/Subtitle providers"]],
];
function chain(checks, apps) {
  if (!checks.length) return "";
  const find = key => checks.find(c => c.label === key || `${c.group}/${c.label}` === key), has = (list, status) => list.some(c => c.status === status);
  const steps = CHAIN.map(([what, who, keys, tv = []]) => {
    const mine = [...keys, ...(apps && apps.iptv ? tv : [])].map(find).filter(Boolean);
    return { what, who, mine, status: has(mine, "fail") ? "fail" : has(mine, "warn") ? "warn" : "ok" };
  });
  const look = checks.filter(c => c.status === "fail" || c.status === "warn"), bad = look.length;
  const list = of => lines(of.map(c => line({ title: esc(c.label), text: esc(c.detail || ""), right: fixButton(c.fix), status: c.status })));
  const open = key => S.open.has(`step:${key}`), box = (key, body) => `<div data-box="${key}" ${open(key) ? "" : "hidden"}>${body}</div>`;
  const groups = [...new Set(checks.filter(c => !look.includes(c)).map(c => c.group))];
  return `${sec("From request to screen", `<button class="linkbtn ${bad ? "meh" : ""}" data-step="all" aria-expanded="${open("all")}">${bad ? `${plural(bad, "check")} of ${checks.length} need${bad === 1 ? "s" : ""} a look` : `All ${checks.length} checks pass`}${icon("chev", "chev")}</button>`)}
    <div class="chain panel" role="group" aria-label="The apps a title passes through">${steps.map((x, i) =>
      `<button class="${x.status}" data-step="${i}" aria-expanded="${open(i)}"><i aria-hidden="true">${icon(x.status === "ok" ? "check" : "alert")}</i><b>${x.what}</b><small>${x.who}</small></button>`).join("")}</div>
    <div class="stepchecks">${steps.map((x, i) => box(i, `<h3 class="sub">${x.what} <span class="muted">· ${x.who}</span></h3>${list(x.mine)}`)).join("")}
      ${box("all", (bad ? `<h3 class="sub">Needs a look</h3>${list(look)}` : "") + groups.map(g => `<h3 class="sub">${esc(g)}</h3>${list(checks.filter(c => c.group === g && !look.includes(c)))}`).join(""))}</div>`;
}
