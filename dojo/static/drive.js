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

function drivePanel(d, auth) {
  const head = `<h3 class="sub">Google Drive</h3>`;
  if (auth) return head + driveSignin(auth);
  if (!d) return head + lines([line({ title: "Keep a copy of every backup on your Google Drive", right: `<button class="btn" id="driveconnect">Connect</button>`,
    text: "Encrypted with a passphrase only you have. If this machine is lost, your setup isn't." })]);
  const state = d.ok === true ? `<span class="good">Every backup is copied there${d.encrypted ? ", encrypted" : ""}.</span> The last copy is from ${esc(whenIn(d.last_ok))}.`
    : d.ok === false ? `<span class="meh">The last copy failed: ${esc(d.message)}</span>${d.last_ok ? ` The last good one is from ${esc(whenIn(d.last_ok))}.` : ""}`
    : `Connected. The next backup is copied there${d.encrypted ? ", encrypted" : ""}.`;
  return `${head}${lines([
      line({ title: `Connected <span class="meta small">folder ${esc(d.folder)}</span>`, text: state,
        right: `${d.has_passphrase ? `<button class="btn quiet small" id="drivepass">Passphrase</button>` : ""}<button class="btn plain danger small" id="driveoff">Disconnect</button>` }),
      ...d.files.map(x => line({ title: `${esc(when(x.mtime))} <span class="meta small">on Drive</span>`, right: `<button class="btn plain danger small" data-drive-restore="${esc(x.name)}" data-when="${esc(when(x.mtime))}">Restore</button>` }))])}
    ${d.has_passphrase ? `<p class="note">Restoring a copy from Drive needs its passphrase. Keep it in your password manager: on a new machine it's the only way to open them.</p>` : ""}`;
}

// AFTER: what to do once something changed (load the page again)
function bindDrive(d, after) {
  const on = (id, act) => { const b = $(`#${id}`); if (b) b.onclick = () => act(b); };
  const connect = async () => { if (!(await quietJob("drive-connect"))) toast("Couldn't start Google's sign-in. See .ninjarr-backup.log on the machine.", "fail"); after(); };
  on("driveconnect", b => { b.disabled = true; b.textContent = "Starting…"; connect(); });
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
