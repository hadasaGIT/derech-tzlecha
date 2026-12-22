// יוצר את app/lk.js מהמפתח הסודי (LICENSE_SECRET, 64 תווי hex) בזמן הבנייה.
// המפתח לא נשמר בקוד המקור; בקובץ שנוצר הוא מוסתר כצירוף של שני מערכים.
const fs = require('fs'), crypto = require('crypto');
const hex = (process.env.LICENSE_SECRET || '').trim().toLowerCase();
const out = require('path').join(__dirname, '..', 'app', 'lk.js');
if (!hex) { console.log('::warning::LICENSE_SECRET לא הוגדר – האפליקציה תיבנה בלי נעילה'); try { fs.unlinkSync(out); } catch (e) {} process.exit(0); }
if (!/^[0-9a-f]{64}$/.test(hex)) { console.error('LICENSE_SECRET צריך להיות 64 תווי hex'); process.exit(1); }
const key = Buffer.from(hex, 'hex'), b = crypto.randomBytes(37), a = [];
for (let i = 0; i < key.length; i++) a.push(key[i] ^ b[(i * 7 + 3) % b.length]);
fs.writeFileSync(out, `window.__DT_LK={a:[${a}],b:[${[...b]}]};\n`);
console.log('נוצר קובץ מפתח רישיון');
