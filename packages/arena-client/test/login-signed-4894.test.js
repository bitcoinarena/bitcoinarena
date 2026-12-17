// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO SIGNATURE, NO BYTES - THE LOGIN PAGE (kanban #4894, spec ruling 14786 point 2): checkPick takes a node's page file only with the node's
// x-arena-served-file signature by the key of the node picked, over (its origin, the path, the bytes, the release id, a time at most 5 min off);
// a signed answer the release's list does not name comes back as SERVED_FOREIGN_FILE evidence (the signed tuple and the public release files),
// which the evidence book keeps (IndexedDB) and reports to several census seats until one holds it - no payout target (owner 2026-12-14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as V from '../src/verify-page.js';
import * as pubs from '../../arena-installer/src/release-publishers.js';
import { servedFileHeader, servedFileStands } from '../../arena-protocol/src/served-file.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const NODE_SECRET = Uint8Array.from(Buffer.alloc(32, 3));
const NODE = hex(schnorr.getPublicKey(NODE_SECRET));
const OTHER_SECRET = Uint8Array.from(Buffer.alloc(32, 4));
const ORIGIN = 'http://127.0.0.1:9';

function publisher() {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = keys.map((k) => hex(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const p = { name: 'p4894', genesis: { threshold: 2, keys: raw }, sources: [] };
  return { p, sigs: (b) => keys.slice(0, 2).map((k, i) => `${raw[i]} ${sign(null, b, k.privateKey).toString('base64')}`).join('\n') + '\n' };
}
/** A node: `header(path, bytes, sums)` -> its x-arena-served-file (null: none); `serve(p, b)` the bytes it sends for a listed file. */
function node({ header = (path, b, sums) => signed(path, b, sums), serve = (_p, b) => b } = {}) {
  const P = publisher();
  const files = { 'index.html': Buffer.from('<html>i</html>'), 'arena-client.js': Buffer.from('c()'), 'verify-sw.js': Buffer.from('sw()') };
  const hashes = Buffer.from(['arena-page-hashes/1', "csp default-src 'self'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n');
  const bundle = sha(hashes);
  const sums = Buffer.from(`${bundle}  PAGE-SHA256SUMS\n`);
  const fetcher = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/release/sums') return new Response(sums);
    if (u.pathname === '/release/sums.sigs') return new Response(P.sigs(sums));
    if (u.pathname === '/release/page-hashes') return new Response(hashes);
    if (u.pathname.startsWith('/release/pointer')) return new Response('', { status: 404 });
    for (const [p, b] of Object.entries(files)) {
      if (u.pathname !== `/app/${bundle}/${p}`) continue;
      const body = serve(p, b); const h = header(u.pathname, body, sums);
      return new Response(body, { headers: h ? { 'x-arena-served-file': h } : {} });
    }
    return new Response('', { status: 404 });
  };
  return { P, fetcher, bundle, sums, hashes, files };
}
function signed(path, b, sums, { secret = NODE_SECRET, timeMs = Date.now() } = {}) {
  return servedFileHeader({ origin: ORIGIN, path, bodyHash: Buffer.from(sha(b), 'hex'), releaseId: Buffer.from(sha(sums), 'hex'), timeMs, nodeKey: schnorr.getPublicKey(secret), sign: (d) => schnorr.sign(d, secret) });
}
async function withPage(fetcher, P, fn) {
  const store = new Map();
  const oldFetch = globalThis.fetch;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.fetch = fetcher;
  try { await V.trustPublishers([P.p]); return await fn(store); } finally { globalThis.fetch = oldFetch; Reflect.deleteProperty(globalThis, 'localStorage'); }
}
const pickOf = () => ({ endpoint: ORIGIN, node: NODE });

test('#4894 the login page takes a signed node: the release id it holds signatures to is SHA-256 of the signed sums', async () => {
  const n = node();
  const r = await withPage(n.fetcher, n.P, () => V.checkPick(pickOf(), { localOk: true }));
  assert.equal(r.ok, true, r.why);
  assert.equal(r.releaseId, sha(n.sums)); assert.equal(r.sumsText, n.sums.toString()); assert.match(r.sigsText, /^[0-9a-f]{64} /);
  assert.equal(r.verified, 3);
});

test('#4894 the login page refuses an unsigned file, another key\'s, a forged one and one more than 5 minutes off', { todo: 'kanban #4914 (eadd474eef): SIGNED_REQUIRED is false on the live page until every seat signs its files - back on with kanban #5231' }, async () => {
  const cases = [
    ['no header', () => null, /did not sign a file of its page \(no x-arena-served-file/],
    ['another key', (p, b, s) => signed(p, b, s, { secret: OTHER_SECRET }), /another key/],
    ['forged', (p, b, s) => { const h = signed(p, b, s); return h.slice(0, -4) + (h.endsWith('0000') ? '1111' : '0000'); }, /does not stand/],
    ['other release', (p, b) => signed(p, b, Buffer.from('other sums')), /another release/],
    ['stale', (p, b, s) => signed(p, b, s, { timeMs: Date.now() - 6 * 60000 }), /minutes off/],
  ];
  for (const [what, header, why] of cases) {
    const n = node({ header: (p, b, s) => (p.endsWith('/arena-client.js') ? header(p, b, s) : signed(p, b, s)) });
    const r = await withPage(n.fetcher, n.P, () => V.checkPick(pickOf(), { localOk: true }));
    assert.equal(r.ok, false, what); assert.equal(r.path, 'arena-client.js', what); assert.match(r.why, why, what);
    assert.equal(r.servedFile, undefined, `${what}: nothing unsigned is evidence`);
  }
  // a pick without a key: nothing is taken
  const n = node();
  const r = await withPage(n.fetcher, n.P, () => V.checkPick({ endpoint: ORIGIN }, { localOk: true }));
  assert.equal(r.ok, false); assert.match(r.why, /knows no key/);
});

test('#4894 a signed foreign file is SERVED_FOREIGN_FILE evidence: the tuple stands alone, kept once and posted to the seats', async () => {
  const evil = Buffer.from('steal()');
  const n = node({ serve: (p, b) => (p === 'arena-client.js' ? evil : b) });
  const posted = [];
  await withPage(n.fetcher, n.P, async (store) => {
    const r = await V.checkPick(pickOf(), { localOk: true });
    assert.equal(r.ok, false); assert.equal(r.path, 'arena-client.js');
    const e = r.servedFile;
    assert.ok(e, 'the signed tuple comes back as evidence');
    assert.equal(e.tuple.node, NODE); assert.equal(e.tuple.path, `/app/${n.bundle}/arena-client.js`); assert.equal(e.tuple.bodyHash, sha(evil));
    assert.equal(e.tuple.releaseId, sha(n.sums)); assert.equal(e.tuple.origin, ORIGIN);
    assert.equal(e.sums, n.sums.toString()); assert.equal(e.pageHashes, n.hashes.toString());
    const st = servedFileStands(`v1 ${e.tuple.node} ${e.tuple.releaseId} ${e.tuple.timeMs} ${e.tuple.sig}`, { origin: e.tuple.origin, path: e.tuple.path, bodyHash: e.tuple.bodyHash, verify: (s, m, k) => schnorr.verify(s, m, k) });
    assert.equal(st.ok, true, st.why);
    assert.equal(e.payTo, undefined, 'no payout target');
  });
});

/** An IndexedDB stand-in that outlives a "reload" (a new book over the same store). */
const memKv = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : undefined), put: async (k, v) => { m.set(k, JSON.stringify(v)); } }; };
const itemOf = (i, { origin = ORIGIN, timeMs = Date.now() - 60000 } = {}) => ({ tuple: { node: NODE, origin, path: '/site/a.js', bodyHash: 'ab'.repeat(32), releaseId: 'cd'.repeat(32), timeMs, sig: String(i).padStart(128, '0') }, sums: 'S', sigs: 'G', pageHashes: 'H' });

test('#4894 reported by itself to several seats but never the accused, again with backoff while seats drop it, until one holds it', async () => {
  const asked = [], waits = [];
  let n = 0;
  const fetcher = async (url, o) => { asked.push(String(url)); n++; const body = JSON.parse(o.body);
    assert.equal(body.payTo, undefined, 'no payout target travels');
    if (String(url).startsWith('https://seat3.example') && n > 6) return new Response(JSON.stringify({ ok: true, proof: 'ee'.repeat(32) }), { status: 201 });
    return new Response('{}', { status: 503 }); };
  const book = V.createEvidenceBook({ kv: memKv(), fetcher, sleep: async (ms) => { waits.push(ms); } });
  const item = itemOf(1);
  await book.add(item);
  const r = await book.report(item, [ORIGIN, 'https://seat1.example', 'https://seat2.example', 'https://seat3.example/']);
  assert.equal(r.confirmed, true); assert.deepEqual(r.by, ['https://seat3.example']); assert.equal(r.asked, 3, 'three seats, the accused left out');
  assert.ok(!asked.some((u) => u.startsWith(ORIGIN)), 'never sent to the accused');
  assert.deepEqual(waits, [1000, 2000], 'backoff between tries until a seat holds it');
  assert.equal(V.SERVED_FILE_NOTICE, 'This node sent a changed file. We stopped it and reported it. If the node is slashed, your stake in this round is paid back.');
  assert.ok(V.EVIDENCE_FANOUT >= 3);
});

test('#4894 the evidence survives a reload: kept in IndexedDB, unconfirmed reports resume on the next visit, an expired one is let go', async () => {
  const kv = memKv();
  const down = async () => new Response('{}', { status: 503 });
  const first = V.createEvidenceBook({ kv, fetcher: down, sleep: async () => {}, backoff: [0, 1] });
  const a = itemOf(1), old = itemOf(2, { timeMs: Date.now() - 31 * 24 * 3600e3 });
  await first.add(a); await first.add(a); await first.add(old);
  assert.equal((await first.report(a, ['https://seat1.example'])).confirmed, false, 'every seat dropped it');
  // reload: a new page, the same IndexedDB
  const posted = [];
  const second = V.createEvidenceBook({ kv, fetcher: async (url, o) => { posted.push({ url: String(url), body: JSON.parse(o.body) }); return new Response(JSON.stringify({ ok: true }), { status: 201 }); }, sleep: async () => {} });
  const kept = await second.list();
  assert.equal(kept.length, 1, 'kept once, and the one past its 30-day window let go');
  const out = await second.resume(['https://seat1.example', 'https://seat2.example']);
  assert.equal(out.length, 1); assert.equal(out[0].confirmed, true);
  assert.equal(posted[0].body.tuple.sig, a.tuple.sig);
  assert.deepEqual((await second.list())[0].confirmedBy.sort(), ['https://seat1.example', 'https://seat2.example']);
  assert.equal((await second.resume(['https://seat1.example'])).length, 0, 'a confirmed report is not sent again');
});

test('#4894 the guard checks and the handover name the node key and the release id and files - no payout target', () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const go = src.slice(src.indexOf('const goNodeSite'), src.indexOf('const signed = async'));
  assert.match(go, /signedFile\(url, \{ base, path: at, node: n\.node/, 'verify-sw.js and verify-sw.html are taken only signed');
  assert.match(go, /node: n\.node, releaseId: c\.releaseId, sums: c\.sumsText, sigs: c\.sigsText,/);
  assert.doesNotMatch(src, /payTo|rewardScriptOf/);
  assert.match(src, /location\.hash\.indexOf\('#arena-evidence='\) === 0/, 'a guard\'s catch handed back is kept and reported here');
  assert.match(src, /evidence\.resume\(evidenceSeats\(\)\)/, 'every visit resumes the unconfirmed reports');
});
