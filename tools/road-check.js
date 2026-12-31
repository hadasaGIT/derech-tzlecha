// בדיקה: כבישים באזור שלא נכנסו למפה (בבנייה, חסומים, פרטיים) – כדי למצוא דרך שחסרה
const fs = require('fs'); const { Writable } = require('stream'); const parseOSM = require('osm-pbf-parser');
const [input, bb] = [process.argv[2], process.argv[3].split(',').map(Number)];
const SPEED = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
const nodes = new Set(); const out = [];
fs.createReadStream(input).pipe(parseOSM()).pipe(new Writable({ objectMode: true, write(items, e, next) {
  for (const it of items) {
    if (it.type === 'node') { if (it.lon >= bb[0] && it.lon <= bb[2] && it.lat >= bb[1] && it.lat <= bb[3]) nodes.add(it.id); }
    else if (it.type === 'way' && it.tags && it.tags.highway && it.refs.some((r) => nodes.has(r))) {
      const t = it.tags, hw = t.highway;
      const excluded = !SPEED.has(hw) ? 'סוג ' + hw : t.access === 'private' || t.access === 'no' ? 'access=' + t.access : t.area === 'yes' ? 'area' : t.motor_vehicle === 'no' || t.motorcar === 'no' ? 'רכב אסור' : '';
      const major = /^(motorway|trunk|primary|secondary|tertiary)/.test(hw) || /^(motorway|trunk|primary|secondary|tertiary)/.test(t.construction || t.proposed || '');
      if (excluded && (major || hw === 'construction' || hw === 'proposed' || hw === 'road' || (t.name && hw !== 'footway' && hw !== 'cycleway' && hw !== 'path' && hw !== 'steps' && hw !== 'pedestrian' && hw !== 'track' && hw !== 'service')))
        out.push([it.id, excluded, t.name || t.ref || '', t.construction || t.proposed || '', t.opening_date || t.check_date || '', t.oneway || ''].join(' | '));
    }
  }
  next(); } })).on('finish', () => { console.log(out.length + ' דרכים לא במפה:'); console.log(out.join('\n')); });
