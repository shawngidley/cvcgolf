'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '.netlify', 'tests'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(js|html)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("every signOut call uses scope 'local'", () => {
  let found = 0;
  for (const file of walk(ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    const re = /signOut\s*\(([^)]*)\)/g;
    let m;
    while ((m = re.exec(src))) {
      if (/^\s*async\s+function|function\s+signOut/.test(src.slice(Math.max(0, m.index - 20), m.index + 1))) continue;
      const line = src.slice(0, m.index).split('\n').length;
      if (/signOutPlayer/.test(src.slice(m.index - 6, m.index + 9))) continue;
      found++;
      assert.match(m[1], /scope\s*:\s*['"]local['"]/, `${path.relative(ROOT, file)}:${line} signOut needs { scope: 'local' }`);
    }
  }
  assert.ok(found >= 4, 'expected to find the signOut calls, found ' + found);
});

test('no signOut with global/others scope anywhere', () => {
  for (const file of walk(ROOT)) {
    assert.ok(!/scope\s*:\s*['"](global|others)['"]/.test(fs.readFileSync(file, 'utf8')), file);
  }
});
