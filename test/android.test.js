// The packed Android app: built from the present source, and handed out by the main PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { sourceHash } = require('../android/source-hash');
const { startApi } = require('./helpers');

const apk = fs.readFileSync(path.join(__dirname, '../public/SmashBoard.apk'));
function unpack(name) {                         // finds one file in the zip through its list at the end
  let end = apk.length - 22; while (apk.readUInt32LE(end) !== 0x06054b50) end--;
  let at = apk.readUInt32LE(end + 16);
  for (let i = apk.readUInt16LE(end + 10); i > 0; i--) {
    const n = apk.readUInt16LE(at + 28), start = apk.readUInt32LE(at + 42);
    if (apk.toString('utf8', at + 46, at + 46 + n) === name) {
      const from = start + 30 + apk.readUInt16LE(start + 26) + apk.readUInt16LE(start + 28), data = apk.subarray(from, from + apk.readUInt32LE(at + 20));
      return apk.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(data) : data;
    }
    at += 46 + n + apk.readUInt16LE(at + 30) + apk.readUInt16LE(at + 32);
  }
}

test('the packed app was built from the present source (else run android/build.sh)', () => assert.equal(unpack('assets/source.txt').toString(), sourceHash()));

test('the main PC hands out the app at a short address, as an Android app', async () => {
  const api = await startApi();
  try {
    const r = await fetch(api.base + '/app'); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(Buffer.from(await r.arrayBuffer()).equals(apk), true);
  } finally { await api.close(); }
});
