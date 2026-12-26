// Settings, whose form setup uses too, and push notifications on this device.
"use strict";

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
    $("#smsg").innerHTML = S.dirty ? `${plural(n, "unsaved change")}<small>Applied at once, or in about a minute when apps have to be set up again.</small>` : "";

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
    if (r.job !== "settings") { openJob(r.id, "Applying settings"); return; }
    // nothing for the apps to do: no log to watch
    if (await jobDone(r.id)) toast("Saved.");
    else toast("Saved, but the server hasn't taken it over yet. Press Re-apply under Server → Tools.", "fail");
    if (!S.dirty && S.redraw) S.redraw();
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
