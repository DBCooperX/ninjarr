// Dojo's page code: plain JavaScript, no build step. The markup is templates/index.html.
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

// ───────────────────────── start
// the installed app's service worker: browsers allow it on HTTPS only, so on http://<vm>:1337 this skips
if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("/sw.js").catch(() => {});
async function boot() {
  clearTimers();
  try { S.session = await (await fetch("/api/session")).json(); }
  catch (_) { app.innerHTML = gate(`<h1>Reconnecting…</h1><p class="lead">Dojo isn't answering, probably restarting. This page tries again by itself.</p>`); setTimeout(boot, 3000); return; }
  if (!S.session.authed) return S.session.setup ? showCode() : showLogin();
  if (S.session.setup) return setupWizard();
  shell();
}
const gate = inner => `<div class="gate">${brand()}${inner}</div>`;

function showCode() {
  app.innerHTML = gate(`
    <h1>Set up ninjarr</h1>
    <p class="lead">Type the six-digit code shown in your terminal.</p>
    <form id="f"><label class="field"><span>Setup code</span><input type="text" inputmode="numeric" autocomplete="one-time-code" id="code" maxlength="6" required></label>
    <button class="btn primary">Continue</button><p class="result fail" id="r"></p></form>`);
  $("#code").focus();
  $("#f").onsubmit = async e => {
    e.preventDefault();
    const d = await api("/api/login", { method: "POST", body: { code: $("#code").value } });
    d.ok ? boot() : ($("#r").textContent = d.message && /many/.test(d.message) ? d.message : "That code doesn't match. It's in the terminal, next to “code”.");
  };
}
function showLogin() {
  app.innerHTML = gate(`
    <h1>Sign in</h1>
    <p class="lead">Same login as Emby, Sonarr and the rest.</p>
    <form id="f"><label class="field"><span>Username</span><input type="text" id="u" autocomplete="username" required></label>
    <label class="field"><span>Password</span><input type="password" id="p" autocomplete="current-password" required></label>
    <button class="btn primary">Sign in</button><p class="result fail" id="r"></p></form>`);
  $("#u").focus();
  $("#f").onsubmit = async e => {
    e.preventDefault();
    const d = await api("/api/login", { method: "POST", body: { user: $("#u").value, password: $("#p").value } });
    d.ok ? boot() : ($("#r").textContent = d.message && /many/.test(d.message) ? d.message : "Username or password doesn't match.");
  };
}

// ───────────────────────── main shell
// five pages, each answering one question: does anything need me · are my files healthy · who
// watched what · is the machine fine · how is it set up
const PAGES = [["home", "Home", "home"], ["library", "Library", "library"], ["watching", "Watching", "stats"], ["server", "Server", "system"], ["settings", "Settings", "settings"]];
function shell() {
  app.innerHTML = `<div class="shell">
  <nav class="rail" aria-label="Dojo">
    <span class="logo" title="Dojo ${esc(S.session.version)}"><img src="/static/mark.png" alt="ninjarr"><small>v${esc(S.session.version)}</small></span>
    ${PAGES.map(([id, n, ic]) => `<button data-p="${id}"><svg aria-hidden="true"><use href="#i-${ic}"/></svg><span class="badge" data-badge="${id}" hidden></span><span class="lbl">${n}</span></button>`).join("")}
    <span class="spacer"></span>
    <button id="logout"><svg aria-hidden="true"><use href="#i-out"/></svg><span class="lbl">Sign out</span></button>
  </nav>
  <div class="content">
    <header class="topbar"><h1 id="ptitle"></h1><span class="fresh" id="fresh"></span>
      <button class="jobpill" id="jobpill" hidden><span class="dot"></span><span id="jobpilltext">Working</span></button><span id="pact"></span>
      <button class="findbtn" id="find" title="Find a title (press /)"><svg aria-hidden="true"><use href="#i-find"/></svg><span>Find a title</span></button></header>
    <main id="page"></main>
  </div></div>`;
  app.querySelectorAll(".rail [data-p]").forEach(b => b.onclick = () => go(b.dataset.p));
  $("#logout").onclick = async () => { await api("/api/logout", { method: "POST" }); history.replaceState(null, "", location.pathname); boot(); };
  $("#jobpill").onclick = () => S.lastJob && openJob(S.lastJob);
  $("#find").onclick = findTitle;
  S.base.push(setInterval(watchJobs, 4000), setInterval(fresh, 5000)); watchJobs(); startLive();
  go(location.hash.slice(1) || "home", "replace");
}
// ── addresses: what's after the #. The five pages go by their name. A title, a person and the list of plays have
// their own, so the browser's Back, a reload and "open in a new tab" work for them too:
//   title/<name> · channel/<name> (live TV) · person/<name> · plays?user=…&kind=…&q=…&why=…&page=…
const atTitle = (name, via) => `${via === "livetv" ? "channel" : "title"}/${encodeURIComponent(name)}`;
const atPerson = name => `person/${encodeURIComponent(name)}`;
const atPlays = (f = {}) => { const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(); return `plays${q ? "?" + q : ""}`; };
function route(at) {
  const [path, query = ""] = at.split("?"), [first, ...more] = path.split("/");
  let rest = more.join("/");
  try { rest = decodeURIComponent(rest); } catch (_) {}
  if ((first === "title" || first === "channel") && rest) return { page: "watching", at, name: rest, w: { view: "title", grp: rest, via: first === "channel" ? "livetv" : "" } };
  if (first === "person" && rest) return { page: "watching", at, name: rest, w: { view: "person", person: rest } };
  if (first === "plays") {
    const q = new URLSearchParams(query), get = k => q.get(k) || "";
    return { page: "watching", at, name: "All plays", w: { view: "history", q: get("q"), kind: get("kind"), user: get("user"), why: get("why"), page: +get("page") || 1 } };
  }
  const [page, name] = PAGES.find(([id]) => id === first) || PAGES[0];
  return { page, at: page, name, section: rest, w: { view: "stats" } };
}
// how: "push" (a click), "replace" (first load), "pop" (the browser's back/forward)
async function go(at, how = "push") {
  const r = route(at);
  if (S.dirty && S.page === "settings" && r.page !== "settings") {
    if (!(await ask({ title: "Leave without saving?", body: "Your changes in Settings aren't saved yet.", ok: "Leave" }))) {
      if (how === "pop") history.pushState(null, "", "#settings");
      return;
    }
    S.dirty = false;
  }
  if (how === "push" && location.hash !== "#" + r.at) {
    history.replaceState({ ...history.state, y: window.scrollY }, "");      // where to come back to
    history.pushState({ from: S.at }, "", "#" + r.at);
  } else history.replaceState(history.state, "", "#" + r.at);               // an unknown address becomes Home's
  S.page = r.page; S.at = r.at; Object.assign(W, r.w);
  S.open.clear();
  if (r.section) { if (r.section === "playback") setPref("fold.watch.playback", "open"); else S.openSection = r.section; }
  titled(r.name);
  app.querySelectorAll(".rail [data-p]").forEach(b => b.dataset.p === r.page ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  $("#pact").innerHTML = ""; S.updated = null; fresh(); window.scrollTo(0, 0);
  S.y = how === "pop" && history.state ? history.state.y ?? null : null;
  $("#page").dataset.page = r.page;          // lets forms keep a reading width on wide screens
  ({ home: pageHome, library: pageLibrary, watching: pageWatching, settings: pageSettings, server: pageServer })[r.page]();
}
const titled = name => { document.title = `${name} · Dojo`; $("#ptitle").textContent = name; };
window.addEventListener("popstate", () => { if (S.session && S.session.authed && !S.session.setup && $("#page")) go(location.hash.slice(1), "pop"); });
// A link to one of Dojo's own addresses opens here; with Ctrl, ⌘ or the middle button it's a new tab, like any link
document.addEventListener("click", e => {
  const a = e.target.closest('a[href^="#"]'), at = a && a.getAttribute("href").slice(1);
  if (!at || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if ("back" in a.dataset) history.back(); else go(at);
});
// "← where you came from": the browser's own Back, so that page opens where it was left; Watching when there's none
function backLink() {
  const from = history.state && history.state.from !== S.at && history.state.from;
  return `<p class="wback"><a href="#${esc(from || "watching")}" class="wlink" ${from ? "data-back" : ""}>← ${esc(route(from || "watching").name)}</a></p>`;
}
window.addEventListener("beforeunload", e => { if (S.dirty) { e.preventDefault(); e.returnValue = ""; } });

// ───────────────────────── find a title: everything Sonarr and Radarr know and everything ever watched, to its page
function findTitle() {
  const d = $("#finddlg"), q = $("#findq"), list = $("#findlist");
  let t, asked = 0;
  const show = async () => {
    const n = ++asked, text = q.value.trim();
    if (!text) { list.innerHTML = `<p class="note">Opens its story: who asked for it, which release was picked, who watched it, what went wrong.</p>`; return; }
    const r = await api(`/api/find?${new URLSearchParams({ q: text })}`).catch(() => null);
    if (n !== asked) return;
    list.innerHTML = !r || !r.ok ? `<p class="note">Couldn't search just now. Try again in a moment.</p>`
      : !r.titles.length ? `<p class="note">Nothing found. Sonarr and Radarr don't know a title like that, and nobody watched one.</p>`
      : `<ul>${r.titles.map(x => `<li><a href="#${esc(atTitle(x.grp, x.via))}">${poster(x.art, "poster tiny", x.title)}<span><b>${esc(x.title)}</b>${x.year ? ` <span class="muted">${x.year}</span>` : ""}
          <small>${[x.kind, x.have === false ? "not in the library yet" : "", x.last ? `last watched ${esc(when(x.last).split(",")[0].replace(/^[TY]/, c => c.toLowerCase()))}` : ""].filter(Boolean).join(" · ")}</small></span></a></li>`).join("")}</ul>`;
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(show, 160); };
  // ↓ and ↑ walk through the results, Enter in the box opens the first one
  d.onkeydown = e => {
    const all = [q, ...list.querySelectorAll("a")], at = all.indexOf(document.activeElement);
    const to = e.key === "ArrowDown" ? all[at + 1] : e.key === "ArrowUp" ? all[at - 1] : null;
    if (to) { e.preventDefault(); to.focus(); }
    if (e.key === "Enter" && at === 0 && all[1]) { e.preventDefault(); all[1].click(); }
  };
  list.onclick = e => { if (e.target.closest("a") && !e.ctrlKey && !e.metaKey) d.close(); };
  d.onclick = e => { if (e.target === d) d.close(); };          // a click beside it
  $("#findclose").onclick = () => d.close();
  q.value = ""; show(); d.showModal(); q.focus();
}
document.addEventListener("keydown", e => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || !$("#find") || document.querySelector("dialog[open]") || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  e.preventDefault(); findTitle();
});

async function watchJobs() {
  // a newer Dojo is running (after an update): load it, unless there are unsaved changes
  try {
    const now = await (await fetch("/api/session")).json();
    if (S.session.build && now.build && now.build !== S.session.build) {
      if (!S.dirty && !$("#jobdlg").open) { location.reload(); return; }
      if (S.dirty && !S.toldReload) { S.toldReload = true; toast("Dojo was updated. Save or discard, then reload the page.", "info"); }
    }
  } catch (_) {}
  const jobs = await api("/api/jobs").catch(() => null);
  if (!jobs) return;
  const live = jobs.find(j => j.status === "running" || j.status === "queued");
  const pill = $("#jobpill");
  if (!pill) return;
  pill.hidden = !live;
  if (live) { S.lastJob = live.id; $("#jobpilltext").textContent = jobLabel(live.cmd) + "…"; }
}
// A title for the debug job: its words joined by dots, umlauts spelled out ("Die Brücke" → Die.Bruecke) and
// other accents dropped, so a German name gets there whole (the host matches it to every name it goes by)
const debugWords = s => ((s || "").replace(/[äÄöÖüÜ]/g, c => ({ ä: "ae", Ä: "Ae", ö: "oe", Ö: "Oe", ü: "ue", Ü: "Ue" })[c]).replace(/ß/g, "ss")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[A-Za-z0-9]+/g) || []).join(".").slice(0, 100)
const jobLabel = c => ({ apply: "Applying settings", reboot: "Restarting the server", wire: "Re-applying settings", update: "Updating", backup: "Backing up", doctor: "Running the full check", "fix-imports": "Fixing stuck imports", "check-library": "Checking the whole library", "replace-file": "Replacing a file", "keep-file": "Keeping a file", "drive-finish": "Connecting Google Drive", "restore-drive": "Restoring from Google Drive", debug: "Gathering every app's logs on a title" })[c.split(" ")[0]]
  || (c.startsWith("restart") ? `Restarting ${c.split(" ")[1]}` : c.startsWith("restore") ? "Restoring"
    : c.startsWith("try-version") ? `Trying ${APPNAME[c.split(" ")[1]] || c.split(" ")[1]} ${c.split(" ")[2]}`
    : c.startsWith("revert-version") ? `Going back to the previous ${APPNAME[c.split(" ")[1]] || c.split(" ")[1]}` : c);

async function runJob(cmd) {
  if (cmd === "reboot" && !(await ask({ title: "Restart the server now?", ok: "Restart",
      body: "Everything stops for about a minute, including anything playing. The apps and Dojo come back by themselves." }))) return null;
  const d = await api("/api/jobs", { method: "POST", body: { cmd } });
  if (!d.ok) { toast(d.message || "That didn't start.", "fail"); return null; }
  openJob(d.id, jobLabel(cmd)); watchJobs();
  return d.id;
}

// a short job without the log window; resolves to true when it went through
async function quietJob(cmd) {
  const d = await api("/api/jobs", { method: "POST", body: { cmd } }).catch(() => ({ ok: false }));
  if (!d.ok) { toast(d.message || "That didn't start.", "fail"); return false; }
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const j = await api(`/api/jobs/${d.id}`).catch(() => null);
    if (j && (j.status === "ok" || j.status === "failed")) return j.status === "ok";
  }
  return false;
}

