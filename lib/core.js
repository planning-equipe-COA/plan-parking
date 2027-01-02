// ── Plan Parking LFML — cœur métier (sans DOM) ───────────────────────────────
// Source des vols : le tableau public de l'aéroport Marseille Provence (marseille.aeroport.fr),
// lu par le même relais que la Boîte à outils COA (?vols=1, immatriculations et types AeroDataBox
// quand ils sont connus). Le site ne donne PAS le poste : les postes et les heures de bloc sont
// saisis dans l'appli (« entries », gardées sur le poste de travail).
//
// Le site liste arrivées et départs séparément : on reforme les rotations (arrivée → départ du
// même avion) par immatriculation, puis par numéro de vol ; l'utilisateur peut corriger.
// Toutes les heures internes sont des instants (ms) ; l'affichage est en minutes Z depuis
// 00:00 Z du jour affiché (start <= 0 : déjà là à minuit ; end >= 1440 : reste après minuit).
//
// Module UMD : `window.PlanCore` dans l'app, `module.exports` pour `node --test`.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PlanCore = factory();
})(typeof self !== "undefined" ? self : this, function () {

  const MINUTES_IN_DAY = 1440;
  const MIN = 60000, DAY_MS = 86400000;
  const ARRIVAL_MIN = 3;              // animation d'arrivée avant le bloc
  const BLOCK_FLASH_MIN = 2;          // signal « BLOC » après l'arrivée
  const DEPART_MIN = 4;               // animation de départ après le bloc départ
  const TAXI_IN = 5;                  // atterrissage → bloc (estimation quand le site dit « Arrivé à »)
  const TAXI_OUT = 10;                // bloc → décollage (estimation quand le site dit « Décollé à »)
  const TURN_DEFAULT = 60;            // arrivée sans départ connu : occupation supposée
  const OPEN_MAX = 12 * 60;           // … prolongée tant que l'avion est au bloc, 12 h au plus
  const DEP_ONLY_BEFORE = 90;         // départ sans arrivée connue : présent 1 h 30 avant
  const NIGHTSTOP_BEFORE = 10 * 60;   // … ou depuis la nuit pour un départ du matin (avant 10:00 Z)
  const TOW_MIN = 10;                 // tractage : départ du poste → calé au poste suivant (durée supposée)
  const STAND_GAP = 20;               // sécurité entre deux avions sur le même poste : en dessous, conflit (rouge, comme au GANTT)
  const DEFAULT_DIMS = { ws: 34, lg: 37 };
  const DAY_NAMES = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
  // Types qui partent en autonome sur un poste « MIXTE » (turbopropulseurs et petits porteurs)
  const AUTONOMOUS_TYPE_RE = /ATR|BEECH|B1900|DASH|DH8|DHC|ERJ ?1[34]5|E1[34]5|F ?50|FOKKER 50|SAAB|EMB ?120|PC ?12|TBM|C2[0-9]{2}|CESSNA/i;
  const str = (v) => String(v == null ? "" : v).trim();

  // ── Temps ──
  function parseTime(value) {
    const m = /^(\d{1,2}):?(\d{2})$/.exec(str(value));
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
    return h * 60 + min;
  }
  function fmtTime(min) {
    if (!Number.isFinite(min)) return "--:--";
    const m = Math.max(0, Math.min(MINUTES_IN_DAY, Math.floor(min)));
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }
  const dayStart = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;           // 00:00 Z
  const dayKey = (ms) => new Date(dayStart(ms)).toISOString().slice(0, 10);
  const dayStartOf = (key) => Date.parse(key + "T00:00:00Z");
  const nowMinutes = (date) => { const d = date || new Date(); return (d.getTime() - dayStart(d.getTime())) / MIN; };
  const zTime = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(11, 16) : "--:--");
  // Heure Z saisie (« 1012 », « 10:12 ») → instant le plus proche de ref (± 12 h)
  function zToMs(text, refMs) {
    const m = parseTime(text);
    if (m === null || !Number.isFinite(refMs)) return null;
    let ms = dayStart(refMs) + m * MIN;
    if (ms - refMs > DAY_MS / 2) ms -= DAY_MS;
    else if (refMs - ms > DAY_MS / 2) ms += DAY_MS;
    return ms;
  }
  // Heures du site = heures légales de Marseille (Europe/Paris)
  let _paris = null;
  function parisOffsetMin(ms) {
    if (!_paris) _paris = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    const p = {};
    for (const x of _paris.formatToParts(new Date(ms))) p[x.type] = x.value;
    return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(ms / MIN) * MIN) / MIN);
  }
  function parisToMs(local) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(str(local));
    if (!m) return null;
    const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const first = naive - parisOffsetMin(naive) * MIN;
    return naive - parisOffsetMin(first) * MIN;
  }

  // ── Lecture du flux du relais (?vols=1) ──
  // Heure écrite dans le statut (« Arrivé à 20:09 », « Prévu à 16:45 ») : même jour que l'horaire, ± 12 h.
  function statusMs(text, schedLocal, schedMs) {
    const m = /(\d{1,2}):(\d{2})/.exec(str(text));
    if (!m || schedMs == null) return null;
    let ms = parisToMs(str(schedLocal).slice(0, 11) + m[1].padStart(2, "0") + ":" + m[2]);
    if (ms == null) return null;
    if (ms - schedMs > DAY_MS / 2) ms -= DAY_MS;
    else if (schedMs - ms > DAY_MS / 2) ms += DAY_MS;
    return ms;
  }
  const flightNo = (n) => str(n).toUpperCase().replace(/\s+/g, "");
  // Vol du site → { key, dir, n, al, sched, act, est, cancelled, code, ville, term, porte, reg, model, src, st }
  function boardFlight(r, dir) {
    const t = str(r.t).slice(0, 16), sched = parisToMs(t);
    if (sched == null) return null;
    const st = str(r.st), done = /arriv|d[ée]coll/i.test(st);
    const cancelled = /annul/i.test(st) || r.cls === "annulee";
    const tm = statusMs(st, t, sched);
    return {
      key: dir + "|" + flightNo(r.n) + "|" + t, dir, n: str(r.n), al: str(r.al), cie: str(r.cie), sched,
      act: done ? tm : null, est: !done && !cancelled ? tm : null, cancelled,
      code: str(r.code), ville: str(r.ville), term: str(r.term), porte: str(r.porte), zone: str(r.zone),
      reg: str(r.reg).toUpperCase(), model: str(r.type), src: "site", st,
    };
  }
  // Mouvement AeroDataBox absent du tableau (aviation générale, cargo, affaires) → même forme
  function gaFlight(r) {
    const dir = r.d === "D" ? "D" : "A", t = str(r.t).slice(0, 16), sched = parisToMs(t);
    if (sched == null) return null;
    const rt = r.rt ? parisToMs(r.rt) : null, st = str(r.st);
    const done = /^(arrived|departed)$/i.test(st), cancelled = /cancel/i.test(st);
    const id = flightNo(r.n) || str(r.cs).toUpperCase() || str(r.reg).toUpperCase() || "AG";
    return {
      key: dir + "|" + id + "|" + t, dir, n: str(r.n) || str(r.cs) || str(r.reg), al: str(r.n).split(" ")[0] || "", cie: str(r.op), sched,
      act: done ? rt : null, est: !done && !cancelled && rt != null && rt !== sched ? rt : null, cancelled,
      code: str(r.iata) || str(r.icao), ville: str(r.ville), term: "", porte: "", zone: "",
      reg: str(r.reg).toUpperCase(), model: str(r.model), src: "ga", cargo: Boolean(r.cargo), st,
    };
  }
  // Le relais ne donne que les vols à partir de minuit (heure de Paris) : les arrivées de la veille au soir disparaissent,
  // et avec elles les avions en nuit au sol (AH 1024 arrivé le soir, reparti le matin en AH 1137). On reprend donc de la
  // liste précédente les vols de la veille à partir de 14:00 (locale), absents de la nouvelle liste.
  function carryEvening(prev, body) {
    if (!body || !prev || typeof body.today !== "string") return body;
    const today = body.today.slice(0, 10), t0 = parisToMs(today + "T00:00");
    if (t0 == null) return body;
    const from = new Date(t0 - 12 * 3600000), y = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(from) + "T14:00";
    const out = Object.assign({}, body);
    for (const k of ["arr", "dep", "ga"]) {
      const cur = Array.isArray(body[k]) ? body[k] : [], have = new Set(cur.map((r) => flightNo(r.n || r.cs || r.reg) + "|" + str(r.t).slice(0, 16)));
      const old = (Array.isArray(prev[k]) ? prev[k] : []).filter((r) => { const t = str(r.t).slice(0, 16); return t >= y && t < today && !have.has(flightNo(r.n || r.cs || r.reg) + "|" + t); });
      if (old.length) out[k] = old.concat(cur);
    }
    return out;
  }
  function normalizeFeed(body) {
    const out = [], seen = new Set();
    const push = (f) => { if (f && !seen.has(f.key)) { seen.add(f.key); out.push(f); } };
    for (const r of (body && body.arr) || []) push(boardFlight(r, "A"));
    for (const r of (body && body.dep) || []) push(boardFlight(r, "D"));
    for (const r of (body && body.ga) || []) push(gaFlight(r));
    return mergeShares(out).sort((a, b) => a.sched - b.sched);
  }
  // Partages de code : le site liste le même avion une fois par compagnie (FM 871 et MU 619). Au départ : même heure, même
  // ville et même porte. Ailleurs (arrivées, porte pas encore connue) : même heure et même ville, pour deux compagnies déjà
  // vues en partage au départ. On garde le vol de la compagnie la plus présente à Marseille hors partages, puis le numéro
  // le plus court, puis l'ordre alphabétique ; les autres numéros restent dans f.shares.
  function mergeShares(list) {
    const groups = new Map();
    for (const f of list) if (f.src === "site" && f.al && f.code) { const k = [f.dir, f.sched, f.code, f.term].join("|"); (groups.get(k) || groups.set(k, []).get(k)).push(f); }
    const multi = [...groups.values()].filter((g) => g.length > 1), pairs = new Set(), pk = (a, b) => [a.al, b.al].sort().join("+");
    const each = (g, fn) => g.forEach((a, i) => g.slice(i + 1).forEach((b) => { if (a.al !== b.al && !(a.reg && b.reg && a.reg !== b.reg)) fn(a, b); }));
    for (const g of multi) each(g, (a, b) => { if (a.dir === "D" && a.porte && a.porte === b.porte) pairs.add(pk(a, b)); });
    if (!pairs.size) return list;
    const same = [], shared = new Set();
    for (const g of multi) each(g, (a, b) => { if (pairs.has(pk(a, b)) && !(a.porte && b.porte && a.porte !== b.porte)) { same.push([a, b]); shared.add(a); shared.add(b); } });
    const own = new Map();
    for (const f of list) if (!shared.has(f)) own.set(f.al, (own.get(f.al) || 0) + 1);
    const digits = (f) => f.n.replace(/\D/g, "").length;
    const rank = (a, b) => (own.get(b.al) || 0) - (own.get(a.al) || 0) || digits(a) - digits(b) || a.al.localeCompare(b.al);
    const gone = new Set();
    for (const p of same) {
      const [a, b] = p.slice().sort(rank);
      if (gone.has(a) || gone.has(b)) continue;
      gone.add(b);
      a.shares = (a.shares || []).concat(b.n, b.shares || []);
      for (const k of ["reg", "model", "porte"]) if (!a[k]) a[k] = b[k];
    }
    return list.filter((f) => !gone.has(f));
  }

  // ── Types avion ──
  const normType = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  // « Airbus A320 NEO » → « A320neo », « Boeing 737-800 » → « B737-800 », « Embraer 190 » → « E190 »… (clés de la table)
  function typeFromModel(model, table) {
    const raw = str(model).replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const keys = Object.keys(table || {});
    if (table && table[raw]) return raw;
    if (/^boeing 737$/i.test(raw) && table && table["B737-800"]) return "B737-800"; // version non précisée : la plus courante ici
    const u = raw.toUpperCase().replace(/^AIRBUS\s+/, "").replace(/^BOEING\s+/, "B").replace(/^EMBRAER\s+(ERJ[- ]?)?/, "E")
      .replace(/^(BOMBARDIER|MITSUBISHI|DE HAVILLAND( CANADA)?)\s+/, "");
    let n = normType(u);
    const exact = keys.find((k) => normType(k) === n);
    if (exact) return exact;
    const head = /^[^\d]*\d+/.exec(u), floor = Math.max(4, head ? normType(head[0]).length : n.length); // garder le n° de type entier
    for (; n.length >= floor; n = n.slice(0, -1)) { // famille : « B767200 » → B767-300, « ATR72 » → ATR 72-500
      const pre = keys.filter((k) => normType(k).startsWith(n));
      if (pre.length) return pre.reduce((a, b) => (b.length < a.length ? b : a));
    }
    return raw;
  }
  function typeDims(type, table) {
    const t = str(type);
    if (t && table) {
      if (table[t]) return { ws: table[t].ws, lg: table[t].lg, known: true };
      const n = normType(t);
      if (n) for (const k of Object.keys(table)) if (normType(k) === n) return { ws: table[k].ws, lg: table[k].lg, known: true };
    }
    return { ws: DEFAULT_DIMS.ws, lg: DEFAULT_DIMS.lg, known: false };
  }

  // ── Rotations : arrivée → départ du même avion ──
  // entries = { flights: { key: { stand, block, out, type, reg } }, links: { arrKey: depKey }, unlinks: { "arrKey>depKey": 1 }, unavs: [] }
  const fe = (E, key) => (E && E.flights && key && E.flights[key]) || {};
  const regOf = (f, E) => (f ? (fe(E, f.key).reg || f.reg || "") : "");
  function buildRotations(flights, entries) {
    const E = entries || {}, links = E.links || {}, unl = E.unlinks || {};
    const byKey = new Map(flights.map((f) => [f.key, f]));
    const linked = new Set(Object.keys(links).concat(Object.values(links)));
    const used = new Set(), rots = [];
    const pair = (a, d, how) => { used.add(a.key); used.add(d.key); rots.push({ id: a.key, arr: a, dep: d, how }); };
    const okGap = (a, d, maxH) => d.sched - a.sched >= 15 * MIN && d.sched - a.sched <= maxH * 3600000;
    const free = (f) => !used.has(f.key) && !linked.has(f.key);
    // 1. liens saisis
    for (const [ak, dk] of Object.entries(links)) {
      const a = byKey.get(ak), d = byKey.get(dk);
      if (a && d && !used.has(ak) && !used.has(dk)) pair(a, d, "manuel");
    }
    // 2. même immatriculation : chaque arrivée avec le départ qui la suit
    const byReg = new Map();
    for (const f of flights) { const r = regOf(f, E); if (r && !f.cancelled) { if (!byReg.has(r)) byReg.set(r, []); byReg.get(r).push(f); } }
    for (const list of byReg.values()) {
      list.sort((x, y) => x.sched - y.sched);
      for (let i = 0; i + 1 < list.length; i++) {
        const a = list[i], d = list[i + 1];
        if (a.dir === "A" && d.dir === "D" && free(a) && free(d) && okGap(a, d, 30) && !unl[a.key + ">" + d.key]) { pair(a, d, "immat"); i++; }
      }
    }
    // 3. même compagnie, numéro voisin, retour vers la provenance, 20 min à 6 h plus tard
    const num = (f) => { const m = /(\d+)\D*$/.exec(f.n); return m ? Number(m[1]) : NaN; };
    const deps = flights.filter((f) => f.dir === "D" && !f.cancelled);
    for (const a of flights) {
      if (a.dir !== "A" || a.cancelled || !free(a) || !a.al) continue;
      let best = null;
      for (const d of deps) {
        if (!free(d) || d.al !== a.al || !(Math.abs(num(d) - num(a)) <= 1) || (d.code && a.code && d.code !== a.code)) continue;
        const ra = regOf(a, E), rd = regOf(d, E);
        if ((ra && rd && ra !== rd) || !okGap(a, d, 6) || d.sched - a.sched < 20 * MIN || unl[a.key + ">" + d.key]) continue;
        if (!best || d.sched < best.sched) best = d;
      }
      if (best) pair(a, best, "n° de vol");
    }
    // 4. nuit au sol : arrivée du soir, départ avant 08:00 Z vers la même ville avec le numéro suivant (AF 7344 → AF 7345).
    // Le numéro précédent ne compte pas : c'est l'aller du lendemain d'une compagnie basée, pas forcément le même avion.
    for (const d of deps) {
      if (!free(d) || (d.sched - dayStart(d.sched)) / 3600000 >= 8) continue;
      const a = flights.find((x) => x.dir === "A" && !x.cancelled && free(x) && x.al && x.al === d.al && num(d) === num(x) + 1 && x.code === d.code &&
        x.sched < dayStart(d.sched) && okGap(x, d, 14) && !(regOf(x, E) && regOf(d, E) && regOf(x, E) !== regOf(d, E)) && !unl[x.key + ">" + d.key]);
      if (a) pair(a, d, "n° de vol");
    }
    const since = groundStock(flights, E, { free, pair, unl });
    for (const f of flights) if (!used.has(f.key)) rots.push(f.dir === "A" ? { id: f.key, arr: f, dep: null, how: "" } : Object.assign({ id: f.key, arr: null, dep: f, how: "" }, since.get(f.key)));
    return rots;
  }
  // Avions au sol par compagnie, pour les vols restés seuls : chaque arrivée ajoute un avion, chaque départ en prend un.
  // - un seul avion possible : c'est lui, la rotation est formée (« compagnie ») ;
  // - plusieurs possibles : on ne devine pas lequel, mais le départ est bien déjà au poste ; présence comptée depuis la
  //   dernière arrivée possible ({ since }) ;
  // - aucun : l'avion n'est pas encore arrivé ({ night: false }), à condition de connaître les arrivées de la veille.
  function groundStock(flights, E, h) {
    const out = new Map(), by = new Map();
    const firstArr = Math.min(...flights.filter((f) => f.dir === "A").map((f) => f.sched)), firstDep = Math.min(...flights.filter((f) => f.dir === "D").map((f) => f.sched));
    for (const f of flights) if (f.src === "site" && f.al && !f.cancelled && h.free(f)) (by.get(f.al) || by.set(f.al, []).get(f.al)).push(f);
    for (const list of by.values()) {
      let stock = [], sure = true;
      for (const f of list.sort((a, b) => a.sched - b.sched)) {
        if (f.dir === "A") {
          if (!stock.length) sure = true;
          // arrivée d'avant les départs connus : elle a pu repartir le soir même
          if (f.sched < firstDep - 150 * MIN) sure = false;
          stock.push(f); continue;
        }
        const rd = regOf(f, E);
        const ok = stock.filter((a) => { const ra = regOf(a, E), g = f.sched - a.sched; return g >= 25 * MIN && g <= 30 * 3600000 && !(ra && rd && ra !== rd) && !h.unl[a.key + ">" + f.key]; });
        if (!ok.length) { if (firstArr < dayStart(f.sched)) out.set(f.key, { night: false }); continue; }
        const a = ok[ok.length - 1];
        stock = stock.filter((x) => x !== a);
        if (ok.length === 1 && !stock.length && sure) h.pair(a, f, "compagnie");
        else { sure = false; out.set(f.key, { since: inBlock(a, E).ms }); }
      }
    }
    return out;
  }
  // Bloc arrivée / départ retenu : saisi > réel du site (± roulage) > estimé > programmé
  function inBlock(a, E) {
    if (!a) return null;
    const e = fe(E, a.key);
    if (e.block) return { ms: e.block, kind: "saisi" };
    if (a.cancelled) return null;
    if (a.act != null) return { ms: a.act + TAXI_IN * MIN, kind: "estimé" };
    if (a.est != null) return { ms: a.est, kind: "estimé" };
    return { ms: a.sched, kind: "prévu" };
  }
  function offBlock(d, E) {
    if (!d) return null;
    const e = fe(E, d.key);
    if (e.block) return { ms: e.block, kind: "saisi" };
    if (d.cancelled) return null;
    if (d.act != null) return { ms: d.act - TAXI_OUT * MIN, kind: "estimé" };
    if (d.est != null) return { ms: d.est, kind: "estimé" };
    return { ms: d.sched, kind: "prévu" };
  }
  // Retard (min) d'une rotation au bloc : heure de bloc estimée ou saisie moins l'heure prévue ; null si pas d'estimation.
  function rotationDelays(r, E) {
    const one = (leg, f) => { const b = leg && f(leg, E); return b && b.kind !== "prévu" && Number.isFinite(leg.sched) ? Math.round((b.ms - leg.sched) / MIN) : null; };
    return { arr: one(r && r.arr, inBlock), dep: one(r && r.dep, offBlock) };
  }
  // Cause d'un conflit liée à un retard : « départ du X retardé (+25 min) », « arrivée du Y en avance / en retard »
  function delayCause(c, E, minLate) {
    const lim = minLate || 10, out = [];
    const me = c.it && c.it.v && c.it.v.r, ot = c.other && c.other.v && c.other.v.r;
    const fmt = (m) => (m > 0 ? "+" : "−") + Math.abs(m) + " min";
    if (me) { const d = rotationDelays(me, E); if (d.arr !== null && Math.abs(d.arr) >= lim) out.push(`arrivée du ${me.arr.n} ${d.arr > 0 ? "en retard" : "en avance"} (${fmt(d.arr)})`); }
    if (ot && ot !== me) { const d = rotationDelays(ot, E); if (d.dep !== null && d.dep >= lim) out.push(`départ du ${ot.dep.n} retardé (${fmt(d.dep)})`); if (d.arr !== null && d.arr <= -lim) out.push(`arrivée du ${ot.arr.n} en avance (${fmt(d.arr)})`); }
    if (me) { const d = rotationDelays(me, E); if (d.dep !== null && d.dep >= lim && c.kind !== "type") out.push(`départ du ${me.dep.n} retardé (${fmt(d.dep)})`); }
    return out.join(" ; ");
  }
  // Tractages saisis (d'un poste à l'autre pendant l'escale), du plus tôt au plus tard : [{ t, stand }].
  // Ils suivent le poste saisi : lus sur le même vol que lui, ignorés si la rotation n'a pas de poste.
  function towsOf(r, E) {
    const ea = fe(E, r.arr && r.arr.key), ed = fe(E, r.dep && r.dep.key), e = ea.stand ? ea : ed.stand ? ed : {};
    return (Array.isArray(e.tows) ? e.tows : []).filter((x) => x && Number.isFinite(x.t) && str(x.stand))
      .map((x) => ({ t: x.t, stand: str(x.stand).toUpperCase() })).sort((a, b) => a.t - b.t);
  }
  // Occupation du poste par une rotation : { startMs, endMs, inB, offB, openStart, openEnd } ou null
  function rotationSpan(r, E, nowMs) {
    const inB = inBlock(r.arr, E), offB = offBlock(r.dep, E);
    if (!inB && !offB) return null;
    const tows = towsOf(r, E);
    let startMs, endMs, openStart = false, openEnd = false;
    if (inB) startMs = inB.ms;
    else {
      openStart = true;
      const zMin = (offB.ms - dayStart(offB.ms)) / MIN;
      if (Number.isFinite(r.since)) startMs = Math.min(r.since, offB.ms - MIN); // avion déjà au sol (voir groundStock)
      else startMs = offB.ms - (zMin < 600 && r.night !== false ? NIGHTSTOP_BEFORE : DEP_ONLY_BEFORE) * MIN;
      if (tows.length) startMs = Math.min(startMs, tows[0].t - DEP_ONLY_BEFORE * MIN); // tracté : il était déjà là avant
    }
    if (offB) {
      endMs = offB.ms;
      // départ estimé avant la fin d'une escale minimale (arrivée en retard) : on garde la rotation minimale
      if (inB && offB.kind !== "saisi") {
        const minRot = Math.min(15, r.arr && r.dep ? Math.max(0, r.dep.sched - r.arr.sched) / MIN : 15) * MIN;
        if (endMs < startMs + minRot) endMs = startMs + minRot;
      }
      if (endMs <= startMs) endMs = startMs + MIN;
    } else if (fe(E, r.arr.key).out) { // arrivée sans départ connu, poste libéré à la main
      endMs = Math.max(startMs + MIN, fe(E, r.arr.key).out);
    } else {
      openEnd = true;
      endMs = startMs + TURN_DEFAULT * MIN;
      const last = tows.filter((x) => x.t > startMs).pop();
      if (last) endMs = Math.max(endMs, last.t + (TOW_MIN + TURN_DEFAULT) * MIN);
      // prolongée seulement si le bloc a été saisi (avion confirmé au poste) : sinon 1 h, pour ne pas bloquer de poste fantôme
      const seen = inB.kind === "saisi" || (last && last.t <= nowMs); // un tractage fait confirme aussi la présence
      if (seen && Number.isFinite(nowMs) && nowMs + 15 * MIN > endMs) endMs = Math.max(endMs, Math.min((last ? last.t : startMs) + OPEN_MAX * MIN, nowMs + 15 * MIN));
    }
    return { startMs, endMs, inB, offB, openStart, openEnd };
  }
  // Postes successifs d'une rotation : segs = [{ stand, startMs, endMs, from, to, towMs }], bad = tractages hors de
  // l'escale (avant le bloc arrivée, après le départ…), ignorés mais signalés. L'ancien poste est libre dès le
  // début du tractage, le nouveau est pris TOW_MIN plus tard.
  function rotationSegments(r, E, sp, stand) {
    const segs = [{ stand: str(stand).toUpperCase(), startMs: sp.startMs, endMs: sp.endMs, from: "", to: "" }], bad = [];
    for (const x of stand ? towsOf(r, E) : []) {
      const cur = segs[segs.length - 1], what = `tractage de ${zTime(x.t)} Z vers ${x.stand}`;
      if (x.t <= cur.startMs) { bad.push(Object.assign({ msg: `${what} ${segs.length > 1 ? "trop proche du précédent" : "avant l'arrivée au bloc"}` }, x)); continue; }
      if (x.t + TOW_MIN * MIN >= sp.endMs) { bad.push(Object.assign({ msg: `${what} trop tard pour le départ` }, x)); continue; }
      cur.endMs = x.t; cur.to = x.stand;
      segs.push({ stand: x.stand, startMs: x.t + TOW_MIN * MIN, endMs: sp.endMs, from: cur.stand, to: "" });
    }
    return { segs, bad };
  }
  // Données affichées d'une rotation (forme commune à la carte, aux listes et au tableau)
  function rotationView(r, E, table) {
    const a = r.arr, d = r.dep, ea = fe(E, a && a.key), ed = fe(E, d && d.key);
    const model = (a && a.model) || (d && d.model) || "";
    return {
      id: r.id, r,
      stand: str(ea.stand || ed.stand).toUpperCase(),
      type: ea.type || ed.type || typeFromModel(model, table), model,
      immat: ea.reg || ed.reg || (a && a.reg) || (d && d.reg) || "",
      vol: a ? a.n : "", volDep: d ? d.n : "", shares: Array.from(new Set([...((a && a.shares) || []), ...((d && d.shares) || [])])),
      origin: a ? (a.code || a.ville) : "", dest: d ? (d.code || d.ville) : "",
      cie: (a && a.cie) || (d && d.cie) || "", term: (d && d.term) || (a && a.term) || "",
      cargo: Boolean((a && a.cargo) || (d && d.cargo)), ga: (a || d).src === "ga",
      porte: (d && d.porte) || "", standFrom: "",
      noGate: Boolean(ea.nogate || ed.nogate),
    };
  }
  // Table porte → poste(s) (saisie dans l'appli : seules les portes au contact, avec passerelle, en ont un)
  // Portes de l'aéroport, par hall et dans l'ordre de l'outil d'affectation. Une porte mixte a deux noms pour une même
  // porte (« 5B/28 ») : les deux mènent à la même ligne de la table, rangée sous le numéro (28).
  // 8B, 8A, 6B et 6A (côté international de 35, 34, 31 et 30) ne servent plus : plus de cloison à cet endroit.
  const GATE_GROUPS = [
    { name: "Hall B1", gates: ["41A", "41B", "43", "45", "44", "42", "40B", "40A"] },
    { name: "Portes mixtes", gates: ["35", "34", "31", "30", "5B/28", "5A/27", "4B/26", "4A/25", "3B/24", "3A/23", "2B/22", "2A/21", "1/20"] },
    { name: "Hall A Inter", gates: ["10", "11", "12", "13", "14", "15", "16", "17"] },
    { name: "Terminal 2", gates: ["A", "C", "E", "G", "H", "F", "D", "B", "I", "J"] },
  ];
  // Portes I et J : sans salle d'embarquement, utilisées pour les vols au large (Raph, 01/01/2027)
  const REMOTE_GATES = new Set(["I", "J"]);
  // Zone attendue d'un vol (nom du groupe de postes), pour proposer un poste ; "" si rien ne l'indique
  const expectedZone = (v) => (v.cargo ? "Fret" : v.ga ? "Aviation Générale" : REMOTE_GATES.has(gateKey(v.porte)) ? "Large" : v.term === "T2" ? "Terminal 2" : v.term === "T1" ? "Terminal 1" : "");
  const GATE_ALIAS = {};
  for (const z of GATE_GROUPS) for (const g of z.gates) { const [a, b] = g.split("/"); if (b) GATE_ALIAS[a] = GATE_ALIAS[g] = b; }
  const gateKey = (g) => { const k = str(g).toUpperCase().replace(/\s+/g, "").replace(/^0+(?=\w)/, ""); return GATE_ALIAS[k] || k; };
  // Liste collée dans « Portes » : une porte par ligne (ou séparées par « ; »), « 43 = 2A » ou « 20 = 8B 8C ».
  // Retourne { gates: { porte: [postes] }, bad: [lignes non comprises] } ; les lignes vides sont ignorées.
  function parseGateList(text, standIds) {
    const known = new Set(standIds), gates = {}, bad = [];
    for (const raw of str(text).split(/[\n;]+/)) {
      const line = raw.trim(); if (!line) continue;
      const m = /^([0-9A-Z]{1,3}(?:\s*\/\s*[0-9A-Z]{1,3})?)\s*(?:=|:|→|->)\s*(.+)$/i.exec(line);
      const list = m ? m[2].toUpperCase().split(/[\s,+]+/).filter(Boolean) : [];
      if (!list.length || list.some((x) => !known.has(x))) bad.push(line); else gates[gateKey(m[1])] = list;
    }
    return { gates, bad };
  }
  function gateStands(gates, porte) {
    const k = gateKey(porte);
    if (!k || !gates) return [];
    for (const [g, list] of Object.entries(gates)) if (gateKey(g) === k) return (list || []).map((x) => str(x).toUpperCase()).filter(Boolean);
    return [];
  }
  // Créneaux du jour : items = rotations placées (avec poste), unplaced = à placer.
  // Sans poste saisi, le poste est déduit de la porte de départ (E.gates) : premier poste de la porte sans
  // problème sur le créneau (libre, écart de 20 min, ni neutralisé ni neutralisant, type prévu sur le poste) ;
  // à défaut, le vol reste à placer. Marqué v.standFrom = "porte" (à confirmer).
  // place = { ctx, ops, ids } (facultatif) : contexte des neutralisations et règles par type.
  function rotationItems(rots, E, dayStartMs, nowMs, table, place) {
    const items = [], unplaced = [], guess = [];
    for (const r of rots) {
      const sp = rotationSpan(r, E, nowMs);
      if (!sp) continue;
      const v = rotationView(r, E, table);
      if (v.stand) { // un créneau par poste : sp.openStart / openEnd ne valent que pour le premier / le dernier
        const { segs, bad } = rotationSegments(r, E, sp, v.stand);
        segs.forEach((g, n) => {
          const s = (g.startMs - dayStartMs) / MIN, e = (g.endMs - dayStartMs) / MIN;
          if (e <= 0 || s >= MINUTES_IN_DAY) return;
          items.push({ v: Object.assign({}, v, { stand: g.stand, seg: n, segKey: n ? v.id + "#" + n : v.id, badTow: n ? "" : bad.map((b) => b.msg).join(" ; ") }),
            parking: g.stand, start: s, end: e, towFrom: g.from, towTo: g.to,
            sp: Object.assign({}, sp, { openStart: sp.openStart && !g.from, openEnd: sp.openEnd && !g.to }) });
        });
        continue;
      }
      const start = (sp.startMs - dayStartMs) / MIN, end = (sp.endMs - dayStartMs) / MIN;
      if (end <= 0 || start >= MINUTES_IN_DAY) continue;
      const it = { v, parking: v.stand, start, end, sp };
      if (!v.noGate && gateStands(E && E.gates, v.porte).length) guess.push(it);
      else unplaced.push(it);
    }
    guess.sort((a, b) => a.start - b.start);
    const pl = place || {}, ix = occupancyIndex(items, pl.ctx), known = new Set(pl.ids || []);
    const fits = (it, p) => !slotProblem(ix, p, it.v.type, it.start, it.end, it.v.id, it.sp) &&
      !(pl.ops && it.v.type && known.has(p) && !compatibleStands(it.v.type, pl.ops, [p]).length);
    // Type inconnu : les postes réservés aux gros porteurs (tous les types prévus ≥ 52 m d'envergure, ex. 8B, 10D)
    // passent après les autres postes de la porte — un avion sans type est le plus souvent un code C.
    const rb = (pl.ops && pl.ops.RULES_BY_TYPE) || {}, wideOnly = new Map();
    const isWide = (p) => {
      if (!wideOnly.has(p)) { const t = typesAllowedOnStand(p, rb); wideOnly.set(p, t.length > 0 && t.every((x) => typeDims(x, pl.ctx && pl.ctx.dims).ws >= 52)); }
      return wideOnly.get(p);
    };
    for (const it of guess) {
      let list = gateStands(E.gates, it.v.porte);
      if (!it.v.type && pl.ops) list = list.filter((p) => !isWide(p)).concat(list.filter(isWide));
      // aucun poste de la porte ne convient : le vol reste « à placer » (avec un poste proposé), plutôt que d'être posé
      // d'office sur un poste en conflit — une déduction ne doit jamais fabriquer de conflit (65 signalés le 02/01/2027)
      const free = list.find((p) => fits(it, p));
      if (free) { it.v.stand = free; it.v.standFrom = "porte"; it.parking = free; items.push(it); occupancyAdd(ix, it); } else unplaced.push(it);
    }
    items.waiting = unplaced.length;
    return { items, unplaced };
  }

  // ── Phases et géométrie ──
  function computePhase(seg, t) {
    if (!seg || !Number.isFinite(t)) return null;
    const start = Number(seg.start), end = Number(seg.end);
    if (Number.isNaN(start) || Number.isNaN(end)) return null;
    if (t >= start && t < end) return { phase: "parked", p: 1, sinceBlock: start > 0 ? t - start : Infinity };
    // départ seul (avion déjà là, arrivée inconnue) : pas d'arrivée inventée à l'heure supposée
    if (start > 0 && !(seg.sp && seg.sp.openStart) && t >= start - ARRIVAL_MIN && t < start) return { phase: "arriving", p: (t - (start - ARRIVAL_MIN)) / ARRIVAL_MIN };
    if (end < MINUTES_IN_DAY && t >= end && t < end + DEPART_MIN) return { phase: "departing", p: (t - end) / DEPART_MIN };
    return null;
  }
  // Les 4 emplacements du poste 70 ("70", "70/", "70.", "70_") partagent la même fiche MUA.
  const muaKey = (id) => str(id).toUpperCase().replace(/[\/._]+$/, "");
  function getMua(id, MUA) {
    if (!MUA) return null;
    const k = str(id).toUpperCase();
    return MUA[k] || MUA[muaKey(k)] || null;
  }
  function departMode(id, type, MUA) {
    const m = getMua(id, MUA);
    if (!m || !m.mode) return "auto";
    if (m.mode === "mixte") return AUTONOMOUS_TYPE_RE.test(String(type || "")) ? "auto" : "push";
    return m.mode;
  }
  function aircraftPose(stand, dims, ph, mode, pxPerM) {
    const rad = stand[2] * Math.PI / 180, dx = Math.cos(rad), dy = Math.sin(rad);
    const back = stand[3] ? 0 : dims.lg * pxPerM * 0.4; // repère = point d'arrêt (train avant)
    let cx = stand[0] - dx * back, cy = stand[1] - dy * back, hdg = rad, alpha = 1;
    if (ph.phase === "arriving") {
      const e = 1 - Math.pow(1 - ph.p, 2);
      const d = (1 - e) * 95 * pxPerM;
      cx -= dx * d; cy -= dy * d;
      alpha = Math.min(1, ph.p * 4);
    } else if (ph.phase === "departing") {
      const e = ph.p * ph.p * (3 - 2 * ph.p);
      if (mode === "push") { const d = e * 65 * pxPerM; cx -= dx * d; cy -= dy * d; }
      else { const d = e * 80 * pxPerM; hdg = rad + e * 0.7; cx += Math.cos(rad + e * 0.35) * d; cy += Math.sin(rad + e * 0.35) * d; }
      alpha = ph.p > 0.75 ? Math.max(0, (1 - ph.p) / 0.25) : 1;
    }
    return { cx, cy, hdg, alpha };
  }
  // ── Roulage estimé (réseau des voies OSM : data/taxi-data.js) ──
  // Aucune position réelle au sol : l'avion suit le plus court chemin sur les voies, de la piste au
  // poste (TAXI_IN min avant le bloc) ou du poste au point d'arrêt puis au décollage (TAXI_OUT min après).
  const RUNWAY_COST = 20;             // rouler sur une piste coûte cher : on ne l'emprunte qu'en dernier recours
  const OFF_AIP_COST = 6;             // bretelles G7-G11 d'OSM (inconnues des opérations) : seulement si rien d'autre
  const TAXI_NETS = new WeakMap();
  function taxiNet(data) {
    let N = TAXI_NETS.get(data);
    if (N) return N;
    const nodes = data.graph.nodes, n = nodes.length, adj = Array.from({ length: n }, () => []);
    for (const [u, v, L, r] of data.graph.edges) { adj[u].push([v, L, r]); adj[v].push([u, L, r]); }
    const comp = new Int32Array(n).fill(-1);
    let main = -1, size = 0;
    for (let i = 0; i < n; i++) {
      if (comp[i] >= 0) continue;
      const s = [i]; comp[i] = i; let k = 0;
      while (s.length) { const x = s.pop(); k++; for (const [y] of adj[x]) if (comp[y] < 0) { comp[y] = i; s.push(y); } }
      if (k > size) { size = k; main = i; }
    }
    N = { data, nodes, adj, edges: data.graph.edges.filter((e) => comp[e[0]] === main), cache: new Map() };
    TAXI_NETS.set(data, N);
    return N;
  }
  // Point le plus proche sur un tronçon (pistes seules si runway, voies seules sinon)
  function snapNet(N, p, runway) {
    let b = null;
    for (const e of N.edges) {
      if ((e[3] === 1) !== runway) continue;
      const A = N.nodes[e[0]], B = N.nodes[e[1]], dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / L2)) : 0;
      const q = [A[0] + t * dx, A[1] + t * dy], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (!b || d < b.d) b = { e, t, q, d };
    }
    return b;
  }
  function netDistances(N, snap) {
    const n = N.nodes.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), heap = [];
    const up = (k) => { while (k) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
    const down = () => { let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) return; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } };
    const [u, v, L] = snap.e;
    dist[u] = snap.t * L; dist[v] = (1 - snap.t) * L; prev[u] = prev[v] = -2;
    heap.push([dist[u], u]); up(0); heap.push([dist[v], v]); up(1);
    while (heap.length) {
      const top = heap[0], last = heap.pop();
      if (heap.length) { heap[0] = last; down(); }
      const [d, x] = top;
      if (d > dist[x]) continue;
      for (const [y, l, r] of N.adj[x]) { const nd = d + l * (r === 1 ? RUNWAY_COST : r === 2 ? OFF_AIP_COST : 1); if (nd < dist[y]) { dist[y] = nd; prev[y] = x; heap.push([nd, y]); up(heap.length - 1); } }
    }
    return { dist, prev };
  }
  const chainTo = (N, prev, i) => { const out = []; for (let k = i; k >= 0; k = prev[k]) out.push(N.nodes[k]); return out; }; // du nœud i vers le départ

  // Trajet de roulage. kind "arr" (piste → poste) ou "dep" (poste → point d'arrêt → décollage).
  // rw = { ref: "13L/31R", thr: "31R" } : seuil d'atterrissage ou de décollage. Renvoie null si le poste
  // est trop loin du réseau (l'animation simple du poste prend alors le relais).
  function taxiRoute(data, kind, stand, dims, mode, rw, pxPerM) {
    const N = taxiNet(data), m = pxPerM;
    const ends = data.ends[rw.ref]; if (!ends || !ends[rw.thr]) return null;
    const T = ends[rw.thr], E = ends[Object.keys(ends).find((k) => k !== rw.thr)];
    const len = Math.hypot(E[0] - T[0], E[1] - T[1]), u = [(E[0] - T[0]) / len, (E[1] - T[1]) / len];
    const along = (p) => (p[0] - T[0]) * u[0] + (p[1] - T[1]) * u[1];
    const axisD = (p) => Math.abs((p[0] - T[0]) * u[1] - (p[1] - T[1]) * u[0]);
    const onAxis = (a) => [T[0] + u[0] * a, T[1] + u[1] * a];
    const rad = stand[2] * Math.PI / 180, d = [Math.cos(rad), Math.sin(rad)];
    const park = aircraftPose(stand, dims, { phase: "parked" }, mode, m), C = [park.cx, park.cy];
    const pts = [{ p: C, w: 0 }], add = (p, w, rev) => pts.push({ p, w, rev: Boolean(rev) }); // w = lenteur (1 = roulage)
    const rwyNodes = () => {
      const out = [];
      for (let i = 0; i < N.nodes.length; i++) {
        const a = N.adj[i];
        if (axisD(N.nodes[i]) < 12 * m && a.some((x) => x[2] === 1) && a.some((x) => x[2] !== 1)) out.push(i);
      }
      return out;
    };
    if (kind === "arr") {
      const X = [C[0] - d[0] * 55 * m, C[1] - d[1] * 55 * m], sx = snapNet(N, X, false);
      if (!sx || sx.d > 250 * m) return null;
      const dj = netDistances(N, sx);
      let best = null;
      for (const i of rwyNodes()) {
        const a = along(N.nodes[i]);
        if (a < 1200 * m || a > len - 250 * m || !Number.isFinite(dj.dist[i])) continue;
        const c = dj.dist[i] + 0.4 * Math.abs(a - 1800 * m);
        if (!best || c < best.c) best = { i, c, a };
      }
      if (!best) return null;
      const out = [{ p: onAxis(350 * m), w: 0 }, { p: onAxis(best.a), w: 0.2 }];
      for (const p of chainTo(N, dj.prev, best.i)) out.push({ p, w: 1 });
      out.push({ p: sx.q, w: 1 }, { p: X, w: 1.3 }, { p: C, w: 1.8 });
      return finishRoute(out, { fadeIn: 0.05, m });
    }
    // Départ : repoussage (marche arrière dans l'axe) ou sortie autonome en virant
    const B = mode === "push" ? [C[0] - d[0] * 50 * m, C[1] - d[1] * 50 * m] : [C[0] + Math.cos(rad + 0.35) * 30 * m, C[1] + Math.sin(rad + 0.35) * 30 * m];
    add(B, mode === "push" ? 3 : 1.6, mode === "push");
    const sb = snapNet(N, B, false);
    if (!sb || sb.d > 250 * m) return null;
    const dj = netDistances(N, sb);
    let best = null;
    for (const h of data.holds) {
      const a = along(h);
      if (axisD(h) > 160 * m || a < -150 * m || a > 600 * m) continue;
      const s = snapNet(N, h, false); if (!s) continue;
      const i = s.t < 0.5 ? s.e[0] : s.e[1];
      const c = dj.dist[i] + 1.5 * Math.max(0, a); // pleine longueur de préférence, intersection si bien plus court
      if (Number.isFinite(c) && (!best || c < best.c)) best = { i, c, h };
    }
    if (!best) for (const i of rwyNodes()) { // pas de point d'arrêt connu : entrée de piste la plus proche du seuil
      const a = along(N.nodes[i]);
      if (a < -50 * m || a > 500 * m || !Number.isFinite(dj.dist[i])) continue;
      if (!best || dj.dist[i] < best.c) best = { i, c: dj.dist[i], h: N.nodes[i] };
    }
    if (!best) return null;
    add(sb.q, 1);
    for (const p of chainTo(N, dj.prev, best.i).reverse()) add(p, 1);
    add(best.h.slice(0, 2), 1);
    add(best.h.slice(0, 2), 150 * m); // attente au point d'arrêt (poids fixe)
    const a0 = Math.max(0, along(best.h));
    add(onAxis(a0 + 60 * m), 1.2);
    add(onAxis(a0 + 1900 * m), 0.18);
    return finishRoute(pts, { fadeOut: 0.93, m, startHdg: rad, rev0: mode === "push" });
  }
  function finishRoute(pts, o) {
    const L = [0], Tm = [0], rev = [false];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1].p, b = pts[i].p, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      L.push(L[i - 1] + l);
      Tm.push(Tm[i - 1] + (l > 0 ? l * pts[i].w : pts[i].w));
      rev.push(pts[i].rev);
    }
    let revL = 0; for (let i = 1; i < pts.length && rev[i]; i++) revL = L[i];
    return { pts: pts.map((x) => x.p), L, T: Tm, revL, total: Tm[Tm.length - 1], fadeIn: o.fadeIn || 0, fadeOut: o.fadeOut || 1, startHdg: o.startHdg, m: o.m };
  }
  function routeAtL(r, s) {
    const L = r.L; s = Math.max(0, Math.min(L[L.length - 1], s));
    let i = 1; while (i < L.length - 1 && L[i] < s) i++;
    const a = r.pts[i - 1], b = r.pts[i], f = L[i] > L[i - 1] ? (s - L[i - 1]) / (L[i] - L[i - 1]) : 1;
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }
  const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
  // Position, cap et opacité à la fraction p (0..1) du temps de roulage
  function taxiPose(r, p) {
    p = Math.max(0, Math.min(1, p));
    const t = p * r.total, T = r.T;
    let i = 1; while (i < T.length - 1 && T[i] < t) i++;
    const f = T[i] > T[i - 1] ? (t - T[i - 1]) / (T[i] - T[i - 1]) : 1;
    const s = r.L[i - 1] + (r.L[i] - r.L[i - 1]) * f, end = r.L[r.L.length - 1], dl = 18 * r.m;
    const [cx, cy] = routeAtL(r, s);
    let hdg;
    if (s < r.revL) { const a = routeAtL(r, Math.max(0, s - dl)), b = routeAtL(r, Math.min(r.revL, s + dl)); hdg = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI; }
    else {
      const a = routeAtL(r, Math.max(r.revL, s - dl)), b = routeAtL(r, Math.min(end, s + dl));
      hdg = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const bl = 35 * r.m;
      if (r.startHdg !== undefined && s - r.revL < bl) hdg = r.startHdg + angDiff(r.startHdg, hdg) * ((s - r.revL) / bl);
    }
    let alpha = 1;
    if (r.fadeIn && p < r.fadeIn) alpha = p / r.fadeIn;
    if (p > r.fadeOut) alpha = Math.max(0, (1 - p) / (1 - r.fadeOut));
    return { cx, cy, hdg, alpha };
  }
  // Fenêtre de roulage d'un créneau placé (hors tractages, qui ont leur propre tracé)
  function taxiPhase(seg, t) {
    if (!seg || !Number.isFinite(t)) return null;
    const start = Number(seg.start), end = Number(seg.end);
    if (start > 0 && !seg.towFrom && !(seg.sp && seg.sp.openStart) && t >= start - TAXI_IN && t < start) return { phase: "arriving", p: (t - (start - TAXI_IN)) / TAXI_IN };
    if (end < MINUTES_IN_DAY && !seg.towTo && t >= end && t < end + TAXI_OUT) return { phase: "departing", p: (t - end) / TAXI_OUT };
    return null;
  }
  function typesAllowedOnStand(id, rulesByType) {
    const k = str(id).toUpperCase(), out = [];
    for (const type of Object.keys(rulesByType || {})) if ((rulesByType[type] || []).includes(k)) out.push(type);
    return out;
  }
  // Postes possibles pour un type : règles par type si le type y figure, sinon gabarit du poste.
  function compatibleStands(type, ops, ids) {
    const rb = (ops && ops.RULES_BY_TYPE) || {}, gab = (ops && ops.PARKING_MAX_DIMENSIONS) || {};
    const t = str(type), key = rb[t] ? t : Object.keys(rb).find((k) => normType(k) === normType(t));
    const allowed = key ? rb[key] : null, dims = typeDims(t, ops && ops.AIRCRAFT_DIMENSIONS);
    return ids.filter((id) => {
      if (allowed) return allowed.includes(id);
      const g = gab[id] || gab[muaKey(id)];
      return !g || !dims.known || (dims.ws <= g.ws && (!g.lg || dims.lg <= g.lg));
    });
  }

  // ── Indisponibilités de poste : { id, parking, from, to (ms, null = jusqu'à nouvel ordre), reason } ──
  function unavailabilitySlots(unavs, dayStartMs) {
    const out = [];
    for (const u of unavs || []) {
      const parking = str(u && u.parking).toUpperCase();
      if (!parking || !Number.isFinite(u.from)) continue;
      const start = Math.max(0, (u.from - dayStartMs) / MIN);
      const end = Number.isFinite(u.to) ? Math.min(MINUTES_IN_DAY, (u.to - dayStartMs) / MIN) : MINUTES_IN_DAY;
      if (end > start) out.push({ id: u.id, parking, start, end, open: !Number.isFinite(u.to), reason: str(u.reason) || "Indisponibilité" });
    }
    return out;
  }

  // ── Neutralisations MUA (portées du GANTT : isNeutralizationRuleActiveForFlight) ──
  function ruleActive(rule, f, dims) {
    if (!rule) return false;
    const ac = typeDims(f && f.type, dims);
    if (rule.minWs > 0 && (!ac.known || ac.ws < rule.minWs)) return false;
    if (rule.maxWs > 0 && (!ac.known || ac.ws > rule.maxWs)) return false;
    if (Array.isArray(rule.types) && rule.types.length && !rule.types.includes(str(f && f.type))) return false;
    return true;
  }
  function neutralizedTargets(rule, f, dims) {
    if (!ruleActive(rule, f, dims)) return [];
    const out = new Set(rule.neutralizes || []);
    for (const c of rule.conditionalNeutralizes || []) if (ruleActive(c, f, dims)) for (const p of c.neutralizes || []) out.add(p);
    return [...out];
  }
  // Écart (min) entre un créneau et un autre avion du même poste s'il est sous la sécurité, sinon null. Une borne
  // supposée (arrivée ou départ inconnu : sp.openStart / openEnd) ne compte pas : seul un horaire connu alerte.
  function shortGap(start, end, own, o) {
    const a = own || {}, b = o.sp || {};
    const g = o.end <= start ? (a.openStart || b.openEnd ? Infinity : start - o.end) : o.start >= end ? (a.openEnd || b.openStart ? Infinity : o.start - end) : Infinity;
    return g < STAND_GAP ? g : null;
  }
  const gapMsg = (g, it) => `à ${Math.round(g)} min de ${flightLabel(it)} (sécurité ${STAND_GAP} min)`;
  // Pourquoi un poste ne convient pas à un avion de type `type` sur [start, end[ (minutes du jour) ; "" s'il convient.
  function standConflict(stand, type, start, end, ctx) {
    const c = ctx || {}, rules = c.rules || {}, dims = c.dims || {}, me = c.exceptId;
    const over = (x) => x.start < end && x.end > start;
    for (const it of c.items || []) {
      if (it.v.id === me || !over(it)) continue;
      if (it.parking === stand) return `occupé par ${it.v.type || "?"} ${it.v.immat || it.v.vol || it.v.volDep}`;
      if (rules[it.parking] && neutralizedTargets(rules[it.parking], it.v, dims).includes(stand)) return `neutralisé par le ${it.parking}`;
    }
    for (const s of c.unavSlots || []) if (s.parking === stand && over(s)) return `indisponible (${s.reason})`;
    if (rules[stand]) {
      const tg = neutralizedTargets(rules[stand], { type }, dims);
      for (const it of c.items || []) if (it.v.id !== me && over(it) && tg.includes(it.parking)) return `neutraliserait le ${it.parking}`;
    }
    for (const it of c.items || []) {
      if (it.v.id === me || it.parking !== stand) continue;
      const g = shortGap(start, end, c.own, it);
      if (g !== null) return gapMsg(g, it);
    }
    return "";
  }

  // ── Conflits et propositions de poste ──
  // Index des occupations par poste (vols placés, postes neutralisés par eux, indisponibilités) : chaque test de
  // créneau ne regarde que le poste concerné, assez rapide pour tout recalculer à chaque saisie, même sur iPhone.
  const flightLabel = (it) => `${it.v.vol || it.v.volDep || "?"}${it.v.type ? " " + it.v.type : ""}`;
  function occupancyIndex(items, ctx) {
    const c = ctx || {}, rules = c.rules || {}, dims = c.dims || {};
    const ix = { occ: new Map(), neut: new Map(), unav: new Map(), rules, dims, tg: new Map() };
    for (const it of items || []) occupancyAdd(ix, it);
    for (const s of c.unavSlots || []) (ix.unav.get(s.parking) || ix.unav.set(s.parking, []).get(s.parking)).push(s);
    return ix;
  }
  function standTargets(ix, stand, type) { // postes neutralisés par un avion de ce type sur ce poste
    if (!ix.rules[stand]) return [];
    const k = stand + "|" + (type || "");
    if (!ix.tg.has(k)) ix.tg.set(k, neutralizedTargets(ix.rules[stand], { type }, ix.dims).filter((t) => t !== stand));
    return ix.tg.get(k);
  }
  function occupancyAdd(ix, it) {
    (ix.occ.get(it.parking) || ix.occ.set(it.parking, []).get(it.parking)).push(it);
    for (const t of standTargets(ix, it.parking, it.v.type)) (ix.neut.get(t) || ix.neut.set(t, []).get(t)).push(it);
  }
  // Premier problème d'un créneau sur un poste : { kind: overlap | unav | neut | gap, msg, other } ou null.
  function slotProblem(ix, stand, type, start, end, exceptId, own) {
    const over = (x) => x.start < end && x.end > start && !(x.v && x.v.id === exceptId);
    let o = (ix.occ.get(stand) || []).find(over);
    if (o) return { kind: "overlap", other: o, msg: `déjà pris par ${flightLabel(o)} (${fmtTime(Math.max(0, o.start))}–${o.end >= MINUTES_IN_DAY ? "demain" : fmtTime(o.end)})` };
    o = (ix.unav.get(stand) || []).find(over);
    if (o) return { kind: "unav", other: null, msg: `indisponible (${o.reason})` };
    o = (ix.neut.get(stand) || []).find(over);
    if (o) return { kind: "neut", other: o, msg: `neutralisé par ${flightLabel(o)} au ${o.parking}` };
    for (const t of standTargets(ix, stand, type)) {
      o = (ix.occ.get(t) || []).find(over);
      if (o) return { kind: "neut", other: o, msg: `neutraliserait le ${t} (${flightLabel(o)})` };
    }
    for (const x of ix.occ.get(stand) || []) { // until : l'alerte tombe quand le second avion est au bloc
      const g = x.v.id === exceptId ? null : shortGap(start, end, own, x);
      if (g !== null) return { kind: "gap", other: x, until: Math.max(start, x.start), msg: gapMsg(g, x) };
    }
    return null;
  }
  // Vols placés en conflit : poste déjà pris, indisponible, neutralisé, ou type non prévu sur le poste.
  // (ou tractage hors de l'escale). Retourne Map clé de créneau (v.segKey, = id de rotation sans tractage) -> { it, kind, msg, other }.
  function findConflicts(items, ctx, ops, ids) {
    const ix = occupancyIndex(items, ctx), out = new Map(), known = new Set(ids || []);
    for (const it of items || []) {
      const p = slotProblem(ix, it.parking, it.v.type, it.start, it.end, it.v.id, it.sp);
      const key = it.v.segKey || it.v.id;
      if (p) { out.set(key, Object.assign({ it }, p)); continue; }
      if (ops && it.v.type && known.has(it.parking) && !compatibleStands(it.v.type, ops, [it.parking]).length)
        out.set(key, { it, kind: "type", other: null, msg: `${it.v.type} non prévu sur le ${it.parking} (règles par type / gabarit)` });
      else if (it.v.badTow) out.set(key, { it, kind: "tow", other: null, msg: it.v.badTow });
    }
    return out;
  }
  // Postes proposés pour les vols sans poste, du plus tôt au plus tard : chaque proposition retenue occupe son
  // poste pour les suivantes (jamais deux vols proposés au même endroit en même temps).
  // Score : porte au contact connue (+100), zone attendue (+40, aérogare / fret / AG), habitude de la compagnie
  // sur ce poste (+12 par fois, 36 max), poste juste à la taille (les grands postes restent pour les gros porteurs),
  // poste qui neutralise des voisins (−8 par voisin). opts(it) -> { gate: [ids], zone: Set, hist: Map id -> n }.
  function planSuggestions(unplaced, items, ctx, ops, ids, opts) {
    const ix = occupancyIndex(items, ctx), gab = (ops && ops.PARKING_MAX_DIMENSIONS) || {}, out = new Map();
    const list = (unplaced || []).slice().sort((a, b) => a.start - b.start);
    for (const it of list) {
      const o = (opts && opts(it)) || {}, gate = o.gate || [], zone = o.zone || new Set(), hist = o.hist || new Map();
      const type = it.v.type, dims = typeDims(type, ops && ops.AIRCRAFT_DIMENSIONS);
      const cands = [];
      for (const id of compatibleStands(type, ops, ids)) {
        if (slotProblem(ix, id, type, it.start, it.end, it.v.id, it.sp)) continue;
        let s = 0; const why = [];
        if (gate.includes(id)) { s += 100; why.push("porte " + it.v.porte); }
        if (zone.has(id)) { s += 40; why.push("zone"); }
        const h = hist.get(id) || 0; if (h) { s += Math.min(36, 12 * h); why.push("habitude"); }
        const g = gab[id] || gab[muaKey(id)];
        if (g && dims.known && g.ws) s -= Math.max(0, g.ws - dims.ws) * 0.6;
        const tg = standTargets(ix, id, type).length; if (tg) s -= 8 * tg;
        cands.push({ id, s, why });
      }
      cands.sort((a, b) => b.s - a.s || a.id.localeCompare(b.id, "fr", { numeric: true }));
      const top = cands.slice(0, 4);
      out.set(it.v.id, top);
      if (top[0]) occupancyAdd(ix, { v: it.v, parking: top[0].id, start: it.start, end: it.end, sp: it.sp });
    }
    return out;
  }

  // État de chaque poste à l'instant t. Priorité : occupé (arrivée, au poste, départ) > indisponible
  // > neutralisé > libre. Retourne Map id -> { state, it, ph, unav, by, next, until }.
  function standStates(items, t, opts) {
    const o = opts || {}, ids = o.ids || [], rules = o.rules || {}, dims = o.dims || {};
    const slots = o.unavSlots || [];
    const occ = new Map(), neut = new Map(), unav = new Map(), next = new Map();
    for (const it of items || []) {
      const ph = computePhase(it, t);
      if (ph) {
        const cur = occ.get(it.parking);
        if (!cur || (ph.phase === "parked" && cur.ph.phase !== "parked")) occ.set(it.parking, { it, ph });
        if (ph.phase === "parked" && rules[it.parking]) {
          for (const tgt of neutralizedTargets(rules[it.parking], it.v, dims)) if (tgt !== it.parking && !neut.has(tgt)) neut.set(tgt, it);
        }
      }
      if (it.start > t) { const n = next.get(it.parking); if (!n || it.start < n.start) next.set(it.parking, it); }
    }
    for (const s of slots) if (t >= s.start && t < s.end && !unav.has(s.parking)) unav.set(s.parking, s);
    const out = new Map();
    for (const id of ids) {
      const a = occ.get(id), u = unav.get(id), by = neut.get(id), nx = next.get(id) || null;
      if (a) out.set(id, { state: a.ph.phase === "parked" ? "occupied" : a.ph.phase, it: a.it, ph: a.ph, next: nx, until: a.it.end });
      else if (u) out.set(id, { state: "unavailable", unav: u, next: nx, until: u.end });
      else if (by) out.set(id, { state: "neutralized", by, next: nx, until: by.end });
      else out.set(id, { state: "free", next: nx, until: nx ? nx.start : MINUTES_IN_DAY });
    }
    return out;
  }
  function zoneSummary(groups, states) {
    return (groups || []).map((g) => {
      const ids = g.parkings.filter((p) => states.has(p));
      const counts = { free: 0, occupied: 0, arriving: 0, departing: 0, neutralized: 0, unavailable: 0 };
      for (const id of ids) counts[states.get(id).state]++;
      return { name: g.name, shortName: g.shortName, ids, total: ids.length, free: counts.free, counts };
    }).filter((z) => z.total);
  }
  // Mouvements du jour (arrivées et départs réels du programme, tractages) triés par heure.
  function movements(items) {
    const out = [];
    for (const it of items || []) {
      const r = it.v && it.v.r;
      if (it.start > 0 && it.start < MINUTES_IN_DAY && !it.towFrom && (!r || r.arr)) out.push({ kind: "arr", t: it.start, it });
      if (it.towTo) { if (it.end > 0 && it.end < MINUTES_IN_DAY) out.push({ kind: "tow", t: it.end, it }); }
      else if (it.end > 0 && it.end < MINUTES_IN_DAY && (!r || r.dep)) out.push({ kind: "dep", t: it.end, it });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  // ── Démonstration déterministe (aucune donnée réelle) : une journée type sur le jour donné ──
  function demoFeed(dayStartMs, standIds) {
    const DEMO = ["1A", "2A", "2C", "20A", "3A", "4B", "5A", "6A", "7B", "8B", "9A", "10A", "47A", "47C", "47E", "47G", "48A", "48C", "48E", "48G",
      "21", "22", "23", "24D", "25B", "30B", "31E", "34E", "40", "45E", "50", "52", "54", "56", "60N", "62N", "67N",
      "63A", "63C", "63E", "64", "66E", "71", "73", "75", "76", "77", "78", "80", "81", "82", "83B", "83D"];
    const known = new Set(standIds || DEMO);
    const pool = DEMO.filter((s) => known.has(s));
    const small = /^(6[3-6]|7[1-8]|83|[34][0145][CE]|2[1-5])/;
    const wide = new Set(["8B", "30", "40", "50", "52"]);
    const org = ["ORY", "CDG", "LHR", "FCO", "ALG", "TUN", "MAD", "AMS", "LIS", "NTE"];
    const flights = [], entries = { flights: {}, links: {}, unlinks: {}, unavs: [] };
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const L = () => String.fromCharCode(65 + Math.floor(rnd() * 26));
    const mk = (dir, n, t, code, reg, type, term) => ({ key: dir + "|XX" + n + "|demo" + t, dir, n: "XX " + n, al: "XX", cie: "DÉMO", sched: dayStartMs + t * MIN,
      act: null, est: null, cancelled: false, code, ville: code, term, porte: "", zone: "", reg, model: type, src: "site", st: "" });
    pool.forEach((p, i) => {
      if (rnd() < 0.12) return;
      const n = 1 + Math.floor(rnd() * 3);
      let t = 300 + Math.floor(rnd() * 240);
      for (let k = 0; k < n && t < 1260; k++) {
        const dur = small.test(p) ? 35 + Math.floor(rnd() * 40) : wide.has(p) ? 100 + Math.floor(rnd() * 80) : 40 + Math.floor(rnd() * 50);
        const type = wide.has(p) ? ["A330-200", "A330-300", "B787-9"][i % 3] : small.test(p) ? ["ATR 72-600", "E170", "CRJ-700"][i % 3] : ["A320", "B737-800", "A321", "A319", "A320neo"][(i + k) % 5];
        const num = 1000 + 2 * Math.floor(rnd() * 4000), reg = "F" + L() + L() + L() + L(), code = org[(i + k) % org.length];
        const term = /^(4[78])/.test(p) ? "T2" : "T1";
        const a = mk("A", num, t, code, reg, type, term), d = mk("D", num + 1, Math.min(t + dur, 1439), code, reg, type, term);
        flights.push(a, d);
        // les vols du soir restent « à placer » pour montrer la saisie
        if (t < 900) { entries.flights[a.key] = { stand: p }; entries.flights[d.key] = { stand: p }; }
        t += dur + 25 + Math.floor(rnd() * 150);
      }
    });
    // un avion tracté du contact vers le large pendant une longue escale
    const ta = mk("A", 9100, 540, "CDG", "FDEMO", "A320", "T1"), td = mk("D", 9101, 1080, "CDG", "FDEMO", "A320", "T1");
    if (known.has("9A") && known.has("30")) {
      flights.push(ta, td);
      for (const f of [ta, td]) entries.flights[f.key] = { stand: "9A", tows: [{ t: dayStartMs + 615 * MIN, stand: "30" }] };
    }
    entries.unavs.push({ id: "demo-35", parking: "35", from: dayStartMs + 300 * MIN, to: dayStartMs + 1140 * MIN, reason: "Travaux (démo)" },
      { id: "demo-63B", parking: "63B", from: dayStartMs, to: null, reason: "Balisage HS (démo)" });
    return { flights: flights.sort((a, b) => a.sched - b.sched), entries };
  }

  // ── Synchro entre appareils ──
  // Les saisies sont mises à plat en éléments (un champ d'un vol, un lien, une indisponibilité, une porte), chacun
  // daté de sa dernière modification : doc = { élément: [instant, valeur] }, valeur null = supprimé (gardé 4 jours
  // pour que la suppression atteigne les autres appareils). Fusion : pour chaque élément, le plus récent gagne.
  const SEP = "\t";
  function syncItems(E) {
    const o = {}, e = E || {};
    for (const [k, f] of Object.entries(e.flights || {})) for (const [n, v] of Object.entries(f || {})) o["f" + SEP + k + SEP + n] = v;
    for (const [a, d] of Object.entries(e.links || {})) o["l" + SEP + a] = d;
    for (const k of Object.keys(e.unlinks || {})) o["x" + SEP + k] = 1;
    for (const u of e.unavs || []) if (u && u.id) o["u" + SEP + u.id] = u;
    for (const [g, l] of Object.entries(e.gates || {})) o["g" + SEP + g] = l;
    return o;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // Date les éléments changés depuis le dernier passage (now) ; ceux qui ont disparu deviennent des suppressions.
  function syncStamp(doc, E, now) {
    const cur = syncItems(E), out = {}, d = doc || {};
    for (const [k, v] of Object.entries(cur)) { const o = d[k]; out[k] = o && o[1] !== null && same(o[1], v) ? o : [now, v]; }
    for (const [k, o] of Object.entries(d)) if (!(k in cur)) out[k] = o[1] === null ? o : [now, null];
    return out;
  }
  function syncMerge(a, b) {
    const out = Object.assign({}, a || {});
    for (const [k, o] of Object.entries(b || {})) {
      const m = out[k];
      if (!Array.isArray(o) || !Number.isFinite(o[0])) continue;
      if (!m || o[0] > m[0] || (o[0] === m[0] && JSON.stringify(o[1]) > JSON.stringify(m[1]))) out[k] = o; // égalité : même choix partout
    }
    return out;
  }
  function syncEntries(doc) {
    const E = { version: 1, flights: {}, links: {}, unlinks: {}, unavs: [], gates: {} };
    for (const [k, o] of Object.entries(doc || {})) {
      if (!o || o[1] === null || o[1] === undefined) continue;
      const p = k.split(SEP), v = o[1];
      if (p[0] === "f" && p.length === 3) (E.flights[p[1]] || (E.flights[p[1]] = {}))[p[2]] = v;
      else if (p[0] === "l") E.links[p[1]] = v;
      else if (p[0] === "x") E.unlinks[p[1]] = 1;
      else if (p[0] === "u" && v && typeof v === "object") E.unavs.push(v);
      else if (p[0] === "g" && Array.isArray(v)) E.gates[p[1]] = v;
    }
    E.unavs.sort((x, y) => (x.from || 0) - (y.from || 0));
    return E;
  }
  // Oublie les saisies de plus de 3 jours (clé de vol = sens|vol|heure locale) et les suppressions de plus de 4 jours.
  function syncPrune(doc, now) {
    const lim = now - 3 * DAY_MS, out = {};
    for (const [k, o] of Object.entries(doc || {})) {
      if (o[1] === null) { if (o[0] > now - 4 * DAY_MS) out[k] = o; continue; }
      const p = k.split(SEP);
      if (p[0] === "f" || p[0] === "l" || p[0] === "x") { const ms = parisToMs(String(p[1]).split("|")[2] || ""); if (ms != null && ms < lim) continue; }
      if (p[0] === "u" && Number.isFinite(o[1].to) && o[1].to < lim) continue;
      out[k] = o;
    }
    return out;
  }
  const syncEqual = (a, b) => same(Object.keys(a || {}).sort().map((k) => [k, a[k]]), Object.keys(b || {}).sort().map((k) => [k, b[k]]));

  return {
    syncItems, syncStamp, syncMerge, syncEntries, syncPrune, syncEqual,
    MINUTES_IN_DAY, ARRIVAL_MIN, BLOCK_FLASH_MIN, DEPART_MIN, TOW_MIN, STAND_GAP, TAXI_IN, TAXI_OUT, DAY_NAMES, DAY_MS,
    parseTime, fmtTime, dayStart, dayKey, dayStartOf, nowMinutes, zTime, zToMs, parisOffsetMin, parisToMs,
    normalizeFeed, carryEvening, rotationDelays, delayCause, GATE_GROUPS, gateKey, expectedZone, parseGateList, gateStands, typeFromModel, typeDims, buildRotations, inBlock, offBlock, towsOf, rotationSpan, rotationSegments, rotationView, rotationItems,
    computePhase, departMode, aircraftPose, taxiRoute, taxiPose, taxiPhase, typesAllowedOnStand, compatibleStands, getMua, muaKey,
    unavailabilitySlots, neutralizedTargets, standConflict, standStates, zoneSummary, movements, demoFeed,
    occupancyIndex, slotProblem, findConflicts, planSuggestions,
  };
});
