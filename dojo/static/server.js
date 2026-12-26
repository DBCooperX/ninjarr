// Server: is the machine fine and up to date? Backups, Google Drive, updates, maintenance.
"use strict";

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
      ${d.housekeeping ? `<span>Old app versions left behind by updates are cleared once a day (the version before stays, for going back)${d.housekeeping.freed_mb >= 100 ? `; the last one (${when(d.housekeeping.at)}) freed <b>${gbTxt(d.housekeeping.freed_mb)}</b>` : ""}</span>` : ""}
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
    note: `    <p class="note">Measured every 5 minutes and kept for 7 days${d.since ? `, since ${esc(whenIn(d.since))}` : ""}. Last reading ${esc(whenIn(d.sampled))}.</p>`,
  };
}
