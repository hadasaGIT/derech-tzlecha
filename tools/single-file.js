// מאחד את האפליקציה לקובץ HTML אחד (לתצוגה מקדימה בדפדפן)
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'app');
let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(dir, 'style.css'), 'utf8');
const map = fs.readFileSync(path.join(dir, 'data', 'map.knmap')).toString('base64');
const app = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
html = html.replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + css + '</style>')
  .replace('<script src="app.js"></script>', () => '<script>window.KN_MAP_B64="' + map + '";</script>\n<script>\n' + app + '</script>');
const out = process.argv[2] || path.join(__dirname, '..', 'dist', 'index.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('נוצר', out, (html.length / 1024).toFixed(0) + 'KB');
