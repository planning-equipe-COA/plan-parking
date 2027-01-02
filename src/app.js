// Plan Parking LFML — interface (renderer).
// Carte vectorielle (data/map-data.js), postes (data/stands-data.js), référentiels (data/ops-data.js).
// Vols : tableau public de l'aéroport (via window.planAPI, process principal). Postes, blocs, liens de
// rotation et indisponibilités : saisis ici (st.entries), enregistrés sur le poste. Logique dans lib/core.js.
(function () {
  "use strict";
  const C = window.PlanCore, MAP = window.MAP_DATA, SD = window.STANDS_DATA, OPS = window.OPS_DATA, TX = window.TAXI_DATA || null;
  const STANDS = SD.STANDS, MUA = SD.MUA, PXM = SD.PX_PER_M;
  const $ = (id) => document.getElementById(id);
  const DRAG = window.matchMedia("(hover: hover) and (pointer: fine)").matches ? 'draggable="true" ' : "";
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC[c]);

  const COLORS = { arriving: "#f59e0b", block: "#22c55e", parked: "#3b82f6", departing: "#f97316", tow: "#c084fc" };
  const THEME = { bg: "#0a0f1a", apron: "#16203a", building: "#2b3856", line: "rgba(148,163,184,0.28)", label: "#64748b", stand: "#93a4bd" };
  const AREA_LABELS = [
    ["TERMINAL 1B", 1297, 324, 0, 1], ["TERMINAL 1A", 1054, 321, 0, 1], ["BLOC CENTRAL", 1038, 261, 0, 1], ["TERMINAL 2", 714, 292, 0, 1],
    ["TWR", 812, 336, 0, 0], ["AVIATION GÉNÉRALE", 222, 700, -75, 1], ["BLOC 40-45", 968, 686, 0, 0], ["BLOC 30-35", 1151, 684, 0, 0], ["BLOC 25", 1336, 709, 0, 0],
    ["G1", 383, 832, 0, 2], ["G2", 572, 789, 0, 2], ["G3", 839, 688, 0, 2], ["G4", 1054, 684, 0, 2], ["G5", 1266, 690, 0, 2], ["G6", 1398, 717, 0, 2],
    ["C3", 270, 935, 0, 2], ["C4", 482, 927, 0, 2], ["C4", 744, 916, 0, 2], ["C5", 936, 730, 0, 2], ["C5", 1142, 728, 0, 2], ["C6", 1469, 784, 0, 2],
    ["L2", 408, 611, 0, 2], ["L3", 510, 380, 0, 2], ["L4", 448, 273, 0, 2],
  ];
  const FIT = { x0: 205, y0: 35, x1: 1660, y1: 960 };
  const GROUP_OF = {};
  for (const g of OPS.PARKING_GROUPS) for (const p of g.parkings) GROUP_OF[p] = g.name;
  const ALL_STANDS = Array.from(new Set(Object.keys(STANDS).concat(Object.keys(MUA), Object.keys(GROUP_OF))));
  // Postes suivis par zone = ceux des groupes de postes (T1, T2, BASC, Large, Mixtes, AG, Fret…)
  const ZONES = OPS.PARKING_GROUPS;
  const ZONE_IDS = ZONES.flatMap((g) => g.parkings);
  const standSort = (a, b) => (parseInt(a, 10) || 999) - (parseInt(b, 10) || 999) || a.localeCompare(b);
  ALL_STANDS.sort(standSort);
  const MIN = 60000;
  // Portes déjà connues (corrections de la Boîte à outils COA) ; le reste se saisit dans « Portes → postes »
  const DEFAULT_GATES = { "41B": ["1A"], "40B": ["4B"], "20": ["8B", "8C"] };
  const emptyEntries = () => ({ version: 1, flights: {}, links: {}, unlinks: {}, unavs: [], gates: Object.assign({}, DEFAULT_GATES) });

  const st = {
    flights: [], entries: emptyEntries(), realEntries: null, sdoc: {}, feed: null, rots: [], unplaced: [], unavSlots: [],
    demo: false, mode: "plan", boardKey: "", zonesKey: "", panel: null, fm: null,
    day: C.dayKey(Date.now()), dayMs: C.dayStart(Date.now()), live: true, t: C.nowMinutes(), playing: false, speed: 1,
    items: [], tags: true, tab: "moves", query: "",
    view: { s: 1, ox: 0, oy: 0 }, drawn: [], hover: null, sel: null,
    dirty: true, lastDraw: 0, lastTick: 0, lastList: -1, listKey: "", lastRebuild: 0,
    autoFit: true, boardFit: "", drag: null, dropStand: null,
  };
  // « Maintenant » d'une saisie : l'heure réelle ; en démonstration, l'heure affichée.
  const nowMs = () => (st.demo ? st.dayMs + st.t * MIN : Date.now());

  // ── Carte : chemins précalculés ──
  const P = (arr) => arr.map((d) => new Path2D(d));
  const paths = { apron: P(MAP.apron), holes: P(MAP.holes), buildings: P(MAP.buildings), lines: P(MAP.lines) };
  if (SD.APRON_PATCH) { // aire des postes 21-23 (SUP AIP), absente de la carte de base
    const q = SD.APRON_PATCH.poly;
    paths.apron.push(new Path2D("M" + q.map((p) => p[0] + " " + p[1]).join("L") + "Z"));
  }

  // Voies de circulation et pistes (OpenStreetMap, data/taxi-data.js)
  const line2d = (pts) => new Path2D("M" + pts.map((p) => p[0] + " " + p[1]).join("L"));
  const taxi = TX ? {
    ways: TX.taxiways.filter((w) => !w.off).map((w) => line2d(w.pts)),
    offWays: TX.taxiways.filter((w) => w.off).map((w) => line2d(w.pts)), // bretelles G7-G11 d'OSM, inconnues des opérations
    runways: TX.runways.map((r) => ({ path: line2d(r.pts), w: r.w })),
    // un libellé par voie, au milieu de son plus long tronçon
    refs: (() => {
      const by = new Map();
      for (const w of TX.taxiways) {
        if (!/^[A-Z]\d{0,2}$/.test(w.ref) || AREA_LABELS.some((l) => l[4] === 2 && l[0] === w.ref)) continue; // déjà nommée sur le plan
        for (let i = 1; i < w.pts.length; i++) {
          const a = w.pts[i - 1], b = w.pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]), o = by.get(w.ref);
          if (!o || l > o.l) by.set(w.ref, { l, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, a: Math.atan2(b[1] - a[1], b[0] - a[0]) });
        }
      }
      return [...by].map(([ref, o]) => ({ ref, ...o, a: Math.abs(o.a) > Math.PI / 2 ? o.a + Math.PI : o.a }));
    })(),
    // point d'arrêt : barre perpendiculaire à la voie la plus proche
    holds: TX.holds.map((h) => {
      let b = null;
      for (const w of TX.taxiways) for (let i = 1; i < w.pts.length; i++) {
        const a = w.pts[i - 1], c = w.pts[i], dx = c[0] - a[0], dy = c[1] - a[1], L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((h[0] - a[0]) * dx + (h[1] - a[1]) * dy) / L2));
        const d = Math.hypot(a[0] + t * dx - h[0], a[1] + t * dy - h[1]);
        if (!b || d < b.d) b = { d, a: Math.atan2(dy, dx) };
      }
      return { x: h[0], y: h[1], a: b ? b.a + Math.PI / 2 : 0 };
    }),
    routes: new Map(),
  } : null;
  // Piste en service pour le roulage estimé : 31 par défaut (mistral), 13 au choix, mémorisé sur l'appareil
  const QFU_KEY = "pp-qfu";
  let qfu = "31";
  try { if (localStorage.getItem(QFU_KEY) === "13") qfu = "13"; } catch (e) { /* rien */ }
  const runwayInUse = () => ({ ref: "13L/31R", thr: qfu === "13" ? "13L" : "31R" });
  function taxiRouteFor(it, kind, dims, mode) {
    if (!taxi) return null;
    const k = [it.parking, kind, qfu, Math.round(dims.lg), mode].join("|");
    if (!taxi.routes.has(k)) taxi.routes.set(k, C.taxiRoute(TX, kind, STANDS[it.parking], dims, mode, runwayInUse(), PXM));
    return taxi.routes.get(k);
  }

  const canvas = $("canvas"), ctx = canvas.getContext("2d"), mapEl = $("map");
  let cw = 0, ch = 0, dpr = 1;
  // Fenêtre agrandie / plein écran : le plan suit (recadré s'il n'a pas été déplacé, sinon agrandi autour du centre)
  function resize() {
    const r = mapEl.getBoundingClientRect(), ow = cw, oh = ch;
    dpr = window.devicePixelRatio || 1;
    cw = Math.max(50, Math.floor(r.width)); ch = Math.max(50, Math.floor(r.height));
    if (ow && oh && (ow !== cw || oh !== ch) && st.mode === "plan") {
      if (st.autoFit) fit();
      else {
        const k = Math.min(cw / ow, ch / oh), v = st.view;
        const [rx, ry] = [(ow / 2 - v.ox) / v.s, (oh / 2 - v.oy) / v.s];
        v.s = Math.max(0.35, Math.min(16, v.s * k)); v.ox = cw / 2 - rx * v.s; v.oy = ch / 2 - ry * v.s;
      }
    }
    if (st.mode === "board") st.boardFit = "";
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + "px"; canvas.style.height = ch + "px";
    drawLoad();
    st.dirty = true;
  }
  // « Plan seul » (iPhone, iPad) : en-tête, zones et barre du temps masqués, le plan prend tout l'écran
  const isSolo = () => document.body.classList.contains("solo");
  function setSolo(on) {
    document.body.classList.toggle("solo", on);
    document.body.classList.remove("side-open");
    $("solo").classList.toggle("active", on);
    resize();
  }
  function fit() {
    const w = FIT.x1 - FIT.x0, h = FIT.y1 - FIT.y0, pad = 16, top = isSolo() ? pad : 62; // top : bandeau des zones
    const s = Math.min((cw - pad * 2) / w, (ch - top - pad) / h);
    st.view = { s, ox: (cw - w * s) / 2 - FIT.x0 * s, oy: top + (ch - top - pad - h * s) / 2 - FIT.y0 * s };
    st.autoFit = true; st.dirty = true;
  }
  function zoomAt(px, py, k) {
    st.autoFit = false;
    const v = st.view, ns = Math.max(0.35, Math.min(16, v.s * k)), f = ns / v.s;
    v.ox = px - (px - v.ox) * f; v.oy = py - (py - v.oy) * f; v.s = ns;
    st.dirty = true;
  }
  function focusStand(id) {
    const sd = STANDS[id]; if (!sd) return;
    st.autoFit = false;
    if (st.view.s < 1.7) st.view.s = 1.7;
    const free = $("panel").classList.contains("hidden") ? cw : Math.max(cw - 360, cw * 0.5);
    st.view.ox = free / 2 - sd[0] * st.view.s; st.view.oy = ch / 2 - sd[1] * st.view.s;
    st.dirty = true;
  }
  const toScreen = (x, y) => [x * st.view.s + st.view.ox, y * st.view.s + st.view.oy];
  const toRef = (px, py) => [(px - st.view.ox) / st.view.s, (py - st.view.oy) / st.view.s];

  // ── Données ──
  // Rotations du jour affiché : placées (items) et à placer (unplaced), indisponibilités du jour
  function rebuild() {
    const E = st.entries;
    st.dayMs = C.dayStartOf(st.day);
    st.rots = C.buildRotations(st.flights, E);
    st.unavSlots = C.unavailabilitySlots(E.unavs, st.dayMs);
    const cctx = { unavSlots: st.unavSlots, rules: OPS.NEUTRALIZATION, dims: OPS.AIRCRAFT_DIMENSIONS };
    const r = C.rotationItems(st.rots, E, st.dayMs, nowMs(), OPS.AIRCRAFT_DIMENSIONS, { ctx: cctx, ops: OPS, ids: ZONE_IDS });
    st.items = r.items; st.unplaced = r.unplaced;
    st.conflicts = C.findConflicts(st.items, cctx, OPS, ZONE_IDS);
    st.sugg = C.planSuggestions(st.unplaced, st.items, cctx, OPS, ZONE_IDS, suggestOpts());
    checkAlerts(); refreshReleve();
    st.lastRebuild = Date.now();
    st.listKey = ""; st.boardKey = ""; st.zonesKey = ""; st.dirty = true;
    drawLoad(); renderDays(); renderEmpty(); renderTabs();
  }
  // Propositions : porte au contact, zone attendue, habitudes de la compagnie pour le cargo (postes saisis ces 3 derniers jours)
  function suggestOpts() {
    const alOf = new Map(st.flights.map((f) => [f.key, f.al])), hist = new Map();
    for (const [k, e] of Object.entries(st.entries.flights || {})) {
      const al = e.stand && alOf.get(k); if (!al) continue;
      const m = hist.get(al) || hist.set(al, new Map()).get(al); m.set(e.stand, (m.get(e.stand) || 0) + 1);
    }
    const zoneIds = new Map(ZONES.map((z) => [z.name, new Set(z.parkings)]));
    return (it) => {
      const v = it.v, leg = v.r.arr || v.r.dep || {}, first = expectedZone(v);
      // habitudes : cargo seulement — ailleurs les postes changent chaque jour (type, retards, annulations, travaux ; Raph, 02/01/2027)
      return { gate: C.gateStands(st.entries.gates, v.porte), zone: zoneIds.get(first) || new Set(), hist: (v.cargo && hist.get(leg.al)) || new Map() };
    };
  }
  const expectedZone = C.expectedZone;
  const bestSugg = (id) => { const l = st.sugg && st.sugg.get(id); return l && l[0] ? l[0] : null; };
  // Conflits encore à venir (fin après l'heure affichée), du plus proche au plus lointain
  const openConflicts = () => [...(st.conflicts || new Map()).values()].filter((c) => (c.until === undefined ? c.it.end : c.until) > st.t).sort((a, b) => a.it.start - b.it.start);
  // Créneau d'une rotation : celui demandé (seg), sinon celui de l'heure affichée, sinon le prochain, sinon le dernier
  function itemOf(id, seg) {
    const l = st.items.filter((i) => i.v.id === id);
    if (seg !== undefined && seg !== "") return l.find((i) => (i.v.seg || 0) === Number(seg)) || null;
    return l.find((i) => C.computePhase(i, st.t)) || l.find((i) => i.end > st.t) || l[l.length - 1] || null;
  }
  const towPhase = (it, ph) => (ph.phase === "departing" && it.towTo) || (ph.phase === "arriving" && it.towFrom);
  const conflictStands = () => new Set(openConflicts().map((c) => c.it.parking));
  const activeAt = (t) => {
    const out = [];
    for (const it of st.items) { const ph = C.computePhase(it, t); if (ph) out.push({ it, ph }); }
    return out;
  };

  // État de chaque poste (libre, occupé, neutralisé, indisponible) à l'instant affiché
  const statesAt = (t) => C.standStates(st.items, t, { ids: ZONE_IDS, rules: OPS.NEUTRALIZATION, dims: OPS.AIRCRAFT_DIMENSIONS, unavSlots: st.unavSlots });
  const hhmm = (m) => (m >= C.MINUTES_IN_DAY ? "demain" : m <= 0 ? "veille" : C.fmtTime(m));

  // ── Dessin ──
  function planePath(c, lg, ws) {
    const hw = Math.max(1.3, lg * 0.052), n = lg / 2, tl = -lg / 2;
    c.beginPath();
    c.moveTo(n, 0);
    c.quadraticCurveTo(n - hw * 0.6, -hw, n - hw * 3.2, -hw);
    c.lineTo(tl + hw * 4, -hw);
    c.quadraticCurveTo(tl + hw, -hw * 0.6, tl, 0);
    c.quadraticCurveTo(tl + hw, hw * 0.6, tl + hw * 4, hw);
    c.lineTo(n - hw * 3.2, hw);
    c.quadraticCurveTo(n - hw * 0.6, hw, n, 0);
    c.closePath();
    for (const g of [-1, 1]) {
      c.moveTo(lg * 0.12, g * hw * 0.6); c.lineTo(-lg * 0.10, g * ws / 2); c.lineTo(-lg * 0.17, g * ws / 2); c.lineTo(-lg * 0.10, g * hw * 0.6); c.closePath();
      c.moveTo(tl + lg * 0.13, g * hw * 0.5); c.lineTo(tl + lg * 0.03, g * ws * 0.19); c.lineTo(tl - lg * 0.005, g * ws * 0.19); c.lineTo(tl + lg * 0.03, g * hw * 0.5); c.closePath();
    }
  }

  function drawBase() {
    const v = st.view, s = v.s;
    ctx.save();
    ctx.translate(v.ox, v.oy); ctx.scale(s, s);
    ctx.fillStyle = THEME.apron; for (const p of paths.apron) ctx.fill(p);
    ctx.fillStyle = THEME.bg; for (const p of paths.holes) ctx.fill(p);
    ctx.fillStyle = THEME.building; for (const p of paths.buildings) ctx.fill(p);
    ctx.strokeStyle = THEME.line; ctx.lineWidth = 1 / s; for (const p of paths.lines) ctx.stroke(p);
    if (taxi) drawTaxiways(s);
    ctx.restore();
    if (taxi) drawTaxiLabels(s);
    // Libellés de zones : typographie de l'app, pas celle de la carte d'origine
    ctx.save();
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const [txt, x, y, rot, kind] of AREA_LABELS) {
      if (kind === 2 && s < 0.75) continue;
      const a = toScreen(x, y);
      const size = kind === 1 ? Math.max(9, Math.min(22, 9.5 * s)) : Math.max(8, Math.min(15, 7 * s));
      ctx.font = `${kind === 1 ? 700 : 600} ${size}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = kind === 1 ? "rgba(226,232,240,0.78)" : kind === 2 ? "rgba(125,211,252,0.5)" : THEME.label;
      ctx.save(); ctx.translate(a[0], a[1]); if (rot) ctx.rotate(rot * Math.PI / 180);
      ctx.fillText(txt, 0, 0); ctx.restore();
    }
    ctx.restore();
  }

  // Pistes (bande grise, axe blanc tireté), lignes de guidage jaunes, points d'arrêt (repère plan déjà appliqué)
  function drawTaxiways(s) {
    ctx.lineCap = "butt"; ctx.lineJoin = "round";
    for (const r of taxi.runways) {
      ctx.strokeStyle = "#1c2536"; ctx.lineWidth = r.w; ctx.stroke(r.path);
      ctx.strokeStyle = "rgba(226,232,240,0.55)"; ctx.lineWidth = Math.max(0.8, 1.2 / s) ; ctx.setLineDash([30 * PXM, 20 * PXM]); ctx.stroke(r.path); ctx.setLineDash([]);
    }
    ctx.strokeStyle = "rgba(250,204,21,0.42)"; ctx.lineWidth = Math.max(0.6, 1.1 / s);
    for (const p of taxi.ways) ctx.stroke(p);
    ctx.strokeStyle = "rgba(148,163,184,0.22)"; ctx.setLineDash([6 * PXM, 6 * PXM]);
    for (const p of taxi.offWays) ctx.stroke(p);
    ctx.setLineDash([]);
    if (s >= 0.9) {
      ctx.strokeStyle = "rgba(250,204,21,0.85)"; ctx.lineWidth = 1.6 / s;
      const hw = 9 * PXM;
      for (const h of taxi.holds) {
        const dx = Math.cos(h.a) * hw, dy = Math.sin(h.a) * hw;
        ctx.beginPath(); ctx.moveTo(h.x - dx, h.y - dy); ctx.lineTo(h.x + dx, h.y + dy); ctx.stroke();
      }
    }
  }
  function drawTaxiLabels(s) {
    ctx.save();
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const size = Math.max(9, Math.min(15, 7 * s));
    ctx.font = `700 ${size}px Inter, system-ui, sans-serif`;
    const inUse = runwayInUse().thr;
    for (const ref of Object.keys(TX.ends)) {
      const pair = Object.entries(TX.ends[ref]);
      for (const [thr, p] of pair) {
        const q = pair.find((x) => x[0] !== thr)[1], a = toScreen(p[0], p[1]), b = toScreen(q[0], q[1]);
        const on = ref === "13L/31R" && thr === inUse, txt = on ? thr + " · en service" : thr;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, off = ctx.measureText(txt).width / 2 + 8; // dans l'axe, vers l'intérieur
        const x = a[0] + (b[0] - a[0]) / L * off, y = a[1] + (b[1] - a[1]) / L * off - size * 1.5;
        if (x < -60 || y < -20 || x > cw + 60 || y > ch + 20) continue;
        ctx.fillStyle = on ? "#fde047" : "rgba(226,232,240,0.6)";
        ctx.fillText(txt, x, y);
      }
    }
    if (s >= 1) {
      ctx.font = `700 ${Math.max(8, Math.min(12, 5 * s))}px Inter, system-ui, sans-serif`;
      for (const r of taxi.refs) {
        const a = toScreen(r.x, r.y);
        if (a[0] < -20 || a[1] < -20 || a[0] > cw + 20 || a[1] > ch + 20) continue;
        ctx.save(); ctx.translate(a[0], a[1]); ctx.rotate(r.a);
        const w = ctx.measureText(r.ref).width + 6, h = 13;
        ctx.fillStyle = "rgba(10,15,26,0.85)"; ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.fillStyle = "#facc15"; ctx.fillText(r.ref, 0, 0.5);
        ctx.restore();
      }
    }
    ctx.font = "500 9px Inter, system-ui, sans-serif"; ctx.textAlign = "right"; ctx.textBaseline = "bottom";
    ctx.fillStyle = "rgba(148,163,184,0.6)";
    ctx.fillText(cw < 560 ? "Voies © OpenStreetMap" : "Roulage estimé · voies © contributeurs OpenStreetMap (ODbL)", cw - 6, ch - 4);
    ctx.restore();
  }

  // Postes : axe d'entrée, repère d'arrêt et numéro. occ = Map poste -> couleur d'occupation.
  const BLOCKED = { neutralized: "#64748b", unavailable: "#ef4444" };
  function drawStands(occ, states) {
    const s = st.view.s;
    const size = Math.max(8.5, Math.min(14, 6.4 * s));
    ctx.save();
    ctx.lineCap = "round";
    for (const id of Object.keys(STANDS)) {
      const sd = STANDS[id], rad = sd[2] * Math.PI / 180, dx = Math.cos(rad), dy = Math.sin(rad);
      const col = occ.get(id) || BLOCKED[(states.get(id) || {}).state];
      const hot = st.dropStand === id || (st.sel && st.sel.kind === "stand" && st.sel.id === id) || (st.hover && st.hover.kind === "stand" && st.hover.id === id);
      const back = sd[3] ? 14 : 26, fwd = sd[3] ? 14 : 5;
      const a = toScreen(sd[0] - dx * back, sd[1] - dy * back), b = toScreen(sd[0] + dx * fwd, sd[1] + dy * fwd), o = toScreen(sd[0], sd[1]);
      ctx.strokeStyle = hot ? "#fde047" : (col ? col : "rgba(148,163,184,0.42)");
      ctx.globalAlpha = col && !hot ? 0.55 : 1;
      ctx.lineWidth = hot ? 2 : Math.max(1, 0.55 * s);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      const tk = Math.max(2.5, 2.4 * s);
      ctx.beginPath(); ctx.moveTo(o[0] - dy * tk, o[1] + dx * tk); ctx.lineTo(o[0] + dy * tk, o[1] - dx * tk); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
    const cs = conflictStands(); // anneau rouge fixe (pas d'animation continue : batterie de l'iPhone)
    if (cs.size) {
      ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 2.2;
      for (const id of cs) {
        const sd = STANDS[id]; if (!sd) continue;
        const l = toScreen(sd[4], sd[5]);
        ctx.beginPath(); ctx.arc(l[0], l[1], size * 1.25 + 4, 0, Math.PI * 2); ctx.stroke();
      }
    }
    for (const id of Object.keys(STANDS)) {
      const sd = STANDS[id], l = toScreen(sd[4], sd[5]);
      if (l[0] < -30 || l[1] < -30 || l[0] > cw + 30 || l[1] > ch + 30) continue;
      const ss = states.get(id), col = occ.get(id) || BLOCKED[(ss || {}).state];
      const sel = st.dropStand === id || (st.sel && st.sel.kind === "stand" && st.sel.id === id);
      const hov = st.hover && st.hover.kind === "stand" && st.hover.id === id;
      const dropOk = st.drag && st.drag.ok.has(id);
      const label = id.replace(/[\/._]$/, "");
      if (sel || hov || col || dropOk) {
        const w = ctx.measureText(label).width + 8, h = size + 5;
        ctx.fillStyle = sel ? "#fde047" : hov ? "#e2e8f0" : dropOk ? "#059669" : col;
        roundRect(l[0] - w / 2, l[1] - h / 2, w, h, 4); ctx.fill();
        ctx.fillStyle = sel || hov ? "#0a0f1a" : "#ffffff";
      } else {
        ctx.fillStyle = ss && ss.state === "free" ? "#6ee7b7" : THEME.stand;
      }
      ctx.fillText(label, l[0], l[1] + 0.5);
    }
    ctx.restore();
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function draw(now) {
    st.dirty = false; st.lastDraw = now;
    const states = statesAt(st.t);
    renderZones(states);
    if (st.mode === "board") {
      const act = activeAt(st.t);
      const nPh = (p) => act.filter((a) => a.ph.phase === p && !towPhase(a.it, a.ph)).length;
      renderKpis(nPh("parked"), nPh("arriving"), nPh("departing"), states);
      renderBoard(states);
      $("clock").textContent = C.fmtTime(st.t);
      if (document.activeElement !== $("slider")) $("slider").value = String(Math.round(st.t));
      return;
    }
    const s = st.view.s, k = PXM * s;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = THEME.bg; ctx.fillRect(0, 0, cw, ch);
    drawBase();

    const act = activeAt(st.t);
    const occ = new Map();
    for (const a of act) {
      const jb = a.ph.phase === "parked" && a.ph.sinceBlock < C.BLOCK_FLASH_MIN;
      occ.set(a.it.parking, a.ph.phase === "parked" ? (jb ? COLORS.block : COLORS.parked) : towPhase(a.it, a.ph) ? COLORS.tow : COLORS[a.ph.phase]);
    }
    drawStands(occ, states);
    drawTows();

    const drawn = [], off = [];
    let nPark = 0, nArr = 0, nDep = 0;
    const pulse = (now % 1300) / 1300;
    // Roulage estimé : arrivées TAXI_IN min avant le bloc, départs TAXI_OUT min après (hors tractages)
    const moving = [], seen = new Set();
    if (taxi) for (const it of st.items) {
      const ph = C.taxiPhase(it, st.t);
      if (!ph || !STANDS[it.parking]) continue;
      const dims = C.typeDims(it.v.type, OPS.AIRCRAFT_DIMENSIONS), mode = C.departMode(it.parking, it.v.type, MUA);
      const r = taxiRouteFor(it, ph.phase === "arriving" ? "arr" : "dep", dims, mode);
      if (!r) continue;
      seen.add(it);
      moving.push({ it, ph, taxi: C.taxiPose(r, ph.p) });
    }
    for (const a of act) { // compteurs : phases du poste (computePhase), inchangées par le roulage
      if (a.ph.phase === "parked") nPark++; else if (towPhase(a.it, a.ph)) { /* tractage : ni arrivée ni départ */ } else if (a.ph.phase === "arriving") nArr++; else nDep++;
    }
    const list = act.filter((a) => !(seen.has(a.it) && a.ph.phase !== "parked")).concat(moving);
    for (const a of list) {
      const it = a.it, ph = a.ph, f = it.v;
      const sd = STANDS[it.parking];
      if (!sd) { if (ph.phase === "parked") off.push(it); continue; }
      const dims = C.typeDims(f.type, OPS.AIRCRAFT_DIMENSIONS);
      const mode = it.towTo ? "push" : C.departMode(it.parking, f.type, MUA);
      const pose = a.taxi || C.aircraftPose(sd, dims, ph, mode, PXM);
      const sc = toScreen(pose.cx, pose.cy);
      const justBlocked = ph.phase === "parked" && ph.sinceBlock < C.BLOCK_FLASH_MIN;
      const color = a.taxi ? COLORS[ph.phase] : occ.get(it.parking);
      const isSel = st.sel && st.sel.kind === "flight" && st.sel.id === f.id;
      const isHov = st.hover && st.hover.kind === "flight" && st.hover.id === f.id;

      if (justBlocked) { // onde « au bloc »
        ctx.save();
        ctx.globalAlpha = (1 - pulse) * 0.8; ctx.strokeStyle = COLORS.block; ctx.lineWidth = Math.max(2, 2 * s);
        ctx.beginPath(); ctx.arc(sc[0], sc[1], (dims.ws / 2) * k * (0.7 + pulse * 0.9), 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.globalAlpha = pose.alpha;
      ctx.translate(sc[0], sc[1]); ctx.rotate(pose.hdg); ctx.scale(k, k);
      if (!a.taxi && ((ph.phase === "departing" && mode === "push" && ph.p < 0.75) || (ph.phase === "arriving" && it.towFrom))) { // tracteur de repoussage
        ctx.fillStyle = "#facc15"; ctx.strokeStyle = "#0a0f1a"; ctx.lineWidth = 0.35;
        ctx.beginPath(); ctx.rect(dims.lg / 2 + 1.2, -1.7, 5, 3.4); ctx.fill(); ctx.stroke();
      }
      planePath(ctx, dims.lg, dims.ws);
      ctx.lineJoin = "round";
      ctx.shadowColor = "rgba(0,0,0,0.55)"; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
      ctx.fillStyle = color; ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.strokeStyle = isSel ? "#fde047" : isHov ? "#ffffff" : "rgba(255,255,255,0.55)";
      ctx.lineWidth = (isSel || isHov ? 2.4 : 1) / Math.max(0.6, Math.min(k, 3));
      ctx.stroke();
      ctx.restore();
      drawn.push({ it, ph, mode, justBlocked, x: sc[0], y: sc[1], r: Math.max(9, Math.max(dims.ws, dims.lg) / 2 * k * 0.8), color, alpha: pose.alpha });
    }
    st.drawn = drawn;
    if (st.tags) drawTags(drawn);

    $("clock").textContent = $("soloClock").textContent = C.fmtTime(st.t);
    if (document.activeElement !== $("slider")) $("slider").value = String(Math.round(st.t));
    renderKpis(nPark, nArr, nDep, states);
    renderOffMap(off, states);
  }
  // Tractage en cours : trait pointillé entre les deux postes (le cheminement réel n'est pas connu)
  function drawTows() {
    for (const it of st.items) {
      if (!it.towTo || st.t < it.end || st.t >= it.end + C.TOW_MIN) continue;
      const a = STANDS[it.parking], b = STANDS[it.towTo]; if (!a || !b) continue;
      const p = toScreen(a[0], a[1]), q = toScreen(b[0], b[1]), txt = compactTags() ? `${it.parking} → ${it.towTo}` : `Tractage ${it.v.immat || it.v.vol || it.v.volDep} · ${it.parking} → ${it.towTo}`;
      ctx.save();
      ctx.strokeStyle = COLORS.tow; ctx.lineWidth = 2; ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = "600 11px Inter, system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const w = ctx.measureText(txt).width + 14, x = p[0] + (q[0] - p[0]) * 0.65, y = p[1] + (q[1] - p[1]) * 0.65; // plus près de l'arrivée : l'étiquette de l'avion reste lisible
      ctx.fillStyle = "rgba(10,15,26,0.92)"; roundRect(x - w / 2, y - 10, w, 20, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#e9d5ff"; ctx.fillText(txt, x, y + 0.5);
      ctx.restore();
    }
  }
  function renderKpis(nPark, nArr, nDep, states) {
    let nFree = 0; for (const x of states.values()) if (x.state === "free") nFree++;
    const html = `<span class="k-free" title="Postes libres (ni occupés, ni neutralisés, ni indisponibles)"><b>${nFree}</b> libres</span><span><b>${nPark}</b> au poste</span><span class="k-arr"><b>${nArr}</b> arrivée${nArr > 1 ? "s" : ""}</span><span class="k-dep"><b>${nDep}</b> départ${nDep > 1 ? "s" : ""}</span>` +
      (st.unplaced.length ? `<button class="k-wait" data-act="todo" title="Vols du jour sans poste : clic pour les placer"><b>${st.unplaced.length}</b> à placer</button>` : "");
    if ($("kpis").innerHTML !== html) $("kpis").innerHTML = html;
  }

  // ── Zones : bandeau (vue Plan) et tableau (vue Zones) ──
  const zoneBar = (z, states) => '<span class="zc-bar">' + z.ids.map((id) => `<i class="s-${states.get(id).state}"></i>`).join("") + "</span>";
  function renderZones(states) {
    if (st.mode !== "plan") return;
    const zs = C.zoneSummary(ZONES, states);
    const html = zs.map((z) => `<button class="zc${z.free ? "" : " full"}" data-zone="${esc(z.name)}" title="${esc(z.name)} : ${z.free} poste${z.free > 1 ? "s" : ""} libre${z.free > 1 ? "s" : ""} sur ${z.total}"><span class="zc-name">${esc(z.shortName)}</span><span class="zc-n"><b>${z.free}</b>/${z.total}</span>${zoneBar(z, states)}</button>`).join("");
    if (html !== st.zonesKey) { st.zonesKey = html; $("zones").innerHTML = html; }
  }
  // Dans une case, une heure seule : fin d'occupation (case pleine) ou prochaine arrivée (case libre)
  const tileTime = (m) => (m >= C.MINUTES_IN_DAY ? "J+1" : C.fmtTime(m));
  function tileInfo(id, x) {
    const f = x.it ? x.it.v : null, nx = x.next;
    const who = f ? [[f.vol, f.volDep].filter(Boolean).join(" → "), f.type, f.immat].filter((v) => String(v || "").trim()).join(" · ") : "";
    const nextTxt = nx && nx.sp && nx.sp.openStart ? `prochain avion au plus tard vers ${C.fmtTime(nx.start)}, arrivée non identifiée (départ ${[nx.v.volDep, nx.v.type, nx.v.immat].filter(Boolean).join(" ")})` : nx ? `prochaine arrivée ${C.fmtTime(nx.start)} (${[flightTitle(nx.v, true), nx.v.type, nx.v.immat].filter(Boolean).join(" ")})` : "aucune arrivée prévue ensuite";
    if (x.it && towPhase(x.it, x.ph)) return { l2: f.type || flightTitle(f, x.state === "arriving"), l3: "TRACT", tip: `Poste ${id} : tractage en cours ${x.it.towTo ? "vers le " + x.it.towTo : "depuis le " + x.it.towFrom}, ${who}` };
    switch (x.state) {
      case "occupied": return x.it.towTo ? { l2: "→ " + x.it.towTo, l3: tileTime(x.until), tip: `Poste ${id} occupé : ${who}, tracté vers le ${x.it.towTo} à ${hhmm(x.until)}` }
        : x.it.sp.openEnd ? { l2: f.type || flightTitle(f, x.state === "arriving"), l3: "?", tip: `Poste ${id} occupé : ${who}, départ non connu` }
        : { l2: f.type || flightTitle(f, x.state === "arriving"), l3: tileTime(x.until), tip: `Poste ${id} occupé : ${who}, jusqu'à ${hhmm(x.until)}` };
      case "arriving": return { l2: f.type || flightTitle(f, x.state === "arriving"), l3: "ARR", tip: `Poste ${id} : arrivée en cours, ${who}` };
      case "departing": return { l2: f.type || flightTitle(f, x.state === "arriving"), l3: C.departMode(id, f.type, MUA) === "push" ? "PUSH" : "DÉP", tip: `Poste ${id} : départ en cours, ${who}` };
      case "neutralized": return { l2: "par " + x.by.parking, l3: tileTime(x.until), tip: `Poste ${id} neutralisé par le ${x.by.v.type || "?"} ${x.by.v.immat || ""} au poste ${x.by.parking}, jusqu'à ${hhmm(x.until)}` };
      case "unavailable": return { l2: x.unav.reason, l3: tileTime(x.until), tip: `Poste ${id} indisponible (${x.unav.reason}${x.unav.note ? " — " + x.unav.note : ""}) jusqu'à ${hhmm(x.until)}` };
      default: return { l2: "libre", l3: nx ? C.fmtTime(nx.start) : "", soon: nx && nx.start - st.t <= 30, tip: `Poste ${id} libre, ${nextTxt}` };
    }
  }
  // Bac des vols à placer (vue Zones) : les plus proches de l'heure affichée, à glisser sur une case
  function trayHtml() {
    const list = st.unplaced.filter((it) => it.end > st.t - 30 && it.start < st.t + 360)
      .sort((a, b) => Math.abs(a.start - st.t) - Math.abs(b.start - st.t)).slice(0, 40).sort((a, b) => a.start - b.start);
    if (!st.unplaced.length) return "";
    return `<div class="tray"><span class="tray-lbl" title="Glisser un vol sur une case pour lui donner ce poste">À placer <b>${st.unplaced.length}</b></span><div class="tray-list">` +
      (list.length ? list.map((it) => `<button class="dchip" ${DRAG}data-drag="${esc(it.v.id)}" data-flight="${esc(it.v.id)}" title="Glisser sur un poste, ou clic pour ouvrir"><b>${fmtDayMin(it.v.r.arr ? it.start : it.end)}</b>${esc(it.v.r.arr ? it.v.vol : it.v.volDep)}<small>${esc(it.v.type || it.v.model || "?")}${it.v.porte ? " · porte " + esc(it.v.porte) : ""}${bestSugg(it.v.id) ? " · → " + esc(bestSugg(it.v.id).id) + " ?" : ""}</small></button>`).join("")
        : '<span class="tray-none">Aucun vol à placer dans les 6 h autour de l\'heure affichée.</span>') + "</div></div>";
  }
  function renderBoard(states) {
    if (st.drag) return; // pas de nouveau rendu pendant un glisser-déposer (la case survolée disparaîtrait)
    const sel = st.sel && st.sel.kind === "stand" ? st.sel.id : "";
    const zs = C.zoneSummary(ZONES, states), cs = conflictStands();
    let html = "";
    for (const z of zs) {
      // largeur visée : 3 rangées de cases pour les grosses zones, 2 pour les moyennes, 1 pour les petites
      const cols = z.total > 20 ? Math.ceil(z.total / 3) : z.total > 8 ? Math.ceil(z.total / 2) : z.total;
      html += `<section class="bz${z.free ? "" : " full"}" style="flex:${cols} 1 ${cols * 64 + 18}px"><header><h3>${esc(z.name)}</h3><span class="bz-n"><b>${z.free}</b>libre${z.free > 1 ? "s" : ""} / ${z.total}</span></header>${zoneBar(z, states)}<div class="tiles">`;
      for (const id of z.ids) {
        const x = states.get(id), ti = tileInfo(id, x);
        const guess = x.it && x.it.v.standFrom === "porte", cf = cs.has(id);
        const drag = x.it && x.state === "occupied" ? ` ${DRAG}data-drag="${esc(x.it.v.id)}" data-seg="${x.it.v.seg || 0}"` : "";
        html += `<button class="tile s-${x.state}${x.it && towPhase(x.it, x.ph) ? " tow" : ""}${ti.soon ? " soon" : ""}${guess ? " guess" : ""}${cf ? " conf" : ""}${sel === id ? " sel" : ""}" data-stand="${esc(id)}"${drag} title="${esc((cf ? "⚠ Conflit à revoir sur ce poste. " : "") + (guess ? `D'après la porte ${x.it.v.porte} (à confirmer). ` : "") + ti.tip)}"><b>${esc(id)}</b><em>${esc(ti.l3)}</em><small>${esc(ti.l2)}</small></button>`;
      }
      html += "</div></section>";
    }
    html = trayHtml() + `<div class="bgrid" id="bgrid">${html}</div>`;
    if (html !== st.boardKey) { st.boardKey = html; $("board").innerHTML = html; }
    const fk = cw + "x" + ch + "|" + zs.map((z) => z.total).join(",") + "|" + Boolean(st.unplaced.length);
    if (fk !== st.boardFit) { st.boardFit = fk; fitBoard(); } else if ($("bgrid").style.zoom === "") fitBoard();
  }
  // Agrandit le tableau pour remplir l'écran (plein écran, grand moniteur) sans faire apparaître de défilement
  function fitBoard() {
    const b = $("board"), g = $("bgrid"); if (!b || !g) return;
    if (window.innerWidth <= 760) { g.style.zoom = "1"; return; } // iPhone : cases à taille de doigt, défilement vertical
    const tray = b.querySelector(".tray");
    const avail = b.clientHeight - 24 - 46 - (tray ? tray.offsetHeight + 10 : 0); // 46 : légende en bas
    let lo = 0.7, hi = 2.6;
    for (let i = 0; i < 9; i++) {
      const mid = (lo + hi) / 2; g.style.zoom = String(mid);
      if (g.getBoundingClientRect().height <= avail) lo = mid; else hi = mid;
    }
    g.style.zoom = String(Math.floor(lo * 100) / 100);
  }
  function setMode(mode) {
    if (mode === "board" && isSolo()) setSolo(false);
    st.mode = mode;
    for (const b of $("views").children) b.classList.toggle("active", b.dataset.view === mode);
    $("board").classList.toggle("hidden", mode !== "board");
    mapEl.classList.toggle("board-mode", mode === "board");
    document.body.classList.toggle("board-mode", mode === "board");
    resize();
    st.boardKey = ""; st.boardFit = ""; st.zonesKey = ""; st.dirty = true;
    if (mode === "plan" && st.autoFit) fit();
  }
  function zoomToZone(name) {
    const g = ZONES.find((z) => z.name === name);
    const pts = g ? g.parkings.filter((id) => STANDS[id]).map((id) => STANDS[id]) : [];
    if (!pts.length) return setMode("board"); // zone absente de la carte AIP (ouest, hangars)
    const pad = 70, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
    const top = 70; // place du bandeau des zones
    const s = Math.max(0.35, Math.min(6, Math.min((cw - 48) / (x1 - x0), (ch - top - 48) / (y1 - y0))));
    st.view = { s, ox: (cw - (x1 - x0) * s) / 2 - x0 * s, oy: top + (ch - top - (y1 - y0) * s) / 2 - y0 * s };
    st.autoFit = false; st.dirty = true;
  }

  // Numéro affiché : celui de l'arrivée pendant l'arrivée, sinon celui du départ à venir
  const flightTitle = (f, arriving) => String((arriving ? f.vol || f.volDep : f.volDep || f.vol) || f.immat || f.type || "?").trim();
  // Plan seul, vue d'ensemble : étiquette réduite au poste et au vol, complète dès qu'on zoome
  const compactTags = () => isSolo() && st.view.s < 0.8;
  function drawTags(drawn) {
    // avions d'abord, puis étiquettes posées ; own : une étiquette peut couvrir son propre avion, pas les autres
    const placed = drawn.map((d) => ({ own: d, x: d.x - d.r * 0.7, y: d.y - d.r * 0.7, w: d.r * 1.4, h: d.r * 1.4 }));
    const mr = canvas.getBoundingClientRect(); // boutons et bandeaux posés sur le plan : jamais d'étiquette dessous
    for (const el of mapEl.querySelectorAll(".map-tools, .solo-bar, .zones > .zc")) {
      const r = el.getBoundingClientRect();
      if (r.width) placed.push({ x: r.left - mr.left - 3, y: r.top - mr.top - 3, w: r.width + 6, h: r.height + 6 });
    }
    const hit = (r, d) => placed.some((q) => q.own !== d && r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y);
    const prio = (d) => ((st.sel && st.sel.id === d.it.v.id) || (st.hover && st.hover.id === d.it.v.id)) ? 0 : (d.ph.phase === "parked" && !d.justBlocked ? 2 : 1);
    ctx.save(); ctx.textBaseline = "middle"; ctx.textAlign = "left";
    for (const d of drawn.slice().sort((a, b) => prio(a) - prio(b))) {
      const f = d.it.v, forced = prio(d) === 0, mini = compactTags() && !forced;
      const head = mini ? "" : towPhase(d.it, d.ph) ? "TRACT" : d.ph.phase === "arriving" ? "ARR" : d.ph.phase === "departing" ? (d.mode === "push" ? "PUSH" : "DEP") : (d.justBlocked ? "BLOC" : "");
      const o = String(f.origin || "").trim(), de = String(f.dest || "").trim();
      const title = flightTitle(f, d.ph.phase === "arriving");
      const lines = mini ? [] : [o && de ? `${o} → ${de}` : de ? `→ ${de}` : o ? `de ${o}` : "", [f.type, f.immat].map((x) => String(x || "").trim()).filter(Boolean).join("  ")].filter(Boolean);
      // poste (l'avion cache son numéro sur le plan), vol, puis destination et avion
      ctx.font = "800 11px Inter, system-ui, sans-serif";
      const ws = ctx.measureText(d.it.parking).width + 9;
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      const wt = ctx.measureText(title).width;
      ctx.font = "700 9px Inter, system-ui, sans-serif";
      const wh = head ? ctx.measureText(head).width + 7 : 0;
      ctx.font = "500 10px Inter, system-ui, sans-serif";
      const w = Math.ceil(Math.max(ws + 5 + wt + wh, ...lines.map((l) => ctx.measureText(l).width))) + 12, h = 20 + lines.length * 12, g = d.r + 5;
      const mid = [d.x - w / 2, d.y - h / 2];
      const around = [[d.x - w / 2, d.y + g], [d.x - w / 2, d.y - g - h], [d.x + g, d.y - h / 2], [d.x - g - w, d.y - h / 2],
        [d.x + g * 0.7, d.y + g * 0.7], [d.x - g * 0.7 - w, d.y + g * 0.7], [d.x + g * 0.7, d.y - g * 0.7 - h], [d.x - g * 0.7 - w, d.y - g * 0.7 - h]];
      // vue d'ensemble : avions serrés, on cherche aussi plus loin (le trait relie l'étiquette à l'avion)
      if (d.r < 30) for (const k of [22, 44, 66]) around.push([d.x - w / 2, d.y + g + k], [d.x - w / 2, d.y - g - h - k], [d.x + g + k, d.y - h / 2], [d.x - g - w - k, d.y - h / 2],
        [d.x + k, d.y + g + k], [d.x - w - k, d.y + g + k], [d.x + k, d.y - g - h - k], [d.x - w - k, d.y - g - h - k]);
      if (d.x + d.r < 0 || d.y + d.r < 0 || d.x - d.r > cw || d.y - d.r > ch) continue; // avion hors de l'écran
      const inView = (c) => c[0] >= 2 && c[1] >= 2 && c[0] + w <= cw - 2 && c[1] + h <= ch - 2;
      const clamp = (c) => [Math.max(2, Math.min(cw - w - 2, c[0])), Math.max(2, Math.min(ch - h - 2, c[1]))];
      // plan zoomé : étiquette sur l'avion, ramenée dans l'écran, pour qu'elle ne disparaisse jamais avec lui
      const cands = d.r > 55 ? [clamp(mid), ...around.filter(inView)] : [...around.filter(inView), ...(st.view.s >= 0.8 || forced ? [clamp(mid), ...around.map(clamp)] : [])];
      let box = null;
      for (const c of cands) { const r = { x: c[0], y: c[1], w, h }; if (!hit(r, d)) { box = r; break; } }
      if (!box) { if (!forced) continue; const c = clamp(around[0]); box = { x: c[0], y: c[1], w, h }; }
      placed.push(box);
      ctx.globalAlpha = Math.max(0.3, d.alpha);
      ctx.strokeStyle = d.color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(d.x, d.y); ctx.lineTo(box.x + w / 2, box.y + h / 2); ctx.stroke();
      ctx.fillStyle = "rgba(10,15,26,0.92)"; roundRect(box.x, box.y, w, h, 6); ctx.fill();
      ctx.strokeStyle = d.color; ctx.globalAlpha *= 0.8; ctx.stroke(); ctx.globalAlpha = Math.max(0.3, d.alpha);
      let tx = box.x + 4;
      ctx.fillStyle = d.color; roundRect(tx, box.y + 3, ws, 14, 4); ctx.fill();
      ctx.fillStyle = "#ffffff"; ctx.font = "800 11px Inter, system-ui, sans-serif"; ctx.fillText(d.it.parking, tx + 4.5, box.y + 10.5);
      tx += ws + 5;
      ctx.fillStyle = "#f8fafc"; ctx.font = "600 11px Inter, system-ui, sans-serif"; ctx.fillText(title, tx, box.y + 10.5); tx += wt + 7;
      if (head) { ctx.fillStyle = d.color; ctx.font = "700 9px Inter, system-ui, sans-serif"; ctx.fillText(head, tx, box.y + 10.5); }
      ctx.font = "500 10px Inter, system-ui, sans-serif"; ctx.fillStyle = "#a9b7cc";
      lines.forEach((l, n) => ctx.fillText(l, box.x + 6, box.y + 24 + n * 12));
    }
    ctx.restore();
  }

  // Bande de charge sous le curseur : nombre d'avions au poste par tranche de 10 min.
  function drawLoad() {
    const cv = $("load"), r = $("track").getBoundingClientRect();
    if (!r.width) return;
    const d = window.devicePixelRatio || 1, w = Math.floor(r.width), h = 22;
    cv.width = w * d; cv.height = h * d; cv.style.width = w + "px"; cv.style.height = h + "px";
    const c = cv.getContext("2d"); c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, w, h);
    const bins = new Array(144).fill(0);
    for (const it of st.items) for (let b = Math.max(0, Math.floor(it.start / 10)); b < Math.min(144, Math.ceil(it.end / 10)); b++) bins[b]++;
    const max = Math.max(1, ...bins), bw = w / 144;
    for (let i = 0; i < 144; i++) {
      if (!bins[i]) continue;
      const bh = Math.max(1.5, (bins[i] / max) * (h - 2));
      c.fillStyle = `rgba(56,189,248,${0.22 + 0.5 * bins[i] / max})`;
      c.fillRect(i * bw, h - bh, Math.max(1, bw - 0.6), bh);
    }
  }

  // ── Saisies : postes, blocs, liens de rotation, indisponibilités ──
  const fEntry = (key) => st.entries.flights[key] || {};
  function setField(key, field, val) {
    if (!key) return;
    const e = st.entries.flights[key] || (st.entries.flights[key] = {});
    if (val === null || val === undefined || val === "") delete e[field]; else e[field] = val;
    if (!Object.keys(e).length) delete st.entries.flights[key];
  }
  const rotKeys = (r) => [r.arr && r.arr.key, r.dep && r.dep.key].filter(Boolean);
  const setRot = (r, field, val) => { for (const k of rotKeys(r)) setField(k, field, val); };
  // Poste n° seg de la rotation (0 = premier, sinon après le n-ième tractage appliqué) ; les tractages suivent le poste
  function setStand(r, id, seg) {
    const tows = C.towsOf(r, st.entries), n = Number(seg) || 0;
    if (n) {
      const sp = C.rotationSpan(r, st.entries, nowMs()), g = sp && C.rotationSegments(r, st.entries, sp, C.rotationView(r, st.entries, OPS.AIRCRAFT_DIMENSIONS).stand).segs[n];
      const x = g && tows.find((w) => w.t === g.startMs - C.TOW_MIN * MIN); if (!x) return;
      x.stand = id;
    } else setRot(r, "stand", id);
    setTows(r, tows);
  }
  const setTows = (r, list) => setRot(r, "tows", list.length ? list.slice().sort((a, b) => a.t - b.t) : null);
  // Tractage à l'instant ms vers le poste raw ; « à confirmer » (porte) devient saisi. false si refusé.
  function addTow(r, ms, raw) {
    const id = String(raw || "").trim().toUpperCase(), E = st.entries;
    if (!id) return toast("Indique le poste d'arrivée du tractage"), false;
    if (!ALL_STANDS.includes(id)) return toast(`Poste ${id} inconnu`), false;
    const stand = C.rotationView(r, E, OPS.AIRCRAFT_DIMENSIONS).stand || (itemOf(r.id) || {}).parking;
    if (!stand) return toast("Place d'abord l'avion sur un poste"), false;
    const list = C.towsOf(r, E).concat({ t: ms, stand: id }).sort((a, b) => a.t - b.t);
    const keys = rotKeys(r), flights = Object.assign({}, E.flights);
    for (const k of keys) flights[k] = Object.assign({}, flights[k], { stand, tows: list });
    const E2 = Object.assign({}, E, { flights }), sp = C.rotationSpan(r, E2, nowMs());
    if (!sp) return toast("Vol annulé : pas de tractage possible"), false;
    const plan = C.rotationSegments(r, E2, sp, stand), bad = plan.bad.find((b) => b.t === ms) || plan.bad[0];
    if (bad) return toast("Refusé : " + bad.msg), false;
    if (plan.segs.some((g, i) => i && g.stand === g.from)) return toast(`L'avion est déjà au ${id}`), false;
    setRot(r, "stand", stand); setTows(r, list); commit();
    toast(`Tractage vers le ${id} à ${C.zTime(ms)} Z`);
    return true;
  }
  const rotById = (id) => st.rots.find((r) => r.id === id) || null;
  const roundMin = (ms) => Math.round(ms / MIN) * MIN;
  // Les saisies de plus de 3 jours sont oubliées (clé = sens|vol|heure locale du programme)
  function pruned(E) {
    const lim = Date.now() - 3 * C.DAY_MS, old = (k) => { const ms = C.parisToMs(String(k).split("|")[2] || ""); return ms != null && ms < lim; };
    const out = { version: 1, flights: {}, links: {}, unlinks: {}, unavs: [], gates: E.gates || {}, at: Date.now(), sync: st.sdoc };
    for (const [k, v] of Object.entries(E.flights || {})) if (!old(k)) out.flights[k] = v;
    for (const [k, v] of Object.entries(E.links || {})) if (!old(k)) out.links[k] = v;
    for (const [k, v] of Object.entries(E.unlinks || {})) if (!old(k)) out.unlinks[k] = v;
    out.unavs = (E.unavs || []).filter((u) => !Number.isFinite(u.to) || u.to > lim);
    return out;
  }
  function sanitize(E) {
    const o = E && typeof E === "object" ? E : {};
    return { version: 1, flights: o.flights || {}, links: o.links || {}, unlinks: o.unlinks || {}, unavs: Array.isArray(o.unavs) ? o.unavs : [],
      gates: o.gates && typeof o.gates === "object" ? o.gates : Object.assign({}, DEFAULT_GATES) };
  }
  let saveTimer = null;
  function saveLocal() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => window.planAPI.saveEntries(pruned(st.entries)).then((ok) => { if (!ok) toast("Saisie non enregistrée sur le disque"); }), 250);
  }
  function commit() {
    rebuild(); refreshPanel();
    if (st.fm) renderFlightModal();
    if (st.demo || !window.planAPI) return;
    const now = Date.now();
    st.sdoc = C.syncPrune(C.syncStamp(st.sdoc, st.entries, now), now); // chaque élément modifié est daté
    saveLocal();
    syncSoon();
  }
  function link(aKey, dKey) {
    const E = st.entries;
    for (const [a, d] of Object.entries(E.links)) if (a === aKey || d === dKey) delete E.links[a];
    delete E.unlinks[aKey + ">" + dKey];
    E.links[aKey] = dKey;
    if (!fEntry(dKey).stand && fEntry(aKey).stand) setField(dKey, "tows", fEntry(aKey).tows);
    else if (!fEntry(aKey).stand && fEntry(dKey).stand) setField(aKey, "tows", fEntry(dKey).tows);
    for (const f of ["stand", "type", "reg"]) { // le poste et l'avion saisis d'un côté valent pour la rotation
      const va = fEntry(aKey)[f], vd = fEntry(dKey)[f];
      if (va && !vd) setField(dKey, f, va); else if (vd && !va) setField(aKey, f, vd);
    }
  }
  function unlink(r) {
    const E = st.entries;
    if (E.links[r.arr.key] === r.dep.key) delete E.links[r.arr.key];
    else E.unlinks[r.arr.key + ">" + r.dep.key] = 1;
    setField(r.dep.key, "tows", null);
    setField(r.dep.key, "stand", null); // le départ repart « à placer »
  }
  function addUnav(stand, reason, toText) {
    const from = roundMin(nowMs());
    const to = String(toText || "").trim() ? C.zToMs(toText, from + 6 * 3600e3) : null;
    if (String(toText || "").trim() && (to == null || to <= from)) return toast("Heure de fin invalide (HH:MM Z, après maintenant)");
    st.entries.unavs.push({ id: "u" + Date.now().toString(36), parking: stand, from, to, reason: String(reason || "").trim() || "Indisponible" });
    commit();
  }
  function endUnav(uid) {
    const u = st.entries.unavs.find((x) => x.id === uid); if (!u) return;
    const now = roundMin(nowMs());
    if (u.from >= now) st.entries.unavs = st.entries.unavs.filter((x) => x !== u); else u.to = now;
    commit();
  }
  let toastTimer = null;
  function toast(msg, undoable) {
    const el = $("toast"); el.textContent = msg; el.classList.remove("hidden");
    if (undoable && undoStack.length) { const b = document.createElement("button"); b.className = "toast-undo"; b.dataset.act = "undo"; b.textContent = "Annuler"; el.appendChild(b); }
    el.classList.toggle("with-undo", Boolean(undoable && undoStack.length));
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add("hidden"), undoable ? 7000 : 3200);
  }
  // ── Annuler une attribution de poste (placer, glisser, proposé, retirer) ──
  // On ne garde que les vols touchés par l'action : l'annulation ne défait pas ce qu'un autre appareil a saisi entre-temps.
  const undoStack = [];
  function withUndo(label, fn) {
    const before = JSON.stringify(st.entries.flights), prev = JSON.parse(before);
    fn();
    const now = st.entries.flights || {}, changed = {};
    for (const k of new Set(Object.keys(prev).concat(Object.keys(now)))) if (JSON.stringify(prev[k]) !== JSON.stringify(now[k])) changed[k] = prev[k] || null;
    if (!Object.keys(changed).length) return false;
    undoStack.push({ label, prev: changed, demo: st.demo });
    if (undoStack.length > 30) undoStack.shift();
    renderUndo();
    return true;
  }
  function undo() {
    const u = undoStack.pop();
    if (!u) return toast("Rien à annuler");
    if (u.demo !== st.demo) { undoStack.length = 0; renderUndo(); return toast("Rien à annuler"); }
    for (const [k, e] of Object.entries(u.prev)) { if (e) st.entries.flights[k] = e; else delete st.entries.flights[k]; }
    commit(); renderUndo();
    toast("Annulé : " + u.label);
  }
  function renderUndo() {
    const b = $("undoBtn"); if (!b) return;
    const u = undoStack[undoStack.length - 1];
    b.classList.toggle("hidden", !u);
    b.title = u ? "Annuler : " + u.label + " (⌘Z / Ctrl+Z)" : "";
  }

  // ── Panneaux latéraux ──
  let _offKey = "";
  // Encart « hors carte » : postes suivis sans position sur la carte AIP (zone Ouest 90-93, hangars HC4 et HP5, 53B).
  // Toujours affiché sur le plan (grand écran) ; état du poste, clic = fiche du poste, cible du glisser-déposer.
  const OFF_IDS = ZONE_IDS.filter((p) => !STANDS[p] && !/[\/._]$/.test(p)); // HC4/ HC4. HC4_ : emplacements du HC4
  const OFF_GROUP = (p) => (/^9/.test(p) ? "Zone Ouest" : /^H/.test(p) ? "Hangars" : "Mixtes");
  function renderOffMap(list, states) {
    const occ = new Map();
    for (const it of list) occ.set(it.parking.replace(/[\/._]$/, ""), it);
    const key = OFF_IDS.map((p) => p + ":" + ((occ.get(p) || {}).v || {}).id + ":" + ((states.get(p) || {}).state || "")).join("|") + (st.drag ? "|d" : "");
    if (key === _offKey) return;
    _offKey = key;
    const el = $("offmap");
    el.classList.toggle("hidden", !OFF_IDS.length);
    let g0 = "";
    el.innerHTML = '<span class="offmap-title">Postes hors carte</span>' + OFF_IDS.map((p) => {
      const it = occ.get(p), ss = (states.get(p) || {}).state || "free", g = OFF_GROUP(p);
      const sep = g !== g0 ? `<span class="otile-g">${esc(g)}</span>` : ""; g0 = g;
      const sub = it ? `${it.v.vol || it.v.volDep || ""} ${it.v.type || ""}`.trim() : ss === "free" ? "libre" : ss === "neutralized" ? "neutralisé" : ss === "unavailable" ? "indispo" : "occupé";
      return sep + `<button class="otile s-${it ? "busy" : ss}" data-stand="${esc(p)}" title="Poste ${esc(p)} (hors carte) : ${esc(sub)}"><b>${esc(p)}</b><small>${esc(sub)}</small></button>`;
    }).join("");
    markDrop();
  }

  function flightMatches(f, q) {
    return [...(f.shares || []), f.immat, f.vol, f.volDep, f.type, f.origin, f.dest, f.cie, f.stand].some((x) => String(x || "").toUpperCase().replace(/\s+/g, "").includes(q.replace(/\s+/g, "")));
  }
  function standChip(f) {
    const c = st.conflicts && st.conflicts.get(f.segKey || f.id);
    if (f.stand) return `<span class="row-stand${f.standFrom ? " guess" : ""}${c ? " bad" : ""}" title="${esc(c ? "⚠ " + c.msg : f.standFrom ? `D'après la porte ${f.porte} (à confirmer)` : "")}">${esc(f.stand)}${c ? " ⚠" : ""}</span>`;
    const b = bestSugg(f.id);
    return b ? `<span class="row-stand sugg" title="Proposé : ${esc(b.id)}${b.why.length ? " (" + esc(b.why.join(", ")) + ")" : ""}">${esc(b.id)} ?</span>` : '<span class="row-stand todo">à placer</span>';
  }
  const fmtDayMin = (m) => (m < 0 ? "veille" : m >= C.MINUTES_IN_DAY ? "lendemain" : C.fmtTime(m));
  function renderTabs() {
    const n = st.unplaced.length, k = openConflicts().length;
    $("todoN").textContent = n ? String(n) : "";
    $("confN").textContent = k ? String(k) : "";
    const b = $("confBtn"); b.classList.toggle("hidden", !k); b.textContent = `⚠ ${k}`;
    $("soloConf").classList.toggle("hidden", !k); $("soloConf").textContent = `⚠ ${k}`;
    b.title = k ? `${k} conflit${k > 1 ? "s" : ""} de poste à revoir` : "";
  }
  function renderList() {
    const q = st.query.trim().toUpperCase();
    const el = $("list");
    const bucket = Math.floor(st.t);
    const key = [st.tab, q, st.day, st.items.length, st.unplaced.length, st.lastRebuild, st.tab === "conf" ? Math.floor(st.t / 5) : "", st.tab === "stands" ? activeAt(st.t).map((a) => a.it.parking + a.ph.phase).join(",") : bucket, st.sel ? st.sel.kind + st.sel.id : ""].join("|");
    if (key === st.listKey || st.drag) return;
    st.listKey = key;
    const selId = st.sel && st.sel.kind === "flight" ? st.sel.id : null;
    if (st.tab === "conf") {
      let list = openConflicts();
      if (q) list = list.filter((c) => c.it.parking.includes(q) || flightMatches(c.it.v, q));
      // répartition par cause, pour repérer un réglage qui fabrique des conflits
      const KIND = { overlap: "poste déjà pris", gap: `écart < ${C.STAND_GAP} min`, neut: "neutralisation", unav: "indisponible", type: "type non prévu", tow: "tractage" };
      const cnt = new Map(), inc = (k) => cnt.set(k, (cnt.get(k) || 0) + 1);
      let assumed = 0, fromGate = 0;
      for (const c of list) {
        inc(KIND[c.kind] || c.kind);
        if (c.it.v.standFrom === "porte" || (c.other && c.other.v && c.other.v.standFrom === "porte")) fromGate++;
        if (c.it.sp.openStart || c.it.sp.openEnd || (c.other && c.other.sp && (c.other.sp.openStart || c.other.sp.openEnd))) assumed++;
      }
      const split = [...cnt].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${n} ${k}`).join(" · ")
        + (fromGate ? ` — dont ${fromGate} avec un poste déduit de la porte` : "") + (assumed ? ` — dont ${assumed} avec une arrivée ou un départ supposé` : "");
      el.innerHTML = list.length ? `<div class="list-tip"><b>${list.length} conflit${list.length > 1 ? "s" : ""} :</b> ${esc(split)}.<br>Vols placés sur un poste qui pose problème (à partir de l'heure affichée). Clic : ouvrir le vol et choisir un autre poste.</div>` + list.map((c) => {
        const f = c.it.v, t = f.r.arr ? c.it.start : c.it.end;
        return `<button class="row conf${selId === f.id ? " sel" : ""}" data-flight="${esc(f.id)}" data-time="${Math.max(0, Math.round(c.it.start))}">` +
          `<span class="row-time">${t >= C.MINUTES_IN_DAY ? "J+1" : t < 0 ? "J−1" : C.fmtTime(t)}</span><span class="row-main"><b>${esc([f.vol, f.volDep].filter(Boolean).join(" → "))}</b><small>${esc(c.kind === "type" || c.kind === "tow" ? c.msg : "Poste " + c.msg)}${C.delayCause(c, st.entries) ? `<i class="cause"> — ${esc(C.delayCause(c, st.entries))}</i>` : ""}</small></span>` +
          `<span class="row-stand bad">${esc(c.it.parking)}</span></button>`;
      }).join("") : `<div class="list-empty">${q ? "Aucun conflit ne correspond." : "Aucun conflit de poste à venir."}</div>`;
      return;
    }
    if (st.tab === "moves" || st.tab === "todo") {
      const todo = st.tab === "todo";
      let mv = C.movements(todo ? st.unplaced : st.items.concat(st.unplaced));
      if (q) mv = mv.filter((m) => m.it.parking.includes(q) || flightMatches(m.it.v, q));
      if (!mv.length) {
        el.innerHTML = `<div class="list-empty">${q ? "Aucun mouvement ne correspond." : todo ? "Tous les vols du jour ont un poste." : st.flights.length ? "Aucun mouvement ce jour." : "Aucun vol chargé."}</div>`;
        return;
      }
      let nextIdx = mv.findIndex((m) => m.t >= st.t);
      if (nextIdx < 0) nextIdx = mv.length;
      const nSugg = todo ? st.unplaced.filter((it) => bestSugg(it.v.id)).length : 0;
      el.innerHTML = (todo ? `<div class="list-tip">Vols sans poste. Poste proposé en pointillé (libre, compatible, porte / zone / habitudes) : ✓ pour le valider, ou clic pour choisir.${nSugg ? `<br>${btn(`Placer les ${nSugg} vols proposés`, "sugg-all", {}, "prim")}` : ""}</div>` : "") + mv.map((m, i) => {
        const f = m.it.v, past = m.t < st.t, soon = !past && m.t - st.t <= 15;
        const tow = m.kind === "tow", leg = m.kind === "arr" || (tow && f.r.arr) ? f.r.arr : f.r.dep;
        const route = tow ? `${esc(m.it.parking)} → ${esc(m.it.towTo)}` : m.kind === "arr" ? `de ${esc(f.origin || "?")}` : `vers ${esc(f.dest || "?")}`;
        const blk = !tow && fEntry(leg && leg.key).block ? '<i class="blk-ok" title="Bloc saisi">●</i>' : "";
        return (i === nextIdx ? '<div class="now-line"><span>maintenant</span></div>' : "") + (todo && !f.stand && bestSugg(f.id) ? '<div class="rwrap">' : "") +
          `<button class="row ${m.kind}${past ? " past" : ""}${soon ? " soon" : ""}${selId === f.id ? " sel" : ""}" ${DRAG}data-drag="${esc(f.id)}" data-seg="${f.seg || 0}" data-flight="${esc(f.id)}" data-time="${m.t}" title="Clic : ouvrir · glisser sur un poste : placer">` +
          `<span class="row-time">${C.fmtTime(m.t)}${blk}</span><span class="row-kind">${tow ? "TRAC" : m.kind === "arr" ? "ARR" : "DEP"}</span>` +
          `<span class="row-main"><b>${esc(leg ? leg.n : "—")}</b><small>${esc(f.type || f.model || "type ?")} · ${esc(f.immat || "—")} · ${route}</small></span>` +
          standChip(f) + "</button>" + (todo && !f.stand && bestSugg(f.id) ? `<button class="sugg-ok" data-act="sugg-ok" data-id="${esc(f.id)}" title="Placer au ${esc(bestSugg(f.id).id)}">✓</button></div>` : "");
      }).join("") + (nextIdx === mv.length ? '<div class="now-line"><span>maintenant</span></div>' : "");
      if (st.live || st.playing || st.lastList !== bucket) {
        const nl = el.querySelector(".now-line");
        // pas pendant qu'on fait défiler la liste (souris dessus, ou doigt / molette il y a moins de 20 s)
        if (nl && !el.matches(":hover") && Date.now() - listTouched > 20000) el.scrollTop = Math.max(0, nl.offsetTop - el.clientHeight * 0.35);
      }
      st.lastList = bucket;
      return;
    }
    const occ = new Map();
    for (const a of activeAt(st.t)) occ.set(a.it.parking, a);
    const ids = ALL_STANDS.filter((id) => !q || id.includes(q) || (occ.has(id) && flightMatches(occ.get(id).it.v, q)));
    if (!ids.length) { el.innerHTML = '<div class="list-empty">Aucun poste ne correspond.</div>'; return; }
    let html = "", last = null;
    const byGroup = ids.slice().sort((a, b) => (GROUP_OF[a] || "zz").localeCompare(GROUP_OF[b] || "zz") || standSort(a, b));
    for (const id of byGroup) {
      const g = GROUP_OF[id] || "Autres";
      if (g !== last) { html += `<div class="group">${esc(g)}</div>`; last = g; }
      const a = occ.get(id), sel = st.panel === id;
      const cls = a ? (a.ph.phase === "parked" ? "prk" : a.ph.phase === "arriving" ? "arr" : "dep") : "free";
      html += `<button class="row stand ${cls}${sel ? " sel" : ""}" data-stand="${esc(id)}"><span class="row-stand">${esc(id)}</span>` +
        `<span class="row-main">${a ? `<b>${esc(a.it.v.type || "?")} · ${esc(a.it.v.immat || "—")}</b><small>${esc(a.it.v.origin || "?")} → ${esc(a.it.v.dest || "?")} · ${a.it.sp.openEnd ? "départ non connu" : "jusqu'à " + hhmm(a.it.end)}</small>` : "<small>Libre</small>"}</span></button>`;
    }
    el.innerHTML = html;
  }

  const btn = (label, act, data, cls) => `<button class="btn${cls ? " " + cls : ""}" data-act="${act}"${Object.entries(data || {}).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}>${esc(label)}</button>`;
  function standStateHtml(id, x) {
    if (x && x.state === "neutralized") return `<button class="state neu" data-flight="${esc(x.by.v.id)}">Neutralisé jusqu'à ${hhmm(x.until)} Z — ${esc(x.by.v.type || "?")} ${esc(x.by.v.immat || "")} au poste ${esc(x.by.parking)}</button>`;
    if (x && x.state === "unavailable") return `<div class="state una">Indisponible ${x.unav.open ? "jusqu'à nouvel ordre" : "jusqu'à " + hhmm(x.until) + " Z"} — ${esc(x.unav.reason)}</div>`;
    const nx = x && x.next;
    return `<div class="state free">Libre à ${C.fmtTime(st.t)} Z${nx ? ` · jusqu'à ${C.fmtTime(nx.start)} (${esc(nx.v.vol || nx.v.volDep)} ${esc(nx.v.type || "")})` : ""}</div>`;
  }
  const conflictCtx = (exceptId, own) => ({ own, items: st.items, unavSlots: st.unavSlots, rules: OPS.NEUTRALIZATION, dims: OPS.AIRCRAFT_DIMENSIONS, exceptId });
  // Actions rapides du poste : blocs, placer un vol, indisponibilité
  function standActionsHtml(id, x) {
    let h = '<div class="acts">';
    if (x && x.it) {
      const r = x.it.v.r;
      if (x.it.towTo) { if (x.state === "occupied") h += btn(`Tractage vers le ${x.it.towTo} maintenant`, "tow-now", { id: r.id, seg: x.it.v.seg }, "prim"); }
      if (r.arr && !x.it.towFrom && !fEntry(r.arr.key).block) h += btn(`Bloc arrivée ${r.arr.n} maintenant`, "blk-now", { key: r.arr.key }, x.state === "arriving" ? "prim" : "");
      if (r.dep && !x.it.towTo && !fEntry(r.dep.key).block) h += btn(`Bloc départ ${r.dep.n} maintenant`, "blk-now", { key: r.dep.key }, x.state !== "arriving" ? "prim" : "");
      if (!r.dep && r.arr && !x.it.towTo && !fEntry(r.arr.key).out) h += btn("Poste libéré maintenant", "out-now", { key: r.arr.key }, "prim");
      h += btn(x.it.towTo ? "Ouvrir le vol" : "Ouvrir le vol (blocs, tractage…)", "open", { id: r.id });
    } else if (x && x.next && x.next.v.r.arr && !x.next.towFrom && !fEntry(x.next.v.r.arr.key).block && x.next.start - st.t < 90) {
      h += btn(`Bloc arrivée ${x.next.v.r.arr.n} maintenant`, "blk-now", { key: x.next.v.r.arr.key }, "prim");
    }
    if (x && x.state === "free") {
      const ctx = (it) => conflictCtx(undefined, it.sp);
      const cands = st.unplaced.filter((it) => it.end > st.t && it.start < st.t + 240 && C.compatibleStands(it.v.type, OPS, [id]).length && !C.standConflict(id, it.v.type, it.start, it.end, ctx(it)))
        .sort((a, b) => Math.abs(a.start - st.t) - Math.abs(b.start - st.t)).slice(0, 6);
      if (cands.length) h += '<p class="acts-lbl">Placer ici</p>' + cands.map((it) =>
        `<button class="btn place" data-act="place" data-id="${esc(it.v.id)}" data-stand="${esc(id)}"><b>${fmtDayMin(it.start)}</b> ${esc(it.v.vol || it.v.volDep)} <small>${esc(it.v.type || it.v.model || "type ?")}</small></button>`).join("");
    }
    if (x && x.state === "unavailable") h += btn("Lever l'indisponibilité", "unav-end", { uid: x.unav.id });
    else h += `<p class="acts-lbl">Rendre indisponible</p><div class="unav-form"><input id="unavReason" class="tin" placeholder="Motif : travaux, balisage…" maxlength="60"><input id="unavTo" class="tin t" placeholder="fin Z" maxlength="5" title="Heure de fin (Z). Vide : jusqu'à nouvel ordre"><button class="btn" data-act="unav-add" data-stand="${esc(id)}">OK</button></div>`;
    return h + "</div>";
  }
  const chips = (list) => '<div class="chips">' + list.map((t) => `<span>${esc(t)}</span>`).join("") + "</div>";
  const kv = (k, v) => `<div class="kv"><span>${k}</span><b>${esc(v || "—")}</b></div>`;
  function standPanel(id) {
    const m = C.getMua(id, MUA), dims = OPS.PARKING_MAX_DIMENSIONS[id] || OPS.PARKING_MAX_DIMENSIONS[C.muaKey(id)];
    const x = statesAt(st.t).get(id);
    const occ = activeAt(st.t).filter((a) => a.it.parking === id);
    const today = st.items.filter((it) => it.parking === id).sort((a, b) => a.start - b.start);
    const rules = C.typesAllowedOnStand(id, OPS.RULES_BY_TYPE);
    const modeLbl = { push: "Repoussage", auto: "Autonome", mixte: "Mixte (selon le type)" };
    let h = `<header><div><h2>Poste ${esc(id)}</h2><p>${esc((m && m.zone) || GROUP_OF[id] || "")}</p></div><button class="x" data-close>✕</button></header><div class="panel-body">`;
    h += occ.length ? occ.map((a) => `<button class="state busy" data-flight="${esc(a.it.v.id)}">${towPhase(a.it, a.ph) ? (a.it.towTo ? "Tractage vers le " + esc(a.it.towTo) : "Tractage depuis le " + esc(a.it.towFrom)) : a.ph.phase === "arriving" ? "Arrivée en cours" : a.ph.phase === "departing" ? "Départ en cours" : "Occupé"} · ${esc(a.it.v.vol || a.it.v.volDep)} · ${esc(a.it.v.type || "?")} ${esc(a.it.v.immat || "")}</button>`).join("")
      : standStateHtml(id, x);
    h += standActionsHtml(id, x);
    if (st.mode === "board" && STANDS[id]) h += `<button class="toplan" data-act="toplan" data-id="${esc(id)}">Voir sur le plan</button>`;
    if (!STANDS[id]) h += '<p class="note">Poste non représenté sur la carte AD 2 LFML.</p>';
    if (today.length) {
      h += `<h3>Programme du ${esc(dayLabel(st.day).toLowerCase())}</h3>` + today.map((it) =>
        `<button class="slot" data-flight="${esc(it.v.id)}"><span>${fmtDayMin(it.start)} → ${it.sp.openEnd ? "?" : fmtDayMin(it.end)}</span><b>${esc(it.v.vol || it.v.volDep)}</b><small>${esc(it.towTo ? "puis " + it.towTo : it.towFrom ? "du " + it.towFrom : it.v.type || "")}</small></button>`).join("");
    }
    if (dims) h += kv("Gabarit max", `envergure ${dims.ws} m${dims.lg ? " · longueur " + dims.lg + " m" : ""}`);
    if (m) {
      h += kv("Départ", modeLbl[m.mode] || "");
      if (m.depart) h += `<p class="note">${esc(m.depart)}</p>`;
      h += `<h3>Types avion possibles <small>fiche MUA du ${esc(m.date)}</small></h3>`;
      if (m.groups.length) for (const g of m.groups) h += `<p class="group-lbl">${esc(g[0])}</p>` + chips(g[1]);
      else h += '<p class="note">Aucun type nommé sur la fiche.</p>';
      if (m.neutr && m.neutr !== "aucun") h += kv("Neutralise", m.neutr);
      if (m.rem) h += `<p class="note"><b>Remarque :</b> ${esc(m.rem)}</p>`;
      if (m.non) h += `<details><summary>Types non étudiés</summary><p class="note">${esc(m.non)}</p></details>`;
    } else h += '<p class="note">Pas de fiche MUA disponible pour ce poste.</p>';
    if (rules.length) h += "<h3>Types autorisés <small>règles par type</small></h3>" + chips(rules);
    return h + '<p class="foot">Synthèse de travail : en cas de doute, la fiche MUA fait foi.</p></div>';
  }
  function select(sel, opts) {
    if (sel && sel.kind === "flight") {
      st.sel = sel; st.listKey = ""; st.dirty = true;
      openFlightModal(sel.id);
      if (opts && opts.focus && st.mode === "plan") { const it = itemOf(sel.id, opts.seg); if (it) focusStand(it.parking); }
      return;
    }
    st.sel = sel; st.listKey = ""; st.dirty = true;
    const panel = $("panel");
    st.panel = sel ? sel.id : null;
    if (!sel) { panel.classList.add("hidden"); panel.innerHTML = ""; return; }
    if (document.activeElement && panel.contains(document.activeElement)) return; // saisie en cours dans le panneau
    panel.innerHTML = standPanel(sel.id);
    panel.classList.remove("hidden");
    if (opts && opts.focus) focusStand(sel.id);
  }
  const refreshPanel = () => {
    if (!st.panel) return;
    const panel = $("panel");
    if (document.activeElement && panel.contains(document.activeElement)) return;
    panel.innerHTML = standPanel(st.panel);
  };

  // ── Modale vol (rotation) : blocs, poste, avion, lien arrivée ↔ départ ──
  function statusZ(f) {
    const ms = f.act != null ? f.act : f.est;
    return ms != null ? f.st.replace(/\b\d{1,2}:\d{2}\b/, C.zTime(ms) + " Z") : f.st;
  }
  const relDay = (ms) => { const d = Math.round((C.dayStart(ms) - st.dayMs) / C.DAY_MS); return d === 0 ? "" : d === 1 ? " (lendemain)" : d === -1 ? " (veille)" : ` (${d > 0 ? "+" : ""}${d} j)`; };
  function candidatesHtml(r, dir) {
    const base = dir === "D" ? r.arr : r.dep, reg = (base && base.reg) || "";
    const list = st.rots.filter((x) => dir === "D"
      ? !x.arr && x.dep && x.dep.sched > base.sched + 15 * MIN && x.dep.sched < base.sched + 30 * 3600e3
      : !x.dep && x.arr && x.arr.sched < base.sched - 15 * MIN && x.arr.sched > base.sched - 30 * 3600e3)
      .map((x) => { const f = dir === "D" ? x.dep : x.arr; return { x, f, score: (reg && f.reg === reg ? 0 : f.al === base.al ? 1 : 2) * 1e13 + Math.abs(f.sched - base.sched) }; })
      .sort((a, b) => a.score - b.score).slice(0, 6);
    if (!list.length) return "";
    return `<p class="acts-lbl">${dir === "D" ? "Associer un départ" : "Associer une arrivée"}</p><div class="cands">` + list.map(({ f }) =>
      `<button class="btn cand" data-act="link" data-a="${esc(dir === "D" ? base.key : f.key)}" data-d="${esc(dir === "D" ? f.key : base.key)}"><b>${esc(f.n)}</b> ${C.zTime(f.sched)} Z${relDay(f.sched)} <small>${dir === "D" ? "vers" : "de"} ${esc(f.code || f.ville)}${f.reg ? " · " + esc(f.reg) : ""}</small></button>`).join("") + "</div>";
  }
  function legHtml(r, dir, sp) {
    const f = dir === "A" ? r.arr : r.dep, lbl = dir === "A" ? "Arrivée" : "Départ";
    if (!f) {
      let h = `<section class="leg none"><h3>${lbl}</h3><p class="note">${dir === "A" ? Number.isFinite(r.since) ? "Avion déjà au sol, mais plusieurs arrivées de la compagnie sont possibles : choisis la bonne ci-dessous pour avoir le type et l'immatriculation." : "Pas d'arrivée associée : pas encore arrivé, ou arrivée hors liste." : "Pas de départ associé."}</p>`;
      if (dir === "D" && r.arr) {
        const out = fEntry(r.arr.key).out;
        h += `<label class="blk-lbl">Poste libéré à</label><div class="blk"><input class="tin" data-out="${esc(r.arr.key)}" value="${out ? C.zTime(out) : ""}" placeholder="--:--" maxlength="5"><span>Z</span>${btn("Maintenant", "out-now", { key: r.arr.key }, "prim")}${out ? btn("Effacer", "out-clear", { key: r.arr.key }) : ""}</div>`;
      }
      return h + candidatesHtml(r, dir) + "</section>";
    }
    const e = fEntry(f.key), b = dir === "A" ? sp && sp.inB : sp && sp.offB;
    const info = [f.term, f.porte ? "porte " + f.porte : ""].filter(Boolean).join(" · ");
    const why = !b ? (f.cancelled ? "Vol annulé" : "") : b.kind === "saisi" ? "Saisi à la main" :
      `Retenu ${C.zTime(b.ms)} Z${relDay(b.ms)} — ${b.kind === "prévu" ? "horaire du programme" : f.act != null ? (dir === "A" ? `atterri + ${C.TAXI_IN} min de roulage` : `décollé − ${C.TAXI_OUT} min de roulage`) : "estimation du site"}`;
    return `<section class="leg ${dir === "A" ? "arr" : "dep"}${f.cancelled ? " cancelled" : ""}"><h3>${lbl} <span>${esc(f.n)}</span> <small>${dir === "A" ? "de" : "vers"} ${esc(f.ville || f.code)}</small></h3>` +
      `<div class="kv"><span>Programme</span><b>${C.zTime(f.sched)} Z${relDay(f.sched)}</b></div>` +
      (f.st ? `<div class="kv"><span>Site aéroport</span><b>${esc(statusZ(f))}</b></div>` : "") + (info ? kv("Aérogare", info) : "") +
      `<label class="blk-lbl">Bloc ${dir === "A" ? "arrivée (on-block)" : "départ (off-block)"}</label>` +
      `<div class="blk"><input class="tin" data-blk="${esc(f.key)}" value="${e.block ? C.zTime(e.block) : ""}" placeholder="${b ? C.zTime(b.ms) : "--:--"}" maxlength="5"><span>Z</span>` +
      btn("Maintenant", "blk-now", { key: f.key }, "prim") + (e.block ? btn("Effacer", "blk-clear", { key: f.key }) : "") + "</div>" +
      `<p class="hint">${esc(why)}</p></section>`;
  }
  function preferredZones(v) {
    const first = expectedZone(v);
    return ZONES.slice().sort((a, b) => (b.name === first) - (a.name === first));
  }
  // ── Tractages ──
  // Postes libres et compatibles de l'heure du tractage jusqu'au départ (champ « heure » vide : maintenant)
  function towTime(r, sp) {
    const t = String(st.twT || "").trim();
    return t ? C.zToMs(t, sp ? sp.startMs + Math.min(sp.endMs - sp.startMs, 12 * 3600e3) / 2 : nowMs()) : roundMin(nowMs());
  }
  function towPicksHtml(r, v, sp) {
    const ms = towTime(r, sp);
    if (ms == null) return '<p class="warn">Heure invalide : HH:MM ou HHMM, en Z</p>';
    if (ms <= sp.startMs || (!sp.openEnd && ms + C.TOW_MIN * MIN >= sp.endMs)) return `<p class="hint">${st.twT ? "Heure hors de l'escale" : "L'avion n'est pas au poste maintenant : indique l'heure du tractage"} (présent de ${C.zTime(sp.startMs)} à ${sp.openEnd ? "?" : C.zTime(sp.endMs)} Z).</p>`;
    const later = C.towsOf(r, st.entries).find((x) => x.t > ms);
    const start = (ms - st.dayMs) / MIN + C.TOW_MIN, end = Math.max(start + 1, ((later ? later.t : sp.openEnd ? Math.max(sp.endMs, ms + 70 * MIN) : sp.endMs) - st.dayMs) / MIN);
    const comp = new Set(C.compatibleStands(v.type, OPS, ZONE_IDS)), ctx = conflictCtx(r.id, { openEnd: sp.openEnd && !later }), cur = towStandAt(r, v, sp, ms), rows = [];
    for (const z of ZONES) {
      const ok = z.parkings.filter((id) => comp.has(id) && id !== cur && !C.standConflict(id, v.type, start, end, ctx));
      if (ok.length) rows.push(`<div class="sugg"><span>${esc(z.shortName)}</span>${ok.slice(0, 16).map((id) => `<button class="chip-btn" data-act="tow-pick" data-stand="${esc(id)}">${esc(id)}</button>`).join("")}</div>`);
    }
    return `<p class="hint">Tractage à ${C.zTime(ms)} Z, libres et compatibles ensuite :</p>` + (rows.join("") || '<p class="warn">Aucun poste libre et compatible sur ce créneau.</p>');
  }
  const towStandAt = (r, v, sp, ms) => { const l = C.rotationSegments(r, st.entries, sp, v.stand).segs.filter((g) => g.startMs - C.TOW_MIN * MIN < ms); return (l[l.length - 1] || {}).stand || v.stand; };
  function towHtml(r, v, sp) {
    if (!v.stand || !sp) return "";
    const plan = C.rotationSegments(r, st.entries, sp, v.stand);
    const rows = C.towsOf(r, st.entries).map((x, i) => {
      const g = plan.segs.find((s) => s.from && s.startMs === x.t + C.TOW_MIN * MIN), b = plan.bad.find((w) => w.t === x.t && w.stand === x.stand);
      let why = b ? b.msg + " (ignoré)" : "";
      if (g) {
        const c = C.standConflict(g.stand, v.type, (g.startMs - st.dayMs) / MIN, (g.endMs - st.dayMs) / MIN, conflictCtx(r.id, { openEnd: sp.openEnd && !g.to }));
        why = c ? `Poste ${g.stand} ${c}` : ZONE_IDS.includes(g.stand) && !C.compatibleStands(v.type, OPS, [g.stand]).length ? `${v.type || "Type inconnu"} non prévu sur le ${g.stand}` : "";
      }
      return `<div class="blk tow-row"><input class="tin" data-tow="${i}" value="${C.zTime(x.t)}" maxlength="5" aria-label="Heure du tractage"><span>Z</span><b>${g ? esc(g.from) + " → " : "→ "}${esc(x.stand)}</b>${btn("Maintenant", "tow-at", { i })}${btn("✕", "tow-del", { i }).replace("<button", '<button title="Supprimer ce tractage" aria-label="Supprimer ce tractage"')}</div>${why ? `<p class="warn">⚠ ${esc(why)}</p>` : ""}`;
    }).join("");
    return `<section class="fm-stand fm-tow"><h3>Tractage</h3>${rows}<div class="stand-row"><input class="tin stand-in" id="twT" value="${esc(st.twT || "")}" placeholder="heure Z" maxlength="5" title="Heure de départ du poste (Z). Vide : maintenant"><input class="tin stand-in" id="twS" list="standList" value="${esc(st.twS || "")}" placeholder="vers…" maxlength="5">${btn("Tracter", "tow-add", {}, "prim")}</div><div id="twPicks">${towPicksHtml(r, v, sp)}</div><p class="hint">Durée comptée : ${C.TOW_MIN} min. L'ancien poste est libre dès le début du tractage ; ${C.STAND_GAP} min de sécurité avant l'avion suivant.</p></section>`;
  }
  function standPickerHtml(r, v, sp) {
    const seg0 = sp && C.rotationSegments(r, st.entries, sp, v.stand).segs[0]; // poste d'arrivée : jusqu'au premier tractage
    const start = sp ? (sp.startMs - st.dayMs) / MIN : 0, end = sp ? (seg0.endMs - st.dayMs) / MIN : 0;
    const comp = new Set(C.compatibleStands(v.type, OPS, ZONE_IDS)), ctx = conflictCtx(r.id, sp && { openStart: sp.openStart, openEnd: sp.openEnd && !seg0.to });
    let h = `<section class="fm-stand"><h3>Poste${seg0 && seg0.to ? " <small>avant tractage</small>" : ""}</h3><div class="stand-row"><input class="tin stand-in" id="fmStand" list="standList" value="${esc(v.stand)}" placeholder="ex. 25B" maxlength="5">` +
      btn("Placer", "stand-set", {}, "prim") + (v.stand ? btn("Retirer le poste", "stand-clear") : "") + "</div>";
    const best = !v.stand ? bestSugg(r.id) : null;
    if (best) h += `<div class="sugg-best"><span>Proposé : <b>${esc(best.id)}</b>${best.why.length ? ` <small>(${esc(best.why.join(", "))})</small>` : ""}</span>${btn("Placer au " + best.id, "stand-pick", { stand: best.id }, "prim")}</div>`;
    if (v.standFrom === "porte") h += `<p class="guess-info">Poste déduit de la porte ${esc(v.porte)} (table « Portes → postes »). ${btn("Confirmer " + v.stand, "stand-confirm", {}, "prim")}</p>`;
    else if (v.porte && !v.stand) h += `<p class="hint">Porte ${esc(v.porte)} : pas de poste associé dans la table « Portes → postes » (porte bus, ou à compléter).</p>`;
    if (v.stand) {
      const c = sp ? C.standConflict(v.stand, v.type, start, end, ctx) : "";
      if (c) h += `<p class="warn">⚠ Poste ${esc(v.stand)} ${esc(c)}</p>`;
      if (ZONE_IDS.includes(v.stand) && !comp.has(v.stand)) h += `<p class="warn">⚠ ${esc(v.type || "Type inconnu")} non prévu sur le ${esc(v.stand)} (règles par type / gabarit)</p>`;
    }
    if (sp) {
      const groups = [];
      for (const z of preferredZones(v)) {
        const ok = z.parkings.filter((id) => comp.has(id) && id !== v.stand && !C.standConflict(id, v.type, start, end, ctx));
        if (ok.length) groups.push([z, ok]);
      }
      h += `<p class="hint">Libres et compatibles de ${fmtDayMin(start)} à ${sp.openEnd && !seg0.to ? "?" : fmtDayMin(end)} Z${v.type ? "" : " (type inconnu : gabarit non vérifié)"} :</p>`;
      h += groups.length ? groups.slice(0, 5).map(([z, ok]) => `<div class="sugg"><span>${esc(z.shortName)}</span>${ok.slice(0, 16).map((id) => `<button class="chip-btn" data-act="stand-pick" data-stand="${esc(id)}">${esc(id)}</button>`).join("")}</div>`).join("")
        : '<p class="warn">Aucun poste libre et compatible sur ce créneau.</p>';
    }
    return h + "</section>";
  }
  function renderFlightModal() {
    const m = $("flightModal"), r = rotById(st.fm);
    if (!r) { closeFlightModal(); return; }
    const E = st.entries, sp = C.rotationSpan(r, E, nowMs());
    const shown = st.items.find((i) => i.v.id === r.id), v = shown && shown.v.standFrom ? shown.v : C.rotationView(r, E, OPS.AIRCRAFT_DIMENSIONS);
    const route = sp && v.stand ? C.rotationSegments(r, E, sp, v.stand).segs.map((g) => g.stand).join(" → ") : v.stand;
    const how = r.arr && r.dep ? `Rotation reconstituée ${r.how === "manuel" ? "à la main" : r.how === "compagnie" ? "car c'est le seul avion de la compagnie au sol (à vérifier)" : "par " + r.how}` : "";
    const dims = C.typeDims(v.type, OPS.AIRCRAFT_DIMENSIONS);
    const scroll = m.querySelector(".fm-body") ? m.querySelector(".fm-body").scrollTop : 0;
    m.innerHTML = `<div class="sheet fm"><header><div><h2>${esc([v.vol, v.volDep].filter(Boolean).join(" → "))}</h2><p>${v.shares.length ? `aussi ${esc(v.shares.join(", "))} (partage de code) · ` : ""}${esc([v.cie, v.type || v.model || "type ?", v.immat].filter(Boolean).join(" · "))}${v.stand ? ` · poste <b>${esc(route)}</b>${v.standFrom ? " (porte " + esc(v.porte) + ", à confirmer)" : ""}` : ' · <b class="todo">à placer</b>'}</p></div><button class="x" data-act="fm-close">✕</button></header><div class="fm-body">` +
      `<div class="fm-legs">${legHtml(r, "A", sp)}${legHtml(r, "D", sp)}</div>` +
      (how ? `<p class="link-info">${esc(how)} ${btn("Séparer arrivée et départ", "unlink", { id: r.id })}</p>` : "") +
      standPickerHtml(r, v, sp) + towHtml(r, v, sp) +
      `<section class="fm-ac"><h3>Avion</h3><div class="ac-row"><label>Type<input class="tin" id="fmType" list="typeList" value="${esc(v.type)}" placeholder="ex. A320neo" maxlength="24"></label>` +
      `<label>Immatriculation<input class="tin" id="fmReg" value="${esc(v.immat)}" placeholder="ex. FHBNA" maxlength="10"></label></div>` +
      `<p class="hint">${v.model ? `Type lu : ${esc(v.model)} (AeroDataBox). ` : "Type non fourni par le site : à saisir pour les gabarits et neutralisations MUA. "}${dims.known ? `Envergure ${dims.ws} m · longueur ${dims.lg} m.` : "Dimensions inconnues."}</p></section>` +
      "</div></div>";
    m.querySelector(".fm-body").scrollTop = scroll;
  }
  function openFlightModal(id) { st.fm = id; st.twT = ""; st.twS = ""; renderFlightModal(); $("flightModal").classList.remove("hidden"); }
  function closeFlightModal() { st.fm = null; $("flightModal").classList.add("hidden"); $("flightModal").innerHTML = ""; if (st.sel && st.sel.kind === "flight") { st.sel = null; st.listKey = ""; st.dirty = true; } }
  const modalBusy = () => document.activeElement && $("flightModal").contains(document.activeElement) && document.activeElement.tagName === "INPUT";

  // Actions de la modale et du panneau (data-act)
  function setStandFor(r, raw) {
    const id = String(raw || "").trim().toUpperCase();
    if (!id) return;
    if (!ALL_STANDS.includes(id)) return toast(`Poste ${id} inconnu`);
    const l = `${r.arr ? r.arr.n : r.dep.n} placé au ${id}`;
    withUndo(l, () => setStand(r, id)); commit(); toast(l, true);
  }
  // Modifie un tractage enregistré (i = rang dans la liste) ; refuse une heure invalide
  function towEdit(r, i, ms) {
    const l = C.towsOf(r, st.entries); if (!l[i]) return;
    l[i].t = ms; setTows(r, l); commit();
  }
  function onTowInput(r, input) {
    const i = Number(input.dataset.tow), x = C.towsOf(r, st.entries)[i]; if (!x) return;
    const ms = C.zToMs(input.value.trim(), x.t);
    if (ms == null) { input.classList.add("bad"); return toast("Heure invalide : HH:MM ou HHMM, en Z"); }
    towEdit(r, i, ms);
  }
  function onTimeInput(input) {
    const key = input.dataset.blk || input.dataset.out, field = input.dataset.blk ? "block" : "out";
    const f = st.flights.find((x) => x.key === key);
    const val = input.value.trim();
    if (!val) { setField(key, field, null); return commit(); }
    const ms = C.zToMs(val, f ? f.sched : nowMs());
    if (ms == null) { input.classList.add("bad"); return toast("Heure invalide : HH:MM ou HHMM, en Z"); }
    setField(key, field, ms); commit();
  }

  // ── En-tête : jours, source ──
  const dayLabel = (key) => {
    const today = C.dayKey(Date.now()), d = new Date(C.dayStartOf(key));
    const name = key === today ? "Aujourd'hui" : key === C.dayKey(Date.now() + C.DAY_MS) ? "Demain" : key === C.dayKey(Date.now() - C.DAY_MS) ? "Hier" : C.DAY_NAMES[d.getUTCDay()];
    return name;
  };
  function renderDays() {
    const keys = [C.dayKey(Date.now() - C.DAY_MS), C.dayKey(Date.now()), C.dayKey(Date.now() + C.DAY_MS)];
    if (!keys.includes(st.day)) keys.push(st.day);
    const today = C.dayKey(Date.now());
    $("days").innerHTML = keys.map((k) => {
      const d = new Date(C.dayStartOf(k));
      return `<button data-day="${k}" class="${k === st.day ? "active" : ""}${k === today ? " today" : ""}" title="${C.DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1} (jour Z)">${dayLabel(k)}</button>`;
    }).join("");
  }
  function ago(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (!Number.isFinite(m)) return "";
    return m < 1 ? "à l'instant" : m < 60 ? `il y a ${m} min` : m < 1440 ? `il y a ${Math.round(m / 60)} h` : `il y a ${Math.round(m / 1440)} j`;
  }
  function renderSource() {
    const dot = $("sourceDot"), txt = $("sourceText"), f = st.feed;
    const fresh = f && f.body && Date.now() - f.at < 10 * 60e3 && !f.stale;
    dot.className = "dot " + (st.demo ? "demo" : fresh ? "ok" : f && f.body ? "warn" : f ? "err" : "off");
    txt.textContent = (st.demo ? "Démonstration" : f && f.body ? `Site aéroport · ${ago(f.at)}${fresh ? "" : " ⚠"}` : f && f.error ? "Vols indisponibles" : "Chargement des vols…")
      + (SY.on && !st.demo ? (SY.err ? " · synchro ⚠" : " · synchro ✓") : "");
  }
  function renderEmpty() {
    const el = $("empty");
    const show = !st.items.length && st.mode === "plan";
    el.classList.toggle("hidden", !show);
    if (!show) return;
    const f = st.feed;
    el.innerHTML = st.unplaced.length
      ? `<h3>${st.unplaced.length} vols à placer</h3><p>Le site de l'aéroport ne donne pas les postes. Choisis un vol dans la liste « À placer » (ou clique sur un poste) pour lui attribuer un poste ; les blocs arrivée / départ sont estimés d'après le site, et se corrigent d'un clic.</p><div><button data-act="todo">Voir les vols à placer</button><button data-act="demo" class="ghost">Démonstration</button></div>`
      : st.flights.length
        ? `<h3>Aucun vol ${esc(dayLabel(st.day).toLowerCase())}</h3><p>Choisis un autre jour dans la barre du haut.</p>`
        : `<h3>${f && f.error ? "Vols indisponibles" : "Chargement des vols…"}</h3><p>${esc(f && f.error ? f.error : "Lecture du tableau des vols de l'aéroport Marseille Provence.")}</p><div><button data-act="refresh">Réessayer</button><button data-act="demo" class="ghost">Démonstration</button></div>`;
  }
  function applyFeed(p) {
    if (!p) return;
    st.feed = p;
    if (p.body && !st.demo) st.flights = C.normalizeFeed(p.body);
    renderSource();
    if (st.demo) return;
    rebuild(); refreshPanel();
    if (st.fm && !modalBusy()) renderFlightModal();
    if (!$("sourceModal").classList.contains("hidden")) openSourceModal();
  }
  function startDemo() {
    if (!st.demo) st.realEntries = st.entries;
    st.demo = true;
    const d = C.demoFeed(C.dayStartOf(st.day), Object.keys(STANDS));
    st.flights = d.flights; st.entries = d.entries;
    renderSource(); rebuild(); refreshPanel();
  }
  function stopDemo() {
    st.demo = false;
    st.entries = st.realEntries || emptyEntries(); st.realEntries = null;
    st.flights = st.feed && st.feed.body ? C.normalizeFeed(st.feed.body) : [];
    renderSource(); rebuild(); refreshPanel();
  }
  function openSourceModal() {
    const m = $("sourceModal"), f = st.feed, b = f && f.body;
    const n = b ? { arr: (b.arr || []).length, dep: (b.dep || []).length, ga: (b.ga || []).length } : null;
    m.innerHTML = `<div class="sheet"><header><h2>Source des vols</h2><button class="x" data-act="close">✕</button></header>
      <p>Les vols viennent du <b>tableau public de l'aéroport Marseille Provence</b>, lu comme dans la Boîte à outils COA (relais : immatriculations et types AeroDataBox quand ils sont connus, aviation générale et cargo hors tableau). Mise à jour toutes les 3 min. Aucun lien avec le GANTT.</p>
      <p>Le site ne donne <b>pas les postes</b> : ils se saisissent ici, comme les heures de bloc (clic sur un vol ou sur un poste). Les saisies restent sur cet appareil, sauf synchro activée ci-dessous.</p>
      <div class="src-box">${st.demo ? "<b>Mode démonstration</b><small>Vols fictifs, aucune donnée réelle. Tes saisies réelles sont mises de côté.</small>" : b
        ? `<b>${f.via === "site" ? "Lecture directe du site (relais indisponible, sans immatriculations)" : "Relais Boîte à outils COA"}</b><small>Mis à jour ${esc(new Date(f.at).toLocaleString("fr-FR"))} · ${n.arr} arrivées, ${n.dep} départs${n.ga ? `, ${n.ga} hors tableau (AG, cargo)` : ""}</small>${f.error ? `<small class="err">${esc(f.error)}</small>` : ""}`
        : `<b>Aucune liste reçue</b><small>${esc((f && f.error) || "Chargement en cours…")}</small>`}</div>
      ${unlockHtml()}
      ${syncHtml()}
      <div class="actions">${st.demo ? '<button data-act="undemo">Quitter la démonstration</button>' : '<button data-act="refresh">Actualiser maintenant</button><button data-act="demo" class="ghost">Démonstration</button>'}</div></div>`;
    m.classList.remove("hidden");
  }

  // ── Relève : les heures qui viennent en un écran (vols sans poste, conflits, retards, postes qui se libèrent) ──
  const REL_KEY = "pp-releve-h";
  let relH = 3;
  try { const v = Number(localStorage.getItem(REL_KEY)); if ([2, 3, 4, 24].includes(v)) relH = v; } catch (e) { /* rien */ }
  const zt = (m) => (m >= C.MINUTES_IN_DAY ? "J+1 " + C.fmtTime(m - C.MINUTES_IN_DAY) : m < 0 ? "J−1 " + C.fmtTime(m + C.MINUTES_IN_DAY) : C.fmtTime(m));
  const volOf = (v) => [v.vol, v.volDep].filter(Boolean).join(" → ") || "—";
  function releveData() {
    const t0 = relH === 24 ? 0 : st.t, t1 = relH === 24 ? C.MINUTES_IN_DAY : st.t + relH * 60;
    const inW = (m) => m >= t0 && m < t1;
    const todo = st.unplaced.filter((it) => inW(it.start > 0 ? it.start : it.end)).sort((a, b) => a.start - b.start);
    const conf = openConflicts().filter((c) => c.it.start < t1 && (c.until === undefined ? c.it.end : c.until) > t0);
    const late = [];
    for (const it of st.items.concat(st.unplaced)) {
      if (it.v.seg) continue;
      const d = C.rotationDelays(it.v.r, st.entries);
      if (d.arr !== null && d.arr >= 15 && inW(it.start)) late.push({ it, t: it.start, leg: "arr", m: d.arr });
      if (d.dep !== null && d.dep >= 15 && inW(it.end)) late.push({ it, t: it.end, leg: "dep", m: d.dep });
    }
    late.sort((a, b) => a.t - b.t);
    const free = st.items.filter((it) => it.end < C.MINUTES_IN_DAY && inW(it.end)).sort((a, b) => a.end - b.end);
    return { t0, t1, todo, conf, late, free };
  }
  function releveHtml(print) {
    const R = releveData(), row = (t, main, sub, stand, id, cls) =>
      `<button class="rl-row${cls ? " " + cls : ""}" data-act="rel-open" data-id="${esc(id)}"><span class="rl-t">${esc(t)}</span><span class="rl-m"><b>${esc(main)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>${stand ? `<span class="rl-s">${esc(stand)}</span>` : ""}</button>`;
    const sec = (title, n, body, empty) => `<section class="rl-sec"><h3>${title} <em>${n}</em></h3>${n ? body : `<p class="rl-empty">${empty}</p>`}</section>`;
    const conflictLine = (c) => [c.kind === "type" || c.kind === "tow" ? c.msg : "Poste " + c.msg, C.delayCause(c, st.entries)].filter(Boolean).join(" — cause : ");
    const head = relH === 24 ? `Journée du ${esc(dayLabel(st.day))}` : `${zt(R.t0)} → ${zt(R.t1)} Z`;
    return `<div class="sheet releve"><header><h2>Relève · ${head}</h2>${print ? "" : '<button class="x" data-act="close-rel">✕</button>'}</header>
      ${print ? "" : `<div class="rl-bar"><span>Fenêtre :</span>${[2, 3, 4, 24].map((h) => `<button class="chip-btn${h === relH ? " on" : ""}" data-act="rel-h" data-h="${h}">${h === 24 ? "Journée" : h + " h"}</button>`).join("")}
        <span class="rl-sp"></span><button class="chip-btn${alertsOn ? " on" : ""}" data-act="alerts" title="Vol sans poste à 30 min du bloc, nouveau conflit dans les 3 h (appli ouverte)">🔔 Alertes ${alertsOn ? "activées" : "désactivées"}</button><button class="chip-btn" data-act="rel-print" title="Imprimer ou enregistrer en PDF">Imprimer / PDF</button><button class="chip-btn" data-act="rel-csv" title="Tableau de la journée (Excel, Numbers)">Exporter la journée</button></div>`}
      <div class="rl-body">
        ${sec("Vols sans poste", R.todo.length, R.todo.map((it) => { const b = bestSugg(it.v.id); return row(zt(it.start > 0 ? it.start : it.end), volOf(it.v), [it.v.type || "type ?", it.v.origin ? "de " + it.v.origin : "", b ? "proposé : " + b.id : ""].filter(Boolean).join(" · "), b ? b.id + " ?" : "", it.v.id, "todo"); }).join(""), "Aucun vol sans poste.")}
        ${sec("Conflits", R.conf.length, R.conf.map((c) => row(zt(c.it.start), volOf(c.it.v), conflictLine(c), c.it.parking, c.it.v.id, "bad")).join(""), "Aucun conflit.")}
        ${sec("Retards (15 min et plus)", R.late.length, R.late.map((x) => row(zt(x.t), (x.leg === "arr" ? x.it.v.vol : x.it.v.volDep) || volOf(x.it.v), `${x.leg === "arr" ? "arrivée" : "départ"} +${x.m} min${st.conflicts && [...st.conflicts.values()].some((c) => c.it.v.id === x.it.v.id || (c.other && c.other.v && c.other.v.id === x.it.v.id)) ? " · déborde sur un autre vol" : ""}`, x.it.parking || "", x.it.v.id, "late")).join(""), "Aucun retard signalé.")}
        ${sec("Postes qui se libèrent", R.free.length, R.free.map((it) => row(zt(it.end), it.parking + " libre", `départ ${it.v.volDep || it.v.vol || ""}${it.towTo ? " (tractage vers le " + it.towTo + ")" : ""}`, it.parking, it.v.id, "free")).join(""), "Aucun poste ne se libère.")}
      </div>
      <p class="rl-foot">Plan Parking LFML · état au ${esc(new Date().toLocaleString("fr-FR"))} · heures Z · postes saisis sur l'appli, à confirmer sur place</p></div>`;
  }
  function openReleve() {
    const m = $("releveModal"), b = m.querySelector(".rl-body"), y = b && !m.classList.contains("hidden") ? b.scrollTop : 0;
    m.innerHTML = releveHtml(false); m.classList.remove("hidden");
    if (y) m.querySelector(".rl-body").scrollTop = y;
  }
  function refreshReleve() { if (!$("releveModal").classList.contains("hidden")) openReleve(); }
  function printReleve() {
    const p = $("printArea");
    p.innerHTML = releveHtml(true);
    document.body.classList.add("printing");
    const done = () => { document.body.classList.remove("printing"); p.innerHTML = ""; window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    setTimeout(() => { window.print(); setTimeout(done, 1500); }, 50);
  }
  // Tableau de la journée (CSV « ; » avec BOM : s'ouvre tel quel dans Excel ou Numbers en français)
  function exportDay() {
    const E = st.entries, cell = (x) => { const v = String(x == null ? "" : x); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const rows = [["Jour", "Poste", "Origine du poste", "Arrivée", "Provenance", "Bloc arrivée Z", "Départ", "Destination", "Bloc départ Z", "Type", "Immat", "Tractage", "Retard arrivée (min)", "Retard départ (min)", "Conflit"]];
    const confOf = (it) => { const c = st.conflicts && st.conflicts.get(it.v.segKey || it.v.id); return c ? (c.kind === "type" || c.kind === "tow" ? c.msg : "Poste " + c.msg) : ""; };
    for (const it of st.items.concat(st.unplaced).slice().sort((a, b) => a.start - b.start)) {
      const v = it.v, d = C.rotationDelays(v.r, E);
      rows.push([st.day, it.parking || "", it.parking ? (v.standFrom === "porte" ? "porte " + v.porte + " (à confirmer)" : "saisi") : "à placer",
        v.seg ? "" : v.vol, v.origin, it.start > 0 ? zt(it.start) : "", v.volDep, v.dest, it.end < C.MINUTES_IN_DAY ? zt(it.end) : "",
        v.type, v.immat, it.towFrom ? "depuis le " + it.towFrom : it.towTo ? "vers le " + it.towTo : "", d.arr === null ? "" : d.arr, d.dep === null ? "" : d.dep, confOf(it)]);
    }
    const csv = "\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `plan-parking-${st.day}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`Journée exportée : ${rows.length - 1} lignes (plan-parking-${st.day}.csv)`);
  }

  // ── Alertes : vol sans poste à moins de 30 min du bloc, nouveau conflit dans les 3 h (une fois chacun) ──
  // Appli ouverte seulement (pas de serveur de notifications : les saisies restent chiffrées sur les appareils).
  const ALERT_KEY = "pp-alerts";
  let alertsOn = true;
  try { alertsOn = localStorage.getItem(ALERT_KEY) !== "0"; } catch (e) { /* rien */ }
  const alertSeen = new Set((() => { try { return JSON.parse(sessionStorage.getItem("pp-alerts-seen") || "[]"); } catch (e) { return []; } })());
  let alertPrimed = false;
  function notify(title, body) {
    toast(title + " — " + body);
    try {
      if (window.Notification && Notification.permission === "granted" && document.hidden) {
        if (navigator.serviceWorker && navigator.serviceWorker.ready) navigator.serviceWorker.ready.then((r) => r.showNotification(title, { body, tag: title + body, icon: "icon-192.png" })).catch(() => new Notification(title, { body }));
        else new Notification(title, { body });
      }
    } catch (e) { /* rien */ }
  }
  function checkAlerts() {
    if (!alertsOn || !(st.live || st.demo) || st.day !== C.dayKey(st.demo ? st.dayMs : Date.now())) return;
    const now = st.t, fresh = [];
    for (const it of st.unplaced) if (it.start > now && it.start - now <= 30 && !it.v.seg) fresh.push(["u|" + it.v.id, "Vol sans poste", `${it.v.vol || it.v.volDep} au bloc à ${zt(it.start)} Z${bestSugg(it.v.id) ? " · proposé : " + bestSugg(it.v.id).id : ""}`]);
    for (const c of openConflicts()) if (c.it.start - now <= 180) fresh.push(["c|" + (c.it.v.segKey || c.it.v.id) + "|" + c.kind + "|" + c.it.parking, "Conflit au " + c.it.parking, `${volOf(c.it.v)} : ${c.kind === "type" || c.kind === "tow" ? c.msg : c.msg}${C.delayCause(c, st.entries) ? " (" + C.delayCause(c, st.entries) + ")" : ""}`]);
    const news = fresh.filter((x) => !alertSeen.has(x[0]));
    for (const x of news) alertSeen.add(x[0]);
    try { sessionStorage.setItem("pp-alerts-seen", JSON.stringify([...alertSeen].slice(-500))); } catch (e) { /* rien */ }
    if (!alertPrimed) { alertPrimed = true; return; } // à l'ouverture : l'existant est dans la relève, pas en alertes
    if (news.length === 1) notify(news[0][1], news[0][2]);
    else if (news.length > 1) notify(`${news.length} nouvelles alertes`, news.slice(0, 3).map((x) => x[1] + " : " + x[2]).join(" · "));
  }
  async function toggleAlerts() {
    alertsOn = !alertsOn;
    try { localStorage.setItem(ALERT_KEY, alertsOn ? "1" : "0"); } catch (e) { /* rien */ }
    if (alertsOn && window.Notification && Notification.permission === "default") { try { await Notification.requestPermission(); } catch (e) { /* rien */ } }
    renderAlertBtn(); refreshReleve();
    toast(alertsOn ? "Alertes activées (appli ouverte)" : "Alertes désactivées");
  }
  function renderAlertBtn() { const b = $("alertBtn"); if (b) { b.classList.toggle("off", !alertsOn); b.title = alertsOn ? "Alertes activées : vol sans poste à 30 min, nouveau conflit (clic : désactiver)" : "Alertes désactivées (clic : activer)"; } }

  // ── Interactions carte ──
  function pick(px, py) {
    const [rx, ry] = toRef(px, py);
    let best = null, bd = Math.max(7, 12 / st.view.s);
    for (const id of Object.keys(STANDS)) { const sd = STANDS[id], d = Math.hypot(rx - sd[4], ry - sd[5]); if (d < bd) { bd = d; best = id; } }
    if (best) return { kind: "stand", id: best };
    let bf = null; bd = Infinity;
    for (const d of st.drawn) { const dist = Math.hypot(px - d.x, py - d.y); if (dist < d.r && dist < bd) { bd = dist; bf = d; } }
    if (bf) return { kind: "flight", id: bf.it.v.id };
    bd = Math.max(5, 8 / st.view.s);
    for (const id of Object.keys(STANDS)) { const sd = STANDS[id], d = Math.hypot(rx - sd[0], ry - sd[1]); if (d < bd) { bd = d; best = id; } }
    return best ? { kind: "stand", id: best } : null;
  }
  let drag = null, pinch = null;
  const touches = new Map(); // doigts posés sur le plan (iPad / iPhone) : deux doigts = zoom
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      drag = null;
      return;
    }
    drag = { x: e.clientX, y: e.clientY, ox: st.view.ox, oy: st.view.oy, moved: false };
  });
  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touches.size >= 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      st.view.ox += mx - pinch.mx; st.view.oy += my - pinch.my;
      if (pinch.d > 0) zoomAt(mx - r.left, my - r.top, d / pinch.d);
      pinch = { d, mx, my }; st.autoFit = false; st.dirty = true;
      return;
    }
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true; st.autoFit = false; st.view.ox = drag.ox + dx; st.view.oy = drag.oy + dy;
      canvas.style.cursor = "grabbing"; st.dirty = true;
      return;
    }
    const h = pick(e.clientX - r.left, e.clientY - r.top);
    if ((h && st.hover && h.kind === st.hover.kind && h.id === st.hover.id) || (!h && !st.hover)) return;
    st.hover = h; st.dirty = true;
    canvas.style.cursor = h ? "pointer" : "grab";
  });
  canvas.addEventListener("pointercancel", (e) => { touches.delete(e.pointerId); pinch = null; drag = null; });
  canvas.addEventListener("pointerup", (e) => {
    touches.delete(e.pointerId);
    if (pinch) { if (touches.size < 2) pinch = null; drag = null; return; }
    const d = drag; drag = null; canvas.style.cursor = "grab";
    if (!d || d.moved) return;
    if (document.body.classList.contains("side-open")) { document.body.classList.remove("side-open"); return; } // toucher le plan referme la liste
    const r = canvas.getBoundingClientRect();
    select(pick(e.clientX - r.left, e.clientY - r.top));
  });
  canvas.addEventListener("pointerleave", () => { if (st.hover) { st.hover = null; st.dirty = true; } });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  canvas.addEventListener("dblclick", fit);
  $("zin").addEventListener("click", () => zoomAt(cw / 2, ch / 2, 1.35));
  $("zout").addEventListener("click", () => zoomAt(cw / 2, ch / 2, 1 / 1.35));
  $("fit").addEventListener("click", fit);
  $("tags").addEventListener("click", (e) => { st.tags = !st.tags; e.currentTarget.classList.toggle("active", st.tags); st.dirty = true; });

  // ── Temps ──
  function syncTime() {
    $("play").textContent = st.playing ? "❚❚" : "▶";
    $("live").classList.toggle("active", st.live);
    renderDays();
  }
  function setManual(t) {
    st.live = false;
    if (Number.isFinite(t)) st.t = Math.max(0, Math.min(C.MINUTES_IN_DAY, t));
    st.dirty = true; syncTime(); refreshPanel();
  }
  $("slider").addEventListener("input", (e) => { st.playing = false; setManual(Number(e.target.value)); });
  $("play").addEventListener("click", togglePlay);
  function togglePlay() {
    st.playing = !st.playing;
    if (st.playing) { st.live = false; if (st.t >= C.MINUTES_IN_DAY) st.t = 0; st.lastTick = performance.now(); }
    syncTime();
  }
  // Vitesse de lecture retenue sur l'appareil (1 min/s par défaut : 5 min/s défilait trop vite)
  const SPEED_KEY = "pp-speed";
  $("speed").addEventListener("change", (e) => {
    st.speed = Number(e.target.value) || 1;
    try { localStorage.setItem(SPEED_KEY, e.target.value); } catch (err) { /* rien */ }
  });
  try {
    const sv = localStorage.getItem(SPEED_KEY);
    if (sv && [...$("speed").options].some((o) => o.value === sv)) { $("speed").value = sv; st.speed = Number(sv); }
  } catch (err) { /* rien */ }
  function setDay(key) {
    const changed = key !== st.day;
    st.day = key;
    if (st.demo && changed) { const d = C.demoFeed(C.dayStartOf(key), Object.keys(STANDS)); st.flights = d.flights; st.entries = d.entries; }
    rebuild(); syncTime(); refreshPanel();
  }
  $("live").addEventListener("click", () => {
    st.live = true; st.playing = false; st.t = C.nowMinutes();
    setDay(C.dayKey(Date.now()));
  });
  $("days").addEventListener("click", (e) => {
    const b = e.target.closest("[data-day]"); if (!b) return;
    st.live = false; setDay(b.dataset.day);
  });
  $("views").addEventListener("click", (e) => { const b = e.target.closest("[data-view]"); if (b) setMode(b.dataset.view); });
  $("zones").addEventListener("click", (e) => { const b = e.target.closest("[data-zone]"); if (b) zoomToZone(b.dataset.zone); });
  $("hours").innerHTML = [0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => `<span style="left:${(h / 24) * 100}%">${String(h).padStart(2, "0")}</span>`).join("");

  // ── Listes, panneau, modales ──
  function setTab(tab) {
    st.tab = tab; st.listKey = "";
    for (const x of $("tabs").children) x.classList.toggle("active", x.dataset.tab === tab);
    renderList();
  }
  $("search").addEventListener("input", (e) => { st.query = e.target.value; st.listKey = ""; renderList(); });
  $("search").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const q = st.query.trim().toUpperCase();
    if (ALL_STANDS.includes(q)) select({ kind: "stand", id: q }, { focus: true });
    else { const first = $("list").querySelector("[data-flight],[data-stand]"); if (first) first.click(); }
  });
  let listTouched = 0;
  for (const ev of ["wheel", "touchstart", "touchmove", "pointerdown", "keydown"]) $("list").addEventListener(ev, () => { listTouched = Date.now(); }, { passive: true });
  $("tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); });
  function onAction(act) {
    const a = act.dataset.act, r = st.fm ? rotById(st.fm) : null;
    switch (a) {
      case "close": $("sourceModal").classList.add("hidden"); break;
      case "source": openSourceModal(); break;
      case "toplan": { const id = act.dataset.id; setMode("plan"); select({ kind: "stand", id }, { focus: true }); break; }
      case "demo": $("sourceModal").classList.add("hidden"); startDemo(); break;
      case "undemo": $("sourceModal").classList.add("hidden"); stopDemo(); break;
      case "refresh": if (window.planAPI) { toast("Lecture des vols…"); window.planAPI.refreshFeed().then(applyFeed); } break;
      case "todo": setMode("plan"); setTab("todo"); break;
      case "fm-close": closeFlightModal(); break;
      case "open": select({ kind: "flight", id: act.dataset.id }); break;
      case "blk-now": setField(act.dataset.key, "block", roundMin(nowMs())); commit(); break;
      case "blk-clear": setField(act.dataset.key, "block", null); commit(); break;
      case "out-now": setField(act.dataset.key, "out", roundMin(nowMs())); commit(); break;
      case "out-clear": setField(act.dataset.key, "out", null); commit(); break;
      case "place": { const x = rotById(act.dataset.id); if (x) { const l = `${x.arr ? x.arr.n : x.dep.n} placé au ${act.dataset.stand}`; withUndo(l, () => setRot(x, "stand", act.dataset.stand)); commit(); toast(l, true); } break; }
      case "stand-pick": if (r) setStandFor(r, act.dataset.stand); break;
      case "stand-set": if (r) setStandFor(r, $("fmStand").value); break;
      case "stand-clear": if (r) { const l = `poste retiré (${r.arr ? r.arr.n : r.dep.n})`; withUndo(l, () => { setRot(r, "tows", null); setRot(r, "stand", null); setRot(r, "nogate", 1); }); commit(); toast("Poste retiré", true); } break;
      case "stand-confirm": if (r) { const it = st.items.find((i) => i.v.id === r.id); if (it) { withUndo(`${it.parking} confirmé`, () => setRot(r, "stand", it.parking)); commit(); } } break;
      case "undo": undo(); break;
      case "tow-add": case "tow-pick": if (r) {
        const sp = C.rotationSpan(r, st.entries, nowMs()), ms = towTime(r, sp), to = a === "tow-pick" ? act.dataset.stand : $("twS").value;
        if (ms == null) { toast("Heure invalide : HH:MM ou HHMM, en Z"); break; }
        if (addTow(r, ms, to)) { st.twT = ""; st.twS = ""; renderFlightModal(); }
      } break;
      case "tow-at": if (r) towEdit(r, Number(act.dataset.i), roundMin(nowMs())); break;
      case "tow-del": if (r) { const l = C.towsOf(r, st.entries); l.splice(Number(act.dataset.i), 1); setTows(r, l); commit(); } break;
      case "tow-now": { const x = rotById(act.dataset.id), it = itemOf(act.dataset.id, act.dataset.seg); if (!x || !it) break;
        const i = C.towsOf(x, st.entries).findIndex((w) => w.stand === it.towTo && Math.abs((w.t - st.dayMs) / MIN - it.end) < 0.01);
        if (i >= 0) towEdit(x, i, roundMin(nowMs())); break; }
      case "gate-add": { const g = $("gNew").value, l = $("gNewS").value; if (g.trim()) { setGate(g, l); openGatesModal(); } break; }
      case "gate-paste": {
        const txt = $("gPaste").value, { gates, bad } = C.parseGateList(txt, ALL_STANDS), ks = Object.keys(gates);
        if (!ks.length) { toast(txt.trim() ? "Aucune ligne comprise : écris « porte = poste »" : "Colle d'abord une liste"); break; }
        const G = st.entries.gates || (st.entries.gates = {});
        for (const x of Object.keys(G)) if (gates[gateNorm(x)]) delete G[x];
        Object.assign(G, gates); commit(); openGatesModal();
        $("gPaste").value = bad.join("\n"); // les lignes refusées restent à corriger
        toast(`${ks.length} porte${ks.length > 1 ? "s" : ""} importée${ks.length > 1 ? "s" : ""}` + (bad.length ? ` · ${bad.length} ligne${bad.length > 1 ? "s" : ""} à corriger` : "")); break; }
      case "gates": openGatesModal(); break;
      case "unlock": { const c = $("mCode").value; if (!c) break;
        window.planAPI.unlock(c).then((d) => { if (applyInternal(d)) { toast("Données MUA ouvertes"); openSourceModal(); if (!SY.on) syncEnable(window.planAPI.lastCode || c); } else toast("Code refusé"); }).catch((e) => toast(unlockError(e))); break; }
      case "sync-on": { const c = $("syCode").value; if (!c.trim()) break;
        $("syCode").value = "";
        if (window.planAPI.unlock && !hasInternal()) { // même code : ouvre aussi les données MUA, et la synchro prend la forme du code qui a marché
          window.planAPI.unlock(c).then((d) => { applyInternal(d); syncEnable(window.planAPI.lastCode || c); }).catch(() => syncEnable(c));
        } else syncEnable(c);
        break; }
      case "portrait-ok": document.body.classList.add("portrait-ok"); try { sessionStorage.setItem("pp-portrait", "1"); } catch (e) { /* rien */ } resize(); break;
      case "sync-now": syncRound(); toast("Synchro…"); break;
      case "sugg-ok": { const rr = rotById(act.dataset.id), b = bestSugg(act.dataset.id); if (rr && b) { const l = `${rr.arr ? rr.arr.n : rr.dep.n} placé au ${b.id}`; withUndo(l, () => setRot(rr, "stand", b.id)); commit(); toast(l, true); } break; }
      case "sugg-all": {
        const list = st.unplaced.map((it) => [rotById(it.v.id), bestSugg(it.v.id)]).filter(([rr, b]) => rr && b);
        if (!list.length || !confirm(`Placer ${list.length} vol${list.length > 1 ? "s" : ""} sur le poste proposé ?\nChaque poste reste modifiable ensuite.`)) break;
        withUndo(`${list.length} vols placés d'un coup`, () => { for (const [rr, b] of list) setRot(rr, "stand", b.id); });
        commit(); toast(`${list.length} vols placés`, true); break; }
      case "conflicts": setTab("conf"); document.body.classList.add("side-open"); break;
      case "releve": openReleve(); break;
      case "close-rel": $("releveModal").classList.add("hidden"); break;
      case "rel-h": relH = Number(act.dataset.h) || 3; try { localStorage.setItem(REL_KEY, String(relH)); } catch (e) { /* rien */ } openReleve(); break;
      case "rel-print": printReleve(); break;
      case "rel-csv": exportDay(); break;
      case "rel-open": $("releveModal").classList.add("hidden"); document.body.classList.remove("side-open"); select({ kind: "flight", id: act.dataset.id }, { focus: true }); break;
      case "alerts": toggleAlerts(); break;
      case "sync-off": syncDisable(); break;
      case "solo": setSolo(!isSolo()); break;
      case "step": setManual(st.t + Number(act.dataset.m || 0)); break; // ±15 min, lecture en cours conservée
      case "qfu": // piste en service pour le roulage estimé
        qfu = qfu === "31" ? "13" : "31";
        try { localStorage.setItem(QFU_KEY, qfu); } catch (e) { /* rien */ }
        if (taxi) taxi.routes.clear();
        $("qfu").textContent = qfu; st.dirty = true;
        toast(`Piste en service : ${qfu === "13" ? "13L" : "31R"} (roulage estimé)`);
        break;
      case "side": document.body.classList.toggle("side-open"); break;
      case "gates-close": $("gatesModal").classList.add("hidden"); break;
      case "fullscreen": toggleFullscreen(); break;
      case "link": link(act.dataset.a, act.dataset.d); st.fm = act.dataset.a; commit(); break;
      case "unlink": if (r && r.arr && r.dep) { unlink(r); st.fm = r.arr.key; commit(); } break;
      case "unav-add": addUnav(act.dataset.stand, $("unavReason") && $("unavReason").value, $("unavTo") && $("unavTo").value); break;
      case "unav-end": endUnav(act.dataset.uid); break;
    }
  }
  document.addEventListener("click", (e) => {
    const t = e.target instanceof Element ? e.target : null; if (!t) return;
    if (Date.now() - TD.lastClick < 450) { e.preventDefault(); return; }
    const act = t.closest("[data-act]");
    if (act) { e.preventDefault(); onAction(act); return; }
    if (t === $("sourceModal")) { $("sourceModal").classList.add("hidden"); return; }
    if (t === $("flightModal")) { closeFlightModal(); return; }
    if (t === $("gatesModal")) { $("gatesModal").classList.add("hidden"); return; }
    if (t === $("releveModal")) { $("releveModal").classList.add("hidden"); return; }
    if (t.closest("#sourceBtn")) return openSourceModal();
    if (t.closest("[data-close]")) return select(null);
    if (t.closest("#flightModal")) return;
    const sEl = t.closest("[data-stand]");
    if (sEl) { e.preventDefault(); return select({ kind: "stand", id: sEl.dataset.stand }, { focus: st.mode === "plan" }); }
    const fEl = t.closest("[data-flight]");
    if (fEl) {
      if (fEl.dataset.time && !st.live) { // clic sur un mouvement : on se place une minute avant
        st.playing = false; st.t = Math.max(0, Number(fEl.dataset.time) - 1); syncTime();
      }
      document.body.classList.remove("side-open");
      select({ kind: "flight", id: fEl.dataset.flight }, { focus: true, seg: fEl.dataset.seg });
    }
  });
  // Saisies au clavier : heure validée à la sortie du champ ou par Entrée
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    const r = st.fm ? rotById(st.fm) : null;
    if (t.dataset.blk || t.dataset.out) onTimeInput(t);
    else if (t.dataset.tow && r) onTowInput(r, t);
    else if (t.dataset.gate) setGate(t.dataset.gate, t.value, t);
    else if (t.id === "fmType" && r) { setRot(r, "type", t.value.trim()); commit(); }
    else if (t.id === "fmReg" && r) { setRot(r, "reg", t.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")); commit(); }
  });
  // Nouveau tractage : postes proposés refaits pendant la frappe (à la sortie du champ, le bouton touché serait remplacé)
  document.addEventListener("input", (e) => {
    const t = e.target, r = st.fm ? rotById(st.fm) : null;
    if (t.id === "twS") st.twS = t.value;
    else if (t.id === "twT" && r) {
      st.twT = t.value.trim();
      if (st.twT && C.parseTime(st.twT) === null) { $("twPicks").innerHTML = ""; return; } // heure incomplète
      const sp = C.rotationSpan(r, st.entries, nowMs()), sh = itemOf(r.id), v = sh && sh.v.standFrom ? sh.v : C.rotationView(r, st.entries, OPS.AIRCRAFT_DIMENSIONS);
      if (sp) $("twPicks").innerHTML = towPicksHtml(r, v, sp);
    }
  });
  document.addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      if (e.target.id === "mCode") { onAction($("sourceModal").querySelector('[data-act="unlock"]')); return; }
      if (e.target.id === "syCode") { onAction($("sourceModal").querySelector('[data-act="sync-on"]')); return; }
      if (e.target.id === "fmStand") { const r = st.fm ? rotById(st.fm) : null; if (r) setStandFor(r, e.target.value); return; }
      if (e.target.id === "twS") { const b = $("flightModal").querySelector('[data-act="tow-add"]'); if (b) onAction(b); return; }
      if (e.target.id === "unavReason" || e.target.id === "unavTo") { const b = $("panel").querySelector('[data-act="unav-add"]'); if (b) onAction(b); return; }
      if (e.target !== $("search")) { e.target.blur(); return; }
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); undo(); return; }
    if (e.key === "Escape") {
      if (st.fm) closeFlightModal();
      else if (!$("gatesModal").classList.contains("hidden")) $("gatesModal").classList.add("hidden");
      else if (!$("releveModal").classList.contains("hidden")) $("releveModal").classList.add("hidden");
      else if (!$("sourceModal").classList.contains("hidden")) $("sourceModal").classList.add("hidden");
      else if (st.panel) select(null);
      else if (isSolo()) setSolo(false);
      else if (typing) e.target.blur();
      return;
    }
    if (typing || st.fm || !$("gatesModal").classList.contains("hidden")) return;
    if (e.key === "r" || e.key === "R") { if ($("releveModal").classList.contains("hidden")) openReleve(); else $("releveModal").classList.add("hidden"); return; }
    if (e.key === " ") { e.preventDefault(); togglePlay(); }
    else if (e.key === "ArrowRight") setManual(st.t + (e.shiftKey ? 30 : 5));
    else if (e.key === "ArrowLeft") setManual(st.t - (e.shiftKey ? 30 : 5));
    else if (e.key === "/") { e.preventDefault(); $("search").focus(); }
    else if (e.key === "z" || e.key === "Z") setMode("board");
    else if (e.key === "p" || e.key === "P") setMode("plan");
    else if (e.key === "f" || e.key === "F") toggleFullscreen();
  });
  window.addEventListener("resize", () => { resize(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { st.lastTick = performance.now(); st.dirty = true; } });

  // ── Synchro entre appareils (iPhone, iPad, Mac, PC) ──
  // Saisies et table des portes chiffrées ici (AES-GCM, clé tirée du code MUA) puis gardées par le relais de la
  // Boîte à outils (?pp=<id>, id tiré du même code) : le relais ne voit qu'un bloc illisible. Fusion élément par
  // élément, le plus récent gagne (core.js : syncStamp / syncMerge). Envois groupés (8 s après une saisie, 30 s
  // au moins entre deux) : le stockage du relais est gratuit mais limité, et partagé avec la Boîte à outils.
  const SYNC_SALT = "plan-parking-lfml/synchro/v1", SYNC_ITER = 200000, SYNC_POLL = 30e3, SYNC_SOON = 8e3, SYNC_GAP = 30e3;
  const SY = { on: false, id: "", key: null, rev: 0, remote: null, at: 0, ok: 0, err: "", busy: null, timer: null, lastPut: 0, first: false };
  const te = (x) => new TextEncoder().encode(x);
  const b64e = (u8) => { let x = ""; for (let i = 0; i < u8.length; i += 0x8000) x += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(x); };
  const b64d = (x) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
  const canSync = () => Boolean(window.planAPI && window.planAPI.syncGet && window.crypto && crypto.subtle);
  async function syncDerive(code) {
    const base = await crypto.subtle.importKey("raw", te(String(code).trim()), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: te(SYNC_SALT), iterations: SYNC_ITER }, base, 512));
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bits.slice(32)));
    return { id: Array.from(h, (b) => b.toString(16).padStart(2, "0")).join(""), k: b64e(bits.slice(0, 32)) };
  }
  async function syncUse(v) {
    SY.key = await crypto.subtle.importKey("raw", b64d(v.k), "AES-GCM", false, ["encrypt", "decrypt"]);
    SY.id = v.id; SY.on = true; SY.rev = 0; SY.remote = null; SY.err = "";
    clearInterval(SY.poll); SY.poll = setInterval(() => { if (!document.hidden) syncRound(); }, SYNC_POLL);
    return syncRound();
  }
  async function syncBoot() {
    if (!canSync()) return;
    try { const v = await window.planAPI.getSyncKey(); if (v && v.id && v.k) await syncUse(v); } catch (e) { /* pas de synchro */ }
  }
  async function syncEnable(code) {
    if (!canSync()) return toast("Synchro indisponible sur cet appareil");
    try {
      const v = await syncDerive(code);
      if (!(await window.planAPI.setSyncKey(v))) return toast("Clé de synchro non enregistrée");
      SY.first = true;
      await syncUse(v);
    } catch (e) { toast("Synchro : " + ((e && e.message) || e)); }
    openSourceModal();
  }
  async function syncDisable() {
    clearInterval(SY.poll); clearTimeout(SY.timer);
    Object.assign(SY, { on: false, id: "", key: null, rev: 0, remote: null, err: "" });
    if (window.planAPI.setSyncKey) await window.planAPI.setSyncKey(null);
    toast("Synchro arrêtée sur cet appareil (les saisies restent ici)"); openSourceModal(); renderSource();
  }
  function syncSoon() {
    if (!SY.on) return;
    clearTimeout(SY.timer);
    SY.timer = setTimeout(() => syncRound(), Math.max(SYNC_SOON, SY.lastPut + SYNC_GAP - Date.now()));
  }
  async function seal(doc) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, SY.key, te(JSON.stringify(doc))));
    return { iv: b64e(iv), ct: b64e(ct) };
  }
  async function unseal(r) {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(r.iv) }, SY.key, b64d(r.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  function syncApply(doc) { // saisies reçues d'un autre appareil
    st.sdoc = doc;
    const E = sanitize(C.syncEntries(doc));
    if (st.demo) st.realEntries = E; else st.entries = E;
    saveLocal();
    if (st.demo) return;
    rebuild(); refreshPanel();
    if (st.fm && !modalBusy()) renderFlightModal();
  }
  function syncRound() {
    if (!SY.on || st.demo) return Promise.resolve();
    if (SY.busy) { SY.again = true; return SY.busy; }
    SY.busy = (async () => {
      for (let tries = 0; tries < 3; tries++) {
        const r = await window.planAPI.syncGet(SY.id);
        if (r.status !== 200) throw new Error(r.error || "relais " + r.status);
        if (!Number.isInteger(r.rev)) throw new Error("relais pas encore mis à jour pour la synchro (code du relais à recoller dans Cloudflare)");
        const rev = r.rev;
        if (rev !== SY.rev || !SY.remote) {
          try { SY.remote = rev ? await unseal(r) : {}; } catch (e) { throw new Error("données partagées illisibles avec ce code"); }
          SY.rev = rev; SY.at = r.at || 0;
        }
        if (SY.first) { SY.first = false; toast(rev ? "Synchro activée : saisies des autres appareils reçues" : "Synchro activée : premier appareil avec ce code"); }
        const now = Date.now(), local = st.sdoc, merged = C.syncPrune(C.syncMerge(local, SY.remote), now);
        if (!C.syncEqual(merged, local)) syncApply(merged);
        if (C.syncEqual(merged, C.syncPrune(SY.remote, now))) return;
        if (now - SY.lastPut < SYNC_GAP) { syncSoon(); return; }  // envoi groupé un peu plus tard
        SY.lastPut = now;
        const w = await window.planAPI.syncPut(SY.id, Object.assign({ base: SY.rev }, await seal(merged)));
        if (w.status === 200 && w.ok && Number.isInteger(w.rev)) { SY.rev = w.rev; SY.remote = merged; SY.at = w.at; return; }
        if (w.status !== 409) throw new Error(w.error || "relais " + w.status);
        SY.lastPut = 0; // un autre appareil a écrit entre-temps : relire, fusionner, renvoyer
      }
    })().then(() => { SY.ok = Date.now(); SY.err = ""; }, (e) => { SY.err = String((e && e.message) || e); })
      .finally(() => {
        SY.busy = null; renderSource();
        const sm = $("sourceModal"), typing = document.activeElement && sm.contains(document.activeElement) && document.activeElement.tagName === "INPUT";
        if (!sm.classList.contains("hidden") && !typing) openSourceModal();
        if (SY.again) { SY.again = false; syncSoon(); }
      });
    return SY.busy;
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && SY.on) syncRound(); });
  function syncHtml() {
    if (!canSync() || st.demo) return "";
    if (!SY.on) return `<div class="src-box lock"><b>Synchro entre appareils</b><small>Partage les saisies (postes, blocs, liens, indisponibilités) et la table des portes entre iPhone, iPad, Mac et PC. Tout est chiffré avec le code MUA avant l'envoi : le relais de la Boîte à outils ne garde qu'un bloc illisible. Même code sur chaque appareil :</small>
      <div class="gadd" style="padding:6px 0 0"><input class="tin" id="syCode" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="code MUA">${btn("Activer", "sync-on", {}, "prim")}</div></div>`;
    const state = SY.err ? `<small class="err">${esc(SY.err)}</small>` : SY.ok ? `<small>Dernier échange ${esc(ago(SY.ok))}${SY.at ? ` · dernière saisie partagée ${esc(new Date(SY.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }))} (heure de l'appareil)` : ""}</small>` : "<small>Premier échange en cours…</small>";
    return `<div class="src-box"><b>Synchro entre appareils activée</b><small>Saisies et table des portes partagées, chiffrées. Relecture toutes les 30 s ; une saisie part dans les 30 s.</small>${state}
      <div class="actions" style="padding-top:6px">${btn("Synchroniser maintenant", "sync-now")}${btn("Arrêter sur cet appareil", "sync-off")}</div></div>`;
  }

  // ── Données internes (fiches MUA, règles par type, neutralisations, gabarits) ──
  // Appli de bureau : livrées avec l'appli. Version web (iPad / iPhone) : chiffrées, ouvertes avec le code MUA.
  const hasInternal = () => Object.keys(OPS.NEUTRALIZATION || {}).length > 0;
  function applyInternal(d) {
    if (!d) return false;
    Object.assign(MUA, d.MUA || {});
    for (const k of ["RULES_BY_TYPE", "NEUTRALIZATION", "PARKING_MAX_DIMENSIONS"]) OPS[k] = Object.assign(OPS[k] || {}, d[k] || {});
    rebuild(); refreshPanel(); renderSource();
    return true;
  }
  // Le code n'est en cause que si le fichier a bien été lu
  const unlockError = (e) => (e && e.why === "missing" ? "Données MUA pas encore publiées : ton code n'est pas en cause" : e && e.why === "offline" ? "Données MUA inaccessibles : vérifie le réseau et réessaie" : "Code refusé : il faut exactement le code tapé sur le Mac pour publier (MUA_CODE)");
  function unlockHtml() {
    if (hasInternal() || !window.planAPI || !window.planAPI.unlock) return "";
    return `<div class="src-box lock"><b>Données MUA verrouillées</b><small>Sans elles : pas de types par poste, ni de neutralisations, ni de gabarits (les postes « libres » ne tiennent compte que de l'occupation). Code : celui tapé sur le Mac pour publier (MUA_CODE) :</small>
      <div class="gadd" style="padding:6px 0 0"><input class="tin" id="mCode" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="code MUA">${btn("Déverrouiller", "unlock", {}, "prim")}</div></div>`;
  }

  // ── Glisser-déposer : un vol (liste, bac « à placer », case occupée) sur un poste (case du tableau ou poste du plan) ──
  // Souris : glisser natif du navigateur. Doigt (iPad, iPhone) : appui long puis glisser (pointer events, plus bas).
  const FINE = Boolean(DRAG);
  const findItem = (id, seg) => itemOf(id, seg) || st.unplaced.find((i) => i.v.id === id) || null;
  function dragOkStands(id, seg) {
    const it = findItem(id, seg); if (!it) return new Set();
    const ctx = conflictCtx(id, it.sp);
    return new Set(C.compatibleStands(it.v.type, OPS, ZONE_IDS).filter((p) => !C.standConflict(p, it.v.type, it.start, it.end, ctx)));
  }
  function markDrop() {
    for (const t of document.querySelectorAll("#board .tile[data-stand], #offmap .otile[data-stand]")) {
      const ok = Boolean(st.drag) && st.drag.ok.has(t.dataset.stand);
      t.classList.toggle("drop-ok", ok); t.classList.toggle("drop-no", Boolean(st.drag) && !ok);
      t.classList.toggle("drop-on", st.dropStand === t.dataset.stand);
    }
  }
  // Poste sous le pointeur sur le plan (numéro ou repère d'arrêt), sans tenir compte des avions
  function pickStand(px, py) {
    const [rx, ry] = toRef(px, py);
    let best = null, bd = Math.max(9, 16 / st.view.s);
    for (const id of Object.keys(STANDS)) {
      const sd = STANDS[id], d = Math.min(Math.hypot(rx - sd[4], ry - sd[5]), Math.hypot(rx - sd[0], ry - sd[1]));
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }
  function dropTarget(e) {
    const t = e.target instanceof Element ? e.target : null;
    const tile = t && t.closest("#board .tile[data-stand], #offmap .otile[data-stand]");
    if (tile) return tile.dataset.stand;
    if (t === canvas && st.mode === "plan") { const r = canvas.getBoundingClientRect(); return pickStand(e.clientX - r.left, e.clientY - r.top); }
    return null;
  }
  function endDrag() {
    st.drag = null; st.dropStand = null; document.body.classList.remove("dragging");
    markDrop(); st.boardKey = ""; st.listKey = ""; st.dirty = true;
  }
  function beginDrag(el) {
    const r = el && rotById(el.dataset.drag);
    if (!r) return null;
    const seg = el.dataset.seg || 0;
    st.drag = { id: r.id, seg, ok: dragOkStands(r.id, seg) };
    document.body.classList.add("dragging"); markDrop(); st.dirty = true;
    return r;
  }
  function overStand(id) { if (id !== st.dropStand) { st.dropStand = id; markDrop(); st.dirty = true; } }
  document.addEventListener("dragstart", (e) => {
    const el = e.target instanceof Element ? e.target.closest("[data-drag]") : null;
    const r = beginDrag(el); if (!r) return;
    e.dataTransfer.setData("text/plain", r.id); e.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragover", (e) => {
    if (!st.drag) return;
    const id = dropTarget(e);
    if (id) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }
    overStand(id);
  });
  document.addEventListener("drop", (e) => {
    if (!st.drag) return;
    e.preventDefault();
    finishDrop(dropTarget(e));
  });
  function finishDrop(id) {
    const seg = st.drag.seg, r = rotById(st.drag.id), ok = st.drag.ok.has(id), it = findItem(st.drag.id, seg);
    endDrag();
    if (!id || !r) return;
    const why = it ? C.standConflict(id, it.v.type, it.start, it.end, conflictCtx(r.id, it.sp)) : "";
    const badType = it && ZONE_IDS.includes(id) && !C.compatibleStands(it.v.type, OPS, [id]).length;
    withUndo(`${r.arr ? r.arr.n : r.dep.n} placé au ${id}`, () => setStand(r, id, seg)); commit();
    toast(`${r.arr ? r.arr.n : r.dep.n} placé au ${id}` + (ok ? "" : ` — ⚠ ${why || (badType ? "type non prévu sur ce poste" : "à vérifier")}`), true);
  }
  document.addEventListener("dragend", () => { if (st.drag) endDrag(); });

  // ── Glisser au doigt : appui long (350 ms) sur un vol, puis glisser sur une case ou un poste du plan ──
  // Un glissé rapide avant la fin de l'appui reste un défilement de la liste. Pendant le glisser, une étiquette suit
  // le doigt (au-dessus, pour rester visible) et la liste latérale se referme pour dégager le plan.
  const TD = { el: null, id: 0, x: 0, y: 0, timer: 0, on: false, ghost: null, lastClick: 0 };
  function touchDragCancel() { clearTimeout(TD.timer); TD.el = null; }
  function touchPoint(x, y) {
    const t = document.elementFromPoint(x, y);
    const tile = t && t.closest("#board .tile[data-stand], #offmap .otile[data-stand]");
    if (tile) return tile.dataset.stand;
    if (t === canvas && st.mode === "plan") { const r = canvas.getBoundingClientRect(); return pickStand(x - r.left, y - r.top); }
    return null;
  }
  function ghostMove(x, y) {
    const g = TD.ghost; if (!g) return;
    g.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -135%)`;
    const id = st.dropStand;
    g.classList.toggle("ok", Boolean(id) && st.drag.ok.has(id)); g.classList.toggle("no", Boolean(id) && !st.drag.ok.has(id));
    g.querySelector("i").textContent = id ? "→ " + id : "";
  }
  function touchDragStart() {
    const el = TD.el; TD.el = null;
    if (!el || !document.contains(el)) return;
    const r = beginDrag(el); if (!r) return;
    TD.on = true; TD.id = TD.pid;
    document.body.classList.remove("side-open");
    const it = findItem(r.id, st.drag.seg), v = it ? it.v : {};
    const g = document.createElement("div"); g.className = "dghost";
    g.innerHTML = `<b>${esc(v.vol || v.volDep || (r.arr ? r.arr.n : r.dep.n))}</b><small>${esc(v.type || v.model || "")}</small><i></i>`;
    document.body.appendChild(g); TD.ghost = g; ghostMove(TD.x, TD.y);
    try { el.releasePointerCapture && el.releasePointerCapture(TD.pid); } catch (e) { /* rien */ }
  }
  function touchDragEnd(drop) {
    if (TD.ghost) TD.ghost.remove();
    TD.ghost = null; TD.on = false; TD.lastClick = Date.now(); // le « clic » qui suit le lâcher n'ouvre rien
    if (!st.drag) return;
    if (drop) finishDrop(st.dropStand); else endDrag();
  }
  document.addEventListener("pointerdown", (e) => {
    if (FINE && e.pointerType === "mouse") return; // souris : glisser natif
    const el = e.target instanceof Element ? e.target.closest("[data-drag]") : null;
    if (!el || TD.on) return;
    TD.el = el; TD.pid = e.pointerId; TD.x = e.clientX; TD.y = e.clientY;
    clearTimeout(TD.timer); TD.timer = setTimeout(touchDragStart, e.pointerType === "mouse" ? 0 : 350);
  });
  document.addEventListener("pointermove", (e) => {
    if (TD.el && !TD.on) { // doigt qui bouge avant l'appui long : défilement, pas de glisser
      if (Math.hypot(e.clientX - TD.x, e.clientY - TD.y) > 10) touchDragCancel();
      return;
    }
    if (!TD.on || e.pointerId !== TD.id) return;
    TD.x = e.clientX; TD.y = e.clientY;
    overStand(touchPoint(e.clientX, e.clientY)); ghostMove(e.clientX, e.clientY);
    const b = $("board"); // vue Zones : défilement près des bords
    if (st.mode === "board" && b) { const r = b.getBoundingClientRect(); if (e.clientY < r.top + 50) b.scrollTop -= 14; else if (e.clientY > r.bottom - 50) b.scrollTop += 14; }
  });
  document.addEventListener("pointerup", (e) => { if (TD.on && e.pointerId === TD.id) touchDragEnd(true); else touchDragCancel(); });
  document.addEventListener("pointercancel", (e) => { if (TD.on && e.pointerId === TD.id) touchDragEnd(false); else touchDragCancel(); });
  // pendant le glisser, la page ne défile pas ; pas de menu contextuel sur l'appui long
  document.addEventListener("touchmove", (e) => { if (TD.on) e.preventDefault(); }, { passive: false });
  document.addEventListener("contextmenu", (e) => { if (TD.on || TD.el) e.preventDefault(); });

  // ── Table portes → postes (portes au contact : 1 porte = 1 poste) ──
  const gateNorm = C.gateKey;
  const gateSort = (a, b) => { const na = parseInt(a, 10), nb = parseInt(b, 10); return (isNaN(na) ? 1e3 : na) - (isNaN(nb) ? 1e3 : nb) || a.localeCompare(b); };
  function setGate(g, text, input) {
    const k = gateNorm(g); if (!k) return;
    const list = String(text || "").toUpperCase().split(/[\s,;\/+]+/).filter(Boolean);
    const bad = list.filter((x) => !ALL_STANDS.includes(x));
    if (bad.length) { if (input) input.classList.add("bad"); return toast(`Poste inconnu : ${bad.join(", ")}`); }
    if (input) input.classList.remove("bad");
    const G = st.entries.gates || (st.entries.gates = {});
    for (const x of Object.keys(G)) if (gateNorm(x) === k) delete G[x];
    if (list.length) G[k] = list;
    commit();
  }
  function openGatesModal() {
    const m = $("gatesModal"), G = st.entries.gates || {}, seen = new Map();
    for (const f of st.flights) if (f.dir === "D" && f.porte) { const k = gateNorm(f.porte), x = seen.get(k) || { n: 0, term: f.term }; x.n++; seen.set(k, x); }
    // toutes les portes de l'aéroport par hall ; celles du site ou de la table qui n'y sont pas : « Autres »
    const known = new Set(C.GATE_GROUPS.flatMap((z) => z.gates.map(gateNorm)));
    const other = Array.from(new Set([...seen.keys(), ...Object.keys(G).map(gateNorm)])).filter((k) => !known.has(k)).sort(gateSort);
    const groups = C.GATE_GROUPS.concat(other.length ? [{ name: "Autres", gates: other }] : []);
    const val = (k) => { const e = Object.entries(G).find(([g]) => gateNorm(g) === k); return e ? e[1].join(" ") : ""; };
    m.innerHTML = `<div class="sheet gates"><header><h2>Portes → postes</h2><button class="x" data-act="gates-close">✕</button></header>
      <p>Une porte <b>au contact (passerelle)</b> donne le poste : les départs de cette porte, et leur arrivée, y sont placés d'office, en pointillé « à confirmer ». Un poste saisi ou glissé prime toujours. Porte <b>bus</b> : laisser vide. Plusieurs postes possibles (ex. porte 20 → 8B 8C) : le premier libre est pris.</p>
      <p class="small">${SY.on ? "Table partagée entre tes appareils par la synchro (chiffrée, jamais en clair sur GitHub ni sur le relais)." : "Table gardée sur cet appareil (donnée interne, jamais envoyée sur GitHub) ; « Source » → synchro pour la partager entre tes appareils."} Une porte à deux noms (5B / 28) est une seule porte : un seul poste à saisir.</p>
      <div class="gtable">${groups.map((z) => `<h3>${esc(z.name)} <small>${z.gates.filter((g) => val(gateNorm(g))).length} / ${z.gates.length} avec poste</small></h3>` + z.gates.map((g) => { const k = gateNorm(g), x = seen.get(k); return `<label><span><b>${esc(g.replace("/", " / "))}</b><small>${x ? x.n + " vol" + (x.n > 1 ? "s" : "") + " au programme" : "aucun vol au programme"}</small></span><input class="tin" data-gate="${esc(k)}" value="${esc(val(k))}" placeholder="bus" maxlength="30" autocapitalize="characters" autocomplete="off"></label>`; }).join("")).join("")}</div>
      <div class="gadd"><input class="tin" id="gNew" placeholder="porte" maxlength="5"><input class="tin" id="gNewS" placeholder="poste(s)" maxlength="30">${btn("Ajouter", "gate-add")}</div>
      <div class="gpaste"><b>Coller une liste</b><small>Une porte par ligne, par exemple « 43 = 2A ». Les portes absentes de la liste ne changent pas.</small><textarea class="tin" id="gPaste" rows="4" placeholder="43 = 2A" autocapitalize="characters" autocomplete="off" spellcheck="false"></textarea>${btn("Importer la liste", "gate-paste", {}, "prim")}</div></div>`;
    m.classList.remove("hidden");
  }

  // ── Plein écran ──
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => toast("Plein écran indisponible"));
  }
  document.addEventListener("fullscreenchange", () => { $("fsBtn").classList.toggle("active", Boolean(document.fullscreenElement)); setTimeout(resize, 60); });

  // ── Boucle ──
  let lastSrc = 0, lastPanel = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    if (st.live) {
      const t = C.nowMinutes();
      if (Math.abs(t - st.t) > 0.004) { st.t = t; st.dirty = true; }
      const today = C.dayKey(Date.now());
      if (today !== st.day) setDay(today);
      else if (Date.now() - st.lastRebuild > 60000) rebuild(); // occupations ouvertes (avion au bloc sans départ connu)
    } else if (st.playing) {
      st.t += Math.min(0.25, (now - st.lastTick) / 1000) * st.speed;
      if (st.t >= C.MINUTES_IN_DAY) { st.t = C.MINUTES_IN_DAY; st.playing = false; syncTime(); }
      st.dirty = true;
    }
    st.lastTick = now;
    if (now - lastSrc > 30000) { lastSrc = now; renderSource(); }
    const animating = st.drawn.some((d) => d.justBlocked);
    if (!st.dirty && !(animating && now - st.lastDraw > 40) && now - st.lastDraw < 1000) return;
    draw(now);
    renderList();
    if (st.panel && (st.live || st.playing) && now - lastPanel > 1500) { lastPanel = now; refreshPanel(); }
  }

  // ── Démarrage ──
  $("standList").innerHTML = ALL_STANDS.map((id) => `<option value="${esc(id)}"></option>`).join("");
  $("typeList").innerHTML = Object.keys(OPS.AIRCRAFT_DIMENSIONS).map((t) => `<option value="${esc(t)}"></option>`).join("");
  try { if (sessionStorage.getItem("pp-portrait")) document.body.classList.add("portrait-ok"); } catch (e) { /* rien */ }
  if (taxi) $("qfu").textContent = qfu; else $("qfu").classList.add("hidden");
  renderAlertBtn();
  resize(); fit(); syncTime(); renderSource(); rebuild();
  canvas.style.cursor = "grab";
  // Aides de mise au point : index.html?demo=1&t=600 (démonstration figée à 10:00 Z)
  const params = new URLSearchParams(location.search);
  const boot = window.planAPI ? window.planAPI.getEntries().then((E) => {
    if (E && !st.demo) st.entries = sanitize(E); else if (E) st.realEntries = sanitize(E);
    // saisies d'avant la synchro : datées de leur dernier enregistrement (1 = jamais : un autre appareil prime)
    st.sdoc = E && E.sync && typeof E.sync === "object" ? E.sync : C.syncStamp({}, sanitize(E), (E && E.at) || 1);
  }).catch(() => {}) : Promise.resolve();
  if (params.get("demo") === "1") startDemo();
  if (params.has("t")) setManual(Number(params.get("t")));
  if (params.get("view") === "board") setMode("board");
  boot.then(() => {
    if (!window.planAPI) return;
    if (window.planAPI.getInternal && !hasInternal()) window.planAPI.getInternal().then(applyInternal).catch(() => {});
    window.planAPI.onFeed(applyFeed);
    syncBoot();
    return window.planAPI.getFeed().then((p) => { if (p) applyFeed(p); else rebuild(); });
  });
  requestAnimationFrame(frame);
})();
