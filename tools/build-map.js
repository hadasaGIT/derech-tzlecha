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
const TODAY = new Date().toISOString().slice(0, 10);
let nOpened = 0;
const nameOf = (t) => t['name:he'] || t.name || '';
// יעדים מהשלטים (destination ב-OpenStreetMap), למשל "תל אביב-יפו, ירושלים" – בעיקר במחלפים
function destOf(t) {
  let d = t['destination:lang:he'] || t.destination || '';
  const parts = d.split(';').map((x) => x.trim()).filter((x) => /[\u05D0-\u05EA]/.test(x)).map((x) => (/^\d+\s/.test(x) ? 'כביש ' + x : x)); // "6 צפון" -> "כביש 6 צפון"
  if (!parts.length) return '';
  return [...new Set(parts)].slice(0, 3).join(', ');
}
// נתיבים: לכל כיוון נסיעה – רשימת נתיבים משמאל לימין. בכל נתיב: כיווני הפנייה, ו-b בהתחלה אם זה נתיב תחבורה ציבורית (נת"צ)
// קידוד: "F:b:t|t|t;r~B:l|t"  (F = בכיוון ציור הכביש, B = נגדו)
const TURN = { left: 'l', slight_left: 'sl', sharp_left: 'hl', through: 't', right: 'r', slight_right: 'sr', sharp_right: 'hr', reverse: 'u', merge_to_left: 'ml', merge_to_right: 'mr', none: 'n', '': 'n' };
function lanesDir(t, sfx, nDefault) {
  const tl = t['turn:lanes' + sfx];
  const bus = t['bus:lanes' + sfx] || t['psv:lanes' + sfx];
  let n = parseInt(t['lanes' + sfx], 10) || nDefault || 0;
  const tParts = tl ? tl.split('|') : null, bParts = bus ? bus.split('|') : null;
  if (!tParts && !bParts) return '';
  const cnt = tParts ? tParts.length : bParts.length;
  if (tParts && bParts && bParts.length !== tParts.length) return tl ? lanesDir({ ['turn:lanes' + sfx]: tl }, sfx) : '';
  if (cnt < 1 || cnt > 10) return '';
  const out = [];
  for (let i = 0; i < cnt; i++) {
    const turns = tParts ? tParts[i].split(';').map((x) => TURN[x.trim()] || 'n') : ['n'];
    const isBus = bParts && /^(designated|only)$/.test((bParts[i] || '').trim());
    out.push((isBus ? 'b:' : '') + [...new Set(turns)].join(';'));
  }
  // נתיבי תחבורה ציבורית בלבד בלי שום פנייה – עדיין שימושי (להראות לנהג איפה לא לנסוע)
  if (!tParts && !out.some((x) => x.startsWith('b:'))) return '';
  return out.join('|');
}
function lanesOf(t, oneway) {
  if (oneway === 1) { const f = lanesDir(t, ':forward') || lanesDir(t, ''); return f ? 'F:' + f : ''; }
  if (oneway === -1) { const b = lanesDir(t, ':backward') || lanesDir(t, ''); return b ? 'B:' + b : ''; }
  const f = lanesDir(t, ':forward'), b = lanesDir(t, ':backward');
  return [f && 'F:' + f, b && 'B:' + b].filter(Boolean).join('~');
}
function placeType(t) {
  const pt = placeType0(t);
  // אולמות ומקומות בילוי: רק עם שם בעברית (רלוונטי לציבור שלנו)
  if ((pt === 'hall' || pt === 'park' || pt === 'attraction' || pt === 'hotel') && !/[\u05D0-\u05EA]/.test(nameOf(t))) return null;
  return pt;
}
function placeType0(t) {
  if (t.amenity === 'place_of_worship' && t.religion === 'jewish') return 'synagogue';
  if (t.amenity === 'mikveh' || t.amenity === 'mikvah' || t.amenity === 'ritual_bath') return 'mikveh';
  // אולמות: אולמות אירועים, אולמות כנסים, מתנ"סים
  if (['events_venue', 'conference_centre', 'community_centre', 'hall'].includes(t.amenity)) return 'hall';
  if (!t.highway && !t.natural && !t.historic && t.amenity !== 'place_of_worship' && /(^|\s)(אולם|אולמי|אולמות|גן אירועים|גני אירועים|גן האירועים)(\s|$)|אירועים$|אירועים והפקות/.test(nameOf(t)) && !/ספורט|טניס|כדור|התעמלות|ספר|ספריה|קולנוע|תיאטרון|הרצא|בניין אולמות|אבירים|נחל|תצוגה|טרמינל|מקבלי|הפועל|ספורט/.test(nameOf(t))) return 'hall';
  // מקומות בילוי: פארקים וגני שעשועים, ואטרקציות (גן חיות, מוזיאון, תצפית, פארק מים...)
  if (['park', 'playground', 'garden', 'nature_reserve'].includes(t.leisure) && t.access !== 'private') return 'park';
  if (['zoo', 'attraction', 'museum', 'viewpoint', 'theme_park', 'picnic_site', 'aquarium'].includes(t.tourism) || ['water_park', 'miniature_golf', 'amusement_arcade'].includes(t.leisure)) return 'attraction';
  if (['school', 'college', 'yeshiva', 'kindergarten'].includes(t.amenity)) return 'institution';
  if (['hospital', 'clinic', 'doctors', 'dentist'].includes(t.amenity)) return 'medical';
  if (['townhall', 'police', 'library', 'courthouse', 'fire_station'].includes(t.amenity) || t.office === 'government') return 'institution';
  if (t.tourism === 'hotel' || t.tourism === 'guest_house') return 'hotel';
  if (t.amenity === 'marketplace') return 'grocery';
  if (t.amenity === 'fuel') return 'fuel';
  if (t.amenity === 'parking' && nameOf(t)) return 'parking';
  if (t.amenity === 'pharmacy' || t.shop === 'chemist') return 'pharmacy';
  if (t.amenity === 'bank' || t.amenity === 'post_office') return t.amenity === 'bank' ? 'bank' : 'post';
  if (['restaurant', 'cafe', 'fast_food', 'ice_cream'].includes(t.amenity)) return 'food';
  if (t.shop === 'mall' || t.shop === 'department_store') return 'mall';
  if (t.shop === 'supermarket' || t.shop === 'convenience' || t.shop === 'greengrocer') return 'grocery';
  if (t.shop && t.shop !== 'vacant' && t.shop !== 'no') return 'shop';
  return null;
}
// פרטים על מקום: שעות פתיחה, טלפון, רשת, סוג
const SHOP_HE = {
  supermarket: 'סופרמרקט', convenience: 'מכולת', greengrocer: 'ירקן', variety_store: 'חנות כל-בו', department_store: 'כלבו', mall: 'קניון',
  clothes: 'ביגוד', shoes: 'נעליים', bakery: 'מאפייה', butcher: 'קצביה', chemist: 'פארם', hardware: 'כלי עבודה', doityourself: 'עשה זאת בעצמך',
  electronics: 'אלקטרוניקה', mobile_phone: 'סלולר', computer: 'מחשבים', books: 'ספרים', stationery: 'כלי כתיבה', toys: 'צעצועים',
  furniture: 'רהיטים', optician: 'אופטיקה', jewelry: 'תכשיטים', hairdresser: 'מספרה', car_repair: 'מוסך', car_parts: 'חלקי רכב', tyres: 'צמיגים',
  kiosk: 'קיוסק', florist: 'פרחים', gift: 'מתנות', beverages: 'משקאות', wine: 'יין', bicycle: 'אופניים', baby_goods: 'מוצרי תינוקות',
  cosmetics: 'קוסמטיקה', houseware: 'כלי בית', laundry: 'מכבסה', dry_cleaning: 'ניקוי יבש', tailor: 'חייט', fabric: 'בדים', sewing: 'תפירה',
  pet: 'חיות מחמד', confectionery: 'ממתקים', deli: 'מעדנייה', seafood: 'דגים', spices: 'תבלינים', alcohol: 'משקאות', lottery: 'הגרלות',
  photo: 'צילום', copyshop: 'צילום מסמכים', music: 'כלי נגינה', sports: 'ספורט', outdoor: 'טיולים', bag: 'תיקים', watches: 'שעונים',
  perfumery: 'בשמים', paint: 'צבעים', bed: 'מצעים', interior_decoration: 'עיצוב הבית', kitchen: 'מטבחים', lighting: 'תאורה', appliance: 'מכשירי חשמל',
  medical_supply: 'ציוד רפואי', hearing_aids: 'מכשירי שמיעה', religion: 'תשמישי קדושה', judaica: 'יודאיקה', wigs: 'פאות', second_hand: 'יד שנייה',
  charity: 'גמ"ח', frame: 'מסגרות', craft: 'יצירה', party: 'מסיבות', funeral_directors: 'קבורה', travel_agency: 'סוכנות נסיעות',
};
function detailsOf(t, type) {
  const d = {};
  if (t.opening_hours) d.oh = t.opening_hours;
  const ph = t.phone || t['contact:phone']; if (ph) d.ph = ph.split(';')[0].trim();
  const br = t['brand:he'] || t.brand; if (br && br !== nameOf(t)) d.br = br;
  if (type === 'shop' || type === 'grocery' || type === 'mall') d.sub = SHOP_HE[t.shop] || (t.shop === 'religion' ? 'תשמישי קדושה' : '');
  if (type === 'hall') d.sub = { events_venue: 'אולם אירועים', conference_centre: 'אולם כנסים', community_centre: 'מתנ"ס' }[t.amenity] || (/^(אולמי|גן אירועים|גני אירועים|גן האירועים)/.test(nameOf(t)) || /אירוע|שמחות/.test(nameOf(t)) ? 'אולם אירועים' : 'אולם');
  if (type === 'park') d.sub = { park: 'פארק', playground: 'גן שעשועים', garden: 'גן', nature_reserve: 'שמורת טבע' }[t.leisure];
  if (type === 'attraction') d.sub = { zoo: 'גן חיות', attraction: 'אטרקציה', museum: 'מוזיאון', viewpoint: 'תצפית', theme_park: 'פארק שעשועים', picnic_site: 'חניון פיקניק', aquarium: 'אקווריום' }[t.tourism] || { water_park: 'פארק מים', miniature_golf: 'מיני גולף', amusement_arcade: 'משחקייה' }[t.leisure];
  if (type === 'grocery' && t.amenity === 'marketplace') d.sub = 'שוק';
  if (type === 'medical') d.sub = { hospital: 'בית חולים', clinic: 'מרפאה', doctors: 'רופא', dentist: 'מרפאת שיניים' }[t.amenity];
  if (type === 'institution') d.sub = { townhall: 'עירייה', police: 'משטרה', library: 'ספרייה', courthouse: 'בית משפט', fire_station: 'כבאות' }[t.amenity] || (t.office === 'government' ? 'משרד ממשלתי' : undefined);
  if (type === 'hotel') d.sub = t.tourism === 'guest_house' ? 'צימר' : 'מלון';
  if (type === 'food') d.sub = { restaurant: 'מסעדה', cafe: 'בית קפה', fast_food: 'מזון מהיר', ice_cream: 'גלידה' }[t.amenity];
  const kos = t['diet:kosher']; if (kos && kos !== 'no') d.ko = kos === 'only' || kos === 'yes' ? 'כשר' : '';
  if (t['kashrut']) d.ko = 'כשר: ' + t['kashrut'];
  const k = [t.name, t['name:he'], t['name:en'], t.brand, t['brand:he'], t['brand:en'], t.old_name].filter((x) => x && x !== nameOf(t));
  if (k.length) d.k = [...new Set(k)].join(' ');
  if (t['addr:street']) d.ad = t['addr:street'] + (t['addr:housenumber'] ? ' ' + t['addr:housenumber'] : '');
  return Object.keys(d).length ? d : null;
}
// אזורים מסוכנים לישראלים (קשרים ב-OpenStreetMap). flag: 4 – אסור לכניסה, 8 – מסוכן
const ZONES = [
  { name: 'שטח A, H1 וחבל עזה', flag: 4, rels: [3791783, 7391021, 1473938] }, // Area A, Hebron H1, Gaza Strip
  { name: 'שטח B', flag: 8, rels: [3791784] },                               // Area B
];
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
  // ---- מעבר 0: גבולות שטח A (קשר ב-OSM) ----
  const zoneWayIds = ZONES.map(() => new Set());
  // מצלמות אכיפה שמסומנות כקשר (type=enforcement): המצלמה (device) ונקודת ההתחלה (from) שנותנת את כיוון הנסיעה
  const enfDevice = new Map(), enfFrom = new Map(); // node id → סוג / node id → id של המצלמה
  await readPbf((it) => {
    if (it.type !== 'relation') return;
    const rt = it.tags || {};
    if (rt.type === 'enforcement' && (rt.enforcement === 'maxspeed' || rt.enforcement === 'traffic_signals')) {
      const typ = rt.enforcement === 'maxspeed' ? 1 : 4;
      const dev = (it.members || []).find((m) => m.type === 'node' && m.role === 'device');
      const from = (it.members || []).find((m) => m.type === 'node' && m.role === 'from');
      if (dev) { const id = +(dev.id ?? dev.ref); if (!enfDevice.has(id) || typ === 4) enfDevice.set(id, typ); if (from) enfFrom.set(+(from.id ?? from.ref), id); }
    }
    ZONES.forEach((z, zi) => {
      if (!z.rels.includes(+it.id)) return;
      for (const m of it.members || []) if (m.type === 'way' && m.role !== 'inner') zoneWayIds[zi].add(+(m.id ?? m.ref));
    });
  });
  ZONES.forEach((z, zi) => log(`${z.name}: ${zoneWayIds[zi].size} קטעי גבול`));
  const zoneWays = ZONES.map(() => []);

  // ---- מעבר 1: כבישים ומבנים עם כתובת ----
  const ways = [];      // {cls, name, oneway, speed, rb, refs}
  const bways = [];     // מבנים: {kind, name, type, street, hn, city, refs}
  let nWays = 0;
  await readPbf((it) => {
    if (it.type !== 'way') return;
    nWays++;
    const t = it.tags || {};
    zoneWayIds.forEach((set, zi) => { if (set.has(+it.id)) zoneWays[zi].push(it.refs); });
    // כביש שמסומן "בבנייה" אבל תאריך הפתיחה שלו כבר עבר – פתוח בפועל (המפה עוד לא עודכנה)
    let hw = t.highway;
    if (hw === 'construction' && SPEED[t.construction] !== undefined && /^\d{4}-\d{2}(-\d{2})?$/.test(t.opening_date || '') && t.opening_date <= TODAY) { hw = t.construction; nOpened++; }
    const yes = (v) => v === 'yes' || v === 'designated';
    const busOnly = (t.access === 'no' || t.motor_vehicle === 'no' || t.motorcar === 'no') && (yes(t.bus) || yes(t.psv) || yes(t.taxi));
    if (hw && SPEED[hw] !== undefined && t.access !== 'private' && (t.access !== 'no' || busOnly) && t.area !== 'yes') {
      let oneway = 0;
      if (t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.junction === 'roundabout' || hw === 'motorway') oneway = 1;
      if (t.oneway === '-1') oneway = -1;
      const legal = parseInt(t.maxspeed, 10) > 0 ? parseInt(t.maxspeed, 10) : 0;
      const ms = legal || SPEED[hw];
      const flags = (t.toll === 'yes' ? 1 : 0) | (busOnly ? 2 : 0);
      ways.push({ cls: hw, name: nameOf(t) || (t.ref ? 'כביש ' + t.ref.split(';')[0] : ''), dest: destOf(t), lanes: lanesOf(t, oneway), oneway, speed: ms, max: legal, flags, rb: t.junction === 'roundabout' ? 1 : 0, refs: it.refs });
      return;
    }
    const pt = placeType(t), nm = nameOf(t);
    const hasAddr = t['addr:street'] && t['addr:housenumber'];
    if ((pt && nm) || hasAddr) {
      bways.push({ name: nm, type: pt, det: pt ? detailsOf(t, pt) : null, street: t['addr:street'], hn: t['addr:housenumber'], city: t['addr:city'], refs: it.refs.slice(0, 6) });
    }
  });
  log(`כבישים שתאריך הפתיחה שלהם עבר (סומנו בבנייה): ${nOpened}`);
  log(`מעבר 1: ${nWays} דרכים, נשמרו ${ways.length} כבישים ו-${bways.length} מבנים`);

  // מזהים נדרשים
  let total = 0; for (const w of ways) total += w.refs.length; for (const b of bways) total += b.refs.length; for (const zw of zoneWays) for (const r of zw) total += r.length;
  const need = new Float64Array(total); let q = 0;
  for (const zw of zoneWays) for (const r of zw) for (const x of r) need[q++] = +x;
  for (const w of ways) for (const r of w.refs) need[q++] = +r;
  for (const b of bways) for (const r of b.refs) need[q++] = +r;
  need.sort();
  let u = 0; for (let i = 0; i < need.length; i++) if (i === 0 || need[i] !== need[i - 1]) need[u++] = need[i];
  const ids = need.subarray(0, u);
  const find = (id) => { let lo = 0, hi = ids.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; const v = ids[m]; if (v === id) return m; if (v < id) lo = m + 1; else hi = m - 1; } return -1; };
  const lon = new Float64Array(u).fill(NaN), lat = new Float64Array(u).fill(NaN);
  log(`צמתים נדרשים: ${u}`);

  // ---- מעבר 2: נקודות ----
  const cityNodes = [], places = [], addrs = [], alerts = [], fromPt = new Map();
  const DIRS = { N: 0, NNE: 22, NE: 45, ENE: 67, E: 90, ESE: 112, SE: 135, SSE: 157, S: 180, SSW: 202, SW: 225, WSW: 247, W: 270, WNW: 292, NW: 315, NNW: 337 };
  const dirOf = (v) => { if (v == null) return -1; const n = parseFloat(v); if (!isNaN(n) && /^\s*-?\d/.test(v)) return ((Math.round(n) % 360) + 360) % 360; return DIRS[String(v).toUpperCase()] ?? -1; };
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
    if (pt && nm) places.push({ name: nm, type: pt, lon: it.lon, lat: it.lat, det: detailsOf(t, pt) });
    // התראות: מצלמות מהירות, מפגשי רכבת, פסי האטה
    if (enfFrom.has(+it.id)) fromPt.set(enfFrom.get(+it.id), { lon: it.lon, lat: it.lat });
    if (enfDevice.has(+it.id)) alerts.push({ type: enfDevice.get(+it.id), lon: it.lon, lat: it.lat, dir: dirOf(t.direction), id: +it.id });
    else if (t.highway === 'speed_camera' || t.enforcement === 'maxspeed') alerts.push({ type: t['camera:type'] === 'red_light' || t.enforcement === 'traffic_signals' ? 4 : 1, lon: it.lon, lat: it.lat, dir: dirOf(t.direction) });
    else if (t.railway === 'level_crossing') alerts.push({ type: 2, lon: it.lon, lat: it.lat });
    else if (['bump', 'hump', 'table', 'cushion'].includes(t.traffic_calming)) alerts.push({ type: 3, lon: it.lon, lat: it.lat });
    if (t['addr:street'] && t['addr:housenumber']) addrs.push({ street: t['addr:street'], hn: t['addr:housenumber'], cityName: t['addr:city'], lon: it.lon, lat: it.lat });
  });
  // כיוון המצלמה מהקשר: מנקודת ה-from אל המצלמה; ואיחוד מצלמות כפולות (אותו סוג, עד 25 מ')
  for (const a of alerts) if (a.id != null) {
    const f = fromPt.get(a.id);
    if (f && a.dir < 0) { const dx = (a.lon - f.lon) * Math.cos(a.lat * Math.PI / 180), dy = a.lat - f.lat; a.dir = Math.round(((Math.atan2(dx, dy) * 180 / Math.PI) + 360) % 360); }
    delete a.id;
  }
  for (let i = alerts.length - 1; i >= 0; i--) {
    const a = alerts[i]; if (a.type !== 1 && a.type !== 4) continue;
    if (alerts.some((b, j) => j < i && (b.type === 1 || b.type === 4) && Math.abs(b.lon - a.lon) < 0.0003 && Math.abs(b.lat - a.lat) < 0.00025 && (b.dir < 0 || a.dir < 0 || Math.abs(((b.dir - a.dir + 540) % 360) - 180) < 45))) alerts.splice(i, 1);
  }
  log(`מצלמות: ${alerts.filter((a) => a.type === 1).length} מהירות, ${alerts.filter((a) => a.type === 4).length} רמזור, ${alerts.filter((a) => (a.type === 1 || a.type === 4) && a.dir >= 0).length} עם כיוון`);
  log(`מעבר 2: ${cityNodes.length} יישובים, ${places.length} מקומות, ${addrs.length} כתובות בנקודות`);

  for (const b of bways) {
    let x = 0, y = 0, n = 0;
    for (const r of b.refs) { const i = find(+r); if (i >= 0 && !isNaN(lon[i])) { x += lon[i]; y += lat[i]; n++; } }
    if (!n) continue; x /= n; y /= n;
    if (b.type && b.name) places.push({ name: b.name, type: b.type, lon: x, lat: y, det: b.det });
    if (b.street && b.hn) addrs.push({ street: b.street, hn: b.hn, cityName: b.city, lon: x, lat: y });
  }
  bways.length = 0;
  require('./overture').addOverture(opt('--overture'), places, log);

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

  // ---- שטח A: חיבור קטעי הגבול לטבעות, ומילוי לרשת של שורות ----
  function zoneRaster(areaWays) {
  const ringsLL = [];
  {
    const segs = areaWays.map((r) => r.map((x) => +x));
    const used = new Array(segs.length).fill(false);
    const byEnd = new Map();
    const addEnd = (id, i) => { let a = byEnd.get(id); if (!a) byEnd.set(id, (a = [])); a.push(i); };
    segs.forEach((r, i) => { addEnd(r[0], i); addEnd(r[r.length - 1], i); });
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = true; let ring = segs[i].slice();
      for (let guard = 0; guard < 100000 && ring[0] !== ring[ring.length - 1]; guard++) {
        const end = ring[ring.length - 1];
        const nx = (byEnd.get(end) || []).find((j) => !used[j]);
        if (nx === undefined) break;
        used[nx] = true;
        const r = segs[nx];
        ring = ring.concat(r[0] === end ? r.slice(1) : r.slice(0, -1).reverse());
      }
      const pts = ring.map(find).filter((k) => k >= 0 && !isNaN(lon[k])).map((k) => [lon[k], lat[k]]);
      if (pts.length >= 4) ringsLL.push(pts);
    }
  }
  const AREA_STEP = 0.001;
  const areaRows = new Map(); // שורה -> [x0,x1,x0,x1,...]
  if (ringsLL.length) {
    let y0 = Infinity, y1 = -Infinity;
    for (const r of ringsLL) for (const p of r) { if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    for (let row = Math.floor(y0 / AREA_STEP); row <= Math.ceil(y1 / AREA_STEP); row++) {
      const y = (row + 0.5) * AREA_STEP, xs = [];
      for (const r of ringsLL) for (let k = 0; k < r.length; k++) {
        const a = r[k], b = r[(k + 1) % r.length];
        if ((a[1] <= y) !== (b[1] <= y)) xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
      if (xs.length >= 2) { xs.sort((p, q2) => p - q2); areaRows.set(row, xs); }
    }
  }
  const inZone = (x, y) => {
    const xs = areaRows.get(Math.floor(y / AREA_STEP)); if (!xs) return false;
    let n = 0; for (const v of xs) { if (v > x) break; n++; } return n % 2 === 1;
  };
  return { inZone, rings: ringsLL.length, rows: areaRows.size };
  }
  const zoneTests = ZONES.map((z, zi) => { const r = zoneRaster(zoneWays[zi]); log(`${z.name}: ${r.rings} טבעות`); return r.rows ? r.inZone : null; });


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
    let flags = w.flags;
    ZONES.forEach((z, zi) => {
      const test = zoneTests[zi]; if (!test) return;
      let n = 0; for (const c of coords) if (test(c[0], c[1])) n++;
      if (n * 2 >= coords.length) flags |= z.flag;
    });
    if (flags & 4) flags &= ~8;
    // ליד כפרים ערביים: כביש שעובר עד כ-250 מ' משטח A/B (גם אם הוא עצמו בשטח C) – flag 16
    if (!(flags & 12)) {
      let near = 0;
      for (const c of coords) {
        let hit = false;
        for (const [dx, dy] of [[0.0026, 0], [-0.0026, 0], [0, 0.0022], [0, -0.0022], [0.0018, 0.0016], [-0.0018, 0.0016], [0.0018, -0.0016], [-0.0018, -0.0016]]) {
          if (zoneTests.some((tz) => tz && tz(c[0] + dx, c[1] + dy))) { hit = true; break; }
        }
        if (hit) near++;
      }
      if (near >= 3 || near * 3 >= coords.length) flags |= 16;
    }
    outWays.push({ cls: w.cls, name: w.name, dest: w.dest, lanes: w.lanes, oneway: w.oneway, speed: w.speed, max: w.max, flags, rb: w.rb, coords, nodes, city: w.name ? nearestCity(sx / coords.length, sy / coords.length) : -1 });
  }
  log(`כבישים: ${outWays.length}, צמתים בגרף: ${gn}`);

  const res = writeKnmap(output, {
    meta: { name: regionName, attribution: '© תורמי OpenStreetMap (ODbL); מקומות נוספים: Overture Maps Foundation (CDLA-Permissive-2.0)', bbox },
    ways: outWays, cities, places, alerts, addrs: addrs.map((a) => ({ street: a.street, hn: a.hn, city: a.city, lon: a.lon, lat: a.lat })),
  });
  log(`נכתב ${output}: ${(res.bytes / 1e6).toFixed(1)}MB, ${res.geometry} נקודות, ${res.addrs} כתובות, SHA-256 ${res.sha}`);
})().catch((e) => { console.error(e); process.exit(1); });
