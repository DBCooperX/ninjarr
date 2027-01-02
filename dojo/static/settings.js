// Settings: the form in folds, each with what it's set to on its line, a save bar once something changed, and the account.
"use strict";

// the sections in four groups, so each is easy to find
const SETTING_GROUPS = [["Where shows come from", ["usenet", "indexers", "language", "subtitles", "livetv", "damaged"]],
  ["Reaching it", ["remote", "sites"]], ["For the people who watch", ["reports", "notify"]], ["The server", ["backup", "updates", "tz"]]];
async function pageSettings() {
  await draw(`<div class="settings"><div></div>${skeleton([18, "24%"], 330, [18, "18%"], 110, [18, "24%"], 110)}</div>`, async () => {
    const [s] = await Promise.all([api("/api/settings"), loadCatalog()]);
    return s.ok === false ? null : { html: settingsPage(s), bind: bindSettings };
  });
}
function settingsPage(s) {
  const form = settingsForm(s);
  const section = k => `<details class="fold" id="sec-${k}">${foldHead(form[k].icon, form[k].title, `<span data-sum="${k}"></span>`)}<div class="fold-body">${leadOf(form[k])}${form[k].body}</div></details>`;
  const group = (title, body) => `<h2 class="sgroup">${title}</h2><div class="foldlist panel">${body}</div>`;
  const links = keys => keys.map(k => `<a href="#settings/${k}" data-go="${k}">${k === "account" ? "Account" : form[k].title}</a>`).join("");
  return `<div class="settings">
    <nav class="snav" aria-label="Settings sections">${SETTING_GROUPS.map(([title, keys]) => `<span>${title}</span>${links(keys)}`).join("")}<span>You</span>${links(["account"])}</nav>
    <div><form id="sf" autocomplete="off">${SETTING_GROUPS.map(([title, keys]) => group(title, keys.map(section).join(""))).join("")}</form>${group("You", accountSection(s))}</div></div>
    <div class="savebar" id="savebar"><div><p id="smsg" role="status"></p><button class="btn quiet" id="discard">Discard</button><button class="btn primary" id="save">Save and apply</button></div></div>`;
}
function accountSection(s) {
  const behind = s.login_behind || [], names = esc(andList(behind)), user = esc(s.admin_user);
  return `<details class="fold" id="sec-account">${foldHead("user", "Account", `Signed in as ${user}${behind.length ? ` · <span class="meh">${names} didn't take your new password</span>` : ""}`)}<div class="fold-body">
    <p class="lead-s">One login opens Dojo, Emby, Seerr, Sonarr, Radarr, Prowlarr, Bazarr${s.iptv ? ", AIOStreams and Dispatcharr" : " and AIOStreams"}. Change its password here and ninjarr sets it in all of them.</p>
    ${behind.length ? `<p class="lead-s"><b>${names}</b> still ${behind.length === 1 ? "has" : "have"} the password from before. <button type="button" class="btn small" data-job="wire">Try again</button></p>` : ""}
    <form id="pwform"><input type="text" autocomplete="username" value="${user}" hidden>
      ${field("Current password", `<input type="password" id="pwold" data-typed autocomplete="current-password" required>`)}
      <div class="row">${field("New password", `<input type="password" id="pwnew" data-typed autocomplete="new-password" minlength="12" placeholder="12+ characters, no comma" required>`)}
        ${field("New password again", `<input type="password" id="pwnew2" data-typed autocomplete="new-password" required>`)}</div>
      <p class="note">Your other devices have to sign in to Dojo again. Emby may ask for the new password too, wherever you're signed in as ${user}. The other people in Emby keep their passwords.</p>
      <div class="actions"><button class="btn primary">Change password</button><button type="button" class="btn quiet" id="logout2">Sign out</button></div>
    </form></div></details>`;
}
// what each section is set to, for its line
function summaries(c) {
  const none = `<span class="meh">None yet</span>`, hosts = (c.providers || []).filter(p => p.host.trim()), nameOf = p => (providerFor(p.host) || {}).name || p.host;
  const main = hosts.filter(p => !p.isBackup), backup = hosts.filter(p => p.isBackup), indexers = (c.indexers || []).filter(x => x.url || x.name);
  const usenet = [main.map(nameOf).join(", ") || "Backup only", main.length && `${main.reduce((n, p) => n + (+p.maxConnections || 0), 0)} connections`,
    main.length > 1 && (c.usenet_balanced ? "load-balanced" : "in order"), backup.length && `backup ${backup.map(nameOf).join(", ")}`].filter(Boolean).join(" · ");
  return {
    usenet: hosts.length ? esc(usenet) : none,
    indexers: indexers.length ? esc(indexers.map(x => x.name || x.url).join(", ")) : none,
    language: c.language === "none" ? "No preference, the best picture wins" : c.require_language ? `${esc(c.language)} only` : `${esc(c.language)} preferred${+c.wait_minutes ? ` · waits ${c.wait_minutes} min for it` : ""}`,
    subtitles: `Podnapisi, Gestdown${c.opensubtitles_user ? ", OpenSubtitles.com" : ""}${c.text_subtitles ? " · text before burned-in" : ""}`,
    livetv: c.iptv ? `On · ${{ xtream: "Xtream Codes", m3u: "M3U playlist" }[c.iptv_type] || "managed in Dispatcharr"}` : "Off",
    damaged: c.auto_replace ? "Replaced automatically · at most 10 a day" : "Each one waits for you",
    remote: c.domain ? esc(c.domain) : "Home network only",
    sites: esc((c.sites || []).map(x => x.host.trim()).filter(Boolean).join(", ")) || "None",
    reports: c.reports ? `On · port 1338${c.domain ? ` and help.${esc(c.domain)}` : ""}` : "Off",
    notify: [S.pushOn && "This device", c.discord_webhook && "Discord"].filter(Boolean).join(" · ") || "Off",
    backup: c.backup_schedule === "off" ? `<span class="meh">Off</span>` : `Nightly · keeps ${esc(c.backup_keep)}`,
    updates: c.auto_reboot ? "Automatic · restarts by itself at 04:45 when needed" : "Automatic · you restart when Home asks",
    tz: esc((c.tz || "").replace(/_/g, " ")),
  };
}

