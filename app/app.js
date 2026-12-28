/* דרך צלחה – ניווט לרכב ללא אינטרנט (אב-טיפוס)
 * כל החישוב נעשה במכשיר: ציור מפה, חיפוש, חישוב מסלול (A*), הנחיות בעברית.
 * האפליקציה קוראת רק את קובץ המפה שבתוכה, ולא פונה לרשת בשום שלב.
 */
'use strict';
// מכשירים ישנים (רכיב תצוגה מלפני 2022) – אין roundRect, ובלעדיו ציור המפה נעצר
if (window.CanvasRenderingContext2D && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    r = Math.min(+r || 0, w / 2, h / 2);
    this.moveTo(x + r, y); this.arcTo(x + w, y, x + w, y + h, r); this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r); this.arcTo(x, y, x + w, y, r); this.closePath();
  };
}
(async function () {
  const $ = (id) => document.getElementById(id);
  const loadingEl = $('loading');
  const loadMsgEl = $('loadMsg'), loadBarEl = $('loadBar');
  const setLoadPct = (f) => { if (loadBarEl) loadBarEl.style.width = Math.min(100, Math.round(f * 100)) + '%'; };
  const setLoading = (t) => { if (loadMsgEl) loadMsgEl.textContent = t; };
  // מסך הפתיחה בצבעי השעה (לפני שהמפה והמיקום ידועים)
  try {
    const th = JSON.parse(localStorage.getItem('kn_opts') || '{}').theme || 'auto', h = new Date().getHours();
    if (th === 'night' || (th === 'auto' && (h < 6 || h >= 18))) document.body.classList.add('night');
  } catch (e) { /* ממשיכים בבהיר */ }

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
      const man = await fetch('data/map.parts.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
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
        setLoadPct(got / man.bytes);
      }
      const u8 = new Uint8Array(got); let o = 0; for (const p of parts) { u8.set(p, o); o += p.length; }
      return u8.buffer;
    }
    const total = Number(res.headers.get('Content-Length')) || 0;
    if (!res.body || !res.body.getReader) return res.arrayBuffer();
    const reader = res.body.getReader();
    if (total) {
      // הגודל ידוע: כותבים ישר למקום אחד, בלי עותק נוסף של כל המפה (חוסך ~50 מגה בזמן הטעינה)
      const u8 = new Uint8Array(total); let got = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        if (got + value.length > total) { const n = new Uint8Array(Math.max(got + value.length, total * 1.1 | 0)); n.set(u8.subarray(0, got)); return finishGrow(n, got, value, reader); }
        u8.set(value, got); got += value.length; setLoadPct(got / total);
      }
      return got === total ? u8.buffer : u8.slice(0, got).buffer;
    }
    const parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      parts.push(value); got += value.length;
      if (total) setLoadPct(got / total);
    }
    const u8 = new Uint8Array(got); let o = 0; for (const p of parts) { u8.set(p, o); o += p.length; }
    return u8.buffer;
  }
  async function finishGrow(u8, got, first, reader) { // Content-Length שגוי – ממשיכים בזהירות
    const parts = [first]; let extra = first.length;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); extra += value.length; }
    const out = new Uint8Array(got + extra); out.set(u8.subarray(0, got)); let o = got; for (const p of parts) { out.set(p, o); o += p.length; }
    return out.buffer;
  }
  function parseMap(buf) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== 'KNM2') throw new Error('format');
    const hl = dv.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
    const T = { Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array };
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
  setLoadPct(1);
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
  // חיסכון בזיכרון: המטרים נכתבים במקום המעלות, באותו זיכרון (4 בתים לכל ערך) – אחרי זה לא צריך את המעלות
  const X = new Float32Array(S.gLon.buffer, S.gLon.byteOffset, G), Y = new Float32Array(S.gLat.buffer, S.gLat.byteOffset, G);
  for (let g = 0; g < G; g++) { const lo = S.gLon[g], la = S.gLat[g]; X[g] = toX(lo / 1e6); Y[g] = toY(la / 1e6); }
  S.gLon = null; S.gLat = null;

  const isLink = (c) => /_link$/.test(CLASSES[c]);
  const isMotorway = (c) => CLASSES[c] === 'motorway' || CLASSES[c] === 'motorway_link';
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
    WAYS[i] = { cls: S.wayCls[i], name: S.wayName[i], oneway: S.wayOneway[i], speed: S.waySpeed[i], rb: S.wayRb[i], city: S.wayCity[i], flags: S.wayFlags ? S.wayFlags[i] : 0, max: S.wayMax ? S.wayMax[i] : 0, dest: S.wayDest ? S.wayDest[i] : 0, lanes: S.wayLanes ? S.wayLanes[i] : 0, g0, g1, x0: Math.floor(x0), y0: Math.floor(y0), x1: Math.ceil(x1), y1: Math.ceil(y1), rank: 0, width: 0, fill: null, casing: null }; // מספרים שלמים, וכל השדות מראש – חוסך זיכרון
    if (S.waySpeed[i] > maxSpeed) maxSpeed = S.waySpeed[i];
  }

  // ---------- גרף כבישים (CSR) ----------
  let NN = 0; for (let g = 0; g < G; g++) if (S.gNode[g] >= NN) NN = S.gNode[g] + 1;
  const nodeX = new Float32Array(NN), nodeY = new Float32Array(NN);
  const deg = new Uint32Array(NN + 1);
  for (let i = 0; i < NW; i++) {
    const w = WAYS[i]; let last = w.g0;
    for (let g = w.g0; g < w.g1; g++) {
      const n = S.gNode[g];
      if (n >= 0) { nodeX[n] = X[g]; nodeY[n] = Y[g]; }
      if (g > w.g0 && n >= 0) {
        const a = S.gNode[last], b = n;
        if (w.oneway !== -1) deg[a]++;
        if (w.oneway !== 1) deg[b]++;
        last = g;
      }
    }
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

  // כיוון היציאה מתחילת כל קטע וכיוון ההגעה לסופו – כדי לזהות סיבוב לאחור (פרסה) בצומת
  // כיוון היציאה/ההגעה לכל קטע – מחושב רק כשצריך (לא כולם בפתיחת האפליקציה)
  const eB0 = new Int16Array(NE).fill(999), eB1 = new Int16Array(NE).fill(999);
  const brg = (g1, g2) => Math.round(Math.atan2(X[g2] - X[g1], Y[g2] - Y[g1]) * 180 / Math.PI);
  const b0 = (e) => { if (eB0[e] === 999) { const a = eGs[e], st = eGe[e] > a ? 1 : -1; eB0[e] = brg(a, a + st); } return eB0[e]; };
  const b1 = (e) => { if (eB1[e] === 999) { const b = eGe[e], st = b > eGs[e] ? 1 : -1; eB1[e] = brg(b - st, b); } return eB1[e]; };
  // תוספת זמן לפי חדות הפנייה: כמעט-פרסה (גם דרך שני מסלולים של כביש מפוצל) יקרה מאוד
  let turnHeading = null; // כיוון הנסיעה בזמן חישוב (רק כשנוסעים)
  const bd = (x, y) => Math.abs(((x - y) % 360 + 540) % 360 - 180);
  const turnCost = (pe, e) => {
    if (pe < 0) return pe === -2 && turnHeading != null && bd(b0(e), turnHeading) > 150 ? 120 : 0;
    const d = bd(b0(e), b1(pe));
    if (d > 150) return 120;
    // שתי פניות צמודות לאותו צד שהופכות כיוון (חציית אי תנועה / כביש מפוצל) = פרסה
    if (eLen[pe] < 60 && d > 45) {
      const src = S.gNode[eGs[pe]], ppe = src >= 0 ? pget(src) : -1;
      if (ppe >= 0 && bd(b0(e), b1(ppe)) > 150) return 120;
      if (ppe === -2 && turnHeading != null && bd(b0(e), turnHeading) > 150) return 120; // מיד אחרי נקודת ההתחלה

    }
    return d > 120 ? 15 : 0;
  };
  // כביש מתפתל איטי יותר: יחס בין אורך הקטע לקו האווירי שבין קצותיו
  const eSlow = new Float32Array(NE);
  for (let n = 0; n < NN; n++) for (let e = eOff[n]; e < eOff[n + 1]; e++) {
    const straight = Math.hypot(nodeX[eTo[e]] - nodeX[n], nodeY[eTo[e]] - nodeY[n]);
    const ratio = straight > 30 ? eLen[e] / straight : 1;
    eSlow[e] = 1 + Math.min(0.5, Math.max(0, ratio - 1.1) * 0.8);
  }
  // כל צומת (יותר משתי יציאות) מוסיף כמה שניות – מעדיף כבישים ראשיים על פני חציית שכונות
  const junctionCost = (u) => (eOff[u + 1] - eOff[u] > 2 ? 2.5 : 0);

  // ---------- אינדקס מרחבי של קטעי כביש (מערכים רציפים: טעינה מהירה וחסכונית) ----------
  const CELL = 200;
  const cellKey = (cx, cy) => (cx + 100000) * 200000 + (cy + 100000);
  // תאים במערך רציף לפי מיקום (בלי Map) – בנייה מהירה בהרבה בטלפונים חלשים
  const GCX0 = Math.floor(toX(minLon) / CELL), GCY0 = Math.floor(toY(minLat) / CELL);
  const GW = Math.floor(toX(maxLon) / CELL) - GCX0 + 1, GH = Math.floor(toY(maxLat) / CELL) - GCY0 + 1;
  const NC = GW * GH;
  const cellOff = new Uint32Array(NC + 1);
  let cellSeg = null, cellFill = null;
  // שני מעברים: ספירה, ואז מילוי. לכל קטע – כל התאים שהמלבן שלו נוגע בהם
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < NW; i++) {
      const w = WAYS[i];
      for (let g = w.g0; g < w.g1 - 1; g++) {
        const ax = X[g], bx = X[g + 1], ay = Y[g], by = Y[g + 1];
        const cx0 = Math.floor((ax < bx ? ax : bx) / CELL) - GCX0, cx1 = Math.floor((ax < bx ? bx : ax) / CELL) - GCX0;
        const cy0 = Math.floor((ay < by ? ay : by) / CELL) - GCY0, cy1 = Math.floor((ay < by ? by : ay) / CELL) - GCY0;
        for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
          const c = cx * GH + cy;
          if (pass) cellSeg[cellFill[c]++] = g; else cellOff[c + 1]++;
        }
      }
    }
    if (!pass) { for (let c = 0; c < NC; c++) cellOff[c + 1] += cellOff[c]; cellSeg = new Int32Array(cellOff[NC]); cellFill = cellOff.slice(0, NC); }
  }
  cellFill = null;
  const gridCell = (cx, cy) => {
    cx -= GCX0; cy -= GCY0;
    if (cx < 0 || cy < 0 || cx >= GW || cy >= GH) return null;
    const c = cx * GH + cy; return cellOff[c + 1] > cellOff[c] ? cellSeg.subarray(cellOff[c], cellOff[c + 1]) : null;
  };
  function projSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qy = ay + t * dy;
    return { t, x: qx, y: qy, d: Math.hypot(px - qx, py - qy) };
  }
  // heading (אופציונלי): בכביש עם שני מסלולים נפרדים, או בצומת – מעדיפים את הקטע שנוסעים בו בכיוון הנכון
  function nearestSegment(px, py, maxR = 400, filter, heading) {
    let best = null;
    const cx = Math.floor(px / CELL), cy = Math.floor(py / CELL), R = Math.ceil(maxR / CELL);
    for (let r = 0; r <= R; r++) {
      for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
        if (Math.max(Math.abs(i - cx), Math.abs(j - cy)) !== r) continue;
        const arr = gridCell(i, j); if (!arr) continue;
        for (const g of arr) {
          const wi = wayOfG[g];
          if (filter && !filter(WAYS[wi])) continue;
          const p = projSeg(px, py, X[g], Y[g], X[g + 1], Y[g + 1]);
          let score = p.d;
          if (heading != null) {
            const w = WAYS[wi], sb = Math.atan2(X[g + 1] - X[g], Y[g + 1] - Y[g]) * 180 / Math.PI;
            const df = (b) => Math.abs(((heading - b) % 360 + 540) % 360 - 180);
            const dir = w.oneway === 1 ? df(sb) : w.oneway === -1 ? df(sb + 180) : Math.min(df(sb), df(sb + 180));
            if (dir > 60) score += 35; // נוסעים בכיוון אחר – כנראה הקטע הזה לא שלנו
          }
          if (!best || score < best.score) best = { way: wi, g, t: p.t, x: p.x, y: p.y, d: p.d, score };
        }
      }
      if (best && best.score < r * CELL) break;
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
  const MAXV = maxSpeed / 3.6 * 0.97; // המהירות המציאותית הגבוהה ביותר
  // מהירות נסיעה מציאותית: לא מהירות החוק, אלא הממוצע בפועל לפי סוג הכביש (צמתים, רמזורים, תנועה)
  const REAL = { motorway: 0.97, trunk: 0.95, primary: 0.9, secondary: 0.88, tertiary: 0.82, unclassified: 0.75, residential: 0.7, living_street: 0.6, service: 0.6,
    motorway_link: 0.8, trunk_link: 0.8, primary_link: 0.78, secondary_link: 0.76, tertiary_link: 0.74 };
  const REALC = CLASSES.map((c) => REAL[c] || 0.7); // לפי מספר הסוג
  const speedOf = (w) => w.speed / 3.6 * REALC[w.cls];
  function edgeCost(len, w) {
    let c = len / speedOf(w);
    if (w.flags & 2 && !opts.allowBus) return Infinity;        // נת"צ – סגור לרכב פרטי
    if (opts.avoidHw && isMotorway(w.cls)) c *= 2.5;           // בלי כבישים מהירים: רק כבישים מהירים ממש (6, 1, 2...), לא כבישים ראשיים כמו 443
    if (opts.avoidToll && w.flags & 1) c *= 8;                // כביש אגרה
    if (opts.avoidA && w.flags & 4) c *= 200;                  // שטח A, חברון H1, עזה – אסור לכניסה
    if (opts.avoidA && w.flags & 8) c *= 40;                   // שטח B – מסוכן
    if (opts.avoidA && w.flags & 16 && !isFast(w.cls)) c *= 2.5; // ליד כפרים ערביים – עדיף לעקוף (לא כבישים מהירים/ראשיים מגודרים)
    return c;
  }
  const drivable = (w) => !(w.flags & 2) || opts.allowBus;
  // מיקום נקודה על קטע הגרף שלה
  function onPiece(s) {
    // הצמתים שמשני צידי הנקודה, על אותו כביש (מחושב כשצריך, במקום לשמור לכל נקודה במפה)
    const w = WAYS[wayOfG[s.g]];
    let g0 = s.g; while (g0 > w.g0 && S.gNode[g0] < 0) g0--;
    let g1 = s.g + 1; while (g1 < w.g1 - 1 && S.gNode[g1] < 0) g1++;
    const at = vCum[s.g] + s.t * (vCum[s.g + 1] - vCum[s.g]) - vCum[g0];
    return { A: S.gNode[g0], B: S.gNode[g1], g0, g1, at, len: vCum[g1] - vCum[g0] };
  }
  const gPt = (g) => ({ x: X[g], y: Y[g], node: S.gNode[g], way: wayOfG[g] });
  // מערכי עבודה משותפים לכל החישובים – בלי להקצות מחדש מגה-בייטים בכל חישוב
  const SG = new Float64Array(NN), SP = new Int32Array(NN), SS = new Uint32Array(NN);
  let sgen = 0;
  const gget = (n) => (SS[n] === sgen ? SG[n] : Infinity);
  const pget = (n) => (SS[n] === sgen ? SP[n] : -1);
  const gset = (n, c, e) => { SS[n] = sgen; SG[n] = c; SP[n] = e; };
  function computeRoute(from, to, heading, avoid) {
    turnHeading = (from.speed || 0) > 2 && heading != null ? heading : null;
    const s = from.snap || nearestSegment(from.x, from.y, 600, drivable, (from.speed || 0) > 2 ? heading : null);
    // עומדים (אין כיוון נסיעה) ליד כביש עם שני מסלולים נפרדים: לא יודעים באיזה מהם אנחנו.
    // מחשבים מכל אחד מהם ובוחרים את המהיר – אחרת יוצא "סיבוב" כדי להסתובב
    if (!from.snap && s && !((from.speed || 0) > 2)) {
      const sw0 = WAYS[s.way];
      const other = sw0.oneway && sw0.name >= 0 ? nearestSegment(from.x, from.y, 60, (w) => w !== sw0 && w.oneway && w.name === sw0.name && drivable(w)) : null;
      if (other && other.d < s.d + 25) {
        const r1 = computeRoute({ ...from, snap: s }, to, heading, avoid), r2 = computeRoute({ ...from, snap: other }, to, heading, avoid);
        return !r1 ? r2 : !r2 ? r1 : r2.time < r1.time ? r2 : r1;
      }
    }
    const d = nearestSegment(to.x, to.y, 600, (w) => drivable(w) && !isFast(w.cls));
    if (!s || !d) return null;
    const sp = onPiece(s), dp = onPiece(d);
    const sw = WAYS[s.way], dw = WAYS[d.way];
    sgen++;
    const heap = new Heap();
    const tx = d.x, ty = d.y;
    const h = (n) => Math.hypot(nodeX[n] - tx, nodeY[n] - ty) / MAXV;
    let pen = [0, 0];
    if (heading != null) {
      const segB = Math.atan2(X[s.g + 1] - X[s.g], Y[s.g + 1] - Y[s.g]) * 180 / Math.PI;
      const diff = Math.abs(((heading - segB) % 360 + 540) % 360 - 180);
      const ut = (from.speed || 0) > 2 ? 900 : 60; // בנסיעה: אסור להתחיל בפרסה באמצע הרחוב
      pen = diff < 90 ? [0, ut] : [ut, 0];
    }
    const seedFrom = new Map(); // צומת -> 'B' (קדימה) או 'A' (אחורה)
    const seed = (n, cost, dir) => { if (cost < gget(n)) { gset(n, cost, -2); seedFrom.set(n, dir); heap.push(cost + h(n), n); } };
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
      const gu = gget(u);
      if (f - h(u) > gu + 1e-6) continue;
      const tg = targets.get(u);
      if (tg) { const c = gu + tg.c; if (c < best) { best = c; bestNode = u; direct = false; } }
      const pe = pget(u), deg = eOff[u + 1] - eOff[u];
      for (let e = eOff[u]; e < eOff[u + 1]; e++) {
        if (pe >= 0 && deg > 1 && edgeKey(e) === edgeKey(pe)) continue; // בלי פרסה בצומת: לא חוזרים באותו קטע
        let ec = edgeCost(eLen[e], WAYS[eWay[e]]) * eSlow[e] + junctionCost(u) + turnCost(pe, e);
        if (avoid) { const k = avoid.get(Math.min(eGs[e], eGe[e])); if (k) ec *= k; } // מסלול חלופי: מעדיפים כבישים אחרים
        const v = eTo[e], c = gu + ec;
        if (c < gget(v)) { gset(v, c, e); heap.push(c + h(v), v); }
      }
    }
    if (best === Infinity) return null;
    const usedEdges = [];
    const pts = [{ x: s.x, y: s.y, node: -1, way: s.way }];
    const pushG = (g) => pts.push(gPt(g));
    if (direct) {
      if (dp.at >= sp.at) for (let g = s.g + 1; g <= d.g; g++) pushG(g);
      else for (let g = s.g; g > d.g; g--) pushG(g);
    } else {
      const edges = [];
      let n = bestNode;
      while (pget(n) >= 0) { const e = pget(n); edges.push(e); n = eGs[e] >= 0 ? S.gNode[eGs[e]] : -1; }
      edges.reverse(); usedEdges.push(...edges);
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
    const route = buildRoute(pts, to);
    route.edges = usedEdges;
    return route;
  }

  // ---------- מסלולים חלופיים ----------
  const edgeKey = (e) => Math.min(eGs[e], eGe[e]);
  function routeEdgeLen(r) { let l = 0; for (const e of r.edges) l += eLen[e]; return l; }
  // מסלולים חלופיים: בכל ניסיון "מייקרים" את הכבישים שכבר הופיעו, כך שהחיפוש מוצא דרכים אחרות.
  // also = כבישים נוספים להימנע מהם (למשל המסלול הנוכחי באמצע נסיעה)
  const viaText = (v) => (/^דרך /.test(v) ? 'ב' : 'דרך ') + v; // "דרך כביש 6", "בדרך אריאל שרון"
  function alternatives(from, to, heading, first, also) {
    const out = [first], avoid = new Map();
    const addAvoid = (edges) => { for (const e of edges) { const k = edgeKey(e); avoid.set(k, Math.min(4, (avoid.get(k) || 1) + 0.7)); } };
    addAvoid(first.edges); if (also) addAvoid(also);
    for (let k = 0; k < 5 && out.length < 3; k++) {
      const r = computeRoute(from, to, heading, avoid); if (!r) break;
      addAvoid(r.edges); // גם מסלול שנדחה – כדי שהניסיון הבא יחפש דרך אחרת
      if (r.time > first.time * 1.5 + 120) continue;
      const tot = routeEdgeLen(r) || 1;
      const same = out.some((o) => { const ks = new Set(o.edges.map(edgeKey)); let sh = 0; for (const e of r.edges) if (ks.has(edgeKey(e))) sh += eLen[e]; return sh / tot > 0.75; });
      if (!same) out.push(r);
    }
    // תיאור כל מסלול לפי הכבישים הראשיים שלו ("דרך כביש 444 ודרך הלווים") – כבישים ראשיים שווים יותר מרחובות
    const W = { motorway: 4, trunk: 4, primary: 3, secondary: 2.5, tertiary: 1.5, motorway_link: 0.5, trunk_link: 0.5, primary_link: 0.5 };
    const byName = out.map((r) => { const m = new Map(); for (let i = 0; i < r.pts.length - 1; i++) { const w = WAYS[r.pts[i].way], n = w.name >= 0 ? NAMES[w.name] : null; if (n) { const e = m.get(n) || { l: 0, wl: 0 }; const l = r.cum[i + 1] - r.cum[i]; e.l += l; e.wl += l * (W[CLASSES[w.cls]] || 0.3); m.set(n, e); } } return m; });
    out.forEach((r, i) => {
      let bestN = null, bestW = 0;
      const ranked = [...byName[i]].sort((x, y) => y[1].wl - x[1].wl);
      for (const [n, e] of ranked) {
        const elsewhere = byName.some((m, j) => j !== i && ((m.get(n) || {}).l || 0) > e.l * 0.5);
        if (!elsewhere && e.wl > bestW && e.wl >= 2000) { bestW = e.wl; bestN = n; }
      }
      // הכביש המבדיל (אם יש), ואחריו הכביש הראשי הבא בחשיבותו
      const first = bestN != null ? bestN : ranked.length ? ranked[0][0] : null;
      const nxt = ranked.find(([n, e]) => n !== first && e.wl >= 4000);
      const second = nxt ? nxt[0] : null;
      r.via = first != null ? first + (second != null ? ' ו' + second : '') : null;
    });
    return out;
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
      cumT.push(cumT[i - 1] + len / speedOf(WAYS[Math.max(0, P[i - 1].way)]) * 1.03); // מהירות מציאותית כבר כוללת צמתים
    }
    const r = { pts: P, cum, cumT, length: cum[cum.length - 1], time: cumT[cumT.length - 1], dest };
    r.maneuvers = buildManeuvers(r);
    r.alerts = alertsAlong(r);
    let toll = 0, areaA = 0, areaB = 0, nearV = 0;
    for (let i = 0; i < P.length - 1; i++) { const f = WAYS[P[i].way].flags, l = cum[i + 1] - cum[i]; if (f & 1) toll += l; if (f & 4) areaA += l; if (f & 8) areaB += l; if (f & 16) nearV += l; }
    r.toll = toll; r.areaA = areaA; r.areaB = areaB; r.nearV = nearV;
    // היעד עצמו באזור מסוכן?
    { const f = WAYS[P[Math.max(0, P.length - 2)].way].flags; r.destDanger = f & 4 ? 'A' : f & 8 ? 'B' : null; }
    return r;
  }

  // ---------- התראות לאורך המסלול: מצלמות, מפגשי רכבת, פסי האטה ----------
  const KN_ = S.kType ? S.kType.length : 0;
  const AX = new Float32Array(KN_), AY = new Float32Array(KN_);
  for (let i = 0; i < KN_; i++) { AX[i] = toX(S.kLon[i] / 1e6); AY[i] = toY(S.kLat[i] / 1e6); }
  const ALERT = { 1: { name: 'מצלמת מהירות', far: 600, say: true, clip: 34 }, 2: { name: 'מפגש מסילת רכבת', far: 400, say: true, clip: 35 }, 3: { name: 'פס האטה', far: 120, say: false }, 4: { name: 'מצלמת רמזור', far: 400, say: true, clip: 38 } };
  const KDIR = S.kDir || null; // כיוון הנסיעה שהמצלמה מצלמת (מעלות, -1 = לא ידוע)
  function alertsAlong(r) {
    if (!KN_) return [];
    const RC = 60, rg = new Map();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      x0 = Math.min(x0, a.x, b.x); x1 = Math.max(x1, a.x, b.x); y0 = Math.min(y0, a.y, b.y); y1 = Math.max(y1, a.y, b.y);
      for (let cx = Math.floor(Math.min(a.x, b.x) / RC); cx <= Math.floor(Math.max(a.x, b.x) / RC); cx++)
        for (let cy = Math.floor(Math.min(a.y, b.y) / RC); cy <= Math.floor(Math.max(a.y, b.y) / RC); cy++) {
          const key = cellKey(cx, cy); const arr = rg.get(key); if (arr) arr.push(i); else rg.set(key, [i]);
        }
    }
    const out = [];
    for (let k = 0; k < KN_; k++) {
      const x = AX[k], y = AY[k];
      if (x < x0 - 30 || x > x1 + 30 || y < y0 - 30 || y > y1 + 30) continue;
      let best = null;
      for (let cx = Math.floor(x / RC) - 1; cx <= Math.floor(x / RC) + 1; cx++) for (let cy = Math.floor(y / RC) - 1; cy <= Math.floor(y / RC) + 1; cy++) {
        const arr = rg.get(cellKey(cx, cy)); if (!arr) continue;
        for (const i of arr) {
          const a = r.pts[i], b = r.pts[i + 1], p = projSeg(x, y, a.x, a.y, b.x, b.y);
          if (p.d >= 18 || (best && p.d >= best.d)) continue;
          // מצלמה עם כיוון ידוע: רק כשנוסעים בכיוון שלה (לא מצלמה של הנתיב הנגדי)
          if (KDIR && KDIR[k] >= 0) { const h = Math.atan2(b.x - a.x, b.y - a.y) * 180 / Math.PI; if (Math.abs(((h - KDIR[k] + 540) % 360) - 180) > 60) continue; }
          best = { d: p.d, dist: r.cum[i] + p.t * (r.cum[i + 1] - r.cum[i]) };
        }
      }
      if (best) out.push({ type: S.kType[k], dist: best.dist });
    }
    out.sort((a, b) => a.dist - b.dist);
    return out.filter((a, i) => !i || a.type !== out[i - 1].type || a.dist - out[i - 1].dist > 40);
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
  // הכיוון של קטע כביש כ-25 מ' מהצומת (הנקודה הראשונה לפעמים קרובה מדי)
  function edgeBrg(e, want = 25) {
    const a = eGs[e], b = eGe[e], st = b > a ? 1 : -1; let g = a, len = 0;
    while (g !== b && len < want) { len += Math.hypot(X[g + st] - X[g], Y[g + st] - Y[g]); g += st; }
    return Math.atan2(X[g] - X[a], Y[g] - Y[a]) * 180 / Math.PI;
  }
  // האם בצומת יש עוד דרך אפשרית שממשיכה כמעט ישר (התפצלות), חוץ מזו שלנו ומזו שבאנו ממנה
  // מחזיר את הזוויות (ביחס לכיוון הנסיעה) של הדרכים האחרות שממשיכות כמעט ישר
  function forkOthers(u, bin, outPt, at) {
    const res = [];
    if (u == null || u < 0) return res;
    const outB = bearing(at.x, at.y, outPt.x, outPt.y);
    for (let e = eOff[u]; e < eOff[u + 1]; e++) {
      const w = WAYS[eWay[e]]; if (!drivable(w)) continue;
      if (CLASSES[w.cls] === 'service' && eLen[e] < 80) continue; // כניסה לחניה/חצר – לא נחשבת
      const b = edgeBrg(e);
      if (bd(b, outB) < 15) continue;          // הדרך שלנו
      if (bd(b, bin + 180) < 35) continue;     // הדרך שבאנו ממנה
      if (bd(b, bin) < 50) res.push(((b - bin) % 360 + 540) % 360 - 180); // דרך אחרת שממשיכה כמעט ישר
    }
    return res;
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
    // יעד מהשלט ("לכיוון תל אביב, ירושלים"): היעד הראשון שמופיע על הכביש בכמה מאות המטרים שאחרי הפנייה
    const towardAt = (v) => { for (let i = v; i < pts.length - 1 && cum[i] - cum[v] < 600; i++) { const d = WAYS[pts[i].way].dest; if (d) return NAMES[d]; } return ''; };
    // שם הכביש שאליו מגיעים: רמפה בלי שם – לוקחים את שם הכביש שאחריה (עד 3 ק"מ)
    const roadAfter = (gi) => { for (let k = gi; k < groups.length && cum[groups[k].start] - cum[groups[gi].start] < 3000; k++) { const n = NAMES[groups[k].name]; if (n) return n; if (!isLink(WAYS[groups[k].way].cls)) return ''; } return ''; };
    const withToward = (t, tw) => t + (tw ? ', לכיוון ' + tw : '');
    const out = [];
    const prevGrpStart = (gi) => groups[gi - 1].start;
    for (let gi = 1; gi < groups.length; gi++) {
      const g = groups[gi], v = g.start, s = cum[v];
      // זווית הפנייה: נמדדת גם על 25 מ' וגם על 60 מ' מכל צד. כביש שמתעקל לתוך הצומת
      // נראה ב-25 מ' כמו "קלות", אבל הנהג רואה פנייה רגילה – לוקחים את הזווית הגדולה מבין השתיים
      const angAt = (d) => { const a1 = pointAt(r, s - d), a2 = pointAt(r, s + d);
        return ((bearing(pts[v].x, pts[v].y, a2.x, a2.y) - bearing(a1.x, a1.y, pts[v].x, pts[v].y)) % 360 + 540) % 360 - 180; };
      const pIn = pointAt(r, s - 25);
      const bin = bearing(pIn.x, pIn.y, pts[v].x, pts[v].y);
      const d25 = angAt(25), d60 = angAt(Math.min(60, Math.max(25, s - (groups[gi - 1] ? cum[groups[gi - 1].start] : 0))));
      let delta = Math.sign(d25) === Math.sign(d60) && Math.abs(d60) > Math.abs(d25) ? d60 : d25;
      // גם 100 מ' אחרי הצומת (כביש שמתיישר אחרי עיקול קטן נראה בהתחלה כמו פנייה "קלה")
      { const nxt = groups[gi + 1] ? cum[groups[gi + 1].start] - s : r.length - s, before = s - cum[prevGrpStart(gi)];
        const d100 = angAt(Math.max(25, Math.min(100, nxt - 5, before - 5)));
        if (Math.sign(d100) === Math.sign(delta) && Math.abs(d100) > Math.abs(delta)) delta = d100; }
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
        const tw = towardAt(Math.min(g.end, pts.length - 1));
        // כיוון היציאה ביחס לכיוון הכניסה – כדי שהסמל יראה את היציאה האמיתית
        const ve = Math.min(g.end, pts.length - 1), pX = pointAt(r, cum[ve] + 25);
        const bex = bearing(pts[ve].x, pts[ve].y, pX.x, pX.y);
        const exitAngle = ((bex - bin) % 360 + 540) % 360 - 180;
        const verbR = `בכיכר, צא ביציאה ${ORD[exits - 1] || exits}`;
        out.push({ v, dist: s, type: 'roundabout', exit: exits, angle: exitAngle, street: st, verb: verbR, toward: tw,
          text: withToward(verbR + (st ? ' ' + toStreet(st) : ''), tw) });
        gi++; // היציאה מהכיכר כלולה בהנחיה
        continue;
      }
      const prevG = groups[gi - 1];
      const a = Math.abs(delta);
      let type, verb;
      if (a < 45) {
        // "קלות" רק בהתפצלות: כשיש באותו צומת עוד דרך כמעט ישרה, וצריך לבחור ביניהן.
        // הצד נקבע ביחס לדרך השנייה (ימינה ממנה / שמאלה ממנה). בלי התפצלות – פנייה רגילה, או המשך הכביש
        const others = forkOthers(pts[v].node, bin, pointAt(r, s + 25), pts[v]);
        const near = others.length ? others.reduce((p, c) => (Math.abs(c - delta) < Math.abs(p - delta) ? c : p)) : null;
        if (near != null && !(a < 12 && others.every((c) => Math.abs(c) >= 25))) {
          const right = delta > near;
          type = right ? 'slight-right' : 'slight-left'; verb = right ? 'פנה קלות ימינה' : 'פנה קלות שמאלה';
        } else if (a < 30) { type = 'straight'; verb = 'המשך ישר'; }
        else { type = delta > 0 ? 'right' : 'left'; verb = delta > 0 ? 'פנה ימינה' : 'פנה שמאלה'; }
      }
      else if (a < 140) { type = delta > 0 ? 'right' : 'left'; verb = delta > 0 ? 'פנה ימינה' : 'פנה שמאלה'; }
      else { type = 'uturn'; verb = 'בצע פניית פרסה'; }
      if (type !== 'uturn' && a > 120 && prevG.name === g.name && g.name) { type = 'uturn'; verb = 'בצע פניית פרסה'; } // חזרה לאותו רחוב בכיוון ההפוך
      const inCls = WAYS[prevG.way].cls, outCls = WAYS[g.way].cls;
      if (isLink(outCls) && isFast(inCls) && !isLink(inCls)) { verb = a < 22 ? 'צא' : delta > 0 ? 'צא ימינה' : 'צא שמאלה'; type = a < 22 ? 'slight-right' : type === 'straight' ? (delta > 0 ? 'slight-right' : 'slight-left') : type; } // יציאה מכביש מהיר תמיד מוזכרת
      else if (isFast(outCls) && !isLink(outCls) && isLink(inCls)) { verb = 'השתלב'; type = 'straight'; }
      if (type === 'straight' && !nameStr) continue;
      if (type === 'straight' && verb === 'המשך ישר' && prevG.name === g.name) continue;
      // כביש ראשי שרק מחליף שם בדרך (כביש 443 / דרך הלווים) – לא צריך "המשך ישר"
      if (type === 'straight' && verb === 'המשך ישר' && inCls === outCls && ['motorway', 'trunk', 'primary', 'secondary'].includes(CLASSES[outCls])) continue;
      let road = nameStr || (isLink(outCls) ? roadAfter(gi) : '');
      let tw = towardAt(v);
      // כביש ששמו הוא שם העיר שבה הוא נמצא ("ראש העין") – זה לא רחוב: "פנה ימינה לראש העין"
      const gw = WAYS[g.way];
      if (road && (road === cityName(gw.city) || (['motorway', 'trunk', 'primary', 'motorway_link', 'trunk_link', 'primary_link'].includes(CLASSES[gw.cls]) && CITY_NAMES.has(road)))) {
        out.push({ v, dist: s, type, angle: delta, street: '', from: NAMES[prevG.name] || '', verb, toward: tw || road, text: verb + ' לכיוון ' + road });
        continue;
      }
      out.push({ v, dist: s, type, angle: delta, street: road || '', from: NAMES[prevG.name] || '', verb, toward: tw, text: withToward(verb + (road ? ' ' + toStreet(road) : ''), tw) });
    }
    // פניית פרסה שמורכבת משתי פניות צמודות (שמאלה ושוב שמאלה, למשל במעבר בשטח ההפרדה) – הנחיה אחת "פרסה"
    for (let k = 0; k < out.length - 1; k++) {
      const m1 = out[k], m2 = out[k + 1];
      if (m1.type === 'roundabout' || m2.type === 'roundabout' || m2.dist - m1.dist > 60) continue;
      if (!m2.street || m2.street !== m1.from) continue; // פרסה = חוזרים לאותו כביש שממנו באנו
      const same = (m1.type.endsWith('left') && m2.type.endsWith('left')) || (m1.type.endsWith('right') && m2.type.endsWith('right'));
      if (!same) continue;
      const pIn = pointAt(r, m1.dist - 25), p1 = pointAt(r, m1.dist), p2 = pointAt(r, m2.dist), pOut = pointAt(r, m2.dist + 25);
      const tot = ((bearing(p2.x, p2.y, pOut.x, pOut.y) - bearing(pIn.x, pIn.y, p1.x, p1.y)) % 360 + 540) % 360 - 180;
      if (Math.abs(tot) > 145) {
        const st = m2.street;
        out.splice(k, 2, { v: m1.v, dist: m1.dist, type: 'uturn', angle: 180, street: st, verb: 'בצע פניית פרסה', toward: m2.toward,
          text: 'בצע פניית פרסה' + (st ? ' ' + toStreet(st) : '') });
      }
    }
    out.push({ v: pts.length - 1, dist: r.length, type: 'arrive', text: 'הגעת ליעד' });
    return out;
  }

  // ---------- הגדרות ----------
  const opts = Object.assign({ voice: true, theme: 'auto', avoidHw: false, avoidToll: false, avoidA: true, allowBus: false, voiceSrc: 'auto', sound: 'voice', alerts: true, sim: !!META.demo, simSpeed: 3 }, store.get('opts', {}));
  function saveOpts() { store.set('opts', opts); }

  let isNight = document.body.classList.contains('night');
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
    day: { bg: '#E8EEE4', casing: '#C9D0C6', label: '#2A2F35', halo: '#FFFFFF',
      fill: { motorway: '#F7B84B', trunk: '#FBC65F', primary: '#FFD98A', secondary: '#FFF0B3', tertiary: '#FFFFFF', link: '#FBC65F', other: '#FFFFFF' },
      route: '#2357E8', routeCase: '#163C9E', routeAlt: '#9DB0D6', altCase: '#6F84AE', done: '#9FB6D6' },
    night: { bg: '#121A22', casing: '#0A0F14', label: '#C9D3DC', halo: '#121A22',
      fill: { motorway: '#56657A', trunk: '#4E5D70', primary: '#46546A', secondary: '#3E4B5E', tertiary: '#36424F', link: '#4A586B', other: '#2B3541' },
      route: '#2FE0C4', routeCase: '#0B3B35', routeAlt: '#3F5C66', altCase: '#1C2B31', done: '#2A4A47' },
  };
  const WID = { motorway: 20, trunk: 17, primary: 15, secondary: 13, tertiary: 11, unclassified: 9, residential: 9, living_street: 6, service: 5 };
  const PLACE_COL = { synagogue: '#3949ab', mikveh: '#00838f', institution: '#6d4c41', medical: '#c62828', fuel: '#ef6c00', parking: '#1565c0', place: '#455a64',
    pharmacy: '#2e7d32', bank: '#5d4037', post: '#f9a825', food: '#d84315', mall: '#8e24aa', grocery: '#43a047', shop: '#7b1fa2', hall: '#C2185B', park: '#2E7D32', attraction: '#F57C00', hotel: '#00695c' };
  const PLACE_NAME = { synagogue: 'בית כנסת', mikveh: 'מקווה', institution: 'מוסד', medical: 'רפואה', fuel: 'תחנת דלק', parking: 'חניה', place: 'אזור',
    pharmacy: 'בית מרקחת', bank: 'בנק', post: 'דואר', food: 'אוכל', mall: 'קניון', grocery: 'מכולת', shop: 'חנות', hall: 'אולם', park: 'פארק', attraction: 'מקום בילוי', hotel: 'מלון' };

  // סמלים למקומות על המפה (במקום נקודות צבעוניות)
  const POI_ICON = {
    synagogue: 'M12 3l8 14H4zM12 21L4 7h16z', mikveh: 'M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z',
    institution: 'M3 20h18M5 20V10l7-5 7 5v10M10 20v-5h4v5', medical: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z',
    fuel: 'M5 20V5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v15M4 20h11M7 8h5M14 9l3 2v6a1.5 1.5 0 0 0 3 0V8l-3-3',
    parking: 'M9 18V6h4.5a3.5 3.5 0 0 1 0 7H9', pharmacy: 'M12 5v14M5 12h14',
    bank: 'M3 9l9-5 9 5M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18', post: 'M3 6h18v12H3zM3 6l9 7 9-7',
    food: 'M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M16 3c-2 2-2 6 0 8v10', mall: 'M5 8h14l-1 12H6zM9 8a3 3 0 0 1 6 0',
    hall: 'M4 21V10l8-6 8 6v11M9 21v-6h6v6M4 10h16',
    park: 'M12 3a5 5 0 0 1 4 8h-8a5 5 0 0 1 4-8zM12 11v10M8 21h8',
    attraction: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z',
    grocery: 'M3 4h2l2 11h11l2-8H6M9 20h.01M17 20h.01', hotel: 'M3 19V7M3 15h18v4M21 15v-3a3 3 0 0 0-3-3h-7v6M7 11.5h.01', shop: 'M5 8h14l-1 12H6zM9 8a3 3 0 0 1 6 0',
  };
  const POI_PATH = {}; for (const k in POI_ICON) POI_PATH[k] = new Path2D(POI_ICON[k]);
  const NAV_TYPES = new Set(['fuel', 'parking', 'synagogue']);
  function drawPoi(p, sx, sy) {
    const col = PLACE_COL[p.type] || '#555', R = 15;
    ctx.save();
    ctx.shadowColor = 'rgba(20,40,80,.28)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
    ctx.beginPath(); ctx.roundRect(sx - R, sy - R, 2 * R, 2 * R, 9);
    ctx.fillStyle = isNight ? '#1C2530' : '#fff'; ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke();
    const path = POI_PATH[p.type];
    if (path) {
      ctx.translate(sx - 10.8, sy - 10.8); ctx.scale(0.9, 0.9);
      ctx.lineWidth = 2.3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = col; ctx.stroke(path);
    }
    ctx.restore();
  }
  function roadStyle(cls, st) {
    const n = CLASSES[cls];
    const base = n.replace(/_link$/, '');
    const width = (WID[base] || 8) * (n.endsWith('_link') ? 0.7 : 1);
    const fill = n.endsWith('_link') ? st.fill.link : st.fill[base] || st.fill.other;
    const rank = ['service', 'living_street', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'].indexOf(base);
    return { width, fill, rank: rank < 0 ? 2 : rank };
  }

  // הכנה לציור: דרגה ורוחב לכל כביש, אינדקס מרחבי גס, ומטמון של צורות (Path2D)
  // פונקציית צבע אחת משותפת לכל סוג כביש (ולא פונקציה נפרדת לכל אחד מ-300 אלף הכבישים – חוסך זיכרון)
  // הסגנון מחושב פעם אחת לכל סוג כביש (יש כ-15 סוגים), לא לכל אחד מ-300 אלף הכבישים
  const CLS_STY = CLASSES.map((_, c) => {
    const rs = roadStyle(c, STY.day), f = { day: rs.fill, night: roadStyle(c, STY.night).fill };
    return { rank: rs.rank, width: rs.width, fill: (st) => (st === STY.night ? f.night : f.day) };
  });
  for (const w of WAYS) { const cs = CLS_STY[w.cls]; w.rank = cs.rank; w.width = cs.width; w.fill = cs.fill; }
  // כבישים באזורים מסוכנים צבועים באדום (שטח A) ובכתום-אדום (שטח B)
  const DANGER = { 4: { day: '#EF5350', night: '#9B3434', cday: '#B71C1C', cnight: '#5A1515' }, 8: { day: '#FF8A65', night: '#8E4A30', cday: '#D84315', cnight: '#4E2414' } };
  for (const w of WAYS) {
    const d = w.flags & 4 ? DANGER[4] : w.flags & 8 ? DANGER[8] : null;
    if (d) { w.fill = d.fillFn || (d.fillFn = (st) => (st === STY.night ? d.night : d.day)); w.casing = d.casFn || (d.casFn = (st) => (st === STY.night ? d.cnight : d.cday)); }
  }
  const MAJOR = []; WAYS.forEach((w, i) => { if (w.rank >= 6) MAJOR.push(i); });
  // אינדקס גס לציור (תאים של 2 ק"מ) במערכים רציפים – בלי Map ובלי מערך לכל תא
  const WCELL = 2000;
  const WX0 = Math.floor(toX(minLon) / WCELL), WY0 = Math.floor(toY(minLat) / WCELL);
  const WW = Math.floor(toX(maxLon) / WCELL) - WX0 + 1, WH = Math.floor(toY(maxLat) / WCELL) - WY0 + 1;
  const wOff = new Uint32Array(WW * WH + 1);
  let wList = null, wFill = null;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < NW; i++) {
      const w = WAYS[i];
      const cx0 = Math.floor(w.x0 / WCELL) - WX0, cx1 = Math.floor(w.x1 / WCELL) - WX0, cy0 = Math.floor(w.y0 / WCELL) - WY0, cy1 = Math.floor(w.y1 / WCELL) - WY0;
      for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) { const c = cx * WH + cy; if (pass) wList[wFill[c]++] = i; else wOff[c + 1]++; }
    }
    if (!pass) { for (let c = 0; c < WW * WH; c++) wOff[c + 1] += wOff[c]; wList = new Int32Array(wOff[WW * WH]); wFill = wOff.slice(0, WW * WH); }
  }
  wFill = null;
  const wayCell = (cx, cy) => { cx -= WX0; cy -= WY0; if (cx < 0 || cy < 0 || cx >= WW || cy >= WH) return null; const c = cx * WH + cy; return wOff[c + 1] > wOff[c] ? wList.subarray(wOff[c], wOff[c + 1]) : null; };
  const seen = new Int32Array(WAYS.length); let stamp = 0;
  const pathCache = new Map();
  function wayPath(i) {
    let p = pathCache.get(i);
    if (!p) {
      const w = WAYS[i]; p = new Path2D(); p.moveTo(X[w.g0], Y[w.g0]);
      for (let g = w.g0 + 1; g < w.g1; g++) p.lineTo(X[g], Y[g]);
      if (pathCache.size > 60000) pathCache.clear();
      pathCache.set(i, p);
    }
    return p;
  }

  const PLACES = HDR.places.map((p) => ({ name: p[0], type: p[1], x: toX(p[2] / 1e6), y: toY(p[3] / 1e6), city: p[4], det: p[5] || null }));
  { // מקומות שהוספנו ידנית (places-extra.js)
    const cityIdx = new Map(HDR.cities.map((c, i) => [c[0], i]));
    for (const e of window.EXTRA_PLACES || []) {
      // הרשומה הידנית קובעת: מסירים מקום באותו שם בסביבה (מיקום לא מדויק ממאגר אחר)
      const ex = toX(e.lon), ey = toY(e.lat);
      for (let i = PLACES.length - 1; i >= 0; i--) if (PLACES[i].name === e.name && Math.hypot(PLACES[i].x - ex, PLACES[i].y - ey) < 2000) PLACES.splice(i, 1);
      const det = {}; for (const k of ['sub', 'ad', 'ph', 'oh']) if (e[k]) det[k] = e[k];
      PLACES.push({ name: e.name, type: e.type || 'shop', x: toX(e.lon), y: toY(e.lat), city: cityIdx.has(e.city) ? cityIdx.get(e.city) : -1, det });
    }
  }

  let drawPending = false;
  let lastDraw = 0;
  function requestDraw() {
    if (drawPending) return;
    drawPending = true;
    const minGap = state && state.nav ? 66 : 0; // בזמן נסיעה: עד 15 ציורים בשנייה
    const wait = Math.max(0, lastDraw + minGap - performance.now());
    const go = () => requestAnimationFrame((t) => { lastDraw = performance.now(); draw(); });
    if (wait > 0) setTimeout(go, wait); else go();
  }

  function draw() {
    drawPending = false;
    const st = isNight ? STY.night : STY.day;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = st.bg; ctx.fillRect(0, 0, W, H);
    const rad = Math.hypot(W, H) / cam.scale;
    const vx0 = cam.x - rad, vx1 = cam.x + rad, vy0 = cam.y - rad, vy1 = cam.y + rad;
    const visible = [];
    stamp++;
    const consider = (i) => {
      if (seen[i] === stamp) return; seen[i] = stamp;
      const w = WAYS[i];
      if (w.x1 < vx0 || w.x0 > vx1 || w.y1 < vy0 || w.y0 > vy1) return;
      const rank = w.rank;
      if (rank <= 1 && cam.scale < 0.35) return;
      if (rank <= 3 && cam.scale < 0.08) return;
      if (rank <= 5 && cam.scale < 0.012) return;
      visible.push(i);
    };
    if (cam.scale < 0.08) { for (const i of MAJOR) consider(i); }
    else {
      const c0 = Math.floor(vx0 / WCELL), c1 = Math.floor(vx1 / WCELL), r0 = Math.floor(vy0 / WCELL), r1 = Math.floor(vy1 / WCELL);
      for (let cx = c0; cx <= c1; cx++) for (let cy = r0; cy <= r1; cy++) { const arr = wayCell(cx, cy); if (arr) for (const i of arr) consider(i); }
    }
    visible.sort((a, b) => WAYS[a].rank - WAYS[b].rank);
    // ציור בקואורדינטות עולם עם טרנספורמציה אחת: מהיר בהרבה מחישוב כל נקודה
    const co = Math.cos(cam.rot), si = Math.sin(cam.rot), k = cam.scale;
    const ma = co * k, mc = -si * k, mb = -si * k, md = -co * k;
    const me_ = W / 2 - (cam.x * ma + cam.y * mc), mf = H * camYFrac - (cam.x * mb + cam.y * md);
    ctx.save();
    ctx.setTransform(DPR * ma, DPR * mb, DPR * mc, DPR * md, DPR * me_, DPR * mf);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const pxw = (w) => Math.max(w.rank >= 6 ? 3 : 1.5, w.width * k);
    for (const i of visible) { const w = WAYS[i]; ctx.strokeStyle = w.casing ? w.casing(st) : st.casing; ctx.lineWidth = (pxw(w) + 2) / k; ctx.stroke(wayPath(i)); }
    for (const i of visible) { const w = WAYS[i]; ctx.strokeStyle = w.fill(st); ctx.lineWidth = pxw(w) / k; ctx.stroke(wayPath(i)); }
    ctx.restore();

    // מסלול
    if (state.route) drawRoute(st);

    // מקומות
    if (cam.scale > 0.5) {
      for (const p of PLACES) {
        if (p.type === 'place' || p.x < vx0 || p.x > vx1 || p.y < vy0 || p.y > vy1) continue;
        const [sx, sy] = w2s(p.x, p.y); if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
        if (state.nav && (!NAV_TYPES.has(p.type) || (p.type === 'synagogue' && cam.scale < 1.6))) continue; // בנסיעה: רק מה שנהג צריך
        drawPoi(p, sx, sy);
        if (cam.scale > 1.1) label(p.name, sx, sy + 26, 0, 13, st, true);
      }
    }
    drawStreetLabels(visible, st);
    drawAlertsOnMap(vx0, vx1, vy0, vy1);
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

    // עצירה בדרך: סימן סגול עם המילה "עצירה", והיעד הסופי בסיכה אדומה
    if (state.via && !state.via.arrived && state.nav) {
      const f = state.via.final, [fx, fy] = w2s(f.x, f.y);
      ctx.beginPath(); ctx.arc(fx, fy - 22, 13, 0, 7); ctx.fillStyle = '#d32f2f'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(fx - 9, fy - 14); ctx.lineTo(fx, fy); ctx.lineTo(fx + 9, fy - 14); ctx.fill();
      ctx.beginPath(); ctx.arc(fx, fy - 22, 5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
      const [sx, sy] = w2s(state.via.stop.x, state.via.stop.y);
      ctx.save(); ctx.font = '800 13px ' + getComputedStyle(document.body).fontFamily; ctx.direction = 'rtl'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const txt = 'עצירה', tw = ctx.measureText(txt).width + 34;
      ctx.beginPath(); ctx.roundRect(sx - tw / 2, sy - 50, tw, 30, 15); ctx.fillStyle = '#7B3FE4'; ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(sx - 7, sy - 21); ctx.lineTo(sx, sy - 10); ctx.lineTo(sx + 7, sy - 21); ctx.fillStyle = '#7B3FE4'; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(txt, sx - 7, sy - 35);
      ctx.fillRect(sx + tw / 2 - 20, sy - 41, 3.5, 12); ctx.fillRect(sx + tw / 2 - 14, sy - 41, 3.5, 12); // סימן השהיה
      ctx.beginPath(); ctx.arc(sx, sy, 6, 0, 7); ctx.fillStyle = '#7B3FE4'; ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.restore();
    } else if (state.dest) {
      const [sx, sy] = w2s(state.dest.x, state.dest.y);
      ctx.beginPath(); ctx.arc(sx, sy - 22, 13, 0, 7); ctx.fillStyle = '#d32f2f'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(sx - 9, sy - 14); ctx.lineTo(sx, sy); ctx.lineTo(sx + 9, sy - 14); ctx.fill();
      ctx.beginPath(); ctx.arc(sx, sy - 22, 5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
    }
    if (state.focus) { // הפנייה שנבחרה מהרשימה
      const [sx, sy] = w2s(state.focus.x, state.focus.y);
      ctx.beginPath(); ctx.arc(sx, sy, 26, 0, 7); ctx.fillStyle = 'rgba(255,152,0,.25)'; ctx.fill();
      ctx.beginPath(); ctx.arc(sx, sy, 11, 0, 7); ctx.fillStyle = '#FF9800'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
    }
    if (state.pick) {
      const [sx, sy] = w2s(state.pick.x, state.pick.y);
      ctx.beginPath(); ctx.arc(sx, sy, 10, 0, 7); ctx.strokeStyle = '#d32f2f'; ctx.lineWidth = 4; ctx.stroke();
    }
    // הרכב
    const meD = (state.nav && state.snap) || state.me;
    if (meD) {
      const [sx, sy] = w2s(meD.x, meD.y);
      const hd = ((meD.heading || 0) * Math.PI / 180) - cam.rot;
      // חץ מעוגל עם צל קטן מתחתיו (עיצוב ב)
      ctx.save(); ctx.translate(sx, sy);
      ctx.beginPath(); ctx.ellipse(0, 24, 19, 6, 0, 0, 7); ctx.fillStyle = 'rgba(0,0,0,.16)'; ctx.fill();
      ctx.rotate(hd); ctx.scale(1.05, 1.05);
      ctx.beginPath();
      ctx.moveTo(0, -24); ctx.quadraticCurveTo(3, -24, 5, -20); ctx.lineTo(21, 16); ctx.quadraticCurveTo(23, 22, 17, 20);
      ctx.lineTo(3, 14); ctx.quadraticCurveTo(0, 13, -3, 14); ctx.lineTo(-17, 20); ctx.quadraticCurveTo(-23, 22, -21, 16);
      ctx.lineTo(-5, -20); ctx.quadraticCurveTo(-3, -24, 0, -24); ctx.closePath();
      const live = state.me.src === 'gps' || state.me.src === 'sim';
      ctx.fillStyle = live ? (isNight ? '#2FE0C4' : '#2357E8') : '#8a96a3'; ctx.fill();
      ctx.lineJoin = 'round'; ctx.lineWidth = 3.5; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.restore();
      if (state.nav && state.follow && state.curStreet) {
        ctx.save(); ctx.font = '700 14px ' + getComputedStyle(document.body).fontFamily; ctx.direction = 'rtl'; ctx.textAlign = 'center';
        const tw = ctx.measureText(state.curStreet).width + 22, ty = sy + 44;
        ctx.beginPath(); ctx.roundRect(sx - tw / 2, ty - 13, tw, 26, 10); ctx.fillStyle = 'rgba(20,24,31,.86)'; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(state.curStreet, sx, ty + 1); ctx.restore();
      }
    }
    // קרדיט מפה (חובה לפי רישיון ODbL)
    ctx.font = '12px sans-serif'; ctx.fillStyle = st.label; ctx.globalAlpha = 0.6; ctx.textAlign = 'left'; ctx.direction = 'ltr';
    ctx.fillText(META.attribution, 8, H - 6); ctx.globalAlpha = 1;
  }

  function drawRoute(st) {
    const alts = state.nav ? state.navAlts : state.alts;
    if (alts && alts.length > 1) {
      for (const a of alts) if (a !== state.route) drawRouteLine(a, 0, st.routeAlt, st.altCase);
    }
    const viaOn = state.nav && state.via && !state.via.arrived && state.via.leg2;
    if (viaOn) drawRouteLine(state.via.leg2, 0, st.route, st.routeCase, true); // ההמשך אחרי העצירה – בצבע הרגיל
    // הקטע עד העצירה – בסגול, כמו סימן העצירה, כדי שיהיה ברור איפה עוצרים ומאיפה ממשיכים
    if (viaOn) drawRouteLine(state.route, state.nav.along, isNight ? '#B48CFF' : '#7B3FE4', isNight ? '#3B1F7A' : '#4A1F9E', true);
    else drawRouteLine(state.route, state.nav ? state.nav.along : 0, st.route, st.routeCase, true);
  }
  function drawRouteLine(r, along, color, caseColor, main) {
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
    line(along, r.length); ctx.strokeStyle = caseColor; ctx.lineWidth = w + 4; ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = main ? w : w * 0.8; ctx.stroke();
    // חץ בנקודת הפנייה הבאה
    if (main && state.nav && state.nav.next && state.nav.next.type !== 'arrive') {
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
    const ordered = visible.slice().reverse();
    const t0 = performance.now();
    for (const i of ordered) {
      if (boxes.length > 45 || performance.now() - t0 > 6) break; // תקציב זמן: המפה נשארת חלקה
      const w = WAYS[i], rank = w.rank; if (!w.name) continue;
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
    if (closeTopPanel(true)) return; // נגיעה במפה סוגרת חלון פתוח (כמו בשאר האפליקציות)
    const now = Date.now();
    if (now - lastTap < 300) { zoomAt(2, sx, sy); lastTap = 0; return; }
    lastTap = now;
    if (state.nav) return;
    hideResults();
    const [wx, wy] = s2w(sx, sy);
    if (cam.scale > 0.5) {
      let best = null, bd = 26 / cam.scale;
      for (const p of PLACES) { if (p.type === 'place') continue; const d = Math.hypot(p.x - wx, p.y - wy); if (d < bd) { bd = d; best = p; } }
      if (best) { selectDest(placeResult(best, 0)); return; }
    }
    state.pick = { x: wx, y: wy };
    show($('pointMenu')); hide($('destCard')); document.body.classList.add('hasCard');
    requestDraw();
  }

  // ---------- מצב ----------
  const state = { me: null, dest: null, route: null, nav: null, follow: true, pick: null, gpsOk: false, sim: null };
  const show = (el) => el.classList.remove('hidden'), hide = (el) => el.classList.add('hidden');
  function toast(msg, ms = 3000) { const t = $('toast'); t.textContent = msg; show(t); clearTimeout(toast.t); toast.t = setTimeout(() => hide(t), ms); }
  // נגיעה במפה בזמן נסיעה מפסיקה את המעקב; אחרי 10 שניות בלי נגיעה חוזרים לבד לחץ
  function unfollow() { if (state.nav) { state.follow = false; state.autoBack = Date.now() + 10000; } }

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

  // ---------- זמני היום – חישוב מקומי לפי המיקום ----------
  // zenith: 90.833 זריחה/שקיעה, 106.1 עלות השחר (16.1°), 98.5 צאת הכוכבים (8.5°)
  function sunUT(date, lat, lng, rising, zenith = 90.833) {
    const R = Math.PI / 180, start = Date.UTC(date.getFullYear(), 0, 0);
    const N1 = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - start) / 864e5);
    const lngH = lng / 15, t = N1 + ((rising ? 6 : 18) - lngH) / 24;
    const M = 0.9856 * t - 3.289;
    let L = M + 1.916 * Math.sin(M * R) + 0.020 * Math.sin(2 * M * R) + 282.634; L = (L + 360) % 360;
    let RA = Math.atan(0.91764 * Math.tan(L * R)) / R; RA = (RA + 360) % 360;
    RA = (RA + Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90) / 15;
    const sinD = 0.39782 * Math.sin(L * R), cosD = Math.cos(Math.asin(sinD));
    const cosH = (Math.cos(zenith * R) - sinD * Math.sin(lat * R)) / (cosD * Math.cos(lat * R));
    if (cosH > 1 || cosH < -1) return null;
    const Hh = (rising ? 360 - Math.acos(cosH) / R : Math.acos(cosH) / R) / 15;
    const T = Hh + RA - 0.06571 * t - 6.622;
    return ((T - lngH) % 24 + 24) % 24;
  }
  function sunTime(date, lat, lng, rising, zenith) {
    const ut = sunUT(date, lat, lng, rising, zenith); if (ut == null) return null;
    return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) + ut * 3600e3);
  }
  function sunset(date, lat, lng) { return sunTime(date, lat, lng, false); }
  // רשימת זמני היום ליום נתון, לפי הסדר
  function zmanimFor(date, lat, lng) {
    const sr = sunTime(date, lat, lng, true), ss = sunTime(date, lat, lng, false);
    if (!sr || !ss) return [];
    const alot = sunTime(date, lat, lng, true, 106.1), tzeit = sunTime(date, lat, lng, false, 98.5);
    const at = (base, h, hour) => new Date(base.getTime() + h * hour);
    const gra = (ss - sr) / 12;                         // שעה זמנית לגר"א
    const mgaStart = new Date(sr - 72 * 60e3), mga = (ss - sr + 144 * 60e3) / 12; // מג"א (72 דקות)
    const chatzot = new Date((sr.getTime() + ss.getTime()) / 2);
    const list = [
      ['עלות השחר', alot], ['זריחה', sr],
      ['סוף זמן ק"ש מג"א', at(mgaStart, 3, mga)], ['סוף זמן ק"ש גר"א', at(sr, 3, gra)],
      ['סוף זמן תפילה גר"א', at(sr, 4, gra)], ['חצות היום', chatzot],
      ['מנחה גדולה', at(sr, 6.5, gra)], ['מנחה קטנה', at(sr, 9.5, gra)], ['פלג המנחה', at(sr, 10.75, gra)],
      ['שקיעה', ss], ['צאת הכוכבים', tzeit], ['חצות הלילה', new Date(chatzot.getTime() + 12 * 3600e3)],
    ];
    return list.filter((z) => z[1]);
  }
  function upcomingZmanim(lat, lng) {
    const now = new Date(), tom = new Date(now.getTime() + 864e5);
    const yest = new Date(now.getTime() - 864e5);
    const all = [...zmanimFor(yest, lat, lng).slice(-1), ...zmanimFor(now, lat, lng), ...zmanimFor(tom, lat, lng)];
    return all.filter((z) => z[1] > now);
  }
  function hereLatLng() { const p = state.me || { x: cam.x, y: cam.y }; return [toLat(p.y), toLon(p.x)]; }
  function updateSun() {
    const [lat, lng] = hereLatLng();
    const next = upcomingZmanim(lat, lng)[0];
    if (next) { $('sunChip').textContent = next[0] + ' ' + hhmm(next[1]); show($('sunChip')); }
  }
  $('sunChip').addEventListener('click', () => {
    const [lat, lng] = hereLatLng();
    const today = zmanimFor(new Date(), lat, lng), now = new Date();
    $('zmanimList').innerHTML = today.map(([n, d]) =>
      `<div class="zRow${d < now ? ' past' : ''}"><span>${n}</span><b>${hhmm(d)}</b></div>`).join('');
    show($('zmanimPanel'));
  });
  $('zmanimClose').addEventListener('click', () => hide($('zmanimPanel')));

  // ---------- קול ----------
  let muted = opts.sound === 'mute', heVoice = null, warnedVoice = false, audioCtx = null;
  function pickVoice() { try { const vs = speechSynthesis.getVoices(); heVoice = vs.find((v) => /^he|^iw/i.test(v.lang)) || null; } catch (e) { heVoice = null; } }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  // ---------- מצב צלילים: קול מלא / התראות בלבד / שקט ----------
  // עוצר מיד כל מה שמושמע עכשיו (לא מחכים לסוף ההוראה)
  function stopAllSound() {
    try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch (e) { /* */ }
    try { clipQueue = []; holdUntil = 0; if (clipAudio) { clipAudio.pause(); clipAudio.currentTime = 0; } } catch (e) { /* */ }
    try { if (nativeTTS) nativeTTS('stop', {}).catch(() => {}); } catch (e) { /* */ }
    try { if (audioCtx && audioCtx.state === 'running') { audioCtx.suspend(); } } catch (e) { /* */ }
  }
  const SOUND_NAMES = { voice: 'קול מלא', alerts: 'התראות בלבד', mute: 'שקט' };
  function setSound(mode) {
    if (!SOUND_NAMES[mode]) mode = 'voice';
    const prev = opts.sound; opts.sound = mode; muted = mode === 'mute'; saveOpts();
    if (mode !== 'voice') stopAllSound(); // גם במעבר ל"התראות בלבד" – ההוראה הנוכחית נעצרת מיד
    if (mode !== 'mute') { try { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) { /* */ } }
    for (const b of document.querySelectorAll('.sndSeg button')) b.setAttribute('aria-checked', String(b.dataset.snd === mode));
    if (typeof syncDrawer === 'function') syncDrawer();
    return prev;
  }
  // ---------- צלילי התראה: כל אירוע נשמע אחרת, כדי לזהות בלי להסתכל ----------
  // notes: [תדר, התחלה בשניות, משך, עוצמה]
  function tones(notes, type = 'sine') {
    if (muted) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const t0 = audioCtx.currentTime + 0.02;
      for (const [f, dt, dur, vol = 0.3] of notes) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = type; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
        g.gain.setValueAtTime(0.0001, t0 + dt); g.gain.exponentialRampToValueAtTime(vol, t0 + dt + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + dur);
        o.start(t0 + dt); o.stop(t0 + dt + dur + 0.02);
      }
    } catch (e) { /* אין שמע */ }
  }
  const SND = {
    gpsLost: () => tones([[392, 0, 0.35, 0.35], [262, 0.38, 0.5, 0.35]], 'triangle'),          // שני צלילים נמוכים ויורדים
    gpsBack: () => tones([[523, 0, 0.12, 0.25], [784, 0.13, 0.2, 0.25]]),                       // קצר ועולה
    arrive: () => tones([[523, 0, 0.18], [659, 0.18, 0.18], [784, 0.36, 0.4]]),                 // שלושה צלילים עולים ונעימים
    danger: () => tones([[1046, 0, 0.12, 0.4], [1046, 0.18, 0.12, 0.4], [1046, 0.36, 0.12, 0.4], [1046, 0.54, 0.3, 0.4]], 'square'), // ארבעה צפצופים חדים
    camera: () => tones([[1319, 0, 0.08, 0.3], [1319, 0.14, 0.08, 0.3]]),                        // "טיק-טיק" גבוה
  };
  // צליל "סטית מהדרך": שני צלילים יורדים, שונה מצליל ההתראה הרגיל
  function offRouteChime() {
    if (muted) return;
    try {
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const t0 = audioCtx.currentTime;
      [[988, 0], [659, 0.22]].forEach(([f, dt]) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'triangle'; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
        g.gain.setValueAtTime(0.0001, t0 + dt); g.gain.exponentialRampToValueAtTime(0.35, t0 + dt + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.3);
        o.start(t0 + dt); o.stop(t0 + dt + 0.32);
      });
    } catch (e) { /* אין שמע */ }
  }
  function beep() {
    if (muted) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + 0.18);
    } catch (e) { /* אין שמע */ }
  }
  // באפליקציה המותקנת (אנדרואיד) הדפדפן הפנימי לא יודע לדבר – משתמשים במנוע הדיבור של המכשיר עצמו
  const CAP = window.Capacitor;
  const nativeTTS = CAP && CAP.isNativePlatform && CAP.isNativePlatform()
    ? (method, args) => (CAP.nativePromise ? CAP.nativePromise('TextToSpeech', method, args)
      : CAP.Plugins && CAP.Plugins.TextToSpeech ? CAP.Plugins.TextToSpeech[method](args) : Promise.reject(new Error('no tts')))
    : null;
  let nativeHe = null; // null = לא נבדק, true/false = יש/אין עברית
  let ttsLang = 'he-IL';
  // קול המכשיר: האם יש קול עברי, והאם הוא עובד בלי אינטרנט (localService)
  const devVoice = { checked: false, ok: false, offline: null, name: '' };
  if (nativeTTS) {
    (async () => {
      for (const lang of ['he-IL', 'iw-IL', 'he']) {
        try { const r = await nativeTTS('isLanguageSupported', { lang }); if (r && r.supported) { nativeHe = true; ttsLang = lang; break; } } catch (e) { /* ממשיכים */ }
      }
      if (nativeHe !== true) nativeHe = false;
      try {
        const r = await nativeTTS('getSupportedVoices', {});
        const he = (r && r.voices || []).filter((v) => /^(he|iw)/i.test(v.lang || ''));
        const local = he.find((v) => v.localService !== false);
        if (he.length) { devVoice.ok = true; devVoice.offline = !!local; devVoice.name = (local || he[0]).name || ''; }
        else devVoice.ok = !!nativeHe;
      } catch (e) { devVoice.ok = !!nativeHe; }
      devVoice.checked = true; syncVoiceUI();
    })();
  } else {
    // בדפדפן (תצוגה מקדימה): הקול העברי של המחשב
    const chk = () => { pickVoice(); devVoice.ok = !!heVoice; devVoice.offline = heVoice ? heVoice.localService !== false : null; devVoice.name = heVoice ? heVoice.name : ''; devVoice.checked = true; syncVoiceUI(); };
    setTimeout(chk, 600); try { speechSynthesis.addEventListener('voiceschanged', chk); } catch (e) { /* */ }
  }
  // האם להשתמש עכשיו בקול המכשיר
  function useDeviceVoice() {
    if (opts.voiceSrc === 'recorded') return false;
    if (opts.voiceSrc === 'device') return devVoice.ok;
    return devVoice.ok && devVoice.offline !== false; // אוטומטי: רק קול שעובד בלי אינטרנט
  }
  function syncVoiceUI() {
    const st = $('devVoiceStatus'); if (!st) return;
    if (!devVoice.checked) st.textContent = 'בודק אם יש קול עברי במכשיר…';
    else if (devVoice.ok && devVoice.offline !== false) st.textContent = 'קול עברי במכשיר: זמין ✓' + (devVoice.name ? ' (' + devVoice.name + ')' : '');
    else if (devVoice.ok) st.textContent = 'קול עברי במכשיר: קיים, אבל צריך אינטרנט. כדאי להוריד אותו (הוראות למטה)';
    else st.textContent = 'אין קול עברי מותקן במכשיר – משתמשים בקול המוקלט';
    for (const b of document.querySelectorAll('.vsSeg button')) b.setAttribute('aria-checked', String(b.dataset.vs === opts.voiceSrc));
    $('devVoiceHelp').classList.toggle('hidden', devVoice.checked && devVoice.ok && devVoice.offline !== false);
    $('openTtsInstall').classList.toggle('hidden', !nativeTTS);
  }
  // הטקסט לקול המכשיר: פותחים קיצורים כדי שיוקראו נכון
  function deviceText(t) {
    return t.replace(/שד'\s*/g, 'שדרות ').replace(/רח'\s*/g, 'רחוב ').replace(/סמ'\s*/g, 'סמטת ').replace(/ד"ר/g, 'דוקטור').replace(/ר'\s+/g, 'רבי ');
  }
  function speakDevice(text, clips) {
    const fallback = () => { if (hasClips && clips && clips.every((c) => c != null)) playClips(clips); else beep(); };
    if (nativeTTS) {
      nativeTTS('speak', { text: deviceText(text), lang: ttsLang, rate: 1.0, pitch: 1.0, volume: 1.0, queueStrategy: 0 }).catch(fallback);
      return;
    }
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(deviceText(text)); u.lang = 'he-IL'; u.voice = heVoice; u.rate = 1; u.onerror = fallback; speechSynthesis.speak(u); } catch (e) { fallback(); }
  }
  // ---------- קול מוקלט מראש (תיקיית voice/, קובץ לכל משפט) – עובד בלי אינטרנט ובלי מנוע דיבור ----------
  let hasClips = false, clipAudio = null, clipQueue = [];
  fetch('voice/37.mp3').then((r) => { hasClips = r.ok; }).catch(() => { hasClips = false; });
  let holdUntil = 0; // משפט פתיחה לא נקטע: הנחיות שמגיעות מיד אחריו נכנסות לתור
  function playClips(ids) {
    if (Date.now() < holdUntil && clipAudio && !clipAudio.paused) { clipQueue.push(...ids); return; }
    clipQueue = ids.slice();
    if (!clipAudio) {
      clipAudio = new Audio();
      clipAudio.addEventListener('ended', nextClip);
      clipAudio.addEventListener('error', nextClip);
    }
    clipAudio.pause(); nextClip();
  }
  function nextClip() {
    const id = clipQueue.shift(); if (id == null) return;
    if (typeof id === 'string' && id.startsWith('s:')) { // שם רחוב בקול Noa, מתוך חבילה
      noaStreetUrl(id.slice(2)).then((url) => {
        if (!url) { nextClip(); return; }
        clipAudio.src = url; const p = clipAudio.play(); if (p && p.catch) p.catch(() => nextClip());
      });
      return;
    }
    clipAudio.src = noa && noa.phrases.includes(id) ? 'voice/noa/p' + id + '.' + noa.ext : 'voice/' + id + '.mp3';
    const p = clipAudio.play(); if (p && p.catch) p.catch(() => beep());
  }
  // ---------- קול טבעי (Noa, CC BY 4.0): משפטים קבועים + שמות רחובות, מוכנים מראש ----------
  // voice/noa/index.json: { ext, phrases: [מספרים], streets: { "שם": [חבילה, מיקום, אורך] } }
  // כל חבילה (voice/noa/s/<n>.pack.<ext>) מכילה כמה מאות שמות; נטענת רק כשצריך, ונשמרת בזיכרון
  let noa = null; const noaBins = new Map();
  fetch('voice/noa/index.json').then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) { noa = j; hasClips = true; } }).catch(() => {});
  function noaBin(b) {
    if (!noaBins.has(b)) {
      noaBins.set(b, fetch('voice/noa/s/' + b + '.pack.' + noa.ext).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null));
      if (noaBins.size > 8) noaBins.delete(noaBins.keys().next().value); // זיכרון מוגבל
    }
    return noaBins.get(b);
  }
  let lastStreetUrl = null;
  async function noaStreetUrl(name) {
    const e = noa && noa.streets[name]; if (!e) return null;
    const ab = await noaBin(e[0]); if (!ab) return null;
    if (lastStreetUrl) URL.revokeObjectURL(lastStreetUrl);
    lastStreetUrl = URL.createObjectURL(new Blob([ab.slice(e[1], e[1] + e[2])], { type: noa.ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg' }));
    return lastStreetUrl;
  }
  // טעינה מוקדמת של החבילות של הרחובות במסלול, כדי שלא יהיה עיכוב בהנחיה
  function prefetchStreetVoice(route) {
    if (!noa || !route) return;
    const bins = new Set();
    for (const m of route.maneuvers) { const e = m.street && noa.streets[m.street]; if (e) bins.add(e[0]); }
    for (const b of bins) noaBin(b);
  }
  // משפט הנחיה: פעולה + שם הרחוב (אם יש לו הקלטה)
  function turnClips(m) {
    let a = actionClip(m); if (a == null) return [null];
    if (!(noa && m.street && noa.streets[m.street])) return [a];
    if (a === 22 && noa.phrases.includes(38)) a = 38; // "השתלב" + "לכביש 6" (ולא "השתלב בכביש לכביש 6")
    return [a, 's:' + m.street];
  }
  const DIST_CLIPS = [[100, 1], [150, 2], [200, 3], [300, 4], [400, 5], [500, 6], [800, 7], [1000, 8], [1500, 9], [2000, 10]];
  function distClip(m) {
    let best = DIST_CLIPS[0]; for (const d of DIST_CLIPS) if (Math.abs(Math.log(d[0] / Math.max(30, m))) < Math.abs(Math.log(best[0] / Math.max(30, m)))) best = d;
    return best[1];
  }
  function actionClip(m) {
    if (!m) return null;
    if (m.type === 'arrive') return 29;
    if (m.type === 'roundabout') return 22 + Math.min(6, Math.max(1, m.exit || 1));
    if (m.type === 'uturn') return 18;
    if (/^צא ימינה/.test(m.text)) return 20;
    if (/^צא שמאלה/.test(m.text)) return 21;
    if (/^השתלב/.test(m.text)) return 22;
    if (m.type === 'straight') return 19;
    const sharp = m.angle != null && Math.abs(m.angle) > 120;
    if (m.type === 'right') return sharp ? 16 : 12;
    if (m.type === 'left') return sharp ? 17 : 13;
    if (m.type === 'slight-right' || /^צא/.test(m.text)) return 14;
    if (m.type === 'slight-left') return 15;
    return null;
  }
  // isAlert: התראה (סטייה, מצלמה, מהירות, אזור מסוכן) – נשמעת גם במצב "התראות בלבד"
  function speak(text, clips, isAlert) {
    if (!opts.voice || muted) return;
    if (opts.sound === 'alerts' && !isAlert) return;
    if (text && useDeviceVoice()) { speakDevice(text, clips); return; }
    if (hasClips && clips && clips.every((c) => c != null)) { playClips(clips); return; }
    if (nativeTTS && nativeHe !== false) {
      nativeTTS('speak', { text, lang: ttsLang, rate: 1.0, pitch: 1.0, volume: 1.0, queueStrategy: 0 }).catch(() => { nativeHe = false; beep(); voiceHelp(); });
      return;
    }
    if (!('speechSynthesis' in window) || !heVoice) {
      beep(); voiceHelp();
      return;
    }
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'he-IL'; u.voice = heVoice; u.rate = 1; speechSynthesis.speak(u); } catch (e) { beep(); }
  }
  $('listenAll').onclick = () => {
    if (!hasClips) { toast('אין קובצי קול באפליקציה'); return; }
    const all = Array.from({ length: 38 }, (_, i) => i + 1);
    const was = muted; muted = false; const v = opts.voice; opts.voice = true; speak('', all, true); muted = was; opts.voice = v;
    toast('משמיע את כל 38 המשפטים', 4000);
  };
  $('testVoice').onclick = () => {
    warnedVoice = false; const was = muted; muted = false; const v = opts.voice; opts.voice = true;
    speak('בדיקת קול. בעוד מאה מטר, פנה ימינה לרחוב רבי עקיבא', noa && noa.streets['רבי עקיבא'] ? [37, 1, 12, 's:רבי עקיבא'] : [37, 1, 12], true);
    muted = was; opts.voice = v;
    if (nativeTTS && nativeHe === false) voiceHelp();
  };
  function voiceHelp() {
    if (warnedVoice) return; warnedVoice = true;
    toast('אין קול עברי במכשיר. בהגדרות: מערכת ← שפה וקלט ← המרת טקסט לדיבור: לבחור "Google" כמנוע, ולהוריד את חבילת העברית', 9000);
  }

  // ---------- חיפוש (עם הבחנה בין יישובים) ----------
  const norm = (s) => (s || '').toLowerCase().replace(/[\u0591-\u05C7]/g, '').replace(/["'״׳`]/g, '').replace(/[\-\.,]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(רחוב|רח)\s+/, '');
  const CITIES = HDR.cities.map((c) => ({ name: c[0], type: c[1], x: toX(c[2] / 1e6), y: toY(c[3] / 1e6), n: norm(c[0]) }));
  const CITY_NAMES = new Set(CITIES.map((c) => c.name));
  const cityName = (i) => (i >= 0 && CITIES[i] ? CITIES[i].name : '');
  // אינדקס הרחובות והכתובות לחיפוש – נבנה ברקע מיד אחרי שהמפה מוצגת (או בחיפוש הראשון)
  let STREET_LIST_ = null;
  const streetList = () => {
    if (STREET_LIST_) return STREET_LIST_;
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
    return (STREET_LIST_ = [...STREETS.values()]);
  };
  function streetPoint(s) {
    if (s.ways.length) {
      let best = null, bl = -1;
      for (const wi of s.ways) { const w = WAYS[wi]; const l = Math.hypot(w.x1 - w.x0, w.y1 - w.y0); if (l > bl) { bl = l; best = w; } }
      const g = (best.g0 + best.g1) >> 1; return { x: X[g], y: Y[g] };
    }
    return s.addrs.values().next().value;
  }
  // מילות חיפוש לפי סוג (אולם, אולמות, פארק, גן שעשועים, בילוי...)
  const TYPE_WORDS = { hall: 'אולם אולמות אולם אירועים אירועים שמחות חתונה', park: 'פארק פארקים גן גנים גן שעשועים בילוי טיול', attraction: 'בילוי אטרקציה אטרקציות טיול מקומות בילוי', hotel: 'מלון מלונות בית מלון לינה צימר צימרים' };
  PLACES.forEach((p) => { p.n = norm(p.name); const k = [(p.det && p.det.k) || '', (p.det && p.det.sub) || '', TYPE_WORDS[p.type] || ''].join(' ').trim(); if (k) p.kn = norm(k); });
  // מיקום משוער של מספר בית שלא קיים במפה: לפי המספרים הקרובים באותו רחוב
  function interpolateHn(s, hn) {
    const n = parseInt(hn, 10); if (!(n > 0)) return null;
    let lo = null, hi = null, loS = null, hiS = null;
    for (const [k, p] of s.addrs) {
      const v = parseInt(k, 10); if (!(v > 0)) continue;
      const same = v % 2 === n % 2;
      if (v < n) { if (!lo || (same && !loS) || ((same || !loS) && v > lo.v)) { lo = { v, p }; loS = same; } }
      else if (v > n) { if (!hi || (same && !hiS) || ((same || !hiS) && v < hi.v)) { hi = { v, p }; hiS = same; } }
    }
    if (lo && hi) { const t = (n - lo.v) / (hi.v - lo.v); return { x: lo.p.x + (hi.p.x - lo.p.x) * t, y: lo.p.y + (hi.p.y - lo.p.y) * t }; }
    const one = lo || hi; return one ? one.p : null;
  }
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
    if (cs && cs.rest && r.length < 3) { // משלימים בחיפוש בלי יישוב – בלי לחזור על תוצאה שכבר יש
      const seen = new Set(r.map((o) => o.title + '|' + Math.round(o.x) + '|' + Math.round(o.y)));
      return r.concat(searchIn(raw, null).filter((o) => !seen.has(o.title + '|' + Math.round(o.x) + '|' + Math.round(o.y)))).slice(0, 20);
    }
    if (r.length) return r;
    // שם יישוב שעוד לא הוקלד עד הסוף ("נורדאו 8 בני ב"): המילים האחרונות הן תחילת שם של יישוב
    const words = raw.split(' ');
    for (let k = Math.min(3, words.length - 1); k >= 1; k--) {
      const pre = words.slice(-k).join(' '), rest = words.slice(0, -k).join(' ');
      const set = new Set(CITIES.filter((c) => c.n.startsWith(pre)).map((c) => c.n));
      if (!set.size || set.size > 40) continue;
      const r2 = searchIn(raw, { i: -1, set, rest });
      if (r2.length) return r2;
    }
    // עדיין כלום: מתעלמים מהמילה האחרונה שעוד מוקלדת
    if (words.length > 1) return searchIn(words.slice(0, -1).join(' '), null);
    return r;
  }
  function searchIn(raw, cs) {
    const here = state.me || { x: cam.x, y: cam.y };
    const out = [];
    const cityF = cs ? cs.i : -1;
    const rest = cs ? cs.rest.trim() : raw;
    const citySet = cs ? cs.set || new Set([CITIES[cityF].n]) : null;
    const sameCityName = (c) => !citySet || (c >= 0 && CITIES[c] && citySet.has(CITIES[c].n));
    if (cs && !rest && cityF >= 0) out.push({ title: CITIES[cityF].name, sub: 'יישוב', x: CITIES[cityF].x, y: CITIES[cityF].y, sc: -1, col: '#455a64' });
    const m = rest.match(/^(.+?)\s+(\d+[א-ת]?)$/) || rest.match(/^(\d+[א-ת]?)\s+(.+)$/);
    let base = rest, hn = null;
    if (m) { if (/^\d/.test(m[1])) { hn = m[1]; base = m[2]; } else { base = m[1]; hn = m[2]; } }
    if (base) {
      // מהיר: קודם בודקים includes (זול), ורק אם יש התאמה – בודקים איזו
      const score = (n) => { if (!n.includes(base)) return -1; if (n === base) return 0; if (n.startsWith(base)) return 1; return n.indexOf(' ' + base) >= 0 ? 2 : 3; };
      const here0 = state.me || { x: cam.x, y: cam.y };
      // שלב 1: רק ציון ומרחק (בלי לבנות תוצאות); שלב 2: בונים רק את 20 הטובות
      const cand = [];
      const key = (sc, x, y) => sc + (cs ? 0 : Math.min(2, Math.hypot(x - here0.x, y - here0.y) / 20000));
      for (const s of streetList()) {
        if (!sameCityName(s.city)) continue;
        const sc = score(s.n); if (sc < 0) continue;
        if (!hn) { const p = s.pt || (s.pt = streetPoint(s)); cand.push({ k: key(sc, p.x, p.y), sc, s }); continue; }
        const cn = cityName(s.city);
        {
          const a = s.addrs.get(hn);
          if (a) out.push({ title: s.name + ' ' + hn, sub: cn || 'כתובת', x: a.x, y: a.y, sc: sc - 0.5, col: '#555' });
          else {
            const ip = interpolateHn(s, hn);
            if (ip) out.push({ title: s.name + ' ' + hn, sub: (cn ? cn + ' · ' : '') + 'מיקום משוער', x: ip.x, y: ip.y, sc: sc - 0.3, col: '#555' });
            else { const p = streetPoint(s); out.push({ title: s.name + ' ' + hn, sub: (cn ? cn + ' · ' : '') + 'מספר הבית לא במפה – ניווט לרחוב', x: p.x, y: p.y, sc: sc, col: '#999' }); }
          }
        }
      }
      if (!hn) {
        for (const p of PLACES) {
          if (!sameCityName(p.city)) continue;
          let sc = score(p.n); if (sc < 0 && p.kn) { const k2 = score(p.kn); if (k2 >= 0) sc = k2 + 0.3; }
          if (sc < 0) continue;
          cand.push({ k: key(sc - 0.2, p.x, p.y), sc: sc - 0.2, p });
        }
        cand.sort((a, b) => a.k - b.k);
        for (const c of cand.slice(0, 40)) {
          if (c.p) out.push(placeResult(c.p, c.sc));
          else { const p = c.s.pt; out.push({ title: c.s.name, sub: cityName(c.s.city) || 'רחוב', x: p.x, y: p.y, sc: c.sc, col: '#999' }); }
        }
        if (!cs) for (const c of CITIES) { const sc = score(c.n); if (sc >= 0 && sc <= 1) out.push({ title: c.name, sub: 'יישוב', x: c.x, y: c.y, sc: sc - 0.3, col: '#455a64' }); }
      }
    }
    for (const r of out) r.d = Math.hypot(r.x - here.x, r.y - here.y);
    // בלי יישוב בשאילתה: עדיפות לתוצאות קרובות
    out.sort((a, b) => (a.sc + (cs ? 0 : Math.min(2, a.d / 20000))) - (b.sc + (cs ? 0 : Math.min(2, b.d / 20000))) || a.d - b.d);
    // אותו שם כמעט באותה נקודה (בניין ונקודה של אותו מקום, או שני מאגרים) – פעם אחת
    const uniq = [];
    for (const r of out) if (!uniq.some((u) => u.title === r.title && Math.abs(u.x - r.x) < 150 && Math.abs(u.y - r.y) < 150)) { uniq.push(r); if (uniq.length === 20) break; }
    return uniq;
  }
  function placeKind(p) { return (p.det && p.det.sub) || PLACE_NAME[p.type] || ''; }
  function placeResult(p, sc) {
    const oh = p.det && p.det.oh ? openState(p.det.oh) : null;
    return { title: p.name, sub: placeKind(p) + (p.city >= 0 ? ' · ' + cityName(p.city) : '') + (oh ? ' · ' + oh.short : ''), x: p.x, y: p.y, sc, col: PLACE_COL[p.type], place: p };
  }

  // ---------- שעות פתיחה (פורמט OpenStreetMap) ----------
  const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'], DAY_HE = ["א'", "ב'", "ג'", "ד'", "ה'", "ו'", 'שבת'];
  function parseOH(str) {
    if (!str) return null;
    if (/^\s*24\/7\s*$/.test(str)) return Array.from({ length: 7 }, () => [[0, 1440]]);
    const week = Array.from({ length: 7 }, () => null);
    let any = false;
    for (let rule of str.split(';')) {
      rule = rule.trim(); if (!rule || /^PH|^SH/.test(rule)) continue;
      const m = rule.match(/^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?\s*)+)?\s*(.*)$/);
      if (!m) return null;
      let days = [0, 1, 2, 3, 4, 5, 6];
      if (m[1]) {
        days = [];
        for (const part of m[1].split(',').map((x) => x.trim()).filter(Boolean)) {
          const [a, b] = part.split('-'); const ia = DAYS.indexOf(a), ib = b ? DAYS.indexOf(b) : ia;
          if (ia < 0 || ib < 0) return null;
          for (let d = ia; ; d = (d + 1) % 7) { days.push(d); if (d === ib) break; }
        }
      }
      const rest = m[2].trim();
      let ranges = [];
      if (/^(off|closed)$/i.test(rest)) ranges = [];
      else {
        for (const t of rest.split(',')) {
          const tm = t.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/); if (!tm) return null;
          const from = +tm[1] * 60 + +tm[2]; let to = +tm[3] * 60 + +tm[4]; if (to <= from) to += 1440;
          ranges.push([from, to]);
        }
      }
      for (const d of days) week[d] = ranges;
      any = true;
    }
    return any ? week.map((r) => r || []) : null;
  }
  const mm = (v) => { v %= 1440; return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0'); };
  function openState(str, now = new Date()) {
    const wk = parseOH(str); if (!wk) return null;
    const d = now.getDay(), t = now.getHours() * 60 + now.getMinutes();
    for (const [a, b] of wk[d]) if (t >= a && t < b) return { open: true, short: 'פתוח עד ' + mm(b), wk };
    for (const [a, b] of wk[(d + 6) % 7]) if (b > 1440 && t < b - 1440) return { open: true, short: 'פתוח עד ' + mm(b), wk };
    const next = wk[d].find(([a]) => a > t);
    return { open: false, short: next ? 'סגור, נפתח ב-' + mm(next[0]) : 'סגור עכשיו', wk };
  }
  function ohLines(wk) {
    const lines = [];
    const fmt = (r) => (r.length ? r.map(([a, b]) => '\u2066' + mm(a) + '–' + mm(b) + '\u2069').join(', ') : 'סגור'); // שעות משמאל לימין גם בתוך טקסט עברי
    let i = 0;
    while (i < 7) { let j = i; while (j + 1 < 7 && fmt(wk[j + 1]) === fmt(wk[i])) j++; lines.push((i === j ? DAY_HE[i] : DAY_HE[i] + '–' + DAY_HE[j]) + ': ' + fmt(wk[i])); i = j + 1; }
    return lines;
  }

  function nearby(type) {
    const here = state.me || { x: cam.x, y: cam.y };
    return PLACES.filter((p) => p.type === type && Math.abs(p.x - here.x) < 40000 && Math.abs(p.y - here.y) < 40000)
      .map((p) => Object.assign(placeResult(p, 0), { d: Math.hypot(p.x - here.x, p.y - here.y) }))
      .sort((a, b) => a.d - b.d).slice(0, 20);
  }

  // ---------- יעדים שמורים: בית, עבודה ויעדים עם שם ----------
  const KIND_LBL = { home: 'בית', work: 'עבודה', fav: 'יעד שמור' };
  const KIND_ICON = {
    home: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7M6 9.5V20h12V9.5"/></svg>',
    work: '<svg viewBox="0 0 24 24"><path d="M4 8h16v11H4zM9 8V5h6v3"/></svg>',
    fav: '<svg viewBox="0 0 24 24"><path d="M12 4l2.5 5 5.5.8-4 3.9.9 5.5L12 16.6 7.1 19.2 8 13.7 4 9.8l5.5-.8z"/></svg>',
  };
  const getFavs = () => store.get('favs', []).map((f) => ({ kind: 'fav', name: f.name || (f.kind && f.kind !== 'fav' ? '' : f.title), ...f }));
  const setFavs = (a) => store.set('favs', a);
  const sameSpot = (a, b) => Math.abs(a.lon - b.lon) < 3e-4 && Math.abs(a.lat - b.lat) < 3e-4;
  const favDest = (f) => ({ x: toX(f.lon), y: toY(f.lat), title: f.kind === 'fav' ? (f.name || f.title) : KIND_LBL[f.kind], sub: f.kind === 'fav' && f.name && f.name !== f.title ? f.title : (f.kind === 'fav' ? 'יעד שמור' : f.title) });
  const resultsEl = $('results');
  function renderResults(list, head) {
    resultsEl.innerHTML = '';
    if (head) resultsEl.appendChild(head);
    if (!list.length && !head) { resultsEl.innerHTML = '<div class="res"><div><div class="t">לא נמצאו תוצאות</div><div class="s">נסו שם רחוב אחר, או מספר בית אחר</div></div></div>'; }
    for (const r of list) {
      if (r.header) { const h = document.createElement('div'); h.className = 'resHead'; h.textContent = r.header; resultsEl.appendChild(h); continue; }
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
    // הנפוצים מוצגים תמיד; השאר מאחורי "עוד"
    const MAIN = [['synagogue', 'בתי כנסת'], ['fuel', 'דלק'], ['grocery', 'מכולת וסופר'], ['hall', 'אולמות']];
    const MORE = [['parking', 'חניה'], ['pharmacy', 'בתי מרקחת'], ['attraction', 'מקומות בילוי'], ['park', 'פארקים וגנים'], ['mikveh', 'מקוואות'], ['mall', 'קניונים'], ['shop', 'חנויות'], ['medical', 'רפואה'], ['bank', 'בנקים'], ['post', 'דואר']];
    const addCat = (type, lbl, extra) => {
      if (!PLACES.some((p) => p.type === type)) return;
      const b = document.createElement('button'); b.className = 'cat' + (extra ? ' extra hidden' : ''); b.textContent = lbl;
      b.onclick = () => renderResults(nearby(type));
      cats.appendChild(b);
    };
    for (const [t, l] of MAIN) addCat(t, l, false);
    const more = document.createElement('button'); more.className = 'cat moreCat'; more.textContent = 'עוד ▾';
    more.onclick = () => { for (const e of cats.querySelectorAll('.extra')) e.classList.toggle('hidden'); more.textContent = more.textContent === 'עוד ▾' ? 'פחות ▴' : 'עוד ▾'; };
    cats.appendChild(more);
    for (const [t, l] of MORE) addCat(t, l, true);
    // בית ועבודה – כפתורים גדולים בראש הרשימה
    const favs = getFavs(), quick = document.createElement('div'); quick.className = 'quickRow';
    for (const kind of ['home', 'work']) {
      const f = favs.find((x) => x.kind === kind), b = document.createElement('button');
      b.className = 'quickBtn' + (f ? '' : ' empty');
      b.innerHTML = KIND_ICON[kind] + `<span><b>${KIND_LBL[kind]}</b><small></small></span>`;
      b.querySelector('small').textContent = f ? f.title : 'עוד לא נשמר';
      b.onclick = () => {
        if (f) { hideResults(); input.blur(); selectDest(favDest(f)); }
        else toast(`כדי לשמור ${KIND_LBL[kind]}: חפשו את הכתובת, לחצו "שמור" ובחרו "${KIND_LBL[kind]}"`);
      };
      quick.appendChild(b);
    }
    head.append(quick, cats);
    const others = favs.filter((f) => f.kind === 'fav'), recents = store.get('recents', []);
    const list = [];
    if (others.length) list.push({ header: 'יעדים שמורים' }, ...others.map((f) => ({ ...favDest(f), col: '#f9a825' })));
    const rec = recents.filter((r) => !favs.some((f) => sameSpot(f, r)));
    if (rec.length) list.push({ header: 'אחרונים' }, ...rec.map((f) => ({ title: f.title, sub: 'יעד אחרון', x: toX(f.lon), y: toY(f.lat), col: '#90a4ae' })));
    renderResults(list, head);
  }
  function hideResults() { hide(resultsEl); }
  const input = $('searchInput');
  input.addEventListener('focus', () => { if (state.nav && !state.navSearch) { input.blur(); return; } hide($('pointMenu')); state.pick = null; input.value ? renderResults(search(input.value)) : homeResults(); });
  let searchTimer = null;
  input.addEventListener('input', () => {
    $('clearSearch').classList.toggle('hidden', !input.value);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { input.value ? renderResults(search(input.value)) : homeResults(); }, 200); // מחכים שהאצבע תעצור רגע – לא מחפשים על כל אות
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const r = search(input.value); if (r[0]) { hideResults(); input.blur(); selectDest(r[0]); } } });
  $('clearSearch').onclick = () => { input.value = ''; hide($('clearSearch')); homeResults(); input.focus(); };

  // ---------- יעד ומסלול ----------
  function currentStart() {
    if (state.me) return state.me;
    toast('אין עדיין קליטת GPS – נקודת ההתחלה היא מרכז המפה');
    return { x: cam.x, y: cam.y, heading: null, src: 'map' };
  }
  function selectDest(r) {
    if (state.nav) {
      if (r.via) { navigateTo(r, true); return; } // מקום "לאורך המסלול" – תמיד עצירה
      // חיפוש חדש באמצע נסיעה: עצירה בדרך או יעד חדש? בלי תשובה – יעד חדש אחרי 8 שניות
      endNavSearch();
      askChoice(r.title, 'להוסיף כעצירה בדרך, או לנסוע לשם כיעד חדש?',
        { label: 'הוסף כעצירה', act: () => navigateTo(r, true) },
        { label: 'יעד חדש', act: () => navigateTo(r, false) }, 8);
      return;
    }
    input.blur();
    state.pick = null; hide($('pointMenu'));
    state.dest = { x: r.x, y: r.y, title: r.title, sub: r.sub || '' };
    $('destTitle').textContent = r.title; $('destSub').textContent = r.sub || '';
    renderDetails(r.place);
    const start = currentStart();
    const route = computeRoute(start, state.dest, start.heading);
    state.alts = route ? [route] : null; $('altList').innerHTML = ''; hide($('altList'));
    showRouteInfo(route);
    if (route) {
      fitRoute(route);
      // מחפשים חלופות אחרי שהכרטיס כבר מוצג, כדי לא לעכב
      const dest = state.dest;
      setTimeout(() => {
        if (state.dest !== dest || state.nav) return;
        const alts = alternatives(start, dest, start.heading, route);
        if (state.dest !== dest || state.nav || alts.length < 2) return;
        state.alts = alts; renderAlts(); fitRoute(mergedBox(alts)); requestDraw();
      }, 30);
    }
    closeSave(); syncFavBtn();
    show($('destCard')); document.body.classList.add('hasCard');
    requestDraw();
  }
  const escapeHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function showRouteInfo(route) {
    state.route = route;
    if (!route) { $('routeInfo').textContent = 'לא נמצא מסלול ליעד הזה'; $('goBtn').disabled = true; return; }
    $('goBtn').disabled = false;
    const eta = new Date(Date.now() + route.time * 1000);
    $('routeInfo').innerHTML = `<b>${fmtTime(route.time)}</b> · ${fmtDist(route.length)} · הגעה ${hhmm(eta)}`;
    const ss = sunset(new Date(), toLat(state.dest.y), toLon(state.dest.x));
    if (ss && new Date().getDay() === 5 && eta > new Date(ss.getTime() - 40 * 60e3) && eta.getDate() === ss.getDate()) {
      $('routeInfo').innerHTML += `<div style="color:var(--danger);font-size:17px;margin-top:6px">שימו לב: ערב שבת – ההגעה המשוערת קרובה לשקיעה (${hhmm(ss)})</div>`;
    }
    const danger = dangerText(route);
    if (danger) $('routeInfo').innerHTML += `<div class="dangerBox">⚠ ${danger}</div>`;
    else if (route.nearV > 500) $('routeInfo').innerHTML += `<div class="nearBox">המסלול עובר ליד כפרים ערביים (${fmtDist(route.nearV)})</div>`;
    const warn = [];
    if (route.toll > 50) warn.push('המסלול כולל כביש אגרה');
    { const n = route.alerts.filter((a) => a.type === 1 || a.type === 4).length; if (n) warn.push(n === 1 ? 'מצלמת אכיפה אחת בדרך' : n + ' מצלמות אכיפה בדרך'); }
    if (warn.length) $('routeInfo').innerHTML += `<div class="warn">${warn.join(' · ')}</div>`;
  }
  function renderAlts() {
    const el = $('altList'), alts = state.alts, fastest = alts[0].time;
    el.innerHTML = '';
    alts.forEach((r, i) => {
      const b = document.createElement('button');
      b.className = 'altBtn' + (r === state.route ? ' on' : '');
      const diff = Math.round((r.time - fastest) / 60);
      const tags = [];
      if (r.toll > 50) tags.push('אגרה'); if (r.areaA > 50) tags.push('⚠ שטח A'); else if (r.areaB > 50) tags.push('⚠ שטח B'); else if (r.nearV > 500) tags.push('ליד כפרים ערביים');
      b.innerHTML = `<span class="altTime">${fmtTime(r.time)}</span>` +
        `<span class="altSub">${i === 0 ? 'הכי מהיר' : '+' + Math.max(1, diff) + ' דק\''} · ${fmtDist(r.length)}</span>` +
        `<span class="altVia">${r.via ? escapeHtml(viaText(r.via)) : 'מסלול ' + (i + 1)}${tags.length ? ' · ' + tags.join(', ') : ''}</span>`;
      b.onclick = () => { showRouteInfo(r); renderAlts(); requestDraw(); };
      el.appendChild(b);
    });
    show(el);
  }
  function mergedBox(rs) {
    // מסלול "מדומה" שמכיל את כל הנקודות, רק כדי להתאים את התצוגה
    const pts = []; for (const r of rs) for (let i = 0; i < r.pts.length; i += 8) pts.push(r.pts[i]);
    return { pts };
  }
  function renderDetails(p) {
    const el = $('destDetails'); el.innerHTML = '';
    if (!p || !p.det) { hide(el); return; }
    const d = p.det, rows = [];
    if (d.br) rows.push(['רשת', d.br]);
    if (d.ko) rows.push(['כשרות', d.ko]);
    if (d.ad) rows.push(['כתובת', d.ad]);
    if (d.ph) rows.push(['טלפון', d.ph]);
    if (d.oh) {
      const st = openState(d.oh);
      if (st) { rows.push(['עכשיו', st.short]); rows.push(['שעות', ohLines(st.wk).join('\n')]); }
      else rows.push(['שעות', d.oh]);
    }
    for (const [k, v] of rows) {
      const row = document.createElement('div'); row.className = 'det';
      const a = document.createElement('span'); a.textContent = k;
      const b = document.createElement('span'); b.textContent = v;
      if (k === 'עכשיו') b.className = /^פתוח/.test(v) ? 'open' : 'closed';
      row.append(a, b); el.appendChild(row);
    }
    rows.length ? show(el) : hide(el);
  }
  function fitRoute(r) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of r.pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    cam.rot = 0; camYFrac = 0.42;
    cam.x = (x0 + x1) / 2; cam.y = (y0 + y1) / 2;
    cam.scale = clampScale(Math.min((W - 80) / Math.max(50, x1 - x0), (H * 0.55) / Math.max(50, y1 - y0)));
  }
  const isFav = (d) => !!favOf(d);
  function favOf(d) { const lon = toLon(d.x), lat = toLat(d.y); return getFavs().find((f) => sameSpot(f, { lon, lat })); }
  function syncFavBtn() {
    const f = state.dest && favOf(state.dest);
    $('favBtn').classList.toggle('saved', !!f);
    $('favBtn').setAttribute('aria-label', f ? 'שמור כ' + (f.kind === 'fav' ? (f.name || 'יעד') : KIND_LBL[f.kind]) + ' – לחיצה להסרה' : 'הוספה ליעדים שמורים');
  }
  let saveKind = null;
  $('favBtn').onclick = () => {
    const d = state.dest; if (!d) return;
    const f = favOf(d);
    if (f) { // כבר שמור – לחיצה מסירה
      // הסרה בטעות בלחיצה אחת – לכן שואלים קודם
      askConfirm(`להסיר את "${f.name || KIND_LBL[f.kind]}" מהיעדים השמורים?`, 'הסר', () => {
        setFavs(getFavs().filter((x) => !(x.kind === f.kind && sameSpot(x, f)))); syncFavBtn(); renderFavs(); // משווים לפי מקום וסוג, לא לפי אותו עותק
        toast(`"${f.name || KIND_LBL[f.kind]}" הוסר מהיעדים השמורים`);
      }); return;
    }
    saveKind = null; $('saveName').value = ''; hide($('saveName')); $('saveOk').disabled = true;
    for (const b of document.querySelectorAll('.kindBtn')) b.classList.remove('on');
    hide($('destActions')); show($('saveSheet'));
  };
  for (const b of document.querySelectorAll('.kindBtn')) b.onclick = () => {
    saveKind = b.dataset.kind;
    for (const o of document.querySelectorAll('.kindBtn')) o.classList.toggle('on', o === b);
    $('saveOk').disabled = false;
    if (saveKind === 'fav') { show($('saveName')); $('saveName').value = $('saveName').value || state.dest.title; $('saveName').select(); }
    else hide($('saveName'));
  };
  const closeSave = () => { hide($('saveSheet')); show($('destActions')); };
  $('saveCancel').onclick = closeSave;
  $('saveOk').onclick = () => {
    const d = state.dest; if (!d || !saveKind) return;
    let favs = getFavs();
    if (saveKind !== 'fav') favs = favs.filter((f) => f.kind !== saveKind); // בית אחד ועבודה אחת
    const name = saveKind === 'fav' ? ($('saveName').value.trim() || d.title) : '';
    favs.unshift({ kind: saveKind, name, title: d.title, lon: toLon(d.x), lat: toLat(d.y) });
    setFavs(favs.slice(0, 40)); closeSave(); syncFavBtn(); renderFavs();
    toast(saveKind === 'fav' ? `נשמר: ${name}` : `נשמר בתור ${KIND_LBL[saveKind]}`);
  };
  $('cancelDest').onclick = clearDest;
  function goHome() {
    if (state.nav) return;
    clearDest(); state.pick = null; hide($('pointMenu')); hide($('menu'));
    input.value = ''; hide($('clearSearch'));
    if (state.me) { cam.x = state.me.x; cam.y = state.me.y; }
    cam.rot = 0; camYFrac = 0.5; requestDraw();
    input.focus();
  }
  $('homeBtn').onclick = goHome;
  function clearDest() {
    state.dest = null; state.route = null; state.alts = null; hide($('destCard')); document.body.classList.remove('hasCard'); camYFrac = 0.5; requestDraw();
  }
  $('pmNav').onclick = () => { const p = state.pick; const near = nearestSegment(p.x, p.y, 400); selectDest({ x: p.x, y: p.y, title: near && WAYS[near.way].name ? NAMES[WAYS[near.way].name] : 'נקודה במפה', sub: 'נקודה שנבחרה במפה' }); };
  $('pmStart').onclick = () => { const p = state.pick; state.me = { x: p.x, y: p.y, heading: state.me ? state.me.heading : 0, src: 'manual' }; state.pick = null; hide($('pointMenu')); document.body.classList.remove('hasCard'); toast('המיקום עודכן ידנית'); requestDraw(); };
  $('pmClose').onclick = () => { state.pick = null; hide($('pointMenu')); document.body.classList.remove('hasCard'); requestDraw(); };

  // ---------- ניווט ----------
  $('goBtn').onclick = startNav;
  // אזורים מסוכנים לישראלים: שטח A (וחברון H1, עזה) – אסור; שטח B – מסוכן
  function dangerText(r) {
    if (r.destDanger === 'A') return 'היעד נמצא בשטח A – הכניסה אסורה לישראלים ומסכנת חיים';
    if (r.destDanger === 'B') return 'היעד נמצא בשטח B – אזור מסוכן לישראלים';
    if (r.areaA > 50) return 'המסלול עובר בשטח A – הכניסה אסורה לישראלים ומסכנת חיים';
    if (r.areaB > 50) return 'המסלול עובר בשטח B – אזור מסוכן לישראלים';
    return null;
  }
  function startNav() {
    if (!state.route) return;
    const danger = dangerText(state.route);
    if (danger && !confirm(danger + '.\n\nלהתחיל ניווט בכל זאת?')) return;
    state.alts = null; state.navAlts = null; hide($("altList"));
    const recents = store.get('recents', []).filter((r) => r.title !== state.dest.title);
    recents.unshift({ title: state.dest.title, lon: toLon(state.dest.x), lat: toLat(state.dest.y) }); store.set('recents', recents.slice(0, 8));
    state.nav = { along: 0, idx: 0, off: 0, spoken: new Set(), next: null, rerouting: false };
    state.follow = true;
    hide($('destCard')); hide($('searchBar')); hideResults(); hide($('toast'));
    show($('navBanner')); show($('navBottom')); show($('speedBox'));
    document.body.classList.remove('hasCard'); document.body.classList.add('navigating');
    // נסיעת הדגמה רק כשבחרו בה, או בתצוגה בדפדפן; באפליקציה המותקנת לעולם לא "נוסעים" לבד – מחכים ל-GPS
    const nativeApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    if (opts.sim || (!state.gpsOk && !nativeApp)) startSim();
    else if (!state.gpsOk) toast('מחפש לוויינים – הניווט יתחיל כשיתקבל מיקום');
    keepAwake(true);
    saveActiveNav();
    speak(state.route.maneuvers[0] ? 'מתחילים. ' + state.route.maneuvers[0].text : 'מתחילים', [33]); holdUntil = Date.now() + 1800; updateNav();
  }
  // הניווט הפעיל נשמר, כדי שאם האפליקציה נסגרה באמצע נסיעה אפשר יהיה להמשיך
  function saveActiveNav() {
    if (!state.nav || !state.route) return;
    const fin = state.via && !state.via.arrived ? state.via.final : state.route.dest;
    const st = state.via && !state.via.arrived ? state.via.stop : null;
    const pack = (d) => d && { title: d.title, sub: d.sub || '', lon: toLon(d.x), lat: toLat(d.y) };
    store.set('activeNav', { t: Date.now(), dest: pack(fin), stop: pack(st) });
  }
  function stopNav() {
    store.set('activeNav', null);
    stopSim(); state.focus = null; hide($('stepFocus')); state.nav = null; state.navAlts = null; hide($('navAlts')); clearDest(); keepAwake(false); hide(stepsEl); hide(drawer); state.via = null; state.navSearch = false; hide($('alertChip')); hide($('speedSign')); hide($('speedBox')); hide($('nextChip'));
    hide($('navBanner')); hide($('navBottom')); show($('searchBar'));
    document.body.classList.remove('navigating'); cam.rot = 0; camYFrac = 0.5; requestDraw();
  }
  // מסך דלוק בזמן נסיעה (באפליקציה המותקנת הוא דלוק תמיד; בדפדפן – דרך Wake Lock)
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* לא נתמך – ממשיכים */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.nav) keepAwake(true); });
  // ---------- מגירת אפשרויות בזמן נסיעה ----------
  const drawer = $('navDrawer');
  const setLbl = (id, t) => { $(id).querySelector('.dLbl').textContent = t; };
  function syncDrawer() {
    const sm = opts.sound || 'voice';
    setLbl('dVoice', sm === 'voice' ? 'קול' : sm === 'alerts' ? 'התראות' : 'שקט');
    const ICO = { voice: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
      alerts: 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zM10 19a2 2 0 0 0 4 0',
      mute: 'M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6' };
    $('dVoice').querySelector('.dIco').innerHTML = `<svg viewBox="0 0 24 24"><path d="${ICO[sm]}"/></svg>`;
    $('dVoice').classList.toggle('on', sm !== 'voice');
    setLbl('dOverview', state.follow ? 'לראות את כל המסלול' : 'לחזור לתצוגת נסיעה');
    $('dParking').disabled = !PLACES.some((p) => p.type === 'parking');
    $('dFuel').disabled = !PLACES.some((p) => p.type === 'fuel');
    $('dShul').disabled = !PLACES.some((p) => p.type === 'synagogue');
    { const [la, ln] = hereLatLng(), nx = upcomingZmanim(la, ln)[0]; $('dZmanimLbl').textContent = nx ? nx[0] + ' ' + hhmm(nx[1]) : 'לפי המקום שלך'; }
  }
  const openDrawer = () => { if (state.navSearch) endNavSearch(); syncDrawer(); hide($('stepsPanel')); show($('navShade')); show(drawer); };
  const closeDrawer = () => { hide(drawer); hide($('navShade')); };
  $('navShade').onclick = closeDrawer;
  // ---------- סגירת חלונות: בנגיעה במפה או בכפתור "אחורה" ----------
  // byMap: נגיעה במפה – לא סוגרת את ההגדרות ולא את כרטיס היעד (נגיעה שם בוחרת נקודה אחרת)
  $('viaChip').onclick = (e) => {
    e.stopPropagation(); // לא לפתוח את תפריט הנסיעה שמתחת
    if (!state.via || state.via.arrived) return;
    askConfirm('לבטל את העצירה ב' + state.via.stop.title + '?', 'בטל עצירה', () => { const fin = state.via.final; state.via = null; navigateTo(fin, false); });
  };
  const isOpen = (id) => { const el = $(id); return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0; }; // באמת מוצג על המסך
  function closeTopPanel(byMap) {
    if (isOpen('confirmBox')) { closeConfirm(); return true; }
    if (!byMap && isOpen('menu')) { $('closeMenu').click(); return true; }
    if (isOpen('zmanimPanel')) { hide($('zmanimPanel')); return true; }
    if (isOpen('navDrawer')) { closeDrawer(); return true; }
    if (isOpen('navAlts')) { $('navAltsClose').click(); return true; }
    if (state.focus) { endFocus(); return true; }
    if (isOpen('stepsPanel')) { hide($('stepsPanel')); return true; }
    if (isOpen('saveSheet')) { closeSave(); return true; }
    if (isOpen('results')) { hideResults(); return true; }
    if (isOpen('pointMenu')) { $('pmClose').click(); return true; }
    if (!byMap && state.navSearch) { endNavSearch(); return true; }
    if (!byMap && !state.nav && isOpen('destCard')) { clearDest(); return true; }
    return false;
  }
  let confirmAct = null, noAct = null, countT = null;
  function askConfirm(text, yesLabel, act) {
    $('confirmText').textContent = text; $('confirmSub').textContent = ''; hide($('confirmSub'));
    $('confirmYes').textContent = yesLabel; $('confirmYes').className = 'bigBtn danger';
    $('confirmNo').textContent = 'המשך'; confirmAct = act; noAct = null;
    show($('confirmShade')); show($('confirmBox'));
  }
  // שתי אפשרויות; אם לא עונים – האפשרות השנייה נבחרת לבד אחרי sec שניות (רואים ספירה לאחור)
  function askChoice(title, sub, a, b, sec) {
    $('confirmText').textContent = title; $('confirmSub').textContent = sub; show($('confirmSub'));
    $('confirmNo').textContent = a.label; noAct = a.act;
    $('confirmYes').className = 'bigBtn primary'; confirmAct = b.act;
    let left = sec; const paint = () => { $('confirmYes').textContent = b.label + ' (' + left + ')'; };
    paint(); show($('confirmShade')); show($('confirmBox'));
    clearInterval(countT);
    countT = setInterval(() => { left--; if (left <= 0) { const f = confirmAct; closeConfirm(); if (f) f(); } else paint(); }, 1000);
  }
  function closeConfirm() { clearInterval(countT); countT = null; hide($('confirmShade')); hide($('confirmBox')); confirmAct = null; noAct = null; }
  $('confirmNo').onclick = () => { const a = noAct; closeConfirm(); if (a) a(); };
  $('confirmShade').onclick = closeConfirm;
  $('confirmYes').onclick = () => { const a = confirmAct; closeConfirm(); if (a) a(); };
  // כפתור "אחורה" של אנדרואיד: קודם סוגר חלון פתוח; בזמן ניווט שואל אם לעצור; אחרת שואל אם לצאת
  function onBack() {
    if (closeTopPanel(false)) return;
    if (state.nav) { askConfirm('לעצור את הניווט?', 'עצור ניווט', () => stopNav()); return; }
    askConfirm('לצאת מהאפליקציה?', 'יציאה', () => {
      try { const AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; if (AppP) AppP.exitApp(); } catch (e) { /* */ }
    });
  }
  try { const AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; if (AppP) AppP.addListener('backButton', onBack); } catch (e) { /* */ }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') onBack(); }); // לבדיקה במחשב
  $('navBottom').addEventListener('click', openDrawer);
  $('moreBtn').onclick = openDrawer;
  $('dStop').onclick = () => { closeDrawer(); stopNav(); };
  $('dZmanim').onclick = () => { closeDrawer(); $('sunChip').click(); };
  $('dSettings').onclick = () => { closeDrawer(); $('menuBtn').click(); };
  // החלקה למעלה על הפס התחתון פותחת את המגירה
  let swipeY = null;
  $('navBottom').addEventListener('pointerdown', (e) => { swipeY = e.clientY; });
  $('navBottom').addEventListener('pointerup', (e) => { if (swipeY != null && swipeY - e.clientY > 30) openDrawer(); swipeY = null; });
  $('drawerX').onclick = closeDrawer;
  // גרירה למטה של הידית/הכותרת סוגרת את המגירה – עובד גם במסך מגע
  // (הכותרת לא "גוללת", כך שהדפדפן לא בולע את התנועה)
  function sheetDrag(sheet, grabs, onClose) {
    let y0 = null, dy = 0, id = null;
    for (const g of grabs) {
      g.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        y0 = e.clientY; dy = 0; id = e.pointerId; g.setPointerCapture(id);
        sheet.style.transition = 'none';
      });
      g.addEventListener('pointermove', (e) => {
        if (y0 == null || e.pointerId !== id) return;
        dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)`;
      });
      const end = () => {
        if (y0 == null) return;
        y0 = null; sheet.style.transition = 'transform .18s ease-out';
        if (dy > 50) { sheet.style.transform = 'translateY(100%)'; setTimeout(() => { onClose(); sheet.style.transform = ''; sheet.style.transition = ''; }, 170); }
        else { sheet.style.transform = ''; if (dy < 6) onClose(); } // נגיעה בידית – גם סוגרת
      };
      g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
    }
  }
  // לחיצה עוברת בין המצבים: קול מלא → התראות בלבד → שקט → קול מלא
  $('dVoice').onclick = () => {
    const order = ['voice', 'alerts', 'mute'], cur = opts.sound || 'voice';
    const mode = order[(order.indexOf(cur) + 1) % 3];
    setSound(mode); toast(mode === 'voice' ? 'קול מלא – הנחיות והתראות' : mode === 'alerts' ? 'התראות בלבד – בלי הנחיות פנייה' : 'שקט – בלי קול ובלי צלילים'); closeDrawer();
  };
  for (const b of document.querySelectorAll('.sndSeg button')) b.onclick = () => setSound(b.dataset.snd);
  setSound(opts.sound);
  // ---------- מסלולים נוספים / חישוב מחדש באמצע נסיעה ----------
  function remainingTime(r, nav) {
    const i = Math.min(nav.idx, r.cumT.length - 1);
    return Math.max(0, r.time - r.cumT[i]);
  }
  function applyNewRoute(r, msg) {
    const nav = state.nav;
    state.route = r; nav.along = 0; nav.idx = 0; nav.off = 0; nav.spoken = new Set();
    toast(msg); speak(msg, [32]); updateNav(); requestDraw();
  }
  function closeNavAlts() {
    state.navAlts = null; hide($('navAlts'));
    state.follow = true; followCam(); requestDraw();
  }
  $('dRoutes').onclick = () => {
    closeDrawer();
    if (!state.nav || !state.route) return;
    if (!state.me) { toast('אין עדיין מיקום GPS – אי אפשר לחשב מכאן'); return; }
    const dest = state.route.dest, cur = state.route, nav = state.nav;
    const fresh = computeRoute(state.me, dest, state.me.heading);
    if (!fresh) { toast('לא נמצא מסלול מהמקום הנוכחי'); return; }
    // מסלול שכמעט זהה לנוכחי לא מוצג פעמיים
    const curKeys = new Set((cur.edges || []).map(edgeKey));
    const alts = alternatives(state.me, dest, state.me.heading, fresh, cur.edges).filter((r) => {
      let sh = 0; for (const e of r.edges) if (curKeys.has(edgeKey(e))) sh += eLen[e];
      return sh / (routeEdgeLen(r) || 1) < 0.8;
    });
    const curLeft = remainingTime(cur, nav);
    state.navAlts = [cur, ...alts];
    const el = $('navAltList'); el.innerHTML = '';
    const card = (r, title, sub, onPick, on) => {
      const b = document.createElement('button'); b.className = 'altBtn wide' + (on ? ' on' : '');
      b.innerHTML = `<span class="altTime"></span><span class="altSub"></span><span class="altVia"></span>`;
      b.children[0].textContent = title; b.children[1].textContent = sub;
      b.children[2].textContent = r.via ? viaText(r.via) : '';
      b.onclick = onPick; el.appendChild(b);
    };
    card(cur, fmtTime(curLeft), 'המסלול הנוכחי', closeNavAlts, true);
    alts.forEach((r, i) => {
      const diff = Math.round((r.time - curLeft) / 60);
      const tags = []; if (r.toll > 50) tags.push('אגרה'); if (r.areaA > 50) tags.push('⚠ שטח A'); else if (r.areaB > 50) tags.push('⚠ שטח B'); else if (r.nearV > 500) tags.push('ליד כפרים ערביים');
      const sub = (diff <= -1 ? `חוסך ${-diff} דק'` : diff >= 1 ? `+${diff} דק'` : 'אותו זמן') + ' · ' + fmtDist(r.length) + (tags.length ? ' · ' + tags.join(', ') : '');
      card(r, fmtTime(r.time), (i === 0 && r === fresh ? 'הכי מהיר מכאן · ' : '') + sub, () => {
        state.navAlts = null; hide($('navAlts'));
        state.follow = true; applyNewRoute(r, 'עוברים למסלול החדש'); followCam();
      }, false);
    });
    const best = alts[0];
    $('navAltsNote').textContent = best && best.time < curLeft - 120 ? `נמצא מסלול מהיר יותר ב-${Math.round((curLeft - best.time) / 60)} דק'` : 'המסלול הנוכחי טוב';
    state.follow = false; state.autoBack = 0; fitRoute(mergedBox(state.navAlts)); show($('navAlts')); requestDraw();
  };
  $('navAltsClose').onclick = closeNavAlts;
  $('dOverview').onclick = () => {
    closeDrawer();
    if (state.follow) { state.follow = false; state.autoBack = 0; if (state.via && !state.via.arrived && state.via.leg2) fitRoute(mergedBox([state.route, state.via.leg2])); else fitRoute(state.route); toast('תצוגת כל המסלול. לחיצה על ◎ או על כפתור המרכז מחזירה לנסיעה'); }
    else { state.follow = true; followCam(); }
    requestDraw();
  };
  $('dSteps').onclick = () => { closeDrawer(); renderSteps(); show($('stepsPanel')); };

  // יעד חדש בלי לעצור את הניווט
  $('dSearch').onclick = () => {
    closeDrawer(); state.navSearch = true;
    hide($('navBanner')); show($('searchBar')); input.value = ''; hide($('clearSearch'));
    input.focus(); homeResults();
  };
  function endNavSearch() {
    if (!state.navSearch) return;
    state.navSearch = false; hideResults(); input.blur(); hide($('searchBar')); show($('navBanner'));
  }
  $('map').addEventListener('pointerdown', () => { if (state.navSearch) endNavSearch(); });
  function navigateTo(r, via) {
    endNavSearch();
    const start = state.me || currentStart();
    const route = computeRoute(start, { x: r.x, y: r.y, title: r.title, sub: r.sub || '' }, start.heading);
    if (!route) { toast('לא נמצא מסלול ליעד הזה'); return; }
    if (via) {
      // עצירה בדרך: המסלול עד העצירה, ומשם – ההמשך ליעד הסופי (מוצג על המפה וברשימת הצעדים)
      const final = state.via ? state.via.final : state.route.dest;
      const leg2 = computeRoute({ x: r.x, y: r.y, heading: null, speed: 0 }, final, null);
      state.via = { final, stop: { x: r.x, y: r.y, title: r.title }, leg2 };
    } else state.via = null;
    state.dest = { x: r.x, y: r.y, title: r.title, sub: r.sub || '' };
    state.route = route; Object.assign(state.nav, { along: 0, idx: 0, off: 0, spoken: new Set() });
    state.follow = true; if (state.sim) state.sim.s = 0;
    updateNav(); speak((via ? 'עצירה בדרך: ' : 'מסלול חדש: ') + r.title + '. ' + (route.maneuvers[0] ? route.maneuvers[0].text : ''), [33]);
    toast((via ? 'עצירה בדרך: ' : 'יעד חדש: ') + r.title + ' · ' + fmtTime(route.time));
    saveActiveNav();
  }
  // תחנות דלק לאורך המסלול שעוד לפנינו
  $('dFuel').onclick = () => alongRoute('fuel', 800, 'אין תחנות דלק ליד המסלול');
  $('dShul').onclick = () => alongRoute('synagogue', 600, 'אין בתי כנסת ליד המסלול');
  function alongRoute(type, maxOff, emptyMsg) {
    closeDrawer();
    const r = state.route, nav = state.nav; if (!r) return;
    const list = [];
    for (const p of PLACES) {
      if (p.type !== type) continue;
      let best = null;
      for (let i = Math.max(0, nav.idx); i < r.pts.length - 1; i += 1) {
        const a = r.pts[i], b = r.pts[i + 1];
        if (Math.abs(a.x - p.x) > 3000 || Math.abs(a.y - p.y) > 3000) continue;
        const q = projSeg(p.x, p.y, a.x, a.y, b.x, b.y);
        if (q.d < maxOff && (!best || q.d < best.d)) best = { d: q.d, s: r.cum[i] + q.t * (r.cum[i + 1] - r.cum[i]) };
      }
      if (best && best.s > nav.along) list.push(Object.assign(placeResult(p, 0), { ahead: best.s - nav.along, off: best.d }));
    }
    list.sort((a, b) => a.ahead - b.ahead);
    const out = list.slice(0, 12).map((x) => Object.assign(x, { sub: `בעוד ${fmtDist(x.ahead)} · ${fmtDist(x.off)} מהמסלול`, via: true }));
    state.navSearch = true; hide($('navBanner'));
    renderResults(out.length ? out : [], null);
    if (!out.length) resultsEl.innerHTML = `<div class="res"><div><div class="t">${emptyMsg}</div><div class="s">לחיצה על המפה לחזרה</div></div></div>`;
  }
  // חניונים ליד היעד
  $('dParking').onclick = () => {
    closeDrawer();
    const d = state.route && state.route.dest; if (!d) return;
    const out = PLACES.filter((p) => p.type === 'parking' && Math.hypot(p.x - d.x, p.y - d.y) < 1200)
      .map((p) => Object.assign(placeResult(p, 0), { d: Math.hypot(p.x - d.x, p.y - d.y) }))
      .sort((a, b) => a.d - b.d).slice(0, 12).map((x) => Object.assign(x, { sub: fmtDist(x.d) + ' מהיעד' }));
    state.navSearch = true; hide($('navBanner'));
    renderResults(out, null);
    if (!out.length) resultsEl.innerHTML = '<div class="res"><div><div class="t">לא נמצאו חניונים ליד היעד</div><div class="s">לחיצה על המפה לחזרה</div></div></div>';
  };

  function onPosition(p) {
    // p: {x, y, heading, speed, src}
    if (!isFinite(p.x) || !isFinite(p.y)) return; // קריאה פגומה – לא מאבדים את החץ
    if (!isFinite(p.heading)) p.heading = state.me && isFinite(state.me.heading) ? state.me.heading : 0;
    if (p.speed != null && !isFinite(p.speed)) p.speed = null;
    state.me = p;
    if (state.nav && !state.follow && !state.focus && state.autoBack && Date.now() > state.autoBack) { state.follow = true; state.autoBack = 0; }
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
    // יציאה מהמסלול: רחוק מדי, או נוסעים בכיוון אחר מהכביש של המסלול
    const a = r.pts[best.i], b = r.pts[best.i + 1];
    const segB = bearing(a.x, a.y, b.x, b.y);
    const hDiff = me.heading == null ? 0 : Math.abs(((me.heading - segB) % 360 + 540) % 360 - 180);
    const moving = (me.speed || 0) > 3;
    const off = best.d > 45 || (best.d > 20 && moving && hDiff > 50);
    if (off && me.src !== 'sim') {
      state.snap = null;
      const now = performance.now();
      if (!nav.offSince) nav.offSince = now;
      if ((now - nav.offSince > (moving && hDiff > 50 ? 700 : 1200) || best.d > 90) && !nav.rerouting) { nav.offSince = 0; reroute(); }
      return;
    }
    nav.offSince = 0; nav.off = 0;
    // קפיצת GPS קדימה (למשל ליד צומת, כשעומדים ברמזור): לא מתקדמים יותר ממה שהרכב באמת יכול לנסוע
    const tNow = performance.now(), first = !nav.lastT, dtS = first ? 1 : Math.min(3, (tNow - nav.lastT) / 1000);
    nav.lastT = tNow;
    // רק כשעומדים או זוחלים (רמזור, פקק); בנסיעה רגילה לא מגבילים
    const slow = (me.speed || 0) < 3, maxAdv = (me.speed || 0) * dtS * 1.4 + 1.5 * Math.max(0.05, dtS);
    let clamped = false;
    if (!first && slow && me.src === 'gps' && nav.along > 0 && best.along - nav.along > maxAdv && best.along - nav.along < 250) {
      best.along = nav.along + maxAdv; clamped = true;
      while (best.i > 0 && r.cum[best.i] > best.along) best.i--;
      while (best.i < r.pts.length - 2 && r.cum[best.i + 1] < best.along) best.i++;
    }
    if (best.along > nav.along) { nav.along = best.along; nav.idx = best.i; }
    // הרכב מוצג על הכביש עצמו (ולא בסטייה של כמה מטרים של ה-GPS)
    if (clamped || nav.idx !== best.i) {
      const i = nav.idx, A = r.pts[i], B = r.pts[i + 1], L = Math.max(0.01, r.cum[i + 1] - r.cum[i]), t = Math.max(0, Math.min(1, (nav.along - r.cum[i]) / L));
      state.snap = { x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, heading: bearing(A.x, A.y, B.x, B.y), speed: me.speed, src: 'gps' };
    } else if (best.d < 25 && me.src === 'gps') {
      const q = projSeg(me.x, me.y, a.x, a.y, b.x, b.y);
      state.snap = { x: q.x, y: q.y, heading: segB, speed: me.speed, src: 'gps' };
    } else state.snap = null;
    updateNav();
  }
  // חזרה מהירה למסלול: מחפשים רק בסביבה הקרובה את הדרך הכי טובה לחזור למסלול
  // בטווח של כמה ק"מ קדימה. זה לוקח אלפיות שנייה במקום חיפוש בכל הארץ.
  function rejoinRoute(from, heading, old, idx) {
    turnHeading = (from.speed || 0) > 2 && heading != null ? heading : null;
    const s = nearestSegment(from.x, from.y, 300, drivable, (from.speed || 0) > 2 ? heading : null);
    if (!s) return null;
    const sp = onPiece(s), sw = WAYS[s.way];
    const targets = new Map();
    const startAlong = old.cum[Math.min(idx, old.cum.length - 1)];
    let remMin = Infinity;
    for (let i = idx + 1; i < old.pts.length; i++) {
      if (old.cum[i] - startAlong > 6000) break;
      const n = old.pts[i].node;
      if (n >= 0 && !targets.has(n)) { const rem = old.time - old.cumT[i]; targets.set(n, { i, rem }); remMin = Math.min(remMin, rem); }
    }
    if (!targets.size) return null;
    sgen++;
    const heap = new Heap(), seedFrom = new Map();
    let pen = [0, 0];
    if (heading != null) {
      const segB = Math.atan2(X[s.g + 1] - X[s.g], Y[s.g + 1] - Y[s.g]) * 180 / Math.PI;
      const diff = Math.abs(((heading - segB) % 360 + 540) % 360 - 180);
      const ut = (from.speed || 0) > 2 ? 900 : 60; // בנסיעה: אסור להתחיל בפרסה באמצע הרחוב
      pen = diff < 90 ? [0, ut] : [ut, 0];
    }
    const seed = (n, cost, dir) => { if (cost < gget(n)) { gset(n, cost, -2); seedFrom.set(n, dir); heap.push(cost, n); } };
    if (sw.oneway !== -1) seed(sp.B, edgeCost(sp.len - sp.at, sw) + pen[0], 'B');
    if (sw.oneway !== 1) seed(sp.A, edgeCost(sp.at, sw) + pen[1], 'A');
    let best = Infinity, bestNode = -1, popped = 0;
    while (heap.size) {
      const u = heap.pop(), gu = heap.lastKey;
      if (gu > gget(u) + 1e-6) continue;
      if (gu >= best || ++popped > 60000) break;
      const tg = targets.get(u);
      if (tg) { const c = gu + tg.rem - remMin; if (c < best) { best = c; bestNode = u; } }
      const pe = pget(u), deg = eOff[u + 1] - eOff[u];
      for (let e = eOff[u]; e < eOff[u + 1]; e++) {
        if (pe >= 0 && deg > 1 && edgeKey(e) === edgeKey(pe)) continue; // בלי פרסה בצומת
        const v = eTo[e], c = gu + edgeCost(eLen[e], WAYS[eWay[e]]) * eSlow[e] + junctionCost(u) + turnCost(pe, e);
        if (c < gget(v)) { gset(v, c, e); heap.push(c, v); }
      }
    }
    if (bestNode < 0) return null;
    const edges = []; let n = bestNode;
    while (pget(n) >= 0) { const e = pget(n); edges.push(e); n = eGs[e] >= 0 ? S.gNode[eGs[e]] : -1; }
    edges.reverse();
    const pts = [{ x: s.x, y: s.y, node: -1, way: s.way }];
    const pushG = (g) => pts.push(gPt(g));
    if (seedFrom.get(n) === 'B') for (let g = s.g + 1; g <= sp.g1; g++) pushG(g);
    else for (let g = s.g; g >= sp.g0; g--) pushG(g);
    for (const e of edges) {
      const a = eGs[e], b = eGe[e], step = b > a ? 1 : -1;
      pts[pts.length - 1].way = eWay[e];
      for (let g = a + step; step > 0 ? g <= b : g >= b; g += step) pushG(g);
    }
    // ומשם – ההמשך של המסלול הקיים
    const t = targets.get(bestNode);
    pts[pts.length - 1].way = old.pts[t.i].way;
    for (let i = t.i + 1; i < old.pts.length; i++) pts.push(old.pts[i]);
    const r = buildRoute(pts, old.dest);
    r.edges = edges.concat(old.edges || []);
    r.rejoined = true;
    return r;
  }
  function reroute(forced) {
    const nav = state.nav; nav.rerouting = true;
    if (!forced) { // הנהג יודע מיד שסטה מהדרך – צליל והודעה בולטת, ואז מסלול חדש
      offRouteChime();
      const t = $('toast'); t.classList.add('off'); toast('סטית מהמסלול – מחשב דרך חדשה', 3500);
      clearTimeout(reroute.t); reroute.t = setTimeout(() => t.classList.remove('off'), 3600);
    }
    // קודם חזרה מהירה למסלול; חיפוש מלא רק כשאין דרך לחזור או כשהעדפות המסלול השתנו
    // אם כבר חזרנו למסלול לפני רגע והנהג שוב סטה – כנראה הוא בוחר דרך אחרת: חישוב מלא
    const now = Date.now(), again = nav.lastReroute && now - nav.lastReroute < 45000;
    nav.lastReroute = now;
    let r = forced || again ? null : rejoinRoute(state.me, state.me.heading, state.route, nav.idx);
    if (!r) r = computeRoute(state.me, state.route.dest, state.me.heading);
    nav.rerouting = false;
    if (!r) { toast('לא נמצא מסלול חלופי'); return; }
    state.route = r; nav.along = 0; nav.idx = 0; nav.off = 0; nav.offSince = 0; nav.spoken = new Set(); state.snap = null; nav.lastT = 0;
    if (forced) { toast('מסלול עודכן'); speak('מחשב מסלול מחדש', [32]); }
    else setTimeout(() => speak('סטית מהמסלול. מחשב מסלול חדש', [32], true), 600); // אחרי הצליל
    updateNav();
    // חזרה מהירה למסלול הישן לא תמיד הכי טובה: מחשבים ברקע מסלול מלא מהמקום הנוכחי
    // ואם הוא מהיר יותר – עוברים אליו (בלי לשלוח לחזור אחורה)
    if (r.rejoined) {
      const mine = r;
      setTimeout(() => {
        if (state.route !== mine || !state.nav || !state.me) return;
        const full = computeRoute(state.me, mine.dest, state.me.heading);
        if (full && state.route === mine && full.time < mine.time - 20) {
          state.route = full; nav.along = 0; nav.idx = 0; nav.off = 0; nav.offSince = 0; nav.spoken = new Set(); state.snap = null; nav.lastT = 0;
          toast('נמצא מסלול מהיר יותר'); updateNav();
        }
      }, 50);
    }
  }
  // סמל פנייה לפי הזווית האמיתית בצומת (ולא סמל קבוע לכל סוג)
  function iconSvg(m) {
    const f = (v) => v.toFixed(1);
    const head = (x, y, ang) => { // ראש חץ בכיוון ang (מעלות, 0 = למעלה, חיובי = ימינה)
      const a1 = (ang + 150) * Math.PI / 180, a2 = (ang - 150) * Math.PI / 180, L = 16;
      return `M${f(x + L * Math.sin(a1))} ${f(y - L * Math.cos(a1))}L${f(x)} ${f(y)}L${f(x + L * Math.sin(a2))} ${f(y - L * Math.cos(a2))}`;
    };
    let body;
    if (m.type === 'roundabout' && m.angle != null) {
      // תנועה בכיכר נגד כיוון השעון; כניסה מלמטה, יציאה בזווית האמיתית
      const cx = 50, cy = 46, r = 17;
      const P = (t) => [cx + r * Math.sin(t * Math.PI / 180), cy - r * Math.cos(t * Math.PI / 180)];
      let te = m.angle; if (te >= 179) te = -179;
      const [ex, ey] = P(te), [sx, sy] = P(180);
      const span = 180 - te, large = span > 180 ? 1 : 0;
      const ox = cx + 37 * Math.sin(te * Math.PI / 180), oy = cy - 37 * Math.cos(te * Math.PI / 180);
      body = `<circle cx="${cx}" cy="${cy}" r="${r}" stroke-opacity=".35"/>` +
        `<path d="M50 94V${f(sy)}A${r} ${r} 0 ${large} 0 ${f(ex)} ${f(ey)}L${f(ox)} ${f(oy)}"/>` +
        `<path d="${head(ox, oy, te)}"/>`;
    } else if (m.angle != null && m.type !== 'straight' && m.type !== 'arrive') {
      let a = Math.max(-170, Math.min(170, m.angle));
      if (m.type === 'uturn') {
        const side = m.angle >= 0 ? 1 : -1, x2 = 50 + side * 30;
        body = `<path d="M50 92V42a${15} ${15} 0 0 ${side > 0 ? 1 : 0} ${side * 30} 0V70"/><path d="${head(x2, 72, 180)}"/>`;
      } else {
        const L = 36, ex = 50 + L * Math.sin(a * Math.PI / 180), ey = 48 - L * Math.cos(a * Math.PI / 180);
        body = `<path d="M50 92V48L${f(ex)} ${f(ey)}"/><path d="${head(ex, ey, a)}"/>`;
      }
    } else body = ICONS[m.type] || ICONS.straight;
    return `<svg viewBox="0 0 100 100">${body}</svg>`;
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
  // ---------- רשימת הצעדים הבאים (לחיצה על הפס העליון) ----------
  const stepsEl = $('stepsPanel');
  let stepsShownAt = 0;
  $('navBanner').addEventListener('click', () => {
    if (!state.nav) return;
    if (stepsEl.classList.contains('hidden')) { renderSteps(); show(stepsEl); } else hide(stepsEl);
  });
  stepsEl.addEventListener('click', () => hide(stepsEl));
  const VIA_ICON = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="40" fill="#7B3FE4"/><rect x="36" y="30" width="9" height="40" rx="3" fill="#fff"/><rect x="55" y="30" width="9" height="40" rx="3" fill="#fff"/></svg>';
  // ההוראה האחרונה של קטע העצירה: "עצירה: שם" במקום "הגעת ליעד"
  const isViaArrive = (m) => state.via && !state.via.arrived && m.type === 'arrive';
  const mText = (m) => (isViaArrive(m) ? 'עצירה: ' + state.via.stop.title : m.text);
  function renderSteps() {
    const r = state.route, nav = state.nav; if (!r || !nav) return;
    stepsShownAt = Date.now();
    stepsEl.innerHTML = '';
    const head = document.createElement('div'); head.className = 'stepsHead';
    head.textContent = 'הצעדים הבאים · לחיצה על פנייה מציגה אותה במפה'; stepsEl.appendChild(head);
    const list = r.maneuvers.filter((m) => m.dist > nav.along + 8);
    for (const m of list) {
      const row = document.createElement('div'); row.className = 'step';
      const ic = document.createElement('span'); ic.className = 'stepIcon';
      ic.innerHTML = iconSvg(m);
      const tx = document.createElement('span'); tx.className = 'stepText'; tx.textContent = mText(m);
      const ds = document.createElement('span'); ds.className = 'stepDist'; ds.textContent = fmtDist(m.dist - nav.along);
      if (isViaArrive(m)) { row.classList.add('viaStep'); ic.innerHTML = VIA_ICON; }
      row.append(ic, tx, ds); stepsEl.appendChild(row);
      row.addEventListener('click', (e) => { e.stopPropagation(); hide(stepsEl); focusStep(list, list.indexOf(m)); });
    }
    // אחרי העצירה: ההמשך ליעד הסופי
    const v = state.via;
    if (v && !v.arrived && v.leg2) {
      const left = Math.max(0, r.length - nav.along);
      const sep = document.createElement('div'); sep.className = 'stepsHead viaHead';
      sep.textContent = 'אחרי העצירה – ממשיכים ל' + v.final.title + ' (' + fmtTime(v.leg2.time) + ')'; stepsEl.appendChild(sep);
      for (const m of v.leg2.maneuvers) {
        const row = document.createElement('div'); row.className = 'step later';
        const ic = document.createElement('span'); ic.className = 'stepIcon'; ic.innerHTML = iconSvg(m);
        const tx = document.createElement('span'); tx.className = 'stepText'; tx.textContent = m.text;
        const ds = document.createElement('span'); ds.className = 'stepDist'; ds.textContent = fmtDist(left + m.dist);
        row.append(ic, tx, ds); stepsEl.appendChild(row);
      }
    }
  }
  // הצגת פנייה מהרשימה על המפה, עם מעבר לפנייה הקודמת/הבאה
  function focusStep(list, k) {
    const r = state.route, nav = state.nav; if (!r || !nav || !list[k]) return;
    const m = list[k], p = pointAt(r, m.dist);
    state.focus = { x: p.x, y: p.y, list, k };
    state.follow = false;
    cam.x = p.x; cam.y = p.y; cam.rot = (p.hd || 0) * Math.PI / 180; camYFrac = 0.5;
    cam.scale = Math.max(cam.scale, 2.2);
    $('focusIcon').innerHTML = iconSvg(m);
    $('focusText').textContent = mText(m);
    $('focusDist').textContent = 'בעוד ' + fmtDist(Math.max(0, m.dist - nav.along));
    $('focusPrev').disabled = k === 0; $('focusNext').disabled = k === list.length - 1;
    show($('stepFocus')); requestDraw();
  }
  function endFocus() {
    if (!state.focus) return;
    state.focus = null; hide($('stepFocus'));
    if (state.nav) { state.follow = true; followCam(); } requestDraw();
  }
  $('focusPrev').onclick = () => { const f = state.focus; if (f) focusStep(f.list, f.k - 1); };
  $('focusNext').onclick = () => { const f = state.focus; if (f) focusStep(f.list, f.k + 1); };
  $('focusBack').onclick = endFocus;
  // ---------- נתיבים לפני פנייה (איפה שיש מידע במפה) ----------
  // מחזיר [{t:['l','t'], bus:true/false, ok:true/false}], משמאל לימין, או null
  function lanesFor(r, m) {
    if (!m || m.type === 'arrive' || m.type === 'roundabout' || m.v < 1) return null;
    if (m._lanes !== undefined) return m._lanes;
    m._lanes = null;
    // הכביש שלפני הצומת; אם אין עליו נתיבים – עד 300 מ' אחורה
    let lanesStr = null, forward = true;
    for (let i = m.v - 1; i >= 0 && r.cum[m.v] - r.cum[i] < 300; i--) {
      const wi = r.pts[i].way, w = WAYS[wi];
      if (!w.lanes) continue;
      // כיוון הנסיעה ביחס לציור הכביש
      const gi = (p) => { for (let g = w.g0; g < w.g1; g++) if (X[g] === p.x && Y[g] === p.y) return g; return -1; };
      const a = gi(r.pts[i]), b = gi(r.pts[i + 1]);
      if (a < 0 || b < 0 || a === b) continue;
      forward = b > a;
      const parts = {}; for (const seg of NAMES[w.lanes].split('~')) parts[seg[0]] = seg.slice(2);
      lanesStr = parts[forward ? 'F' : 'B'] || null;
      if (lanesStr) break;
    }
    if (!lanesStr) return null;
    const lanes = lanesStr.split('|').map((x) => { const bus = x.startsWith('b:'); return { t: (bus ? x.slice(2) : x).split(';'), bus, ok: false }; });
    if (lanes.length < 2 && !lanes.some((l) => l.bus)) return null;
    const WANT = {
      left: [['l', 'hl'], ['sl']], right: [['r', 'hr'], ['sr']],
      'slight-left': [['sl', 'ml'], ['l']], 'slight-right': [['sr', 'mr'], ['r']],
      straight: [['t'], ['n']], uturn: [['u'], ['l', 'hl']],
    }[m.type];
    if (!WANT) return null;
    const pick = (codes, bus) => lanes.filter((l) => l.bus === bus && l.t.some((c) => codes.includes(c)));
    let ok = [];
    for (const codes of WANT) { ok = pick(codes, false); if (ok.length) break; }
    let viaBus = false;
    if (!ok.length) for (const codes of WANT) { ok = pick(codes, true); if (ok.length) { viaBus = true; break; } } // רק מנתיב התחבורה הציבורית
    if (!ok.length) return null; // המידע לא מתאים לפנייה הזו – לא מציגים כלום, עדיף מאשר להטעות
    ok.forEach((l) => { l.ok = true; });
    const res = { lanes, viaBus };
    // לא מציגים אם כל הנתיבים מתאימים ואין נת"צ – אין מה לומר לנהג
    if (lanes.every((l) => l.ok) && !lanes.some((l) => l.bus)) return null;
    // הנחיה במילים: "בנתיב השמאלי" / "בשני הנתיבים הימניים"
    const idx = lanes.map((l, i) => (l.ok ? i : -1)).filter((i) => i >= 0), n = lanes.length, k = idx.length;
    const contiguous = idx[k - 1] - idx[0] === k - 1;
    const NUM = ['', 'ב', 'בשני ה', 'בשלושת ה', 'בארבעת ה'];
    if (contiguous && k < n && k <= 4) {
      if (idx[0] === 0) res.say = k === 1 ? 'בנתיב השמאלי' : NUM[k] + 'נתיבים השמאליים';
      else if (idx[k - 1] === n - 1) res.say = k === 1 ? 'בנתיב הימני' : NUM[k] + 'נתיבים הימניים';
      else if (k === 1 && n === 3) res.say = 'בנתיב האמצעי';
    }
    if (viaBus) res.say = 'הפנייה מנתיב התחבורה הציבורית, רק במקום המותר';
    else if (lanes.some((l) => l.bus) && !res.say) res.say = 'לא בנתיב התחבורה הציבורית';
    m._lanes = res;
    return res;
  }
  state.lanesFor = lanesFor; // לבדיקות
  const LANE_ANG = { t: 0, n: 0, sl: -40, sr: 40, l: -90, r: 90, hl: -135, hr: 135, u: -180, ml: -25, mr: 25 };
  function laneSvg(lane) {
    const paths = [...new Set(lane.t)].map((c) => {
      const a = LANE_ANG[c] == null ? 0 : LANE_ANG[c], rad = a * Math.PI / 180;
      if (c === 'u') return 'M15 30V13a5 5 0 0 0-10 0v4M2 14l3 4 3-4';
      const ex = 12 + Math.sin(rad) * 9, ey = 13 - Math.cos(rad) * 9;
      const hx = Math.sin(rad), hy = -Math.cos(rad), px = -hy, py = hx;
      return `M12 30V14L${ex.toFixed(1)} ${ey.toFixed(1)}M${(ex - hx * 4 + px * 3.5).toFixed(1)} ${(ey - hy * 4 + py * 3.5).toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}L${(ex - hx * 4 - px * 3.5).toFixed(1)} ${(ey - hy * 4 - py * 3.5).toFixed(1)}`;
    }).join('');
    return `<svg viewBox="0 0 24 32"><path d="${paths}"/></svg>`;
  }
  function showLanes(r, m, toM) {
    const el = $('laneRow');
    const L = lanesFor(r, m);
    const fast = m && r.pts[Math.max(0, m.v - 1)] && isFast(WAYS[r.pts[Math.max(0, m.v - 1)].way].cls);
    if (!L || toM > (fast ? 1500 : 600)) { if (!el.classList.contains('hidden')) hide(el); el._for = null; return; }
    if (el._for !== m) {
      el._for = m;
      el.innerHTML = L.lanes.map((l) => `<div class="lane${l.ok ? ' ok' : ''}${l.bus ? ' bus' : ''}">${laneSvg(l)}${l.bus ? '<span class="busTag">ת"צ</span>' : ''}</div>`).join('');
    }
    show(el);
  }
  function updateNav() {
    const r = state.route, nav = state.nav; if (!r || !nav) return;
    if (nav.voiceFor !== r) { nav.voiceFor = r; prefetchStreetVoice(r); }
    const next = r.maneuvers.find((m) => m.dist > nav.along - 10) || r.maneuvers[r.maneuvers.length - 1]; // ההוראה נשארת עד שבאמת עוברים את הצומת
    nav.next = next;
    // התראה לפני כניסה לאזור מסוכן
    if (!r.dangerWarned && (r.areaA > 50 || r.areaB > 50)) {
      for (let i = Math.max(0, nav.idx); i < r.pts.length - 1 && r.cum[i] - nav.along < 1500; i++) {
        const f = WAYS[r.pts[i].way].flags;
        if (f & 12) {
          r.dangerWarned = true;
          const m = 'שימו לב: בעוד ' + sayDist(Math.max(0, r.cum[i] - nav.along)) + ' כניסה ל' + (f & 4 ? 'שטח A, אסור לישראלים' : 'שטח B, אזור מסוכן');
          toast(m, 6000); SND.danger(); setTimeout(() => speak(m, undefined, true), 900);
          break;
        }
      }
    }
    const toM = Math.max(0, next.dist - nav.along);
    showLanes(r, next, toM);
    $('turnIcon').innerHTML = isViaArrive(next) ? VIA_ICON : iconSvg(next);
    // "ואז..." – הפנייה שאחרי, כשהיא קרובה
    const idx = r.maneuvers.indexOf(next), next2 = r.maneuvers[idx + 1];
    if (next2 && next.type !== 'arrive' && next2.dist - next.dist < 800) {
      $('nextIcon').innerHTML = iconSvg(next2); $('nextText').textContent = next2.type === 'arrive' ? 'היעד' : next2.text.replace(/^פנה /, '');
      show($('nextChip'));
    } else hide($('nextChip'));
    // הוראה: פעולה בשורה גדולה, שם הרחוב בשורה נפרדת; ירוק כשצריך לפנות עכשיו
    const now = next.type !== 'arrive' && toM < 60;
    $('navDist').textContent = now ? 'עכשיו' : fmtDist(toM);
    const stLine = isViaArrive(next) ? state.via.stop.title : (next.street ? toStreet(next.street) : '') + (next.toward ? (next.street ? ' · ' : '') + 'לכיוון ' + next.toward : '');
    $('navInstr').textContent = isViaArrive(next) ? 'עצירה בדרך' : next.verb || next.text;
    $('navStreet').textContent = stLine; $('navStreet').classList.toggle('hidden', !stLine);
    const prevDist = idx > 0 ? r.maneuvers[idx - 1].dist : 0, span = Math.min(800, Math.max(1, next.dist - prevDist));
    $('turnProg').style.width = Math.round(Math.max(0, Math.min(1, 1 - toM / span)) * 100) + '%';
    const card = $('navBanner').querySelector('.bannerCard');
    card.classList.toggle('near', !now && toM < 200); card.classList.toggle('now', now);
    // שם הרחוב שנוסעים בו – מתחת לחץ
    { const w = WAYS[r.pts[Math.min(nav.idx, r.pts.length - 1)].way]; state.curStreet = w && w.name >= 0 ? NAMES[w.name] : ''; }
    const remT = Math.max(0, r.time - timeAt(r, nav.along)), remD = Math.max(0, r.length - nav.along);
    const v2 = state.via && !state.via.arrived && state.via.leg2 ? state.via.leg2 : null;
    const totT = remT + (v2 ? v2.time : 0), totD = remD + (v2 ? v2.length : 0);
    $('remTime').textContent = fmtTime(totT); $('remDist').textContent = fmtDist(totD);
    $('etaTime').textContent = hhmm(new Date(Date.now() + totT * 1000));
    const vc = $('viaChip');
    if (state.via && !state.via.arrived) {
      // בונים פעם אחת ומעדכנים רק את הטקסט – אם מחליפים את האלמנט באמצע נגיעה, הלחיצה הולכת לאיבוד
      if (!vc.firstChild) vc.innerHTML = VIA_ICON + '<span class="viaTxt"></span><span class="viaX">✕</span>';
      const t = 'עצירה: ' + state.via.stop.title + ' · בעוד ' + fmtTime(remT), el = vc.querySelector('.viaTxt');
      if (el.textContent !== t) el.textContent = t;
      show(vc);
    } else hide(vc);
    updateAlerts();
    if (!stepsEl.classList.contains('hidden') && Date.now() - stepsShownAt > 1000) renderSteps();
    // הנחיות קוליות
    const v = state.me && state.me.speed != null ? state.me.speed : 13;
    const far = v > 25 ? 1500 : v > 16 ? 1000 : 450;
    const key = (k) => next.dist.toFixed(0) + k;
    if (next.type === 'arrive') {
      if (toM < 30 && !nav.spoken.has(key('a'))) {
        nav.spoken.add(key('a'));
        if (state.via) {
          const fin = state.via.final; state.via.arrived = true;
          SND.arrive(); setTimeout(() => speak('הגעת לעצירה. כשתהיה מוכן, ממשיכים ל' + fin.title, [31]), 900);
          toast('הגעת לעצירה · ממשיכים ל' + fin.title, 5000);
          setTimeout(() => { if (state.nav === nav) navigateTo(fin, false); }, 5000);
        } else { SND.arrive(); setTimeout(() => speak('הגעת ליעד', [30]), 900); toast('הגעת ליעד', 4000); setTimeout(() => { if (state.nav === nav) stopNav(); }, 4000); } // רק הניווט הזה, לא ניווט חדש שהתחיל בינתיים
      }
      else if (toM < far && toM > far * 0.6 && !nav.spoken.has(key('f'))) { nav.spoken.add(key('f')); speak('בעוד ' + sayDist(toM) + ', היעד יהיה לפניך', [distClip(toM), 29]); }
      return;
    }
    if (opts.brief) {
      // הנחיה מקוצרת: משפט אחד לכל פנייה, כמה שניות לפניה
      const at = Math.max(120, v * 10);
      if (toM <= at && !nav.spoken.has(key('b'))) { nav.spoken.add(key('b')); speak(next.text, turnClips(next)); }
      return;
    }
    // תזמון לפי מהירות: המשפט אורך 2–3 שניות, ולכן "עכשיו" נאמר כ-6 שניות לפני הפנייה,
    // וההנחיה הקודמת כ-12 שניות לפני (ולא לפי מרחק קבוע, שבמהירות גבוהה מגיע מאוחר מדי)
    const nowAt = Math.max(50, v * 6), midAt = Math.max(170, v * 13);
    if (toM <= nowAt && !nav.spoken.has(key('n'))) { nav.spoken.add(key('n')); nav.spoken.add(key('m')); nav.spoken.add(key('f')); speak('עכשיו, ' + next.text, [11, ...turnClips(next)]); }
    const ln = lanesFor(r, next), lnSay = ln && ln.say ? ', ' + ln.say : ''; // הנחיית נתיב נשמעת בקול המכשיר
    if (toM <= midAt && toM > nowAt + 30 && !nav.spoken.has(key('m'))) { nav.spoken.add(key('m')); nav.spoken.add(key('f')); speak('בעוד ' + sayDist(toM) + ', ' + next.text + lnSay, [distClip(toM), ...turnClips(next)]); }
    else if (toM <= far && toM > far * 0.6 && !nav.spoken.has(key('f'))) { nav.spoken.add(key('f')); speak('בעוד ' + sayDist(toM) + ', ' + next.text + lnSay, [distClip(toM), ...turnClips(next)]); }
  }
  // ---------- התראות בזמן נסיעה ומהירות מותרת ----------
  let lastSpeedBeep = 0;
  function updateAlerts() {
    const r = state.route, nav = state.nav; if (!r || !nav) return;
    // מהירות מותרת בקטע הנוכחי
    const p = pointAt(r, nav.along), w = WAYS[r.pts[p.i].way];
    const sign = $('speedSign'), v = state.me && state.me.speed != null ? state.me.speed * 3.6 : null;
    // בלי מידע במפה: בתוך עיר המהירות לפי החוק היא 50 קמ"ש (רחוב משולב – 30). בכבישים בין־עירוניים לא מנחשים
    const nm = w && w.name >= 0 ? NAMES[w.name] : '';
    const urban = w && !w.max && ['residential', 'living_street', 'tertiary', 'secondary', 'unclassified'].includes(CLASSES[w.cls]) && !/^כביש /.test(nm) && w.city >= 0;
    const lim = w ? (w.max || (urban ? (CLASSES[w.cls] === 'living_street' ? 30 : 50) : 0)) : 0;
    $('speedPill').classList.toggle('assumed', !w.max && !!lim);
    if (w && lim) {
      const wmax = lim;
      sign.querySelector('b').textContent = lim; show(sign);
      const over = v != null && v > wmax + 5;
      sign.classList.toggle('over', over); const pill = $('speedPill'); pill.classList.toggle('over', over); pill.classList.remove('noLimit');
      // הטבעת מתמלאת לפי כמה קרוב למותר (ירוק; כתום מעט לפני; אדום כל העיגול בחריגה)
      const frac = v != null ? Math.min(1, v / wmax) : 0, L = 2 * Math.PI * 33;
      $('speedArc').style.strokeDasharray = (frac * L).toFixed(1) + ' ' + L.toFixed(1);
      pill.classList.toggle('near', !over && v != null && v > wmax - 3);
      if (over && opts.alerts && Date.now() - lastSpeedBeep > 15000) { lastSpeedBeep = Date.now(); if (hasClips && opts.voice && !muted) speak('', [36], true); else beep(); }
    } else { sign.querySelector('b').textContent = '–'; sign.classList.remove('over'); $('speedPill').classList.remove('over', 'near'); $('speedPill').classList.add('noLimit'); $('speedArc').style.strokeDasharray = '0 999'; } // אין מידע – תצוגה אפורה
    $('curSpeed').textContent = v != null ? Math.round(v) : '–';
    // התראה קרובה לאורך המסלול
    const chip = $('alertChip');
    if (!opts.alerts) { hide(chip); return; }
    const a = r.alerts.find((x) => x.dist > nav.along - 5 && x.dist - nav.along < ALERT[x.type].far);
    if (!a) { hide(chip); return; }
    const toA = Math.max(0, a.dist - nav.along);
    chip.textContent = ALERT[a.type].name + ' · ' + fmtDist(toA); chip.dataset.t = a.type; show(chip);
    const key = 'al' + a.dist.toFixed(0);
    if (ALERT[a.type].say && !(opts.brief && a.type !== 1 && a.type !== 4) && !nav.spoken.has(key)) { nav.spoken.add(key); SND.camera(); setTimeout(() => speak(`בעוד ${sayDist(toA)}, ${ALERT[a.type].name}`, [ALERT[a.type].clip], true), 350); }
  }
  function drawAlertsOnMap(vx0, vx1, vy0, vy1) {
    if (cam.scale < 0.4 || !KN_) return;
    for (let k = 0; k < KN_; k++) {
      const t = S.kType[k]; if (t === 3 && cam.scale < 1) continue;
      if (AX[k] < vx0 || AX[k] > vx1 || AY[k] < vy0 || AY[k] > vy1) continue;
      const [sx, sy] = w2s(AX[k], AY[k]); if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
      ctx.beginPath(); ctx.roundRect(sx - 9, sy - 9, 18, 18, 4);
      ctx.fillStyle = t === 1 || t === 4 ? '#c62828' : t === 2 ? '#212121' : '#f9a825'; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '700 12px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.direction = 'ltr';
      ctx.fillText(t === 1 ? '◉' : t === 4 ? '◎' : t === 2 ? '✕' : '∩', sx, sy + 1);
    }
  }
  function timeAt(r, s) {
    const p = pointAt(r, s), i = p.i, seg = r.cum[i + 1] - r.cum[i] || 1;
    return r.cumT[i] + (r.cumT[i + 1] - r.cumT[i]) * (s - r.cum[i]) / seg;
  }
  function followCam() {
    const me = (state.nav && state.snap) || state.me;
    cam.x = me.x; cam.y = me.y;
    cam.rot = (me.heading || 0) * Math.PI / 180;
    camYFrac = 0.7;
    const v = me.speed || 10;
    const target = v > 22 ? 0.35 : v > 14 ? 0.6 : 0.9;
    cam.scale += (target - cam.scale) * 0.08;
  }
  $('centerBtn').onclick = () => {
    if (state.focus) { endFocus(); return; }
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
    // מיקום אחרון ששמרנו – כדי שהמפה תיפתח מיד במקום הנכון
    const saved = store.get('lastPos', null);
    if (saved && !state.me) {
      state.me = { x: toX(saved.lon), y: toY(saved.lat), heading: saved.h || 0, speed: 0, src: 'last' };
      if (!state.route) { cam.x = state.me.x; cam.y = state.me.y; cam.scale = Math.max(cam.scale, 0.6); }
      requestDraw();
    }
    const handle = (pos, quick) => {
      const c = pos.coords; const x = toX(c.longitude), y = toY(c.latitude);
      if (quick && state.me && state.me.src === 'gps') return; // כבר יש מיקום מדויק יותר
      if (!quick) { state.gpsOk = true; setGps('GPS פעיל' + (c.accuracy ? ' (±' + Math.round(c.accuracy) + ' מ\')' : ''), 'ok'); }
      if (state.sim) return;
      let heading = c.heading, speed = c.speed;
      if (lastFix && !quick) {
        const d = Math.hypot(x - lastFix.x, y - lastFix.y);
        if ((heading == null || isNaN(heading)) && d > 3) heading = bearing(lastFix.x, lastFix.y, x, y);
        if (speed == null) speed = d / Math.max(0.5, (pos.timestamp - lastFix.t) / 1000);
      }
      if (heading == null || isNaN(heading)) heading = state.me ? state.me.heading : 0;
      if (!quick) lastFix = { x, y, t: pos.timestamp };
      const first = !state.gpsCentered && !state.nav && !state.route;
      onFix({ x, y, heading, speed, src: quick ? 'last' : 'gps' });
      if (first && !quick) { state.gpsCentered = true; cam.x = x; cam.y = y; cam.rot = 0; cam.scale = Math.max(cam.scale, 0.6); requestDraw(); }
      if (speed != null && !quick) { $('speedChip').textContent = Math.round(speed * 3.6) + ' קמ"ש'; show($('speedChip')); }
      if (!quick && (!startGps.saved || Date.now() - startGps.saved > 15000)) {
        startGps.saved = Date.now(); store.set('lastPos', { lon: c.longitude, lat: c.latitude, h: heading });
      }
      updateSun();
    };
    // ---- מעקב מיקום: מנוע המיקום המובנה (בלי שירותי Google Play, שאין בטלפונים כשרים רבים).
    // אם לא הגיע מיקום – מפעילים מחדש בהמתנה הולכת וגדלה; גם אחרי חזרה מאפליקציה אחרת או כיבוי מסך.
    let watchId = null, lastFixAt = 0, restarts = 0, lastStart = 0, gpsLost = false;
    // רכיב המיקום שלנו (GPS של אנדרואיד, בלי שירותי גוגל); אם אינו זמין או שותק – מיקום הדפדפן
    const Cap = window.Capacitor;
    const DL = Cap && Cap.isNativePlatform && Cap.isNativePlatform() && Cap.isPluginAvailable && Cap.isPluginAvailable('DtLocation') ? Cap.registerPlugin('DtLocation') : null;
    let useNative = !!DL;
    if (DL) DL.addListener('loc', (o) => {
      const p = { coords: { latitude: o.lat, longitude: o.lon, accuracy: o.acc, speed: o.speed != null ? o.speed : null, heading: o.heading != null ? o.heading : null }, timestamp: o.time };
      if (o.cached) handle(p, true); else gotFix(p);
    });
    const gotFix = (p) => {
      lastFixAt = Date.now(); restarts = 0;
      if (gpsLost) { gpsLost = false; if (state.nav) { SND.gpsBack(); toast('קליטת GPS חזרה'); } }
      handle(p, false);
    };
    const onErr = (err) => {
      state.gpsOk = false;
      const code = err && err.code;
      setGps(code === 1 ? 'אין הרשאת מיקום – יש לאשר בהגדרות המכשיר' : code === 2 ? 'המיקום כבוי במכשיר – יש להדליק אותו' : 'מחפש לוויינים…', 'warn');
    };
    const startWatch = () => {
      if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
      if (DL) DL.stop().catch(() => {});
      lastStart = Date.now();
      if (useNative) DL.start().catch((e) => onErr({ code: +(e && e.code) || 3 }));
      else watchId = navigator.geolocation.watchPosition(gotFix, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    };
    // מיקום מהיר מהמטמון של המכשיר (בלי לחכות לנעילת לוויינים)
    if (!DL) navigator.geolocation.getCurrentPosition((p) => handle(p, true), () => {}, { enableHighAccuracy: false, maximumAge: Infinity, timeout: 3000 }); // ברכיב שלנו המיקום האחרון מגיע לבד (ובלי שתי בקשות הרשאה במקביל)
    startWatch();
    setInterval(() => {
      if (document.visibilityState !== 'visible' || state.sim) return;
      // באמצע ניווט, 10 שניות בלי מיקום: צליל אזהרה והודעה – אי אפשר לסמוך על המסך כרגע
      if (state.nav && !gpsLost && lastFixAt && Date.now() - lastFixAt > 10000) {
        gpsLost = true; SND.gpsLost();
        const t = $('toast'); t.classList.add('off'); toast('אין קליטת GPS – המיקום על המסך לא מתעדכן', 6000);
        setTimeout(() => t.classList.remove('off'), 6100);
      }
      // הפעלה מחדש: לא הגיע מיקום מאז ההפעלה (אחרי 20, 40, 60 שניות...) או שהמעקב "מת" באמצע
      const neverGot = lastFixAt < lastStart && Date.now() - lastStart > Math.min(90000, 20000 * (restarts + 1));
      const died = lastFixAt > lastStart && Date.now() - lastFixAt > 20000;
      if (neverGot || died) { if (neverGot) { restarts++; if (DL) useNative = !useNative; } startWatch(); } // לסירוגין: הרכיב שלנו / הדפדפן
    }, 2500);
    // חזרה לאפליקציה (מאפליקציה אחרת / הדלקת מסך) – מפעילים את המיקום מחדש מיד
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastFixAt > 3000) startWatch(); });
    try { const AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; if (AppP) AppP.addListener('resume', () => { if (Date.now() - lastFixAt > 3000) startWatch(); }); } catch (e) { /* */ }
  }
  // בין קריאות GPS (בערך פעם בשנייה) המיקום "נחזה" לפי המהירות והכיוון,
  // כך שהרכב על המסך נמצא איפה שהרכב באמת נמצא עכשיו – בלי פיגור של שנייה.
  let fix = null, predRaf = null;
  function onFix(p) {
    const cur = state.me;
    fix = { ...p, t: performance.now(), prevSpeed: fix ? fix.speed : null };
    const jump = !state.nav || !cur || cur.src !== 'gps' || p.src !== 'gps' || Math.hypot(p.x - cur.x, p.y - cur.y) > 120;
    if (jump) onPosition(p);
    if (state.nav && p.src === 'gps' && !predRaf) predRaf = requestAnimationFrame(predict);
  }
  function predict() {
    predRaf = null;
    if (!state.nav || !fix || state.sim || !state.me) return;
    // ניחוש בין קריאות: רק בנסיעה ממשית, ולא יותר משנייה קדימה (כדי לא "לעבור" רמזור כשעוצרים)
    const dt = Math.min(1.0, (performance.now() - fix.t) / 1000);
    const v = fix.speed > 3 ? fix.speed * (fix.prevSpeed != null && fix.speed < fix.prevSpeed - 0.5 ? 0.5 : 1) : 0, hr = (fix.heading || 0) * Math.PI / 180;
    const px = fix.x + Math.sin(hr) * v * dt, py = fix.y + Math.cos(hr) * v * dt;
    const m = state.me, k = 0.35;
    const dh = ((((fix.heading || 0) - (m.heading || 0)) % 360) + 540) % 360 - 180;
    onPosition({ x: m.x + (px - m.x) * k, y: m.y + (py - m.y) * k, heading: (m.heading || 0) + dh * 0.3, speed: fix.speed, src: 'gps' });
    predRaf = requestAnimationFrame(predict);
  }
  function setGps(text, cls) { const c = $('gpsChip'); c.textContent = text; c.className = 'chip ' + (cls || ''); }

  // ---------- תפריט ----------
  const routeKey = () => [opts.avoidHw, opts.avoidToll, opts.avoidA, opts.allowBus].join();
  let routeKeyAtOpen = '';
  $('menuBtn').onclick = () => { renderFavs(); routeKeyAtOpen = routeKey(); show($('menu')); };
  $('closeMenu').onclick = () => {
    hide($('menu'));
    if (state.nav && state.me && routeKey() !== routeKeyAtOpen) { toast('העדפות המסלול השתנו – מחשב מסלול'); reroute(true); }
  };
  const bind = (id, key, after) => { const el = $(id); if (el.type === 'checkbox') el.checked = !!opts[key]; else el.value = String(opts[key]); el.onchange = () => { opts[key] = el.type === 'checkbox' ? el.checked : Number(el.value); saveOpts(); after && after(); }; };
  if (!['day', 'night', 'auto'].includes(opts.theme)) opts.theme = 'auto';
  delete opts.night;
  bind('optVoice', 'voice'); bind('optAvoidHw', 'avoidHw'); bind('optAvoidToll', 'avoidToll'); bind('optAvoidA', 'avoidA'); bind('optAllowBus', 'allowBus'); bind('optAlerts', 'alerts'); bind('optBrief', 'brief'); bind('optSim', 'sim'); bind('optSimSpeed', 'simSpeed');
  // יום בהיר / לילה כהה; "אוטומטי" לפי זריחה ושקיעה במיקום הנוכחי
  function sunTimesHere() {
    const p = state.me || { x: cam.x, y: cam.y }, lat = toLat(p.y), lng = toLon(p.x), d = new Date();
    const day0 = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    const up = sunUT(d, lat, lng, true), down = sunUT(d, lat, lng, false);
    return up == null || down == null ? null : { rise: new Date(day0 + up * 3600e3), set: new Date(day0 + down * 3600e3) };
  }
  function applyTheme() {
    let night;
    if (opts.theme === 'day') night = false;
    else if (opts.theme === 'night') night = true;
    else {
      const st = sunTimesHere(), now = new Date();
      night = st ? now < st.rise || now > st.set : now.getHours() < 6 || now.getHours() >= 18;
      $('themeHint').textContent = st ? `עובר ללילה בשקיעה (${hhmm(st.set)}) וליום בזריחה (${hhmm(st.rise)})` : '';
    }
    if (opts.theme !== 'auto') $('themeHint').textContent = '';
    for (const b of document.querySelectorAll('.segmented button[data-theme]')) b.setAttribute('aria-checked', String(b.dataset.theme === opts.theme));
    if (night !== isNight) { isNight = night; document.body.classList.toggle('night', night); requestDraw(); }
  }
  for (const b of document.querySelectorAll('.segmented button[data-theme]')) b.onclick = () => { opts.theme = b.dataset.theme; saveOpts(); applyTheme(); };
  for (const b of document.querySelectorAll('.vsSeg button')) b.onclick = () => {
    opts.voiceSrc = b.dataset.vs; saveOpts(); syncVoiceUI();
    if (opts.voiceSrc === 'device' && devVoice.checked && !devVoice.ok) toast('אין קול עברי במכשיר – בינתיים משתמשים בקול המוקלט');
  };
  $('openTtsInstall').onclick = () => { if (nativeTTS) nativeTTS('openInstall', {}).catch(() => toast('לא הצלחתי לפתוח – אפשר לעשות את זה ידנית לפי ההוראות')); };
  syncVoiceUI();
  function renderFavs() {
    const el = $('favList'); el.innerHTML = '';
    const favs = getFavs();
    if (!favs.length) { el.innerHTML = '<div class="favEmpty">אין עדיין יעדים שמורים. בחרו יעד ולחצו "שמור" – אפשר לשמור בית, עבודה ויעדים עם שם.</div>'; return; }
    const order = { home: 0, work: 1, fav: 2 };
    favs.map((f, i) => [f, i]).sort((a, b) => order[a[0].kind] - order[b[0].kind]).forEach(([f, i]) => {
      const row = document.createElement('div'); row.className = 'favItem';
      const ico = document.createElement('span'); ico.className = 'favIco'; ico.innerHTML = KIND_ICON[f.kind];
      const txt = document.createElement('span'); txt.className = 'favTxt';
      const t = document.createElement('b'), sub = document.createElement('small');
      t.textContent = f.kind === 'fav' ? f.name || f.title : KIND_LBL[f.kind]; sub.textContent = f.title;
      txt.append(t, sub);
      const acts = document.createElement('span'); acts.className = 'favActs';
      if (f.kind === 'fav') {
        const ren = document.createElement('button'); ren.className = 'ren'; ren.textContent = 'שם';
        ren.onclick = (e) => {
          e.stopPropagation();
          const inp = document.createElement('input'); inp.type = 'text'; inp.value = t.textContent; inp.className = 'renInput';
          t.replaceWith(inp); inp.focus(); inp.select();
          const done = () => { const a = getFavs(); a[i].name = inp.value.trim() || a[i].title; setFavs(a); renderFavs(); };
          inp.onclick = (ev) => ev.stopPropagation();
          inp.onkeydown = (ev) => { if (ev.key === 'Enter') inp.blur(); };
          inp.onblur = done;
        };
        acts.appendChild(ren);
      }
      const del = document.createElement('button'); del.textContent = 'מחק';
      del.onclick = (e) => { e.stopPropagation(); const a = getFavs(); a.splice(i, 1); setFavs(a); renderFavs(); };
      acts.appendChild(del);
      row.onclick = () => { $('closeMenu').click(); selectDest(favDest(f)); };
      row.append(ico, txt, acts); el.appendChild(row);
    });
  }
  $('about').innerHTML = '';
  // מצב הרישיון בהגדרות
  function renderLic() {
    const L = window.DT_LICENSE || {}, el = $('licCard'); el.innerHTML = '';
    const line = (t, cls) => { const d = document.createElement('div'); d.className = 'licRow' + (cls ? ' ' + cls : ''); d.textContent = t; el.appendChild(d); };
    if (L.state === 'active') line('האפליקציה מופעלת במכשיר הזה ✓', 'ok');
    else if (L.state === 'trial') line(`גרסת ניסיון – נשארו ${L.daysLeft} ימים`);
    else if (L.state === 'expired') line('תקופת הניסיון הסתיימה');
    else line('גרסה פתוחה (תצוגה מקדימה)');
    if (L.device) line('קוד מכשיר: ' + L.device.replace(/(\d{3})(?=\d)/g, '$1-'));
    if (L.open) { const b = document.createElement('button'); b.className = 'bigBtn primary'; b.textContent = 'הזנת קוד הפעלה'; b.onclick = () => { $('closeMenu').click(); L.open(); }; el.appendChild(b); }
  }
  renderLic(); document.addEventListener('dt-license', renderLic);
  (function about() {
    const m = META, el = $('about');
    const ver = document.createElement('div'); ver.className = 'aboutVer';
    ver.textContent = 'גרסה: ' + ((window.APP_VER && window.APP_VER.name) || 'פיתוח') + (window.APP_VER && window.APP_VER.date ? ' (' + window.APP_VER.date + ')' : '');
    el.appendChild(ver);
    const lines = [
      'דרך צלחה – ניווט לרכב ללא אינטרנט.',
      'האפליקציה פועלת כולה במכשיר: אין בה גלישה, פרסומות או איסוף מידע, והיא לא יוצרת שום חיבור לרשת.',
      `חבילת מפה: ${m.name}${m.demo ? ' (מפת הדגמה דמיונית)' : ''}, עודכנה ${m.built}.`,
      `${WAYS.length.toLocaleString('he-IL')} קטעי כביש, ${PLACES.length.toLocaleString('he-IL')} מקומות.`,
      'נתוני מפה: ' + m.attribution,
      'קול ההנחיות: Noa (piper-he-noa) מאת thewh1teagle, ברישיון CC BY 4.0. הגייה: renikud (CC BY 4.0).',
    ];
    for (const l of lines) { const p = document.createElement('div'); p.textContent = l; el.appendChild(p); }
  })();

  // ---------- הפעלה ----------
  applyTheme(); resize(); startGps(); updateSun();
  // תנאי שימוש – מוצגים פעם אחת, בפתיחה הראשונה (ושוב אם הנוסח מתעדכן)
  const TERMS_VER = 1;
  if (store.get('termsOk', 0) < TERMS_VER) {
    show($('termsShade')); show($('termsBox'));
    $('termsOk').onclick = () => { store.set('termsOk', TERMS_VER); hide($('termsShade')); hide($('termsBox')); };
  }
  // האפליקציה נסגרה באמצע ניווט (המכשיר כבה, נסגרה בטעות)? מציעים להמשיך. בלי תשובה – ממשיכים אחרי 10 שניות
  (function offerResume() {
    const a = store.get('activeNav', null);
    if (!a || !a.dest || Date.now() - a.t > 6 * 3600e3) { store.set('activeNav', null); return; }
    const toRes = (d) => ({ x: toX(d.lon), y: toY(d.lat), title: d.title, sub: d.sub || '' });
    const resume = () => {
      let tries = 0;
      const go = () => {
        // מחכים למיקום (GPS או המיקום האחרון שנשמר) לפני חישוב המסלול
        if (!state.me && tries++ < 30) { setTimeout(go, 1000); return; }
        selectDest(toRes(a.dest));
        let w = 0;
        const start = () => {
          if (!state.route && w++ < 20) { setTimeout(start, 300); return; }
          if (!state.route) { toast('לא הצלחתי לחשב מסלול – אפשר לבחור את היעד מחדש'); return; }
          startNav();
          if (a.stop) setTimeout(() => { if (state.nav) navigateTo(toRes(a.stop), true); }, 800);
        };
        start();
      };
      go();
    };
    setTimeout(() => askChoice('להמשיך לנווט ל' + a.dest.title + '?', a.stop ? 'כולל העצירה ב' + a.stop.title : 'הניווט הקודם הופסק באמצע',
      { label: 'לא, תודה', act: () => store.set('activeNav', null) },
      { label: 'המשך ניווט', act: resume }, 10), 600);
  })();
  if (loadingEl) loadingEl.remove();
  setTimeout(() => streetList(), 800); // אינדקס החיפוש נבנה ברקע אחרי שהמפה כבר על המסך
  setInterval(() => { updateSun(); applyTheme(); }, 60e3);
  if (META.demo) {
    // בהדגמה: מיקום התחלתי בפינת העיר
    const s = PLACES.find((p) => p.type === 'fuel') || { x: 0, y: 0 };
    state.me = { x: s.x, y: s.y, heading: 90, speed: 0, src: 'manual' };
    setTimeout(() => toast('מפת הדגמה: חפשו למשל "המלכים 13" או "בית כנסת", ואז "יאללה, נוסעים"', 6000), 600);
  }
  // חשיפה לבדיקות אוטומטיות
  window.KN = { iconSvg, search, computeRoute, state, toX, toY, WAYS, NAMES, selectDest, startNav, onFix, rejoinRoute, reroute };
})();
