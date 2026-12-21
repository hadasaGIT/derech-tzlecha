#!/usr/bin/env node
// יוצר חבילת מפת הדגמה (עיר דמיונית) בפורמט המפה של האפליקציה (KNM2)
'use strict';
const fs = require('fs');
const out = process.argv[2] || '../app/data/map.knmap';

const LON0 = 34.820, LAT0 = 32.070;
const DX = 0.0021, DY = 0.0018; // כ-200 מ' בין רחובות
const NX = 11, NY = 11;
const CLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'];
const C = (k) => CLS.indexOf(k);

const ewNames = ['הרימון', 'התאנה', 'שדרות ירושלים', 'הגפן', 'הזית', 'דרך השלום', 'התמר', 'השעורה', 'החיטה', 'שדרות הרבנים', 'הדקל'];
const nsNames = ['הנביאים', 'עזרא', 'נחמיה', 'רחוב התורה', 'המלכים', 'שדרות הגאונים', 'דניאל', 'מרדכי', 'אסתר', 'הכוהנים', 'הלויים'];

const nodes = [];
const names = [''];
const nm = (s) => { let i = names.indexOf(s); if (i < 0) { i = names.length; names.push(s); } return i; };
const grid = [];
for (let j = 0; j < NY; j++) {
  grid.push([]);
  for (let i = 0; i < NX; i++) {
    // עיוות קל כדי שהעיר לא תיראה כמו משבצות מושלמות
    const lon = LON0 + i * DX + Math.sin(j * 0.9) * 0.00025;
    const lat = LAT0 + j * DY + Math.cos(i * 0.7) * 0.0002;
    grid[j].push(nodes.length / 2);
    nodes.push(Math.round(lon * 1e6), Math.round(lat * 1e6));
  }
}
const ways = [];
for (let j = 0; j < NY; j++) {
  const name = ewNames[j];
  const main = name.startsWith('שדרות') || name.startsWith('דרך');
  const oneway = !main && j % 2 === 1 ? (j % 4 === 1 ? 1 : -1) : 0;
  ways.push([main ? C('secondary') : C('residential'), nm(name), oneway, main ? 50 : 30, 0, grid[j].slice()]);
}
for (let i = 0; i < NX; i++) {
  const name = nsNames[i];
  const main = name.startsWith('שדרות');
  const oneway = !main && i % 3 === 2 ? 1 : 0;
  ways.push([main ? C('secondary') : C('residential'), nm(name), oneway, main ? 50 : 30, 0, grid.map((row) => row[i])]);
}
// כביש מהיר ממערב עם מחלפים
const hw = [];
for (let j = -2; j < NY + 2; j++) {
  hw.push(nodes.length / 2);
  nodes.push(Math.round((LON0 - 0.004) * 1e6), Math.round((LAT0 + j * DY) * 1e6));
}
ways.push([C('motorway'), nm('כביש 4'), 1, 90, 0, hw.slice()]);
const hw2 = [];
for (let j = NY + 1; j >= -2; j--) {
  hw2.push(nodes.length / 2);
  nodes.push(Math.round((LON0 - 0.0046) * 1e6), Math.round((LAT0 + j * DY) * 1e6));
}
ways.push([C('motorway'), nm('כביש 4'), 1, 90, 0, hw2.slice()]);
// מחלפים: מהכביש המהיר אל שדרות ירושלים ודרך השלום, ובחזרה
for (const j of [2, 5, 9]) {
  const north = hw[j + 2], south = hw2[NY + 1 - j];
  ways.push([C('motorway_link'), nm('מחלף ' + ewNames[j]), 0, 50, 0, [north, grid[j][0]]]);
  ways.push([C('motorway_link'), nm('מחלף ' + ewNames[j]), 0, 50, 0, [south, grid[j][0]]]);
}

const places = [];
const addrs = [];
const P = (name, type, i, j, di = 0.3, dj = 0.3) => {
  const lon = LON0 + (i + di) * DX, lat = LAT0 + (j + dj) * DY;
  places.push([name, type, Math.round(lon * 1e6), Math.round(lat * 1e6)]);
};
P('בית הכנסת הגדול', 'synagogue', 3, 2);
P('בית כנסת אהל משה', 'synagogue', 6, 7);
P('בית כנסת חזון יחזקאל', 'synagogue', 8, 4);
P('מקווה טהרה', 'mikveh', 5, 5);
P('ישיבת עטרת תורה', 'institution', 2, 8);
P('תלמוד תורה בני ציון', 'institution', 7, 1);
P('מרכז רפואי', 'medical', 9, 6);
P('תחנת דלק', 'fuel', 0, 5, 0.1);
P('חניון ציבורי', 'parking', 4, 3);
// כתובות: מספרי בתים לאורך כל רחוב
for (let j = 0; j < NY; j++) {
  for (let i = 0; i < NX - 1; i++) {
    for (let k = 0; k < 3; k++) {
      const hn = i * 6 + k * 2 + 1;
      const lon = LON0 + (i + 0.2 + k * 0.3) * DX, lat = LAT0 + j * DY + 0.00008;
      addrs.push([nm(ewNames[j]), String(hn), Math.round(lon * 1e6), Math.round(lat * 1e6)]);
    }
  }
}
for (let i = 0; i < NX; i++) {
  for (let j = 0; j < NY - 1; j++) {
    for (let k = 0; k < 3; k++) {
      const hn = j * 6 + k * 2 + 1;
      const lon = LON0 + i * DX + 0.0001, lat = LAT0 + (j + 0.2 + k * 0.3) * DY;
      addrs.push([nm(nsNames[i]), String(hn), Math.round(lon * 1e6), Math.round(lat * 1e6)]);
    }
  }
}
const { writeKnmap } = require('./knmap-writer');
const ll = (n) => [nodes[2 * n] / 1e6, nodes[2 * n + 1] / 1e6];
const res = writeKnmap(out, {
  meta: { name: 'עיר הדגמה', demo: true, attribution: 'מפת הדגמה דמיונית' },
  ways: ways.map((w) => ({ cls: CLS[w[0]], name: names[w[1]], city: 0, oneway: w[2], speed: w[3], rb: w[4], coords: w[5].map(ll), nodes: w[5] })),
  cities: [{ name: 'עיר הדגמה', type: 'town', lon: LON0 + 5 * DX, lat: LAT0 + 5 * DY }],
  places: places.map((p) => ({ name: p[0], type: p[1], lon: p[2] / 1e6, lat: p[3] / 1e6, city: 0 })),
  addrs: addrs.map((a) => ({ street: names[a[0]], hn: a[1], city: 0, lon: a[2] / 1e6, lat: a[3] / 1e6 })),
});
console.log('נוצרה מפת הדגמה:', out, res.bytes, 'בתים');
