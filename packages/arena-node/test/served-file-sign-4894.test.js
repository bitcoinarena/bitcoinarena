// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY PAGE FILE A SEAT SERVES IS SIGNED (kanban #4894, spec ruling 14786 point 1): x-arena-served-file, the node key's BIP-340 signature over
// tagged_hash("ARENA/v1/ServedFile", origin || path || sha256(body) || release id || time ms). The format (served-file.js) and a real seat's
// /site/ and /app/ answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as signEd } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { connect } from 'node:net';
import fs, { readdirSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schnorr } from '@noble/curves/secp256k1.js';
import { pageHashesText } from '../src/app-bundle.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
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

// ---- AN HONEST NODE'S SIGNATURE IS NEVER A PROOF AGAINST IT (kanban #6226, #6210, #6475) ----
const V1 = { 'index.html': '<p>one</p>', 'a.js': 'x=1' }, V2 = { 'index.html': '<p>two, newer</p>', 'a.js': 'x=22' };
function publisher() {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const entry = pubs.entryOf({ name: 'P6226', genesis: { threshold: 2, keys: raw }, sources: [] });
  const release = (files) => {
    const list = Buffer.from(pageHashesText({ csp: "default-src 'none'", files })), sums = Buffer.from(`${sha(list)}  PAGE-SHA256SUMS\n`);
    return { files, list, sums, bundle: sha(list), id: sha(sums), sigs: keys.slice(0, 2).map((k, i) => `${raw[i]} ${signEd(null, sums, k.privateKey).toString('base64')}`).join('\n') + '\n' };
  };
  return { trust: { format: pubs.PUBLISHERS_FORMAT, follow: entry.id, auto_update: false, publishers: [entry] }, release };
}
const putPage = (dir, R) => { for (const [p, b] of Object.entries(R.files)) writeFileSync(join(dir, p), b); writeFileSync(join(dir, 'PAGE-SHA256SUMS'), R.list); };
const putSums = (dir, R) => { writeFileSync(join(dir, 'SHA256SUMS'), R.sums); writeFileSync(join(dir, 'SHA256SUMS.sigs'), R.sigs); };
/** An honest seat on the app directory `dir` and a second seat that judges, protocol 42 in force, the honest one's bond held. */
async function honestAndJudge(P, dir, body) {
  const names = ['ARENA_APP_DIR', 'ARENA_PAGE_CHECK', 'ARENA_PAGE_CHECK_PUBLISHERS'], was = names.map((k) => process.env[k]);
  const trust = join(mkdtempSync(join(tmpdir(), 'trust-6226-')), 'trust.json');
  writeFileSync(trust, JSON.stringify(P.trust));
  Object.assign(process.env, { ARENA_APP_DIR: dir, ARENA_PAGE_CHECK: '0', ARENA_PAGE_CHECK_PUBLISHERS: trust });
  let honest = null, judge = null;
  try {
    honest = await joinedWithLock({});
    const node = hex(honest.d.round.pubkey), base = `http://127.0.0.1:${honest.d.port}`;
    const BOND = { pubkey: Buffer.from(node, 'hex'), txid: Buffer.alloc(32, 0xb1), vout: 2, bondSats: 100_000_000n };
    judge = await joinedWithLock({ servedFileGiven: { censusEntryOf: (n) => (n === node ? BOND : null), versionNow: () => 42, peers: () => [] } });
    const known = [];   // the releases a reporter may send along
    // one ask: the bytes, and the release the node signed them under (null: unsigned); a signed answer is reported with each release's files and with none
    const ask = async (R, path = '/site/a.js') => {
      const res = await fetch(`${base}${path}`), bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, 200, `${path} is served`);
      assert.equal(bytes.toString(), R.files['a.js'], 'the bytes are the release\'s');
      const value = res.headers.get(SERVED_FILE_HEADER);
      if (!value) return null;
      const st = servedFileStands(value, { origin: base, path, bodyHash: sha(bytes), node, verify });
      assert.equal(st.ok, true, st.why);
      for (const F of [null, ...known]) {
        const j = await fetch(`http://127.0.0.1:${judge.d.port}/served-file-proof`, { method: 'POST', body: JSON.stringify({ tuple: st.tuple, ...(F ? { sums: F.sums.toString(), sigs: F.sigs, pageHashes: F.list.toString() } : {}) }) });
        const said = await j.json();
        assert.equal(said.offence, undefined, `an honest answer is no offence: ${j.status} ${said.why}`);
      }
      return st.tuple.releaseId;
    };
    await body({ ask, base, known, seat: honest.d });
    assert.equal(judge.d.round.servedFileProofs({}).length, 0, 'nothing is held against the honest node');
  } finally {
    names.forEach((k, i) => { process.env[k] = was[i] ?? ''; });
    if (honest) await honest.d.close();
    if (judge) await judge.d.close();
  }
}
const appDir = () => mkdtempSync(join(tmpdir(), 'app-6226-'));
const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; ;) { const got = await f(); if (got || Date.now() > end) return got; await new Promise((ok) => setTimeout(ok, 50)); } };

