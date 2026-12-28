// כותב קובץ מפה בינארי (פורמט KNM2) לאפליקציה
// מבנה: "KNM2" | uint32 אורך כותרת | כותרת JSON | מקטעים (מיושרים ל-4 בתים)
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service',
  'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'];

/**
 * data = {
 *   meta: {name, demo?, attribution},
 *   ways: [{cls:'residential', name:'', city:-1, oneway:0|1|-1, speed:30, rb:0|1, coords:[[lon,lat],...], nodes:[graphNodeId|-1,...]}],
 *   cities: [{name, type, lon, lat}],
 *   places: [{name, type, lon, lat, city}],
 *   addrs: [{street, hn, city, lon, lat}],
 * }
 * nodes: מזהה צומת לכל נקודה (אותו מספר לנקודה המשותפת לכמה כבישים), או -1 לנקודת צורה בלבד.
 */
function writeKnmap(file, data) {
  const names = [''];
  const nameIdx = new Map([['', 0]]);
  const nm = (s) => { s = s || ''; let i = nameIdx.get(s); if (i === undefined) { i = names.length; names.push(s); nameIdx.set(s, i); } return i; };
  const W = data.ways.length;
  let G = 0; for (const w of data.ways) G += w.coords.length;
  const wayCls = new Uint8Array(W), wayOneway = new Int8Array(W), wayRb = new Uint8Array(W), waySpeed = new Uint8Array(W);
  const wayName = new Uint32Array(W), wayCity = new Int32Array(W), wayG0 = new Uint32Array(W + 1);
  const wayDest = new Uint32Array(W); // יעד מהשלט (מספר שם; 0 = אין)
  const wayLanes = new Uint32Array(W); // נתיבים (מספר מחרוזת בטבלת השמות; 0 = אין)
  const wayFlags = new Uint8Array(W), wayMax = new Uint8Array(W); // דגלים: 1 אגרה, 2 נת"צ, 4 שטח A; מהירות מותרת (0 = לא ידוע)
  const gLon = new Int32Array(G), gLat = new Int32Array(G), gNode = new Int32Array(G);
  let g = 0;
  data.ways.forEach((w, i) => {
    wayCls[i] = CLASSES.indexOf(w.cls); wayOneway[i] = w.oneway; wayRb[i] = w.rb ? 1 : 0;
    waySpeed[i] = Math.min(255, Math.max(5, Math.round(w.speed))); wayFlags[i] = w.flags || 0; wayMax[i] = Math.min(255, w.max || 0); wayName[i] = nm(w.name); wayDest[i] = w.dest ? nm(w.dest) : 0; wayLanes[i] = w.lanes ? nm(w.lanes) : 0; wayCity[i] = w.city == null ? -1 : w.city;
    wayG0[i] = g;
    for (let k = 0; k < w.coords.length; k++) {
      gLon[g] = Math.round(w.coords[k][0] * 1e6); gLat[g] = Math.round(w.coords[k][1] * 1e6); gNode[g] = w.nodes[k]; g++;
    }
  });
  wayG0[W] = g;
  const A = data.addrs.length;
  const aStreet = new Uint32Array(A), aHn = new Uint32Array(A), aCity = new Int32Array(A), aLon = new Int32Array(A), aLat = new Int32Array(A);
  data.addrs.forEach((a, i) => {
    aStreet[i] = nm(a.street); aHn[i] = nm(a.hn); aCity[i] = a.city == null ? -1 : a.city;
    aLon[i] = Math.round(a.lon * 1e6); aLat[i] = Math.round(a.lat * 1e6);
  });
  const K = (data.alerts || []).length;
  const kType = new Uint8Array(K), kLon = new Int32Array(K), kLat = new Int32Array(K), kDir = new Int16Array(K);
  (data.alerts || []).forEach((a, i) => { kType[i] = a.type; kLon[i] = Math.round(a.lon * 1e6); kLat[i] = Math.round(a.lat * 1e6); kDir[i] = a.dir != null ? a.dir : -1; });
  const sections = { wayCls, wayOneway, wayRb, waySpeed, wayName, wayCity, wayG0, wayFlags, wayMax, wayDest, wayLanes, gLon, gLat, gNode, aStreet, aHn, aCity, aLon, aLat, kType, kLon, kLat, kDir };
  const r6 = (v) => Math.round(v * 1e6);
  const header = {
    format: 2,
    meta: Object.assign({ built: new Date().toISOString().slice(0, 10), classes: CLASSES }, data.meta),
    counts: { ways: W, geometry: G, addrs: A },
    names,
    cities: data.cities.map((c) => [c.name, c.type, r6(c.lon), r6(c.lat)]),
    places: data.places.map((p) => (p.det ? [p.name, p.type, r6(p.lon), r6(p.lat), p.city == null ? -1 : p.city, p.det] : [p.name, p.type, r6(p.lon), r6(p.lat), p.city == null ? -1 : p.city])),
    sections: {},
  };
  // חישוב מיקומים: הכותרת תלויה במיקומים, לכן מחשבים פעמיים
  const order = Object.keys(sections);
  let headerBytes, offsets;
  let prevLen = -1;
  for (let pass = 0; pass < 10; pass++) {
    headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
    if (headerBytes.length === prevLen) break;
    prevLen = headerBytes.length;
    let off = 8 + headerBytes.length; off = (off + 3) & ~3;
    offsets = {};
    for (const k of order) {
      offsets[k] = off;
      header.sections[k] = { type: sections[k].constructor.name, offset: off, length: sections[k].length };
      off += sections[k].byteLength; off = (off + 3) & ~3;
    }
  }
  headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const last = order[order.length - 1];
  const total = ((offsets[last] + sections[last].byteLength) + 3) & ~3;
  const buf = Buffer.alloc(total);
  buf.write('KNM2', 0, 'ascii'); buf.writeUInt32LE(headerBytes.length, 4); headerBytes.copy(buf, 8);
  for (const k of order) Buffer.from(sections[k].buffer, sections[k].byteOffset, sections[k].byteLength).copy(buf, offsets[k]);
  fs.writeFileSync(file, buf);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  fs.writeFileSync(file + '.sha256', sha + '\n');
  return { bytes: total, sha, ways: W, geometry: G, addrs: A, names: names.length };
}

module.exports = { writeKnmap, CLASSES };