// ───────────────────────── job log
// The log keeps bootstrap's terminal colours (256-colour codes): turned into styled spans here,
// built with textContent so nothing in the log is ever read as HTML.
function xterm(n) {
  if (n < 16) return ["#000", "#c33", "#3c3", "#cc3", "#36c", "#c3c", "#3cc", "#ccc", "#666", "#f66", "#6f6", "#ff6", "#69f", "#f6f", "#6ff", "#fff"][n];
  if (n >= 232) { const v = 8 + 10 * (n - 232); return `rgb(${v},${v},${v})`; }
  const c = n - 16, l = [0, 95, 135, 175, 215, 255];
  return `rgb(${l[Math.floor(c / 36)]},${l[Math.floor(c / 6) % 6]},${l[c % 6]})`;
}
function ansiRenderer() {
  let fg = null, bg = null, bold = false;
  const sgr = codes => {
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) { fg = bg = null; bold = false; }
      else if (c === 1) bold = true;
      else if (c === 22) bold = false;
      else if (c === 39) fg = null;
      else if (c === 49) bg = null;
      else if ((c === 38 || c === 48) && codes[i + 1] === 5) { const col = xterm(codes[i + 2] || 0); if (c === 38) fg = col; else bg = col; i += 2; }
      else if (c >= 30 && c <= 37) fg = xterm(c - 30); else if (c >= 90 && c <= 97) fg = xterm(c - 82);
    }
  };
  return { render(text) {
    const frag = document.createDocumentFragment();
    // a carriage return redraws the line in a terminal: keep what's after the last one
    text = text.split("\n").map(l => l.includes("\r") ? l.slice(l.lastIndexOf("\r") + 1) : l).join("\n");
    // lines of the banner's block art sit tight (no line gap), so its pixels join up
    let prevArt = false;
    for (const [n, line] of text.split("\n").entries()) {
      const art = /[▀▄█]/.test(line);
      if (n && !art && !prevArt) frag.append("\n");
      prevArt = art;
      const box = art ? document.createElement("span") : frag;
      if (art) box.className = "art";
      const re = /\x1b\[([0-9;]*)([A-Za-z])/g;
      let last = 0, m;
      const put = s => { if (!s) return; if (!fg && !bg && !bold) { box.append(s); return; }
        const sp = document.createElement("span"); sp.textContent = s;
        if (fg) sp.style.color = fg; if (bg) sp.style.background = bg; if (bold) sp.style.fontWeight = "700"; box.append(sp); };
      while ((m = re.exec(line))) {
        put(line.slice(last, m.index)); last = re.lastIndex;
        if (m[2] === "m") sgr(m[1] === "" ? [0] : m[1].split(";").map(Number));
      }
      put(line.slice(last));
      if (art) frag.append(box);
    }
    return frag;
  } };
}
let jobPoll = null;
function openJob(id, title, onDone) {
  const dlg = $("#jobdlg"), log = $("#joblog");
  $("#jobtitle").textContent = title || "Job";
  log.textContent = ""; let offset = 0, waitSince = null; const ansi = ansiRenderer();
  clearInterval(jobPoll);
  const tick = async () => {
    let d;
    try {
      const r = await fetch(`/api/jobs/${id}?offset=${offset}`, { headers: { "X-Dojo": "1" } });
      if (r.status === 401) { clearInterval(jobPoll); $("#jobstate").textContent = "Signed out. Close this and sign in again."; $("#jobclose").onclick = () => { $("#jobdlg").close(); boot(); }; return; }
      d = await r.json();
    }
    catch (_) { $("#jobstate").textContent = "Dojo is restarting as part of this. Reconnecting…"; return; }
    if (d.log) { const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 30; log.append(ansi.render(d.log)); if (atEnd) log.scrollTop = log.scrollHeight; }
    if (d.offset !== undefined) offset = d.offset;
    if (!title) $("#jobtitle").textContent = jobLabel(d.cmd || "");
    const st = d.status || "starting";
    if (st !== "queued") waitSince = null; else waitSince = waitSince || Date.now();
    const stuck = st === "queued" && Date.now() - waitSince > 30000;
    $("#jobstate").innerHTML = stuck ? `<span class="state-failed">The server hasn't started this. Its job runner isn't running: on the server, run <code>sudo ./bootstrap.sh</code> once, then try again.</span>`
      : `<span class="state-${esc(st)}">${{ queued: "Waiting for the server to start it", running: "Running", ok: "Done", failed: "Stopped with a problem. The log says where." }[st] || esc(st)}</span>`;
    if (st === "ok" || st === "failed") {
      clearInterval(jobPoll); watchJobs(); onDone && onDone(st);
      if (!S.session.setup) { toast(`${$("#jobtitle").textContent}: ${st === "ok" ? "done" : "stopped with a problem"}`, st === "ok" ? "ok" : "fail"); if (S.redraw) S.redraw(); }
    }
  };
  jobPoll = setInterval(tick, 1000); tick();
  $("#jobclose").onclick = () => { clearInterval(jobPoll); dlg.close(); watchJobs(); };
  $("#jobcopy").onclick = async () => toast(await copyText(log.textContent) ? "Copied." : "Your browser didn't allow copying.", "ok");
  if (!dlg.open) dlg.showModal();
}

