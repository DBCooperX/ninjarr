// Google Drive: an encrypted copy of every backup (lib/drive.sh); on Server, and in setup to bring a stack back.
// Connecting runs Google's sign-in through the host: Google sends the browser to 127.0.0.1 afterwards, which doesn't
// load on this device, and that page's address (it holds the sign-in code) is pasted back here.
"use strict";

const driveSignin = auth => `<ol class="steps-list">
    <li><a class="btn primary" href="${esc(auth.url)}" target="_blank" rel="noopener">Sign in with Google${icon("open")}</a> and allow access. ninjarr only gets to see the files it puts there.</li>
    <li>Your browser then ends on a page that doesn't load, at <code>127.0.0.1</code>. That's expected: copy that page's whole address from the address bar.</li>
    <li>Paste it here: <span class="paste"><input type="url" id="drivecode" placeholder="http://127.0.0.1:53682/?state=…&amp;code=…" aria-label="The page's address" autocomplete="off" spellcheck="false"><button type="button" class="btn primary" id="drivefinish">Finish</button></span></li>
  </ol>
  <p class="note">The link works until ${esc(when(auth.until))}. <button type="button" class="linkbtn" id="driveagain">Start over</button></p>`;

// Your own Google app: ninjarr signs in through it (lib/drive.sh). Shown when Connect is pressed.
const driveApp = (id = "") => `<div class="driveapp" id="driveapp" hidden>
    <p class="lead-s">ninjarr signs in through a Google app of your own. You make it once, free, in about 10 minutes.
      Without one it uses rclone's app, which every rclone user shares, and Google often turns copies away.</p>
    <details class="about"><summary>How to make your Google app</summary><ol class="steps-list">
      <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">Google Cloud${icon("open")}</a> and create a project, for example <b>ninjarr</b>.</li>
      <li>In <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">Google Drive API${icon("open")}</a>, press <b>Enable</b>.</li>
      <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noopener">Google Auth Platform${icon("open")}</a> and press <b>Get started</b>: name <b>ninjarr</b>, your email, audience <b>External</b>, then <b>Create</b>.</li>
      <li><b>Data Access</b> → <b>Add or remove scopes</b>: tick <code>…/auth/drive.file</code>, press <b>Update</b>, then <b>Save</b>.</li>
      <li><b>Branding</b>: fill in a home page and a privacy policy link (any page of yours; a free GitHub Pages site works), add its domain under <b>Authorized domains</b>, then <b>Save</b>.</li>
      <li><b>Audience</b> → <b>Publish app</b>. Left in testing, Google signs ninjarr out every 7 days.</li>
      <li><b>Clients</b> → <b>Create client</b>, type <b>Desktop app</b>, then <b>Create</b>. Paste the Client ID and Client secret below.</li>
    </ol><p class="note">At the sign-in Google may say it hasn't verified the app. It's yours, so press <b>Advanced</b>, then <b>Go to ninjarr</b>.</p></details>
    ${field("Client ID", `<input type="text" id="driveid" value="${esc(id)}" placeholder="123456789012-abc….apps.googleusercontent.com" autocomplete="off" spellcheck="false">`)}
    ${field("Client secret", `<input type="password" id="drivesecret" placeholder="${id ? "kept, type to change" : "GOCSPX-…"}" autocomplete="off">`)}
    <div class="actions"><button type="button" class="btn primary" id="driveappgo">Continue to Google's sign-in</button></div>
  </div>`;

