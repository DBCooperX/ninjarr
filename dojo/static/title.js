// A title's story across the apps: asked for, picked, arrived, watched, broke, reported, replaced; and who watched it.
"use strict";

// Any title, watched or not, by whatever name it was asked for; the address then becomes the name it's filed under
async function watchTitle() {
  const d = await api(`/api/title?${new URLSearchParams({ name: W.grp, via: W.via })}`);
  if (!d.ok) return null;
  if (d.grp !== W.grp) { W.grp = d.grp; S.at = atTitle(d.grp, W.via); history.replaceState(history.state, "", `#${S.at}`); titled(d.grp); }
  const w = d.watched, live = d.kind === "channel", T = w && w.totals, art = d.art || (w && w.art);
  const plays = w ? await playsOf({ grp: d.grp, size: 15, kind: W.via === "livetv" ? "channel" : "" }).catch(() => ({})) : {};
  const about = T ? [`Played <b>${T.plays}</b> ${T.plays === 1 ? "time" : "times"}`, `<b>${hrs(T.hours)}</b> watched`, `by <b>${T.viewers}</b> ${T.viewers === 1 ? "person" : "people"}`,
      T.first && `First watched ${esc(dayOf(T.first))} · last ${esc(whenIn(T.last))}`]
    : [!d.known ? "Sonarr, Radarr and Emby don't know a title by this name." : d.have === false ? "Not in the library yet." : "Nobody has watched it yet."];
  const buttons = d.links.map(l => `<a class="btn" href="${esc(lanUrl(l.port) + l.path)}" target="_blank" rel="noopener">Open in ${esc(l.app)}${icon("open")}</a>`).join("")
    + (d.kind === "movie" && d.known ? `<button class="btn quiet" data-lookinto="${esc(d.grp)}" title="What every app logged about it in 7 days, with names, keys and addresses blanked out: for a bug report or a chat">Look into it</button>` : "");
  return `${backLink()}${d.no_answer && d.no_answer.length ? `<p class="notice" role="status">Not every app answered just now, so something may be missing here.</p>` : ""}
    <div class="hero title panel" ${art ? `style="--art:url('/api/art/${esc(art)}')"` : ""}>${poster(art, "poster xl", d.grp)}<div>
      ${d.known ? `<p class="kicker">${live ? "Live TV channel" : d.kind === "movie" ? "Movie" : "Series"}</p>` : ""}<h2>${esc(d.grp)}</h2>${facts(about)}${buttons ? `<div class="actions">${buttons}</div>` : ""}</div></div>
    <div class="${w ? "split" : ""}">${storyList(d)}${w ? `<div>${watchedBy(w, live, d.grp)}</div>` : ""}</div>
    ${plays.ok ? sec("Plays") + playsTable(plays.rows, { noTitle: true }) : ""}`;
}
// oldest first
function storyList(d) {
  if (!d.events.length) return "";
  return `<section>${sec("Its story")}<ul class="story panel">
    ${d.earlier ? `<li class="earlier"><span class="w"></span><i></i><div><p>${plural(d.earlier, "earlier release")} picked, imported or removed ${d.earlier === 1 ? "isn't" : "aren't"} shown.</p></div></li>` : ""}
    ${d.events.map(e => `<li class="${esc(e.tone || "")}"><span class="w">${esc(when(e.t))}</span><i aria-hidden="true"></i>
      <div><h3>${e.ep ? `<span class="ep">${esc(e.ep)}</span>` : ""}${esc(e.what)}</h3>${e.sub || e.since ? `<p>${esc([e.sub, e.since && `since ${dayOf(e.since)}`].filter(Boolean).join(" · "))}</p>` : ""}</div></li>`).join("")}</ul></section>`;
}
function watchedBy(w, live, grp) {
  return `<section>${sec("Who watched")}${peopleCards(w.viewers.map(v => ({ ...v, name: v.user, right: `${hrs(v.hours)} · ${plural(v.plays, "play")}`,
      below: [!live && v.done && `${v.done} to the end`, `latest ${esc(whenIn(v.last))}`].filter(Boolean).join(" · ") })))}</section>
    ${w.episodes.length ? `<section>${sec("Episodes")}<div class="tablewrap panel"><table class="cards"><thead><tr><th>Episode</th><th>Started by</th><th>Finished by</th></tr></thead><tbody>
      ${w.episodes.map(e => `<tr><td class="c-title">${esc(e.title.replace(grp + " ", ""))}</td><td data-l="Started by">${e.viewers.map(esc).join(", ")}</td><td data-l="Finished by">${e.done.length ? e.done.map(esc).join(", ") : `<span class="muted">–</span>`}</td></tr>`).join("")}</tbody></table></div></section>` : ""}`;
}