// ───────────────────────── home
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
// the app's icon, passed on by Dojo (so it also shows when Dojo is opened over HTTPS)
// the apps' own icons, through Dojo; Dojo's is its own, and Caddy (which has none to ask for) gets a padlock: it does the HTTPS
function appIcon(name, src = /^(dojo|report a problem)/i.test(name) ? "/static/mark.png" : `/api/appicon/${name.toLowerCase()}`) {
  if (name.toLowerCase() === "caddy") return `<svg class="appicon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="#22b638" stroke-width="2.4" stroke-linecap="round"/><rect x="4.5" y="10.5" width="15" height="11" rx="2.5" fill="#22b638"/><circle cx="12" cy="15.4" r="1.7" fill="#0c0a09"/><path d="M12 16.5v2.2" stroke="#0c0a09" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  if (!src) return `<span class="appicon letter" aria-hidden="true">${esc(name[0])}</span>`;
  return `<img class="appicon" src="${esc(src)}" alt=""
    onerror="this.outerHTML='<span class=&quot;appicon letter&quot; aria-hidden=&quot;true&quot;>${esc(name[0])}</span>'">`;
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
    <div><h3>${t.title}${tags && t.tag ? `<span class="where">${t.tag}</span>` : ""}</h3>${t.detail ? `<p>${t.detail}</p>` : ""}</div>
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

// ───────────────────────── Library (requests and the library) and Watching (who watched what, history)
// a page's period, remembered in this browser (a convenience: without it, the page starts at 7d)
const pref = (k, d) => { try { return localStorage.getItem("dojo." + k) || d; } catch (_) { return d; } };
const setPref = (k, v) => { try { localStorage.setItem("dojo." + k, v); } catch (_) {} };
// A section folded away under its title and a one-line summary; open or closed is remembered.
// Every page: the problems and the numbers first, the details in folds below.
const fold = (key, title, summary, body) => `<details class="fold" data-fold="${key}" ${pref("fold." + key) === "open" ? "open" : ""}>
    <summary><div><h3>${title}</h3>${summary ? `<div class="sum">${summary}</div>` : ""}</div><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><div class="fold-body">${body}</div></details>`;
document.addEventListener("toggle", e => { const d = e.target; if (d.dataset && d.dataset.fold) setPref("fold." + d.dataset.fold, d.open ? "open" : "closed"); }, true);
const periodSeg = opts => `<div class="seg" role="group" aria-label="Period">${opts.map(x => `<button data-w="${x}" aria-pressed="${x === S.win}">${x === "all" ? "All" : x}</button>`).join("")}</div>`;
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
// ───────────────────────── Library: are my files healthy and complete?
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
      <span><b>${a.last_night}</b> releases checked in the last 24 hours${a.last_check ? `, the last one ${esc(when(a.last_check))}` : ""}; <b>${a.due}</b> waiting</span>
      ${a.degraded ? `<span>${plural(a.degraded, "release")} with a few parts missing still to be replaced: ${a.degraded === 1 ? "it plays" : "they play"}, skipping a few seconds</span>` : ""}
      ${a.parked ? `<span>${plural(a.parked, "replaced release")} no longer checked (kept in AIOStreams, marked damaged, so not offered again)</span>` : ""}
    </div>` : `<p class="lead-s">No numbers yet; they show up within 5 minutes.</p>`}
    <h3 class="sub">Broke while playing, then a full read, by ninjarr</h3>
    <div class="wfacts">
      ${pending.length ? pending.map(r => `<span>${toStory(r.title)} ${WHY[r.why] || WHY.other}: ${r.check === "reading" ? `being read now (since ${esc(when(r.check_at))})` : "waits its turn (starts when nobody is watching)"}</span>`).join("") : `<span>Nothing waiting to be read.</span>`}
      ${verified.length ? `<span>In 30 days: ${plural(verified.length, "file")} read in full, ${vn("fine")} played through and stayed, ${vn("replaced") + vn("manual") + vn("damaged")} broke</span>` : ""}
      ${d.paused === "off" ? `<span>Damage found is not replaced by itself: it waits for you (Settings → Damaged copies).</span>` : ""}
    </div>
    ${verified.length ? `<div class="tablewrap"><table class="ptable"><thead><tr><th>When</th><th>File</th><th>Result</th><th>Took</th></tr></thead><tbody>
      ${verified.map(v => `<tr><td class="muted">${esc(when(v.at))}</td><td title="${esc(v.file)}">${toStory(v.title)}<div class="muted small">${esc(v.file)}</div></td><td>${RESULT[v.result]}</td><td class="muted">${v.seconds >= 60 ? `${Math.round(v.seconds / 60)} min` : `${v.seconds} s`}</td></tr>`).join("")}</tbody></table></div>` : ""}`);
}

// ───────────────────────── Watching: who watched what, and does it play well?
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

// a column chart in SVG: stacked series (2px surface gap between segments), 4px rounded data end,
// hairline grid, one hover target per column with every series in the tooltip
function colChart(cfg) {
  const legend = cfg.series.length > 1 ? `<div class="legend">${cfg.series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>` : "";
  return `${legend}<div class="chart" data-chart='${esc(JSON.stringify(cfg))}'><div class="tip" hidden></div></div>`;
}
// draws a chart at its container's real width, so text and bars stay crisp at any size
function drawChart({ labels, series, height = 180, unit = "", suffix = "", every, grouped = false }, width) {
  const n = labels.length, W0 = Math.max(240, width), H0 = height, L = 34, B = 22, T = 8;
  const totals = labels.map((_, i) => grouped ? Math.max(...series.map(s => s.values[i] || 0)) : series.reduce((a, s) => a + (s.values[i] || 0), 0));
  const max = Math.max(...totals, 0);
  const nice = v => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
  const top = nice(max), band = (W0 - L) / n, bw = Math.min(24, Math.max(3, band * (grouped ? 0.7 / series.length : 0.62)));
  const col = (x, y0, y1, color, round) => { const hgt = Math.max(0, y0 - y1), r = round ? Math.min(4, hgt, bw / 2) : 0;
    return r ? `<path d="M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z" fill="${color}"/>`
             : `<rect x="${x}" y="${y1}" width="${bw}" height="${hgt}" fill="${color}"/>`; };
  const y = v => T + (H0 - T - B) * (1 - v / top);
  const fmt = v => unit === "h" ? (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + " h" : v >= 1000 ? (v / 1000).toFixed(1) + "K" : Math.round(v * 10) / 10;
  let g = "";
  for (const t of [0, top / 2, top]) g += `<line x1="${L}" x2="${W0}" y1="${y(t)}" y2="${y(t)}" class="${t ? "grid" : "base"}"/><text x="${L - 6}" y="${y(t) + 4}" class="tick" text-anchor="end">${fmt(t)}</text>`;
  const step = every ? Math.max(every, Math.ceil(n / Math.floor(W0 / 44))) : Math.max(1, Math.ceil(n / Math.floor(W0 / 64)));
  labels.forEach((lab, i) => {
    const cx = L + band * i + band / 2;
    if (grouped) {
      const w = series.length * bw + (series.length - 1) * 2;
      series.forEach((s, j) => { const v = s.values[i] || 0; if (v > 0) g += col(cx - w / 2 + j * (bw + 2), y(0), y(v), s.color, true); });
    } else {
      let acc = 0;
      const segs = series.map(s => ({ s, v: s.values[i] || 0 })).filter(x => x.v > 0);
      segs.forEach((x, j) => {        // 2px surface gap between stacked segments, rounded end on the top one
        const y0 = y(acc) - (j ? 2 : 0), y1 = y(acc + x.v); acc += x.v;
        if (y0 > y1) g += col(cx - bw / 2, y0, y1, x.s.color, j === segs.length - 1);
      });
    }
    if (i % step === 0) g += `<text x="${cx}" y="${H0 - 6}" class="tick" text-anchor="middle">${esc(lab)}</text>`;
    const tip = JSON.stringify({ t: lab, rows: series.map(s => [s.name, fmt(s.values[i] || 0) + suffix, s.color]), total: series.length > 1 && !grouped ? fmt(totals[i]) + suffix : null });
    g += `<rect class="hit" x="${L + band * i}" y="${T}" width="${band}" height="${H0 - T - B}" data-tip='${esc(tip)}' tabindex="0"/>`;
  });
  return `<svg viewBox="0 0 ${W0} ${H0}" width="${W0}" height="${H0}" role="img" aria-label="${esc(series.map(s => s.name).join(", "))}">${g}</svg>`;
}
function bindCharts(root) {
  root.querySelectorAll(".chart").forEach(c => {
    const tip = $(".tip", c);
    const cfg = JSON.parse(c.dataset.chart);
    const draw = () => { c.querySelector("svg")?.remove(); c.insertAdjacentHTML("afterbegin", drawChart(cfg, c.clientWidth)); };
    draw();
    if (window.ResizeObserver) { let w = c.clientWidth; new ResizeObserver(() => { if (Math.abs(c.clientWidth - w) > 8) { w = c.clientWidth; draw(); } }).observe(c); }
    const show = e => {
      const h = e.target.closest("[data-tip]"); if (!h) return;
      const d = JSON.parse(h.dataset.tip);
      tip.replaceChildren();
      const head = document.createElement("div"); head.className = "tip-h"; head.textContent = d.t; tip.append(head);
      for (const [name, v, col] of d.rows) {
        const row = document.createElement("div"); row.className = "tip-r";
        const k = document.createElement("i"); k.style.background = col;
        const b = document.createElement("b"); b.textContent = v;
        const s = document.createElement("span"); s.textContent = name;
        row.append(k, b, s); tip.append(row);
      }
      if (d.total) { const t = document.createElement("div"); t.className = "tip-t"; t.textContent = `Total ${d.total}`; tip.append(t); }
      tip.hidden = false;
      const r = c.getBoundingClientRect(), hr = h.getBoundingClientRect();
      const x = Math.min(Math.max(hr.left - r.left + hr.width / 2 - tip.offsetWidth / 2, 0), r.width - tip.offsetWidth);
      tip.style.left = `${x}px`; tip.style.top = `${Math.max(0, hr.top - r.top - tip.offsetHeight - 6)}px`;
      c.querySelectorAll(".hit.on").forEach(x => x.classList.remove("on")); h.classList.add("on");
    };
    c.onpointermove = show; c.onfocusin = show;
    c.onpointerleave = () => { tip.hidden = true; c.querySelectorAll(".hit.on").forEach(x => x.classList.remove("on")); };
  });
}
// one-series horizontal bars (players, people): label, bar, value
const hbars = (items, val, label) => { const m = Math.max(...items.map(val), 0.01);
  return `<div class="hb">${items.map(x => `<div class="hb-r"><span class="hb-l">${label(x)}</span><span class="hb-t"><span style="width:${Math.max(2, 100 * val(x) / m)}%"></span></span><span class="hb-v">${hrs(val(x))}</span></div>`).join("")}</div>`; };
const r1 = x => Math.round(x * 10) / 10;
const heatGrid = (heat, byDay = heat.map(r => r1(r.reduce((a, v) => a + v, 0) / 60)), byHour = heat[0].map((_, h) => r1(heat.reduce((a, r) => a + r[h], 0) / 60))) => {
  const m = Math.max(1, ...heat.flat()), days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const dm = Math.max(0.01, ...byDay), hm = Math.max(0.01, ...byHour);
  return `<div class="heat">${"<span></span>" + Array.from({ length: 24 }, (_, h) => `<span class="h">${h % 3 === 0 ? h : ""}</span>`).join("") + `<span class="h">total</span>`}
    ${heat.map((row, i) => `<span>${days[i]}</span>${row.map((v, h) => `<span class="c" title="${days[i]} ${h}:00–${h + 1}:00 · ${v} min watched" style="opacity:${v ? (0.18 + 0.82 * v / m).toFixed(2) : 0.06}"></span>`).join("")}
      <span class="tot" title="${days[i]}: ${hrs(byDay[i])}"><span style="width:${Math.max(2, 34 * byDay[i] / dm).toFixed(1)}px"></span><b>${hrs(byDay[i])}</b></span>`).join("")}
    <span></span>${byHour.map((v, h) => `<span class="htot" title="${h}:00–${h + 1}:00: ${hrs(v)} in all"><span style="height:${100 * v / hm}%"></span></span>`).join("")}<span></span></div>`; };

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

// Server: the VM itself — not what's being watched. Right now, the last day or week,
// each app against its memory ceiling and where it's heading.
const gbTxt = mb => mb == null ? "–" : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
function spark(values, top) {
  const w = 132, h = 30, n = values.length, max = Math.max(top || 0, ...values.map(v => v || 0), 1);
  let d = "", pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    const x = (n > 1 ? i / (n - 1) : 0) * (w - 2) + 1, y = h - 2 - (h - 4) * v / max;
    d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`; pen = true;
  });
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
    ${top ? `<line x1="0" x2="${w}" y1="2" y2="2" class="ceil"/>` : ""}<path d="${d}"/></svg>`;
}
function trendTxt(t) {
  if (t.state === "collecting") return `<span class="muted">still measuring · trend in about ${t.left_h} h</span>`;
  if (t.state === "steady") return `<span class="muted">steady${Math.abs(t.per_day) >= 20 ? ` · ${t.per_day > 0 ? "+" : ""}${gbTxt(t.per_day)} a day` : ""}</span>`;
  const left = t.to_limit_days == null ? "" : t.to_limit_days < 0.5 ? " · reaches its limit within hours" : t.to_limit_days < 1.5 ? " · reaches its limit in about a day" : ` · reaches its limit in about ${Math.round(t.to_limit_days)} days`;
  return `<span class="${t.to_limit_days != null && t.to_limit_days <= 7 ? "meh" : "muted"}">grows ${gbTxt(t.per_day)} a day${left}</span>`;
}
// the machine's numbers for the Server page, in pieces: three numbers, what needs you, and the folds' bodies
function serverParts(d, addr = null) {
  if (!d || !d.sampled) return null;
  const N = d.now, used = N.mem_total_mb - N.mem_avail_mb, span = S.swin === "7d" ? "7 days" : "24 hours";
  const dpct = N.disk_size_mb ? Math.round(100 * N.disk_used_mb / N.disk_size_mb) : null;
  const dk = d.disk.state === "filling" ? (d.disk.to_full_days <= 90 ? `<span class="meh">full in about ${d.disk.to_full_days} days</span>` : `+${gbTxt(d.disk.per_day)} a day`)
    : d.disk.state === "steady" ? "not filling up" : "";
  const wait = N.wait_some, waitCls = wait >= 10 ? "meh" : "";
  // shown only when apps actually waited: on a VM with memory to spare it's a flat zero, every day
  const waitShown = (wait || 0) >= 1 || Math.max(0, ...d.series.wait) >= 5;
  const unit = S.swin === "7d" ? "3 hours" : "half hour";
  const chart = (title, cfg, cap) => `<div><h3 class="sub">${title}</h3><div class="panel wchart">${colChart({ labels: d.labels, height: 150, ...cfg })}<p class="cap">${cap}</p></div></div>`;
  const one = (name, k) => [{ name, color: "var(--s1)", values: d.series[k] }];
  const oom = d.oom.filter(o => Date.now() / 1000 - o.at < 7 * 86400);
  const vol = mb => mb >= 1048576 ? `${(mb / 1048576).toFixed(1)} TB` : gbTxt(mb);
  const net = n => n ? `<span title="received · sent">↓ ${vol(n.in)} · ↑ ${vol(n.out)}</span>` : "–";
  // only what isn't fine; Home's health checks say the same, with their fixes
  const srvNeeds = [
    oom.length && [`${plural(oom.length, "app")} ran out of memory this week`, `${[...new Set(oom.map(o => esc(o.app_label || o.app || "")))].filter(Boolean).join(", ") || "An app"} hit ${oom.length === 1 ? "its" : "their"} memory limit and ${oom.length === 1 ? "was" : "were"} restarted. Apps below shows which one is close to its limit.`],
    d.disk.state === "filling" && d.disk.to_full_days <= 30 && [`The disk is full in about ${d.disk.to_full_days} days`, `It grows ${gbTxt(d.disk.per_day)} a day. Old backups and Emby's converted files are the usual suspects.`],
  ].filter(Boolean);
  return {
    mem: `      <div><b>${gbTxt(used)}</b><span>of ${gbTxt(N.mem_total_mb)} memory in use</span></div>`,
    disk: `      ${dpct != null ? `<div><b>${dpct}%</b><span>of the ${gbTxt(N.disk_size_mb)} disk full${N.conv_mb >= 1024 ? ` · ${gbTxt(N.conv_mb)} of it is Emby converting what's being watched; it clears by itself` : ""}${dk ? ` · ${dk}` : ""}</span></div>` : ""}`,
    needs: srvNeeds,
    facts: `    <div class="wfacts">
      ${d.net_mb ? `<span>The server received <b>${vol(d.net_mb.in)}</b> and sent <b>${vol(d.net_mb.out)}</b> in the last ${span}</span>` : ""}
      <span>Each app has a memory limit; together they add up to <b>${gbTxt(d.ceilings_mb)}</b> of <b>${gbTxt(N.mem_total_mb)}</b>. That's fine: they rarely all peak at once</span>
      ${oom.length ? `<span class="meh">${plural(oom.length, "app")} hit ${oom.length === 1 ? "its" : "their"} memory limit and ${oom.length === 1 ? "was" : "were"} restarted this week</span>` : ""}
      ${d.housekeeping ? `<span>Old app versions left behind by updates are cleared once a day (the last week's are kept, for going back)${d.housekeeping.freed_mb >= 100 ? `; the last one (${when(d.housekeeping.at)}) freed <b>${gbTxt(d.housekeeping.freed_mb)}</b>` : ""}</span>` : ""}
    </div>`,
    charts: `<div class="wgrid">
      ${chart("Memory in use", { unit: "", suffix: " GB", series: one("In use", "mem") }, `The highest point in each ${unit}, in GB, out of ${gbTxt(N.mem_total_mb)}.`)}
      ${waitShown ? chart("Waiting for memory", { suffix: "%", series: one("Waiting", "wait") }, `How much of the time apps were stuck waiting for memory (the worst 5 minutes in each ${unit}). Near 0 is healthy; it climbs when the server runs short, before it freezes.`) : ""}
      ${chart("CPU", { suffix: "%", series: one("CPU", "cpu") }, `How busy the processor was, on average in each ${unit}, all cores together. Emby converting a video shows up here.`)}
      ${chart("Network", { suffix: " GB", grouped: true, series: [{ name: "Received", color: "var(--s1)", values: d.series.in }, { name: "Sent", color: "var(--s2)", values: d.series.out }] },
        `GB in and out of the server in each ${unit}: streams to your players, usenet downloads, everything.`)}
    </div>`,
    appsSum: d.apps[0] ? `${d.apps.length} apps · ${esc(d.apps[0].label)} uses the most memory (${gbTxt(d.apps[0].mb)})` : "no readings yet",
    apps: `<div class="tablewrap"><table class="ptable systable cards"><thead><tr><th>App</th>${addr ? "<th>Address</th>" : ""}<th>Memory · limit</th><th class="sp-c">Memory, last ${span}</th><th class="tr-c">Trend</th><th>CPU</th><th>Data in · out <span class="muted">${span}</span></th></tr></thead><tbody>
      ${d.apps.map(a => `<tr><td class="c-title">${appIcon(a.label)}${esc(a.label)}</td>${addr ? `<td class="small" data-l="Address">${addr(a.label)}</td>` : ""}
        <td class="memc" data-l="Memory"><div class="mem-t"><b>${gbTxt(a.mb)}</b>${a.limit_mb ? `<span class="muted"> of ${gbTxt(a.limit_mb)}</span>` : ""}</div>
          ${a.limit_mb ? `<span class="hb-t"><span style="width:${Math.min(100, Math.max(2, 100 * a.mb / a.limit_mb))}%${a.mb > 0.85 * a.limit_mb ? ";background:var(--warn)" : ""}"></span></span>` : ""}
          <div class="tr-m small">${trendTxt(a.trend)}</div></td>
        <td class="sp-c">${spark(a.spark, a.limit_mb)}</td><td class="tr-c">${trendTxt(a.trend)}</td>
        <td class="num" data-l="CPU">${a.cpu == null ? "–" : Math.round(a.cpu) + "%"}</td><td class="num netc" data-l="Data">${net(a.net)}${a.traffic && a.traffic.some(v => v) ? spark(a.traffic).replace('class="spark"', 'class="spark spark-net"') : ""}</td></tr>`).join("")}
    </tbody></table></div>
    <p class="cap"><b>Memory · limit</b>: what the app uses now, out of the most it may use; past its limit an app is restarted. The line shows the last ${span}, with the limit as the dashed top.
      <b>Trend</b>: whether the app's memory keeps creeping up, judged from the lowest it drops back to over two days or more.
      <b>CPU</b>: at the last reading; 100% is one full core.
      <b>Data in · out</b>: what the app received (↓) and sent (↑) in the last ${span}. AIOStreams' ↓ is what it downloaded from usenet, Emby's ↑ what went out to your players.</p>`,
    note: `    <p class="note">Measured every 5 minutes and kept for 7 days${d.since ? `, since ${esc(when(d.since))}` : ""}. Last reading ${esc(when(d.sampled))}.</p>`,
  };
}

async function watchStats() {
  const d = await api(`/api/watching?window=${S.win}`);
  if (!d.ok && !d.message) return null;
  if (!d.ok) return `<div class="empty"><h3 class="sub">No watch history</h3><p>${esc(d.message || "")}</p></div>`;
  const T = d.totals, C = d.cards;
  const span = { "24h": "the last 24 hours", "7d": "the last 7 days", "30d": "the last 30 days", "90d": "the last 90 days", all: "all time" }[S.win];
  const since = `Recorded since ${esc(when(d.since))}.${T.from_log ? ` ${plural(T.from_log, "play")} in this period came from Emby's activity log (start and stop only, so no pauses or stream details).` : ""}`;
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
  const facts = T ? `<p class="muted small">${T.first ? `First watched ${esc(dayOf(T.first))} · last ${esc(when(T.last))}` : ""}</p>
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

// ───────────────────────── settings (also the setup form)
// pick lists: usenet providers (usenet.rexum.space, as used by AIOStreams) and Prowlarr's indexers
const CAT = { providers: [], indexers: [] };
async function loadCatalog() { if (!CAT.providers.length) Object.assign(CAT, await api("/api/catalog").catch(() => ({}))); }
const hostRoot = h => (h || "").toLowerCase().split(".").slice(-2).join(".");
function providerFor(host) {
  host = (host || "").toLowerCase();
  if (!host) return null;
  return CAT.providers.find(x => x.host === host) || CAT.providers.find(x => hostRoot(x.host) === hostRoot(host));
}
function providerPick(p) {
  const cur = providerFor(p.host);
  const groups = {};
  CAT.providers.forEach((x, n) => (groups[x.backbone || "Other"] ||= []).push([x, n]));
  return `<label class="field"><span>Provider</span><select data-pick="provider">
    <option value="">Choose your provider…</option>
    ${Object.keys(groups).sort().map(g => `<optgroup label="${esc(g)} backbone">${groups[g].map(([x, n]) =>
      `<option value="${n}" ${cur === x ? "selected" : ""}>${esc(x.name)}${x.block ? " (block account)" : ""}</option>`).join("")}</optgroup>`).join("")}
    <option value="other" ${p.host && !cur ? "selected" : ""}>Another server, typed in</option></select></label>
    <p class="small muted pickinfo" style="margin:-6px 0 12px">${cur ? providerInfo(cur) : ""}</p>`;
}
const providerInfo = x => `Runs on the ${esc(x.backbone || "unknown")} backbone (the network behind it)${x.block ? " · pay per GB, good as a backup" : ""} · set Connections to the number your plan allows`;
function indexerPick(x) {
  const cur = CAT.indexers.find(c => c.name === x.preset || (x.url && c.url === x.url));
  return `<label class="field"><span>Indexer</span><select data-pick="indexer">
    <option value="">Choose your indexer…</option>
    ${CAT.indexers.map((c, n) => `<option value="${n}" ${cur === c ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
    <option value="other" ${x.url && !cur ? "selected" : ""}>Another Newznab indexer</option></select></label>
    <input type="hidden" name="preset" value="${esc(cur ? cur.name : "")}"><input type="hidden" name="apiPath" value="${esc((cur && cur.apiPath) || x.apiPath || "/api")}">`;
}
function backboneNote(root) {
  const seen = {};
  root.querySelectorAll("[data-provider]").forEach(e => {
    const h = $("[name=host]", e).value.trim(); if (!h) return;
    const x = providerFor(h); if (!x || !x.backbone) return;
    (seen[x.backbone] ||= []).push(x.name);
  });
  const dup = Object.entries(seen).find(([, names]) => names.length > 1);
  const el = $("#backbonenote", root);
  if (el) el.innerHTML = dup ? `<span class="meh">${dup[1].map(esc).join(" and ")} share the ${esc(dup[0])} backbone,</span> so one rarely fills the other's gaps. Pick a backup on another backbone.` : "";
}
const SAVED = "Saved · type to change";
// each provider/indexer folds to one line (name, server, connections); new ones start open
const foldHead = () => `<summary><div><h3 data-ename></h3><div class="sum" data-esum></div></div>
    <button type="button" class="btn plain danger small" data-remove aria-label="Remove"><span class="rm-t">Remove</span><svg class="rm-i" aria-hidden="true"><use href="#i-trash"/></svg></button><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></summary>`;
function providerEntry(p = {}, i = 0, open = true) {
  return `<details class="entry fe" data-provider ${open ? "open" : ""}>${foldHead()}<div class="fe-body">
    ${providerPick(p)}
    <div class="row"><label class="field"><span>Server</span><input type="text" name="host" value="${esc(p.host || "")}" placeholder="news.provider.example" required></label>
      <label class="field"><span>Port</span><input type="number" name="port" value="${esc(p.port || 563)}"></label>
      <label class="field"><span>Connections</span><input type="number" name="maxConnections" value="${esc(p.maxConnections || 20)}"></label></div>
    <div class="row"><label class="field"><span>Username</span><input type="text" name="username" value="${esc(p.username || "")}" autocomplete="off"></label>
      <label class="field"><span>Password</span><input type="password" name="password" placeholder="${p.has_password ? SAVED : ""}" autocomplete="new-password"></label></div>
    <label class="check"><input type="checkbox" name="tls" ${p.tls === false ? "" : "checked"}><span>SSL/TLS</span></label>
    <label class="check"><input type="checkbox" name="isBackup" ${p.isBackup ? "checked" : ""}><span>Backup only <span class="muted small">· only asked for pieces the others are missing</span></span></label>
    <button type="button" class="btn" data-test="usenet">Test login</button><p class="result"></p></div></details>`;
}
function indexerEntry(x = {}, open = true) {
  return `<details class="entry fe" data-indexer ${open ? "open" : ""}>${foldHead()}<div class="fe-body">
    ${indexerPick(x)}
    <div class="row"><label class="field"><span>Name</span><input type="text" name="name" value="${esc(x.name || "")}" placeholder="My Indexer"></label>
      <label class="field"><span>URL</span><input type="url" name="url" value="${esc(x.url || "")}" placeholder="https://indexer.example.com"></label></div>
    <label class="field"><span>API key</span><input type="password" name="apikey" placeholder="${x.has_key ? SAVED : ""}" autocomplete="new-password"></label>
    <button type="button" class="btn" data-test="indexer">Test API key</button><p class="result"></p></div></details>`;
}
function siteEntry(x = {}, open = true) {
  return `<details class="entry fe" data-site ${open ? "open" : ""}>${foldHead()}<div class="fe-body">
    <div class="row"><label class="field"><span>Web address</span><input type="text" name="host" value="${esc(x.host || "")}" placeholder="wiki.example.org" autocomplete="off"></label>
      <label class="field"><span>Where it runs</span><input type="text" name="target" value="${esc(x.target || "")}" placeholder="192.168.1.50:8080" autocomplete="off"></label></div>
    <p class="small muted" style="margin:-6px 0 14px">Where it runs: the machine's address on your network and the app's port. Put https:// in front if the app only answers over HTTPS.</p>
    <label class="check"><input type="checkbox" name="home_only" ${x.home_only ? "checked" : ""}><span>Home network only <span class="muted small">· visits from the internet are refused</span></span></label>
    <button type="button" class="btn" data-test="site">Check</button><p class="result"></p></div></details>`;
}
// a provider's role: backup, or main — together with the other main ones, or its place in the order
function roleBadge(box) {
  const form = box.closest("form") || document;
  if ($("[name=isBackup]", box).checked) { box.dataset.role = "backup"; return `<span class="role role-backup">Backup only</span>`; }
  box.dataset.role = "main";
  const mains = [...form.querySelectorAll("[data-provider]")].filter(e => !$("[name=isBackup]", e).checked);
  const sw = $("[name=usenet_balanced]", form);
  if (mains.length < 2) return `<span class="role role-main">Main</span>`;
  if (!sw || sw.checked) return `<span class="role role-main">Main · together</span>`;
  const n = mains.indexOf(box) + 1;
  return `<span class="role role-main">Main · ${n === 1 ? "first" : n === 2 ? "second" : n + "th"}</span>`;
}
// the folded line of a provider/indexer, kept current while editing
function entrySum(box) {
  const v = n => ($(`[name=${n}]`, box) || {}).value || "";
  if (box.matches("[data-provider]")) {
    const host = v("host").trim(), x = providerFor(host), backup = $("[name=isBackup]", box).checked;
    $("[data-ename]", box).innerHTML = `${esc((x && x.name) || host || "New provider")} ${roleBadge(box)}`;
    $("[data-esum]", box).textContent = host ? `${host} · ${v("maxConnections") || "?"} connections` : "Not filled in yet";
  } else if (box.matches("[data-site]")) {
    $("[data-ename]", box).textContent = v("host").trim() || "New web app";
    $("[data-esum]", box).textContent = v("target").trim() ? `→ ${v("target").trim()}${$("[name=home_only]", box).checked ? " · home network only" : ""}` : "Not filled in yet";
  } else {
    let host = ""; try { host = new URL(v("url")).host; } catch (_) {}
    $("[data-ename]", box).textContent = v("name").trim() || host || "New indexer";
    $("[data-esum]", box).textContent = host || "Not filled in yet";
  }
}
// time zone as a list grouped by region, from the browser's own list of IANA zones
function tzField(current) {
  let zones = [];
  try { zones = Intl.supportedValuesOf("timeZone"); } catch (_) {}
  const browser = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) { return ""; } })();
  const pick = current || browser || "UTC";
  if (!zones.length) zones = [pick];
  if (!zones.includes(pick)) zones.push(pick);
  if (!zones.includes("UTC")) zones.push("UTC");
  const groups = {};
  for (const z of zones.sort()) (groups[z.includes("/") ? z.split("/")[0] : "Other"] ||= []).push(z);
  const opt = z => `<option value="${esc(z)}" ${z === pick ? "selected" : ""}>${esc(z.replace(/_/g, " ").replace(/\//g, " / "))}</option>`;
  return `<label class="field"><span>Time zone</span><select name="tz">${Object.entries(groups).map(([g, list]) =>
    `<optgroup label="${esc(g)}">${list.map(opt).join("")}</optgroup>`).join("")}</select></label>
    ${browser && browser !== pick ? `<p class="small muted" style="margin-top:-6px">This browser uses ${esc(browser.replace(/_/g, " "))}.</p>` : ""}`;
}

