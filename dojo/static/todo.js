// The to-do list: everything that waits for you, from every page, each with the button that deals with it.
// Home shows all of it, each page its own share at the top, the menu a count per page.
// What fixes itself (AIOStreams' replacements, Sonarr and Radarr looking again) and what only a player's own
// app can change (its quality setting) never goes on it.
"use strict";

async function collectTodos() {
  const [health, home, files, versions] = await Promise.all([api("/api/health"), api("/api/home"), api("/api/filecheck"), api("/api/versions")]
    .map(p => p.then(d => d.ok === false ? null : d).catch(() => null)));
  // what couldn't be looked at just now: without it, "all good" would be a guess
  const unseen = [[health, "your apps"], [home, "stuck imports"], [files, "damaged copies", "viewer reports"], [versions, "updates"]].filter(([d]) => !d).flatMap(([, ...names]) => names);
  const stuck = ((home && home.stuck) || []).map(r => [r, importInfo(r)]).filter(([, x]) => !x.fine);
  const list = [
    ...stuck.map(([r, x]) => ({ page: "library", icon: "inbox", title: `${toStory(r.title)} isn't moving into the library`, detail: esc(x.detail), actions: fixButton(x.fix) })),
    ...(files ? copyTodos(files) : []),
    ...checkTodos((health && health.checks) || [], stuck.length),
    ...(versions && versions.update_available === true ? [updateTodo(versions.news || {})] : []),
  ].sort((a, b) => (b.tone === "fail") - (a.tone === "fail"));      // what's broken first
  S.todo = { list, health, home, files, versions, unseen };
  setBadges(list);
  return S.todo;
}
// copies that are damaged, or that a viewer says are the wrong ones, as far as they wait for a person
function copyTodos(d) {
  const item = (icon, title, detail, actions = "") => ({ page: "library", icon, title, detail, actions });
  const replace = (job, r, why) => `<button class="btn tint" data-qjob="${job} ${esc(r.id)}" data-what="${esc(r.title)}" data-file="${esc(r.file)}" ${r.scope ? `data-scope="${esc(r.scope)}"` : ""} title="${why}">Replace</button>`;
  const keep = (job, r, why) => `<button class="btn quiet" data-qjob="${job} ${esc(r.id)}" title="${why}">Keep</button>`;
  const held = d.paused === "off" ? "you asked to decide yourself (Settings → Damaged copies)" : "today's automatic replacements are used up";
  const noRecord = new Map((d.events || []).filter(e => e.state === "manual").map(e => [e.title, e]));      // one line per title, not per file
  return [
    ...(d.reports || []).filter(r => r.status === "waiting").map(r => item("flag", `Is ${toStory(r.title)} the right ${/S\d\dE\d\d/.test(r.title) ? "episode" : "movie"}?`,
      `${esc(r.name)} says it's the wrong one${r.note ? `: “${esc(r.note)}”` : ""}. Only a person can tell: play a minute of it.`,
      replace("report-replace", r, "Blocklist this release and fetch another") + keep("report-dismiss", r, "It's the right one: leave it"))),
    ...(d.review || []).filter(r => r.check === "unclear" || r.check === "damaged").map(r => item("broken", `${toStory(r.title)} ${r.check === "damaged" ? "is damaged" : "may be damaged"}`,
      r.check === "damaged" ? `It broke while playing and again when read from start to end. It isn't replaced automatically because ${held}. Replace fetches another copy now.`
        : "It broke while playing, and reading the whole file couldn't finish (Emby busy or away). Replace fetches another copy; Keep leaves it.",
      replace("replace-file", r, `Blocklist this release in ${arr(r.app).name} and fetch another`) + keep("keep-file", r, "It plays fine: leave it"))),
    ...[...noRecord.values()].map(e => item("broken", `Pick another copy of ${toStory(e.title)}`,
      `It's damaged, and ${arr(e.app).name} has no record of grabbing it, so ninjarr can't swap it by itself. In ${arr(e.app).name}, use Interactive Search on it.`,
      fixButton({ open: arr(e.app).port, label: `Open ${arr(e.app).name}` }))),
    ...(d.aio ? d.aio.repairs : []).filter(r => r.state === "failed").map(r => item("broken", `${toStory(r.name)} couldn't be replaced`,
      `It's damaged and no other copy was found${r.error ? ` (${esc(r.error)})` : ""}. Search for it again in Sonarr or Radarr.`)),
  ];
}
// the health checks that aren't fine, except what the lines above already say with their own buttons
const checkTodos = (checks, stuck) => checks.filter(c => (c.status === "fail" || c.status === "warn") && c.label !== "Damaged copies" && !(c.label === "Broken file names" && stuck))
  .map(c => ({ page: c.group === "Server" ? "server" : "home", icon: c.group === "Server" ? "server" : "apps", tone: c.status, title: esc(c.todo || c.label), detail: esc(c.detail || ""), actions: fixButton(c.fix) }));
