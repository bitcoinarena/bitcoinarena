// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY NODE ANSWERS THREE DOORS (kanban #3969, spec §25A.3, §25A.6, §25A.7, §24C.2): GET /bootstrap - its census endpoints as hints, at
// most 64, newest advertisements first; GET /app/ and /app/<bundle id>/<path> - the frontend bundle of its release, each file checked
// against PAGE-SHA256SUMS, an HTML file never opened as a page at the node (owner ruling #3930); GET /release/latest.json(.sig) - the
// followed publisher's signed offer, byte for byte, only once verified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { joinedWithLock } from './lock-fixture.js';
import { bootstrapHints, BOOTSTRAP_MOST } from '../src/bootstrap-hints.js';
import { parsePageHashes } from '../src/app-bundle.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const key = (i) => Buffer.alloc(32, i);

test('#3969 bootstrapHints: at most 64, newest advertisement first, one per node, announced beside, junk endpoints out', () => {
  const entries = [];
  for (let i = 1; i <= 70; i++) entries.push({ pubkey: key(i), height: 1000 + i, advert: { endpoint: `https://n${i}.example`, operatorId: `op${i % 5}` } });
  entries.push({ pubkey: key(3), height: 900, advert: { endpoint: 'https://old3.example', operatorId: 'op3' } });   // an older bond of node 3
  entries.push({ pubkey: key(2), height: 10, updatedBy: { height: 5000 }, advert: { endpoint: 'https://n2new.example', operatorId: 'op2' } });
  entries.push({ pubkey: key(90), height: 6000, advert: { endpoint: 'javascript:alert(1)' } });
  entries.push({ pubkey: key(91), height: 6000, advert: { endpoint: 'https://out.example', serving: false } });
  const h = bootstrapHints(entries, { announcedOf: (e) => (e.pubkey[0] === 70 ? 'https://moved70.example' : e.advert.endpoint) });
  assert.equal(h.length, BOOTSTRAP_MOST);
  assert.equal(h[0].node, key(2).toString('hex')); assert.equal(h[0].endpoint, 'https://n2new.example'); assert.equal(h[0].height, 5000);
  assert.equal(h[1].node, key(70).toString('hex')); assert.equal(h[1].announced, 'https://moved70.example');
  assert.equal(h[2].announced, undefined, 'an announcement equal to the advert is not repeated');
  for (let i = 1; i < h.length; i++) assert.ok(h[i - 1].height >= h[i].height, 'newest first');
  assert.equal(new Set(h.map((x) => x.node)).size, h.length, 'one per node');
  assert.ok(!h.some((x) => x.node === key(90).toString('hex') || x.node === key(91).toString('hex')));
  assert.ok(!h.some((x) => x.endpoint === 'https://old3.example'));
});

test('#3969 parsePageHashes refuses what is not a list', () => {
  const ok = 'arena-page-hashes/1\ncsp default-src \'self\'\n' + `${'a'.repeat(64)}  3  a.js\n${'b'.repeat(64)}  0  b/c.html\n`;
  assert.equal(parsePageHashes(Buffer.from(ok)).files.size, 2);
  for (const bad of ['x\ncsp a\n' + `${'a'.repeat(64)}  3  a.js\n`, 'arena-page-hashes/1\n' + `${'a'.repeat(64)}  3  a.js\n`,
    'arena-page-hashes/1\ncsp a\n' + `${'a'.repeat(64)}  3  ../a.js\n`, 'arena-page-hashes/1\ncsp a\n' + `${'a'.repeat(64)}  3  /a.js\n`,
    'arena-page-hashes/1\ncsp a\n' + `${'a'.repeat(64)}  3  b.js\n${'a'.repeat(64)}  3  a.js\n`, 'arena-page-hashes/1\ncsp a\n'])
    assert.throws(() => parsePageHashes(Buffer.from(bad)));
});

