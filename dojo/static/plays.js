// All plays: one row per time someone started something, searchable. People's and titles' pages show their share of it.
"use strict";

const PER_PAGE = 25;
const lengthOf = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`;
const playsOf = filter => api(`/api/watching/history?${new URLSearchParams(filter)}`);

async function watchHistory() {
  const d = await playsOf({ page: W.page, size: PER_PAGE, q: W.q, kind: W.kind, user: W.user, why: W.why });
  if (!d.ok) return d.message ? backLink() + noHistory(d.message) : null;
  const from = d.total ? (W.page - 1) * PER_PAGE + 1 : 0, to = Math.min(d.total, W.page * PER_PAGE);
  return `${backLink()}<div class="filters">
      <input type="search" id="hq" placeholder="Search titles, people, players" value="${esc(W.q)}" aria-label="Search" data-typed>
      <select id="huser" aria-label="Person"><option value="">Everyone</option>${d.users.map(u => `<option ${u === W.user ? "selected" : ""}>${esc(u)}</option>`).join("")}</select>
      ${seg("data-hkind", W.kind, [["", "All"], ["episode", "Episodes"], ["movie", "Movies"], ["channel", "Live TV"]], "Kind")}
      ${W.why ? `<button class="btn tint small" id="hwhy" title="Show all plays">Converted: ${esc(W.why)}${icon("close")}</button>` : ""}
    </div>
    ${playsTable(d.rows)}
    <div class="pager"><span class="muted small">${from}–${to} of ${d.total}</span>
      <div class="actions"><button class="btn quiet small" data-hpage="${W.page - 1}" ${W.page <= 1 ? "disabled" : ""}>Newer</button>
      <button class="btn quiet small" data-hpage="${W.page + 1}" ${to >= d.total ? "disabled" : ""}>Older</button></div></div>
    <p class="note">One row per play: each time someone started something. <b>Reached</b> is how far into it they got. Open a row for the details: player and IP address, the file and what was sent to the player, audio, subtitles, and why Emby converted it.</p>`;
}

// the same table everywhere; a person's page leaves out the person, a title's page the title
function playsTable(rows, { noUser = false, noTitle = false } = {}) {
  if (!rows.length) return `<div class="empty"><h3>No plays</h3><p>Nothing matches these filters.</p></div>`;
  return `<div class="tablewrap panel"><table class="plays"><thead><tr><th>When</th>${noUser ? "" : "<th>Who</th>"}<th>What</th><th>Player</th><th>Picture · how it played</th><th>Time watched</th><th>Reached</th><th></th></tr></thead>
    <tbody>${rows.map(r => playRow(r, noUser, noTitle)).join("")}</tbody></table></div>`;
}
function playRow(r, noUser, noTitle) {
  const key = `${r.started}-${r.user}`, open = S.open.has(`play:${key}`), live = r.via === "livetv";
  const pct = r.runtime && r.position ? Math.min(100, Math.round(100 * r.position / r.runtime)) : null;
  const size = r.src_res ? `${esc(r.src_res)}${r.stream_res && r.stream_res !== r.src_res ? ` → ${esc(r.stream_res)}` : ""}` : esc(r.source || "");
  return `<tr class="hrow ${open ? "open" : ""}" data-hrow="${esc(key)}">
      <td class="t-when muted">${esc(when(r.started))}</td>
      ${noUser ? "" : `<td class="t-who">${avatar(r.user, r.user_id, "avatar sm")}${toPerson(r.user)}</td>`}
      <td class="t-what">${poster(r.group_id || r.item_id, "poster tiny", r.grp)}<span>${noTitle ? esc(r.title) : toTitle(r.grp, r.via, esc(r.title))}<small>${live ? "live TV" : esc(r.kind || "")}</small></span></td>
      <td class="t-player">${esc(r.client || r.device || "–")}${r.device && r.client && r.device !== r.client ? `<small>${esc(r.device)}</small>` : ""}</td>
      <td class="t-q ${size || r.method ? "" : "nil"}">${size || (r.method ? "" : "–")} ${howTag(r.method)}</td>
      <td class="t-w num">${lengthOf(r.watched)}</td>
      <td class="t-p ${pct == null ? "nil" : ""}">${pct != null ? `${meter(pct, "live")}<small>${pct}%</small>` : `<span class="muted">${live ? "live" : "–"}</span>`}</td>
      <td class="t-more"><button class="round" aria-expanded="${open}" aria-label="Details of this play">${icon("chev", "chev")}</button></td></tr>
    <tr class="hdet" ${open ? "" : "hidden"}><td colspan="${noUser ? 7 : 8}"><dl>${playDetails(r).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></td></tr>`;
}
const playDetails = r => [
  ["Started", when(r.started)], ["Stopped", when(r.last)], ["Time watched", lengthOf(r.watched)], ["Paused for", r.paused ? lengthOf(r.paused) : r.origin ? "–" : "0 min"],
  ["Player app", [r.client, r.app_version].filter(Boolean).join(" ")], ["Device", r.device], ["IP address", r.ip],
  ["The file", [r.src_res, r.src_codec, r.src_hdr].filter(Boolean).join(" · ")], ["Sent to the player", [r.stream_res, r.stream_codec].filter(Boolean).join(" · ")],
  ["Bitrate", r.bitrate ? `${(r.bitrate / 1000).toFixed(1)} Mbit/s` : ""], ["Audio", r.audio], ["Subtitles", r.subtitles],
  ["How it played", r.method ? `${howWords(r.method).short}: ${howWords(r.method).long}` : ""], ["Why Emby converted it", r.reasons], ["IPTV login", r.login],
  ["Recorded", r.origin === "emby-log" ? "from Emby's activity log (start and stop only)" : "by Dojo"],
].filter(([, v]) => v);

function bindPlays(el, reload) {
  // what's searched for is part of the address, so a reload or a copied link shows the same
  const filter = f => {
    Object.assign(W, { page: 1 }, f);
    S.at = atPlays({ user: W.user, kind: W.kind, q: W.q, why: W.why, page: W.page > 1 ? W.page : "" });
    history.replaceState(history.state, "", `#${S.at}`);
    reload();
  };
  // a play opens to its details: the whole row for a mouse, its last button for the keyboard
  el.querySelectorAll("[data-hrow]").forEach(r => r.onclick = e => {
    if (e.target.closest("a")) return;
    const key = `play:${r.dataset.hrow}`, on = !S.open.delete(key);
    if (on) S.open.add(key);
    r.nextElementSibling.hidden = !on; r.classList.toggle("open", on); $("button", r).setAttribute("aria-expanded", on);
  });
  el.querySelectorAll("[data-hkind]").forEach(b => b.onclick = () => filter({ kind: b.dataset.hkind }));
  el.querySelectorAll("[data-hpage]").forEach(b => b.onclick = () => { filter({ page: +b.dataset.hpage }); window.scrollTo(0, 0); });
  const user = $("#huser", el), why = $("#hwhy", el), q = $("#hq", el);
  if (user) user.onchange = () => filter({ user: user.value });
  if (why) why.onclick = () => filter({ why: "" });
  if (q) { let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => filter({ q: q.value }), 350); }; }
}
