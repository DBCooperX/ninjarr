// First-run setup: a new stack, or one restored from its backup on Google Drive.
"use strict";

const STEPS = [["login", "Login"], ["usenet", "Usenet"], ["indexers", "Indexers"], ["language", "Language"], ["extras", "Extras"], ["build", "Build"]];
// A reload in the middle of setup keeps the answers in this tab, but never a password, key or address that holds one
const SECRETS = /^(admin_password|password|apikey|opensubtitles_pass|iptv_pass|iptv_url|iptv_epg_url|discord_webhook)$/;
const keepAnswers = c => { try { sessionStorage.setItem("setup", JSON.stringify(c, (k, v) => SECRETS.test(k) ? undefined : v)); } catch (_) {} };
const keptAnswers = () => { try { return JSON.parse(sessionStorage.getItem("setup")); } catch (_) { return null; } };
const setupFrame = (title, lead, body) => { document.title = `${title} · Dojo`; app.innerHTML = `<div class="setupwrap">${brand()}<h1>${title}</h1><p class="lead">${lead}</p>${body}</div>`; };

async function setupWizard() {
  const [s] = await Promise.all([api("/api/settings"), loadCatalog()]), kept = keptAnswers();
  Object.assign(s, kept);
  const form = settingsForm(s), section = k => `<section class="panel section"><h2>${form[k].title}</h2>${leadOf(form[k])}${form[k].body}</section>`;
  const steps = { login: section("login"), usenet: section("usenet"), indexers: section("indexers"), language: section("language"),
    extras: section("subtitles") + section("livetv") + section("remote"),
    build: `<section class="panel section"><h2>Ready to build</h2><p class="lead-s">ninjarr saves your answers, downloads the apps (about 5 GB the first time) and connects them. This takes 5 to 15 minutes; the log shows here and in your terminal.</p>
      <button type="button" class="btn primary big" id="build">Build my stack</button><p class="result fail" id="berr" role="alert"></p></section>` };
  setupFrame("Set up ninjarr", "Six short steps. Test each login as you go; nothing is applied until you build.", `
    <p class="note">${kept ? "Your answers from before the reload are still here. Type the passwords and keys again." : `Moving to a new machine? <button class="linkbtn" id="fromdrive">Restore a backup from Google Drive</button> instead.`}</p>
    <ol class="steps">${STEPS.map(([id, name], i) => `<li data-s="${id}"><i>${icon("check")}<span>${i + 1}</span></i><b>${name}</b></li>`).join("")}</ol>
    <form id="wf">${STEPS.map(([id]) => `<div data-step="${id}" class="hidden">${steps[id]}</div>`).join("")}</form>
    <div class="nav-steps"><button class="btn quiet" id="back">Back</button><button class="btn primary" id="next">Next</button></div>`);
  const root = $("#wf");
  if (!s.indexers.length) $("#indexers", root).insertAdjacentHTML("beforeend", indexerEntry());
  bindForm(root);
  ["input", "change"].forEach(t => root.addEventListener(t, () => keepAnswers(collect(root))));
  let i = 0;
  const show = () => {
    STEPS.forEach(([id], n) => {
      const tag = $(`[data-s=${id}]`), step = $(`[data-step=${id}]`, root);
      step.classList.toggle("hidden", n !== i); tag.classList.toggle("done", n < i);
      if (n === i) { tag.setAttribute("aria-current", "step"); arrive(step); } else tag.removeAttribute("aria-current");
    });
    $("#back").classList.toggle("hidden", !i);
    $("#next").classList.toggle("hidden", i === STEPS.length - 1);
    window.scrollTo(0, 0);
  };
  $("#back").onclick = () => { i = Math.max(0, i - 1); show(); };
  $("#next").onclick = () => {
    const wrong = setupProblem(STEPS[i][0], root, kept);
    if (wrong) { toast(wrong, "fail"); return; }
    document.querySelectorAll(".toast.t-fail").forEach(t => t.remove());
    i = Math.min(STEPS.length - 1, i + 1); show();
  };
  const drive = $("#fromdrive"); if (drive) drive.onclick = setupRestore;
  $("#build").onclick = () => setupJob($("#build"), $("#berr"), "/api/settings", collect(root), "Building your stack", "Done. Close this and sign in with the login you just chose.");
  show();
}
// what's wrong or missing in a step, in words; "" when it's fine. Opens the entry and puts the cursor where it's missing.
function setupProblem(step, root, kept) {
  const value = (box, n) => $(`[name=${n}]`, box).value.trim();
  const missing = (list, name) => {
    const e = [...root.querySelectorAll(list)].find(e => name(e) && !$("[type=password]", e).value);
    if (e) { e.open = true; $("[type=password]", e).focus(); }
    return e && name(e);
  };
  if (step === "login") return /^[A-Za-z0-9._-]+$/.test($("[name=admin_user]", root).value) ? passwordProblem($("[name=admin_password]", root).value)
    : "The username can have letters, digits, dot, dash and underscore.";
  if (step === "usenet") {
    const first = root.querySelector("[data-provider]");
    if (!first || !value(first, "host")) return "Add your usenet provider's server.";
    const login = missing("[data-provider]", e => value(e, "username") && value(e, "host"));
    return login ? `Type the password for ${login}.` : "";
  }
  const key = step === "indexers" && kept && missing("[data-indexer]", e => value(e, "url") && (value(e, "name") || value(e, "url")));
  return key ? `Type the API key for ${key} again.` : "";
}
// the last press of setup: hand it in, then the log; when it went through, closing the log leads to the sign-in
async function setupJob(button, says, path, body, title, done) {
  button.disabled = true; says.textContent = "";
  const r = await api(path, { method: "POST", body }).catch(() => ({ ok: false }));
  if (!r.ok) { says.textContent = r.message || "That didn't start."; button.disabled = false; return; }
  sessionStorage.removeItem("setup");
  openJob(r.id, title, state => {
    button.disabled = false;
    if (state !== "ok") return;
    $("#jobstate").innerHTML = `<span class="good">${done}</span>`;
    $("#jobclose").onclick = () => { $("#jobdlg").close(); boot(); };
  });
}

