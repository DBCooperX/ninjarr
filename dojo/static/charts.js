// Charts: columns, bars and the week's heat map, drawn as SVG and plain HTML.
"use strict";

// a column chart in SVG: stacked series (2px surface gap between segments), 4px rounded data end,
// hairline grid, one hover target per column with every series in the tooltip
function colChart(cfg) {
  const legend = cfg.series.length > 1 ? `<div class="legend">${cfg.series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>` : "";
  return `${legend}<div class="chart" data-chart='${esc(JSON.stringify(cfg))}'><div class="tip" hidden></div></div>`;
}
// draws a chart at its container's real width, so text and bars stay crisp at any size
function drawChart({ labels, series, height = 180, unit = "", suffix = "", every, grouped = false }, width) {
  const n = labels.length, W0 = Math.max(240, width), H0 = height, L = 34, B = 22, T = 8;
  const totals = labels.map((_, i) => grouped ? Math.max(...series.map(s => s.values[i] || 0)) : series.reduce((a, s) => a + (s.values[i] || 0), 0));
  const max = Math.max(...totals, 0);
  const nice = v => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
  const top = nice(max), band = (W0 - L) / n, bw = Math.min(24, Math.max(3, band * (grouped ? 0.7 / series.length : 0.62)));
  const col = (x, y0, y1, color, round) => { const hgt = Math.max(0, y0 - y1), r = round ? Math.min(4, hgt, bw / 2) : 0;
    return r ? `<path d="M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z" fill="${color}"/>`
             : `<rect x="${x}" y="${y1}" width="${bw}" height="${hgt}" fill="${color}"/>`; };
  const y = v => T + (H0 - T - B) * (1 - v / top);
  const fmt = v => unit === "h" ? (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + " h" : v >= 1000 ? (v / 1000).toFixed(1) + "K" : Math.round(v * 10) / 10;
  let g = "";
  for (const t of [0, top / 2, top]) g += `<line x1="${L}" x2="${W0}" y1="${y(t)}" y2="${y(t)}" class="${t ? "grid" : "base"}"/><text x="${L - 6}" y="${y(t) + 4}" class="tick" text-anchor="end">${fmt(t)}</text>`;
  const step = every ? Math.max(every, Math.ceil(n / Math.floor(W0 / 44))) : Math.max(1, Math.ceil(n / Math.floor(W0 / 64)));
  labels.forEach((lab, i) => {
    const cx = L + band * i + band / 2;
    if (grouped) {
      const w = series.length * bw + (series.length - 1) * 2;
      series.forEach((s, j) => { const v = s.values[i] || 0; if (v > 0) g += col(cx - w / 2 + j * (bw + 2), y(0), y(v), s.color, true); });
    } else {
      let acc = 0;
      const segs = series.map(s => ({ s, v: s.values[i] || 0 })).filter(x => x.v > 0);
      segs.forEach((x, j) => {        // 2px surface gap between stacked segments, rounded end on the top one
        const y0 = y(acc) - (j ? 2 : 0), y1 = y(acc + x.v); acc += x.v;
        if (y0 > y1) g += col(cx - bw / 2, y0, y1, x.s.color, j === segs.length - 1);
      });
    }
    if (i % step === 0) g += `<text x="${cx}" y="${H0 - 6}" class="tick" text-anchor="middle">${esc(lab)}</text>`;
    const tip = JSON.stringify({ t: lab, rows: series.map(s => [s.name, fmt(s.values[i] || 0) + suffix, s.color]), total: series.length > 1 && !grouped ? fmt(totals[i]) + suffix : null });
    g += `<rect class="hit" x="${L + band * i}" y="${T}" width="${band}" height="${H0 - T - B}" data-tip='${esc(tip)}' tabindex="0"/>`;
  });
  return `<svg viewBox="0 0 ${W0} ${H0}" width="${W0}" height="${H0}" role="img" aria-label="${esc(series.map(s => s.name).join(", "))}">${g}</svg>`;
}
function bindCharts(root) {
  root.querySelectorAll(".chart").forEach(c => {
    const tip = $(".tip", c);
    const cfg = JSON.parse(c.dataset.chart);
    const draw = () => { c.querySelector("svg")?.remove(); c.insertAdjacentHTML("afterbegin", drawChart(cfg, c.clientWidth)); };
    draw();
    if (window.ResizeObserver) { let w = c.clientWidth; new ResizeObserver(() => { if (Math.abs(c.clientWidth - w) > 8) { w = c.clientWidth; draw(); } }).observe(c); }
    const show = e => {
      const h = e.target.closest("[data-tip]"); if (!h) return;
      const d = JSON.parse(h.dataset.tip);
      tip.replaceChildren();
      const head = document.createElement("div"); head.className = "tip-h"; head.textContent = d.t; tip.append(head);
      for (const [name, v, col] of d.rows) {
        const row = document.createElement("div"); row.className = "tip-r";
        const k = document.createElement("i"); k.style.background = col;
        const b = document.createElement("b"); b.textContent = v;
        const s = document.createElement("span"); s.textContent = name;
        row.append(k, b, s); tip.append(row);
      }
      if (d.total) { const t = document.createElement("div"); t.className = "tip-t"; t.textContent = `Total ${d.total}`; tip.append(t); }
      tip.hidden = false;
      const r = c.getBoundingClientRect(), hr = h.getBoundingClientRect();
      const x = Math.min(Math.max(hr.left - r.left + hr.width / 2 - tip.offsetWidth / 2, 0), r.width - tip.offsetWidth);
      tip.style.left = `${x}px`; tip.style.top = `${Math.max(0, hr.top - r.top - tip.offsetHeight - 6)}px`;
      c.querySelectorAll(".hit.on").forEach(x => x.classList.remove("on")); h.classList.add("on");
    };
    c.onpointermove = show; c.onfocusin = show;
    c.onpointerleave = () => { tip.hidden = true; c.querySelectorAll(".hit.on").forEach(x => x.classList.remove("on")); };
  });
}
// a chart with its title over it and what it shows under it; RIGHT: a switch next to the title
const chartBox = (title, chart, caption, right = "") => `<div><div class="boxhead"><h3>${title}</h3>${right}</div><div class="chartbox">${chart}<p class="cap">${caption}</p></div></div>`;
// one-series horizontal bars (titles, people): label, bar, value
const hbars = (items, val, label) => { const most = Math.max(...items.map(val), 0.01);
  return `<div class="hbars">${items.map(x => `<div><span class="hb-l">${label(x)}</span>${meter(100 * val(x) / most, "live")}<span class="hb-v">${hrs(val(x))}</span></div>`).join("")}</div>`; };
// the week, hour by hour: a square per hour of each weekday, with the hours per weekday on the right and per time of day along the bottom
const r1 = x => Math.round(x * 10) / 10;
function heatGrid(heat) {
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], hours = [...Array(24).keys()], sum = list => list.reduce((a, v) => a + v, 0);
  const byDay = heat.map(row => r1(sum(row) / 60)), byHour = hours.map(h => r1(sum(heat.map(row => row[h])) / 60));
  const most = Math.max(1, ...heat.flat()), mostDay = Math.max(0.01, ...byDay), mostHour = Math.max(0.01, ...byHour);
  const square = (v, day, h) => `<span class="c" title="${day} ${h}:00–${h + 1}:00 · ${v} min watched" style="opacity:${v ? (0.2 + 0.8 * v / most).toFixed(2) : 0.07}"></span>`;
  return `<div class="heat"><span></span>${hours.map(h => `<span class="h">${h % 3 === 0 ? h : ""}</span>`).join("")}<span class="h">total</span>
    ${heat.map((row, i) => `<span>${DAYS[i]}</span>${row.map((v, h) => square(v, DAYS[i], h)).join("")}
      <span class="tot" title="${DAYS[i]}: ${hrs(byDay[i])}"><i style="width:${Math.max(2, 34 * byDay[i] / mostDay).toFixed(1)}px"></i><b>${hrs(byDay[i])}</b></span>`).join("")}
    <span></span>${byHour.map((v, h) => `<span class="htot" title="${h}:00–${h + 1}:00: ${hrs(v)} in all"><i style="height:${(100 * v / mostHour).toFixed(1)}%"></i></span>`).join("")}<span></span></div>`;
}
