/* דרך צלחה – הפעלה בקוד לכל מכשיר, בלי אינטרנט.
 * קוד המכשיר נגזר מפרטי המכשיר. קוד ההפעלה הוא חתימה (HMAC-SHA256) של קוד המכשיר
 * במפתח סודי שנמצא רק אצל בעלת האפליקציה ובקובץ lk.js שנוצר בזמן הבנייה.
 * הבדיקה נעשית כולה במכשיר, פעם אחת בפתיחה, ולא מעכבת את טעינת המפה.
 */
'use strict';
(function () {
  const TRIAL_DAYS = 7;
  const CONTACT = 'לרכישה וקבלת קוד הפעלה: 055-677-0855'; // מוצג במסך ההפעלה
  const $ = (id) => document.getElementById(id);
  const ls = {
    get(k) { try { return localStorage.getItem('dt_' + k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('dt_' + k, v); } catch (e) { /* בלי אחסון */ } },
  };
  const group = (s, n) => s.match(new RegExp('.{1,' + n + '}', 'g')).join('-');
  const digitsOf = (bytes, len) => {
    let v = 0n; for (const b of bytes) v = (v << 8n) | BigInt(b);
    return (v % (10n ** BigInt(len))).toString().padStart(len, '0');
  };
  async function sha256(text) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }
  async function hmac(keyBytes, text) {
    const k = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text)));
  }
  function secretKey() {
    const lk = window.__DT_LK; if (!lk) return null;
    const out = new Uint8Array(lk.a.length);
    for (let i = 0; i < out.length; i++) out[i] = lk.a[i] ^ lk.b[(i * 7 + 3) % lk.b.length];
    return out;
  }
  async function deviceCode() {
    const P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Device;
    let id = '', info = {};
    try { id = (await P.getId()).identifier || ''; } catch (e) { /* */ }
    try { info = await P.getInfo(); } catch (e) { /* */ }
    if (!id) { id = ls.get('rid'); if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16)).join(''); ls.set('rid', id); } }
    const h = await sha256(['DTDEV1', id, info.manufacturer || '', info.model || ''].join('|'));
    return digitsOf(h.slice(0, 6), 9);
  }
  async function expectedCode(key, dev) { return digitsOf((await hmac(key, 'DTACT1|' + dev)).slice(0, 10), 18); }
  const clean = (s) => String(s || '').replace(/\D/g, '');

  function overlay(dev, expired, daysLeft, key) {
    const o = document.createElement('div'); o.id = 'licOverlay';
    o.innerHTML = `
      <div class="licBox">
        <div class="licTitle">${expired ? 'תקופת הניסיון הסתיימה' : 'הפעלת דרך צלחה'}</div>
        <div class="licText">${expired ? 'כדי להמשיך לנווט, יש להפעיל את האפליקציה בקוד.' : `נשארו ${daysLeft} ימי ניסיון. אפשר להפעיל עכשיו או להמשיך בניסיון.`}</div>
        <div class="licLbl">קוד המכשיר שלך</div>
        <div class="licDev"></div>
        <div class="licLbl">קוד הפעלה</div>
        <input id="licInput" type="text" inputmode="numeric" autocomplete="off" placeholder="000-000-000-000-000-000" dir="ltr">
        <div id="licErr" class="licErr"></div>
        <button id="licOk" class="bigBtn primary">הפעלה</button>
        ${expired ? '' : '<button id="licLater" class="bigBtn">המשך בניסיון</button>'}
        <div class="licContact"></div>
      </div>`;
    o.querySelector('.licDev').textContent = group(dev, 3);
    o.querySelector('.licContact').textContent = CONTACT || 'קוד הפעלה מקבלים ממי שמכר לך את האפליקציה. מקריאים לו את קוד המכשיר.';
    document.body.appendChild(o);
    const inp = o.querySelector('#licInput');
    inp.addEventListener('input', () => {
      const d = clean(inp.value).slice(0, 18); inp.value = d ? group(d, 3) : '';
      o.querySelector('#licErr').textContent = '';
    });
    o.querySelector('#licOk').onclick = async () => {
      const got = clean(inp.value);
      if (got.length !== 18) { o.querySelector('#licErr').textContent = 'קוד ההפעלה צריך להיות 18 ספרות'; return; }
      if (got === await expectedCode(key, dev)) {
        ls.set('act', got); o.remove(); window.DT_LICENSE = { state: 'active', device: dev };
        document.dispatchEvent(new CustomEvent('dt-license'));
      } else o.querySelector('#licErr').textContent = 'הקוד לא מתאים למכשיר הזה. בדקו שהוקלד נכון.';
    };
    const later = o.querySelector('#licLater'); if (later) later.onclick = () => o.remove();
  }

  async function check() {
    const key = secretKey();
    const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    // תצוגה מקדימה בדפדפן, או גרסה שנבנתה בלי מפתח: בלי נעילה
    if (!native || !key || !(window.crypto && crypto.subtle)) { window.DT_LICENSE = { state: 'open' }; return; }
    const dev = await deviceCode();
    const saved = ls.get('act');
    if (saved && saved === await expectedCode(key, dev)) { window.DT_LICENSE = { state: 'active', device: dev }; return; }
    let start = Number(ls.get('trial'));
    if (!start) { start = Date.now(); ls.set('trial', String(start)); }
    const daysLeft = Math.ceil(TRIAL_DAYS - (Date.now() - start) / 864e5);
    const expired = daysLeft <= 0;
    window.DT_LICENSE = { state: expired ? 'expired' : 'trial', device: dev, daysLeft: Math.max(0, daysLeft), open: () => overlay(dev, false, daysLeft, key) };
    // בניסיון: מסך ההפעלה מוצג פעם ביום; כשנגמר – תמיד, ואי אפשר לסגור
    const today = new Date().toDateString();
    if (expired || ls.get('shown') !== today) { ls.set('shown', today); overlay(dev, expired, daysLeft, key); }
  }
  window.DT_LICENSE = { state: 'checking' };
  const run = () => check().catch(() => { window.DT_LICENSE = { state: 'open' }; }).then(() => document.dispatchEvent(new CustomEvent('dt-license')));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
