// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY PAGE FILE A SEAT SERVES IS SIGNED (kanban #4894, spec ruling 14786 point 1): x-arena-served-file, the node key's BIP-340 signature over
// tagged_hash("ARENA/v1/ServedFile", origin || path || sha256(body) || release id || time ms). The format (served-file.js) and a real seat's
// /site/ and /app/ answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import { pageHashesText } from '../src/app-bundle.js';
import { servedFileDigest, servedFileHeader, parseServedFileHeader, servedFileStands, servedOrigin, SERVED_FILE_HEADER, SERVED_FILE_SKEW_MS, NO_RELEASE } from '../../arena-protocol/src/served-file.js';
import { taggedHash } from '../../arena-protocol/src/hash.js';
import { joinedWithLock } from './lock-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const verify = (s, m, k) => schnorr.verify(s, m, k);
const SECRET = Uint8Array.from(Buffer.alloc(32, 7));
const NODE = schnorr.getPublicKey(SECRET);
const sign = (d) => schnorr.sign(d, SECRET);
const T = 1_800_000_000_123;

test('#4894 the served-file signature: the digest is the ruled tuple, the header reads back, a forged or other answer does not stand', () => {
  const bodyHash = Buffer.from(sha(Buffer.from('console.log(1)')), 'hex'), releaseId = Buffer.alloc(32, 0xab);
  const o = 'https://seat2.example', path = '/site/a.js';
  // the digest is exactly the ruled bytes: u16 len || origin || u16 len || path || sha256 || release || time ms
  const m = Buffer.concat([Buffer.from([0, o.length]), Buffer.from(o), Buffer.from([0, path.length]), Buffer.from(path), bodyHash, releaseId, Buffer.from(T.toString(16).padStart(16, '0'), 'hex')]);
  assert.equal(hex(servedFileDigest({ origin: o, path, bodyHash, releaseId, timeMs: T })), hex(taggedHash('ARENA/v1/ServedFile', m)));
  const h = servedFileHeader({ origin: o, path, bodyHash, releaseId, timeMs: T, nodeKey: NODE, sign });
  assert.match(h, /^v1 [0-9a-f]{64} [0-9a-f]{64} \d+ [0-9a-f]{128}$/);
  const p = parseServedFileHeader(h);
  assert.equal(hex(p.node), hex(NODE)); assert.equal(hex(p.releaseId), hex(releaseId)); assert.equal(p.timeMs, T);
  const st = servedFileStands(h, { origin: o, path, bodyHash, node: NODE, nowMs: T + 1000, verify });
  assert.equal(st.ok, true, st.why);
  assert.deepEqual(st.tuple, { node: hex(NODE), origin: o, path, bodyHash: hex(bodyHash), releaseId: hex(releaseId), timeMs: T, sig: p.sig.length === 64 ? hex(p.sig) : null });
  // other bytes, another path, another origin, another node, a forged signature: refused
  assert.equal(servedFileStands(h, { origin: o, path, bodyHash: Buffer.alloc(32, 1), node: NODE, verify }).ok, false);
  assert.equal(servedFileStands(h, { origin: o, path: '/site/b.js', bodyHash, node: NODE, verify }).ok, false);
  assert.equal(servedFileStands(h, { origin: 'https://seat3.example', path, bodyHash, node: NODE, verify }).ok, false);
  assert.match(servedFileStands(h, { origin: o, path, bodyHash, node: schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 8))), verify }).why, /another key/);
  const forged = h.slice(0, -2) + (h.endsWith('00') ? '01' : '00');
  assert.equal(servedFileStands(forged, { origin: o, path, bodyHash, node: NODE, verify }).ok, false, 'a forged signature is refused');
  // the release id is signed: the same signature over another release does not stand
  const swapped = h.replace(hex(releaseId), 'cd'.repeat(32));
  assert.equal(servedFileStands(swapped, { origin: o, path, bodyHash, node: NODE, verify }).ok, false);
  // a time more than 5 minutes off the reader's clock is refused; a judge (no clock) reads an old tuple
  assert.equal(SERVED_FILE_SKEW_MS, 300000);
  assert.match(servedFileStands(h, { origin: o, path, bodyHash, node: NODE, nowMs: T + SERVED_FILE_SKEW_MS + 1, verify }).why, /minutes off/);
  assert.match(servedFileStands(h, { origin: o, path, bodyHash, node: NODE, nowMs: T - SERVED_FILE_SKEW_MS - 1, verify }).why, /minutes off/);
  assert.equal(servedFileStands(h, { origin: o, path, bodyHash, node: NODE, verify }).ok, true);
  // no header: refused
  assert.equal(servedFileStands(null, { origin: o, path, bodyHash, verify }).ok, false);
  assert.equal(servedFileStands('v1 zz', { origin: o, path, bodyHash, verify }).ok, false);
  assert.equal(servedOrigin('https://Seat2.Example:443/x'), 'https://seat2.example');
  assert.throws(() => servedOrigin('ftp://x'));
});