const updateTodo = news => ({ page: "server", icon: "tag", update: true, title: ["ninjarr", esc(news.version || ""), "is ready"].filter(Boolean).join(" "),
  detail: `${news.changes ? plural(news.changes.length, "change") + ". " : ""}A backup is made first; streams stop for a minute or two.`, actions: `<button class="btn primary" data-job="update">Update</button>` });

// the counts in the menu and on the browser's tab
function setBadges(list) {
  document.querySelectorAll(".rail [data-badge]").forEach(b => {
    const n = b.dataset.badge === "home" ? 0 : list.filter(t => t.page === b.dataset.badge).length;
    b.hidden = !n; b.textContent = n;
  });
  if ($("#ptitle")) titled($("#ptitle").textContent);
}
const PAGE_OF = { library: "Library", server: "Server", home: "Apps" };
// WHERE: also say which page each one belongs to (Home shows them all)
const todoList = (list, where = false) => !list.length ? "" : `<div class="todo panel">${list.map(t => `<div class="line ${t.tone || ""}"><span class="tile">${icon(t.icon)}</span>
    <div><h3>${t.title}${where ? `<span class="where">${PAGE_OF[t.page]}</span>` : ""}</h3>${t.detail ? `<p>${t.detail}</p>` : ""}</div>
    ${t.actions ? `<div class="actions">${t.actions}</div>` : ""}</div>`).join("")}</div>`;
// the button that fixes a check: starts a job, opens a page of Dojo, or opens the app
function fixButton(f) {
  if (!f) return "";
  if (f.job) return `<button class="btn" data-job="${esc(f.job)}">${esc(f.label)}</button>`;
  if (f.go) return `<button class="btn" data-goto="${esc(f.go)}">${esc(f.label)}</button>`;
  if (f.open) return `<a class="btn" href="${esc(lanUrl(f.open) + (f.path || ""))}" target="_blank" rel="noopener">${esc(f.label)}${icon("open")}</a>`;
  return "";
}