// Each section: a title, one line, more behind ⓘ, and the fields. Settings folds them, setup shows them.
function settingsForm(s) {
  return {
    login: { title: "Your login", lead: "One login for every app and for Dojo.",
      body: `<div class="row"><label class="field"><span>Username</span><input type="text" name="admin_user" value="${esc(s.admin_user || "admin")}" autocomplete="username"></label>
      <label class="field"><span>Password</span><input type="password" name="admin_password" autocomplete="new-password" minlength="12" placeholder="12+ characters, no comma"></label></div>
      ${tzField(s.tz)}` },
    tz: { title: "Time zone", lead: "For schedules, logs and the nightly backup.", body: tzField(s.tz) },
    usenet: { title: "Usenet providers", lead: "The paid services your movies and shows are streamed from.",
      more: "A second provider on a different backbone fills in the pieces (articles) the first one is missing. Mark a pay-per-GB block account as backup, so it's only asked for those.",
      body: `<label class="check" data-balance><input type="checkbox" name="usenet_balanced" ${s.usenet_balanced !== false ? "checked" : ""}><span>Use the main providers together <span class="muted small">· load-balanced</span></span></label>
      <p class="small muted" data-balance style="margin:-8px 0 14px">${"On: AIOStreams spreads downloads across them by speed and free connections. Off: the first one does the work; the next one steps in only when the first is missing a piece or fails."}</p>
      <div id="providers">${(s.providers.length ? s.providers : [{}]).map((p, i) => providerEntry(p, i, !p.host)).join("")}</div>
      <p class="small" id="backbonenote"></p>
      <div class="adder"><button type="button" class="btn" id="addprov">Add a provider</button></div>` },
    indexers: { title: "Indexers", lead: "Search sites that list what's on usenet. Sonarr and Radarr find releases through them.",
      more: "They go into Prowlarr, which Sonarr and Radarr search. Removing one here doesn't remove it from Prowlarr.",
      body: `<div id="indexers">${s.indexers.map(x => indexerEntry(x, !x.url)).join("")}</div><div class="adder"><button type="button" class="btn" id="addidx">Add an indexer</button></div>` },
    language: { title: "Audio language", lead: "Releases with this audio language are preferred, even over a sharper picture.",
      more: "For example, German in 1080p beats English in 4K (2160p). Between two German releases, the 4K one wins.",
      body: `<label class="field"><span>Language</span><select name="language"><option value="none">No preference, the best picture wins</option>
        ${s.languages.map(l => `<option ${l === s.language ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="check" data-lang><input type="checkbox" name="require_language" ${s.require_language ? "checked" : ""}><span>Only grab releases in this language</span></label>
      <label class="field" data-wait><span>Minutes to wait for this language before taking another</span><input type="number" min="0" name="wait_minutes" value="${s.wait_minutes}"></label>` },
    subtitles: { title: "Subtitles", lead: "Bazarr fetches subtitles by itself from Podnapisi and Gestdown. An account adds more.",
      more: "An OpenSubtitles.com account adds the biggest catalogue, about 20 downloads a day for free.",
      body: `<div class="row"><label class="field"><span>OpenSubtitles.com username</span><input type="text" name="opensubtitles_user" value="${esc(s.opensubtitles_user)}" autocomplete="off" placeholder="optional"></label>
      <label class="field"><span>Password</span><input type="password" name="opensubtitles_pass" placeholder="${s.has_opensubtitles_pass ? SAVED : ""}" autocomplete="new-password"></label></div>` },
    livetv: { title: "Live TV", lead: "Watch the channels of an IPTV subscription in Emby, with a programme guide.",
      more: "Dispatcharr turns your IPTV subscription into channels; you pick which ones in Dispatcharr. Watching Live TV in Emby needs Emby Premiere.",
      body: `<label class="check"><input type="checkbox" name="iptv" ${s.iptv ? "checked" : ""}><span>Use Live TV</span></label>
      <div id="tvfields" class="${s.iptv ? "" : "hidden"}">
        <label class="field"><span>Provider type</span><select name="iptv_type">
          <option value="xtream" ${s.iptv_type === "xtream" ? "selected" : ""}>Xtream Codes login</option>
          <option value="m3u" ${s.iptv_type === "m3u" ? "selected" : ""}>M3U playlist link</option>
          <option value="" ${s.iptv && !s.iptv_type ? "selected" : ""}>I'll add it in Dispatcharr myself</option></select></label>
        <label class="field" data-tv="xtream m3u"><span>Server or playlist URL</span><input type="url" name="iptv_url" value="${esc(s.iptv_url)}"></label>
        <div class="row" data-tv="xtream"><label class="field"><span>Username</span><input type="text" name="iptv_user" value="${esc(s.iptv_user)}" autocomplete="off"></label>
          <label class="field"><span>Password</span><input type="password" name="iptv_pass" placeholder="${s.has_iptv_pass ? SAVED : ""}" autocomplete="new-password"></label></div>
        <label class="field" data-tv="m3u"><span>Guide (XMLTV) URL</span><input type="url" name="iptv_epg_url" value="${esc(s.iptv_epg_url)}" placeholder="optional"></label>
        <label class="field" data-tv="xtream m3u"><span>Streams your plan allows at once</span><input type="number" min="1" name="iptv_max_streams" value="${s.iptv_max_streams}"></label>
        <div data-tv="xtream m3u"><button type="button" class="btn" data-test="iptv">Test provider</button><p class="result"></p></div>
        ${s.setup ? "" : `<div class="entry" style="margin-top:6px">
          <div class="entry-head"><h3>Live TV in Dojo</h3>${s.has_dispatcharr_key ? `<span class="good small">Connected</span>` : ""}</div>
          <p class="lead-s">${s.has_dispatcharr_key ? "Dojo reads what's playing through Dispatcharr. Sign in again only to reconnect." : "Sign in once with your Dispatcharr login, so Dojo can show what's playing there."}</p>
          ${s.has_dispatcharr_key ? `<p style="margin:0 0 14px"><button type="button" class="btn quiet" data-dshow>Sign in again</button></p>` : ""}
          <div data-dform class="${s.has_dispatcharr_key ? "hidden" : ""}">
            <div class="row"><label class="field"><span>Dispatcharr username</span><input type="text" data-d="user" autocomplete="off"></label>
              <label class="field"><span>Password</span><input type="password" data-d="pass" autocomplete="new-password"></label></div>
            <button type="button" class="btn" data-dconnect>Connect</button><p class="result"></p></div></div>`}
      </div>` },
    notify: { title: "Notifications", lead: s.setup ? "A Discord message when something is downloaded, arrives in the library, or breaks." : "Get told when something happens: on this phone or computer, and in Discord.",
      body: `${s.setup ? "" : `<div class="entry" id="pushbox"><div class="entry-head"><h3>On this device</h3><span class="small" data-pstate></span></div>
        <div data-pbody><p class="lead-s muted">Looking…</p></div></div>`}
      <label class="field"><span>Discord webhook</span><input type="url" name="discord_webhook" value="${esc(s.discord_webhook)}" placeholder="https://discord.com/api/webhooks/…"></label>` },
    remote: { title: "Away from home", lead: "Use Emby and Seerr outside your home, over secure (HTTPS) addresses on your own domain.",
      more: "They become emby. and request. under your domain. Point those names at your home and forward ports 80 and 443 to this machine. AIOStreams also gets stream. and Dojo dojo., but both only answer on your home network.",
      body: `<div class="row"><label class="field"><span>Domain</span><input type="text" name="domain" value="${esc(s.domain)}" placeholder="example.com"></label>
      <label class="field"><span>E-mail for certificate notices</span><input type="email" name="acme_email" value="${esc(s.acme_email)}"></label></div>
      <label class="check"><input type="checkbox" name="dojo_https" ${s.dojo_https ? "checked" : ""}><span>Dojo too, at dojo.<i>domain</i> — home network only</span></label>
      <p class="small muted" style="margin:-6px 0 14px">An HTTPS address for Dojo, so phones can install it as a full app. It answers only devices on your home network; from the internet it refuses. It needs the same public DNS record as the others (for its certificate) and, at home, a rewrite of the name to this machine.</p>
      <button type="button" class="btn" data-test="domain">Check DNS</button><p class="result"></p>` },
    sites: { title: "Other web apps", lead: "Reach other web apps in your home, also on other machines, at their own address on your domain.",
      more: "Caddy, which already brings Emby and Seerr to your domain, passes the visits on to the app, with HTTPS. Point each name at your home like emby. and the others; the certificate comes by itself. Needs a domain under Away from home.",
      body: `<div id="sites">${(s.sites || []).map(x => siteEntry(x, false)).join("")}</div><div class="adder"><button type="button" class="btn" id="addsite">Add a web app</button></div>` },
    reports: { title: "Report a problem", lead: "A page where the people who watch can report a movie or episode that won't play, is in the wrong language, or is the wrong one.",
      more: "They sign in with their Emby login. ninjarr checks the file, and they can have a copy replaced themselves, with no limit: an episode, its whole season or the whole series, and also when the check found nothing (“Replace anyway”). A wrong movie or episode can wait for you under Library. Every report and replacement shows there.",
      body: `<label class="check"><input type="checkbox" name="reports" ${s.reports ? "checked" : ""}><span>Turn on the Report a problem page</span></label>
      <p class="small muted" style="margin:-6px 0 14px">On your home network at port 1338${s.domain ? `, and from anywhere at <b>help.${esc(s.domain)}</b> (point that name at your home like emby.)` : `; with a domain under Away from home, also from anywhere at help.<i>domain</i>`}. Share that address with the people who watch.</p>` },
    damaged: { title: "Damaged copies", lead: "When a file breaks while someone plays it, ninjarr reads it once from start to end. If it breaks there too, Sonarr or Radarr fetch another copy by themselves.",
      more: "At most 10 a day. Viewers' reports and the Replace buttons are never limited. A file that plays through in the full read stays.",
      body: `<label class="check"><input type="checkbox" name="auto_replace" ${s.auto_replace ? "checked" : ""}><span>Replace damaged copies by themselves</span></label>
      <p class="small muted" style="margin:-6px 0 14px">Off: each damaged copy waits for you under Needs you, with Replace and Keep.</p>` },
    updates: { title: "Security updates", lead: "The server's operating system (Debian) installs security fixes by itself every night.",
      more: "Only security fixes, from Debian. Docker is left out: it updates together with ninjarr, because updating it restarts every container. Some fixes (the Linux kernel) only take effect after a restart.",
      body: `<label class="check"><input type="checkbox" name="auto_reboot" ${s.auto_reboot ? "checked" : ""}><span>Restart the server at about 04:45 when an update needs it</span></label>
      <p class="small muted" style="margin:-6px 0 14px">Off: Home tells you when a restart is due, with a Restart now button. Streams stop for about a minute during a restart.</p>` },
    backup: { title: "Backups", lead: "A copy of every app's settings and data, nightly at about 04:30, on this machine's disk.",
      more: "Your movies and shows aren't in it: they stream from usenet. Download a backup now and then from System, so a copy lives somewhere else.",
      body: `<label class="check"><input type="checkbox" name="backup_on" ${s.backup_schedule !== "off" ? "checked" : ""}><span>Back up every night</span></label>
      <label class="field" style="max-width:260px"><span>How many backups to keep</span><input type="number" min="1" max="60" name="backup_keep" value="${s.backup_keep}"></label>` },
  };
}
const leadP = x => x.lead ? `<p class="lead-s">${x.lead}${x.more ? info(x.more) : ""}</p>` : "";
const plainSection = x => `<section class="section"><h2>${x.title}</h2>${leadP(x)}${x.body}</section>`;

function bindForm(root) {
  const changed = () => root.dispatchEvent(new Event("input", { bubbles: true }));
  const tvSync = () => {
    const on = $("[name=iptv]", root).checked, t = $("[name=iptv_type]", root).value;
    $("#tvfields", root).classList.toggle("hidden", !on);
    root.querySelectorAll("[data-tv]").forEach(x => x.classList.toggle("hidden", !x.dataset.tv.split(" ").includes(t)));
  };
  if ($("[name=iptv]", root)) { $("[name=iptv]", root).addEventListener("change", tvSync); $("[name=iptv_type]", root).addEventListener("change", tvSync); tvSync(); }
  const langSync = () => {
    const none = $("[name=language]", root).value === "none", only = $("[name=require_language]", root).checked;
    $("[data-lang]", root).classList.toggle("hidden", none);
    $("[data-wait]", root).classList.toggle("hidden", none || only);
  };
  if ($("[name=language]", root)) { $("[name=language]", root).addEventListener("change", langSync); $("[name=require_language]", root).addEventListener("change", langSync); langSync(); }
  const addp = $("#addprov", root); if (addp) addp.onclick = () => { $("#providers", root).insertAdjacentHTML("beforeend", providerEntry({}, 1)); entrySum($("#providers", root).lastElementChild); changed(); };
  const adds = $("#addsite", root); if (adds) adds.onclick = () => { $("#sites", root).insertAdjacentHTML("beforeend", siteEntry({})); entrySum($("#sites", root).lastElementChild); changed(); };
  const addi = $("#addidx", root); if (addi) addi.onclick = () => { $("#indexers", root).insertAdjacentHTML("beforeend", indexerEntry({})); entrySum($("#indexers", root).lastElementChild); changed(); };
  root.addEventListener("change", e => {
    const sel = e.target.closest("[data-pick]");
    if (!sel) return;
    const box = sel.closest(".entry"), set = (n, v) => { const x = $(`[name=${n}]`, box); if (x) x.type === "checkbox" ? (x.checked = v) : (x.value = v); };
    if (sel.dataset.pick === "provider") {
      const x = CAT.providers[+sel.value];
      $(".pickinfo", box).innerHTML = x ? providerInfo(x) : "";
      if (x) { set("host", x.host); set("port", x.port); set("tls", x.tls); set("maxConnections", x.connections);
        if (x.block && box.previousElementSibling) set("isBackup", true); $("[name=username]", box).focus(); }
      else if (sel.value === "other") { set("host", ""); $("[name=host]", box).focus(); }
      backboneNote(root);
    } else {
      const x = CAT.indexers[+sel.value];
      if (x) { set("name", x.name); set("url", x.url); set("preset", x.name); set("apiPath", x.apiPath); $("[name=apikey]", box).focus(); }
      else { set("preset", ""); set("apiPath", "/api"); if (sel.value === "other") $("[name=url]", box).focus(); }
    }
    changed();
  });
  const balanceSync = () => {
    const main = [...root.querySelectorAll("[data-provider]")].filter(e => !$("[name=isBackup]", e).checked && $("[name=host]", e).value.trim()).length;
    root.querySelectorAll("[data-balance]").forEach(x => x.classList.toggle("hidden", main < 2));
    root.querySelectorAll("[data-provider]").forEach(entrySum);   // roles depend on all of them
  };
  const sumOf = e => { const box = e.target.closest && e.target.closest("[data-provider], [data-indexer], [data-site]"); if (box) entrySum(box); };
  root.addEventListener("input", e => { if (e.target.name === "host") backboneNote(root); balanceSync(); sumOf(e); });
  root.addEventListener("change", e => { balanceSync(); sumOf(e); });
  root.querySelectorAll("[data-provider], [data-indexer], [data-site]").forEach(entrySum);
  backboneNote(root); balanceSync();
  root.addEventListener("click", async e => {
    const inf = e.target.closest("[data-info]");
    if (inf) { e.preventDefault(); const h = inf.parentElement.nextElementSibling; h.classList.toggle("hidden"); inf.setAttribute("aria-expanded", !h.classList.contains("hidden")); return; }
    const ds = e.target.closest("[data-dshow]");
    if (ds) { ds.parentElement.remove(); $("[data-dform]", root).classList.remove("hidden"); return; }
    const dc = e.target.closest("[data-dconnect]");
    if (dc) {
      const box = dc.closest(".entry"), out = dc.nextElementSibling;
      dc.disabled = true; out.className = "result"; out.textContent = "Connecting…";
      const r = await api("/api/dispatcharr/connect", { method: "POST", body: { username: $("[data-d=user]", box).value, password: $("[data-d=pass]", box).value } }).catch(() => ({ ok: false }));
      dc.disabled = false; out.className = `result ${r.ok ? "ok" : "fail"}`; out.textContent = r.message || (r.ok ? "Connected" : "Didn't work");
      if (r.ok) $("[data-d=pass]", box).value = "";
      return;
    }
    const rm = e.target.closest("[data-remove]");
    if (rm) { e.preventDefault(); rm.closest(".entry").remove(); backboneNote(root); balanceSync(); changed(); return; }
    const t = e.target.closest("[data-test]");
    if (!t) return;
    const box = t.closest(".entry") || t.closest(".fold-body") || t.closest(".section") || t.parentElement;
    const out = t.nextElementSibling;
    const v = n => { const x = $(`[name=${n}]`, box); return x ? (x.type === "checkbox" ? x.checked : x.value) : ""; };
    let body;
    if (t.dataset.test === "usenet") body = { host: v("host"), port: v("port"), tls: v("tls"), username: v("username"), password: v("password") };
    if (t.dataset.test === "indexer") body = { url: v("url"), apikey: v("apikey"), apiPath: v("apiPath") };
    if (t.dataset.test === "iptv") body = { type: v("iptv_type"), url: v("iptv_url"), user: v("iptv_user"), password: v("iptv_pass") };
    if (t.dataset.test === "site") body = { host: v("host"), target: v("target") };
    if (t.dataset.test === "domain") body = { domain: v("domain"), dojo_https: v("dojo_https"), reports: v("reports") };
    t.disabled = true; out.className = "result"; out.textContent = "Testing…";
    const r = await api(`/api/test/${t.dataset.test}`, { method: "POST", body }).catch(() => ({ ok: false }));
    t.disabled = false; out.className = `result ${r.ok ? "ok" : "fail"}`; out.textContent = r.message || (r.ok ? "Works" : "Didn't work");
    if (t.dataset.test === "iptv" && r.ok && r.max_connections) { $("[name=iptv_max_streams]", root).value = r.max_connections; changed(); }
  });
}
function collect(root) {
  const v = n => { const x = $(`[name=${n}]`, root); return x ? (x.type === "checkbox" ? x.checked : x.value) : undefined; };
  const list = (sel, names) => [...root.querySelectorAll(sel)].map(e => Object.fromEntries(names.map(n => {
    const x = $(`[name=${n}]`, e); return [n, x.type === "checkbox" ? x.checked : x.value]; })));
  const on = v("backup_on");
  return {
    admin_user: v("admin_user"), admin_password: v("admin_password"), tz: v("tz"),
    providers: list("[data-provider]", ["host", "port", "maxConnections", "username", "password", "tls", "isBackup"]),
    usenet_balanced: v("usenet_balanced"),
    indexers: list("[data-indexer]", ["name", "url", "apikey", "preset", "apiPath"]),
    sites: $("#sites", root) ? list("[data-site]", ["host", "target", "home_only"]) : undefined,
    language: v("language"), require_language: v("require_language"), wait_minutes: v("wait_minutes"),
    opensubtitles_user: v("opensubtitles_user"), opensubtitles_pass: v("opensubtitles_pass"),
    iptv: v("iptv"), iptv_type: v("iptv_type"), iptv_url: v("iptv_url"), iptv_user: v("iptv_user"), iptv_pass: v("iptv_pass"),
    iptv_epg_url: v("iptv_epg_url"), iptv_max_streams: v("iptv_max_streams"),
    discord_webhook: v("discord_webhook"), domain: v("domain"), acme_email: v("acme_email"), dojo_https: v("dojo_https"),
    backup_schedule: on === undefined ? undefined : on ? "daily" : "off", backup_keep: v("backup_keep"),
    auto_reboot: v("auto_reboot"), reports: v("reports"), auto_replace: v("auto_replace"),
  };
}
// the one-line summary each folded section shows
function summaries(c) {
  const prov = (c.providers || []).filter(p => p.host.trim());
  const pname = p => (providerFor(p.host) || {}).name || p.host;
  const main = prov.filter(p => !p.isBackup), bk = prov.filter(p => p.isBackup);
  const conns = main.reduce((a, p) => a + (+p.maxConnections || 0), 0);
  const idx = (c.indexers || []).filter(x => x.url || x.name);
  const none = `<span class="meh">None yet</span>`;
  return {
    tz: esc((c.tz || "").replace(/_/g, " ")),
    usenet: prov.length ? `${esc(main.map(pname).join(", ") || "Backup only")}${main.length ? ` · ${conns} connections` : ""}${main.length > 1 ? (c.usenet_balanced ? " · load-balanced" : " · in order") : ""}${bk.length ? ` · backup ${esc(bk.map(pname).join(", "))}` : ""}` : none,
    indexers: idx.length ? esc(idx.map(x => x.name || x.url).join(", ")) : none,
    language: c.language === "none" ? "No preference, the best picture wins" : c.require_language ? `${esc(c.language)} only` : `${esc(c.language)} preferred · waits ${c.wait_minutes || 0} min for it`,
    subtitles: `Podnapisi, Gestdown${c.opensubtitles_user ? ", OpenSubtitles.com" : ""}`,
    livetv: c.iptv ? `On · ${{ xtream: "Xtream Codes", m3u: "M3U playlist" }[c.iptv_type] || "managed in Dispatcharr"}` : "Off",
    notify: [S.pushOn ? "This device" : "", c.discord_webhook ? "Discord" : ""].filter(Boolean).join(" · ") || "Off",
    remote: c.domain ? esc(c.domain) : "Home network only",
    sites: (c.sites || []).filter(x => x.host.trim()).map(x => esc(x.host.trim())).join(", ") || "None",
    reports: c.reports ? `On · port 1338${c.domain ? ` and help.${esc(c.domain)}` : ""}` : "Off",
    backup: c.backup_schedule === "off" ? `<span class="meh">Off</span>` : `Nightly · keeps ${esc(c.backup_keep)}`,
    damaged: c.auto_replace ? "Replaced by themselves · at most 10 a day" : "Each one waits for you",
    updates: c.auto_reboot ? "Automatic · restarts by itself at 04:45 when needed" : "Automatic · you restart when Home asks",
  };
}
// the sections in four groups, so each is easy to find
const SGROUPS = [["Where shows come from", ["usenet", "indexers", "language", "subtitles", "livetv", "damaged"]],
  ["Reaching it", ["remote", "sites"]], ["For the people who watch", ["reports", "notify"]], ["The server", ["backup", "updates", "tz"]]];
const SECTIONS = SGROUPS.flatMap(g => g[1]);
async function pageSettings() {
  await draw(`<div class="sk-stack">${SECTIONS.map(() => sk(64)).join("")}</div>`, async () => {
    const [s] = await Promise.all([api("/api/settings"), loadCatalog()]);
    return s.ok === false ? null : { html: settingsPage(s), bind: bindSettings };
  });
}
function settingsPage(s) {
  const f = settingsForm(s);
  const fold = k => `<details class="fold" id="sec-${k}" data-sec="${k}"><summary><div><h3>${f[k].title}</h3><div class="sum" data-sum="${k}"></div></div>
      <svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><div class="fold-body">${leadP(f[k])}${f[k].body}</div></details>`;
  return `<div class="settings">
    <nav class="snav" aria-label="Settings sections">${SGROUPS.map(([g, ks]) => `<span class="sng">${g}</span>${ks.map(k => `<a href="#settings" data-go="${k}">${f[k].title}</a>`).join("")}`).join("")}<span class="sng">You</span><a href="#settings" data-go="account">Account</a></nav>
    <div><form id="sf" autocomplete="off">${SGROUPS.map(([g, ks]) => `<h2 class="sgroup">${g}</h2>${ks.map(fold).join("")}`).join("")}</form><h2 class="sgroup">You</h2>
      <details class="fold" id="sec-account"><summary><div><h3>Account</h3><div class="sum">Signed in as ${esc(s.admin_user)}${(s.login_behind || []).length ? ` · <span class="meh">${esc(s.login_behind.join(" and "))} didn't take your new password</span>` : ""}</div></div>
      <svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg></summary><div class="fold-body">
        <p class="lead-s">One login opens Dojo, Emby, Seerr, Sonarr, Radarr, Prowlarr, Bazarr${s.iptv ? ", AIOStreams and Dispatcharr" : " and AIOStreams"}. Change its password here and ninjarr sets it in all of them.</p>
        ${(s.login_behind || []).length ? `<p class="lead-s"><b>${esc(s.login_behind.join(" and "))}</b> still ${s.login_behind.length === 1 ? "has" : "have"} the password from before. <button type="button" class="btn small" data-job="wire">Try again</button></p>` : ""}
        <form id="pwform"><input type="text" autocomplete="username" value="${esc(s.admin_user)}" hidden>
          <label class="field"><span>Current password</span><input type="password" id="pwold" data-typed autocomplete="current-password" required></label>
          <div class="row"><label class="field"><span>New password</span><input type="password" id="pwnew" data-typed autocomplete="new-password" minlength="12" placeholder="12+ characters, no comma" required></label>
          <label class="field"><span>New password again</span><input type="password" id="pwnew2" data-typed autocomplete="new-password" required></label></div>
          <p class="small muted">Your other devices have to sign in to Dojo again. Emby may ask for the new password too, wherever you're signed in as ${esc(s.admin_user)}. The other people in Emby keep their passwords.</p>
          <div class="actions"><button class="btn primary">Change password</button><button type="button" class="btn" id="logout2">Sign out</button></div>
        </form></div></details>
    </div></div>
    <div class="savebar" id="savebar"><div class="inner"><span class="msg" id="smsg"></span>
      <button class="btn quiet" id="discard">Discard</button><button class="btn primary" id="save">Save and apply</button></div></div>`;
}
const passwordProblem = p => p.length < 12 || /[,']/.test(p) || p.trim() !== p ? "The password needs 12+ characters, no comma or apostrophe, and no space at either end." : "";
function bindSettings(el) {
  const root = $("#sf");
  bindForm(root);
  const base = collect(root);
  const update = () => {
    const c = collect(root), sum = summaries(c);
    root.querySelectorAll("[data-sum]").forEach(x => x.innerHTML = sum[x.dataset.sum]);
    el.querySelectorAll("[data-go]").forEach(a => a.classList.toggle("warn", /class="(meh|bad)"/.test(sum[a.dataset.go] || "")));
    const n = Object.keys(c).filter(k => JSON.stringify(c[k] ?? "") !== JSON.stringify(base[k] ?? "")).length;
    S.dirty = n > 0;
    $("#savebar").classList.toggle("show", S.dirty);
    $("#smsg").innerHTML = S.dirty ? `${plural(n, "unsaved change")}<small>Saving sets up the apps again; takes about a minute.</small>` : "";

  };
  root.addEventListener("input", update); root.addEventListener("change", update); update();
  bindPush($("#pushbox", root), update);
  $("#logout2").onclick = () => $("#logout").click();
  $("#pwform").onsubmit = async e => {
    e.preventDefault();
    const pw = $("#pwnew").value, no = passwordProblem(pw) || (pw !== $("#pwnew2").value && "The two new passwords aren't the same.");
    if (no) { toast(no, "fail"); return; }
    const r = await api("/api/password", { method: "POST", body: { current: $("#pwold").value, new: pw } }).catch(() => ({ ok: false }));
    if (!r.ok) { toast(r.message || "Couldn't reach Dojo. Try again in a moment.", "fail"); return; }
    e.target.reset();
    openJob(r.id, "Setting your new password in every app"); watchJobs();
  };
  el.querySelectorAll("[data-go]").forEach(a => a.onclick = e => {
    e.preventDefault();
    const sec = $(`#sec-${a.dataset.go}`); if (sec.tagName === "DETAILS") sec.open = true;
    el.querySelectorAll("[data-go]").forEach(x => x.setAttribute("aria-current", x === a));
    sec.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  });
  $("#discard").onclick = () => { S.dirty = false; pageSettings(); };
  if (S.openSection) { const a = $(`[data-go="${S.openSection}"]`, el); S.openSection = null; if (a) a.click(); }
  $("#save").onclick = async () => {
    $("#save").disabled = true;
    const r = await api("/api/settings", { method: "POST", body: collect(root) }).catch(() => ({ ok: false }));
    $("#save").disabled = false;
    if (!r.ok) { toast(r.message || "Couldn't save.", "fail"); return; }
    S.dirty = false; $("#savebar").classList.remove("show");
    openJob(r.id, "Applying settings");
  };
}

// ───────────────────────── push notifications on this device (Web Push through the service worker)
const TOPICS = { broken: "Something breaks", ready: "A request is ready to watch", playing: "Someone starts watching",
  update: "A new ninjarr version is out", backup: "A nightly backup didn't happen", restart: "The VM needs a restart" };
function deviceName() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  const br = (navigator.userAgentData && navigator.userAgentData.brands || []).map(b => b.brand).find(b => /Vivaldi|Edge|Opera|Brave/.test(b))
    || (/Vivaldi/.test(ua) ? "Vivaldi" : /Edg\//.test(ua) ? "Edge" : /Firefox/.test(ua) ? "Firefox" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "browser");
  return [os, br].filter(Boolean).join(" · ") + (matchMedia("(display-mode: standalone)").matches ? " (app)" : "");
}
const b64key = s => { const b = atob((s + "=".repeat((4 - s.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, c => c.charCodeAt(0)); };
async function bindPush(box, onState) {
  if (!box) return;
  // these controls act at once; they aren't part of the settings form below
  ["input", "change"].forEach(t => box.addEventListener(t, e => e.stopPropagation()));
  const body = $("[data-pbody]", box), state = $("[data-pstate]", box);
  const say = (html, cls = "muted") => { body.innerHTML = `<p class="lead-s ${cls}">${html}</p>`; };
  const setOn = on => { S.pushOn = on; state.innerHTML = on ? `<span class="good">On</span>` : ""; onState && onState(); };
  setOn(false);
  if (!window.isSecureContext) {
    say(`Notifications need Dojo over HTTPS. Turn on <i>Dojo too</i> under <b>Away from home</b> below, then open Dojo at <code>https://dojo.<i>your domain</i></code> on this device and come back here.`);
    return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    say("This browser can't receive push notifications. On Android, Chrome, Vivaldi and Edge can; on an iPhone, add Dojo to the home screen first."); return;
  }
  let reg, info, sub;
  try {
    reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error("sw")), 6000))]);
    [info, sub] = await Promise.all([api("/api/push"), reg.pushManager.getSubscription()]);
  } catch (e) { say("Dojo's app part didn't start in this browser, so notifications can't either. Reload the page and try again.", "bad"); return; }
  const me = sub && info.devices.find(d => d.endpoint === sub.endpoint);
  const others = info.devices.filter(d => !sub || d.endpoint !== sub.endpoint);
  const otherList = others.length ? `<p class="small muted" style="margin:14px 0 0">Also on: ${others.map(d =>
      `${esc(d.name || "a browser")} <button type="button" class="linkbtn" data-premove="${esc(d.endpoint)}">remove</button>`).join(" · ")}</p>` : "";
  if (Notification.permission === "denied") {
    say(`Notifications are blocked for Dojo in this browser. Allow them in the site settings (the icon left of the address), then reload.`);
  } else if (!me) {
    body.innerHTML = `<p class="lead-s">Get a notification on this ${/Android|iPhone/.test(navigator.userAgent) ? "phone" : "device"} when something happens, even away from home.</p>
      <button type="button" class="btn primary" data-pon>Turn on for this device</button><p class="result" data-pres></p>${otherList}`;
    $("[data-pon]", body).onclick = async () => {
      const res = $("[data-pres]", body); res.className = "result"; res.textContent = "Asking the browser…";
      try {
        if (await Notification.requestPermission() !== "granted") { res.className = "result fail"; res.textContent = "Not allowed — the browser didn't get permission."; return; }
        let s2 = await reg.pushManager.getSubscription();
        if (s2) await s2.unsubscribe();          // made for another Dojo key: start fresh
        s2 = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(info.key) });
        const r = await api("/api/push/subscribe", { method: "POST", body: { subscription: s2.toJSON(), name: deviceName(), topics: Object.keys(TOPICS) } });
        if (!r.ok) throw new Error(r.message || "Dojo didn't take it");
        bindPush(box, onState);
      } catch (e) { res.className = "result fail"; res.textContent = `Couldn't turn them on: ${e.message || e}. Some browsers need Google Play services for this.`; }
    };
  } else {
    setOn(true);
    body.innerHTML = `<p class="lead-s">Tell this device when:</p>
      ${Object.entries(TOPICS).map(([k, n]) => `<label class="check"><input type="checkbox" data-ptopic="${k}" ${me.topics.includes(k) ? "checked" : ""}><span>${n}</span></label>`).join("")}
      <p style="margin:6px 0 0"><button type="button" class="btn" data-ptest>Send a test</button> <button type="button" class="btn quiet" data-poff>Turn off for this device</button></p>
      <p class="result" data-pres></p>${otherList}`;
    const res = $("[data-pres]", body);
    body.querySelectorAll("[data-ptopic]").forEach(x => x.onchange = async () => {
      const topics = [...body.querySelectorAll("[data-ptopic]:checked")].map(y => y.dataset.ptopic);
      const r = await api("/api/push/topics", { method: "POST", body: { endpoint: sub.endpoint, topics } });
      res.className = `result ${r.ok ? "ok" : "fail"}`; res.textContent = r.ok ? "Saved." : r.message || "Couldn't save.";
    });
    $("[data-ptest]", body).onclick = async () => {
      res.className = "result"; res.textContent = "Sending…";
      const r = await api("/api/push/test", { method: "POST", body: { endpoint: sub.endpoint } });
      res.className = `result ${r.ok ? "ok" : "fail"}`; res.textContent = r.message || (r.ok ? "Sent." : "Didn't work.");
    };
    $("[data-poff]", body).onclick = async () => {
      await api("/api/push/remove", { method: "POST", body: { endpoint: sub.endpoint } });
      await sub.unsubscribe().catch(() => {});
      bindPush(box, onState);
    };
  }
  body.querySelectorAll("[data-premove]").forEach(b => b.onclick = async () => {
    await api("/api/push/remove", { method: "POST", body: { endpoint: b.dataset.premove } }); bindPush(box, onState);
  });
}

