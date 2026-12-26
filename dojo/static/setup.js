// First-run setup: a new stack, or one restored from its backup on Google Drive.
"use strict";

const STEPS = [["login", "Login"], ["usenet", "Usenet"], ["indexers", "Indexers"], ["language", "Language"], ["extras", "Extras"], ["build", "Build"]];
// A reload in the middle of setup keeps the answers in this tab, but never a password, key or address that holds one
const SECRETS = /^(admin_password|password|apikey|opensubtitles_pass|iptv_pass|iptv_url|iptv_epg_url|discord_webhook)$/;
const keepAnswers = c => { try { sessionStorage.setItem("setup", JSON.stringify(c, (k, v) => SECRETS.test(k) ? undefined : v)); } catch (_) {} };
const keptAnswers = () => { try { return JSON.parse(sessionStorage.getItem("setup")); } catch (_) { return null; } };
async function setupWizard() {
  const [s] = await Promise.all([api("/api/settings"), loadCatalog()]);
  const kept = keptAnswers(); Object.assign(s, kept);
  const f = settingsForm(s);
  const bodies = { login: plainSection(f.login), usenet: plainSection(f.usenet), indexers: plainSection(f.indexers), language: plainSection(f.language),
    extras: plainSection(f.subtitles) + plainSection(f.livetv) + plainSection(f.remote), build: `<section class="section"><h2>Ready to build</h2>
      <p class="lead-s">ninjarr saves your answers, downloads the apps (about 5 GB the first time) and connects them. This takes 5 to 15 minutes; the log shows here and in your terminal.</p>
      <p class="result fail" id="berr"></p><button type="button" class="btn primary" id="build">Build my stack</button><p></p></section>` };
  document.title = "Set up ninjarr · Dojo";
  app.innerHTML = `<div class="setupwrap">${brand()}<h1>Set up ninjarr</h1>
    <p class="lead">Six short steps. Test each login as you go; nothing is applied until you build.</p>
    ${kept ? `<p class="small">Your answers from before the reload are still here. Type the passwords and keys again.</p>` : ""}
    <p class="small muted fromdrive">Moving to a new machine? <a href="#" id="fromdrive">Restore a backup from Google Drive</a> instead.</p>
    <div class="steps">${STEPS.map(([id, n], i) => `<span data-s="${id}">${i + 1}. ${n}</span>`).join("")}</div>
    <form id="wf">${STEPS.map(([id]) => `<div data-step="${id}" class="hidden">${bodies[id]}</div>`).join("")}</form>
    <div class="nav-steps"><button class="btn" id="back">Back</button><button class="btn primary" id="next">Next</button></div></div>`;
  const root = $("#wf");
  bindForm(root);
  if (!s.indexers.length) $("#indexers", root).insertAdjacentHTML("beforeend", indexerEntry({}));
  root.addEventListener("input", () => keepAnswers(collect(root)));
  root.addEventListener("change", () => keepAnswers(collect(root)));
  let i = 0;
  const check = id => {
    const v = n => ($(`[name=${n}]`, root) || {}).value || "";
    if (id === "login") {
      if (!/^[A-Za-z0-9._-]+$/.test(v("admin_user"))) return "The username can have letters, digits, dot, dash and underscore.";
      const no = passwordProblem(v("admin_password")); if (no) return no;
    }
    if (id === "usenet" && !root.querySelector("[data-provider] [name=host]").value.trim()) return "Add your usenet provider's server.";
    // a secret that's missing: open its entry and put the cursor there
    const missing = (list, name) => { const e = [...root.querySelectorAll(list)].find(e => name(e) && !$("[type=password]", e).value);
      if (e) { e.open = true; $("[type=password]", e).focus(); } return e && name(e); };
    const val = (e, n) => $(`[name=${n}]`, e).value.trim();
    const pass = id === "usenet" && missing("[data-provider]", e => val(e, "username") && val(e, "host"));
    if (pass) return `Type the password for ${pass}.`;
    const key = id === "indexers" && kept && missing("[data-indexer]", e => val(e, "url") && (val(e, "name") || val(e, "url")));
    if (key) return `Type the API key for ${key} again.`;
    return "";
  };
  const show = () => {
    STEPS.forEach(([id], n) => {
      $(`[data-step=${id}]`, root).classList.toggle("hidden", n !== i);
      const tag = $(`[data-s=${id}]`); n === i ? tag.setAttribute("aria-current", "step") : tag.removeAttribute("aria-current");
      tag.classList.toggle("done", n < i);
    });
    $("#back").style.visibility = i ? "visible" : "hidden";
    $("#next").classList.toggle("hidden", i === STEPS.length - 1);
    window.scrollTo(0, 0);
  };
  $("#back").onclick = () => { i = Math.max(0, i - 1); show(); };
  $("#next").onclick = () => {
    const err = check(STEPS[i][0]);
    if (err) { toast(err, "fail"); return; }
    document.querySelectorAll(".toast.t-fail").forEach(t => t.remove());
    i = Math.min(STEPS.length - 1, i + 1); show();
  };
  $("#fromdrive").onclick = e => { e.preventDefault(); setupRestore(); };
  $("#build").onclick = async () => {
    $("#build").disabled = true; $("#berr").textContent = "";
    const r = await api("/api/settings", { method: "POST", body: collect(root) });
    if (!r.ok) { $("#berr").textContent = r.message; $("#build").disabled = false; return; }
    sessionStorage.removeItem("setup");
    openJob(r.id, "Building your stack", st => {
      $("#build").disabled = false;
      if (st === "ok") {
        $("#jobstate").innerHTML = `<span class="state-ok">Done. Close this and sign in with the login you just chose.</span>`;
        $("#jobclose").onclick = () => { $("#jobdlg").close(); boot(); };
      }
    });
  };
  show();
}