// A download Sonarr or Radarr finished but didn't import, in words, and where ninjarr's fix for broken file
// names is with it (lib/namefix.sh). FINE: it's on its way, nothing to do.
function importInfo(r) {
  const { name, port } = arr(r.app), one = r.files === 1, them = one ? "it" : "them";
  const what = `${name} · ${r.files} ${one ? "file" : r.app === "radarr" ? "files" : "episodes"}`;
  const ago = m => m < 1 ? "under a minute" : m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
  const look = { open: port, path: "/activity/queue", label: `Open ${name}` };
  switch (r.state) {
    case "broken":
      return { detail: `${what} · some file names are broken, so ${name} can't import ${them}. ninjarr imports ${them} by hand ${r.fix_in_min > 0 ? `in about ${ago(r.fix_in_min)}` : "at its next check"}.`,
        fix: { job: "fix-imports", label: "Fix now" } };
    case "linked":
      return { detail: `${what} · ninjarr put ${r.linked === 1 ? "the file" : `${r.linked} files`} in the library by hand and is waiting for ${name} to pick ${them} up. The download leaves the queue by itself.` };
    case "gaveup":
      return { detail: `${what} · some files never showed up in ${name}. Use Manual Import there, or remove it from the queue with "Blocklist release" ticked.`, fix: look };
    case "names-ok":
      if ((r.age_min || 0) < 30) return { fine: true };
      return { detail: `${what} · stuck for ${ago(r.age_min)}. Its file names are fine, so it's something else${r.why ? `: ${r.why}` : `, ${name}'s queue says what`}.`, fix: look };
    default:
      return { fine: true };
  }
}

// ───────────────────────── the buttons in a to-do list, and the same ones anywhere else on a page
function bindActions(el, reload) {
  const each = (attr, act) => el.querySelectorAll(`[data-${attr}]`).forEach(b => b.onclick = () => act(b));
  each("job", async b => {
    const v = S.todo && S.todo.versions, news = v && v.update_available === true && v.news;
    if (b.dataset.job === "update" && news) {
      const to = news.version && news.version !== v.ninjarr ? ` to ${news.version}` : "";
      if (!(await ask({ title: `Update ninjarr${to}?`, ok: "Update",
          body: `${plural(news.changes.length, "change")}${news.apps.length ? `, ${plural(news.apps.length, "app")} on a new version` : ""}. A backup is made first, so you can go back with Restore. Streams stop for a minute or two while the apps restart.` }))) return;
    }
    runJob(b.dataset.job);
  });
  each("goto", b => go(b.dataset.goto));
  each("qjob", async b => {
    const { what, file, scope, qjob } = b.dataset, replaces = /replace/.test(qjob);
    const more = { season: " The viewer asked for the whole season, so all of its files go.", series: " The viewer asked for the whole series, so all of its files go." }[scope] || "";
    if (replaces && !(await ask({ title: `Replace ${what}?`, ok: "Replace", danger: true,
        body: `${file ? `${file}\n\n` : ""}This copy is deleted and its release never picked again. Sonarr or Radarr then looks for another one; until it's found, nobody can watch it.${more}` }))) return;
    b.parentNode.querySelectorAll("button").forEach(x => x.disabled = true);
    const done = await quietJob(qjob);
    if (done) toast(replaces ? "Blocklisted; another copy is on its way." : "Kept.");
    else toast("That didn't go through. Try again in a minute.", "fail");
    reload && reload();
  });
  each("details", async b => {
    const d = await api(`/api/reports/${b.dataset.details}/details`).catch(() => ({}));
    if (d.ok) copyText(d.text, "Copied. Paste it wherever you ask for help.");
    else toast(d.message || "Couldn't load the details.", "fail");
  });
  each("help", b => showHelp(b.dataset.help));
}

// ───────────────────────── "?" next to a heading: how a part of Dojo works, in a panel instead of on the page every visit
const helpBtn = key => `<button type="button" class="help" data-help="${key}" aria-label="How this works" title="How this works">?</button>`;
function showHelp(key) {
  const [title, body] = HELP[key], d = $("#helpdlg");
  $("#helptitle").textContent = title; $("#helpbody").innerHTML = body;
  $("#helpclose").onclick = () => d.close();
  d.onclick = e => { if (e.target === d) d.close(); };
  d.showModal();
}
const HELP = {
  checks: ["How damaged copies are found", `<p>Some copies on usenet are damaged: they skip, stop early or jump to the end. ninjarr finds them in these ways and has Sonarr or Radarr fetch a working copy, so you don't have to.</p>
    <h4>Full check, by AIOStreams</h4><p>Asks your usenet providers for every part of each release. Finds damage anywhere in a release, even in parts nobody has watched yet. New releases are checked often, ones older than a month once a month.</p>
    <h4>While playing, by ninjarr</h4><p>Some releases have every part on usenet, yet one part holds zeros, or pieces that don't fit together, so the video breaks at the same spot. ninjarr reads AIOStreams' log every 5 minutes and finds the file it was serving.</p>
    <h4>Then a full read</h4><p>A break while playing can be a one-off, so ninjarr then reads that whole file through Emby's own player, one file at a time and only while nobody watches. Only if the video breaks there too is the release replaced (at most 10 a day). If it plays through, it stays. If it can't finish, it waits for you under Needs you.</p>
    <h4>Reports from viewers</h4><p>The people who watch can report a title on the Report a problem page (Settings → Report a problem). ninjarr checks the file and replaces it when it's damaged; a wrong movie or episode waits for you.</p>`],
};
