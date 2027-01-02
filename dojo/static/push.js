// Notifications on this device: Web Push, through the service worker (sw.js). Part of Settings → Notifications.
"use strict";

const TOPICS = { broken: "Something breaks", ready: "A request is ready to watch", playing: "Someone starts watching",
  update: "A new ninjarr version is out", backup: "A nightly backup didn't happen", restart: "The VM needs a restart" };
function deviceName() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  const br = (navigator.userAgentData && navigator.userAgentData.brands || []).map(b => b.brand).find(b => /Vivaldi|Edge|Opera|Brave/.test(b))
    || (/Vivaldi/.test(ua) ? "Vivaldi" : /Edg\//.test(ua) ? "Edge" : /Firefox/.test(ua) ? "Firefox" : /Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "browser");
  return [os, br].filter(Boolean).join(" · ") + (matchMedia("(display-mode: standalone)").matches ? " (app)" : "");
}
const b64key = s => { const b = atob((s + "=".repeat((4 - s.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, c => c.charCodeAt(0)); };
async function bindPush(box, onState) {
  if (!box) return;
  // these controls act at once; they aren't part of the settings form below
  ["input", "change"].forEach(t => box.addEventListener(t, e => e.stopPropagation()));
  const body = $("[data-pbody]", box), state = $("[data-pstate]", box);
  const say = (html, tone = "") => { body.innerHTML = `<p class="lead-s ${tone}">${html}</p>`; };
  const tell = (text, kind = "") => { const out = $("[data-pres]", body); out.className = `result ${kind}`; out.textContent = text; };
  const setOn = on => { S.pushOn = on; state.innerHTML = on ? pill("On", "good") : ""; onState && onState(); };
  setOn(false);
  if (!window.isSecureContext) {
    say(`Notifications need Dojo over HTTPS. Turn on <i>Dojo too</i> under <b>Away from home</b>, then open Dojo at <code>https://dojo.<i>your domain</i></code> on this device and come back here.`);
    return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    say("This browser can't receive push notifications. On Android, Chrome, Vivaldi and Edge can; on an iPhone, add Dojo to the home screen first."); return;
  }
  let reg, info, sub;
  try {
    reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error("sw")), 6000))]);
    [info, sub] = await Promise.all([api("/api/push"), reg.pushManager.getSubscription()]);
  } catch (e) { say("Dojo's app part didn't start in this browser, so notifications can't either. Reload the page and try again.", "bad"); return; }
  const me = sub && info.devices.find(d => d.endpoint === sub.endpoint);
  const others = info.devices.filter(d => !sub || d.endpoint !== sub.endpoint);
  const otherList = others.length ? `<p class="note">Also on: ${others.map(d =>
      `${esc(d.name || "a browser")} <button type="button" class="linkbtn" data-premove="${esc(d.endpoint)}">remove</button>`).join(" · ")}</p>` : "";
  if (Notification.permission === "denied") {
    say(`Notifications are blocked for Dojo in this browser. Allow them in the site settings (the icon left of the address), then reload.`);
  } else if (!me) {
    body.innerHTML = `<p class="lead-s">Get a notification on this ${/Android|iPhone/.test(navigator.userAgent) ? "phone" : "device"} when something happens, even away from home.</p>
      <button type="button" class="btn primary" data-pon>Turn on for this device</button><p class="result" data-pres></p>${otherList}`;
    $("[data-pon]", body).onclick = async () => {
      tell("Asking the browser…");
      try {
        if (await Notification.requestPermission() !== "granted") { tell("Not allowed: the browser didn't get permission.", "fail"); return; }
        const old = await reg.pushManager.getSubscription();
        if (old) await old.unsubscribe();          // made for another Dojo key: start fresh
        const mine = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(info.key) });
        const r = await api("/api/push/subscribe", { method: "POST", body: { subscription: mine.toJSON(), name: deviceName(), topics: Object.keys(TOPICS) } });
        if (!r.ok) throw new Error(r.message || "Dojo didn't take it");
        bindPush(box, onState);
      } catch (e) { tell(`Couldn't turn them on: ${e.message || e}. Some browsers need Google Play services for this.`, "fail"); }
    };
  } else {
    setOn(true);
    body.innerHTML = `<p class="lead-s">Tell this device when:</p>
      ${Object.entries(TOPICS).map(([k, n]) => `<label class="check"><input type="checkbox" data-ptopic="${k}" ${me.topics.includes(k) ? "checked" : ""}><span>${n}</span></label>`).join("")}
      <div class="actions"><button type="button" class="btn" data-ptest>Send a test</button><button type="button" class="btn quiet" data-poff>Turn off for this device</button></div>
      <p class="result" data-pres></p>${otherList}`;
    body.querySelectorAll("[data-ptopic]").forEach(x => x.onchange = async () => {
      const topics = [...body.querySelectorAll("[data-ptopic]:checked")].map(y => y.dataset.ptopic);
      const r = await api("/api/push/topics", { method: "POST", body: { endpoint: sub.endpoint, topics } });
      tell(r.ok ? "Saved." : r.message || "Couldn't save.", r.ok ? "ok" : "fail");
    });
    $("[data-ptest]", body).onclick = async () => {
      tell("Sending…");
      const r = await api("/api/push/test", { method: "POST", body: { endpoint: sub.endpoint } });
      tell(r.message || (r.ok ? "Sent." : "Didn't work."), r.ok ? "ok" : "fail");
    };
    $("[data-poff]", body).onclick = async () => {
      await api("/api/push/remove", { method: "POST", body: { endpoint: sub.endpoint } });
      await sub.unsubscribe().catch(() => {});
      bindPush(box, onState);
    };
  }
  body.querySelectorAll("[data-premove]").forEach(b => b.onclick = async () => {
    await api("/api/push/remove", { method: "POST", body: { endpoint: b.dataset.premove } }); bindPush(box, onState);
  });
}
