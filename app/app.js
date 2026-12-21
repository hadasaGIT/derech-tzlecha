/* דרך צלחה – ניווט לרכב ללא אינטרנט (אב-טיפוס)
 * כל החישוב נעשה במכשיר: ציור מפה, חיפוש, חישוב מסלול (A*), הנחיות בעברית.
 * האפליקציה קוראת רק את קובץ המפה שבתוכה, ולא פונה לרשת בשום שלב.
 */
'use strict';
(async function () {
  const $ = (id) => document.getElementById(id);
  const loadingEl = $('loading');
  const setLoading = (t) => { if (loadingEl) loadingEl.textContent = t; };

  // ---------- אחסון מקומי (מועדפים והגדרות) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('kn_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('kn_' + k, JSON.stringify(v)); } catch (e) { /* אין אחסון – ממשיכים בלי */ } },
  };

  // ---------- טעינת קובץ המפה (KNM2) ----------
  async function loadMapBuffer() {
    if (window.KN_MAP_B64) {
      const bin = atob(window.KN_MAP_B64), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8.buffer;
    }
    let res = await fetch('data/map.knmap').catch(() => null);
    if (!res || !res.ok) {
      // מפה גדולה יכולה להגיע מחולקת לכמה קבצים
      const man = await fetch('data/map.parts.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!man) throw new Error('missing');
      const parts = []; let got = 0;
      for (const name of man.parts) {
        const r = await fetch('data/' + name); if (!r.ok) throw new Error('missing');
        let b;
        if (name.endsWith('.txt')) { // חלק בקידוד base64 (כשאי אפשר לשמור קובץ בינארי)
          const bin = atob((await r.text()).trim()); b = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
        } else b = new Uint8Array(await r.arrayBuffer());
        parts.push(b); got += b.length;
        setLoading(`טוען מפה… ${(got / 1e6).toFixed(0)} מתוך ${(man.bytes / 1e6).toFixed(0)} MB`);
      }
      const u8 = new Uint8Array(got); let o = 0; for (const p of parts) { u8.set(p, o); o += p.length; }
      return u8.buffer;
    }
    const total = Number(res.headers.get('Content-Length')) || 0;
    if (!res.body || !res.body.getReader) return res.arrayBuffer();
    const reader = res.body.getReader(), parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      parts.push(value); got += value.length;
      setLoading(`טוען מפה… ${(got / 1e6).toFixed(0)}${total ? ' מתוך ' + (total / 1e6).toFixed(0) : ''} MB`);
    }
    const u8 = new Uint8Array(got); let o = 0; for (const p of parts) { u8.set(p, o); o += p.length; }
    return u8.buffer;
  }
  function parseMap(buf) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'KNM2') throw new Error('format');
    const hl = dv.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
    const T = { Uint8Array, Int8Array, Uint32Array, Int32Array, Float32Array };
    const S = {};
    for (const [k, s] of Object.entries(header.sections)) S[k] = new T[s.type](buf, s.offset, s.length);
    return { header, S };
  }
  let MAP;
  try {
    MAP = parseMap(await loadMapBuffer());
  } catch (e) {
    setLoading('לא נמצא קובץ מפה תקין במכשיר. יש לטעון מפה דרך עמדת העדכון.');
    return;
  }
  setLoading('מכין את המפה…');
  await new Promise((r) => setTimeout(r, 0));
  const { header: HDR, S } = MAP;
  const META = HDR.meta;
  const CLASSES = META.classes;
  const NAMES = HDR.names;

  // ---------- היטל: מעלות למטרים ----------
  const G = S.gLon.length;
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (let g = 0; g < G; g++) {
    const lo = S.gLon[g], la = S.gLat[g];
    if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo; if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
  }
  minLon /= 1e6; maxLon /= 1e6; minLat /= 1e6; maxLat /= 1e6;
  const LON0 = (minLon + maxLon) / 2, LAT0 = (minLat + maxLat) / 2;
  const KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
  const toX = (lo) => (lo - LON0) * KX, toY = (la) => (la - LAT0) * KY;
  const toLon = (x) => x / KX + LON0, toLat = (y) => y / KY + LAT0;
  const X = new Float32Array(G), Y = new Float32Array(G);
  for (let g = 0; g < G; g++) { X[g] = toX(S.gLon[g] / 1e6); Y[g] = toY(S.gLat[g] / 1e6); }

  const isLink = (c) => /_link$/.test(CLASSES[c]);
  const isFast = (c) => ['motorway', 'trunk', 'motorway_link', 'trunk_link'].includes(CLASSES[c]);
  const NW = S.wayCls.length;
  const WAYS = new Array(NW);
  const wayOfG = new Int32Array(G);
  const vCum = new Float32Array(G); // מרחק מצטבר לאורך הכביש
  let maxSpeed = 30;
  for (let i = 0; i < NW; i++) {
    const g0 = S.wayG0[i], g1 = S.wayG0[i + 1];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let g = g0; g < g1; g++) {
      wayOfG[g] = i;
      if (X[g] < x0) x0 = X[g]; if (X[g] > x1) x1 = X[g]; if (Y[g] < y0) y0 = Y[g]; if (Y[g] > y1) y1 = Y[g];
      vCum[g] = g === g0 ? 0 : vCum[g - 1] + Math.hypot(X[g] - X[g - 1], Y[g] - Y[g - 1]);
    }
    WAYS[i] = { cls: S.wayCls[i], name: S.wayName[i], oneway: S.wayOneway[i], speed: S.waySpeed[i], rb: S.wayRb[i], city: S.wayCity[i], g0, g1, x0, y0, x1, y1 };
    if (S.waySpeed[i] > maxSpeed) maxSpeed = S.waySpeed[i];
  }

  // ---------- גרף כבישים (CSR) ----------
  let NN = 0; for (let g = 0; g < G; g++) if (S.gNode[g] >= NN) NN = S.gNode[g] + 1;
  const nodeX = new Float32Array(NN), nodeY = new Float32Array(NN);
  const pS = new Int32Array(G), pE = new Int32Array(G); // תחילת וסוף הקטע שבין שני צמתים, לכל נקודה
  const deg = new Uint32Array(NN + 1);
  for (let i = 0; i < NW; i++) {
    const w = WAYS[i]; let last = w.g0;
    for (let g = w.g0; g < w.g1; g++) {
      const n = S.gNode[g];
      if (n >= 0) { nodeX[n] = X[g]; nodeY[n] = Y[g]; }
      if (g > w.g0 && n >= 0) {
        for (let q = last; q < g; q++) { pS[q] = last; pE[q] = g; }
        const a = S.gNode[last], b = n;
        if (w.oneway !== -1) deg[a]++;
        if (w.oneway !== 1) deg[b]++;
        last = g;
      }
    }
    pS[w.g1 - 1] = pS[Math.max(w.g0, w.g1 - 2)]; pE[w.g1 - 1] = w.g1 - 1;
  }
  const eOff = new Uint32Array(NN + 1);
  for (let n = 0; n < NN; n++) eOff[n + 1] = eOff[n] + deg[n];
  const NE = eOff[NN];
  const eTo = new Int32Array(NE), eLen = new Float32Array(NE), eWay = new Int32Array(NE), eGs = new Int32Array(NE), eGe = new Int32Array(NE);
  const fill = eOff.slice(0, NN);
  for (let i = 0; i < NW; i++) {
    const w = WAYS[i]; let last = w.g0;
    for (let g = w.g0 + 1; g < w.g1; g++) {
      const n = S.gNode[g]; if (n < 0) continue;
      const a = S.gNode[last], len = vCum[g] - vCum[last];
      if (w.oneway !== -1) { const e = fill[a]++; eTo[e] = n; eLen[e] = len; eWay[e] = i; eGs[e] = last; eGe[e] = g; }
      if (w.oneway !== 1) { const e = fill[n]++; eTo[e] = a; eLen[e] = len; eWay[e] = i; eGs[e] = g; eGe[e] = last; }
      last = g;
    }
  }

  // ---------- אינדקס מרחבי של קטעי כביש ----------
  const CELL = 200;
  const grid = new Map();
  const cellKey = (cx, cy) => (cx + 100000) * 200000 + (cy + 100000);
  for (let i = 0; i < NW; i++) {
    const w = WAYS[i];
    for (let g = w.g0; g < w.g1 - 1; g++) {
      const cx0 = Math.floor(Math.min(X[g], X[g + 1]) / CELL), cx1 = Math.floor(Math.max(X[g], X[g + 1]) / CELL);
      const cy0 = Math.floor(Math.min(Y[g], Y[g + 1]) / CELL), cy1 = Math.floor(Math.max(Y[g], Y[g + 1]) / CELL);
      for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
        const key = cellKey(cx, cy);
        const arr = grid.get(key); if (arr) arr.push(g); else grid.set(key, [g]);
      }
    }
  }
  function projSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qy = ay + t * dy;
    return { t, x: qx, y: qy, d: Math.hypot(px - qx, py - qy) };
  }
  function nearestSegment(px, py, maxR = 400, filter) {
    let best = null;
    const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL), R = Math.ceil(maxR / CELL);
    for (let r = 0; r <= R; r++) {
      for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
        if (Math.max(Math.abs(i - cx), Math.abs(j - cy)) !== r) continue;
        const arr = grid.get(cellKey(i, j)); if (!arr) continue;
        for (const g of arr) {
          const wi = wayOfG[g];
          if (filter && !filter(WAYS[wi])) continue;
          const p = projSeg(px, py, X[g], Y[g], X[g + 1], Y[g + 1]);
          if (!best || p.d < best.d) best = { way: wi, g, t: p.t, x: p.x, y: p.y, d: p.d };
        }
      }
      if (best && best.d < r * CELL) break;
    }
    return best && best.d <= maxR ? best : null;
  }
  const hasExitOffRoundabout = (n) => { for (let e = eOff[n]; e < eOff[n + 1]; e++) if (!WAYS[eWay[e]].rb) return true; return false; };

  // ---------- תור עדיפויות ----------
  class Heap {
    constructor() { this.k = []; this.v = []; }
    push(key, val) {
      const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
      while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v, top = v[0], topK = k[0];
      const lk = k.pop(), lv = v.pop();
      if (k.length) {
        let i = 0; const n = k.length;
        for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
        k[i] = lk; v[i] = lv;
      }
      this.lastKey = topK; return top;
    }
    get size() { return this.k.length; }
  }

  // ---------- חישוב מסלול ----------
  const MAXV = maxSpeed / 3.6;
  const speedOf = (w) => w.speed / 3.6;
  function edgeCost(len, w) {
    let c = len / speedOf(w);
    if (opts.avoidHw && isFast(w.cls)) c *= 6;
    return c;
  }
  // מיקום נקודה על קטע הגרף שלה
  function onPiece(s) {
    const g0 = pS[s.g], g1 = pE[s.g];
    const at = vCum[s.g] + s.t * (vCum[s.g + 1] - vCum[s.g]) - vCum[g0];
    return { A: S.gNode[g0], B: S.gNode[g1], g0, g1, at, len: vCum[g1] - vCum[g0] };
  }
  const gPt = (g) => ({ x: X[g], y: Y[g], node: S.gNode[g], way: wayOfG[g] });
  function computeRoute(from, to, heading) {
    const roadOk = (w) => !isFast(w.cls) || isLink(w.cls) || true;
    const s = nearestSegment(from.x, from.y, 600, roadOk);
    const d = nearestSegment(to.x, to.y, 600, (w) => !isFast(w.cls));
    if (!s || !d) return null;
    const sp = onPiece(s), dp = onPiece(d);
    const sw = WAYS[s.way], dw = WAYS[d.way];
    const gArr = new Float64Array(NN).fill(Infinity);
    const prevE = new Int32Array(NN).fill(-1);
    const heap = new Heap();
    const tx = d.x, ty = d.y;
    const h = (n) => Math.hypot(nodeX[n] - tx, nodeY[n] - ty) / MAXV;
    let pen = [0, 0];
    if (heading != null) {
      const segB = Math.atan2(X[s.g + 1] - X[s.g], Y[s.g + 1] - Y[s.g]) * 180 / Math.PI;
      const diff = Math.abs(((heading - segB) % 360 + 540) % 360 - 180);
      pen = diff < 90 ? [0, 60] : [60, 0];
    }
    const seedFrom = new Map(); // צומת -> 'B' (קדימה) או 'A' (אחורה)
    const seed = (n, cost, dir) => { if (cost < gArr[n]) { gArr[n] = cost; prevE[n] = -2; seedFrom.set(n, dir); heap.push(cost + h(n), n); } };
    if (sw.oneway !== -1) seed(sp.B, edgeCost(sp.len - sp.at, sw) + pen[0], 'B');
    if (sw.oneway !== 1) seed(sp.A, edgeCost(sp.at, sw) + pen[1], 'A');
    const targets = new Map();
    const addT = (n, c, dir) => { const o = targets.get(n); if (!o || c < o.c) targets.set(n, { c, dir }); };
    if (dw.oneway !== -1) addT(dp.A, edgeCost(dp.at, dw), 'A');
    if (dw.oneway !== 1) addT(dp.B, edgeCost(dp.len - dp.at, dw), 'B');
    let best = Infinity, bestNode = -1, direct = false;
    if (sp.g0 === dp.g0 && s.way === d.way) {
      const forward = dp.at >= sp.at;
      if ((forward && sw.oneway !== -1) || (!forward && sw.oneway !== 1)) { best = edgeCost(Math.abs(dp.at - sp.at), sw); direct = true; }
    }
    while (heap.size) {
      const u = heap.pop(); const f = heap.lastKey;
      if (f >= best) break;
      if (f - h(u) > gArr[u] + 1e-6) continue;
      const tg = targets.get(u);
      if (tg) { const c = gArr[u] + tg.c; if (c < best) { best = c; bestNode = u; direct = false; } }
      for (let e = eOff[u]; e < eOff[u + 1]; e++) {
        const v = eTo[e], c = gArr[u] + edgeCost(eLen[e], WAYS[eWay[e]]);
        if (c < gArr[v]) { gArr[v] = c; prevE[v] = e; heap.push(c + h(v), v); }
      }
    }
    if (best === Infinity) return null;
    const pts = [{ x: s.x, y: s.y, node: -1, way: s.way }];
    const pushG = (g) => pts.push(gPt(g));
    if (direct) {
      if (dp.at >= sp.at) for (let g = s.g + 1; g <= d.g; g++) pushG(g);
      else for (let g = s.g; g > d.g; g--) pushG(g);
    } else {
      const edges = [];
      let n = bestNode;
      while (prevE[n] >= 0) { const e = prevE[n]; edges.push(e); n = eGs[e] >= 0 ? S.gNode[eGs[e]] : -1; }
      edges.reverse();
      // מנקודת ההתחלה אל הצומת הראשון
      if (seedFrom.get(n) === 'B') for (let g = s.g + 1; g <= sp.g1; g++) pushG(g);
      else for (let g = s.g; g >= sp.g0; g--) pushG(g);
      for (const e of edges) {
        const a = eGs[e], b = eGe[e], step = b > a ? 1 : -1;
        pts[pts.length - 1].way = eWay[e];
        for (let g = a + step; step > 0 ? g <= b : g >= b; g += step) pushG(g);
      }
      pts[pts.length - 1].way = d.way;
      // מהצומת האחרון אל היעד
      if (targets.get(bestNode).dir === 'A') for (let g = dp.g0 + 1; g <= d.g; g++) pushG(g);
      else for (let g = dp.g1 - 1; g > d.g; g--) pushG(g);
    }
    pts.push({ x: d.x, y: d.y, node: -1, way: -1 });
    return buildRoute(pts, to);
  }

  function buildRoute(pts, dest) {
    const P = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const q = P[P.length - 1];
      if (Math.hypot(pts[i].x - q.x, pts[i].y - q.y) < 0.5) { if (pts[i].node >= 0) q.node = pts[i].node; if (pts[i].way >= 0) q.way = pts[i].way; continue; }
      P.push(pts[i]);
    }
    for (let i = 0; i < P.length - 1; i++) if (P[i].way < 0) P[i].way = i > 0 ? P[i - 1].way : P[i + 1].way;
    if (P.length === 1) P.push({ ...P[0], node: -1 });
    const cum = [0], cumT = [0];
    for (let i = 1; i < P.length; i++) {
      const len = Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y);
      cum.push(cum[i - 1] + len);
      cumT.push(cumT[i - 1] + len / speedOf(WAYS[Math.max(0, P[i - 1].way)]) * 1.12); // תוספת לרמזורים וצמתים
    }
    const r = { pts: P, cum, cumT, length: cum[cum.length - 1], time: cumT[cumT.length - 1], dest };
    r.maneuvers = buildManeuvers(r);
    return r;
  }

  // ---------- הנחיות פנייה ----------
  const bearing = (ax, ay, bx, by) => Math.atan2(bx - ax, by - ay) * 180 / Math.PI;
  function pointAt(r, s) {
    const { pts, cum } = r;
    s = Math.max(0, Math.min(r.length, s));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const len = cum[hi] - cum[lo] || 1, t = (s - cum[lo]) / len;
    return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * t, y: pts[lo].y + (pts[hi].y - pts[lo].y) * t, i: lo,
      hd: bearing(pts[lo].x, pts[lo].y, pts[hi].x, pts[hi].y) };
  }
  const ORD = ['הראשונה', 'השנייה', 'השלישית', 'הרביעית', 'החמישית', 'השישית', 'השביעית', 'השמינית'];
  function toStreet(name) {
    if (!name) return '';
    if (/^(שדרות|שד'|דרך|כביש|רחוב|מחלף|כיכר|סמטת|סמ')/.test(name)) return 'ל' + name;
    return 'לרחוב ' + name;
  }
  function buildManeuvers(r) {
    const { pts, cum } = r;
    const segName = (i) => WAYS[pts[i].way].name;
    const segRb = (i) => WAYS[pts[i].way].rb;
    const groups = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const g = groups[groups.length - 1];
      if (g && g.name === segName(i) && g.rb === segRb(i)) g.end = i + 1;
      else groups.push({ start: i, end: i + 1, name: segName(i), rb: segRb(i), way: pts[i].way });
    }
    const out = [];
    for (let gi = 1; gi < groups.length; gi++) {
      const g = groups[gi], v = g.start, s = cum[v];
      const pIn = pointAt(r, s - 25), pOut = pointAt(r, s + 25);
      const bin = bearing(pIn.x, pIn.y, pts[v].x, pts[v].y), bout = bearing(pts[v].x, pts[v].y, pOut.x, pOut.y);
      const delta = ((bout - bin) % 360 + 540) % 360 - 180;
      const nameStr = NAMES[g.name];
      if (g.rb) {
        // כיכר: ספירת יציאות עד היציאה שלנו
        let exits = 0;
        const exitG = groups[gi + 1];
        for (let i = v + 1; i <= g.end; i++) {
          const n = pts[i].node; if (n < 0) continue;
          if (hasExitOffRoundabout(n)) exits++;
        }
        exits = Math.max(1, exits);
        const st = exitG ? NAMES[exitG.name] : '';
        out.push({ v, dist: s, type: 'roundabout', exit: exits,
          text: `בכיכר, צא ביציאה ${ORD[exits - 1] || exits}${st ? ' ' + toStreet(st) : ''}` });
        gi++; // היציאה מהכיכר כלולה בהנחיה
        continue;
      }
      const prevG = groups[gi - 1];
      const a = Math.abs(delta);
      let type, verb;
      if (a < 22) { type = 'straight'; verb = 'המשך ישר'; }
      else if (a < 50) { type = delta > 0 ? 'slight-right' : 'slight-left'; verb = delta > 0 ? 'פנה קלות ימינה' : 'פנה קלות שמאלה'; }
      else if (a < 140) { type = delta > 0 ? 'right' : 'left'; verb = delta > 0 ? 'פנה ימינה' : 'פנה שמאלה'; }
      else { type = 'uturn'; verb = 'בצע פניית פרסה'; }
      const inCls = WAYS[prevG.way].cls, outCls = WAYS[g.way].cls;
      if (isLink(outCls) && isFast(inCls) && !isLink(inCls)) { verb = a < 22 ? 'צא' : delta > 0 ? 'צא ימינה' : 'צא שמאלה'; type = a < 22 ? 'slight-right' : type; }
      else if (isFast(outCls) && !isLink(outCls) && isLink(inCls)) { verb = 'השתלב'; type = 'straight'; }
      if (type === 'straight' && !nameStr) continue;
      if (type === 'straight' && verb === 'המשך ישר' && prevG.name === g.name) continue;
      out.push({ v, dist: s, type, text: verb + (nameStr ? ' ' + toStreet(nameStr) : '') });
    }
    out.push({ v: pts.length - 1, dist: r.length, type: 'arrive', text: 'הגעת ליעד' });
    return out;
  }

  // ---------- הגדרות ----------
  const opts = Object.assign({ voice: true, night: null, avoidHw: false, sim: !!META.demo, simSpeed: 3 }, store.get('opts', {}));
  function saveOpts() { store.set('opts', opts); }

  // ---------- ציור המפה ----------
  const canvas = $('map'), ctx = canvas.getContext('2d');
  let W = 0, H = 0, DPR = 1;
  const cam = Object.assign({ x: 0, y: 0, scale: 0.35, rot: 0 }, store.get('cam', {}));
  if (!store.get('cam', null)) {
    const span = Math.max((maxLon - minLon) * KX, (maxLat - minLat) * KY);
    cam.x = 0; cam.y = 0; cam.scale = Math.min(2, Math.max(0.0005, Math.min(innerWidth, innerHeight) / span));
    // מפה של כל הארץ: פותחים במרכז הארץ (ירושלים–בני ברק)
    if (span > 100000 && 34.95 > minLon && 34.95 < maxLon && 31.9 > minLat && 31.9 < maxLat) { cam.x = toX(34.95); cam.y = toY(31.9); cam.scale = 0.004; }
  }
  let camYFrac = 0.5;
  function resize() {
    DPR = window.devicePixelRatio || 1; W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR); requestDraw();
  }
  window.addEventListener('resize', resize);

  function w2s(x, y) {
    const dx = x - cam.x, dy = y - cam.y, c = Math.cos(cam.rot), s = Math.sin(cam.rot);
    const rx = dx * c - dy * s, ry = dx * s + dy * c;
    return [W / 2 + rx * cam.scale, H * camYFrac - ry * cam.scale];
  }
  function s2w(sx, sy) {
    const rx = (sx - W / 2) / cam.scale, ry = -(sy - H * camYFrac) / cam.scale, c = Math.cos(-cam.rot), s = Math.sin(-cam.rot);
    return [cam.x + rx * c - ry * s, cam.y + rx * s + ry * c];
  }

  const STY = {
    day: { bg: '#eef0ea', casing: '#bdb8ab', label: '#2a2f35', halo: '#ffffff',
      fill: { motorway: '#f0a04b', trunk: '#f6bd5e', primary: '#fbd77a', secondary: '#fff0a6', tertiary: '#ffffff', link: '#f7c46b', other: '#ffffff' },
      route: '#2f7cf6', routeCase: '#0d47a1', done: '#9fb6d6' },
    night: { bg: '#1a1e24', casing: '#0e1115', label: '#dfe5ea', halo: '#1a1e24',
      fill: { motorway: '#a8692c', trunk: '#8f6a33', primary: '#7d6c3f', secondary: '#5e5a45', tertiary: '#4a525e', link: '#8a6a3a', other: '#434a55' },
      route: '#4aa3ff', routeCase: '#0a2a55', done: '#3c4c63' },
  };
  const WID = { motorway: 20, trunk: 17, primary: 15, secondary: 13, tertiary: 11, unclassified: 9, residential: 9, living_street: 6, service: 5 };
  const PLACE_COL = { synagogue: '#3949ab', mikveh: '#00838f', institution: '#6d4c41', medical: '#c62828', fuel: '#ef6c00', parking: '#1565c0', place: '#455a64' };
  const PLACE_NAME = { synagogue: 'בית כנסת', mikveh: 'מקווה', institution: 'מוסד', medical: 'רפואה', fuel: 'תחנת דלק', parking: 'חניה', place: 'אזור' };

  function roadStyle(cls, st) {
    const n = CLASSES[cls];
    const base = n.replace(/_link$/, '');
    const width = (WID[base] || 8) * (n.endsWith('_link') ? 0.7 : 1);
    const fill = n.endsWith('_link') ? st.fill.link : st.fill[base] || st.fill.other;
    const rank = ['service', 'living_street', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'].indexOf(base);
    return { width, fill, rank: rank < 0 ? 2 : rank };
  }

  const PLACES = HDR.places.map((p) => ({ name: p[0], type: p[1], x: toX(p[2] / 1e6), y: toY(p[3] / 1e6), city: p[4] }));

  let drawPending = false;
  function requestDraw() { if (!drawPending) { drawPending = true; requestAnimationFrame(draw); } }

  function draw() {
    drawPending = false;
    const st = opts.night ? STY.night : STY.day;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = st.bg; ctx.fillRect(0, 0, W, H);
    const rad = Math.hypot(W, H) / cam.scale;
    const vx0 = cam.x - rad, vx1 = cam.x + rad, vy0 = cam.y - rad, vy1 = cam.y + rad;
    const visible = [];
    for (let i = 0; i < WAYS.length; i++) {
      const w = WAYS[i];
      if (w.x1 < vx0 || w.x0 > vx1 || w.y1 < vy0 || w.y0 > vy1) continue;
      const s = roadStyle(w.cls, st);
      if (s.rank <= 1 && cam.scale < 0.35) continue;
      if (s.rank <= 3 && cam.scale < 0.08) continue;
      if (s.rank <= 5 && cam.scale < 0.012) continue;
      visible.push([s.rank, i, s]);
    }
    visible.sort((a, b) => a[0] - b[0]);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const pathOf = (w) => {
      ctx.beginPath();
      let lx = -1e9, ly = -1e9;
      for (let g = w.g0; g < w.g1; g++) {
        const [sx, sy] = w2s(X[g], Y[g]);
        if (g === w.g0) ctx.moveTo(sx, sy);
        else if (g === w.g1 - 1 || Math.abs(sx - lx) + Math.abs(sy - ly) > 2) ctx.lineTo(sx, sy); else continue;
        lx = sx; ly = sy;
      }
    };
    const pxw = (s) => Math.max(s.rank >= 6 ? 3 : 1.5, s.width * cam.scale);
    for (const [, i, s] of visible) { pathOf(WAYS[i]); ctx.strokeStyle = st.casing; ctx.lineWidth = pxw(s) + 2; ctx.stroke(); }
    for (const [, i, s] of visible) { pathOf(WAYS[i]); ctx.strokeStyle = s.fill; ctx.lineWidth = pxw(s); ctx.stroke(); }

    // מסלול
    if (state.route) drawRoute(st);

    // מקומות
    if (cam.scale > 0.5) {
      for (const p of PLACES) {
        if (p.type === 'place' || p.x < vx0 || p.x > vx1 || p.y < vy0 || p.y > vy1) continue;
        const [sx, sy] = w2s(p.x, p.y); if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
        ctx.beginPath(); ctx.arc(sx, sy, 7, 0, 7); ctx.fillStyle = PLACE_COL[p.type] || '#555'; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = st.halo; ctx.stroke();
        if (cam.scale > 1.1) label(p.name, sx, sy - 14, 0, 14, st, true);
      }
    }
    drawStreetLabels(visible, st);
    // שמות שכונות ויישובים לפי רמת ההגדלה
    const taken = [];
    const placeLabel = (name, x, y, size) => {
      if (x < vx0 || x > vx1 || y < vy0 || y > vy1) return;
      const [sx, sy] = w2s(x, y); if (sx < -50 || sy < -20 || sx > W + 50 || sy > H + 20) return;
      if (taken.some((t) => Math.abs(t[0] - sx) < 90 && Math.abs(t[1] - sy) < 26)) return;
      taken.push([sx, sy]); label(name, sx, sy, 0, size, st, true);
    };
    for (const c of CITIES) {
      const r = c.type === 'city' ? 3 : c.type === 'town' ? 2 : 1;
      if ((r === 3 && cam.scale < 0.35) || (r === 2 && cam.scale > 0.004 && cam.scale < 0.3) || (r === 1 && cam.scale > 0.02 && cam.scale < 0.25)) placeLabel(c.name, c.x, c.y, r === 3 ? 19 : r === 2 ? 16 : 14);
    }
    if (cam.scale > 0.12 && cam.scale <= 0.6) for (const p of PLACES) if (p.type === 'place') placeLabel(p.name, p.x, p.y, 14);

    // יעד
    if (state.dest) {
      const [sx, sy] = w2s(state.dest.x, state.dest.y);
      ctx.beginPath(); ctx.arc(sx, sy - 22, 13, 0, 7); ctx.fillStyle = '#d32f2f'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(sx - 9, sy - 14); ctx.lineTo(sx, sy); ctx.lineTo(sx + 9, sy - 14); ctx.fill();
      ctx.beginPath(); ctx.arc(sx, sy - 22, 5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
    }
    if (state.pick) {
      const [sx, sy] = w2s(state.pick.x, state.pick.y);
      ctx.beginPath(); ctx.arc(sx, sy, 10, 0, 7); ctx.strokeStyle = '#d32f2f'; ctx.lineWidth = 4; ctx.stroke();
    }
    // הרכב
    if (state.me) {
      const [sx, sy] = w2s(state.me.x, state.me.y);
      const hd = ((state.me.heading || 0) * Math.PI / 180) - cam.rot;
      ctx.save(); ctx.translate(sx, sy); ctx.rotate(hd);
      ctx.beginPath(); ctx.arc(0, 0, 22, 0, 7); ctx.fillStyle = 'rgba(47,124,246,.18)'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(0, -18); ctx.lineTo(13, 14); ctx.lineTo(0, 7); ctx.lineTo(-13, 14); ctx.closePath();
      ctx.fillStyle = state.me.src === 'gps' || state.me.src === 'sim' ? '#2f7cf6' : '#8a96a3'; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.restore();
    }
    // קרדיט מפה (חובה לפי רישיון ODbL)
    ctx.font = '12px sans-serif'; ctx.fillStyle = st.label; ctx.globalAlpha = 0.6; ctx.textAlign = 'left'; ctx.direction = 'ltr';
    ctx.fillText(META.attribution, 8, H - 6); ctx.globalAlpha = 1;
  }

  function drawRoute(st) {
    const r = state.route, along = state.nav ? state.nav.along : 0;
    const line = (from, to) => {
      ctx.beginPath(); let started = false;
      if (from > 0) { const p = pointAt(r, from); const [sx, sy] = w2s(p.x, p.y); ctx.moveTo(sx, sy); started = true; }
      for (let i = 0; i < r.pts.length; i++) {
        if (r.cum[i] < from || r.cum[i] > to) continue;
        const [sx, sy] = w2s(r.pts[i].x, r.pts[i].y);
        if (started) ctx.lineTo(sx, sy); else { ctx.moveTo(sx, sy); started = true; }
      }
    };
    const w = Math.max(6, 9 * Math.min(1.4, cam.scale * 2));
    line(along, r.length); ctx.strokeStyle = st.routeCase; ctx.lineWidth = w + 4; ctx.stroke();
    ctx.strokeStyle = st.route; ctx.lineWidth = w; ctx.stroke();
    // חץ בנקודת הפנייה הבאה
    if (state.nav && state.nav.next && state.nav.next.type !== 'arrive') {
      const m = state.nav.next, a = pointAt(r, m.dist - 18), b = pointAt(r, m.dist), c = pointAt(r, m.dist + 22);
      const P = [a, b, c].map((p) => w2s(p.x, p.y));
      ctx.beginPath(); ctx.moveTo(P[0][0], P[0][1]); ctx.lineTo(P[1][0], P[1][1]); ctx.lineTo(P[2][0], P[2][1]);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(3, w * 0.45); ctx.stroke();
    }
  }

  function label(text, x, y, ang, size, st, bold) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
    ctx.font = `${bold ? '600 ' : ''}${size}px Assistant, Rubik, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.direction = 'rtl';
    ctx.lineWidth = 4; ctx.strokeStyle = st.halo; ctx.strokeText(text, 0, 0);
    ctx.fillStyle = st.label; ctx.fillText(text, 0, 0); ctx.restore();
  }
  function drawStreetLabels(visible, st) {
    if (cam.scale < 0.25) return;
    const boxes = [];
    const ordered = visible.slice().sort((a, b) => b[0] - a[0]);
    for (const [rank, i] of ordered) {
      const w = WAYS[i]; if (!w.name) continue;
      if (rank <= 2 && cam.scale < 0.7) continue;
      const text = NAMES[w.name];
      let best = null;
      for (let g = w.g0; g < w.g1 - 1; g++) {
        const [ax, ay] = w2s(X[g], Y[g]), [bx, by] = w2s(X[g + 1], Y[g + 1]);
        const L = Math.hypot(bx - ax, by - ay);
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        if (mx < 0 || my < 0 || mx > W || my > H) continue;
        if (!best || L > best.L) best = { L, ax, ay, bx, by, mx, my };
      }
      if (!best) continue;
      ctx.font = '600 14px Assistant, Rubik, Arial, sans-serif';
      const tw = ctx.measureText(text).width;
      if (best.L < tw + 16) continue;
      if (boxes.some((b) => Math.hypot(b[0] - best.mx, b[1] - best.my) < Math.max(b[2], tw) / 2 + 30)) continue;
      boxes.push([best.mx, best.my, tw]);
      let ang = Math.atan2(best.by - best.ay, best.bx - best.ax);
      if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      label(text, best.mx, best.my, ang, 14, st, true);
    }
  }

  // ---------- מגע ועכבר ----------
  const pointers = new Map();
  let gesture = null, lastTap = 0;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    gesture = { moved: false, t: Date.now(), start: [e.clientX, e.clientY], cam: { ...cam }, pts: new Map(pointers) };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    const ids = [...pointers.keys()];
    if (ids.length === 1) {
      const [x, y] = pointers.get(ids[0]), [x0, y0] = gesture.pts.get(ids[0]) || gesture.start;
      if (Math.hypot(x - x0, y - y0) > 8) gesture.moved = true;
      if (!gesture.moved) return;
      unfollow();
      const c = Math.cos(-cam.rot), s = Math.sin(-cam.rot), dx = (x - x0) / cam.scale, dy = -(y - y0) / cam.scale;
      cam.x = gesture.cam.x - (dx * c - dy * s); cam.y = gesture.cam.y - (dx * s + dy * c);
    } else if (ids.length >= 2 && gesture.pts.size >= 2) {
      gesture.moved = true; unfollow();
      const [a, b] = ids.slice(0, 2).map((id) => pointers.get(id));
      const [a0, b0] = ids.slice(0, 2).map((id) => gesture.pts.get(id));
      if (!a0 || !b0) return;
      const f = Math.hypot(a[0] - b[0], a[1] - b[1]) / Math.max(1, Math.hypot(a0[0] - b0[0], a0[1] - b0[1]));
      cam.scale = clampScale(gesture.cam.scale * f);
    }
    requestDraw();
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (gesture && !gesture.moved && pointers.size === 0 && Date.now() - gesture.t < 500) onTap(e.clientX, e.clientY);
    if (pointers.size === 0) gesture = null;
    else gesture = { moved: true, t: Date.now(), start: [0, 0], cam: { ...cam }, pts: new Map(pointers) };
    saveCam();
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX, e.clientY); }, { passive: false });
  const clampScale = (s) => Math.max(0.01, Math.min(6, s));
  function zoomAt(f, sx, sy) {
    const [wx, wy] = sx != null ? s2w(sx, sy) : [cam.x, cam.y];
    cam.scale = clampScale(cam.scale * f);
    if (sx != null && !(state.nav && state.follow)) { const [nx, ny] = s2w(sx, sy); cam.x += wx - nx; cam.y += wy - ny; }
    requestDraw(); saveCam();
  }
  let camTimer = null;
  function saveCam() { clearTimeout(camTimer); camTimer = setTimeout(() => store.set('cam', { x: cam.x, y: cam.y, scale: cam.scale }), 800); }
  function onTap(sx, sy) {
    const now = Date.now();
    if (now - lastTap < 300) { zoomAt(2, sx, sy); lastTap = 0; return; }
    lastTap = now;
    if (state.nav) return;
    hideResults();
    const [wx, wy] = s2w(sx, sy);
    state.pick = { x: wx, y: wy };
    show($('pointMenu')); hide($('destCard')); document.body.classList.add('hasCard');
    requestDraw();
  }

  // ---------- מצב ----------
  const state = { me: null, dest: null, route: null, nav: null, follow: true, pick: null, gpsOk: false, sim: null };
  const show = (el) => el.classList.remove('hidden'), hide = (el) => el.classList.add('hidden');
  function toast(msg, ms = 3000) { const t = $('toast'); t.textContent = msg; show(t); clearTimeout(toast.t); toast.t = setTimeout(() => hide(t), ms); }
  function unfollow() { if (state.nav) state.follow = false; }

  // ---------- פורמט ----------
  function fmtDist(m) {
    if (m < 100) return Math.max(10, Math.round(m / 10) * 10) + ' מ\'';
    if (m < 1000) return Math.round(m / 50) * 50 + ' מ\'';
    return (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' ק"מ';
  }
  function sayDist(m) {
    if (m >= 950) { const km = Math.round(m / 500) / 2; return km === 1 ? 'קילומטר' : km === 1.5 ? 'קילומטר וחצי' : km === 2 ? 'שני קילומטר' : km + ' קילומטר'; }
    return (m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50) + ' מטר';
  }
  function fmtTime(sec) { const m = Math.max(1, Math.round(sec / 60)); return m < 60 ? m + ' דק\'' : Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ' שע\''; }
  const hhmm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');

  // ---------- זמני היום (שקיעה) – חישוב מקומי ----------
  function sunUT(date, lat, lng, rising) {
    const R = Math.PI / 180, start = Date.UTC(date.getFullYear(), 0, 0);
    const N1 = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - start) / 864e5);
    const lngH = lng / 15, t = N1 + ((rising ? 6 : 18) - lngH) / 24;
    const M = 0.9856 * t - 3.289;
    let L = M + 1.916 * Math.sin(M * R) + 0.020 * Math.sin(2 * M * R) + 282.634; L = (L + 360) % 360;
    let RA = Math.atan(0.91764 * Math.tan(L * R)) / R; RA = (RA + 360) % 360;
    RA = (RA + Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90) / 15;
    const sinD = 0.39782 * Math.sin(L * R), cosD = Math.cos(Math.asin(sinD));
    const cosH = (Math.cos(90.833 * R) - sinD * Math.sin(lat * R)) / (cosD * Math.cos(lat * R));
    if (cosH > 1 || cosH < -1) return null;
    const Hh = (rising ? 360 - Math.acos(cosH) / R : Math.acos(cosH) / R) / 15;
    const T = Hh + RA - 0.06571 * t - 6.622;
    return ((T - lngH) % 24 + 24) % 24;
  }
  function sunset(date, lat, lng) {
    const ut = sunUT(date, lat, lng, false); if (ut == null) return null;
    return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) + ut * 3600e3);
  }
  function updateSun() {
    const p = state.me || { x: cam.x, y: cam.y };
    const ss = sunset(new Date(), toLat(p.y), toLon(p.x));
    if (ss) { $('sunChip').textContent = 'שקיעה ' + hhmm(ss); show($('sunChip')); }
  }

  // ---------- קול ----------
  let muted = false, heVoice = null, warnedVoice = false, audioCtx = null;
  function pickVoice() { try { const vs = speechSynthesis.getVoices(); heVoice = vs.find((v) => /^he|^iw/i.test(v.lang)) || null; } catch (e) { heVoice = null; } }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + 0.18);
    } catch (e) { /* אין שמע */ }
  }
  function speak(text) {
    if (!opts.voice || muted) return;
    if (!('speechSynthesis' in window) || !heVoice) {
      beep();
      if (!warnedVoice) { warnedVoice = true; toast('לא נמצא קול עברי במכשיר – ההנחיות יוצגו על המסך בליווי צליל'); }
      return;
    }
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'he-IL'; u.voice = heVoice; u.rate = 1; speechSynthesis.speak(u); } catch (e) { beep(); }
  }

  // ---------- חיפוש (עם הבחנה בין יישובים) ----------
  const norm = (s) => (s || '').replace(/[\u0591-\u05C7]/g, '').replace(/["'״׳`]/g, '').replace(/[\-\.,]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(רחוב|רח)\s+/, '');
  const CITIES = HDR.cities.map((c) => ({ name: c[0], type: c[1], x: toX(c[2] / 1e6), y: toY(c[3] / 1e6), n: norm(c[0]) }));
  const cityName = (i) => (i >= 0 && CITIES[i] ? CITIES[i].name : '');
  const STREETS = new Map(); // "שם|יישוב" -> {name, city, n, ways:[], addrs:Map}
  const getStreet = (nameIdx, city) => {
    const k = nameIdx + '|' + city; let s = STREETS.get(k);
    if (!s) { const nm = NAMES[nameIdx]; STREETS.set(k, (s = { name: nm, city, n: norm(nm), ways: [], addrs: new Map() })); }
    return s;
  };
  WAYS.forEach((w, wi) => { if (w.name && !isLink(w.cls)) getStreet(w.name, w.city).ways.push(wi); });
  for (let i = 0; i < S.aStreet.length; i++) {
    getStreet(S.aStreet[i], S.aCity[i]).addrs.set(norm(NAMES[S.aHn[i]]), { x: toX(S.aLon[i] / 1e6), y: toY(S.aLat[i] / 1e6) });
  }
  const STREET_LIST = [...STREETS.values()];
  function streetPoint(s) {
    if (s.ways.length) {
      let best = null, bl = -1;
      for (const wi of s.ways) { const w = WAYS[wi]; const l = Math.hypot(w.x1 - w.x0, w.y1 - w.y0); if (l > bl) { bl = l; best = w; } }
      const g = (best.g0 + best.g1) >> 1; return { x: X[g], y: Y[g] };
    }
    return s.addrs.values().next().value;
  }
  PLACES.forEach((p) => { p.n = norm(p.name); });
  // מזהה שם יישוב בתחילת השאילתה או בסופה ("הרב קוק 5 בני ברק", "בני ברק הרב קוק 5")
  function splitCity(q) {
    let best = null;
    for (let i = 0; i < CITIES.length; i++) {
      const c = CITIES[i].n; if (!c || c.length < 2) continue;
      if (q === c || q.endsWith(' ' + c) || q.startsWith(c + ' ')) if (!best || c.length > best.len) best = { i, len: c.length, rest: q === c ? '' : q.endsWith(' ' + c) ? q.slice(0, -c.length - 1) : q.slice(c.length + 1) };
    }
    return best;
  }
  function search(q) {
    const raw = norm(q); if (!raw) return [];
    const cs = splitCity(raw);
    const r = searchIn(raw, cs);
    // "חזון איש" הוא גם שם של יישוב ("חזון") – אם אין תוצאות עם יישוב, מחפשים בלי
    if (cs && cs.rest && r.length === 0) return searchIn(raw, null);
    if (cs && cs.rest && r.length < 3) return r.concat(searchIn(raw, null)).slice(0, 20);
    return r;
  }
  function searchIn(raw, cs) {
    const here = state.me || { x: cam.x, y: cam.y };
    const out = [];
    const cityF = cs ? cs.i : -1;
    const rest = cs ? cs.rest.trim() : raw;
    const sameCityName = (c) => cityF < 0 || (c >= 0 && CITIES[c] && CITIES[c].n === CITIES[cityF].n);
    if (cs && !rest) out.push({ title: CITIES[cityF].name, sub: 'יישוב', x: CITIES[cityF].x, y: CITIES[cityF].y, sc: -1, col: '#455a64' });
    const m = rest.match(/^(.+?)\s+(\d+[א-ת]?)$/) || rest.match(/^(\d+[א-ת]?)\s+(.+)$/);
    let base = rest, hn = null;
    if (m) { if (/^\d/.test(m[1])) { hn = m[1]; base = m[2]; } else { base = m[1]; hn = m[2]; } }
    if (base) {
      const score = (n) => n === base ? 0 : n.startsWith(base) ? 1 : n.split(' ').some((w) => w.startsWith(base)) ? 2 : n.includes(base) ? 3 : -1;
      for (const s of STREET_LIST) {
        if (!sameCityName(s.city)) continue;
        const sc = score(s.n); if (sc < 0) continue;
        const cn = cityName(s.city);
        if (hn) {
          const a = s.addrs.get(hn);
          if (a) out.push({ title: s.name + ' ' + hn, sub: cn || 'כתובת', x: a.x, y: a.y, sc: sc - 0.5, col: '#555' });
          else { const p = streetPoint(s); out.push({ title: s.name, sub: (cn ? cn + ' · ' : '') + `מספר ${hn} לא נמצא במפה`, x: p.x, y: p.y, sc: sc + 0.5, col: '#999' }); }
        } else { const p = streetPoint(s); out.push({ title: s.name, sub: cn || 'רחוב', x: p.x, y: p.y, sc, col: '#999' }); }
      }
      if (!hn) {
        for (const p of PLACES) {
          if (!sameCityName(p.city)) continue;
          const sc = score(p.n); if (sc < 0) continue;
          out.push({ title: p.name, sub: (PLACE_NAME[p.type] || '') + (p.city >= 0 ? ' · ' + cityName(p.city) : ''), x: p.x, y: p.y, sc: sc - 0.2, col: PLACE_COL[p.type] });
        }
        if (!cs) for (const c of CITIES) { const sc = score(c.n); if (sc >= 0 && sc <= 1) out.push({ title: c.name, sub: 'יישוב', x: c.x, y: c.y, sc: sc - 0.3, col: '#455a64' }); }
      }
    }
    for (const r of out) r.d = Math.hypot(r.x - here.x, r.y - here.y);
    // בלי יישוב בשאילתה: עדיפות לתוצאות קרובות
    out.sort((a, b) => (a.sc + (cs ? 0 : Math.min(2, a.d / 20000))) - (b.sc + (cs ? 0 : Math.min(2, b.d / 20000))) || a.d - b.d);
    return out.slice(0, 20);
  }
  function nearby(type) {
    const here = state.me || { x: cam.x, y: cam.y };
    return PLACES.filter((p) => p.type === type && Math.abs(p.x - here.x) < 40000 && Math.abs(p.y - here.y) < 40000)
      .map((p) => ({ title: p.name, sub: PLACE_NAME[p.type] + (p.city >= 0 ? ' · ' + cityName(p.city) : ''), x: p.x, y: p.y, col: PLACE_COL[p.type], d: Math.hypot(p.x - here.x, p.y - here.y) }))
      .sort((a, b) => a.d - b.d).slice(0, 20);
  }

  const resultsEl = $('results');
  function renderResults(list, head) {
    resultsEl.innerHTML = '';
    if (head) resultsEl.appendChild(head);
    if (!list.length && !head) { resultsEl.innerHTML = '<div class="res"><div><div class="t">לא נמצאו תוצאות</div><div class="s">נסו שם רחוב אחר, או מספר בית אחר</div></div></div>'; }
    for (const r of list) {
      const el = document.createElement('div'); el.className = 'res';
      el.innerHTML = '<span class="dot"></span><div><div class="t"></div><div class="s"></div></div>';
      el.querySelector('.dot').style.background = r.col || '#999';
      el.querySelector('.t').textContent = r.title;
      el.querySelector('.s').textContent = (r.sub || '') + (r.d != null ? ' · ' + fmtDist(r.d) : '');
      el.onclick = () => { hideResults(); selectDest(r); };
      resultsEl.appendChild(el);
    }
    show(resultsEl);
  }
  function homeResults() {
    const head = document.createElement('div');
    const cats = document.createElement('div'); cats.className = 'cats';
    for (const [type, lbl] of [['synagogue', 'בתי כנסת'], ['mikveh', 'מקוואות'], ['fuel', 'תחנות דלק'], ['parking', 'חניה'], ['medical', 'רפואה']]) {
      if (!PLACES.some((p) => p.type === type)) continue;
      const b = document.createElement('button'); b.className = 'cat'; b.textContent = lbl;
      b.onclick = () => renderResults(nearby(type));
      cats.appendChild(b);
    }
    head.appendChild(cats);
    const favs = store.get('favs', []), recents = store.get('recents', []);
    const list = [];
    if (favs.length) list.push(...favs.map((f) => ({ title: f.title, sub: 'מועדף', x: toX(f.lon), y: toY(f.lat), col: '#f9a825' })));
    if (recents.length) list.push(...recents.filter((r) => !favs.some((f) => f.title === r.title)).map((f) => ({ title: f.title, sub: 'יעד אחרון', x: toX(f.lon), y: toY(f.lat), col: '#90a4ae' })));
    renderResults(list, head);
  }
  function hideResults() { hide(resultsEl); }
  const input = $('searchInput');
  input.addEventListener('focus', () => { if (state.nav) { input.blur(); return; } hide($('pointMenu')); state.pick = null; input.value ? renderResults(search(input.value)) : homeResults(); });
  input.addEventListener('input', () => { $('clearSearch').classList.toggle('hidden', !input.value); input.value ? renderResults(search(input.value)) : homeResults(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const r = search(input.value); if (r[0]) { hideResults(); input.blur(); selectDest(r[0]); } } });
  $('clearSearch').onclick = () => { input.value = ''; hide($('clearSearch')); homeResults(); input.focus(); };

  // ---------- יעד ומסלול ----------
  function currentStart() {
    if (state.me) return state.me;
    toast('אין עדיין קליטת GPS – נקודת ההתחלה היא מרכז המפה');
    return { x: cam.x, y: cam.y, heading: null, src: 'map' };
  }
  function selectDest(r) {
    input.blur();
    state.pick = null; hide($('pointMenu'));
    state.dest = { x: r.x, y: r.y, title: r.title, sub: r.sub || '' };
    $('destTitle').textContent = r.title; $('destSub').textContent = r.sub || '';
    const start = currentStart();
    const route = computeRoute(start, state.dest, start.heading);
    state.route = route;
    if (!route) { $('routeInfo').textContent = 'לא נמצא מסלול ליעד הזה'; $('goBtn').disabled = true; }
    else {
      $('goBtn').disabled = false;
      const eta = new Date(Date.now() + route.time * 1000);
      $('routeInfo').innerHTML = `<b>${fmtTime(route.time)}</b> · ${fmtDist(route.length)} · הגעה ${hhmm(eta)}`;
      const ss = sunset(new Date(), toLat(state.dest.y), toLon(state.dest.x));
      if (ss && new Date().getDay() === 5 && eta > new Date(ss.getTime() - 40 * 60e3) && eta.getDate() === ss.getDate()) {
        $('routeInfo').innerHTML += `<div style="color:var(--danger);font-size:17px;margin-top:6px">שימו לב: ערב שבת – ההגעה המשוערת קרובה לשקיעה (${hhmm(ss)})</div>`;
      }
      fitRoute(route);
    }
    $('favBtn').textContent = isFav(state.dest) ? 'הוסר' : 'שמור';
    $('favBtn').textContent = isFav(state.dest) ? 'במועדפים' : 'שמור';
    show($('destCard')); document.body.classList.add('hasCard');
    requestDraw();
  }
  function fitRoute(r) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of r.pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    cam.rot = 0; camYFrac = 0.42;
    cam.x = (x0 + x1) / 2; cam.y = (y0 + y1) / 2;
    cam.scale = clampScale(Math.min((W - 80) / Math.max(50, x1 - x0), (H * 0.55) / Math.max(50, y1 - y0)));
  }
  const isFav = (d) => store.get('favs', []).some((f) => f.title === d.title);
  $('favBtn').onclick = () => {
    const d = state.dest; if (!d) return;
    let favs = store.get('favs', []);
    if (isFav(d)) favs = favs.filter((f) => f.title !== d.title);
    else favs.unshift({ title: d.title, lon: toLon(d.x), lat: toLat(d.y) });
    store.set('favs', favs.slice(0, 20)); $('favBtn').textContent = isFav(d) ? 'במועדפים' : 'שמור'; renderFavs();
  };
  $('cancelDest').onclick = clearDest;
  function clearDest() {
    state.dest = null; state.route = null; hide($('destCard')); document.body.classList.remove('hasCard'); camYFrac = 0.5; requestDraw();
  }
  $('pmNav').onclick = () => { const p = state.pick; const near = nearestSegment(p.x, p.y, 400); selectDest({ x: p.x, y: p.y, title: near && WAYS[near.way].name ? NAMES[WAYS[near.way].name] : 'נקודה במפה', sub: 'נקודה שנבחרה במפה' }); };
  $('pmStart').onclick = () => { const p = state.pick; state.me = { x: p.x, y: p.y, heading: state.me ? state.me.heading : 0, src: 'manual' }; state.pick = null; hide($('pointMenu')); document.body.classList.remove('hasCard'); toast('המיקום עודכן ידנית'); requestDraw(); };
  $('pmClose').onclick = () => { state.pick = null; hide($('pointMenu')); document.body.classList.remove('hasCard'); requestDraw(); };

  // ---------- ניווט ----------
  $('goBtn').onclick = startNav;
  function startNav() {
    if (!state.route) return;
    const recents = store.get('recents', []).filter((r) => r.title !== state.dest.title);
    recents.unshift({ title: state.dest.title, lon: toLon(state.dest.x), lat: toLat(state.dest.y) }); store.set('recents', recents.slice(0, 8));
    state.nav = { along: 0, idx: 0, off: 0, spoken: new Set(), next: null, rerouting: false };
    state.follow = true;
    hide($('destCard')); hide($('searchBar')); hideResults(); hide($('toast'));
    show($('navBanner')); show($('navBottom'));
    document.body.classList.remove('hasCard'); document.body.classList.add('navigating');
    if (opts.sim || !state.gpsOk) startSim();
    updateNav(); speak(state.route.maneuvers[0] ? 'מתחילים. ' + state.route.maneuvers[0].text : 'מתחילים');
  }
  $('stopBtn').onclick = stopNav;
  function stopNav() {
    stopSim(); state.nav = null; clearDest();
    hide($('navBanner')); hide($('navBottom')); show($('searchBar'));
    document.body.classList.remove('navigating'); cam.rot = 0; camYFrac = 0.5; requestDraw();
  }
  $('muteBtn').onclick = () => { muted = !muted; $('muteBtn').textContent = muted ? 'השמע' : 'השתק'; if (muted && 'speechSynthesis' in window) speechSynthesis.cancel(); };

  function onPosition(p) {
    // p: {x, y, heading, speed, src}
    state.me = p;
    if (state.nav && state.route) trackRoute();
    if (state.nav && state.follow) followCam();
    requestDraw();
  }
  function trackRoute() {
    const r = state.route, nav = state.nav, me = state.me;
    let best = null;
    const i0 = Math.max(0, nav.idx - 3);
    for (let i = i0; i < r.pts.length - 1; i++) {
      if (r.cum[i] - nav.along > 600 && best) break;
      const a = r.pts[i], b = r.pts[i + 1];
      const p = projSeg(me.x, me.y, a.x, a.y, b.x, b.y);
      if (!best || p.d < best.d - 0.01) best = { i, d: p.d, along: r.cum[i] + p.t * (r.cum[i + 1] - r.cum[i]) };
    }
    if (!best) return;
    if (best.d > 45 && me.src !== 'sim') {
      nav.off++;
      if (nav.off >= 3 && !nav.rerouting) reroute();
      return;
    }
    nav.off = 0; nav.idx = best.i; nav.along = Math.max(nav.along, best.along);
    updateNav();
  }
  function reroute() {
    const nav = state.nav; nav.rerouting = true;
    const r = computeRoute(state.me, state.route.dest, state.me.heading);
    nav.rerouting = false;
    if (!r) { toast('לא נמצא מסלול חלופי'); return; }
    state.route = r; nav.along = 0; nav.idx = 0; nav.off = 0; nav.spoken = new Set();
    toast('מחשב מסלול מחדש'); speak('מחשב מסלול מחדש');
    updateNav();
  }
  const ICONS = {
    straight: '<path d="M50 88V14M28 36l22-22 22 22"/>',
    right: '<path d="M30 88V50q0-14 14-14h40M64 16l20 20-20 20"/>',
    'slight-right': '<path d="M38 88V58l34-34M48 22h26v26"/>',
    left: '<path d="M70 88V50q0-14-14-14H16M36 16L16 36l20 20"/>',
    'slight-left': '<path d="M62 88V58L28 24M52 22H26v26"/>',
    uturn: '<path d="M64 88V40a18 18 0 0 0-36 0v34M14 60l14 16 14-16"/>',
    roundabout: '<circle cx="50" cy="46" r="18"/><path d="M50 88V64M64 34l18-18M66 16h16v16"/>',
    arrive: '<path d="M50 90s-26-28-26-46a26 26 0 0 1 52 0c0 18-26 46-26 46z"/><circle cx="50" cy="44" r="8"/>',
  };
  function updateNav() {
    const r = state.route, nav = state.nav; if (!r || !nav) return;
    const next = r.maneuvers.find((m) => m.dist > nav.along + 8) || r.maneuvers[r.maneuvers.length - 1];
    nav.next = next;
    const toM = Math.max(0, next.dist - nav.along);
    $('turnIcon').innerHTML = `<svg viewBox="0 0 100 100">${ICONS[next.type] || ICONS.straight}</svg>`;
    $('navDist').textContent = fmtDist(toM);
    $('navInstr').textContent = next.text;
    const remT = Math.max(0, r.time - timeAt(r, nav.along)), remD = Math.max(0, r.length - nav.along);
    $('remTime').textContent = fmtTime(remT); $('remDist').textContent = fmtDist(remD);
    $('etaTime').textContent = hhmm(new Date(Date.now() + remT * 1000));
    // הנחיות קוליות
    const v = state.me && state.me.speed != null ? state.me.speed : 13;
    const far = v > 19 ? 1000 : 400;
    const key = (k) => next.dist.toFixed(0) + k;
    if (next.type === 'arrive') {
      if (toM < 30 && !nav.spoken.has(key('a'))) { nav.spoken.add(key('a')); speak('הגעת ליעד'); toast('הגעת ליעד', 4000); setTimeout(() => { if (state.nav) stopNav(); }, 4000); }
      else if (toM < far && toM > far * 0.6 && !nav.spoken.has(key('f'))) { nav.spoken.add(key('f')); speak('בעוד ' + sayDist(toM) + ', היעד יהיה לפניך'); }
      return;
    }
    if (toM <= Math.max(30, v * 3) && !nav.spoken.has(key('n'))) { nav.spoken.add(key('n')); nav.spoken.add(key('m')); nav.spoken.add(key('f')); speak('עכשיו, ' + next.text); }
    else if (toM <= 160 && toM > 60 && !nav.spoken.has(key('m'))) { nav.spoken.add(key('m')); nav.spoken.add(key('f')); speak('בעוד ' + sayDist(toM) + ', ' + next.text); }
    else if (toM <= far && toM > far * 0.6 && !nav.spoken.has(key('f'))) { nav.spoken.add(key('f')); speak('בעוד ' + sayDist(toM) + ', ' + next.text); }
  }
  function timeAt(r, s) {
    const p = pointAt(r, s), i = p.i, seg = r.cum[i + 1] - r.cum[i] || 1;
    return r.cumT[i] + (r.cumT[i + 1] - r.cumT[i]) * (s - r.cum[i]) / seg;
  }
  function followCam() {
    const me = state.me;
    cam.x = me.x; cam.y = me.y;
    cam.rot = (me.heading || 0) * Math.PI / 180;
    camYFrac = 0.7;
    const v = me.speed || 10;
    const target = v > 22 ? 0.35 : v > 14 ? 0.6 : 0.9;
    cam.scale += (target - cam.scale) * 0.08;
  }
  $('centerBtn').onclick = () => {
    if (state.nav) { state.follow = true; followCam(); }
    else if (state.me) { cam.x = state.me.x; cam.y = state.me.y; cam.rot = 0; cam.scale = Math.max(cam.scale, 0.8); }
    else toast('אין עדיין מיקום');
    requestDraw();
  };
  $('zoomIn').onclick = () => zoomAt(1.5);
  $('zoomOut').onclick = () => zoomAt(1 / 1.5);

  // ---------- נסיעת הדגמה ----------
  function startSim() {
    stopSim();
    state.sim = { s: 0, last: performance.now() };
    if (!opts.sim) toast('אין קליטת GPS – מופעלת נסיעת הדגמה');
    const tick = () => {
      if (!state.sim || !state.route) return;
      const now = performance.now(), dt = Math.min(0.25, (now - state.sim.last) / 1000); state.sim.last = now;
      const r = state.route;
      const p = pointAt(r, state.sim.s);
      const w = WAYS[r.pts[p.i].way];
      const v = w.speed / 3.6 * 0.85;
      state.sim.s = Math.min(r.length, state.sim.s + v * dt * opts.simSpeed);
      const q = pointAt(r, state.sim.s);
      const prevH = state.me && state.me.heading != null ? state.me.heading : q.hd;
      let dh = ((q.hd - prevH) % 360 + 540) % 360 - 180;
      onPosition({ x: q.x, y: q.y, heading: prevH + dh * Math.min(1, dt * 6), speed: v, src: 'sim' });
      state.sim.raf = requestAnimationFrame(tick);
    };
    state.sim.raf = requestAnimationFrame(tick);
  }
  function stopSim() { if (state.sim) cancelAnimationFrame(state.sim.raf); state.sim = null; }
  // כשמחשבים מסלול מחדש בהדגמה – ממשיכים מתחילת המסלול החדש
  const _reroute = reroute;

  // ---------- GPS ----------
  let lastFix = null;
  function startGps() {
    if (!('geolocation' in navigator)) { setGps('אין GPS במכשיר', 'warn'); return; }
    try {
      navigator.geolocation.watchPosition((pos) => {
        const c = pos.coords; const x = toX(c.longitude), y = toY(c.latitude);
        state.gpsOk = true; setGps('GPS פעיל' + (c.accuracy ? ' (±' + Math.round(c.accuracy) + ' מ\')' : ''), 'ok');
        if (state.sim) return;
        let heading = c.heading, speed = c.speed;
        if (lastFix) {
          const d = Math.hypot(x - lastFix.x, y - lastFix.y);
          if ((heading == null || isNaN(heading)) && d > 3) heading = bearing(lastFix.x, lastFix.y, x, y);
          if (speed == null) speed = d / Math.max(0.5, (pos.timestamp - lastFix.t) / 1000);
        }
        if (heading == null || isNaN(heading)) heading = state.me ? state.me.heading : 0;
        lastFix = { x, y, t: pos.timestamp };
        const first = !state.gpsCentered && !state.nav && !state.route;
        onPosition({ x, y, heading, speed, src: 'gps' });
        if (first) { state.gpsCentered = true; cam.x = x; cam.y = y; cam.rot = 0; cam.scale = Math.max(cam.scale, 0.6); requestDraw(); }
        if (speed != null) { $('speedChip').textContent = Math.round(speed * 3.6) + ' קמ"ש'; show($('speedChip')); }
        updateSun();
      }, () => { state.gpsOk = false; setGps('אין קליטת GPS', 'warn'); }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    } catch (e) { setGps('אין GPS במכשיר', 'warn'); }
  }
  function setGps(text, cls) { const c = $('gpsChip'); c.textContent = text; c.className = 'chip ' + (cls || ''); }

  // ---------- תפריט ----------
  $('menuBtn').onclick = () => { renderFavs(); show($('menu')); };
  $('closeMenu').onclick = () => hide($('menu'));
  const bind = (id, key, after) => { const el = $(id); if (el.type === 'checkbox') el.checked = !!opts[key]; else el.value = String(opts[key]); el.onchange = () => { opts[key] = el.type === 'checkbox' ? el.checked : Number(el.value); saveOpts(); after && after(); }; };
  if (opts.night == null) { const h = new Date().getHours(); opts.night = h < 6 || h >= 18; }
  bind('optVoice', 'voice'); bind('optNight', 'night', applyNight); bind('optAvoidHw', 'avoidHw'); bind('optSim', 'sim'); bind('optSimSpeed', 'simSpeed');
  function applyNight() { document.body.classList.toggle('night', !!opts.night); requestDraw(); }
  function renderFavs() {
    const el = $('favList'); el.innerHTML = '';
    const favs = store.get('favs', []);
    if (!favs.length) { el.innerHTML = '<div style="color:var(--quiet)">אין עדיין מועדפים. בחרו יעד ולחצו "שמור".</div>'; return; }
    favs.forEach((f, i) => {
      const row = document.createElement('div'); row.className = 'favItem';
      const t = document.createElement('span'); t.textContent = f.title;
      const del = document.createElement('button'); del.textContent = 'מחק';
      del.onclick = (e) => { e.stopPropagation(); const a = store.get('favs', []); a.splice(i, 1); store.set('favs', a); renderFavs(); };
      row.onclick = () => { hide($('menu')); selectDest({ x: toX(f.lon), y: toY(f.lat), title: f.title, sub: 'מועדף' }); };
      row.append(t, del); el.appendChild(row);
    });
  }
  $('about').innerHTML = '';
  (function about() {
    const m = META, el = $('about');
    const lines = [
      'דרך צלחה – ניווט לרכב ללא אינטרנט (אב-טיפוס).',
      'האפליקציה פועלת כולה במכשיר: אין בה גלישה, פרסומות או איסוף מידע, והיא לא יוצרת שום חיבור לרשת.',
      `חבילת מפה: ${m.name}${m.demo ? ' (מפת הדגמה דמיונית)' : ''}, עודכנה ${m.built}.`,
      `${WAYS.length.toLocaleString('he-IL')} קטעי כביש, ${PLACES.length.toLocaleString('he-IL')} מקומות.`,
      'נתוני מפה: ' + m.attribution,
    ];
    for (const l of lines) { const p = document.createElement('div'); p.textContent = l; el.appendChild(p); }
  })();

  // ---------- הפעלה ----------
  applyNight(); resize(); startGps(); updateSun();
  if (loadingEl) loadingEl.remove();
  setInterval(updateSun, 60e3);
  if (META.demo) {
    // בהדגמה: מיקום התחלתי בפינת העיר
    const s = PLACES.find((p) => p.type === 'fuel') || { x: 0, y: 0 };
    state.me = { x: s.x, y: s.y, heading: 90, speed: 0, src: 'manual' };
    setTimeout(() => toast('מפת הדגמה: חפשו למשל "המלכים 13" או "בית כנסת", ואז "יאללה, נוסעים"', 6000), 600);
  }
  // חשיפה לבדיקות אוטומטיות
  window.KN = { search, computeRoute, state, toX, toY, WAYS, NAMES, selectDest, startNav };
})();
