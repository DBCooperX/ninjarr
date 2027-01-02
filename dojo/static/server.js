// Server: is the machine fine and up to date? Memory, disk, backups, updates, tools.
"use strict";

async function pageServer() {
  $("#pact").innerHTML = `<button class="btn" id="backupnow">${icon("archive")}Back up now</button>`;
  $("#backupnow").onclick = () => runJob("backup");
  await draw(skeleton(78, 92, [22, "18%"], 84, [22, "18%"], 330), serverPage);
}
async function serverPage() {
  S.swin = pref("period.usage", "24h") === "7d" ? "7d" : "24h";
  const none = () => ({});
  const [b, v, hr, sys, apps, T] = await Promise.all([api("/api/backups").catch(none), api(`/api/versions${S.recheck ? "?fresh=1" : ""}`).catch(none),
    api("/api/host").catch(none), api(`/api/system?window=${S.swin}`).catch(none), api("/api/apps").catch(none), collectTodos()]);
  S.recheck = false;
  const measured = sys.sampled ? sys : null, span = SPANS[S.swin], drive = b.drive;
  const mine = T.list.filter(x => x.page === "server" && !x.update);      // the update has its own place at the top
  const checks = ((T.health && T.health.checks) || []).filter(c => c.group === "Server");
  const html = `${versionPanel(v)}
    ${measured ? serverStats(measured, b) : `<div class="empty"><h3>No readings yet</h3><p>The server measures itself every 5 minutes; the first numbers show here shortly after setup.</p></div>`}
    ${mine.length ? sec("Needs you") + todoList(mine) : ""}
    ${sec("Details")}${folds([
      measured && appsFold(measured, apps, span),
      measured && usageFold(measured, span),
      backupsFold(b),
      versionsFold(v),
      toolsFold(),
      machineFold(hr.host, checks, measured)])}`;
  return { html, bind(el, reload) { bindServer(el, reload, drive); } };
}

// ───────────────────────── ninjarr itself: its version, an update with what's in it, versions being tried
function versionPanel(v) {
  const ready = v.update_available === true, known = v.update_available === false;
  const state = ready ? `<span class="good">A newer version is available</span>`
    : `${known ? "Up to date" : "Couldn't check for updates"} · <button class="linkbtn" id="recheck">${known ? "check now" : "try again"}</button>`;
  return `<div class="panel banner ${ready ? "ready" : ""}"><img src="/static/mark.png" alt=""><div><h3>ninjarr ${esc(v.ninjarr || "?")}${v.commit ? ` <span class="meta small mono">${esc(v.commit)}</span>` : ""}</h3><p>${state}</p></div>
      <button class="btn ${ready ? "primary" : ""}" data-job="update">${ready ? "Update now" : "Update"}</button></div>
    ${ready && v.news ? newsPanel(v.news, v.ninjarr) : ""}
    ${(v.tries || []).map(tryNote).join("")}`;
}
// what an update brings, from GitHub: the changes since this copy, and the apps that move to another version
function newsPanel(n, current) {
  const body = t => esc(t).split("\n").map(l => l.trim()).filter(Boolean).join("<br>");
  return `<div class="panel news"><div class="boxhead"><h3>What's new${n.version && n.version !== current ? ` in ${esc(n.version)}` : ""}</h3><span class="muted small">${plural(n.changes.length, "change")}</span></div>
    <ul>${n.changes.map(c => `<li>${c.body ? `<details><summary>${esc(c.title)}</summary><p>${body(c.body)}</p></details>` : `<b>${esc(c.title)}</b>`}<span class="muted small">${c.when ? esc(when(c.when).split(",")[0]) : ""}</span></li>`).join("")}</ul>
    ${n.apps.length ? `<p class="note">New app versions: ${n.apps.map(a => `${esc(a.app)} <code>${esc(a.from)}</code> → <code>${esc(a.to)}</code>`).join(" · ")}</p>` : ""}</div>`;
}
// an app version newer than ninjarr has tested: how trying it went
function tryNote(t) {
  const app = esc(appName(t.app)), at = esc(when(Date.parse(t.when) / 1000));
  if (t.state === "rolled back") return `<p class="note"><span class="meh">${app} ${esc(t.to)} didn't pass the check here</span> (${at}), so it went back to ${esc(t.from)} with its data from before.</p>`;
  return `<div class="panel lines">${line({ title: `${app} runs ${esc(t.to)}`, right: `<button class="btn" data-revert="${esc(t.app)}" data-from="${esc(t.from)}">Go back to ${esc(t.from)}</button>`,
    text: `You tried it on ${at}, newer than ninjarr has tested. It passed the full check. Go back puts ${esc(t.from)} and ${app}'s data from before the try back in place; what changed in ${app} since is lost. When a ninjarr update brings this version or a newer one, ${app} returns to ninjarr's tested versions by itself.` })}</div>`;
}

