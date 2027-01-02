// The settings form: what Settings folds and setup asks step by step, the same fields in both.
"use strict";

// pick lists: usenet providers (usenet.rexum.space, as used by AIOStreams) and Prowlarr's indexers
const CAT = { providers: [], indexers: [] };
async function loadCatalog() { if (!CAT.providers.length) Object.assign(CAT, await api("/api/catalog").catch(() => ({}))); }
const hostRoot = h => (h || "").toLowerCase().split(".").slice(-2).join(".");
const providerFor = host => host ? CAT.providers.find(x => x.host === host.toLowerCase()) || CAT.providers.find(x => hostRoot(x.host) === hostRoot(host)) : null;
const groupBy = (list, key) => list.reduce((groups, x) => { (groups[key(x)] ||= []).push(x); return groups; }, {});

// ───────────────────────── fields
const SAVED = "Saved · type to change";
const field = (label, input, attrs = "", cls = "") => `<label class="field ${cls}" ${attrs}><span>${label}</span>${input}</label>`;
const input = (type, name, value = "", attrs = "") => `<input type="${type}" name="${name}" value="${esc(value)}" ${attrs}>`;
const secret = (name, saved) => `<input type="password" name="${name}" placeholder="${saved ? SAVED : ""}" autocomplete="new-password">`;
const options = (list, now) => list.map(([value, name]) => `<option value="${esc(value)}" ${value === now ? "selected" : ""}>${esc(name)}</option>`).join("");
// a switch, with what it does (or what off means) under it
const check = (name, on, label, note = "", attrs = "") => `<label class="check" ${attrs}><input type="checkbox" name="${name}" ${on ? "checked" : ""}><span>${label}${note ? `<small>${note}</small>` : ""}</span></label>`;
const tester = (what, label) => `<div class="test"><button type="button" class="btn" data-test="${what}">${label}</button><p class="result" role="status"></p></div>`;

// ───────────────────────── the entries of a list: usenet providers, indexers, other web apps.
// Each folds to one line (name, server, connections); new ones start open.
const LISTS = {
  provider: { box: "#providers", entry: providerEntry }, indexer: { box: "#indexers", entry: indexerEntry }, site: { box: "#sites", entry: siteEntry },
};
const entry = (kind, open, body) => `<details class="entry" data-${kind} ${open ? "open" : ""}><summary><div><h3 data-ename></h3><p data-esum></p></div>
    <button type="button" class="round danger" data-remove aria-label="Remove" title="Remove">${icon("trash")}</button>${icon("chev", "chev")}</summary><div class="entry-body">${body}</div></details>`;
