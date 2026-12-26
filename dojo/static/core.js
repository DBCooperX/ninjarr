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

// small building blocks
function toast(msg, kind = "ok") {
  const t = document.createElement("div");
  // "t-": a toast's kind must not collide with other classes (.info is the ⓘ button)
  t.className = `toast t-${kind}`; t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), kind === "fail" ? 7000 : 4000);
}
// copyText TEXT — to the clipboard; Dojo on plain http has no navigator.clipboard, so the old way too
async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (_) {}
  const ta = document.createElement("textarea");
  ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand("copy"); } catch (_) {}
  ta.remove(); return ok;
}
function ask({ title, body, ok = "OK" }) {
  return new Promise(res => {
    const d = $("#askdlg");
    $("#asktitle").textContent = title; $("#askbody").textContent = body || ""; $("#askok").textContent = ok;
    d.querySelectorAll("button").forEach(b => b.onclick = () => { d.close(); res(b.value === "yes"); });
    d.oncancel = () => res(false);
    d.showModal();
  });
}
const sk = (h, w = "100%") => `<div class="sk" style="height:${h}px;width:${w}"></div>`;
const info = text => `<button type="button" class="info" data-info aria-expanded="false" aria-label="More about this">i</button></p><p class="hint hidden">${text}`;
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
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
  S.reload = load;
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
    try {
      if (r) { repaint(el, r.html); if (r.bind) r.bind(el, run); shown = true; stamp(); return; }
    } catch (e) { console.error(e); shown = false; }
    if (!shown) {
      el.innerHTML = couldntLoad;
      $("[data-again]", el).onclick = () => { el.innerHTML = skeleton; run(); };
    }
  };
  S.timers.forEach(clearInterval); S.timers = []; S.reload = null;
  S.redraw = () => S.dirty ? null : run();            // after a job; never over unsaved settings
  el.innerHTML = skeleton;
  await run();
  return turn === S.turn ? run : null;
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

// a page's period, remembered in this browser (a convenience: without it, the page starts at 7d)
const pref = (k, d) => { try { return localStorage.getItem("dojo." + k) || d; } catch (_) { return d; } };
const setPref = (k, v) => { try { localStorage.setItem("dojo." + k, v); } catch (_) {} };
// A section folded away under its title and a one-line summary; open or closed is remembered.
// Every page: the problems and the numbers first, the details in folds below.
const fold = (key, title, summary, body) => `<details class="fold" data-fold="${key}" ${pref("fold." + key) === "open" ? "open" : ""}>
    <summary><div><h3>${title}</h3>${summary ? `<div class="sum">${summary}</div>` : ""}</div><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><div class="fold-body">${body}</div></details>`;
document.addEventListener("toggle", e => { const d = e.target; if (d.dataset && d.dataset.fold) setPref("fold." + d.dataset.fold, d.open ? "open" : "closed"); }, true);
const periodSeg = opts => `<div class="seg" role="group" aria-label="Period">${opts.map(x => `<button data-w="${x}" aria-pressed="${x === S.win}">${x === "all" ? "All" : x}</button>`).join("")}</div>`;
