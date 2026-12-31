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
  function normalizeFeed(body) {
    const out = [], seen = new Set();
    const push = (f) => { if (f && !seen.has(f.key)) { seen.add(f.key); out.push(f); } };
    for (const r of (body && body.arr) || []) push(boardFlight(r, "A"));
    for (const r of (body && body.dep) || []) push(boardFlight(r, "D"));
    for (const r of (body && body.ga) || []) push(gaFlight(r));
    return out.sort((a, b) => a.sched - b.sched);
  }

  // ── Types avion ──
  const normType = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  // « Airbus A320 NEO » → « A320neo », « Boeing 737-800 » → « B737-800 », « Embraer 190 » → « E190 »… (clés de la table)
  function typeFromModel(model, table) {
    const raw = str(model).replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const keys = Object.keys(table || {});
    if (table && table[raw]) return raw;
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
    for (const f of flights) if (!used.has(f.key)) rots.push(f.dir === "A" ? { id: f.key, arr: f, dep: null, how: "" } : { id: f.key, arr: null, dep: f, how: "" });
    return rots;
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
  // Occupation du poste par une rotation : { startMs, endMs, inB, offB, openStart, openEnd } ou null
  function rotationSpan(r, E, nowMs) {
    const inB = inBlock(r.arr, E), offB = offBlock(r.dep, E);
    if (!inB && !offB) return null;
    let startMs, endMs, openStart = false, openEnd = false;
    if (inB) startMs = inB.ms;
    else {
      openStart = true;
      const zMin = (offB.ms - dayStart(offB.ms)) / MIN;
      startMs = offB.ms - (zMin < 600 ? NIGHTSTOP_BEFORE : DEP_ONLY_BEFORE) * MIN;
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
      // prolongée seulement si le bloc a été saisi (avion confirmé au poste) : sinon 1 h, pour ne pas bloquer de poste fantôme
      if (inB.kind === "saisi" && Number.isFinite(nowMs) && nowMs + 15 * MIN > endMs) endMs = Math.min(startMs + OPEN_MAX * MIN, nowMs + 15 * MIN);
    }
    return { startMs, endMs, inB, offB, openStart, openEnd };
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
      vol: a ? a.n : "", volDep: d ? d.n : "",
      origin: a ? (a.code || a.ville) : "", dest: d ? (d.code || d.ville) : "",
      cie: (a && a.cie) || (d && d.cie) || "", term: (d && d.term) || (a && a.term) || "",
      cargo: Boolean((a && a.cargo) || (d && d.cargo)), ga: (a || d).src === "ga",
      porte: (d && d.porte) || "", standFrom: "",
      noGate: Boolean(ea.nogate || ed.nogate),
    };
  }
  // Table porte → poste(s) (saisie dans l'appli : seules les portes au contact, avec passerelle, en ont un)
  const gateKey = (g) => str(g).toUpperCase().replace(/\s+/g, "").replace(/^0+(?=\w)/, "");
  function gateStands(gates, porte) {
    const k = gateKey(porte);
    if (!k || !gates) return [];
    for (const [g, list] of Object.entries(gates)) if (gateKey(g) === k) return (list || []).map((x) => str(x).toUpperCase()).filter(Boolean);
    return [];
  }
  // Créneaux du jour : items = rotations placées (avec poste), unplaced = à placer.
  // Sans poste saisi, le poste est déduit de la porte de départ (E.gates) : premier poste de la porte
  // qui n'est pas déjà occupé sur le créneau. Marqué v.standFrom = "porte" (à confirmer).
  function rotationItems(rots, E, dayStartMs, nowMs, table) {
    const items = [], unplaced = [], guess = [];
    for (const r of rots) {
      const sp = rotationSpan(r, E, nowMs);
      if (!sp) continue;
      const start = (sp.startMs - dayStartMs) / MIN, end = (sp.endMs - dayStartMs) / MIN;
      if (end <= 0 || start >= MINUTES_IN_DAY) continue;
      const v = rotationView(r, E, table);
      const it = { v, parking: v.stand, start, end, sp };
      if (v.stand) items.push(it);
      else if (!v.noGate && gateStands(E && E.gates, v.porte).length) guess.push(it);
      else unplaced.push(it);
    }
    guess.sort((a, b) => a.start - b.start);
    for (const it of guess) {
      const free = gateStands(E.gates, it.v.porte).find((p) => !items.some((x) => x.parking === p && x.start < it.end && x.end > it.start));
      if (free) { it.v.stand = free; it.v.standFrom = "porte"; it.parking = free; items.push(it); } else unplaced.push(it);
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
    if (start > 0 && t >= start - ARRIVAL_MIN && t < start) return { phase: "arriving", p: (t - (start - ARRIVAL_MIN)) / ARRIVAL_MIN };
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
  // Premier problème d'un créneau sur un poste : { kind: overlap | unav | neut, msg, other } ou null.
  function slotProblem(ix, stand, type, start, end, exceptId) {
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
    return null;
  }
  // Vols placés en conflit : poste déjà pris, indisponible, neutralisé, ou type non prévu sur le poste.
  // Retourne Map id de rotation -> { it, kind, msg, other }.
  function findConflicts(items, ctx, ops, ids) {
    const ix = occupancyIndex(items, ctx), out = new Map(), known = new Set(ids || []);
    for (const it of items || []) {
      const p = slotProblem(ix, it.parking, it.v.type, it.start, it.end, it.v.id);
      if (p) { out.set(it.v.id, Object.assign({ it }, p)); continue; }
      if (ops && it.v.type && known.has(it.parking) && !compatibleStands(it.v.type, ops, [it.parking]).length)
        out.set(it.v.id, { it, kind: "type", other: null, msg: `${it.v.type} non prévu sur le ${it.parking} (règles par type / gabarit)` });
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
        if (slotProblem(ix, id, type, it.start, it.end, it.v.id)) continue;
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
      if (top[0]) occupancyAdd(ix, { v: it.v, parking: top[0].id, start: it.start, end: it.end });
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
  // Mouvements du jour (arrivées et départs réels du programme) triés par heure.
  function movements(items) {
    const out = [];
    for (const it of items || []) {
      const r = it.v && it.v.r;
      if (it.start > 0 && it.start < MINUTES_IN_DAY && (!r || r.arr)) out.push({ kind: "arr", t: it.start, it });
      if (it.end > 0 && it.end < MINUTES_IN_DAY && (!r || r.dep)) out.push({ kind: "dep", t: it.end, it });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  // ── Démonstration déterministe (aucune donnée réelle) : une journée type sur le jour donné ──
  function demoFeed(dayStartMs, standIds) {
    const DEMO = ["1A", "2A", "2C", "20A", "3A", "4B", "5A", "6A", "7A", "8B", "9A", "10A", "47A", "47C", "47E", "47G", "48A", "48C", "48E", "48G",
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
    MINUTES_IN_DAY, ARRIVAL_MIN, BLOCK_FLASH_MIN, DEPART_MIN, TAXI_IN, TAXI_OUT, DAY_NAMES, DAY_MS,
    parseTime, fmtTime, dayStart, dayKey, dayStartOf, nowMinutes, zTime, zToMs, parisOffsetMin, parisToMs,
    normalizeFeed, gateStands, typeFromModel, typeDims, buildRotations, inBlock, offBlock, rotationSpan, rotationView, rotationItems,
    computePhase, departMode, aircraftPose, typesAllowedOnStand, compatibleStands, getMua, muaKey,
    unavailabilitySlots, neutralizedTargets, standConflict, standStates, zoneSummary, movements, demoFeed,
    occupancyIndex, slotProblem, findConflicts, planSuggestions,
  };
});