const adder = (kind, label) => `<button type="button" class="btn" data-add="${kind}">${label}</button>`;
function providerEntry(p = {}, open = true) {
  const now = providerFor(p.host), groups = groupBy(CAT.providers.map((x, n) => [x, n]), ([x]) => x.backbone || "Other");
  return entry("provider", open, `
    ${field("Provider", `<select data-pick="provider"><option value="">Choose your provider…</option>
      ${Object.keys(groups).sort().map(g => `<optgroup label="${esc(g)} backbone">${groups[g].map(([x, n]) => `<option value="${n}" ${now === x ? "selected" : ""}>${esc(x.name)}${x.block ? " (block account)" : ""}</option>`).join("")}</optgroup>`).join("")}
      <option value="other" ${p.host && !now ? "selected" : ""}>Another server, typed in</option></select><small class="pickinfo">${now ? providerInfo(now) : ""}</small>`)}
    <div class="row wide-first">${field("Server", input("text", "host", p.host, `placeholder="news.provider.example" required`))}${field("Port", input("number", "port", p.port || 563))}${field("Connections", input("number", "maxConnections", p.maxConnections || 20))}</div>
    <div class="row">${field("Username", input("text", "username", p.username, `autocomplete="off"`))}${field("Password", secret("password", p.has_password))}</div>
    ${check("tls", p.tls !== false, "Encrypted connection (SSL/TLS)")}
    ${check("isBackup", p.isBackup, "Backup only", "Only asked for pieces the others are missing.")}
    ${tester("usenet", "Test login")}`);
}
const providerInfo = x => `Runs on the ${esc(x.backbone || "unknown")} backbone (the network behind it)${x.block ? " · pay per GB, good as a backup" : ""} · set Connections to the number your plan allows`;
function indexerEntry(x = {}, open = true) {
  const now = CAT.indexers.find(c => c.name === x.preset || (x.url && c.url === x.url));
  return entry("indexer", open, `
    ${field("Indexer", `<select data-pick="indexer"><option value="">Choose your indexer…</option>${CAT.indexers.map((c, n) => `<option value="${n}" ${now === c ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
      <option value="other" ${x.url && !now ? "selected" : ""}>Another Newznab indexer</option></select>`)}
    ${input("hidden", "preset", now ? now.name : "")}${input("hidden", "apiPath", (now && now.apiPath) || x.apiPath || "/api")}
    <div class="row">${field("Name", input("text", "name", x.name, `placeholder="My Indexer"`))}${field("URL", input("url", "url", x.url, `placeholder="https://indexer.example.com"`))}</div>
    ${field("API key", secret("apikey", x.has_key))}
    ${tester("indexer", "Test API key")}`);
}
function siteEntry(x = {}, open = true) {
  return entry("site", open, `
    <div class="row">${field("Web address", input("text", "host", x.host, `placeholder="wiki.example.org" autocomplete="off"`))}
      ${field("Where it runs", `${input("text", "target", x.target, `placeholder="192.168.1.50:8080" autocomplete="off"`)}<small>The machine's address on your network and the app's port. Put https:// in front if the app only answers over HTTPS.</small>`)}</div>
    ${check("home_only", x.home_only, "Home network only", "Visits from the internet are refused.")}
    ${tester("site", "Check")}`);
}
// a provider's role: backup, or main: together with the other main ones, or its place in the order
function roleOf(box) {
  const form = box.closest("form") || document;
  if ($("[name=isBackup]", box).checked) return pill("Backup only", "meh");
  const mains = [...form.querySelectorAll("[data-provider]")].filter(e => !$("[name=isBackup]", e).checked), together = $("[name=usenet_balanced]", form);
  const place = ["first", "second"][mains.indexOf(box)] || `${mains.indexOf(box) + 1}th`;
  return pill(mains.length < 2 ? "Main" : !together || together.checked ? "Main · together" : `Main · ${place}`, "good");
}
// the folded line of an entry, kept current while editing
function entryLine(box) {
  const v = n => $(`[name=${n}]`, box).value.trim(), say = (name, about) => { $("[data-ename]", box).innerHTML = name; $("[data-esum]", box).textContent = about || "Not filled in yet"; };
  if (box.matches("[data-provider]")) {
    const x = providerFor(v("host"));
    say(`${esc((x && x.name) || v("host") || "New provider")} ${roleOf(box)}`, v("host") && `${v("host")} · ${v("maxConnections") || "?"} connections`);
  } else if (box.matches("[data-site]")) {
    say(esc(v("host") || "New web app"), v("target") && `→ ${v("target")}${$("[name=home_only]", box).checked ? " · home network only" : ""}`);
  } else {
    let host = ""; try { host = new URL(v("url")).host; } catch (_) {}
    say(esc(v("name") || host || "New indexer"), host);
  }
}
// time zone as a list grouped by region, from the browser's own list of IANA zones
function tzField(current) {
  let here = "", zones = [];
  try { here = Intl.DateTimeFormat().resolvedOptions().timeZone; zones = Intl.supportedValuesOf("timeZone"); } catch (_) {}
  const now = current || here || "UTC", groups = groupBy([...new Set([...zones, now, "UTC"])].sort(), z => z.includes("/") ? z.split("/")[0] : "Other");
  return field("Time zone", `<select name="tz">${Object.entries(groups).map(([g, list]) => `<optgroup label="${esc(g)}">${options(list.map(z => [z, z.replace(/_/g, " ").replace(/\//g, " / ")]), now)}</optgroup>`).join("")}</select>
    ${here && here !== now ? `<small>This browser uses ${esc(here.replace(/_/g, " "))}.</small>` : ""}`);
}

// ───────────────────────── each section: a title, one line, more behind "More about this", and the fields
function settingsForm(s) {
  return {
    login: { title: "Your login", lead: "One login for every app and for Dojo.",
      body: `<div class="row">${field("Username", input("text", "admin_user", s.admin_user || "admin", `autocomplete="username"`))}
        ${field("Password", `<input type="password" name="admin_password" autocomplete="new-password" minlength="12" placeholder="12+ characters, no comma">`)}</div>${tzField(s.tz)}` },
    tz: { icon: "clock", title: "Time zone", lead: "For schedules, logs and the nightly backup.", body: tzField(s.tz) },
    usenet: { icon: "cloud", title: "Usenet providers", lead: "The paid services your movies and shows are streamed from.",
      more: "A second provider on a different backbone fills in the pieces (articles) the first one is missing. Mark a pay-per-GB block account as backup, so it's only asked for those.",
      body: `${check("usenet_balanced", s.usenet_balanced !== false, "Use the main providers together", "On: AIOStreams spreads downloads across them by speed and free connections. Off: the first one does the work; the next one steps in only when the first is missing a piece or fails.", "data-balance")}
      <div id="providers">${(s.providers.length ? s.providers : [{}]).map(p => providerEntry(p, !p.host)).join("")}</div>
      <p class="small" id="backbonenote"></p>${adder("provider", "Add a provider")}` },
    indexers: { icon: "list", title: "Indexers", lead: "Search sites that list what's on usenet. Sonarr and Radarr find releases through them.",
      more: "They go into Prowlarr, which Sonarr and Radarr search. Removing one here doesn't remove it from Prowlarr.",
      body: `<div id="indexers">${s.indexers.map(x => indexerEntry(x, !x.url)).join("")}</div>${adder("indexer", "Add an indexer")}` },
    language: { icon: "sound", title: "Audio language", lead: "Releases with this audio language are preferred, even over a sharper picture.",
      more: "For example, German in 1080p beats English in 4K (2160p). Between two German releases, the 4K one wins.",
      body: `${field("Language", `<select name="language">${options([["none", "No preference, the best picture wins"], ...s.languages.map(l => [l, l])], s.language)}</select>`)}
      ${check("require_language", s.require_language, "Only grab releases in this language", "", "data-lang")}
      ${field("Minutes to wait for this language before taking another", input("number", "wait_minutes", s.wait_minutes, `min="0"`), "data-wait", "narrow")}` },
    subtitles: { icon: "subtitles", title: "Subtitles", lead: "Bazarr fetches subtitles by itself from Podnapisi and Gestdown. An account adds more.",
      more: "An OpenSubtitles.com account adds the biggest catalogue, about 20 downloads a day for free. Bazarr also fetches a text subtitle for files that only have Blu-ray or DVD ones.",
      body: `<div class="row">${field("OpenSubtitles.com username", input("text", "opensubtitles_user", s.opensubtitles_user, `autocomplete="off" placeholder="optional"`))}${field("Password", secret("opensubtitles_pass", s.has_opensubtitles_pass))}</div>
      ${check("text_subtitles", s.text_subtitles, "Use text subtitles instead of burned-in Blu-ray and DVD ones", "Blu-ray and DVD subtitles are pictures. A TV that can't draw them makes Emby burn them into the video, which converts it and loses HDR. With this on, a player that starts doing that is switched to a text subtitle in the same language. With no text subtitle, the picture one stays.")}` },
    livetv: { icon: "tv", title: "Live TV", lead: "Watch the channels of an IPTV subscription in Emby, with a programme guide.",
      more: "Dispatcharr turns your IPTV subscription into channels; you pick which ones in Dispatcharr. Watching Live TV in Emby needs Emby Premiere.",
      body: `${check("iptv", s.iptv, "Use Live TV")}
      <div id="tvfields" class="${s.iptv ? "" : "hidden"}">
        ${field("Provider type", `<select name="iptv_type">${options([["xtream", "Xtream Codes login"], ["m3u", "M3U playlist link"], ["", "I'll add it in Dispatcharr myself"]], s.iptv ? s.iptv_type || "" : s.iptv_type || "xtream")}</select>`)}
        ${field("Server or playlist URL", input("url", "iptv_url", s.iptv_url), `data-tv="xtream m3u"`)}
        <div class="row" data-tv="xtream">${field("Username", input("text", "iptv_user", s.iptv_user, `autocomplete="off"`))}${field("Password", secret("iptv_pass", s.has_iptv_pass))}</div>
        ${field("Guide (XMLTV) URL", input("url", "iptv_epg_url", s.iptv_epg_url, `placeholder="optional"`), `data-tv="m3u"`)}
        ${field("Streams your plan allows at once", input("number", "iptv_max_streams", s.iptv_max_streams, `min="1"`), `data-tv="xtream m3u"`, "narrow")}
        <div data-tv="xtream m3u">${tester("iptv", "Test provider")}</div>
        ${s.setup ? "" : dispatcharrBox(s.has_dispatcharr_key)}
      </div>` },
    notify: { icon: "bell", title: "Notifications", lead: s.setup ? "A Discord message when something is downloaded, arrives in the library, or breaks." : "Get told when something happens: on this phone or computer, and in Discord.",
      body: `${s.setup ? "" : `<div class="box" id="pushbox"><div class="boxhead"><h3>On this device</h3><span data-pstate></span></div><div data-pbody><p class="lead-s">Looking…</p></div></div>`}
      ${field("Discord webhook", input("url", "discord_webhook", s.discord_webhook, `placeholder="https://discord.com/api/webhooks/…"`))}` },
    remote: { icon: "globe", title: "Away from home", lead: "Use Emby and Seerr outside your home, over secure (HTTPS) addresses on your own domain.",
      more: "They become emby. and request. under your domain. Point those names at your home and forward ports 80 and 443 to this machine. AIOStreams also gets stream. and Dojo dojo., but both only answer on your home network.",
      body: `<div class="row">${field("Domain", input("text", "domain", s.domain, `placeholder="example.com"`))}${field("E-mail for certificate notices", input("email", "acme_email", s.acme_email))}</div>
      ${check("dojo_https", s.dojo_https, "Dojo too, at dojo.<i>domain</i>, home network only", "An HTTPS address for Dojo, so phones can install it as a full app. It answers only devices on your home network; from the internet it refuses. It needs the same public DNS record as the others (for its certificate) and, at home, a rewrite of the name to this machine.")}
      ${check("full_quality", s.full_quality, "Full quality away from home for every Emby user", "Away from home, an Emby app set to Auto quality often guesses far too low, and Emby then converts the file to a lower quality. With this on, every Emby user, also ones you add later, gets up to 120 Mbit/s on Auto, so files play as they are. A user you change in Emby keeps your choice, and so does a quality picked in the app itself.")}
      ${tester("domain", "Check DNS")}` },
    sites: { icon: "link", title: "Other web apps", lead: "Reach other web apps in your home, also on other machines, at their own address on your domain.",
      more: "Caddy, which already brings Emby and Seerr to your domain, passes the visits on to the app, with HTTPS. Point each name at your home like emby. and the others; the certificate comes by itself. Needs a domain under Away from home.",
      body: `<div id="sites">${(s.sites || []).map(x => siteEntry(x, false)).join("")}</div>${adder("site", "Add a web app")}` },
    reports: { icon: "flag", title: "Report a problem", lead: "A page where the people who watch can report a movie or episode that won't play, is in the wrong language, or is the wrong one.",
      more: "They sign in with their Emby login. ninjarr checks the file, and they can have a copy replaced themselves, with no limit: an episode, its whole season or the whole series, and also when the check found nothing (“Replace anyway”). A wrong movie or episode can wait for you under Library. Every report and replacement shows there.",
      body: check("reports", s.reports, "Turn on the Report a problem page", `On your home network at port 1338${s.domain ? `, and from anywhere at <b>help.${esc(s.domain)}</b> (point that name at your home like emby.)` : `; with a domain under Away from home, also from anywhere at help.<i>domain</i>`}. Share that address with the people who watch.`) },
    damaged: { icon: "broken", title: "Damaged copies", lead: "When a file breaks while someone plays it, ninjarr reads it once from start to end. If it breaks there too, Sonarr or Radarr fetch another copy by themselves.",
      more: "At most 10 a day. Viewers' reports and the Replace buttons are never limited. A file that plays through in the full read stays.",
      body: check("auto_replace", s.auto_replace, "Replace damaged copies automatically", "Off: each damaged copy waits for you under Needs you, with Replace and Keep.") },
    updates: { icon: "lock", title: "Security updates", lead: "The server's operating system (Debian) installs security fixes by itself every night.",
      more: "Only security fixes, from Debian. Docker is left out: it updates together with ninjarr, because updating it restarts every container. Some fixes (the Linux kernel) only take effect after a restart.",
      body: check("auto_reboot", s.auto_reboot, "Restart the server at about 04:45 when an update needs it", "Off: Home tells you when a restart is due, with a Restart now button. Streams stop for about a minute during a restart.") },
    backup: { icon: "archive", title: "Backups", lead: "A copy of every app's settings and data, nightly at about 04:30, on this machine's disk.",
      more: "Your movies and shows aren't in it: they stream from usenet. Download a backup now and then from Server, so a copy lives somewhere else.",
      body: `${check("backup_on", s.backup_schedule !== "off", "Back up every night")}${field("How many backups to keep", input("number", "backup_keep", s.backup_keep, `min="1" max="60"`), "", "narrow")}` },
  };
}
const dispatcharrBox = connected => `<div class="box" data-dispatcharr><div class="boxhead"><h3>Live TV in Dojo</h3>${connected ? pill("Connected", "good") : ""}</div>
  <p class="lead-s">${connected ? "Dojo reads what's playing through Dispatcharr. Sign in again only to reconnect." : "Sign in once with your Dispatcharr login, so Dojo can show what's playing there."}</p>
  ${connected ? `<button type="button" class="btn quiet" data-dshow>Sign in again</button>` : ""}
  <div data-dform class="${connected ? "hidden" : ""}"><div class="row">${field("Dispatcharr username", `<input type="text" data-d="user" autocomplete="off">`)}${field("Password", `<input type="password" data-d="pass" autocomplete="new-password">`)}</div>
    <div class="test"><button type="button" class="btn" data-dconnect>Connect</button><p class="result" role="status"></p></div></div></div>`;
const leadOf = x => `<p class="lead-s">${x.lead}</p>${x.more ? `<details class="about"><summary>More about this</summary><p>${x.more}</p></details>` : ""}`;

// ───────────────────────── how the form behaves, in Settings and in setup
function bindForm(root) {
  const one = name => $(`[name=${name}]`, root), all = sel => [...root.querySelectorAll(sel)], toggle = (list, on) => list.forEach(x => x.classList.toggle("hidden", !on));
  const changed = () => root.dispatchEvent(new Event("input", { bubbles: true }));
  // what only makes sense with another setting on shows with it
  const sync = () => {
    if (one("iptv")) { toggle([$("#tvfields", root)], one("iptv").checked); all("[data-tv]").forEach(x => toggle([x], x.dataset.tv.split(" ").includes(one("iptv_type").value))); }
    if (one("language")) { const any = one("language").value === "none"; toggle(all("[data-lang]"), !any); toggle(all("[data-wait]"), !any && !one("require_language").checked); }
    const mains = all("[data-provider]").filter(e => !$("[name=isBackup]", e).checked && $("[name=host]", e).value.trim());
    toggle(all("[data-balance]"), mains.length > 1);
    all(".entry").forEach(entryLine);
    backboneNote(root);
  };
  root.addEventListener("change", e => { const pick = e.target.closest("[data-pick]"); if (pick) { picked(pick); changed(); } sync(); });
  root.addEventListener("input", sync);
  root.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.add) { const { box, entry } = LISTS[b.dataset.add]; $(box, root).insertAdjacentHTML("beforeend", entry()); changed(); }
    if ("remove" in b.dataset) { e.preventDefault(); b.closest(".entry").remove(); changed(); }
    if ("dshow" in b.dataset) { b.remove(); $("[data-dform]", root).classList.remove("hidden"); }
    if ("dconnect" in b.dataset) connectDispatcharr(b);
    if (b.dataset.test) test(b, root).then(filled => filled && changed());
  });
  sync();
}
// a provider or indexer picked from the list fills in what's known about it, and the cursor goes to what isn't
function picked(pick) {
  const box = pick.closest(".entry"), fill = values => Object.entries(values).forEach(([n, v]) => { const x = $(`[name=${n}]`, box); if (x.type === "checkbox") x.checked = v; else x.value = v; });
  const focus = name => $(`[name=${name}]`, box).focus(), other = pick.value === "other";
  if (pick.dataset.pick === "provider") {
    const x = CAT.providers[+pick.value];
    $(".pickinfo", box).innerHTML = x && !other ? providerInfo(x) : "";
    if (other) { fill({ host: "" }); focus("host"); }
    else if (x) { fill({ host: x.host, port: x.port, tls: x.tls, maxConnections: x.connections, ...(x.block && box.previousElementSibling ? { isBackup: true } : {}) }); focus("username"); }
  } else {
    const x = CAT.indexers[+pick.value];
    fill(x ? { name: x.name, url: x.url, preset: x.name, apiPath: x.apiPath } : { preset: "", apiPath: "/api" });
    if (x) focus("apikey"); else if (other) focus("url");
  }
}
// two main providers on the same backbone miss the same pieces
function backboneNote(root) {
  const el = $("#backbonenote", root); if (!el) return;
  const known = [...root.querySelectorAll("[data-provider] [name=host]")].map(x => providerFor(x.value.trim())).filter(x => x && x.backbone);
  const [backbone, same] = Object.entries(groupBy(known, x => x.backbone)).find(([, l]) => l.length > 1) || [];
  el.innerHTML = same ? `<span class="meh">${esc(andList(same.map(x => x.name)))} share the ${esc(backbone)} backbone,</span> so one rarely fills the other's gaps. Pick a backup on another backbone.` : "";
}
// a button that tries something out and says what came of it on the line next to it
async function tryOut(button, doing, path, body) {
  const out = button.nextElementSibling;
  button.disabled = true; out.className = "result"; out.innerHTML = `<span class="spin"></span>${doing}`;
  const r = await api(path, { method: "POST", body }).catch(() => ({ ok: false }));
  button.disabled = false; out.className = `result ${r.ok ? "ok" : "fail"}`; out.textContent = r.message || (r.ok ? "Works" : "Didn't work");
  return r;
}
const fieldValue = (box, name) => { const x = $(`[name=${name}]`, box); return x ? x.type === "checkbox" ? x.checked : x.value : undefined; };
// what each Test button sends: [what it's called there, the field it comes from]
const TESTS = {
  usenet: ["host", "port", "tls", "username", "password"], indexer: ["url", "apikey", "apiPath"], site: ["host", "target"], domain: ["domain", "dojo_https", "reports"],
  iptv: [["type", "iptv_type"], ["url", "iptv_url"], ["user", "iptv_user"], ["password", "iptv_pass"]],
};
async function test(button, root) {
  const what = button.dataset.test, box = button.closest(".entry") || root;
  const r = await tryOut(button, "Testing…", `/api/test/${what}`, Object.fromEntries(TESTS[what].map(x => [].concat(x, x)).map(([key, name]) => [key, fieldValue(box, name) ?? ""])));
  if (!(what === "iptv" && r.ok && r.max_connections)) return false;
  $("[name=iptv_max_streams]", root).value = r.max_connections;      // the provider says how many streams the plan allows
  return true;
}
async function connectDispatcharr(button) {
  const box = button.closest("[data-dispatcharr]"), pass = $("[data-d=pass]", box);
  if ((await tryOut(button, "Connecting…", "/api/dispatcharr/connect", { username: $("[data-d=user]", box).value, password: pass.value })).ok) pass.value = "";
}

// what the form says now, the way /api/settings takes it; a field that isn't on this form is left out
const PLAIN = ["admin_user", "admin_password", "tz", "usenet_balanced", "language", "require_language", "wait_minutes", "opensubtitles_user", "opensubtitles_pass", "text_subtitles",
  "iptv", "iptv_type", "iptv_url", "iptv_user", "iptv_pass", "iptv_epg_url", "iptv_max_streams", "discord_webhook", "domain", "acme_email", "dojo_https", "backup_keep", "auto_reboot", "reports", "auto_replace", "full_quality"];
function collect(root) {
  const list = (kind, names) => [...root.querySelectorAll(`[data-${kind}]`)].map(e => Object.fromEntries(names.map(n => [n, fieldValue(e, n)])));
  const nightly = fieldValue(root, "backup_on");
  return { ...Object.fromEntries(PLAIN.map(n => [n, fieldValue(root, n)])),
    providers: list("provider", ["host", "port", "maxConnections", "username", "password", "tls", "isBackup"]),
    indexers: list("indexer", ["name", "url", "apikey", "preset", "apiPath"]),
    sites: $("#sites", root) ? list("site", ["host", "target", "home_only"]) : undefined,
    backup_schedule: nightly === undefined ? undefined : nightly ? "daily" : "off" };
}
const passwordProblem = p => p.length < 12 || /[,']/.test(p) || p.trim() !== p ? "The password needs 12+ characters, no comma or apostrophe, and no space at either end." : "";
