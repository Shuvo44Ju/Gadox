#!/usr/bin/env node
// Require-graph resolution check for the Netlify Functions bundle.
// Walks every local require/import from the entry point and verifies it
// resolves to an actual file inside the package (no missing local deps).
'use strict';
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const entry = path.join(root, 'netlify/functions/gadox-api.js');
const re = /require\(['"]([^'"]+)['"]\)|from\s+['"]([^'"]+)['"]/g;

const resolved = new Set();
const missing = [];

function walk(file) {
  const abs = path.resolve(file);
  if (resolved.has(abs)) return;
  resolved.add(abs);
  const src = fs.readFileSync(abs, 'utf8');
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(src))) {
    const spec = m[1] || m[2];
    if (spec.startsWith('.') || spec.startsWith('/')) {
      const base = path.dirname(abs);
      const target = path.resolve(base, spec);
      const candidates = [target, target + '.js', target + '.json', path.join(target, 'index.js')];
      const hit = candidates.find((c) => fs.existsSync(c));
      if (!hit) {
        missing.push(spec + '  (from ' + path.relative(root, file) + ')');
      } else {
        walk(hit);
      }
    }
  }
}

walk(entry);

console.log('=== REQUIRE GRAPH RESOLUTION ===');
console.log('Entry:', path.relative(root, entry));
console.log('Resolved local files:');
for (const f of resolved) console.log('  ' + path.relative(root, f));
if (missing.length === 0) {
  console.log('RESULT: ALL ' + resolved.size + ' LOCAL IMPORTS RESOLVE (0 missing)');
  process.exit(0);
} else {
  console.error('MISSING LOCAL IMPORTS:');
  for (const m of missing) console.error('  ' + m);
  process.exit(1);
}