function drivePanel(d, auth) {
  const head = `<h3 class="sub">Google Drive</h3>`;
  if (auth) return head + driveSignin(auth);
  if (!d) return head + lines([line({ title: "Keep a copy of every backup on your Google Drive", right: `<button class="btn" id="driveconnect">Connect</button>`,
    text: "Encrypted with a passphrase only you have. If this machine is lost, your setup isn't." })]) + driveApp();
  const state = d.ok === true ? `<span class="good">Every backup is copied there${d.encrypted ? ", encrypted" : ""}.</span> The last copy is from ${esc(whenIn(d.last_ok))}.`
    : d.ok === false ? `<span class="meh">The last copy failed: ${esc(d.message)}</span>${d.last_ok ? ` The last good one is from ${esc(whenIn(d.last_ok))}.` : ""}`
    : `Connected. The next backup is copied there${d.encrypted ? ", encrypted" : ""}.`;
  return `${head}${lines([
      line({ title: `Connected <span class="meta small">folder ${esc(d.folder)}${d.client_id ? " · your own Google app" : ""}</span>`, text: state,
        right: `${d.has_passphrase ? `<button class="btn quiet small" id="drivepass">Passphrase</button>` : ""}<button class="btn plain danger small" id="driveoff">Disconnect</button>` }),
      d.client_id ? "" : line({ title: "Signs in through rclone's shared Google app", status: "warn",
        text: "Every rclone user shares it, so Google often turns copies away. Your own Google app fixes that. Copies made so far stay in the folder, but ninjarr won't see them after the switch.",
        right: `<button class="btn small" id="driveconnect">Use your own app</button>` }),
      ...d.files.map(x => line({ title: `${esc(when(x.mtime))} <span class="meta small">on Drive</span>`, right: `<button class="btn plain danger small" data-drive-restore="${esc(x.name)}" data-when="${esc(when(x.mtime))}">Restore</button>` }))])}
    ${d.client_id ? "" : driveApp()}
    ${d.has_passphrase ? `<p class="note">Restoring a copy from Drive needs its passphrase. Keep it in your password manager: on a new machine it's the only way to open them.</p>` : ""}`;
}

// AFTER: what to do once something changed (load the page again)
function bindDrive(d, after) {
  const on = (id, act) => { const b = $(`#${id}`); if (b) b.onclick = () => act(b); };
  const connect = async () => { if (!(await quietJob("drive-connect"))) toast("Couldn't start Google's sign-in. See .ninjarr-backup.log on the machine.", "fail"); after(); };
  on("driveconnect", () => { const f = $("#driveapp"); f.hidden = false; $("#driveid").focus(); });
  on("driveappgo", async b => {
    b.disabled = true; b.textContent = "Starting…";
    const r = await api("/api/drive/app", { method: "POST", body: { client_id: $("#driveid").value, client_secret: $("#drivesecret").value } }).catch(() => ({ ok: false }));
    if (!r.ok) { b.disabled = false; b.textContent = "Continue to Google's sign-in"; toast(r.message || "That didn't work.", "fail"); return; }
    connect();
  });
  on("driveagain", connect);
  on("drivefinish", async b => {
    const url = $("#drivecode").value.trim();
    if (!url) { toast("Paste the address from after the sign-in first.", "fail"); return; }
    b.disabled = true;
    const r = await api("/api/drive/code", { method: "POST", body: { url } }).catch(() => ({ ok: false }));
    b.disabled = false;
    if (!r.ok) { toast(r.message || "That didn't work.", "fail"); return; }
    openJob(r.id, "Connecting Google Drive", after);
    if ($("#jobpill")) watchJobs();
  });
  on("drivepass", async () => {
    const r = await api("/api/drive/passphrase").catch(() => ({}));
    await ask({ title: "Passphrase for the backups on Drive", ok: "Done",
      body: `${r.passphrase || "?"}\n\nRestoring a copy from Google Drive needs it. Without it they can't be opened, so keep it in your password manager.` });
  });
  on("driveoff", async () => {
    if (!(await ask({ title: "Disconnect Google Drive?", ok: "Disconnect", danger: true,
      body: "New backups stay on this machine only. The copies already on Drive stay there, and the passphrase stays in ninjarr.env." }))) return;
    const ok = await quietJob("drive-off");
    toast(ok ? "Google Drive disconnected" : "Couldn't disconnect.", ok ? "ok" : "fail");
    after();
  });
  document.querySelectorAll("[data-drive-restore]").forEach(b => b.onclick = async () => {
    if (await ask({ title: `Restore the backup from ${b.dataset.when}?`, ok: "Restore", danger: true,
      body: "It's downloaded from Google Drive and decrypted, then every app goes back to that moment. Your current data is kept on the VM. The stack, Dojo included, restarts for a minute or two." }))
      runJob(`restore-drive ${b.dataset.driveRestore}`);
  });
}
