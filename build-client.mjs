// Собирает index.html (или public/index.html, если есть папка public): вставляет движок правил в клиент.
import fs from 'node:fs';
const eng = fs.readFileSync('game-engine.js', 'utf8').replace(/^export /gm, '');
const src = fs.readFileSync('client.src.html', 'utf8');
const out = fs.existsSync('public') ? 'public/index.html' : 'index.html';
const stamp = new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
fs.writeFileSync(out, src.replace('/*ENGINE*/', () => eng).replace(/__BUILD__/g, stamp)); // номер версии = дата и время сборки
console.log(out + ' собран');
