// The Report a problem page: sign in with the Emby login, pick what was watched, say what went wrong, see what came of it.
"use strict";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const icon = name => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// signed in, the preferred language, the title and problem picked, the report just sent, what to replace, the report shown and its timer
const S = { in: false, lang: "", item: null, kind: null, sent: null, scope: "episode", last: null, poll: null };

async function api(path, body) {
  const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-Report": "1" }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  const js = await r.json().catch(() => ({ ok: false, message: "Something went wrong. Try again." }));
  if (r.status === 401 && path !== "/api/login") { show("login"); throw new Error(js.message); }
  if (!r.ok || js.ok === false) throw new Error(js.message || "Something went wrong. Try again.");
  return js;
}

function show(id) {
  for (const s of ["login", "pick", "ask", "result"]) $("#" + s).classList.toggle("hidden", s !== id);
  if (id !== "result" && S.poll) { clearTimeout(S.poll); S.poll = null; }
  window.scrollTo(0, 0);
}

// Every step has its own address, so the phone's Back goes one step back instead of leaving the page:
// (nothing) the list · series/<id> its episodes · ask/<id> what went wrong · report/<id> what came of it
function to(at, how = "push") {
  const n = (history.state && history.state.n) || 0;
  if (how === "push") history.pushState({ n: n + 1 }, "", at ? `#${at}` : location.pathname);
  else history.replaceState({ n }, "", at ? `#${at}` : location.pathname);
  open_(at);
}
function open_(at) {
  const [what, id] = at.split("/"), x = what === "ask" && (ITEMS[id] || (S.item && S.item.id === id && S.item));
  if (what === "report" && id) return follow(id);
  if (x) return openItem(x);
  show("pick"); loadMine();
  if (what === "series" && id) openSeries(id); else search();
}
const back = () => history.state && history.state.n ? history.back() : to("", "replace");
window.addEventListener("popstate", () => { if (S.in) open_(location.hash.slice(1)); });