// ───────────────────────── system: updates, backups, maintenance
const APPNAME = { aiostreams: "AIOStreams", seerr: "Seerr", dispatcharr: "Dispatcharr", prowlarr: "Prowlarr", sonarr: "Sonarr", radarr: "Radarr", bazarr: "Bazarr", emby: "Emby" };
// What an update brings, from GitHub: the changes since this copy, the new version, app versions
function newsPanel(n, cur) {
  const body = t => esc(t).split("\n").map(l => l.trim()).filter(Boolean).join("<br>");
  return `<div class="panel news"><div class="news-head"><h3>What's new${n.version && n.version !== cur ? ` in ${esc(n.version)}` : ""}</h3>
      <span class="muted small">${plural(n.changes.length, "change")}</span></div>
    <ul class="news-list">${n.changes.map(c => `<li>${c.body ? `<details><summary><b>${esc(c.title)}</b></summary><p>${body(c.body)}</p></details>` : `<b>${esc(c.title)}</b>`}
      <span class="muted small">${c.when ? esc(when(c.when).split(",")[0]) : ""}</span></li>`).join("")}</ul>
    ${n.apps.length ? `<p class="small" style="margin:12px 0 0"><span class="muted">New app versions:</span> ${n.apps.map(a => `${esc(a.app)} <span class="tag">${esc(a.from)}</span> → <span class="tag">${esc(a.to)}</span>`).join(" · ")}</p>` : ""}
  </div>`;
}

