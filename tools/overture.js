// מקומות מ-Overture Maps (רישיון CDLA-Permissive-2.0) – משלים את OpenStreetMap בחנויות, מסעדות ועסקים.
// הקלט: קובץ JSON-lines שהופק ב-DuckDB (ראו map-build.yml). מוסיפים רק מקומות עם שם בעברית, ברמת ודאות סבירה,
// מסוגים שנהג מחפש – ומדלגים על מה שכבר קיים ב-OSM באותו מקום.
const fs = require('fs');

// סוג Overture (basic_category) ← [הסוג אצלנו, תיאור בעברית]
const MAP = {
  restaurant: ['food', 'מסעדה'], casual_eatery: ['food', 'מזון מהיר'], fast_food_restaurant: ['food', 'מזון מהיר'],
  coffee_shop: ['food', 'בית קפה'], cafe: ['food', 'בית קפה'], food_truck_stand: ['food', 'דוכן אוכל'], smoothie_juice_bar: ['food', 'מיצים'],
  food_court: ['food', 'מתחם אוכל'], food_and_drink: ['food', 'אוכל'],
  food_and_beverage_store: ['grocery', 'מזון'], convenience_store: ['grocery', 'מכולת'], superstore: ['grocery', 'סופרמרקט'],
  warehouse_club_store: ['grocery', 'סופרמרקט'], discount_store: ['grocery', 'חנות הנחות'], farmers_market: ['grocery', 'שוק'], market: ['grocery', 'שוק'],
  fashion_and_apparel_store: ['shop', 'ביגוד'], hardware_home_and_garden_store: ['shop', 'לבית ולגינה'], shopping: ['shop', ''],
  electronics_store: ['shop', 'אלקטרוניקה'], flowers_and_gifts_store: ['shop', 'פרחים ומתנות'], sporting_goods_store: ['shop', 'ספורט'],
  animal_and_pet_store: ['shop', 'חיות מחמד'], toys_and_games_store: ['shop', 'צעצועים'], vehicle_parts_store: ['shop', 'חלקי רכב'],
  books_music_and_video_store: ['shop', 'ספרים'], arts_crafts_and_hobby_store: ['shop', 'יצירה'], specialty_store: ['shop', ''],
  second_hand_store: ['shop', 'יד שנייה'], personal_care_and_beauty_store: ['shop', 'טואלטיקה'], musical_instrument_and_pro_audio_store: ['shop', 'כלי נגינה'],
  office_supply_store: ['shop', 'ציוד משרדי'], auto_dealer: ['shop', 'סוכנות רכב'], vehicle_dealer: ['shop', 'סוכנות רכב'],
  automotive_service: ['shop', 'מוסך'], vehicle_service: ['shop', 'מוסך'], printing_service: ['shop', 'דפוס'], laundry_service: ['shop', 'מכבסה'],
  shopping_mall: ['mall', 'קניון'], department_store: ['mall', 'כלבו'],
  pharmacy_and_drug_store: ['pharmacy', 'בית מרקחת'],
  hospital: ['medical', 'בית חולים'], dental_clinic: ['medical', 'מרפאת שיניים'], health_care: ['medical', 'מרפאה'],
  diagnostics_imaging_or_lab_service: ['medical', 'מכון בדיקות'], vision_or_eye_care_clinic: ['medical', 'עיניים'], outpatient_care_facility: ['medical', 'מרפאה'],
  physical_medicine_and_rehabilitation: ['medical', 'פיזיותרפיה'], specialized_health_care: ['medical', 'מרפאה'], medical_service: ['medical', 'מרפאה'],
  emergency_department: ['medical', 'מיון'], emergency_or_urgent_care_facility: ['medical', 'מוקד רפואי'], primary_care_or_general_clinic: ['medical', 'מרפאה'],
  pediatric_clinic: ['medical', 'מרפאת ילדים'], specialized_medical_facility: ['medical', 'מרפאה'],
  bank_or_credit_union: ['bank', 'בנק'], atm: ['bank', 'כספומט'], shipping_or_delivery_service: ['post', 'משלוחים'],
  gas_station: ['fuel', 'תחנת דלק'], fueling_station: ['fuel', 'תחנת דלק'],
  government_office: ['institution', 'משרד ממשלתי'], government_department: ['institution', 'משרד ממשלתי'], community_and_government: ['institution', 'שירות ציבורי'],
  courthouse: ['institution', 'בית משפט'], police_station: ['institution', 'משטרה'], fire_station: ['institution', 'כבאות'], library: ['institution', 'ספרייה'],
  place_of_learning: ['institution', 'מוסד לימודים'], education: ['institution', 'מוסד לימודים'], preschool: ['institution', 'גן ילדים'],
  elementary_school: ['institution', 'בית ספר'], middle_school: ['institution', 'בית ספר'], high_school: ['institution', 'בית ספר'],
  college_university: ['institution', 'מכללה'], specialty_school: ['institution', 'מוסד לימודים'], religious_organization: ['institution', 'מוסד תורני'],
  social_or_community_service: ['institution', 'שירות קהילתי'],
  jewish_place_of_worship: ['synagogue', 'בית כנסת'],
  community_center: ['hall', 'מתנ"ס'], event_venue: ['hall', 'אולם אירועים'],
  hotel: ['hotel', 'מלון'], lodging: ['hotel', 'לינה'], private_lodging: ['hotel', 'צימר'], bed_and_breakfast: ['hotel', 'צימר'], resort: ['hotel', 'מלון'],
  park: ['park', 'פארק'], playground: ['park', 'גן שעשועים'], national_park: ['park', 'גן לאומי'], nature_reserve: ['park', 'שמורת טבע'], garden: ['park', 'גן'],
  museum: ['attraction', 'מוזיאון'], zoo: ['attraction', 'גן חיות'], aquarium: ['attraction', 'אקווריום'], amusement_park: ['attraction', 'פארק שעשועים'],
  planetarium: ['attraction', 'פלנטריום'], science_attraction: ['attraction', 'מוזיאון מדע'], animal_attraction: ['attraction', 'חוות חיות'],
  parking: ['parking', 'חניה'],
};
// אולמות: רק אם השם אומר שזה אולם (event_or_party_service כולל גם צלמים, תקליטנים וכו')
const HALL_NAME = /(^|\s)(אולם|אולמי|אולמות|גן אירועים|גני אירועים|גן האירועים)(\s|$)/;
const HEB = /[\u05D0-\u05EA]/;
const norm = (s) => s.replace(/["'״׳`\-–־.,()]/g, ' ').replace(/\s+/g, ' ').trim();
function clean(name) {
  let s = name.replace(/^[^\p{L}\d"]+/u, '').replace(/\(?\+?972[\d\s-]{7,}\)?|\(?0\d{1,2}[\s-]?\d{3}[\s-]?\d{4}\)?/g, '').replace(/\s*[|•]\s*.*$/, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/[\s\-–,]+$/, '');
  if (s.length > 48) { const cut = s.slice(0, 48); s = cut.slice(0, Math.max(cut.lastIndexOf(' '), 24)).trim(); }
  return s;
}

function addOverture(file, places, log) {
  if (!file || !fs.existsSync(file)) { log('אין קובץ Overture – ממשיכים בלי'); return; }
  // רשת של מקומות OSM לבדיקת כפילויות (תאים של כ-150 מ')
  const C = 0.0015, grid = new Map(), key = (x, y) => Math.floor(x / C) + ':' + Math.floor(y / C);
  const addGrid = (p, n) => { const k = key(p.lon, p.lat); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push([n, p.lon, p.lat]); };
  for (const p of places) if (p.type !== 'place') addGrid(p, norm(p.name));
  const dup = (n, lon, lat) => {
    const cx = Math.floor(lon / C), cy = Math.floor(lat / C);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [m, x, y] of grid.get(cx + i + ':' + (cy + j)) || []) {
      if (Math.abs(x - lon) > C || Math.abs(y - lat) > C) continue;
      if (m === n || (m.length >= 3 && n.length >= 3 && (m.includes(n) || n.includes(m)))) return true;
    }
    return false;
  };
  let read = 0, added = 0, skipDup = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue; read++;
    const o = JSON.parse(line);
    if (o.conf < 0.6 || !o.name || !HEB.test(o.name) || /נסגר|סגור לצמיתות|לא פעיל/.test(o.name)) continue;
    let m = MAP[o.basic];
    if (!m && o.basic === 'event_or_party_service' && HALL_NAME.test(o.name)) m = ['hall', 'אולם אירועים'];
    if (!m) continue;
    const name = clean(o.name); if (name.length < 2) continue;
    if (/^(קניון|מרכז מסחרי|מרכז קניות)\s/.test(name)) m = ['mall', 'קניון'];
    const n = norm(name);
    if (dup(n, o.lon, o.lat)) { skipDup++; continue; }
    const det = {};
    if (m[1]) det.sub = m[1];
    if (o.addr && HEB.test(o.addr)) det.ad = o.addr.slice(0, 60);
    if (o.phone) det.ph = o.phone.replace(/^\+972\s?/, '0').replace(/\s+/g, '');
    if (o.brand && o.brand !== name) det.br = o.brand;
    places.push({ name, type: m[0], lon: o.lon, lat: o.lat, det: Object.keys(det).length ? det : null });
    addGrid({ lon: o.lon, lat: o.lat }, n); added++;
  }
  log(`Overture: ${read} רשומות, נוספו ${added}, ${skipDup} כבר היו ב-OSM`);
}
module.exports = { addOverture };
