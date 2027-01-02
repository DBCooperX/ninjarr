// Dojo's page code: plain JavaScript, no build step. The markup is templates/index.html, which loads these files
// in order; they share one scope. This one: what every page is built from.
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");
// what's on screen: the page, its address, turn (goes up with every page opened, so a slow answer for one that's
// gone is dropped), and open (the parts someone opened, kept over live updates)
let S = { session: null, page: "home", at: "home", turn: 0, timers: [], base: [], dirty: false, open: new Set() };

async function api(path, opts = {}) {
  const o = { headers: { "Content-Type": "application/json", "X-Dojo": "1" }, ...opts };
  if (o.body && typeof o.body !== "string") o.body = JSON.stringify(o.body);
  const r = await fetch(path, o);
  let data = {};
  try { data = await r.json(); } catch (_) {}
  if (r.status === 401 && path !== "/api/login") { boot(); throw new Error("signed out"); }
  if (!r.ok && data.ok === undefined) data.ok = false;
  return data;
}
function clearTimers() { [...S.timers, ...S.base].forEach(clearInterval); S.timers = []; S.base = []; if (S.es) { S.es.close(); S.es = null; S.live = false; } }
const brand = () => `<img class="brand-logo" src="/static/logo.png" alt="ninjarr">`;

// ───────────────────────── small building blocks: every page is put together from these
const icon = (name, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
// how much of something: a thin line filled to PCT. TONE: meh, bad, or "" when it's only an amount
const meter = (pct, tone = "") => `<span class="meter ${tone}"><i style="width:${pct > 0 ? Math.min(100, Math.max(2, pct)).toFixed(1) : 0}%"></i></span>`;
// the few numbers at the top of a page, each [number, what it means, { tone, pct: for a share, its meter }]
const stats = cells => `<div class="stats panel">${cells.filter(Boolean).map(([n, what, { tone = "", pct } = {}]) =>
  `<div><b class="${tone}">${n}</b><span>${what}</span>${pct == null ? "" : meter(pct, tone)}</div>`).join("")}</div>`;
// a heading over a part of a page, with a link or a switch on its right
const sec = (title, right = "") => `<div class="sec"><h2>${title}</h2>${right}</div>`;
// one line in a panel: what it is, a sentence about it, its buttons or its number. STATUS puts a dot in front
const line = ({ title, text = "", right = "", status = "", cls = "" }) => `<div class="line ${cls}">${status ? `<span class="dot ${status}" role="img" aria-label="${{ ok: "fine", warn: "needs a look", fail: "broken", note: "note" }[status] || status}"></span>` : ""}
    <div><h3>${title}</h3>${text ? `<p>${text}</p>` : ""}</div>${right ? `<div class="actions">${right}</div>` : ""}</div>`;
const lines = list => `<div class="panel lines">${list.filter(Boolean).join("")}</div>`;
const pill = (text, tone = "", title = "") => `<span class="pill ${tone}"${title ? ` title="${esc(title)}"` : ""}>${text}</span>`;
const facts = list => `<ul class="facts">${list.filter(Boolean).map(x => `<li>${x}</li>`).join("")}</ul>`;
// a switch with a few positions. ATTR is the attribute its buttons carry, OPTIONS are [value, name]
const seg = (attr, now, options, label) => `<div class="seg" role="group" aria-label="${label}">${options.map(([value, name]) =>
  `<button type="button" ${attr}="${esc(value)}" aria-pressed="${now === value}">${name}</button>`).join("")}</div>`;
// A section folded away under its title and a one-line summary; open or closed is remembered.
// Every page: the problems and the numbers first, the details in folds below.
const foldHead = (ic, title, summary) => `<summary><span class="tile">${icon(ic)}</span><h3>${title}</h3><div class="sum">${summary}</div>${icon("chev", "chev")}</summary>`;
const fold = (key, ic, title, summary, body) => `<details class="fold" data-fold="${key}" ${pref("fold." + key) === "open" ? "open" : ""}>${foldHead(ic, title, summary)}<div class="fold-body">${body}</div></details>`;
const folds = list => `<div class="foldlist panel">${list.filter(Boolean).join("")}</div>`;
document.addEventListener("toggle", e => { const d = e.target; if (d.dataset && d.dataset.fold) setPref("fold." + d.dataset.fold, d.open ? "open" : "closed"); }, true);

// shown while a page loads: grey shapes about as tall as what's coming
const sk = (h, w = "100%") => `<div class="sk" style="height:${h}px;width:${w}"></div>`;
const skeleton = (...shapes) => `<div class="sk-stack">${shapes.map(x => sk(...[].concat(x))).join("")}</div>`;

function toast(msg, kind = "ok") {
  const t = document.createElement("div");
  t.className = `toast t-${kind}`;
  t.innerHTML = icon({ ok: "check", fail: "alert", info: "bell" }[kind]);
  t.append(msg);
  const leave = () => { t.classList.add("leaving"); setTimeout(() => t.remove(), 250); };
  t.onclick = leave;
  const box = $("#toasts");
  box.appendChild(t);
  // brought to the very front each time: an open dialog lies over everything else on the page
  if (box.showPopover) { if (box.matches(":popover-open")) box.hidePopover(); box.showPopover(); }
  setTimeout(leave, kind === "fail" ? 7000 : 4000);
}
// To the clipboard, and a word about it. Dojo on plain http has no navigator.clipboard, so the old way too.
async function copyText(text, done = "Copied.") {
  let ok = false;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch (_) {}
  if (!ok) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    (document.querySelector("dialog[open]") || document.body).appendChild(ta); ta.select();      // beside an open dialog nothing can be selected
    try { ok = document.execCommand("copy"); } catch (_) {}
    ta.remove();
  }
  toast(ok ? done : "Your browser didn't allow copying.", ok ? "ok" : "fail");
}
// a question before something is done; DANGER when it can't be undone. Resolves to true for "yes".
function ask({ title, body, ok = "OK", danger = false }) {
  return new Promise(res => {
    const d = $("#askdlg"), yes = $("#askok");
    $("#asktitle").textContent = title; $("#askbody").textContent = body || ""; yes.textContent = ok;
    yes.className = `btn ${danger ? "fatal" : "primary"}`;
    d.querySelectorAll("button").forEach(b => b.onclick = () => { d.close(); res(b.value === "yes"); });
    d.oncancel = () => res(false);
    d.showModal();
  });
}
const plural = (n, one, many = one + "s") => `${(n ?? 0).toLocaleString()} ${n === 1 ? one : many}`;
const andList = l => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`;
function when(ts) {
  const x = new Date(ts * 1000), n = new Date(), y = new Date(n); y.setDate(n.getDate() - 1);
  const t = x.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (x.toDateString() === n.toDateString()) return `Today, ${t}`;
  if (x.toDateString() === y.toDateString()) return `Yesterday, ${t}`;
  return `${x.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, ${t}`;
}
const whenIn = ts => when(ts).replace(/^(Today|Yesterday)/, w => w.toLowerCase());      // inside a sentence
function stamp() { S.updated = Date.now(); fresh(); }
function fresh() {
  const el = $("#fresh"); if (!el) return;
  if (!S.updated) { el.textContent = ""; return; }
  const s = Math.round((Date.now() - S.updated) / 1000);
  const when = s < 10 ? "just now" : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
  el.innerHTML = S.live && S.reload ? `<span class="live-dot" aria-hidden="true"></span>Live · updated ${when}` : `Updated ${when}`;
  el.title = S.live && S.reload ? "This page updates by itself when something happens in your apps" : "";
}
// Live updates: Dojo passes on what Sonarr, Radarr, Seerr and the players report; the open page
// reloads (once, shortly after a burst of events). The timers stay as a slow safety net.
function startLive() {
  if (S.es) S.es.close();
  if (!window.EventSource) return;
  const es = S.es = new EventSource("/api/events");
  es.onopen = () => { S.live = true; fresh(); };
  es.onerror = () => { S.live = false; fresh(); };
  es.onmessage = e => {
    let ev; try { ev = JSON.parse(e.data); } catch (_) { return; }
    if (ev.toast) toast(ev.toast, "info");
    clearTimeout(S.liveT);
    S.liveT = setTimeout(() => S.reload && !document.hidden && S.reload(), 1500);
  };
}
// a page's timer: every MS while not live, otherwise only as a 5-minute safety net
function poll(load, ms) {
  if (!load) return;                                  // the page was left while it loaded
  S.reload = load; fresh();
  S.timers.push(setInterval(() => { if (!S.live || Date.now() - (S.updated || 0) > 300000) load(); }, ms));
}

// ───────────────────────── drawing a page
// Puts HTML on the page and keeps what someone is in the middle of: opened parts, typed text, where the cursor is
const sig = x => x.id || x.tagName + JSON.stringify(x.dataset) + (x.getAttribute("href") || "");
function repaint(el, html) {
  const f = el.contains(document.activeElement) ? document.activeElement : null, was = f && sig(f);
  const cursor = f && f.selectionStart != null ? [f.selectionStart, f.selectionEnd] : null;
  const typed = [...el.querySelectorAll("[data-typed]")].map(x => [x.id, x.value]);
  const open = [...el.querySelectorAll("details[id][open]")].map(x => x.id);
  el.innerHTML = html;
  for (const id of open) { const x = document.getElementById(id); if (x) x.open = true; }
  for (const [id, v] of typed) { const x = document.getElementById(id); if (x) x.value = v; }
  const again = was && [...el.querySelectorAll("a, button, input, select, summary, [tabindex]")].find(x => sig(x) === was);
  if (again) { again.focus({ preventScroll: true }); if (cursor) again.setSelectionRange(...cursor); }
  if (S.y != null) { window.scrollTo(0, S.y); S.y = null; }      // back to a page: to where it was left
}
// Every page the same way: SKELETON first, then what LOAD brings back: { html, bind(el, reload) }. When that fails
// (or brings back nothing) the page says so, with a button to try again; a later refresh that fails leaves the page
// as it is, and the "Updated" line at the top says how old it is. Returns the function that reloads it.
async function draw(skeleton, load) {
  const el = $("#page"), turn = ++S.turn;
  let asked = 0, shown = false;
  const run = async () => {
    const n = ++asked;
    let r = null;
    try { r = await load(); } catch (e) { console.error(e); }
    if (turn !== S.turn || n !== asked) return;       // moved on, or a newer load is on its way
    el.classList.remove("busy");
    try {
      if (r) { repaint(el, r.html); if (r.bind) r.bind(el, again); if (!shown) arrive(el); shown = true; stamp(); return; }
    } catch (e) { console.error(e); shown = false; }
    if (!shown) {
      el.innerHTML = couldntLoad;
      $("[data-again]", el).onclick = () => { el.innerHTML = skeleton; run(); };
    }
  };
  const again = () => { el.classList.add("busy"); return run(); };      // asked for by a click: what's there dims until the answer is in
  S.timers.forEach(clearInterval); S.timers = []; S.reload = null;
  S.redraw = () => S.dirty ? null : run();            // after a job; never over unsaved settings
  S.again = again;
  el.classList.remove("busy"); el.innerHTML = skeleton;
  await run();
  return turn === S.turn ? run : null;
}
// a page's parts come in one after the other, once, when it opens; never on a refresh
function arrive(el) {
  clearTimeout(S.arriveT); el.classList.add("arriving");
  S.arriveT = setTimeout(() => el.classList.remove("arriving"), 900);
}
const couldntLoad = `<div class="empty"><h3>Couldn't load this</h3><p>Dojo or one of the apps didn't answer. Home shows how the apps are doing.</p><button class="btn primary" data-again>Try again</button></div>`;

// apps by port on the address this page was opened with; the public name when Caddy serves it
// Opened by its web address (dojo.<domain>), Dojo links to the apps by the VM's home address: the
// browser keeps that name on HTTPS only (HSTS), also at the apps' plain-HTTP ports.
const lanHost = () => location.protocol === "https:" && S.session && S.session.lan_ip ? S.session.lan_ip : location.hostname;
const lanUrl = port => `http://${lanHost()}:${port}`;

// Drill-down: an item opens the page in the app it comes from (a series in Sonarr, a request in
// Seerr…). src(link, html) takes a link from the server; at(app, path, html) builds one here.
const PORTS = { Sonarr: 8989, Radarr: 7878, Prowlarr: 9696, Seerr: 5055, Emby: 8096, AIOStreams: 3000, Dispatcharr: 9191 };
const src = (l, html) => l ? `<a class="src" href="${esc(lanUrl(l.port) + (l.path || ""))}" target="_blank" rel="noopener" title="Open in ${esc(l.app)}">${html}</a>` : html;
const at = (app, path, html) => src({ port: PORTS[app], path, app }, html);

// the apps' own icons, through Dojo; Dojo's is its own, and Caddy (which has none to ask for) gets a padlock: it does the HTTPS
function appIcon(name, src = /^(dojo|report a problem)/i.test(name) ? "/static/mark.png" : `/api/appicon/${name.toLowerCase()}`) {
  if (name.toLowerCase() === "caddy") return `<svg class="appicon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="#22b638" stroke-width="2.4" stroke-linecap="round"/><rect x="4.5" y="10.5" width="15" height="11" rx="2.5" fill="#22b638"/><circle cx="12" cy="15.4" r="1.7" fill="#0c0a09"/><path d="M12 16.5v2.2" stroke="#0c0a09" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  if (!src) return `<span class="appicon letter" aria-hidden="true">${esc(name[0])}</span>`;
  return `<img class="appicon" src="${esc(src)}" alt=""
    onerror="this.outerHTML='<span class=&quot;appicon letter&quot; aria-hidden=&quot;true&quot;>${esc(name[0])}</span>'">`;
}

// The two apps that keep the library: what the server calls them, their names and where they are
const arr = app => app === "radarr" ? { name: "Radarr", port: PORTS.Radarr } : { name: "Sonarr", port: PORTS.Sonarr };

// ───────────────────────── titles and people
const hrs = h => h == null ? "–" : h >= 100 ? `${Math.round(h)} h` : h >= 1 ? `${h} h` : `${Math.round(h * 60)} min`;
const initials = n => esc((n || "?").replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join("").toUpperCase() || "?");
// a picture from Emby, or the name's first letters when there's none (or it doesn't load)
const picture = (url, cls, name) => `<span class="${cls}"><span class="ph" aria-hidden="true">${initials(name)}</span>${url ? `<img src="${url}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span>`;
const poster = (id, cls = "poster", name = "") => picture(id && `/api/art/${esc(id)}`, cls, name);
const avatar = (name, id, cls = "avatar") => picture(id && `/api/art/${esc(id)}?user=1`, cls, name);
const toPerson = name => `<a href="#${esc(atPerson(name))}" class="wlink">${esc(name)}</a>`;
const toTitle = (grp, via, text) => `<a href="#${esc(atTitle(grp, via))}" class="wlink">${text ?? esc(grp)}</a>`;
// a title in a sentence or a list, by whatever name an app gave it: its page finds out which one it is (/api/title)
const toStory = name => `<a href="#${esc(atTitle(name))}" class="src" title="Its story: requests, releases, plays, problems">${esc(name)}</a>`;
const titleList = list => list.map(x => `${toStory(x.title)}${x.n > 1 ? ` <span class="meta">(${x.unit ? plural(x.n, x.unit) : x.n})</span>` : ""}`).join(" · ");
// how a play reached the player, in plain words: Emby's own terms ("direct play", "transcoding") mean little to most people
const HOW = {
  "direct play": ["Plays as is", "The player plays the file as it is. Nothing is converted.", "good"],
  "direct stream": ["Repackaged", "Emby repacks the file into a container the player opens. Picture and sound stay untouched; almost no work for the server.", ""],
  "transcoding": ["Converted", "The player can't play the file as it is, so Emby converts the video while you watch. That's real work for the server.", "meh"],
  "audio transcoding": ["Sound converted", "Emby converts only the sound for this player. The picture plays untouched; little work for the server.", "meh"],
  "live TV": ["Live TV", "A live TV channel.", ""],
};
const howWords = m => { const [short, long] = HOW[m] || [m || "", ""]; return { short, long }; };
const howTag = m => { const [short, long, tone] = HOW[m] || [m, "", ""]; return m ? pill(esc(short), tone, long) : ""; };

// kept in this browser (a convenience: without it, everything starts as new)
const pref = (k, d) => { try { return localStorage.getItem("dojo." + k) || d; } catch (_) { return d; } };
const setPref = (k, v) => { try { localStorage.setItem("dojo." + k, v); } catch (_) {} };

// The period a page looks back over: picked in the top bar, remembered per page
const SPANS = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days", all: "all time" };
const spanOf = w => w === "all" ? "all time" : `the last ${SPANS[w]}`;
const periodOf = (page, options) => { const w = pref(`period.${page}`, "7d"); return options.includes(w) ? w : "7d"; };
function periodBar(page, options) {
  const bar = $("#pact");
  bar.insertAdjacentHTML("afterbegin", seg("data-w", periodOf(page, options), options.map(w => [w, w === "all" ? "All" : w]), "Period"));
  bar.querySelectorAll("[data-w]").forEach(b => b.onclick = () => {
    setPref(`period.${page}`, b.dataset.w);
    bar.querySelectorAll("[data-w]").forEach(x => x.setAttribute("aria-pressed", x === b));
    S.again();
  });
}