// Google Drive: an encrypted copy of every backup (lib/drive.sh). Connecting runs Google's sign-in
// through the host: Google sends the browser to 127.0.0.1 afterwards, which doesn't load on this
// device, and that page's address (it holds the sign-in code) is pasted back here.
function driveSignin(auth) {
  return `<ol class="dsteps">
      <li><a class="btn primary" href="${esc(auth.url)}" target="_blank" rel="noopener">Sign in with Google</a> and allow access. ninjarr only gets to see the files it puts there.</li>
      <li>Your browser then ends on a page that doesn't load, at <code>127.0.0.1</code>. That's expected: copy that page's whole address from the address bar.</li>
      <li>Paste it here: <span class="paste"><input type="url" id="drivecode" placeholder="http://127.0.0.1:53682/?state=…&amp;code=…" autocomplete="off" spellcheck="false">
        <button class="btn primary" id="drivefinish">Finish</button></span></li>
    </ol>
    <p class="small muted">The link works until ${esc(when(auth.until))}. <a href="#" id="driveagain" class="muted">Start over</a></p>`;
}
function drivePanel(dr, auth) {
  if (auth) return `<div class="panel drive"><div class="task"><div><h3>Connect Google Drive</h3>${driveSignin(auth)}</div></div></div>`;
  if (!dr) return `<div class="panel drive"><div class="task"><div><h3>Google Drive</h3>
      <p>Keep a copy of every backup on your Google Drive, encrypted with a passphrase only you have. If this machine is lost, your setup isn't.</p></div>
      <div class="actions"><button class="btn" id="driveconnect">Connect</button></div></div></div>`;
  const state = dr.ok === true ? `<span class="good">Every backup is copied there${dr.encrypted ? ", encrypted" : ""}.</span> The last copy is from ${esc(when(dr.last_ok))}.`
    : dr.ok === false ? `<span class="meh">The last copy failed: ${esc(dr.message)}</span>${dr.last_ok ? ` The last good one is from ${esc(when(dr.last_ok))}.` : ""}`
    : `Connected. The next backup is copied there${dr.encrypted ? ", encrypted" : ""}.`;
  return `<div class="panel drive"><div class="task"><div><h3>Google Drive <span class="muted small" style="font-weight:400">folder ${esc(dr.folder)}</span></h3><p>${state}</p></div>
      <div class="actions">${dr.has_passphrase ? `<button class="btn plain" id="drivepass">Passphrase</button>` : ""}<button class="btn plain danger" id="driveoff">Disconnect</button></div></div>
    ${dr.files.length ? `<ul class="list blist">${dr.files.map(x => `
      <li><span><span class="when">${esc(when(x.mtime))}</span><span class="size">on Drive</span></span>
      <span class="actions"><button class="btn plain danger" data-drive-restore="${esc(x.name)}" data-when="${esc(when(x.mtime))}">Restore</button></span></li>`).join("")}</ul>` : ""}</div>
    ${dr.has_passphrase ? `<p class="note">Restoring a copy from Drive needs its passphrase. Keep it in your password manager: on a new machine it's the only way to open them.</p>` : ""}`;
}