function ago(at) {
  const d = new Date(at), now = new Date(), min = (now - d) / 60000;
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (min < 2) return "just now";
  if (min < 60) return `${plural(Math.floor(min), "minute", "minutes")} ago`;
  if (d.toDateString() === now.toDateString()) return `today at ${t}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `yesterday at ${t}`;
  return d.toLocaleDateString([], { day: "numeric", month: "short" }) + ` at ${t}`;
}

const artUrl = art => `/api/art/${esc(art)}`;
const poster = art => `<span class="poster">${art ? `<img src="${artUrl(art)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span>`;
const titleHead = (art, title, sub) => `<div class="head" ${art ? `style="--art:url('${artUrl(art)}')"` : ""}>${poster(art)}<div><h2>${esc(title)}</h2><p>${esc(sub)}</p></div></div>`;
const note = html => `<div class="empty">${html}</div>`;

function itemRow(x) {
  const meta = [x.played && `Watched ${ago(x.played)}`, x.stopped_min != null && `stopped at minute ${x.stopped_min}`,
    x.finished && "watched to the end"].filter(Boolean).join(" · ");
  return `<button class="row" data-item="${esc(x.id)}" data-type="${esc(x.type)}">${poster(x.art)}
    <span><b>${esc(x.title)}</b><small>${esc(x.sub)}</small>${meta ? `<i>${esc(meta)}</i>` : ""}</span>${icon("go")}</button>`;
}

let ITEMS = {};
function renderItems(list, empty) {
  ITEMS = Object.fromEntries(list.map(x => [x.id, x]));
  $("#items").innerHTML = list.length ? list.map(itemRow).join("") : note(empty);
}

// a report in the list: what came of it, in two or three words, and how good that is
const STATUS = {
  queued: ["Being checked", "meh"], checking: ["Being checked", "meh"], waiting: ["Waiting for the admin", "meh"], replacing: ["Being replaced", "meh"],
  no_language: ["No copy with the language yet"], replaced: ["Replaced", "good"], manual: ["Admin told", "meh"], dismissed: ["Kept"], gone: ["Already replaced", "good"], failed: ["Try again", "bad"],
};
const VERDICT = { damaged: ["Damaged", "bad"], fine: ["File is fine", "good"], language_missing: ["Language missing", "bad"], language_none: ["No copy with the language yet"],
  language_ok: ["Language is there", "good"], unknown: ["Couldn't check"] };
function tag(r) {
  const [text, tone = ""] = (r.status === "done" ? VERDICT[r.verdict] || ["Checked"] : STATUS[r.status]) || [""];
  return text && `<span class="pill ${tone}">${text}</span>`;
}
const KIND = { stops: "Stops or hangs", language: "Wrong language", wrong: "Wrong movie or episode" };

async function loadMine() {
  try {
    const d = await api("/api/reports");
    const open = d.reports.filter(r => Date.now() / 1000 - r.at < 7 * 86400);
    $("#mine").innerHTML = open.length ? `<h2>Your reports</h2><div class="list panel">${open.slice(0, 5).map(r => `<button class="row" data-report="${esc(r.id)}">
      <span><b>${esc(r.title || "…")}</b><i>${KIND[r.kind] || ""} · ${esc(ago(r.at * 1000))}</i></span>${tag(r)}</button>`).join("")}</div>` : "";
  } catch (e) { $("#mine").innerHTML = ""; }
}

function openItem(x) {
  S.item = x; S.kind = null;
  $("#askhead").innerHTML = titleHead(x.art, x.title, x.sub);
  const kinds = [["stops", "It stops, hangs or jumps", "It keeps loading, freezes, or skips to the end."]];
  if (S.lang) kinds.push(["language", "Wrong language", `There's no ${S.lang} audio.`]);
  kinds.push(["wrong", "Wrong movie or episode", "Something else plays than what the title says."]);
  $("#kinds").innerHTML = kinds.map(([k, b, s]) => `<button type="button" class="kind" data-kind="${k}" aria-pressed="false">${icon(k)}<span><b>${b}</b><small>${s}</small></span></button>`).join("");
  $("#note").value = ""; $("#aerr").textContent = ""; $("#send").disabled = true;
  show("ask");
}

async function openSeries(id) {
  const mine = ++asked;
  $("#items").innerHTML = note(`<span class="spin"></span>Loading episodes…`);
  try {
    const d = await api(`/api/series/${encodeURIComponent(id)}`);
    if (mine !== asked) return;
    renderItems(d.items, "No episodes here.");
    $("#items").insertAdjacentHTML("afterbegin", `<button type="button" class="back inlist" data-back>${icon("back")}Other titles</button>`);
  } catch (e) { if (mine === asked) $("#items").innerHTML = note(esc(e.message)); }
}

// what the host found, in words
function says(f, lang) {
  const d = f.detail, min = d && d !== "0" ? ` around minute ${d}` : "";
  return {
    log_zeros: `While it played, the server hit a damaged part of this copy${min}.`,
    full_read_running: "Now reading the whole file once, from start to end. This takes a few minutes: you can close this page and look again later.",
    full_read_ok: "The whole file was read from start to end, and the video holds together.",
    full_read_failed: "The whole file couldn't be read to the end just now, so it isn't certain yet.",
    full_read_broken: "Reading the whole file found places where the video breaks: this copy is damaged.",
    log_breaks: `While it played, the video kept breaking at the same spot${min}: this copy is damaged there.`,
    zeros_at_stop: `Part of the video is missing${min}, where you stopped.`,
    ends_at_stop: `The video breaks off${min}, where you stopped.`,
    fine_at_stop: `The video is complete${min}, where you stopped.`,
    ffmpeg_ended: "Emby noticed the video ending too early.",
    converted: "Emby had to convert this video while it played, because the device couldn't play it as it is. That needs a steady, fast connection and can cause pauses.",
    cant_read: "The file couldn't be read just now, so the check isn't complete.",
    not_stream: "This file isn't streamed, so these checks don't apply to it.",
    not_library: "This title isn't in the library.",
    no_item: "This title isn't in the library any more.",
    no_position: "Emby has no stopping point for you, so only the start, middle and end were checked.",
    audio_missing: `There's no ${lang} audio in this copy.${d ? ` Its audio: ${d}.` : ""}`,
    audio_not_default: `There is ${lang} audio, but another language plays first.${d ? ` Its audio: ${d}.` : ""}`,
    audio_present: `This copy has ${lang} audio, and it plays first.${d ? ` Its audio: ${d}.` : ""}`,
    length_off: (() => { const [a, b] = String(d).split("/"); return `This file runs ${a} minutes, but it should run about ${b}. That fits a wrong file.`; })(),
    length_ok: (() => { const [a] = String(d).split("/"); return `This file's length (${a} minutes) is about right.`; })(),
    no_language_set: "This server has no preferred language.",
    lang_release_found: `The server found ${d === "1" ? "a copy" : `${d} copies`} with ${lang} audio to replace it with.`,
    lang_release_none: `Right now there is no copy with ${lang} audio anywhere, so replacing it wouldn't help.`,
  }[f.code] || "";
}

// the report's state, or what the check found: [how good that is, the headline, what it means]
function outcome(r, lang) {
  const many = r.scope === "season" || r.scope === "series";
  const removed = r.replaced_n === 1 ? "1 episode was removed and is being" : `${r.replaced_n} episodes were removed and are being`;
  return ({
    queued: ["busy", "Looking into it…", "The server reads the file and its logs. This takes up to a minute; you can leave this page and come back."],
    checking: ["busy", "Looking into it…", "The server reads the file and its logs. This takes up to a minute; you can leave this page and come back."],
    replacing: ["busy", "Replacing it…", "This can take a few minutes: you can leave this page and come back."],
    replaced: ["good", `A new copy ${r.scope === "season" ? `of season ${r.season} ` : r.scope === "series" ? "of the whole series " : ""}is on its way`,
      (many ? `${removed} fetched again from another release.${r.manual_n ? ` The admin has to pick ${r.manual_n} more by hand; they were told.` : ""}` : "The old copy was removed and another one is being fetched.")
        + " New copies usually show up in Emby within the hour, under the same titles."],
    manual: ["meh", "The admin will replace it", "The server couldn't replace this on its own, so the admin was told."],
    gone: ["good", "Already replaced", "This file was replaced in the meantime. Try playing it again."],
    dismissed: ["", "The admin kept this copy", "They checked it and found it's the right one."],
    no_language: ["", `No copy with ${lang} audio yet`, `Nothing was replaced: there is no copy with ${lang} audio ${many ? `for this ${r.scope} ` : ""}to take its place yet. The server takes one on its own as soon as it shows up.`],
    failed: ["bad", "Replacing didn't work", "The server couldn't reach the app that fetches copies. Try again in a few minutes."],
    waiting: ["meh", "Sent to the admin", "Whether it's the right movie or episode takes a person to tell. The admin was told and replaces it if it's wrong."],
  }[r.status] || {
    damaged: ["bad", "This copy is damaged", "It isn't your device or your connection. Replace it and the server fetches another copy."],
    fine: ["good", "The file looks fine", "The problem is more likely on the way to you: the device, the app or the connection. Try playing it again, if you can on another device. If it stops again at the same spot, report it again."],
    language_missing: ["bad", `There's no ${lang} audio`, "Replace it and the server looks for a copy with it."],
    language_none: ["", `There's no ${lang} audio, and no copy with it yet`, "The server takes a copy with it on its own as soon as one shows up. You can look again later."],
    language_ok: ["good", `The ${lang} audio is there`, "While it plays, open the player's audio menu (often a speech bubble or ⋯) and pick it."],
    unknown: ["", "Couldn't check it right now", "Try again in a few minutes."],
  }[r.verdict] || ["", "Checked", ""]);
}

// what can be done about it from here
function nextStep(r) {
  const again = label => `<div class="actions"><button type="button" class="btn big" data-again="1">${label}</button></div>`;
  if (r.status === "failed") return replaceBox(r, "Try again", "primary");
  if (r.status === "no_language") return again("Look again");
  if (r.status === "waiting") return replaceBox(r, "Replace it now", "", "Don't want to wait for the admin? You can have it replaced right away.");
  if (STATUS[r.status]) return "";
  if (r.replaceable) return replaceBox(r, "Replace it", "primary");
  if (r.verdict === "language_none") return again("Look again");
  return (r.verdict === "unknown" ? again("Check again") : "")
    + replaceBox(r, "Replace anyway", "", "Sure it's broken? The check can't catch everything. Replace it anyway and the server fetches another copy.");
}

const TONE = { busy: `<span class="spin"></span>`, good: icon("check"), bad: icon("alert"), meh: icon("clock"), "": icon("info") };
function renderResult(r) {
  const x = ITEMS[r.item] || (S.item && S.item.id === r.item && S.item) || {}, title = r.title || x.title, found = r.findings || [], lang = (found.find(f => f.code === "wanted") || {}).detail || S.lang;
  const [tone, headline, text] = outcome(r, lang);
  const facts = ["queued", "checking"].includes(r.status) ? [] : found.filter(f => !(r.status === "no_language" && f.code === "lang_release_found")).map(f => says(f, lang)).filter(Boolean);
  return `${title ? titleHead(x.art, title, [KIND[r.kind], r.note && `“${r.note}”`].filter(Boolean).join(" · ")) : ""}
    <div class="verdict ${tone}"><span class="orb" aria-hidden="true">${TONE[tone]}</span><h3>${esc(headline)}</h3><p>${esc(text)}</p>${facts.length ? `<ul>${facts.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}</div>
    ${nextStep(r)}<p class="err" id="rerr" role="alert"></p>`;
}

// the Replace button, and for an episode: only it, its season, or the whole series
function replaceBox(r, label, cls, lead) {
  const ep = r.type === "Episode";
  if (!ep) S.scope = "episode";
  const options = [["episode", "Only this episode"], ["season", r.season != null ? `All of season ${r.season}` : "The whole season"], ["series", "The whole series"]];
  return `${lead ? `<p class="more">${esc(lead)}</p>` : ""}${ep ? `<fieldset><legend>What should be replaced?</legend>
      <div class="scopes">${options.map(([k, t]) => `<button type="button" class="btn quiet" data-scope="${k}" aria-pressed="${S.scope === k}">${t}</button>`).join("")}</div>
      <p class="small muted" id="scopehint">${scopeHint(S.scope)}</p></fieldset>` : ""}
    <div class="actions"><button type="button" class="btn big ${cls}" data-replace="${esc(r.id)}">${esc(label)}</button></div>`;
}
const scopeHint = k => ({ episode: "Only the episode you reported gets a new copy.",
  season: "Pick this when other episodes of the season have the same problem: every episode of the season gets a new copy, usually from one new season pack.",
  series: "Every episode of every season gets a new copy. Until they arrive, the series can't be played." }[k]);

// S.pressed: the Replace press the page waits on. The host takes the request a moment before it
// writes "replacing", and the report must not show its Replace button again in that moment.
async function follow(id, tries = 0) {
  show("result");
  if (S.poll) { clearTimeout(S.poll); S.poll = null; }
  if (!tries && !(S.pressed && S.pressed.id === id)) { S.scope = "episode"; S.pressed = null; }
  let r;
  try { r = (await api(`/api/report/${id}`)).report; }
  catch (e) { $("#res").innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  if (!r.item && S.sent && S.sent.id === id) r = { ...S.sent, ...r };      // the server hasn't picked it up yet, so it doesn't say what it's about
  const p = S.pressed && S.pressed.id === id ? S.pressed : null;
  if (p && ["done", "waiting", "failed"].includes(r.status) && (r.replacing_at || null) === p.before && Date.now() - p.at < 60000) r = { ...r, status: "replacing" };
  else if (p && r.status !== "replacing") S.pressed = null;
  S.last = r;
  $("#res").innerHTML = renderResult(r);
  if (["queued", "checking", "replacing"].includes(r.status) && tries < 120) S.poll = setTimeout(() => follow(id, tries + 1), tries < 20 ? 2000 : 5000);
  else loadMine();
}

document.addEventListener("click", async e => {
  const t = e.target.closest("button");
  if (!t) return;
  if ("back" in t.dataset) { back(); return; }
  if (t.dataset.item) {
    const x = ITEMS[t.dataset.item];
    to(`${x.type === "Series" ? "series" : "ask"}/${x.id}`);
    return;
  }
  if (t.dataset.kind) {
    S.kind = t.dataset.kind;
    for (const b of document.querySelectorAll(".kind")) b.setAttribute("aria-pressed", String(b === t));
    $("#send").disabled = false;
    return;
  }
  if (t.dataset.report) { to(`report/${t.dataset.report}`); return; }
  if (t.dataset.scope) {
    S.scope = t.dataset.scope;
    for (const b of document.querySelectorAll("[data-scope]")) b.setAttribute("aria-pressed", String(b === t));
    $("#scopehint").textContent = scopeHint(S.scope);
    return;
  }
  if (t.dataset.replace) {
    t.disabled = true;
    const id = t.dataset.replace, before = S.last && S.last.id === id ? (S.last.replacing_at || null) : null;
    try { await api(`/api/report/${id}/replace`, { scope: S.scope }); S.pressed = { id, before, at: Date.now() }; follow(id); }
    catch (err) { $("#rerr").textContent = err.message; t.disabled = false; }
    return;
  }
  if (t.dataset.again && S.last) {
    try { await send(S.last.item, S.last.kind, S.last.note || ""); }
    catch (err) { $("#rerr").textContent = err.message; }
  }
});

async function send(item, kind, note) {
  const { id } = await api("/api/report", { item, kind, note });
  S.sent = { id, item, kind, note };
  to(`report/${id}`, "replace");
}
$("#send").addEventListener("click", async () => {
  $("#send").disabled = true; $("#aerr").textContent = "";
  try { await send(S.item.id, S.kind, $("#note").value.trim()); }
  catch (e) { $("#aerr").textContent = e.message; $("#send").disabled = false; }
});

// the list shows the newest question's answer, however late an older one comes in
let qt, asked = 0;
async function search() {
  const q = $("#q").value.trim(), mine = ++asked;
  const fill = (items, empty) => { if (mine === asked) renderItems(items, empty); };
  try {
    if (q.length < 2) fill((await api("/api/recent")).items, "Nothing played yet. Search for the title above.");
    else fill((await api(`/api/search?q=${encodeURIComponent(q)}`)).items, "Nothing found.");
  } catch (e) { if (mine === asked) $("#items").innerHTML = note(esc(e.message)); }
}
$("#q").addEventListener("input", () => {
  clearTimeout(qt);
  qt = setTimeout(() => { if (location.hash) history.replaceState(history.state, "", location.pathname); search(); }, 300);
});

$("#lf").addEventListener("submit", async e => {
  e.preventDefault(); $("#lerr").textContent = "";
  try { await api("/api/login", { user: $("#u").value, password: $("#p").value }); start(); }
  catch (err) { $("#lerr").textContent = err.message; }
});

$("#out").addEventListener("click", async () => { await api("/api/logout", {}).catch(() => {}); $("#who").textContent = ""; $("#out").hidden = true; S.in = false; history.replaceState(null, "", location.pathname); show("login"); });

async function start() {
  const me = await api("/api/me").catch(() => ({}));
  S.lang = me.language || "";
  if (!me.signed_in) { show("login"); return; }
  $("#who").textContent = me.name || ""; $("#out").hidden = false;
  S.in = true; open_(location.hash.slice(1));
}
start();
