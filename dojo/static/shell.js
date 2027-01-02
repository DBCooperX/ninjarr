// The frame around the pages: signing in, the menu, addresses and the title search.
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
// the card before you're in: a title, FIELDS, one button. WRONG is what it says when the answer isn't right
function signIn({ title, lead, fields, button, wrong, body }) {
  document.title = `${title} · Dojo`; S.todo = null;
  app.innerHTML = gate(`<h1>${title}</h1><p class="lead">${lead}</p>
    <form id="f" class="panel">${fields}<button class="btn primary big">${button}</button><p class="result fail" id="r" role="alert"></p></form>`);
  $("#f input").focus();
  $("#f").onsubmit = async e => {
    e.preventDefault();
    const b = $("#f .btn"), says = $("#r");
    b.disabled = true; says.textContent = "";
    const d = await api("/api/login", { method: "POST", body: body() }).catch(() => ({ message: "Dojo isn't answering. Try again in a moment." }));
    if (d.ok) { boot(); return; }
    b.disabled = false;
    says.textContent = d.message && /many|answering/.test(d.message) ? d.message : wrong;
    $("#f input:last-of-type").select();
  };
}
const showCode = () => signIn({ title: "Set up ninjarr", lead: "Type the six-digit code shown in your terminal.", button: "Continue",
  fields: `<label class="field"><span>Setup code</span><input type="text" inputmode="numeric" autocomplete="one-time-code" id="code" maxlength="6" required></label>`,
  wrong: "That code doesn't match. It's in the terminal, next to “code”.", body: () => ({ code: $("#code").value }) });
const showLogin = () => signIn({ title: "Sign in", lead: "Same login as Emby, Sonarr and the rest.", button: "Sign in",
  fields: `<label class="field"><span>Username</span><input type="text" id="u" autocomplete="username" autocapitalize="none" required></label>
    <label class="field"><span>Password</span><input type="password" id="p" autocomplete="current-password" required></label>`,
  wrong: "Username or password doesn't match.", body: () => ({ user: $("#u").value, password: $("#p").value }) });

// ───────────────────────── main shell
// five pages, each answering one question: does anything need me · are my files healthy · who
// watched what · is the machine fine · how is it set up
const PAGES = [["home", "Home"], ["library", "Library"], ["watching", "Watching"], ["server", "Server"], ["settings", "Settings"]];
function shell() {
  app.innerHTML = `<div class="shell">
  <nav class="rail" aria-label="Dojo">
    <a class="logo" href="#home" title="Dojo ${esc(S.session.version)}"><img src="/static/mark.png" alt="ninjarr"><small>v${esc(S.session.version)}</small></a>
    ${PAGES.map(([id, name]) => `<a href="#${id}" data-p="${id}">${icon(id)}<span class="badge" data-badge="${id}" hidden></span><span class="lbl">${name}</span></a>`).join("")}
    <button id="logout">${icon("out")}<span class="lbl">Sign out</span></button>
  </nav>
  <div class="content">
    <header class="topbar"><h1 id="ptitle" tabindex="-1"></h1><span class="fresh" id="fresh"></span>
      <button class="jobpill" id="jobpill" hidden><span class="spin"></span><span id="jobpilltext">Working</span></button><div id="pact"></div>
      <button class="findbtn" id="find" aria-label="Find a title" title="Find a title (press /)">${icon("find")}<span>Find a title</span><kbd>/</kbd></button></header>
    <main id="page"></main>
  </div></div>`;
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
  // settings/<section> opens there; watching/playback (a notification's address) with that part unfolded
  if (r.section === "playback") setPref("fold.watch.playback", "open"); else S.openSection = r.section || null;
  titled(r.name);
  app.querySelectorAll(".rail [data-p]").forEach(b => b.dataset.p === r.page ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  $("#pact").innerHTML = ""; S.updated = null; fresh(); window.scrollTo(0, 0);
  S.y = how === "pop" && history.state ? history.state.y ?? null : null;
  $("#page").dataset.page = r.page;          // lets forms keep a reading width on wide screens
  if (how !== "replace") $("#ptitle").focus({ preventScroll: true });      // a screen reader says where it is now; Tab goes on from the top
  ({ home: pageHome, library: pageLibrary, watching: pageWatching, settings: pageSettings, server: pageServer })[r.page]();
}
// the page's name at the top and on the browser's tab, there with how many things need you
function titled(name) {
  $("#ptitle").textContent = name;
  const n = S.todo ? S.todo.list.length : 0;
  document.title = `${n ? `(${n}) ` : ""}${name} · Dojo`;
}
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
  return `<p class="wback"><a href="#${esc(from || "watching")}" class="wlink" ${from ? "data-back" : ""}>${icon("back")}${esc(route(from || "watching").name)}</a></p>`;
}
window.addEventListener("beforeunload", e => { if (S.dirty) { e.preventDefault(); e.returnValue = ""; } });

// ───────────────────────── find a title: everything Sonarr and Radarr know and everything ever watched, to its page
function findTitle() {
  const d = $("#finddlg"), q = $("#findq"), list = $("#findlist");
  let t, asked = 0;
  const say = text => { list.innerHTML = `<p class="note">${text}</p>`; };
  const show = async () => {
    const n = ++asked, text = q.value.trim();
    if (!text) { say("Opens its story: who asked for it, which release was picked, who watched it, what went wrong."); return; }
    const r = await api(`/api/find?${new URLSearchParams({ q: text })}`).catch(() => null);
    if (n !== asked) return;
    if (!r || !r.ok) { say("Couldn't search just now. Try again in a moment."); return; }
    if (!r.titles.length) { say("Nothing found. Sonarr and Radarr don't know a title like that, and nobody watched one."); return; }
    const about = x => [x.kind, x.have === false ? "not in the library yet" : "", x.last ? `last watched ${esc(whenIn(x.last).split(",")[0])}` : ""].filter(Boolean).join(" · ");
    list.innerHTML = `<ul>${r.titles.map(x => `<li><a href="#${esc(atTitle(x.grp, x.via))}">${poster(x.art, "poster tiny", x.title)}<span><b>${esc(x.title)}</b>${x.year ? ` <span class="muted">${x.year}</span>` : ""}
          <small>${about(x)}</small></span>${icon("go")}</a></li>`).join("")}</ul>`;
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(show, 160); };
  // ↓ and ↑ walk through the results, Enter in the box opens the first one, Esc closes (by itself it would only empty the box)
  d.onkeydown = e => {
    const all = [q, ...list.querySelectorAll("a")], at = all.indexOf(document.activeElement);
    const to = e.key === "ArrowDown" ? all[at + 1] : e.key === "ArrowUp" ? all[at - 1] : null;
    if (to) { e.preventDefault(); to.focus(); }
    if (e.key === "Enter" && at === 0 && all[1]) { e.preventDefault(); all[1].click(); }
    if (e.key === "Escape") { e.preventDefault(); d.close(); }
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

document.addEventListener("DOMContentLoaded", boot);      // once every file is loaded