// ───────────────────────── the machine's numbers
const gbTxt = mb => mb == null ? "–" : mb >= 1024 * 1024 ? `${(mb / 1024 / 1024).toFixed(1)} TB` : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
function serverStats(d, b) {
  const N = d.now, used = N.mem_total_mb - N.mem_avail_mb, full = N.disk_size_mb ? Math.round(100 * N.disk_used_mb / N.disk_size_mb) : null, D = d.disk;
  const growth = D.state === "filling" ? (D.to_full_days <= 90 ? `<span class="meh">full in about ${D.to_full_days} days</span>` : `+${gbTxt(D.per_day)} a day`) : D.state === "steady" ? "not filling up" : "";
  const last = (b.backups || [])[0];
  return stats([
    [gbTxt(used), `of ${gbTxt(N.mem_total_mb)} memory in use`, { pct: 100 * used / N.mem_total_mb }],
    full != null && [`${full}%`, `of the ${gbTxt(N.disk_size_mb)} disk full${N.conv_mb >= 1024 ? ` · ${gbTxt(N.conv_mb)} of it is Emby converting what's being watched; it clears by itself` : ""}${growth ? ` · ${growth}` : ""}`,
      { pct: full, tone: full >= 90 ? "meh" : "" }],
    b.visible === false ? ["–", "backups are kept outside ninjarr's folder"]
      : last ? [esc(when(last.mtime)), `last backup · ${b.backups.length} kept${b.drive && b.drive.ok === true ? " · copied to Google Drive" : ""}`]
      : ["None yet", "no backup yet: Back up now makes the first"]]);
}