// First-run setup on a new machine: everything back from a backup on Google Drive (lib/drive.sh)
// instead of the questions. The backup brings ninjarr.env, so the login is the one it had.
async function setupRestore() {
  const d = await api("/api/drive/setup").catch(() => ({}));
  const files = d.files || [];
  document.title = "Restore from Google Drive · Dojo";
  const body = d.auth ? `<h2>Connect Google Drive</h2>${driveSignin(d.auth)}`
    : !d.connected ? `<h2>Connect Google Drive</h2>
        <p class="lead-s">Sign in with the Google account your old machine copied its backups to. ninjarr only sees the files it put there.</p>
        <button type="button" class="btn primary" id="driveconnect">Connect</button><p></p>`
    : !files.length ? `<h2>No backups found</h2>
        <p class="lead-s">This Google account has no ninjarr backups in its <b>ninjarr-backups</b> folder. Maybe they're on another account?</p>
        <button type="button" class="btn" id="driveconnect">Use another account</button><p></p>`
    : `<h2>Pick a backup</h2>
        <div class="panel"><ul class="list blist">${files.map((x, i) => `<li><label class="pick"><input type="radio" name="bk" value="${esc(x.name)}"${i ? "" : " checked"}>
          <span class="when">${esc(when(x.mtime))}</span>${i ? "" : `<span class="size">newest</span>`}</label></li>`).join("")}</ul></div>
        <label class="field" style="margin-top:16px"><span>Passphrase for the backups on Drive</span><input type="password" id="drivepw" autocomplete="off"></label>
        <p class="lead-s">Every app comes back as it was in that backup: settings, library, watch history, and the same login. This takes 5 to 15 minutes; the log shows here and in your terminal.</p>
        <p class="result fail" id="rerr"></p><button type="button" class="btn primary" id="restore">Restore my stack</button>
        <a href="#" id="driveagain2" class="muted small" style="margin-left:12px">Use another account</a><p></p>`;
  app.innerHTML = `<div class="setupwrap">${brand()}<h1>Restore from Google Drive</h1>
    <p class="lead">Your stack exactly as it was, from the encrypted copy your old machine kept on Google Drive.</p>
    <section class="section drive">${body}</section>
    <p class="small"><a href="#" id="tonew" class="muted">Set up from scratch instead</a></p></div>`;
  $("#tonew").onclick = e => { e.preventDefault(); setupWizard(); };
  driveWire(null, setupRestore);
  const again2 = $("#driveagain2");
  if (again2) again2.onclick = async e => { e.preventDefault(); await quietJob("drive-connect"); setupRestore(); };
  const go = $("#restore");
  if (go) go.onclick = async () => {
    const name = (document.querySelector("[name=bk]:checked") || {}).value, passphrase = $("#drivepw").value;
    $("#rerr").textContent = "";
    if (!passphrase && name.endsWith(".gpg")) { $("#rerr").textContent = "Type the passphrase first."; return; }
    go.disabled = true;
    const r = await api("/api/drive/restore", { method: "POST", body: { name, passphrase } }).catch(() => ({ ok: false }));
    if (!r.ok) { $("#rerr").textContent = r.message || "That didn't start."; go.disabled = false; return; }
    openJob(r.id, "Restoring your stack", st => {
      go.disabled = false;
      if (st === "ok") {
        $("#jobstate").innerHTML = `<span class="state-ok">Done. Close this and sign in with the login from your backup.</span>`;
        $("#jobclose").onclick = () => { $("#jobdlg").close(); boot(); };
      }
    });
  };
}
