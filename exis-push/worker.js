import { DurableObject } from "cloudflare:workers";

const ORIGIN = "https://arsenios-lang.github.io";
const APP = ORIGIN + "/byzantine/exis/";
const PUSH_HOST = /(^|\.)(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const MAX_BODY = 32768, MAX_DEVICES = 20;
const enc = new TextEncoder();
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const isDay = (s) => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s);
const isTime = (s) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const int = (v, lo, hi, d) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);

/* ---- schedule ---- */
export function local(tz, now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}
const dnum = (s) => Math.round(Date.parse(s + "T00:00:00Z") / 864e5);
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
export function cycle(h, day) {
  if (h.freq !== "cycle") return null;
  const n = dnum(day) - dnum(h.start);
  if (n < 0) return 0;
  const i = n % (h.on + h.off);
  return i < h.on ? i + 1 : 0;
}
export function active(h, day) {
  if (h.freq === "days") return h.days.includes((dnum(day) + 3) % 7);
  if (h.freq === "cycle") return cycle(h, day) > 0;
  return true;
}
const open = (h, day) => active(h, day) && !(h.ok && h.ok >= day);
/* what to ring now: a reminder is late by at most 10 minutes and rings once a day */
export function dueNow(dev, now) {
  const { day, min } = local(dev.tz, now), sent = dev.sent || {}, out = [], hit = (t, k) => { const d = min - mins(t); return d >= 0 && d < 10 && sent[k] !== day; };
  const hs = dev.items.filter((h) => h.time && hit(h.time, h.id) && open(h, day));
  if (hs.length === 1) {
    const h = hs[0], c = cycle(h, day);
    out.push({ keys: [h.id], title: h.name, body: h.kind === "do" ? (c ? `Μέρα ${c} από ${h.on}.` : "Ώρα να το κάνεις.") : h.kind === "less" ? "Πώς πάει το όριο σήμερα;" : "Κρατάς γερά; Αν έσπασες, σημείωσέ το." });
  } else if (hs.length) out.push({ keys: hs.map((h) => h.id), title: `${hs.length} συνήθειες`, body: hs.map((h) => h.name).join(", ") });
  if (dev.eve && hit(dev.eve, "_eve")) {
    const left = dev.items.filter((h) => h.kind === "do" && h.freq !== "week" && open(h, day)).map((h) => h.name), quit = dev.items.some((h) => h.kind !== "do");
    if (left.length || quit) out.push({ keys: ["_eve"], title: left.length ? "Κλείσε τη μέρα σου" : "Πώς πήγε η μέρα;", body: left.length ? "Μένει: " + left.join(", ") : "Αν έσπασες κάπου, σημείωσέ το. Αλλιώς δεν χρειάζεται τίποτα." });
  }
  return { day, out };
}
export function clean(b) {
  if (!b || typeof b.id !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(b.id)) return null;
  let u; try { u = new URL(b.sub.endpoint); } catch { return null; }
  if (u.protocol !== "https:" || u.port || !PUSH_HOST.test(u.hostname)) return null;
  const { p256dh, auth } = b.sub.keys || {};
  try { if (unb64(p256dh).length !== 65 || unb64(auth).length !== 16) return null; } catch { return null; }
  try { new Intl.DateTimeFormat("en", { timeZone: b.tz }); } catch { return null; }
  if (typeof b.tz !== "string" || !Array.isArray(b.items) || b.items.length > 100) return null;
  const items = b.items.map((h) => ({
    id: String(h.id).slice(0, 40), name: String(h.name).slice(0, 60), kind: ["do", "less", "quit"].includes(h.kind) ? h.kind : "do", time: isTime(h.time) ? h.time : "",
    freq: h.freq === "cycle" && !isDay(h.start) ? "daily" : ["days", "week", "cycle"].includes(h.freq) ? h.freq : "daily",
    days: Array.isArray(h.days) ? h.days.filter((x) => Number.isInteger(x) && x >= 0 && x < 7) : [], on: int(h.on, 1, 365, 1), off: int(h.off, 0, 365, 0), start: isDay(h.start) ? h.start : "", ok: isDay(h.ok) ? h.ok : "",
  }));
  return { sub: { endpoint: u.href, p256dh, auth }, tz: b.tz, eve: isTime(b.eve) ? b.eve : "", items };
}