// each app: where it is, its memory against its limit and where that's heading, CPU, data
function appsFold(d, apps, span) {
  const addresses = name => {
    const x = ((apps && apps.apps) || []).find(a => a.name.toLowerCase() === name.toLowerCase() && a.port), link = (url, text) => `<a class="addr" href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
    return x ? link(lanUrl(x.port), `${lanHost()}:${x.port}`) + (x.remote ? link(x.remote, x.remote.replace(/^https:\/\//, "")) : "") : `<span class="muted only-wide">–</span>`;
  };
  const row = a => { const hot = a.limit_mb && a.mb > 0.85 * a.limit_mb;
    return `<tr><td class="c-title">${appIcon(a.label)}${esc(a.label)}</td><td class="addrs" data-l="Address">${addresses(a.label)}</td>
      <td class="mem" data-l="Memory"><div><b>${gbTxt(a.mb)}</b>${a.limit_mb ? `<span class="muted"> of ${gbTxt(a.limit_mb)}</span>${meter(100 * a.mb / a.limit_mb, hot ? "meh" : "")}` : ""}</div></td>
      <td data-l="Trend"><div class="trend">${spark(a.spark, a.limit_mb)}<small>${trendTxt(a.trend)}</small></div></td>
      <td class="num" data-l="CPU">${a.cpu == null ? "–" : `${Math.round(a.cpu)}%`}</td>
      <td class="num" data-l="Data">${a.net ? `<span class="nowrap">↓ ${gbTxt(a.net.in)}</span> <span class="nowrap">↑ ${gbTxt(a.net.out)}</span>` : "–"}</td></tr>`; };
  return fold("server.apps", "apps", "Apps", `${d.apps[0] ? `${d.apps.length} apps · ${esc(d.apps[0].label)} uses the most memory (${gbTxt(d.apps[0].mb)})` : "no readings yet"} · addresses, memory and data`, `
    <div class="tablewrap panel"><table class="cards apptable"><thead><tr><th>App</th><th>Address</th><th>Memory · limit</th><th>Trend, last ${span}</th><th>CPU</th><th>Data in · out</th></tr></thead><tbody>${d.apps.map(row).join("")}</tbody></table></div>
    <p class="note"><b>Memory · limit</b>: what the app uses now, out of the most it may use; past its limit an app is restarted.
      <b>Trend</b>: its memory over the last ${span}, with the limit as the dashed top, and whether it keeps creeping up, judged from the lowest it drops back to over two days or more.
      <b>CPU</b>: at the last reading; 100% is one full core.
      <b>Data in · out</b>: what the app received (↓) and sent (↑) in the last ${span}. AIOStreams' ↓ is what it downloaded from usenet, Emby's ↑ what went out to your players.</p>
    ${apps && apps.user ? `<p class="note">Sign in to each app as <b>${esc(apps.user)}</b> with your ninjarr password.${apps.domain ? "" : " These addresses work at home; add a domain in Settings → Away from home to reach Emby and Seerr from outside."}</p>` : ""}`);
}
function spark(values, top) {
  const w = 132, h = 28, n = values.length, max = Math.max(top || 0, ...values.map(v => v || 0), 1);
  let d = "", pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? "L" : "M"}${((n > 1 ? i / (n - 1) : 0) * (w - 2) + 1).toFixed(1)},${(h - 2 - (h - 4) * v / max).toFixed(1)}`; pen = true;
  });
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${top ? `<line x1="0" x2="${w}" y1="2" y2="2"/>` : ""}<path d="${d}"/></svg>`;
}
function trendTxt(t) {
  if (t.state === "collecting") return `still measuring, ready in about ${t.left_h} h`;
  if (t.state === "steady") return `steady${Math.abs(t.per_day) >= 20 ? ` · ${t.per_day > 0 ? "+" : "−"}${gbTxt(Math.abs(t.per_day))} a day` : ""}`;
  const days = t.to_limit_days, left = days == null ? "" : ` · reaches its limit ${days < 0.5 ? "within hours" : `in about ${days < 1.5 ? "a day" : `${Math.round(days)} days`}`}`;
  return `<span class="${days != null && days <= 7 ? "meh" : ""}">grows ${gbTxt(t.per_day)} a day${left}</span>`;
}

function usageFold(d, span) {
  const N = d.now, oom = new Set(d.oom.filter(o => Date.now() / 1000 - o.at < 7 * 86400).map(o => o.app)).size, unit = S.swin === "7d" ? "3 hours" : "half hour";
  const chart = (title, series, suffix, caption, more = {}) => chartBox(title, colChart({ labels: d.labels, height: 150, suffix, series, ...more }), caption);
  const one = (name, key) => [{ name, color: "var(--s1)", values: d.series[key] }];
  // shown only when apps actually waited: on a VM with memory to spare it's a flat zero, every day
  const waited = (N.wait_some || 0) >= 1 || Math.max(0, ...d.series.wait) >= 5;
  return fold("server.charts", "pulse", "Usage", "memory, CPU and network over time", `
    ${seg("data-sw", S.swin, [["24h", "24h"], ["7d", "7d"]], "Period")}
    ${facts([d.net_mb && `The server received <b>${gbTxt(d.net_mb.in)}</b> and sent <b>${gbTxt(d.net_mb.out)}</b> in the last ${span}`,
      `Each app has a memory limit; together they add up to <b>${gbTxt(d.ceilings_mb)}</b> of <b>${gbTxt(N.mem_total_mb)}</b>. That's fine: they rarely all peak at once`,
      oom && `<span class="meh">${plural(oom, "app")} hit ${oom === 1 ? "its" : "their"} memory limit and ${oom === 1 ? "was" : "were"} restarted this week</span>`,
      d.housekeeping && `Old app versions left behind by updates are cleared once a day (the version before stays, for going back)${d.housekeeping.freed_mb >= 100 ? `; the last one (${when(d.housekeeping.at)}) freed <b>${gbTxt(d.housekeeping.freed_mb)}</b>` : ""}`])}
    <div class="cols three">
      ${chart("Memory in use", one("In use", "mem"), " GB", `The highest point in each ${unit}, in GB, out of ${gbTxt(N.mem_total_mb)}.`)}
      ${waited ? chart("Waiting for memory", one("Waiting", "wait"), "%", `How much of the time apps were stuck waiting for memory (the worst 5 minutes in each ${unit}). Near 0 is healthy; it climbs when the server runs short, before it freezes.`) : ""}
      ${chart("CPU", one("CPU", "cpu"), "%", `How busy the processor was, on average in each ${unit}, all cores together. Emby converting a video shows up here.`)}
      ${chart("Network", [{ name: "Received", color: "var(--s1)", values: d.series.in }, { name: "Sent", color: "var(--s2)", values: d.series.out }], " GB",
        `GB in and out of the server in each ${unit}: streams to your players, usenet downloads, everything.`, { grouped: true })}
    </div>`);
}

// ───────────────────────── backups, here and on Google Drive
const sizeTxt = bytes => bytes > 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
function backupsFold(b) {
  const list = b.backups || [], dr = b.drive, copied = dr && dr.ok === true ? " · copied to Google Drive" : "";
  const what = x => `data-when="${esc(when(x.mtime))}"`;
  const body = b.visible === false ? `<div class="empty"><h3>Backups are kept elsewhere</h3><p>They go to a folder outside ninjarr's data folder, so Dojo can't list them.</p></div>`
    : !list.length ? `<div class="empty"><h3>No backups yet</h3><p>Make the first one now. After that, one is made every night.</p></div>`
    : `${lines(list.map(x => line({ title: `${esc(when(x.mtime))} <span class="meta small num">${sizeTxt(x.size)}</span>`,
        right: `<a class="btn quiet small" href="/api/backups/${esc(x.name)}" download>Download</a><button class="btn plain danger small" data-restore="${esc(x.name)}" ${what(x)}>Restore</button><button class="btn plain danger small" data-delete="${esc(x.name)}" ${what(x)}>Delete</button>` })))}
      <p class="note">Each backup holds every app's settings and data (not the movies and shows themselves). ${b.schedule === "off" ? "The nightly backup is off; turn it on in Settings → Backups." : `One is made every night and the last ${b.keep} are kept.`} ${dr ? "Each one is also copied, encrypted, to Google Drive." : "They're stored on this server, so download one now and then to keep a copy somewhere else, or connect Google Drive below."}</p>`;
  return fold("system.backups", "archive", "Backups", b.visible === false ? "kept outside ninjarr's folder" : list.length ? `${plural(list.length, "backup")} · latest ${esc(whenIn(list[0].mtime))}${copied}` : "none yet", body + drivePanel(dr, b.drive_auth));
}