test('#3969 the seat serves /app/, /release/page-hashes, /release/latest.json and /bootstrap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-3969-'));
  mkdirSync(join(dir, 'assets'));
  const files = { 'index.html': Buffer.from('<!doctype html><title>x</title>'), 'assets/app.js': Buffer.from('console.log(1)'), 'assets/tamper.css': Buffer.from('a{}') };
  for (const [p, b] of Object.entries(files)) writeFileSync(join(dir, p), b);
  const csp = "default-src 'self'; connect-src *";
  const list = Buffer.from(['arena-page-hashes/1', `csp ${csp}`, ...Object.keys(files).sort().map((p) => `${sha(files[p])}  ${files[p].length}  ${p}`)].join('\n') + '\n');
  writeFileSync(join(dir, 'PAGE-SHA256SUMS'), list);
  writeFileSync(join(dir, 'assets/tamper.css'), 'b{}');   // changed after the list: never served
  const bundle = sha(list);
  const offer = Buffer.from(JSON.stringify({ version: '2026.2.1', commit: 'c' }));
  let signed = { body: offer, sig: 'c2ln' };
  const latestRelease = { read: async () => (signed ? { latest: { version: '2026.2.1' }, signed, newer: true, why: null } : { latest: null, newer: false, why: 'not read' }) };
  const was = process.env.ARENA_APP_DIR;
  process.env.ARENA_APP_DIR = dir;
  const ownerRec = { pubkey: 'ab'.repeat(32), claimedAtMs: 1 };
  const s = await joinedWithLock({ latestRelease, owner: { store: { read: () => ownerRec, write: (o) => Object.assign(ownerRec, o), writeCode: () => {} } } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const app = await (await fetch(`${base}/app/`)).json();
    assert.equal(app.bundle, bundle); assert.equal(app.files, 3); assert.equal(app.base, `/app/${bundle}/`);
    assert.equal((await (await fetch(`${base}/release/running`)).json()).bundle, bundle);
    const ph = await fetch(`${base}/release/page-hashes`);
    assert.equal(ph.status, 200); assert.deepEqual(Buffer.from(await ph.arrayBuffer()), list);
    const js = await fetch(`${base}/app/${bundle}/assets/app.js`);
    // kanban #3996 ruling 12080 Q4: a place that sends headers sends the list's policy with frame-ancestors 'none' added
    assert.equal(js.status, 200); assert.equal(js.headers.get('content-security-policy'), `${csp}; frame-ancestors 'none'`);
    assert.match(js.headers.get('cache-control'), /no-transform/);
    assert.equal(sha(Buffer.from(await js.arrayBuffer())), sha(files['assets/app.js']));
    const html = await fetch(`${base}/app/${bundle}/index.html`);
    assert.equal(html.status, 200); assert.match(html.headers.get('content-disposition') || '', /^attachment/, 'never opened as a page at the node');
    assert.equal(sha(Buffer.from(await html.arrayBuffer())), sha(files['index.html']));
    assert.equal((await fetch(`${base}/app/${bundle}/assets/tamper.css`)).status, 503, 'a file off its line is not served');
    assert.equal((await fetch(`${base}/app/${bundle}/PAGE-SHA256SUMS`)).status, 404, 'only listed paths');
    assert.equal((await fetch(`${base}/app/${bundle}/assets/%2e%2e/%2e%2e/etc/passwd`)).status, 404);
    assert.equal((await fetch(`${base}/app/${'0'.repeat(64)}/index.html`)).status, 404, 'another bundle');
    const lj = await fetch(`${base}/release/latest.json`);
    assert.equal(lj.status, 200); assert.deepEqual(Buffer.from(await lj.arrayBuffer()), offer);
    assert.equal(await (await fetch(`${base}/release/latest.json.sig`)).text(), 'c2ln');
    const ov = await (await fetch(`${base}/owner/version`)).json();
    assert.equal(ov.latest.signed, undefined, 'the bytes stay off the owner page');
    signed = null;
    assert.equal((await fetch(`${base}/release/latest.json`)).status, 404, 'nothing verified, nothing served');
    const b = await fetch(`${base}/bootstrap`);
    assert.ok(b.status === 200 || b.status === 503, `bootstrap answered ${b.status}`);
    if (b.status === 200) {
      const j = await b.json();
      assert.equal(j.format, 'arena-bootstrap/1'); assert.ok(Array.isArray(j.nodes) && j.nodes.length <= 64);
      for (const n of j.nodes) assert.match(n.node, /^[0-9a-f]{64}$/);
    }
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_APP_DIR'); else process.env.ARENA_APP_DIR = was;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});
