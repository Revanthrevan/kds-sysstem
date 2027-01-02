// Finds the main PC on the shop network by asking every neighbour "are you a Smash Board?". Its address may change at any time; what it answers does not.
const http = require('http');
const os = require('os');

const PRIVATE = /^(192\.168|10\.\d+|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/;

// { host, id, version } of the board at this address, or null. A second POS (relay) is not a board.
function ask(host, { port = 3100, ms = 3000 } = {}) {
  return new Promise(done => {
    let text = '';
    const req = http.get({ host, port, path: '/ping', agent: false }, res => {
      res.setEncoding('utf8');
      res.on('data', d => { text += d; if (text.length > 4096) req.destroy(); });
      res.on('end', () => { try { const p = JSON.parse(text); finish(p && p.kds === true && !p.relay ? { host, id: p.id || null, version: p.version || null } : null); } catch (e) { finish(null); } });
    });
    const timer = setTimeout(() => req.destroy(), ms);
    const finish = r => { clearTimeout(timer); done(r); };
    req.on('error', () => finish(null)); req.on('close', () => finish(null));
  });
}

// every address of the networks this PC is on (the last number 1 to 254)
function neighbours(nets = os.networkInterfaces()) {
  const own = Object.values(nets).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal && PRIVATE.test(i.address)).map(i => i.address.replace(/\d+$/, ''));
  return [...new Set(own)].flatMap(net => Array.from({ length: 254 }, (_, i) => net + (i + 1)));
}

async function pass(addresses, workers, opts) {
  const left = [...addresses], found = [];
  await Promise.all(Array.from({ length: workers }, async () => { while (left.length) { const r = await ask(left.shift(), opts); if (r) found.push(r); } }));
  return found;
}

// quick first; if nobody answers, once more with patience, because busy Wi-Fi loses some questions
async function search(addresses, { port } = {}) {
  const found = await pass(addresses, 64, { port, ms: 1500 });
  return found.length ? found : pass(addresses, 48, { port, ms: 3500 });
}

module.exports = { ask, neighbours, search };