// ───────────────────────── app versions, tools, the machine
function versionsFold(v) {
  const newer = v.upstream || [], images = Object.entries(v.images || {}), base = tag => tag.replace(/-ls\d+$/, "");
  return fold("server.versions", "tag", "App versions", newer.length ? `${plural(newer.length, "newer version")} out, not yet tested in ninjarr · try one now` : `${images.length} apps, all tested together`, `
    ${newer.length ? `<h3 class="sub">Newer versions, not yet tested in ninjarr</h3>
      ${lines(newer.map(a => line({ title: `${esc(appName(a.app))} <code>${esc(a.newest)}</code>`, text: base(a.newest) === base(a.running) ? "a rebuild of the version this runs" : `this runs ${esc(a.running)}`,
        right: `<button class="btn quiet small" data-try="${esc(a.app)}" data-tag="${esc(a.newest)}">Try it</button>` })))}
      <p class="note">ninjarr moves to new versions in its own updates once they're tested. <b>Try it</b> doesn't wait: it saves the app's data, moves it to the new version and runs the full check. If anything fails, the old version and its data come back by themselves.</p>` : ""}
    ${images.length ? `${newer.length ? `<h3 class="sub">In use, all tested together</h3>` : ""}<dl class="tags">${images.map(([app, tag]) => `<div><dt>${esc(appName(app))}</dt><dd>${esc(tag)}</dd></div>`).join("")}</dl>` : ""}
    <p class="note">Updating makes a backup first, then moves ninjarr and every app to the versions tested together for the new release.</p>`);
}
const toolsFold = () => fold("system.maintenance", "wrench", "Tools", "re-apply settings, full check, look into a title, restart", lines([
  line({ title: "Re-apply all settings", right: `<button class="btn" data-job="wire">Re-apply</button>`,
    text: "Writes your ninjarr settings into every app again. Safe to run any time; it fixes most problems caused by a setting changed by hand inside an app." }),
  line({ title: "Run the full check", right: `<button class="btn" data-job="doctor">Run</button>`,
    text: "Tests every app and the connections between them, and shows the log. The same as <code>./bootstrap.sh doctor</code> on the server." }),
  line({ title: "Look into one movie or episode", cls: "stack",
    text: "Gathers what every app logged about it (Sonarr, Radarr, AIOStreams, Emby, Bazarr and ninjarr's own checks) into one report, with names, passwords, keys and addresses blanked out. Copy it into a bug report or a chat. The same as <code>./bootstrap.sh debug</code> on the server.",
    right: `<input type="text" id="debugtitle" data-typed maxlength="100" placeholder="Show S01E02, or a movie's name" aria-label="Movie or episode">
      <select id="debughours" data-typed aria-label="How far back"><option value="24">last 24 hours</option><option value="72">last 3 days</option><option value="168">last 7 days</option></select><button class="btn" id="debuggo">Look into it</button>` }),
  line({ title: "Restart the server", right: `<button class="btn" data-job="reboot">Restart</button>`,
    text: "Turns the whole server off and on again, like a reboot. Everything stops for about a minute, including anything playing, then the apps and Dojo come back by themselves. Try it when the server seems slow or stuck." })]));

function machineFold(h, checks, measured) {
  const bad = checks.filter(c => c.status !== "ok").length;
  return fold("system.server", "chip", "The machine", h ? `${esc(h.os)} · ${bad ? `${plural(bad, "check")} need${bad === 1 ? "s" : ""} a look` : "all checks pass"}` : "the machine ninjarr runs on", `
    ${lines([machineLine(h), ...checks.map(c => line({ title: esc(c.label), text: esc(c.detail || ""), status: c.status }))])}
    ${measured ? `<p class="note">Measured every 5 minutes and kept for 7 days${measured.since ? `, since ${esc(whenIn(measured.since))}` : ""}. Last reading ${esc(whenIn(measured.sampled))}.</p>` : ""}`);
}
function machineLine(h) {
  if (!h) return line({ title: "No status yet", text: "Updating ninjarr sets up automatic security updates and this status of the server.", right: `<button class="btn" data-job="update">Update</button>` });
  const days = Math.floor(h.uptime_s / 86400);
  const last = h.last_update ? `last updated ${esc(whenIn(h.last_update))}${h.last_update_packages.length ? ` (${plural(h.last_update_packages.length, "package")})` : ""}` : "nothing needed so far";
  return line({ title: esc(h.os), right: h.auto ? "" : `<button class="btn" data-job="update">Set up</button>`, text: [
    `Running without a restart for ${days ? plural(days, "day") : "less than a day"} · kernel ${esc(h.kernel)}`,
    h.auto ? `<span class="good">Security updates install automatically</span> · ${last}` : `<span class="meh">Security updates aren't automatic yet</span>`,
    h.reboot_required && `<span class="meh">A restart finishes a security update${h.reboot_packages.length ? ` (${esc(h.reboot_packages.join(", "))})` : ""}${h.auto_reboot ? ", tonight at 04:45" : ""}.</span>`].filter(Boolean).join("<br>") });
}

