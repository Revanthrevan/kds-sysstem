// The main PC for the emulator test: the real program with a few orders, a pretend voice, and /test, which says what is connected.
const http = require('http');
const { freshDb, seedOrder } = require('../test/helpers');
const { createApp } = require('../src/app');
const auth = require('../src/auth'), display = require('../src/display');

const wav = (() => { const n = 16000, b = Buffer.alloc(44 + n * 2); b.write('RIFF'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return b; })();
const db = freshDb(); auth.seedUsers(db, { ADMIN_PIN: '111111' });
const app = createApp(db, { speechEngine: async () => wav, appDir: process.env.APP_DIR, quietMs: process.env.QUIET_MS ? +process.env.QUIET_MS : undefined });
display.saveConfig(db, 'Admin', { voice: { ...display.config(db).voice, enabled: true } });
for (let i = 1; i <= 9; i++) seedOrder(db, [['Masala Dosa', '', (i % 3) + 1], ['Plain Dosa', '', 1]], 500 + i);
let spoken = 0, turned = 0;
http.createServer((q, s) => {
  if (q.url === '/test') { const roles = [...app.clients].map(c => c.role); return s.end(JSON.stringify({ tv: roles.filter(r => r === 'tv').length, board: roles.filter(r => r !== 'tv').length, spoken, turned, moved: require('../src/orders').openOrders(db).flatMap(o => o.items).filter(i => i.tawa).length })); }
  if (q.url.startsWith('/api/speech?text')) spoken++;
  if (q.url.startsWith('/ping?app=')) turned = Number(new URL(q.url, 'http://x').searchParams.get('turned'));
  app.handle(q, s);
}).listen(3100, '0.0.0.0', () => console.log('ready'));
setInterval(() => app.send('ping', 1), 5000);
