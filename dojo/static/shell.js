// The frame around the pages: signing in, the menu, addresses, the title search, and the jobs with their log.
"use strict";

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
          <small>${[x.kind, x.have === false ? "not in the library yet" : "", x.last ? `last watched ${esc(whenIn(x.last).split(",")[0])}` : ""].filter(Boolean).join(" · ")}</small></span></a></li>`).join("")}</ul>`;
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
  return jobDone(d.id);
}
async function jobDone(id) {
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const j = await api(`/api/jobs/${id}`).catch(() => null);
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

document.addEventListener("DOMContentLoaded", boot);      // once every file is loaded