const FILES = { 'index.html': '<!doctype html><title>a</title>', 'verify-sw.js': 'self.x=1', 'a.js': 'console.log(1)', 'c/d.js': 'x()' };

test('#4894 the seat: every /site/ and /app/ answer carries x-arena-served-file by its node key, over its origin, path, body, release id and time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-4894-'));
  mkdirSync(join(dir, 'c'));
  for (const [p, b] of Object.entries(FILES)) writeFileSync(join(dir, p), b);
  const list = pageHashesText({ csp: "default-src 'none'; script-src 'sha256-x'", files: FILES });
  const bundle = sha(list);
  writeFileSync(join(dir, 'PAGE-SHA256SUMS'), list);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n`);
  writeFileSync(join(dir, 'SHA256SUMS'), sums);
  const was = process.env.ARENA_APP_DIR, wasPc = process.env.ARENA_PAGE_CHECK;
  process.env.ARENA_APP_DIR = dir; process.env.ARENA_PAGE_CHECK = '0';
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const releaseId = sha(sums);
    for (const [url, path] of [[`${base}/site/a.js`, '/site/a.js'], [`${base}/site/`, '/site/index.html'], [`${base}/site/c/d.js`, '/site/c/d.js'],
      [`${base}/site/verify-sw.js`, '/site/verify-sw.js'], [`${base}/app/${bundle}/c/d.js`, `/app/${bundle}/c/d.js`], [`${base}/app/${bundle}/index.html`, `/app/${bundle}/index.html`]]) {
      const before = Date.now();
      const r = await fetch(url);
      assert.equal(r.status, 200, url);
      const body = Buffer.from(await r.arrayBuffer());
      const h = r.headers.get(SERVED_FILE_HEADER);
      assert.ok(h, `${url} carries ${SERVED_FILE_HEADER}`);
      const st = servedFileStands(h, { origin: base, path, bodyHash: sha(body), node: s.d.round.pubkey, nowMs: Date.now(), verify });
      assert.equal(st.ok, true, `${url}: ${st.why}`);
      assert.equal(st.tuple.releaseId, releaseId, 'the release id is SHA-256 of the SHA256SUMS the node serves');
      assert.ok(st.timeMs >= before && st.timeMs <= Date.now(), 'the time is in milliseconds, now');
      assert.match(r.headers.get('access-control-expose-headers'), /x-arena-served-file/, 'a cross-origin login page can read it');
    }
    // behind a proxy that says https, and asked by its public name: signed over that origin
    const r = await fetch(`${base}/site/a.js`, { headers: { 'x-forwarded-proto': 'https' } });
    const st = servedFileStands(r.headers.get(SERVED_FILE_HEADER), { origin: `https://127.0.0.1:${s.d.port}`, path: '/site/a.js', bodyHash: sha(Buffer.from(FILES['a.js'])), node: s.d.round.pubkey, verify });
    assert.equal(st.ok, true, st.why);
    // the last signed answer is kept for the bond's withdrawal wait
    const last = s.d.round.servedFileLast();
    assert.ok(Number.isSafeInteger(last) && Date.now() - last < 60000, 'the last signed page answer is kept');
  } finally {
    if (was === undefined) Reflect.deleteProperty(process.env, 'ARENA_APP_DIR'); else process.env.ARENA_APP_DIR = was;
    if (wasPc === undefined) Reflect.deleteProperty(process.env, 'ARENA_PAGE_CHECK'); else process.env.ARENA_PAGE_CHECK = wasPc;
    await s.d.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('#4894 a node without SHA256SUMS signs 32 zero bytes as its release (no signed release, never a real id)', () => {
  assert.equal(hex(NO_RELEASE), '00'.repeat(32));
});
