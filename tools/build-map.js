#!/usr/bin/env node
// בונה קובץ מפה בינארי (KNM2) לכל הארץ או לאזור, מתוך קובץ OpenStreetMap (.osm.pbf)
// שימוש:
//   node build-map.js <input.osm.pbf> <output.knmap> [--bbox minLon,minLat,maxLon,maxLat] [--name "ישראל"]
// דוגמה לכל הארץ:
//   node build-map.js israel-and-palestine-latest.osm.pbf ../app/data/israel.knmap --name "ארץ ישראל"
'use strict';
const fs = require('fs');
const parseOSM = require('osm-pbf-parser');
const { Writable } = require('stream');
const { writeKnmap } = require('./knmap-writer');

const args = process.argv.slice(2);
if (args.length < 2) { console.error('שימוש: node build-map.js <input.osm.pbf> <output.knmap> [--bbox ...] [--name ...]'); process.exit(1); }
const [input, output] = args;
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const bbox = opt('--bbox') ? opt('--bbox').split(',').map(Number) : null;
const regionName = opt('--name') || 'ארץ ישראל';
const inBox = (lon, lat) => !bbox || (lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3]);
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

const SPEED = {
  motorway: 110, trunk: 80, primary: 70, secondary: 50, tertiary: 40, unclassified: 40, residential: 30,
  living_street: 10, service: 15, motorway_link: 50, trunk_link: 45, primary_link: 40, secondary_link: 35, tertiary_link: 30,
};
const nameOf = (t) => t['name:he'] || t.name || '';
function placeType(t) {
  if (t.amenity === 'place_of_worship' && t.religion === 'jewish') return 'synagogue';
  if (t.amenity === 'mikveh' || t.amenity === 'mikvah' || t.amenity === 'ritual_bath') return 'mikveh';
  if (['school', 'college', 'yeshiva', 'kindergarten'].includes(t.amenity)) return 'institution';
  if (t.amenity === 'hospital' || t.amenity === 'clinic') return 'medical';
  if (t.amenity === 'fuel') return 'fuel';
  if (t.amenity === 'parking' && nameOf(t)) return 'parking';
  return null;
}
const CITY_TYPES = { city: 3, town: 2, village: 1 };

function readPbf(onItem) {
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(input);
    rs.on('error', reject);
    const sink = new Writable({ objectMode: true, write(items, enc, next) { for (const it of items) onItem(it); next(); } });
    sink.on('finish', resolve); sink.on('error', reject);
    rs.pipe(parseOSM()).pipe(sink);
  });
}

