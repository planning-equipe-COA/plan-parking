// Plan Parking LFML — version web (iPad, iPhone, navigateur) : remplace le pont Electron (preload.js).
// Vols : relais de la Boîte à outils COA (?vols=1), qui n'accepte que planning-equipe-coa.github.io.
// Saisies et dernière liste : stockage de l'appareil (localStorage). Données internes (fiches MUA, règles,
// neutralisations, gabarits) : data/internal.enc, chiffré (PBKDF2-SHA256 + AES-GCM), ouvert avec le code MUA.
(function () {
  "use strict";
  if (window.planAPI) return;
  const RELAY_BASE = "https://coa-notam.k8ggjsddnp.workers.dev/";
  const RELAY = RELAY_BASE + "?vols=1";
  const K = { feed: "pp-feed", entries: "pp-entries", key: "pp-key", sync: "pp-sync" };
  const get = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };

  let feed = get(K.feed), timer = null, loading = null;
  if (feed) feed.stale = true;
  const subs = [];
  function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const r = await fetch(RELAY, { cache: "no-store" });
        const j = await r.json();
        if (!r.ok || j.error) throw new Error(j.error || "HTTP " + r.status);
        const body = window.PlanCore && feed && feed.body ? window.PlanCore.carryEvening(feed.body, j) : j;
        feed = { body, at: Date.now(), via: "relais", error: j.stale ? j.err || "liste ancienne" : null, stale: Boolean(j.stale) };
        put(K.feed, feed);
      } catch (e) {
        const m = /Failed to fetch|Load failed|NetworkError/i.test(String(e && e.message)) ? "pas de réseau" : String((e && e.message) || e);
        feed = feed ? Object.assign({}, feed, { error: m, stale: true }) : { body: null, at: 0, via: "", error: m, stale: true };
      }
      subs.forEach((cb) => cb(feed));
      clearTimeout(timer);
      timer = setTimeout(tick, feed && !feed.error ? 180e3 : 60e3);
      return feed;
    })().finally(() => { loading = null; });
    return loading;
  }
  function tick() { if (document.hidden) { timer = setTimeout(tick, 30e3); return; } load(); }
  // retour sur l'appli (iPad sorti de veille) : liste rafraîchie si elle a plus de 2 min
  document.addEventListener("visibilitychange", () => { if (!document.hidden && (!feed || Date.now() - feed.at > 120e3)) load(); });

  // ── Données internes chiffrées ──
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  let encCache = null;
  async function enc() {
    if (encCache) return encCache;
    let r;
    try { r = await fetch("data/internal.enc", { cache: "no-cache" }); } catch (e) { throw Object.assign(new Error("pas de réseau"), { why: "offline" }); }
    if (r.status === 404) throw Object.assign(new Error("données internes non publiées"), { why: "missing" });
    if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { why: "offline" });
    return (encCache = await r.json());
  }
  async function decrypt(key, e) {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(e.iv) }, key, unb64(e.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  // Le clavier de l'iPhone transforme parfois le code : apostrophes et guillemets typographiques, « -- » en « — »,
  // majuscule en tête, espace insécable. On essaie le code tel quel, puis ces variantes.
  const unsmart = (c) => c.normalize("NFC").replace(/[\u2018\u2019\u201B\u2032]/g, "'").replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\u2014/g, "--").replace(/\u2013/g, "-").replace(/\u2026/g, "...").replace(/\u00A0/g, " ");
  function codeVariants(code) {
    const raw = String(code).trim(), out = [raw, raw.normalize("NFC"), unsmart(raw)];
    for (const x of out.slice()) { out.push(x.charAt(0).toLowerCase() + x.slice(1), x.charAt(0).toUpperCase() + x.slice(1)); }
    return [...new Set(out)];
  }
  async function unlock(code) {
    encCache = null; // toujours le fichier en ligne du moment (il a pu être republié depuis l'ouverture de l'appli)
    const e = await enc();
    for (const c of codeVariants(code)) {
      const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(c), "PBKDF2", false, ["deriveKey"]);
      const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: unb64(e.salt), iterations: e.iter }, base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
      let data; try { data = await decrypt(key, e); } catch (err) { continue; } // code faux : étiquette GCM invalide
      put(K.key, { salt: e.salt, k: b64(await crypto.subtle.exportKey("raw", key)) }); // l'appareil reste déverrouillé
      window.planAPI.lastCode = c; // la forme qui a marché : la synchro en tire la même clé que sur le Mac
      return data;
    }
    throw Object.assign(new Error("code refusé"), { why: "code" });
  }
  async function getInternal() {
    const saved = get(K.key);
    if (!saved) return null;
    const e = await enc();
    if (e.salt !== saved.salt) return null; // données rechiffrées depuis : redemander le code
    const key = await crypto.subtle.importKey("raw", unb64(saved.k), "AES-GCM", false, ["decrypt"]);
    return decrypt(key, e);
  }

  window.planAPI = {
    getFeed: () => { if (!loading && (!feed || Date.now() - feed.at > 60e3)) load(); return Promise.resolve(feed); },
    refreshFeed: () => load(),
    onFeed: (cb) => subs.push(cb),
    getEntries: () => Promise.resolve(get(K.entries)),
    saveEntries: (data) => Promise.resolve(put(K.entries, data)),
    getInternal, unlock,
    // Synchro entre appareils : bloc chiffré par l'appli, gardé par le relais (?pp=<id>)
    getSyncKey: () => Promise.resolve(get(K.sync)),
    setSyncKey: (v) => Promise.resolve(v ? put(K.sync, v) : (localStorage.removeItem(K.sync), true)),
    syncGet: (id) => syncCall(id),
    syncPut: (id, body) => syncCall(id, body),
  };
  async function syncCall(id, body) {
    try {
      const r = await fetch(RELAY_BASE + "?pp=" + encodeURIComponent(id), body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" } : { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      return Object.assign({ status: r.status }, j);
    } catch (e) { return { status: 0, error: "pas de réseau" }; }
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