/* ---- web push: RFC 8291 encryption, RFC 8292 identification ---- */
const hkdf = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), len * 8));
export async function seal(sub, text) {
  const ua = unb64(sub.p256dh), auth = unb64(sub.auth), salt = crypto.getRandomValues(new Uint8Array(16));
  const me = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", me.publicKey));
  const peer = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, me.privateKey, 256));
  const ikm = await hkdf(auth, secret, cat(enc.encode("WebPush: info\0"), ua, pub), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, 65]), pub, ct);
}
export async function vapid(keys, endpoint) {
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const body = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: APP });
  const k = await crypto.subtle.importKey("jwk", keys.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return `vapid t=${body}.${b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, enc.encode(body)))}, k=${keys.pub}`;
}

/* ---- the one place that keeps devices; the signing key is made here and never leaves ---- */
export class Hub extends DurableObject {
  async keys() {
    let k = await this.ctx.storage.get("vapid");
    if (!k) {
      const p = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      k = { pub: b64(await crypto.subtle.exportKey("raw", p.publicKey)), jwk: await crypto.subtle.exportKey("jwk", p.privateKey) };
      await this.ctx.storage.put("vapid", k);
    }
    return k;
  }
  async key() { return (await this.keys()).pub; }
  async send(dev, msg) {
    const r = await fetch(dev.sub.endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000), body: await seal(dev.sub, JSON.stringify({ title: msg.title, body: msg.body })),
      headers: { Authorization: await vapid(await this.keys(), dev.sub.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "3600", Urgency: "high" } });
    if (!r.ok) console.error(JSON.stringify({ event: "push_failed", status: r.status, reason: (await r.text()).slice(0, 200) }));
    else await r.body?.cancel();
    return r.status;
  }
  async sync(id, dev) {
    const k = "d:" + id, old = await this.ctx.storage.get(k);
    if (!old && (await this.ctx.storage.list({ prefix: "d:" })).size >= MAX_DEVICES) return { status: 429 };
    await this.ctx.storage.put(k, { ...dev, sent: old?.sent || {}, tested: old?.tested || 0 });
    return { status: 200 };
  }
  async test(id) {
    const k = "d:" + id, dev = await this.ctx.storage.get(k);
    if (!dev) return { status: 404 };
    if (Date.now() - dev.tested < 5000) return { status: 429 };
    await this.ctx.storage.put(k, { ...dev, tested: Date.now() });
    const push = await this.send(dev, { title: "Έξις", body: "Οι ειδοποιήσεις δουλεύουν." });
    return { status: push >= 200 && push < 300 ? 200 : 502, push };
  }
  async off(id) { await this.ctx.storage.delete("d:" + id); return { status: 200 }; }
  async tick(at) {
    let sent = 0;
    for (const [k, dev] of await this.ctx.storage.list({ prefix: "d:" })) {
      try {
        const { day, out } = dueNow(dev, new Date(at));
        for (const m of out) {
          const s = await this.send(dev, m);
          if (s === 404 || s === 410) { await this.ctx.storage.delete(k); break; }
          if (s >= 200 && s < 300) {
            const cur = await this.ctx.storage.get(k); if (!cur) break;
            for (const x of m.keys) cur.sent[x] = day;
            for (const x in cur.sent) if (cur.sent[x] < day) delete cur.sent[x];
            await this.ctx.storage.put(k, cur); sent++;
          }
        }
      } catch (e) { console.error(JSON.stringify({ event: "tick_error", message: String(e) })); }
    }
    return sent;
  }
}

export default {
  async fetch(req, env) {
    const h = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin", "Cache-Control": "no-store" };
    const say = (o, status = 200) => Response.json(o, { status, headers: h });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    const path = new URL(req.url).pathname, hub = env.HUB.getByName("main");
    if (req.method === "GET" && path === "/key") return say({ key: await hub.key() });
    if (req.method !== "POST" || req.headers.get("Origin") !== ORIGIN) return say({ error: "not found" }, 404);
    if (!(+req.headers.get("Content-Length") <= MAX_BODY)) return say({ error: "too large" }, 413);
    const text = await req.text(); if (text.length > MAX_BODY) return say({ error: "too large" }, 413);
    let b; try { b = JSON.parse(text); } catch { return say({ error: "bad json" }, 400); }
    if (path === "/sync") { const d = clean(b); if (!d) return say({ error: "bad data" }, 400); const r = await hub.sync(b.id, d); return say(r, r.status); }
    if (typeof b?.id !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(b.id)) return say({ error: "bad id" }, 400);
    if (path === "/test") { const r = await hub.test(b.id); return say(r, r.status); }
    if (path === "/off") { const r = await hub.off(b.id); return say(r, r.status); }
    return say({ error: "not found" }, 404);
  },
  async scheduled(ev, env) { await env.HUB.getByName("main").tick(ev.scheduledTime); },
};