function driveWire(dr, after) {
  const c = $("#driveconnect"), again = $("#driveagain"), fin = $("#drivefinish"), off = $("#driveoff"), pass = $("#drivepass");
  const connect = async () => { const ok = await quietJob("drive-connect"); if (!ok) toast("Couldn't start Google's sign-in. See .ninjarr-backup.log on the machine.", "fail"); after(); };
  if (c) c.onclick = () => { c.disabled = true; c.textContent = "Starting…"; connect(); };
  if (again) again.onclick = e => { e.preventDefault(); connect(); };
  if (fin) fin.onclick = async () => {
    const url = $("#drivecode").value.trim();
    if (!url) { toast("Paste the address from after the sign-in first.", "fail"); return; }
    fin.disabled = true;
    const d = await api("/api/drive/code", { method: "POST", body: { url } }).catch(() => ({ ok: false }));
    fin.disabled = false;
    if (!d.ok) { toast(d.message || "That didn't work.", "fail"); return; }
    openJob(d.id, "Connecting Google Drive", () => after());
    if ($("#jobpill")) watchJobs();
  };
  if (pass) pass.onclick = async () => {
    const d = await api("/api/drive/passphrase").catch(() => ({}));
    await ask({ title: "Passphrase for the backups on Drive", ok: "Done",
      body: `${d.passphrase || "?"}\n\nRestoring a copy from Google Drive needs it. Without it they can't be opened, so keep it in your password manager.` });
  };
  if (off) off.onclick = async () => {
    if (!(await ask({ title: "Disconnect Google Drive?", ok: "Disconnect",
        body: "New backups stay on this machine only. The copies already on Drive stay there, and the passphrase stays in ninjarr.env." }))) return;
    const ok = await quietJob("drive-off");
    toast(ok ? "Google Drive disconnected" : "Couldn't disconnect.", ok ? "ok" : "fail");
    after();
  };
  document.querySelectorAll("[data-drive-restore]").forEach(x => x.onclick = async () => {
    if (await ask({ title: `Restore the backup from ${x.dataset.when}?`, ok: "Restore",
      body: "It's downloaded from Google Drive and decrypted, then every app goes back to that moment. Your current data is kept on the VM. The stack, Dojo included, restarts for a minute or two." }))
      runJob(`restore-drive ${x.dataset.driveRestore}`);
  });
}