function bindSettings(el) {
  const root = $("#sf"), bar = $("#savebar"), same = (a, b) => JSON.stringify(a ?? "") === JSON.stringify(b ?? "");
  bindActions(el); bindForm(root);
  const saved = collect(root);
  const update = () => {
    const now = collect(root), says = summaries(now), n = Object.keys(now).filter(k => !same(now[k], saved[k])).length;
    root.querySelectorAll("[data-sum]").forEach(x => { x.innerHTML = says[x.dataset.sum]; });
    el.querySelectorAll("[data-go]").forEach(a => a.classList.toggle("warn", /class="meh"/.test(says[a.dataset.go] || "")));
    S.dirty = n > 0; bar.classList.toggle("show", S.dirty);
    if (n) $("#smsg").innerHTML = `${plural(n, "unsaved change")}<small>Applied at once, or in about a minute when apps have to be set up again.</small>`;
  };
  root.addEventListener("input", update); root.addEventListener("change", update); update();
  bindPush($("#pushbox", root), update);
  $("#logout2").onclick = () => $("#logout").click();
  $("#pwform").onsubmit = changePassword;
  el.querySelectorAll("[data-go]").forEach(a => a.onclick = e => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); openSetting(a.dataset.go); });
  if (S.openSection) { openSetting(S.openSection); S.openSection = null; }
  $("#discard").onclick = () => { S.dirty = false; pageSettings(); };
  $("#save").onclick = async () => {
    const b = $("#save");
    b.disabled = true;
    const r = await api("/api/settings", { method: "POST", body: collect(root) }).catch(() => ({ ok: false }));
    b.disabled = false;
    if (!r.ok) { toast(r.message || "Couldn't save.", "fail"); return; }
    S.dirty = false; bar.classList.remove("show");
    if (r.job !== "settings") { openJob(r.id, "Applying settings"); return; }
    // nothing for the apps to do: no log to watch
    if (await jobDone(r.id)) toast("Saved.");
    else toast("Saved, but the server hasn't taken it over yet. Press Re-apply under Server → Tools.", "fail");
    if (!S.dirty && S.redraw) S.redraw();
  };
}
async function changePassword(e) {
  e.preventDefault();
  const pw = $("#pwnew").value, no = passwordProblem(pw) || (pw !== $("#pwnew2").value && "The two new passwords aren't the same.");
  if (no) { toast(no, "fail"); return; }
  const r = await api("/api/password", { method: "POST", body: { current: $("#pwold").value, new: pw } }).catch(() => ({ ok: false }));
  if (!r.ok) { toast(r.message || "Couldn't reach Dojo. Try again in a moment.", "fail"); return; }
  e.target.reset();
  openJob(r.id, "Setting your new password in every app"); watchJobs();
}

// ───────────────────────── the list of sections: opens one, and marks the one that's being read
function openSetting(key) {
  const sec = $(`#sec-${key}`); if (!sec) return;
  sec.open = true; S.marked = Date.now() + 900;       // the page scrolls there now; don't mark what it passes
  markSetting(key);
  sec.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}
function markSetting(key) {
  const nav = $(".snav"); if (!nav) return;
  nav.querySelectorAll("a").forEach(a => {
    const on = a.dataset.go === key;
    if (on === a.hasAttribute("aria-current")) return;
    if (!on) { a.removeAttribute("aria-current"); return; }
    a.setAttribute("aria-current", "true");
    nav.scrollTo({ left: a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2, behavior: "smooth" });      // a phone's row of pills follows along
  });
}
document.addEventListener("scroll", () => {
  if (S.page !== "settings" || Date.now() < (S.marked || 0)) return;
  const read = [...document.querySelectorAll(".settings .fold")].filter(x => x.getBoundingClientRect().top < 190);
  markSetting(read.length ? read[read.length - 1].id.slice(4) : "");
}, { passive: true });
