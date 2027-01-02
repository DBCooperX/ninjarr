// Jobs: what Dojo asks the server to do (update, back up, replace a file…), the pill that says one is running, and its log.
"use strict";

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
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[A-Za-z0-9]+/g) || []).join(".").slice(0, 100);
// What a job is called while it runs; a function gets the words after its name
const APPNAME = { aiostreams: "AIOStreams", seerr: "Seerr", dispatcharr: "Dispatcharr", prowlarr: "Prowlarr", sonarr: "Sonarr", radarr: "Radarr", bazarr: "Bazarr", emby: "Emby", caddy: "Caddy" };
const appName = key => APPNAME[key] || key;
const JOBS = {
  apply: "Applying settings", settings: "Saving settings", wire: "Re-applying settings", update: "Updating", doctor: "Running the full check", reboot: "Restarting the server",
  backup: "Backing up", restore: "Restoring", "delete-backup": "Deleting a backup", "restore-drive": "Restoring from Google Drive",
  "drive-connect": "Starting Google's sign-in", "drive-finish": "Connecting Google Drive", "drive-off": "Disconnecting Google Drive",
  "fix-imports": "Fixing stuck imports", "check-library": "Checking the whole library", debug: "Gathering every app's logs on a title",
  "replace-file": "Replacing a file", "keep-file": "Keeping a file", "report-replace": "Replacing a reported file", "report-dismiss": "Keeping a reported file",
  restart: app => `Restarting ${appName(app)}`, "try-version": (app, to) => `Trying ${appName(app)} ${to}`, "revert-version": app => `Going back to the previous ${appName(app)}`,
};
const jobLabel = cmd => { const [name, ...more] = cmd.split(" "), label = JOBS[name]; return typeof label === "function" ? label(...more) : label || "Working"; };

async function runJob(cmd) {
  if (cmd === "reboot" && !(await ask({ title: "Restart the server now?", ok: "Restart", danger: true,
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
  log.textContent = ""; $("#jobstate").textContent = ""; dlg.dataset.state = "starting";
  let offset = 0, waitSince = null; const ansi = ansiRenderer();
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
    dlg.dataset.state = st;
    if (st !== "queued") waitSince = null; else waitSince = waitSince || Date.now();
    const stuck = st === "queued" && Date.now() - waitSince > 30000;
    $("#jobstate").innerHTML = stuck ? `<span class="state-failed">The server hasn't started this. Its job runner isn't running: on the server, run <code>sudo ./bootstrap.sh</code> once, then try again.</span>`
      : `<span class="state-${esc(st)}">${{ queued: "Waiting for the server to start it", running: "Running", ok: "Done", failed: "Stopped with a problem. The log says where." }[st] || esc(st)}</span>`;
    if (st === "ok" || st === "failed") {
      clearInterval(jobPoll); watchJobs(); onDone && onDone(st);
      if (S.session.setup) return;
      if (!dlg.open) toast(`${$("#jobtitle").textContent}: ${st === "ok" ? "done" : "stopped with a problem"}`, st === "ok" ? "ok" : "fail");
      if (S.redraw) S.redraw();
    }
  };
  jobPoll = setInterval(tick, 1000); tick();
  $("#jobclose").onclick = () => { clearInterval(jobPoll); dlg.close(); watchJobs(); };
  $("#jobcopy").onclick = () => copyText(log.textContent);
  if (!dlg.open) dlg.showModal();
}