// ───────────────────────── Server: is the machine fine and up to date?
async function pageServer() {
  $("#pact").innerHTML = `<button class="btn primary" id="backupnow">Back up now</button>`;
  $("#backupnow").onclick = () => runJob("backup");
  await draw(`<div class="sk-stack">${sk(76)}${sk(30, "30%")}${sk(150)}${sk(120)}</div>`, serverPage);
}
async function serverPage() {
  S.swin = pref("period.system", "24h") === "7d" ? "7d" : "24h";
  const [b, v, hr, sys, apps, T] = await Promise.all([api("/api/backups").catch(() => ({})), api(`/api/versions${S.recheck ? "?fresh=1" : ""}`).catch(() => ({})),
    api("/api/host").catch(() => ({})), api(`/api/system?window=${S.swin}`).catch(() => null), api("/api/apps").catch(() => null), collectTodos()]);
  S.recheck = false;
  const h = hr && hr.host;
  const size = n => n > 2 ** 20 ? `${(n / 2 ** 20).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
  const upd = v.update_available;
  const images = Object.entries(v.images || {});
  const list = b.backups || [];
  const dr = b.drive;
  const mine = T.list.filter(x => x.page === "server" && !/^ninjarr .* is ready$/.test(x.title));
  const last = list[0];
  const addr = name => { const x = apps && apps.apps && apps.apps.find(a => a.name.toLowerCase() === name.toLowerCase()); return x ? `<a class="lk" href="${esc(lanUrl(x.port))}" target="_blank" rel="noopener">${esc(lanHost())}:${x.port}</a>${x.remote ? `<div><a class="lk small" href="${esc(x.remote)}" target="_blank" rel="noopener">${esc(x.remote.replace(/^https:\/\//, ""))}</a></div>` : ""}` : `<span class="muted">–</span>`; };
  const X = serverParts(sys, addr), appsTable = X ? X.apps + (apps && apps.user ? `<p class="note">Sign in to each app as <b>${esc(apps.user)}</b> with your ninjarr password.${apps.domain ? "" : " These addresses work at home; add a domain in Settings → Away from home to reach Emby and Seerr from outside."}</p>` : "") : "";
  const serverChecks = T.h && T.h.checks ? T.h.checks.filter(c => c.group === "Server") : [];
  const checkRow = c => `<div class="item ${c.status}"><span class="mark" aria-label="${c.status}"></span><div><h3>${esc(c.label)}</h3>${c.detail ? `<div class="detail">${esc(c.detail)}</div>` : ""}</div></div>`;      // what to do about it is above, under Needs you
  const html = `
    <div class="card"><div><h3>ninjarr ${esc(v.ninjarr || "?")}${v.commit ? ` <span class="muted small" style="font-weight:400">${esc(v.commit)}</span>` : ""}</h3>
      <div class="small">${upd === true ? `<span class="good">A newer version is available</span>` : upd === false ? `<span class="muted">Up to date · </span><a href="#server" id="recheck" class="muted">check now</a>`
        : `<span class="muted">Couldn't check for updates · </span><a href="#server" id="recheck" class="muted">try again</a>`}</div></div>
      <button class="btn ${upd === true ? "primary" : ""}" data-job="update">${upd === true ? "Update now" : "Update"}</button></div>
    ${upd === true && v.news ? newsPanel(v.news, v.ninjarr) : ""}
    ${(v.tries || []).filter(t => t.state !== "rolled back").map(t => `<div class="panel news try"><div class="news-head"><h3>${esc(APPNAME[t.app] || t.app)} runs ${esc(t.to)}</h3>
        <button class="btn" data-revert="${esc(t.app)}" data-from="${esc(t.from)}">Go back to ${esc(t.from)}</button></div>
      <p class="small muted" style="margin:0">You tried it on ${esc(when(Date.parse(t.when) / 1000))}, newer than ninjarr has tested. It passed the full check. Go back puts ${esc(t.from)} and ${esc(APPNAME[t.app] || t.app)}'s data from before the try back in place; what changed in ${esc(APPNAME[t.app] || t.app)} since is lost. When a ninjarr update brings this version or a newer one, ${esc(APPNAME[t.app] || t.app)} returns to ninjarr's tested versions by itself.</p></div>`).join("")}
    ${(v.tries || []).filter(t => t.state === "rolled back").map(t => `<p class="note"><span class="meh">${esc(APPNAME[t.app] || t.app)} ${esc(t.to)} didn't pass the check here</span> (${esc(when(Date.parse(t.when) / 1000))}), so it went back to ${esc(t.from)} with its data from before.</p>`).join("")}

    ${X ? `<div class="now" style="margin-top:18px">${X.mem}${X.disk}
      <div><b>${b.visible === false ? "–" : last ? esc(when(last.mtime)) : "None yet"}</b><span>${b.visible === false ? "backups are kept outside ninjarr's folder" : last ? `last backup · ${plural(list.length, "kept", "kept")}${dr && dr.ok === true ? " · copied to Google Drive" : ""}` : "no backup yet: Back up now makes the first"}</span></div></div>`
      : `<div class="empty"><h3 class="sub">No readings yet</h3><p>The server measures itself every 5 minutes; the first numbers show here shortly after setup.</p></div>`}
    ${mine.length ? `<div class="sec"><h2>Needs you</h2></div>${todoList(mine, false)}` : ""}
    <div class="sec"><h2>Details</h2></div><div class="foldlist">
    ${X ? fold("server.apps", "Apps", X.appsSum + " · addresses, memory and data", appsTable) : ""}
    ${X ? fold("server.charts", `Usage over ${S.swin === "7d" ? "7 days" : "24 hours"}`, "memory, CPU and network", `<div class="seg sm" role="group" aria-label="Period" style="margin:12px 0">${["24h", "7d"].map(x => `<button data-sw="${x}" aria-pressed="${x === S.swin}">${x}</button>`).join("")}</div>${X.facts}${X.charts}`) : ""}
    ${fold("system.backups", "Backups", b.visible === false ? "kept outside ninjarr's folder" : list.length ? `${plural(list.length, "backup")} · latest: ${esc(when(list[0].mtime))}${dr && dr.ok === true ? " · copied to Google Drive" : ""}` : "none yet", `
    ${b.visible === false ? `<div class="empty"><h3>Backups are kept elsewhere</h3><p>They go to a folder outside ninjarr's data folder, so Dojo can't list them.</p></div>`
      : list.length ? `<div class="panel"><ul class="list blist">${list.map(x => `
        <li><span><span class="when">${esc(when(x.mtime))}</span><span class="size">${size(x.size)}</span></span>
        <span class="actions"><a class="btn quiet" href="/api/backups/${esc(x.name)}" download>Download</a>
        <button class="btn plain danger" data-restore="${esc(x.name)}" data-when="${esc(when(x.mtime))}">Restore</button>
        <button class="btn plain danger" data-delete="${esc(x.name)}" data-when="${esc(when(x.mtime))}">Delete</button></span></li>`).join("")}</ul></div>
        <p class="note">Each backup holds every app's settings and data (not the movies and shows themselves). ${b.schedule === "off" ? `The nightly backup is off; turn it on in Settings → Backups.` : `One is made every night and the last ${b.keep} are kept.`} ${dr ? "Each one is also copied, encrypted, to Google Drive." : "They're stored on this server, so download one now and then to keep a copy somewhere else, or connect Google Drive below."}</p>`
      : `<div class="empty"><h3>No backups yet</h3><p>Make the first one now. After that, one is made every night.</p></div>`}
    ${drivePanel(dr, b.drive_auth)}`)}
    ${fold("server.versions", "App versions", v.upstream && v.upstream.length ? `${plural(v.upstream.length, "newer version")} out, not yet tested in ninjarr · try one now` : `${Object.keys(v.images || {}).length} apps, all tested together`, `
    ${v.upstream && v.upstream.length ? `<div class="panel news"><div class="news-head"><h3>Newer app versions are out</h3><span class="muted small">not yet tested in ninjarr</span></div>
      <ul class="news-list">${v.upstream.map(a => `<li><span><b>${esc(APPNAME[a.app] || a.app)}</b> <span class="tag">${esc(a.newest)}</span>
        <span class="muted small">${a.newest.replace(/-ls\d+$/, "") === a.running.replace(/-ls\d+$/, "") ? "a rebuild of the version this runs" : `this runs ${esc(a.running)}`}</span></span>
        <button class="btn plain" data-try="${esc(a.app)}" data-tag="${esc(a.newest)}">Try it</button></li>`).join("")}</ul>
      <p class="small muted" style="margin:10px 0 0">ninjarr moves to new versions in its own updates once they're tested. <b>Try it</b> doesn't wait: it saves the app's data, moves it to the new version and runs the full check — if anything fails, the old version and its data come back by themselves.</p></div>` : ""}
    <p class="note">Updating makes a backup first, then moves ninjarr and every app to the versions tested together for the new release.</p>
    ${images.length ? `<details class="versions" id="appversions"><summary>App versions in use (${images.length} apps, all tested together)</summary>
      <div class="tablewrap"><table><tbody>${images.map(([k, t]) => `<tr><td>${esc(k)}</td><td class="tag">${esc(t)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}

`)}
    ${fold("system.maintenance", "Tools", "re-apply settings, full check, look into a title, restart", `<div class="panel" style="margin-top:12px">
      <div class="task"><div><h3>Re-apply all settings</h3><p>Writes your ninjarr settings into every app again. Safe to run any time; it fixes most problems caused by a setting changed by hand inside an app.</p></div><div class="actions"><button class="btn" data-job="wire">Re-apply</button></div></div>
      <div class="task"><div><h3>Run the full check</h3><p>Tests every app and the connections between them, and shows the log. The same as <code>./bootstrap.sh doctor</code> on the server.</p></div><div class="actions"><button class="btn" data-job="doctor">Run</button></div></div>
      <div class="task"><div><h3>Look into one movie or episode</h3><p>Gathers what every app logged about it (Sonarr, Radarr, AIOStreams, Emby, Bazarr and ninjarr's own checks) into one report, with names, passwords, keys and addresses blanked out. Copy it into a bug report or a chat. The same as <code>./bootstrap.sh debug</code> on the server.</p>
        <div class="debugask"><input type="text" id="debugtitle" data-typed maxlength="100" placeholder="Show S01E02, or a movie's name" aria-label="Movie or episode">
        <select id="debughours" data-typed aria-label="How far back"><option value="24">last 24 hours</option><option value="72">last 3 days</option><option value="168">last 7 days</option></select></div></div>
        <div class="actions"><button class="btn" id="debuggo">Look into it</button></div></div>
      <div class="task"><div><h3>Restart the server</h3><p>Turns the whole server off and on again, like a reboot. Everything stops for about a minute, including anything playing, then the apps and Dojo come back by themselves. Try it when the server seems slow or stuck.</p></div><div class="actions"><button class="btn" data-job="reboot">Restart</button></div></div>
    </div>`)}
    ${fold("system.server", "The machine", h ? `${esc(h.os)} · ${serverChecks.filter(c => c.status !== "ok").length ? `${plural(serverChecks.filter(c => c.status !== "ok").length, "check")} need${serverChecks.filter(c => c.status !== "ok").length === 1 ? "s" : ""} a look` : "all checks pass"}` : "the machine ninjarr runs on", `${machineCard(h)}
      ${serverChecks.length ? `<div class="checks" style="margin-top:12px">${serverChecks.map(checkRow).join("")}</div>` : ""}${X ? X.note : ""}`)}
    </div>`;
  return { html, bind(el, reload) { bindServer(el, reload, dr); } };
}
function bindServer(el, reload, dr) {
  bindActions(el, reload);
  el.querySelectorAll("[data-sw]").forEach(x => x.onclick = () => { setPref("period.system", x.dataset.sw); reload(); });
  bindCharts(el);
  const dbg = el.querySelector("#debuggo");
  if (dbg) {
    const goDebug = () => {
      // the host takes letters and digits only; any other mark between words matches anything
      const words = debugWords(el.querySelector("#debugtitle").value);
      if (!words) { toast("Type a show with its episode (Show S01E02) or a movie's name.", "fail"); return; }
      runJob(`debug ${words} ${el.querySelector("#debughours").value}`);
    };
    dbg.onclick = goDebug;
    el.querySelector("#debugtitle").onkeydown = e => { if (e.key === "Enter") goDebug(); };
  }
  const re = $("#recheck"); if (re) re.onclick = e => { e.preventDefault(); S.recheck = true; reload(); };
  el.querySelectorAll("[data-try]").forEach(x => x.onclick = async () => {
    const name = APPNAME[x.dataset.try] || x.dataset.try;
    if (!(await ask({ title: `Try ${name} ${x.dataset.tag}?`, ok: "Try it",
        body: `First ${name}'s data is saved. Then ${name} moves to ${x.dataset.tag} and the whole stack is checked. If the check fails, the old version and its data come back by themselves. ${name} is offline for a minute or two${x.dataset.try === "dispatcharr" ? ", and live TV with it" : ""}.` }))) return;
    runJob(`try-version ${x.dataset.try} ${x.dataset.tag}`);
  });
  el.querySelectorAll("[data-revert]").forEach(x => x.onclick = async () => {
    const name = APPNAME[x.dataset.revert] || x.dataset.revert;
    if (!(await ask({ title: `Go back to ${name} ${x.dataset.from}?`, ok: "Go back",
        body: `${name} returns to ${x.dataset.from} with its data from before the try. Anything that changed in ${name} since then is lost; the other apps keep everything.` }))) return;
    runJob(`revert-version ${x.dataset.revert}`);
  });
  driveWire(dr, reload);
  el.querySelectorAll("[data-delete]").forEach(x => x.onclick = async () => {
    if (!(await ask({ title: `Delete the backup from ${x.dataset.when}?`, ok: "Delete", body: `It can't be brought back${dr && dr.count ? ", and its copy on Google Drive goes too" : ""}. Your other backups and the running stack stay as they are.` }))) return;
    x.disabled = true;
    const ok = await quietJob(`delete-backup ${x.dataset.delete}`);
    toast(ok ? "Backup deleted" : "Couldn't delete that backup.", ok ? "ok" : "fail");
    reload();
  });
  el.querySelectorAll("[data-restore]").forEach(x => x.onclick = async () => {
    if (await ask({ title: `Restore the backup from ${x.dataset.when}?`, ok: "Restore",
      body: "Every app goes back to that moment. Your current data is kept on the VM. The stack, Dojo included, restarts for about a minute." }))
      runJob(`restore ${x.dataset.restore}`);
  });
}

function machineCard(h) {
  if (!h) return `<div class="card"><div><h3>No status yet</h3><div class="small muted">Updating ninjarr sets up automatic security updates and this status of the server.</div></div>
    <button class="btn" data-job="update">Update</button></div>`;
  const days = Math.floor(h.uptime_s / 86400);
  const lc = t => /^(Today|Yesterday)/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
  const last = h.last_update ? `last updated ${lc(when(h.last_update))}${h.last_update_packages.length ? ` (${plural(h.last_update_packages.length, "package")})` : ""}` : "nothing needed so far";
  return `<div class="card"><div><h3>${esc(h.os)}</h3>
      <div class="small muted">Running without a restart for ${days ? plural(days, "day") : "less than a day"} · kernel ${esc(h.kernel)}</div>

      <div class="small" style="margin-top:6px">${h.auto ? `<span class="good">Security updates install automatically</span> · ${last}` : `<span class="meh">Security updates aren't automatic yet</span>`}</div>
      ${h.reboot_required ? `<div class="small meh" style="margin-top:4px">A restart finishes a security update${h.reboot_packages.length ? ` (${esc(h.reboot_packages.join(", "))})` : ""}${h.auto_reboot ? ", tonight at 04:45" : ""}.</div>` : ""}</div>
    ${h.auto ? "" : `<button class="btn" data-job="update">Set up</button>`}</div>`;
}

// ───────────────────────── first-run setup
const STEPS = [["login", "Login"], ["usenet", "Usenet"], ["indexers", "Indexers"], ["language", "Language"], ["extras", "Extras"], ["build", "Build"]];
// A reload in the middle of setup keeps the answers in this tab, but never a password, key or address that holds one
const SECRETS = /^(admin_password|password|apikey|opensubtitles_pass|iptv_pass|iptv_url|iptv_epg_url|discord_webhook)$/;
const keepAnswers = c => { try { sessionStorage.setItem("setup", JSON.stringify(c, (k, v) => SECRETS.test(k) ? undefined : v)); } catch (_) {} };
const keptAnswers = () => { try { return JSON.parse(sessionStorage.getItem("setup")); } catch (_) { return null; } };
async function setupWizard() {
  const [s] = await Promise.all([api("/api/settings"), loadCatalog()]);
  const kept = keptAnswers(); Object.assign(s, kept);
  const f = settingsForm(s);
  const bodies = { login: plainSection(f.login), usenet: plainSection(f.usenet), indexers: plainSection(f.indexers), language: plainSection(f.language),
    extras: plainSection(f.subtitles) + plainSection(f.livetv) + plainSection(f.remote), build: `<section class="section"><h2>Ready to build</h2>
      <p class="lead-s">ninjarr saves your answers, downloads the apps (about 5 GB the first time) and connects them. This takes 5 to 15 minutes; the log shows here and in your terminal.</p>
      <p class="result fail" id="berr"></p><button type="button" class="btn primary" id="build">Build my stack</button><p></p></section>` };
  document.title = "Set up ninjarr · Dojo";
  app.innerHTML = `<div class="setupwrap">${brand()}<h1>Set up ninjarr</h1>
    <p class="lead">Six short steps. Test each login as you go; nothing is applied until you build.</p>
    ${kept ? `<p class="small">Your answers from before the reload are still here. Type the passwords and keys again.</p>` : ""}
    <p class="small muted fromdrive">Moving to a new machine? <a href="#" id="fromdrive">Restore a backup from Google Drive</a> instead.</p>
    <div class="steps">${STEPS.map(([id, n], i) => `<span data-s="${id}">${i + 1}. ${n}</span>`).join("")}</div>
    <form id="wf">${STEPS.map(([id]) => `<div data-step="${id}" class="hidden">${bodies[id]}</div>`).join("")}</form>
    <div class="nav-steps"><button class="btn" id="back">Back</button><button class="btn primary" id="next">Next</button></div></div>`;
  const root = $("#wf");
  bindForm(root);
  if (!s.indexers.length) $("#indexers", root).insertAdjacentHTML("beforeend", indexerEntry({}));
  root.addEventListener("input", () => keepAnswers(collect(root)));
  root.addEventListener("change", () => keepAnswers(collect(root)));
  let i = 0;
  const check = id => {
    const v = n => ($(`[name=${n}]`, root) || {}).value || "";
    if (id === "login") {
      if (!/^[A-Za-z0-9._-]+$/.test(v("admin_user"))) return "The username can have letters, digits, dot, dash and underscore.";
      const no = passwordProblem(v("admin_password")); if (no) return no;
    }
    if (id === "usenet" && !root.querySelector("[data-provider] [name=host]").value.trim()) return "Add your usenet provider's server.";
    // a secret that's missing: open its entry and put the cursor there
    const missing = (list, name) => { const e = [...root.querySelectorAll(list)].find(e => name(e) && !$("[type=password]", e).value);
      if (e) { e.open = true; $("[type=password]", e).focus(); } return e && name(e); };
    const val = (e, n) => $(`[name=${n}]`, e).value.trim();
    const pass = id === "usenet" && missing("[data-provider]", e => val(e, "username") && val(e, "host"));
    if (pass) return `Type the password for ${pass}.`;
    const key = id === "indexers" && kept && missing("[data-indexer]", e => val(e, "url") && (val(e, "name") || val(e, "url")));
    if (key) return `Type the API key for ${key} again.`;
    return "";
  };
  const show = () => {
    STEPS.forEach(([id], n) => {
      $(`[data-step=${id}]`, root).classList.toggle("hidden", n !== i);
      const tag = $(`[data-s=${id}]`); n === i ? tag.setAttribute("aria-current", "step") : tag.removeAttribute("aria-current");
      tag.classList.toggle("done", n < i);
    });
    $("#back").style.visibility = i ? "visible" : "hidden";
    $("#next").classList.toggle("hidden", i === STEPS.length - 1);
    window.scrollTo(0, 0);
  };
  $("#back").onclick = () => { i = Math.max(0, i - 1); show(); };
  $("#next").onclick = () => {
    const err = check(STEPS[i][0]);
    if (err) { toast(err, "fail"); return; }
    document.querySelectorAll(".toast.t-fail").forEach(t => t.remove());
    i = Math.min(STEPS.length - 1, i + 1); show();
  };
  $("#fromdrive").onclick = e => { e.preventDefault(); setupRestore(); };
  $("#build").onclick = async () => {
    $("#build").disabled = true; $("#berr").textContent = "";
    const r = await api("/api/settings", { method: "POST", body: collect(root) });
    if (!r.ok) { $("#berr").textContent = r.message; $("#build").disabled = false; return; }
    sessionStorage.removeItem("setup");
    openJob(r.id, "Building your stack", st => {
      $("#build").disabled = false;
      if (st === "ok") {
        $("#jobstate").innerHTML = `<span class="state-ok">Done. Close this and sign in with the login you just chose.</span>`;
        $("#jobclose").onclick = () => { $("#jobdlg").close(); boot(); };
      }
    });
  };
  show();
}

// First-run setup on a new machine: everything back from a backup on Google Drive (lib/drive.sh)
// instead of the questions. The backup brings ninjarr.env, so the login is the one it had.
async function setupRestore() {
  const d = await api("/api/drive/setup").catch(() => ({}));
  const files = d.files || [];
  document.title = "Restore from Google Drive · Dojo";
  const body = d.auth ? `<h2>Connect Google Drive</h2>${driveSignin(d.auth)}`
    : !d.connected ? `<h2>Connect Google Drive</h2>
        <p class="lead-s">Sign in with the Google account your old machine copied its backups to. ninjarr only sees the files it put there.</p>
        <button type="button" class="btn primary" id="driveconnect">Connect</button><p></p>`
    : !files.length ? `<h2>No backups found</h2>
        <p class="lead-s">This Google account has no ninjarr backups in its <b>ninjarr-backups</b> folder. Maybe they're on another account?</p>
        <button type="button" class="btn" id="driveconnect">Use another account</button><p></p>`
    : `<h2>Pick a backup</h2>
        <div class="panel"><ul class="list blist">${files.map((x, i) => `<li><label class="pick"><input type="radio" name="bk" value="${esc(x.name)}"${i ? "" : " checked"}>
          <span class="when">${esc(when(x.mtime))}</span>${i ? "" : `<span class="size">newest</span>`}</label></li>`).join("")}</ul></div>
        <label class="field" style="margin-top:16px"><span>Passphrase for the backups on Drive</span><input type="password" id="drivepw" autocomplete="off"></label>
        <p class="lead-s">Every app comes back as it was in that backup: settings, library, watch history, and the same login. This takes 5 to 15 minutes; the log shows here and in your terminal.</p>
        <p class="result fail" id="rerr"></p><button type="button" class="btn primary" id="restore">Restore my stack</button>
        <a href="#" id="driveagain2" class="muted small" style="margin-left:12px">Use another account</a><p></p>`;
  app.innerHTML = `<div class="setupwrap">${brand()}<h1>Restore from Google Drive</h1>
    <p class="lead">Your stack exactly as it was, from the encrypted copy your old machine kept on Google Drive.</p>
    <section class="section drive">${body}</section>
    <p class="small"><a href="#" id="tonew" class="muted">Set up from scratch instead</a></p></div>`;
  $("#tonew").onclick = e => { e.preventDefault(); setupWizard(); };
  driveWire(null, setupRestore);
  const again2 = $("#driveagain2");
  if (again2) again2.onclick = async e => { e.preventDefault(); await quietJob("drive-connect"); setupRestore(); };
  const go = $("#restore");
  if (go) go.onclick = async () => {
    const name = (document.querySelector("[name=bk]:checked") || {}).value, passphrase = $("#drivepw").value;
    $("#rerr").textContent = "";
    if (!passphrase && name.endsWith(".gpg")) { $("#rerr").textContent = "Type the passphrase first."; return; }
    go.disabled = true;
    const r = await api("/api/drive/restore", { method: "POST", body: { name, passphrase } }).catch(() => ({ ok: false }));
    if (!r.ok) { $("#rerr").textContent = r.message || "That didn't start."; go.disabled = false; return; }
    openJob(r.id, "Restoring your stack", st => {
      go.disabled = false;
      if (st === "ok") {
        $("#jobstate").innerHTML = `<span class="state-ok">Done. Close this and sign in with the login from your backup.</span>`;
        $("#jobclose").onclick = () => { $("#jobdlg").close(); boot(); };
      }
    });
  };
}

boot();
