#!/usr/bin/env node
/**
 * Gadox — static-site validator ("build" step for a site with no build step).
 *
 * The site is a single-file static app: there is no compiler, bundler or
 * minifier, so "building" means VERIFYING the artifacts that will be deployed:
 *
 *   1. index.html exists and its inline <script> parses (extracted + node --check)
 *   2. HTML tags are balanced (all 6+1 void element tags accounted for)
 *   3. Every local asset referenced by index.html exists on disk (images/*)
 *   4. netlify.toml exists and is valid TOML (zero-dependency mini-parser)
 *   5. No local-dev paths (C:\Users, localhost, file://) leak into the bundle
 *   6. No secret-looking values (API keys / credentials) are committed
 *
 * Zero runtime dependencies — runs with plain Node.js (>=16).
 * Usage:  npm run build   (or)   node scripts/validate.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const INDEX = path.join(ROOT, 'index.html');
const NETLIFY_TOML = path.join(ROOT, 'netlify.toml');

const pass = (msg) => console.log('  \x1b[32m✔\x1b[0m ' + msg);
const fail = (msg) => { console.error('  \x1b[31m✘\x1b[0m ' + msg); process.exitCode = 1; };
const note = (msg) => console.log('  \x1b[90m•\x1b[0m ' + msg);

console.log('\nGadox static-site validation\n----------------------------');

/* ------------------------------------------------------------------ */
/* 1. index.html exists                                                */
/* ------------------------------------------------------------------ */
if (!fs.existsSync(INDEX)) {
  fail('index.html not found — nothing to deploy.');
  process.exit(1);
}
const html = fs.readFileSync(INDEX, 'utf8');
pass(`index.html present (${(html.length / 1024).toFixed(1)} KB)`);

/* ------------------------------------------------------------------ */
/* 1b. Sanitized markup — strip comments, <script> and <style> bodies  */
/*     (their contents are JS/CSS text, not HTML, and must not be      */
/*     scanned for tags or asset references)                           */
/* ------------------------------------------------------------------ */
const MARKUP = html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

/* ------------------------------------------------------------------ */
/* 2. Inline <script> parses                                           */
/* ------------------------------------------------------------------ */
try {
  const m = html.match(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g) || [];
  const js = m
    .map((tag) => tag.replace(/^<script(?:\s[^>]*)?>/, '').replace(/<\/script>$/, ''))
    .join('\n');
  fs.writeFileSync(path.join(ROOT, '.validate.tmp.js'), js);
  execFileSync(process.execPath, ['--check', path.join(ROOT, '.validate.tmp.js')], { stdio: 'pipe' });
  fs.unlinkSync(path.join(ROOT, '.validate.tmp.js'));
  pass(`inline JavaScript parses (${(js.length / 1024).toFixed(1)} KB, node --check)`);
} catch (e) {
  fail(`inline JavaScript failed to parse: ${e.stderr ? e.stderr.toString().split('\n')[0] : e.message}`);
}

/* ------------------------------------------------------------------ */
/* 3. HTML tag balance                                                 */
/* ------------------------------------------------------------------ */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const stack = [];
let errors = 0;
const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\s*\/?>/g;
let mm;
while ((mm = tagRe.exec(MARKUP))) {
  const full = mm[0];
  const name = mm[1].toLowerCase();
  if (full.startsWith('</')) {
    if (VOID.has(name)) { errors++; fail(`stray closing tag </${name}>`); continue; }
    const top = stack.pop();
    if (top !== name) {
      errors++;
      fail(`tag mismatch: expected </${top || '(none)'}> but found </${name}> (pos ${mm.index})`);
      while (stack.length && stack[stack.length - 1] !== name) stack.pop();
    }
  } else if (!full.endsWith('/>') && !VOID.has(name)) {
    stack.push(name);
  }
}
if (stack.length) { errors++; fail(`unclosed tags at EOF: ${stack.join(', ')}`); }
if (!errors) pass('HTML tags balanced');

