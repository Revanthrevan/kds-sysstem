// One fingerprint of everything the app is built from.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const list = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? list(path.join(d, e.name)) : [path.join(d, e.name)])).sort();
function sourceHash() {
  const h = crypto.createHash('sha256');
  for (const f of [path.join(__dirname, 'AndroidManifest.xml'), ...list(path.join(__dirname, 'res')), ...list(path.join(__dirname, 'src'))]) h.update(path.relative(__dirname, f).replace(/\\/g, '/') + '\0').update(fs.readFileSync(f)).update('\0');
  return h.digest('hex');
}
module.exports = { sourceHash };
if (require.main === module) process.stdout.write(sourceHash());