// ───────────────────────── clicks
function bindServer(el, reload, drive) {
  bindActions(el, reload); bindCharts(el); bindDrive(drive, reload);
  const each = (attr, act) => el.querySelectorAll(`[data-${attr}]`).forEach(b => b.onclick = () => act(b));
  each("sw", b => { setPref("period.usage", b.dataset.sw); reload(); });
  const again = $("#recheck", el); if (again) again.onclick = () => { S.recheck = true; reload(); };
  const title = $("#debugtitle", el);
  $("#debuggo", el).onclick = () => {
    // the host takes letters and digits only; any other mark between words matches anything
    const words = debugWords(title.value);
    if (words) runJob(`debug ${words} ${$("#debughours", el).value}`);
    else toast("Type a show with its episode (Show S01E02) or a movie's name.", "fail");
  };
  title.onkeydown = e => { if (e.key === "Enter") $("#debuggo", el).click(); };
  each("try", async b => {
    const name = appName(b.dataset.try), to = b.dataset.tag;
    if (await ask({ title: `Try ${name} ${to}?`, ok: "Try it",
      body: `First ${name}'s data is saved. Then ${name} moves to ${to} and the whole stack is checked. If the check fails, the old version and its data come back by themselves. ${name} is offline for a minute or two${b.dataset.try === "dispatcharr" ? ", and live TV with it" : ""}.` })) runJob(`try-version ${b.dataset.try} ${to}`);
  });
  each("revert", async b => {
    const name = appName(b.dataset.revert), from = b.dataset.from;
    if (await ask({ title: `Go back to ${name} ${from}?`, ok: "Go back", danger: true,
      body: `${name} returns to ${from} with its data from before the try. Anything that changed in ${name} since then is lost; the other apps keep everything.` })) runJob(`revert-version ${b.dataset.revert}`);
  });
  each("delete", async b => {
    if (!(await ask({ title: `Delete the backup from ${b.dataset.when}?`, ok: "Delete", danger: true,
      body: `It can't be brought back${drive && drive.count ? ", and its copy on Google Drive goes too" : ""}. Your other backups and the running stack stay as they are.` }))) return;
    b.disabled = true;
    const ok = await quietJob(`delete-backup ${b.dataset.delete}`);
    toast(ok ? "Backup deleted" : "Couldn't delete that backup.", ok ? "ok" : "fail");
    reload();
  });
  each("restore", async b => {
    if (await ask({ title: `Restore the backup from ${b.dataset.when}?`, ok: "Restore", danger: true,
      body: "Every app goes back to that moment. Your current data is kept on the VM. The stack, Dojo included, restarts for about a minute." })) runJob(`restore ${b.dataset.restore}`);
  });
}
