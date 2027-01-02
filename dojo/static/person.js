// A person: what they watch, when and on what, and what became of their requests.
"use strict";

const dayOf = t => new Date(t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
async function watchPerson() {
  const win = watchPeriod(), span = spanOf(win);
  const [d, plays] = await Promise.all([api(`/api/watching/person?${new URLSearchParams({ user: W.person, window: win })}`), playsOf({ user: W.person, size: 10 }).catch(() => ({}))]);
  if (!d.ok) return d.message ? backLink() + noHistory(d.message) : null;
  const P = d.totals, R = d.requests;
  const inSpan = `<span class="muted">· ${span}</span>`, allTime = `<span class="muted">· all time</span>`;
  return `${backLink()}
    <div class="hero">${avatar(d.user, d.user_id, "avatar xl")}<div><h2>${esc(d.user)}</h2>
      <p class="muted">${d.first ? `First play ${esc(dayOf(d.first))} · latest ${esc(whenIn(d.last))}${win !== "all" ? ` · ${hrs(d.hours_ever)} in all` : ""}` : ""}</p></div></div>
    ${stats([
      [hrs(P.hours), `watched in ${span}`],
      [P.plays, `${P.plays === 1 ? "time" : "times"} something was played${P.titles ? ` · ${plural(P.titles, "different title")}` : ""}`],
      P.finished_pct != null ? [`${P.finished_pct}%`, "of episodes and movies watched to the end", { pct: P.finished_pct }] : ["–", "of episodes and movies watched to the end"],
      P.plays ? [`${P.transcode_pct}%`, "of the time Emby had to convert", { pct: P.transcode_pct, tone: P.transcode_pct >= 30 ? "meh" : "" }] : ["–", "of the time Emby had to convert"]])}
    ${d.recent.length ? `${sec("Recently watched")}<div class="strip">${d.recent.map(x => `<div>${poster(x.art, "poster", x.grp)}<b>${toTitle(x.grp, x.via, esc(x.title))}</b><small>${esc(when(x.when))}</small></div>`).join("")}</div>` : ""}
    <div class="cols roomy">
      <section>${sec(`Most watched ${inSpan}`)}<div class="panel pad">${d.top.length ? hbars(d.top, x => x.hours, x => `${poster(x.art, "poster tiny", x.name)}${toTitle(x.name, x.via)}`) : `<p class="muted small">Nothing in this period.</p>`}</div></section>
      <section>${sec(`When ${inSpan}`)}<div class="panel pad">${heatGrid(d.heat)}<p class="cap">The brighter a square, the more was watched in that hour of that weekday.</p></div></section>
      <section>${sec(`Players ${allTime}`)}<div class="tablewrap panel"><table class="cards"><thead><tr><th>Player</th><th>Plays</th><th>Hours</th><th>Latest</th></tr></thead><tbody>
        ${d.players.map(x => `<tr><td class="c-title">${esc(x.player)}${x.device && x.device !== x.player ? ` <span class="meta small">${esc(x.device)}</span>` : ""}</td><td class="num" data-l="Plays">${x.plays}</td><td class="num" data-l="Hours">${hrs(x.hours)}</td><td class="muted" data-l="Latest">${esc(when(x.last))}</td></tr>`).join("")}</tbody></table></div></section>
      <section>${sec(`Watched from ${allTime}`)}${d.ips.length ? `<div class="tablewrap panel"><table class="cards"><thead><tr><th>IP address</th><th>Plays</th><th>Latest</th></tr></thead><tbody>
        ${d.ips.map(x => `<tr><td class="c-title"><span class="mono">${esc(x.ip)}</span> <span class="meta small">${esc(x.player)}</span></td><td class="num" data-l="Plays">${x.plays}</td><td class="muted" data-l="Latest">${esc(when(x.last))}</td></tr>`).join("")}</tbody></table></div>` : `<div class="panel pad"><p class="muted small">None recorded yet.</p></div>`}</section>
    </div>
    ${R.n ? `${sec("Requests")}${lines(R.latest.map(x => line({ title: toStory(x.title), right: `<span class="muted small">${esc(dayOf(x.when))}</span>${x.watched ? pill("watched", "good") : x.ready ? pill("not watched yet") : pill("not in the library yet", "meh")}` })))}
      <p class="note">${esc(d.user)} asked for ${plural(R.n, "title")} in Seerr · ${R.ready} ${R.ready === 1 ? "is" : "are"} in the library · ${R.watched} of ${R.ready === 1 ? "it" : "those"} watched${R.ready ? ` (${Math.round(100 * R.watched / R.ready)}%)` : ""}</p>` : ""}
    ${sec(`Latest plays ${allTime}`, `<a href="#${esc(atPlays({ user: d.user }))}">All of ${esc(d.user)}'s plays ${icon("go")}</a>`)}
    ${plays.ok ? playsTable(plays.rows, { noUser: true }) : ""}`;
}