test('#6226 a node with no SHA256SUMS (a first install) serves its page unsigned, never under release id 0; once it holds them it signs under them', async () => {
  const P = publisher(), R = P.release(V1), dir = appDir();
  putPage(dir, R);
  await honestAndJudge(P, dir, async ({ ask, known, seat }) => {
    known.push(R);
    for (const path of ['/site/a.js', `/app/${R.bundle}/a.js`]) assert.equal(await ask(R, path), null, `${path} goes out unsigned`);
    assert.equal(seat.round.servedFileLast(), null, 'no signed answer is counted');
    putSums(dir, R);
    assert.equal(await until(() => ask(R)), R.id, 'signed under the release it holds now');
    assert.equal(await ask(R, `/app/${R.bundle}/a.js`), R.id);
  });
});

test('#6475 a page moved to the next release while the node runs: each file is signed under the release it is of, or not at all', async () => {
  const P = publisher(), OLD = P.release(V1), NEW = P.release(V2), dir = appDir();
  putPage(dir, OLD); putSums(dir, OLD);
  await honestAndJudge(P, dir, async ({ ask, known }) => {
    known.push(OLD, NEW);
    assert.equal(await ask(OLD), OLD.id);
    putPage(dir, NEW);                                    // the page before its sums
    assert.equal(await ask(NEW), null, 'the new file is not signed under the old release');
    putSums(dir, NEW);
    assert.equal(await until(() => ask(NEW)), NEW.id, 'signed under the new release as soon as its sums are there');
    putSums(dir, OLD);                                    // the sums alone go back: the files are the new release's still
    assert.equal(await ask(NEW), NEW.id);
  });
});

test('#6475 a node with an installed release and an app directory of another: /release/sums and the signature are of the page it serves', async () => {
  const P = publisher(), INSTALLED = P.release(V1), OWN = P.release(V2), dir = appDir();
  putPage(dir, OWN); putSums(dir, OWN);
  const real = fs.readFileSync;                           // releases/.publisher-, .sums-, .sigs-<release>, as an update leaves them beside the tree
  fs.readFileSync = (p, ...a) => { const m = /\.(publisher|sums|sigs)-[^/\\]*$/.exec(String(p));
    return !m ? real(p, ...a) : m[1] === 'publisher' ? JSON.stringify({ publisher: 'ab'.repeat(32), sums: INSTALLED.id }) : m[1] === 'sums' ? INSTALLED.sums : INSTALLED.sigs; };
  syncBuiltinESMExports();
  try {
    await honestAndJudge(P, dir, async ({ ask, known, base }) => {
      known.push(INSTALLED, OWN);
      assert.equal(sha(Buffer.from(await (await fetch(`${base}/release/sums`)).arrayBuffer())), OWN.id);
      assert.equal(await ask(OWN), OWN.id);
      putPage(dir, INSTALLED);
      assert.equal(await ask(INSTALLED), INSTALLED.id, 'and the installed release\'s page under the installed release');
    });
  } finally { fs.readFileSync = real; syncBuiltinESMExports(); }
});

test('#6210 sums that cannot be read for a moment change nothing: the node keeps the release it read, never id 0', async () => {
  const P = publisher(), R = P.release(V1), dir = appDir();
  putPage(dir, R); putSums(dir, R);
  const realRead = fs.readFileSync, realNow = Date.now;
  try {
    await honestAndJudge(P, dir, async ({ ask, known }) => {
      known.push(R);
      assert.equal(await ask(R), R.id);
      let refused = 0;
      Date.now = () => realNow() + 61_000;                 // past the minute after which the sums are read again
      fs.readFileSync = (p, ...a) => { if (String(p) === join(dir, 'SHA256SUMS')) { refused++; throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }); } return realRead(p, ...a); };
      syncBuiltinESMExports();
      assert.equal(await ask(R), R.id);
      assert.ok(refused > 0, 'the read was tried and failed');
    });
  } finally { fs.readFileSync = realRead; syncBuiltinESMExports(); Date.now = realNow; }
});

test('#6210 a download broken off leaves no file open at the node', async () => {
  const P = publisher(), files = { ...V1, 'big.data': Buffer.alloc(12 * 1024 * 1024, 7) }, R = P.release(files), dir = appDir();
  putPage(dir, R); putSums(dir, R);
  await honestAndJudge(P, dir, async ({ ask, base }) => {
    const port = Number(new URL(base).port), open = () => readdirSync('/dev/fd').length;
    const breakOff = (path) => new Promise((ok) => {
      let got = false; const s = connect(port, '127.0.0.1', () => s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`));
      s.once('data', () => { got = true; s.destroy(); }); s.on('error', () => {}); s.on('close', () => ok(got));
    });
    assert.equal(await ask(R), R.id);
    const before = open(), N = 30;
    for (const path of ['/site/big.data', `/app/${R.bundle}/big.data`]) for (let i = 0; i < N; i++) assert.equal(await breakOff(path), true, 'the download had begun');
    assert.ok(await until(() => open() <= before + 5), `${open() - before} descriptors more after ${2 * N} downloads broken off`);
    const whole = await fetch(`${base}/site/big.data`);     // the honest path: the whole file still arrives
    assert.equal(sha(Buffer.from(await whole.arrayBuffer())), sha(files['big.data']));
  });
});

test('#4894 release id 0 stands for no signed release: 32 zero bytes', () => {
  assert.equal(hex(NO_RELEASE), '00'.repeat(32));
});