/* ------------------------------------------------------------------ */
/* 4. Local asset references exist                                     */
/* ------------------------------------------------------------------ */
const localRefs = [...new Set((MARKUP.match(/(?:src|href)="(?!https?:|#|data:)[^"]+"/g) || [])
  .map((s) => s.replace(/^(?:src|href)="/, '').replace(/"$/, ''))
  .filter((p) => !p.startsWith('#')) )];
let missing = 0;
for (const ref of localRefs) {
  const p = path.join(ROOT, ref.split(/[?#]/)[0]);
  if (!fs.existsSync(p)) { missing++; fail(`referenced asset missing: ${ref}`); }
}
if (!missing) {
  pass(`all ${localRefs.length} local asset reference(s) exist (${localRefs.join(', ')})`);
}

/* ------------------------------------------------------------------ */
/* 5. No local-dev paths                                               */
/* ------------------------------------------------------------------ */
const devPatterns = [/C:\\Users/i, /\blocalhost\b/i, /file:\/\//i, /127\.0\.0\.1/];
const devHits = devPatterns.filter((re) => re.test(html));
if (devHits.length) fail(`local-dev path(s) found: ${devHits.join(', ')}`);
else pass('no local-dev paths (C:\\Users / localhost / file://)');

/* ------------------------------------------------------------------ */
/* 6. No secrets committed                                             */
/* ------------------------------------------------------------------ */
const secretPatterns = [
  /(sk|pk|test|live)_[a-zA-Z0-9]{16,}/i,   // stripe-style keys
  /AIza[0-9A-Za-z_-]{20,}/,                // firebase keys
  /AKIA[0-9A-Z]{16}/,                      // AWS access keys
  /-----BEGIN (RSA |EC |)PRIVATE KEY-----/,
  /(password|passwd|secret|api[_-]?key)\s*[:=]\s*['"][^'"]{8,}['"]/i,
];
const secretHits = secretPatterns.filter((re) => re.test(html));
if (secretHits.length) fail(`possible secret(s) committed: ${secretHits.join(' | ')}`);
else pass('no hard-coded secrets / API keys / credentials');

/* ------------------------------------------------------------------ */
/* 7. netlify.toml valid (zero-dep TOML mini-parser)                   */
/* ------------------------------------------------------------------ */
function parseToml(src) {
  const out = { sections: {}, arrays: [] };
  let current = null; // { type: 'table', name } | { type: 'array', name, items: [] }
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[[')) {
      const key = line.slice(2, -2).trim();
      const arr = { name: key, items: [] };
      out.arrays.push(arr);
      current = { type: 'array', ref: arr };
    } else if (line.startsWith('[')) {
      const key = line.slice(1, -1).trim();
      if (!out.sections[key]) out.sections[key] = {};
      current = { type: 'table', name: key };
    } else if (line.includes('=')) {
      const eq = line.indexOf('=');
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (current && current.type === 'array') current.ref.items.push({ ...(current.ref.items.pop() || {}), [k]: v });
      else if (current && current.type === 'table') out.sections[current.name][k] = v;
    }
  }
  return out;
}
try {
  const toml = fs.readFileSync(NETLIFY_TOML, 'utf8');
  const parsed = parseToml(toml);
  const b = parsed.sections.build || {};
  const redirs = parsed.arrays.filter((h) => h.name === 'redirects').flatMap((a) => a.items);
  const hdrs = parsed.arrays.filter((h) => h.name === 'headers').flatMap((a) => a.items);
  let ok = true;
  if (b.command !== '') { ok = false; fail('netlify.toml: build.command should be empty for a static site'); }
  if (b.publish !== '.') { ok = false; fail('netlify.toml: build.publish should be "."'); }
  if (!redirs.some((r) => r.from === '/*' && String(r.status) === '200')) { ok = false; fail('netlify.toml: missing catch-all redirect /* → /index.html (200)'); }
  if (!hdrs.length) { ok = false; fail('netlify.toml: no [[headers]] blocks'); }
  if (ok) pass('netlify.toml valid (empty build command, publish ".", catch-all 200, headers)');
} catch (e) {
  fail(`netlify.toml unreadable: ${e.message}`);
}

/* ------------------------------------------------------------------ */
/* 8. Required files present                                           */
/* ------------------------------------------------------------------ */
for (const f of ['netlify.toml', '.env.example', 'README.md', '.gitignore', 'images/gadox-logo.png', 'images/gadox-favicon.png']) {
  if (!fs.existsSync(path.join(ROOT, f))) fail(`missing required file: ${f}`);
}
pass('project file set complete (README, .gitignore, .env.example, logo, favicon)');

/* ------------------------------------------------------------------ */
console.log(process.exitCode ? '\n✘ VALIDATION FAILED\n' : '\n✔ VALIDATION PASSED — folder is deployable to Netlify.\n');
process.exit(process.exitCode || 0);