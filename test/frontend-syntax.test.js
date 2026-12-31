const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Every browser script must at least parse: one stray quote breaks a whole screen.
test('all public/*.js files are valid JavaScript', () => {
  const dir = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
    const r = spawnSync(process.execPath, ['--check', path.join(dir, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f} has a syntax error:\n${r.stderr}`);
  }
});

test('the page scripts share one scope: no two of them use the same top-level name', () => {
  const seen = new Map(), clash = [], dir = path.join(__dirname, '..', 'public');
  for (const [, f] of fs.readFileSync(path.join(dir, 'index.html'), 'utf8').matchAll(/<script src="([^"]+)"/g))
    for (const [, one, many] of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^(?:async )?(?:(?:function|class) (\w+)|(?:const|let|var) (.+))/gm))
      for (const n of one ? [one] : [...many.matchAll(/(?:^|, )(\w+)(?= = )/g)].map(m => m[1])) { if (seen.has(n) && seen.get(n) !== f) clash.push(`${n}: ${seen.get(n)} and ${f}`); seen.set(n, f); }
  assert.deepEqual(clash, []);
});