// On a new machine: everything back from a backup on Google Drive (lib/drive.sh) instead of the questions.
// The backup brings ninjarr.env, so the login is the one it had.
async function setupRestore() {
  const d = await api("/api/drive/setup").catch(() => ({})), files = d.files || [];
  const connect = label => `<button type="button" class="btn ${label === "Connect" ? "primary" : ""}" id="driveconnect">${label}</button>`;
  const body = d.auth ? `<h2>Connect Google Drive</h2>${driveSignin(d.auth)}`
    : !d.connected ? `<h2>Connect Google Drive</h2><p class="lead-s">Sign in with the Google account your old machine copied its backups to, through the same Google app it used. ninjarr only sees the files it put there.</p>${connect("Connect")}`
    : !files.length ? `<h2>No backups found</h2><p class="lead-s">This Google account has no ninjarr backups in its <b>ninjarr-backups</b> folder. Maybe they're on another account?</p>${connect("Use another account")}`
    : `<h2>Pick a backup</h2>
        <div class="picks">${files.map((x, i) => `<label><input type="radio" name="bk" value="${esc(x.name)}"${i ? "" : " checked"}><span>${esc(when(x.mtime))}</span>${i ? "" : pill("newest")}</label>`).join("")}</div>
        ${field("Passphrase for the backups on Drive", `<input type="password" id="drivepw" autocomplete="off">`)}
        <p class="lead-s">Every app comes back as it was in that backup: settings, library, watch history, and the same login. This takes 5 to 15 minutes; the log shows here and in your terminal.</p>
        <div class="actions"><button type="button" class="btn primary big" id="restore">Restore my stack</button>${connect("Use another account")}</div><p class="result fail" id="rerr" role="alert"></p>`;
  setupFrame("Restore from Google Drive", "Your stack exactly as it was, from the encrypted copy your old machine kept on Google Drive.", `
    <section class="panel section">${body}${d.auth ? "" : driveApp(d.client_id)}</section><p class="note"><button class="linkbtn" id="tonew">Set up from scratch instead</button></p>`);
  $("#tonew").onclick = setupWizard;
  bindDrive(null, setupRestore);
  const go = $("#restore"), says = $("#rerr");
  if (go) go.onclick = () => {
    const name = $("[name=bk]:checked").value, passphrase = $("#drivepw").value;
    if (!passphrase && name.endsWith(".gpg")) { says.textContent = "Type the passphrase first."; return; }
    setupJob(go, says, "/api/drive/restore", { name, passphrase }, "Restoring your stack", "Done. Close this and sign in with the login from your backup.");
  };
}