(async () => {
  // ---- מעבר 1: כבישים ומבנים עם כתובת ----
  const ways = [];      // {cls, name, oneway, speed, rb, refs}
  const bways = [];     // מבנים: {kind, name, type, street, hn, city, refs}
  let nWays = 0;
  await readPbf((it) => {
    if (it.type !== 'way') return;
    nWays++;
    const t = it.tags || {};
    const hw = t.highway;
    if (hw && SPEED[hw] !== undefined && t.access !== 'private' && t.access !== 'no' && t.area !== 'yes') {
      let oneway = 0;
      if (t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.junction === 'roundabout' || hw === 'motorway') oneway = 1;
      if (t.oneway === '-1') oneway = -1;
      let ms = parseInt(t.maxspeed, 10); if (!(ms > 0)) ms = SPEED[hw];
      ways.push({ cls: hw, name: nameOf(t) || (t.ref ? 'כביש ' + t.ref.split(';')[0] : ''), oneway, speed: ms, rb: t.junction === 'roundabout' ? 1 : 0, refs: it.refs });
      return;
    }
    const pt = placeType(t), nm = nameOf(t);
    const hasAddr = t['addr:street'] && t['addr:housenumber'];
    if ((pt && nm) || hasAddr) {
      bways.push({ name: nm, type: pt, street: t['addr:street'], hn: t['addr:housenumber'], city: t['addr:city'], refs: it.refs.slice(0, 6) });
    }
  });
  log(`מעבר 1: ${nWays} דרכים, נשמרו ${ways.length} כבישים ו-${bways.length} מבנים`);

  // מזהים נדרשים
  let total = 0; for (const w of ways) total += w.refs.length; for (const b of bways) total += b.refs.length;
  const need = new Float64Array(total); let q = 0;
  for (const w of ways) for (const r of w.refs) need[q++] = +r;
  for (const b of bways) for (const r of b.refs) need[q++] = +r;
  need.sort();
  let u = 0; for (let i = 0; i < need.length; i++) if (i === 0 || need[i] !== need[i - 1]) need[u++] = need[i];
  const ids = need.subarray(0, u);
  const find = (id) => { let lo = 0, hi = ids.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const v = ids[m]; if (v === id) return m; if (v < id) lo = m + 1; else hi = m - 1; } return -1; };
  const lon = new Float64Array(u).fill(NaN), lat = new Float64Array(u).fill(NaN);
  log(`צמתים נדרשים: ${u}`);

  // ---- מעבר 2: נקודות ----
  const cityNodes = [], places = [], addrs = [];
  await readPbf((it) => {
    if (it.type !== 'node') return;
    const i = find(+it.id);
    if (i >= 0 && inBox(it.lon, it.lat)) { lon[i] = it.lon; lat[i] = it.lat; }
    const t = it.tags; if (!t || !inBox(it.lon, it.lat)) return;
    const nm = nameOf(t);
    if (t.place && nm) {
      if (CITY_TYPES[t.place]) cityNodes.push({ name: nm, type: t.place, lon: it.lon, lat: it.lat });
      else if (['suburb', 'neighbourhood', 'quarter'].includes(t.place)) places.push({ name: nm, type: 'place', lon: it.lon, lat: it.lat });
    }
    const pt = placeType(t);
    if (pt && nm) places.push({ name: nm, type: pt, lon: it.lon, lat: it.lat });
    if (t['addr:street'] && t['addr:housenumber']) addrs.push({ street: t['addr:street'], hn: t['addr:housenumber'], cityName: t['addr:city'], lon: it.lon, lat: it.lat });
  });
  log(`מעבר 2: ${cityNodes.length} יישובים, ${places.length} מקומות, ${addrs.length} כתובות בנקודות`);

  for (const b of bways) {
    let x = 0, y = 0, n = 0;
    for (const r of b.refs) { const i = find(+r); if (i >= 0 && !isNaN(lon[i])) { x += lon[i]; y += lat[i]; n++; } }
    if (!n) continue; x /= n; y /= n;
    if (b.type && b.name) places.push({ name: b.name, type: b.type, lon: x, lat: y });
    if (b.street && b.hn) addrs.push({ street: b.street, hn: b.hn, cityName: b.city, lon: x, lat: y });
  }
  bways.length = 0;

  // ---- רשימת יישובים ----
  const cities = []; const cityIdx = new Map();
  cityNodes.sort((a, b) => CITY_TYPES[b.type] - CITY_TYPES[a.type]);
  for (const c of cityNodes) if (!cityIdx.has(c.name)) { cityIdx.set(c.name, cities.length); cities.push(c); }
  const extra = new Map();
  // שם יישוב באנגלית בכתובת (למשל "tel aviv") – לא יוצרים ממנו יישוב חדש; היישוב ייקבע לפי המיקום
  const hebrew = (s) => /[\u05D0-\u05EA]/.test(s);
  for (const a of addrs) if (a.cityName && !hebrew(a.cityName)) a.cityName = null;
  for (const a of addrs) if (a.cityName && !cityIdx.has(a.cityName)) {
    let e = extra.get(a.cityName); if (!e) extra.set(a.cityName, (e = { x: 0, y: 0, n: 0 })); e.x += a.lon; e.y += a.lat; e.n++;
  }
  for (const [name, e] of extra) if (e.n >= 5) { cityIdx.set(name, cities.length); cities.push({ name, type: 'village', lon: e.x / e.n, lat: e.y / e.n }); }

  // אינדקס מרחבי: כתובות עם עיר, ומרכזי יישובים
  const CELL = 0.004; // ~400 מ'
  const key = (x, y) => Math.floor(x / CELL) * 100000 + Math.floor(y / CELL);
  const agrid = new Map();
  for (const a of addrs) {
    a.city = a.cityName && cityIdx.has(a.cityName) ? cityIdx.get(a.cityName) : -1;
    if (a.city < 0) continue;
    const k = key(a.lon, a.lat); let arr = agrid.get(k); if (!arr) agrid.set(k, (arr = [])); arr.push(a);
  }
  function nearestCity(x, y) {
    let best = -1, bd = 0.0035 ** 2;
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
      const arr = agrid.get(i * 100000 + j); if (!arr) continue;
      for (const a of arr) { const d = (a.lon - x) ** 2 + ((a.lat - y) * 1.17) ** 2; if (d < bd) { bd = d; best = a.city; } }
    }
    if (best >= 0) return best;
    bd = Infinity;
    for (let i = 0; i < cities.length; i++) {
      const c = cities[i], lim = c.type === 'city' ? 0.06 : c.type === 'town' ? 0.035 : 0.02;
      const d = Math.hypot(c.lon - x, (c.lat - y) * 1.17);
      if (d < lim && d < bd) { bd = d; best = i; }
    }
    return best;
  }
  for (const a of addrs) if (a.city < 0) a.city = nearestCity(a.lon, a.lat);
  for (const p of places) p.city = nearestCity(p.lon, p.lat);
  log(`יישובים: ${cities.length}`);

  // ---- צמתים בגרף: נקודה משותפת לכמה כבישים, או קצה של כביש ----
  const useCount = new Uint8Array(u);
  for (const w of ways) {
    w.idx = w.refs.map((r) => find(+r)).filter((i) => i >= 0 && !isNaN(lon[i]));
    for (const i of w.idx) if (useCount[i] < 2) useCount[i]++;
  }
  const graphId = new Int32Array(u).fill(-1); let gn = 0;
  const gid = (i) => { if (graphId[i] < 0) graphId[i] = gn++; return graphId[i]; };
  const outWays = [];
  for (const w of ways) {
    const idx = w.idx; if (idx.length < 2) continue;
    // כביש שנחתך ע"י גבול האזור – מפצלים לחלקים רציפים כבר נעשה ע"י הסינון; מסירים כפילויות רצופות
    const coords = [], nodes = [];
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      if (k && i === idx[k - 1]) continue;
      coords.push([lon[i], lat[i]]);
      nodes.push(k === 0 || k === idx.length - 1 || useCount[i] > 1 ? gid(i) : -1);
    }
    if (coords.length < 2) continue;
    nodes[nodes.length - 1] = gid(idx[idx.length - 1]);
    let sx = 0, sy = 0; for (const c of coords) { sx += c[0]; sy += c[1]; }
    outWays.push({ cls: w.cls, name: w.name, oneway: w.oneway, speed: w.speed, rb: w.rb, coords, nodes, city: w.name ? nearestCity(sx / coords.length, sy / coords.length) : -1 });
  }
  log(`כבישים: ${outWays.length}, צמתים בגרף: ${gn}`);

  const res = writeKnmap(output, {
    meta: { name: regionName, attribution: '© OpenStreetMap contributors (ODbL)', bbox },
    ways: outWays, cities, places, addrs: addrs.map((a) => ({ street: a.street, hn: a.hn, city: a.city, lon: a.lon, lat: a.lat })),
  });
  log(`נכתב ${output}: ${(res.bytes / 1e6).toFixed(1)}MB, ${res.geometry} נקודות, ${res.addrs} כתובות, SHA-256 ${res.sha}`);
})().catch((e) => { console.error(e); process.exit(1); });
