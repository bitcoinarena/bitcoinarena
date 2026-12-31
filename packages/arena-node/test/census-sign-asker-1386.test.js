// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1386 (audit 2 #1204 RES-7): the census signer's door is anyone's, and an outsider re-sending valid requests (public data; a liquidation escrow's
// digest varies by its load height) held every session of a key - every holder answered "busy" to the real filer. A filer now signs its ask with its
// census node key; a holder counts a census node's sessions per asker, keeps unsigned asks in a small pool and lets the oldest of them go for a signed ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { createCensusSigner, gatherCensusSignature, signAsk, ASK_LIMITS, ASK_FRESH_MS } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const secret = (n) => taggedHash('ARENA/test/CensusSignAsker', Uint8Array.of(n));
let a0 = toScalar(secret(1));
if (secp256k1.getPublicKey(secret(1), true)[0] === 3) a0 = N - a0;
const co = [a0, toScalar(secret(2)), toScalar(secret(3)), toScalar(secret(4))];
const share = (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n);
const publicKey = schnorr.getPublicKey(secret(1));
const digestOf = (n) => taggedHash('ARENA/test/CensusSignAsker', Uint8Array.of(100 + n));
const record = encodeCensusKeyRecord({ networkId: new Uint8Array(32), epoch: 1, publicKey, censusHeight: 100, totalShares: 6, threshold: 4, transcriptHash: new Uint8Array(32) });
const FILER = { sk: secret(50), node: toHex(schnorr.getPublicKey(secret(50))) };
const census = new Set([FILER.node]);
const asker = { node: FILER.node, sign: (d) => schnorr.sign(d, FILER.sk) };
const holder = (n, xs, over = {}) => {
  const signer = createCensusSigner({ key: schnorr.getPublicKey(secret(10 + n)), work: censusKeyWork, held: () => ({ shares: new Map(xs.map((x) => [x, share(x)])), record }),
    check: async (r) => { if (r && (r.asker || r.ask !== undefined)) throw new Error('the check was handed the asker or the ask'); return { ok: true, digest: digestOf((r && r.d) || 0), publicKey }; },
    isAsker: (node) => census.has(node), ...over });
  return { url: `http://h${n}`, key: toHex(schnorr.getPublicKey(secret(10 + n))), signer };
};
const wire = (holders) => async (url, init) => {
  const h = holders.find((x) => url.startsWith(x.url));
  const body = JSON.parse(init.body);
  const answer = url.endsWith('/commit') ? await h.signer.takeCommit(body) : await h.signer.takeShare(body);
  return { json: async () => answer };
};

test('#1386 unsigned asks over many digests fill only their pool; the census node\'s signed ask is still taken, and the key still signs', async () => {
  const hs = [holder(1, [1, 2]), holder(2, [3, 4]), holder(3, [5, 6])];
  // the outsider: valid requests, 8 load heights, re-sent - never a share asked
  let outsiderOpened = 0, outsiderRefused = 0;
  for (const h of hs) for (let i = 0; i < 64; i += 1) { const c = await h.signer.takeCommit({ d: i % 8 }); if (c.ok) outsiderOpened += 1; else outsiderRefused += 1; }
  console.log(`  MEASURED #1386: outsider 192 asks -> ${outsiderOpened} sessions, ${outsiderRefused} refused; holders hold ${hs.map((h) => h.signer.sessions()).join('/')}`);
  assert.ok(hs.every((h) => h.signer.sessions() <= ASK_LIMITS.anonymousPerKey), 'unsigned asks held more than their pool');
  // the real filer, signed: gathers the key's signature through the same holders
  const got = await gatherCensusSignature({ request: { d: 3 }, digest: digestOf(3), publicKey, threshold: 4, urls: hs.map((h) => h.url), fetchFn: wire(hs), asker });
  assert.equal(got.ok, true, got.why);
  assert.equal(schnorr.verify(got.signature, digestOf(3), publicKey), true);
  // the same, unsigned, while the pool is full: refused as busy by every holder
  const anon = await gatherCensusSignature({ request: { d: 3 }, digest: digestOf(3), publicKey, threshold: 4, urls: hs.map((h) => h.url), fetchFn: wire(hs) });
  assert.equal(anon.ok, false);
  assert.match(anon.refused.map((r) => r.why).join(' | '), /unsigned signing sessions open/);
});

test('#1386 a signed ask from a key outside the census, a stale one or a forged one counts as unsigned; a census node is capped per key on its own', async () => {
  const h = holder(1, [1, 2]);
  const stranger = { node: toHex(schnorr.getPublicKey(secret(77))), sign: (d) => schnorr.sign(d, secret(77)) };
  for (let i = 0; i < ASK_LIMITS.anonymousPerKey; i += 1) assert.equal((await h.signer.takeCommit(signAsk({ d: i }, stranger))).ok, true);
  assert.match((await h.signer.takeCommit(signAsk({ d: 9 }, stranger))).why, /unsigned signing sessions open for that key/);
  const stale = signAsk({ d: 9 }, asker, Date.now() - 11 * 60000);
  assert.match((await h.signer.takeCommit(stale)).why, /unsigned/);
  const forged = { ...signAsk({ d: 9 }, asker), d: 10 };
  assert.match((await h.signer.takeCommit(forged)).why, /unsigned/);
  // the census node: its own cap per key, unaffected by the strangers, and past it refused by name
  let mine = 0;
  for (let i = 0; i < 40; i += 1) { const c = await h.signer.takeCommit(signAsk({ d: 20 + (i % 8) }, asker)); if (c.ok) mine += 1; else assert.match(c.why, /from you/); }
  assert.equal(mine, ASK_LIMITS.perAskerKey);
});

test('#1386 without a census to ask (isAsker not given) the holder counts every ask as before', async () => {
  const h = holder(1, [1, 2], { isAsker: null });
  let opened = 0;
  for (let i = 0; i < 40; i += 1) if ((await h.signer.takeCommit(signAsk({ d: i % 16 }, asker))).ok) opened += 1;
  assert.equal(opened, 32, 'the old per-key cap');
});

// KANBAN #6635: a signed ask names the holder it is for and carries a nonce, and that holder takes it once.
const three = () => [holder(1, [1, 2]), holder(2, [3, 4]), holder(3, [5, 6])];
const knownOf = (hs) => hs.map((h) => ({ key: h.key, url: h.url, ids: null }));
const generationOf = (holders) => ({ epoch: 1, holders, total: 6 });   // as the filer hands it over (kanban #6184)
const recording = (hs, posted) => { const send = wire(hs); return async (url, init) => { if (url.endsWith('/commit')) posted.push({ url: url.replace('/census-sign/commit', ''), body: init.body }); return send(url, init); }; };
const file = (hs, posted, over = {}) => gatherCensusSignature({ request: { d: 3 }, digest: digestOf(3), publicKey, threshold: 4, urls: hs.map((h) => h.url), generation: generationOf(knownOf(hs)), fetchFn: recording(hs, posted), asker, ...over });
const askFor = (to, n) => ({ to, nonce: n.toString(16).padStart(32, '0') });

test('#6635 each post names the holder it is for and carries a nonce of its own; with none or two holders known at an address it carries neither', async () => {
  const hs = three(), posted = [];
  for (let i = 0; i < 2; i += 1) assert.equal((await file(hs, posted)).ok, true);
  assert.equal(posted.length, 6);
  for (const p of posted) {
    const { ask } = JSON.parse(p.body);
    assert.equal(ask?.to, hs.find((h) => h.url === p.url).key, 'the ask names the holder at that address');
    assert.match(ask.nonce, /^[0-9a-f]{32}$/);
  }
  assert.equal(new Set(posted.map((p) => JSON.parse(p.body).ask.nonce)).size, 6, 'a fresh nonce for each post');
  const bare = [];
  assert.equal((await file(hs, bare, { generation: null })).ok, true);
  const twice = [];
  assert.equal((await file(hs, twice, { generation: generationOf([...knownOf(hs), ...knownOf(hs).map((h, i) => ({ ...h, key: hs[(i + 1) % 3].key }))]) })).ok, true, 'two holders at one address: either may answer');
  for (const p of [...bare, ...twice]) assert.equal('ask' in JSON.parse(p.body), false);
});

test('#6635 an ask sent on to another holder, and 20 times to the same, leaves the filer his sessions and he gets his signature', async () => {
  const hs = three(), posted = [];
  assert.equal((await file(hs, posted)).ok, true);
  const bodyAt = (i) => posted.find((p) => p.url === hs[i].url).body;
  let elsewhere = 0, same = 0;
  for (const h of [hs[0], hs[1]]) for (let i = 0; i < 20; i += 1) if ((await h.signer.takeCommit(JSON.parse(bodyAt(2)))).ok) elsewhere += 1;
  const before = hs[0].signer.sessions();
  for (let i = 0; i < 20; i += 1) { const c = await hs[0].signer.takeCommit(JSON.parse(bodyAt(0))); if (c.ok) same += 1; else assert.match(c.why, /that ask before/); }
  console.log(`  MEASURED #6635: 40 copies sent to other holders -> ${elsewhere} sessions, 20 to the same holder -> ${same}`);
  assert.equal(same, 0, 'a copy to the same holder opened a session');
  assert.equal(hs[0].signer.sessions(), before, 'and counted nothing');
  assert.ok(elsewhere <= 2 * ASK_LIMITS.anonymousPerKey, 'copies to other holders are unsigned asks');
  // the filer's own share of sessions for that request is whole at the holder that was flooded
  for (let i = 0; i < ASK_LIMITS.perAskerDigest; i += 1) {
    const c = await hs[0].signer.takeCommit(signAsk({ d: 3, ask: askFor(hs[0].key, i) }, asker));
    assert.equal(c.ok, true, c.why);
  }
  const hs2 = three(), posted2 = [];
  assert.equal((await file(hs2, posted2)).ok, true);
  for (let i = 0; i < 20; i += 1) for (const h of [hs2[0], hs2[1]]) await h.signer.takeCommit(JSON.parse(posted2.find((p) => p.url === hs2[2].url).body));
  const got = await file(hs2, posted2);
  assert.equal(got.ok, true, got.why);
});

test('#6635 two equal asks at the same moment open one session', async () => {
  const h = holder(1, [1, 2], { isAsker: async (node) => { await new Promise((r) => setTimeout(r, 5)); return census.has(node); } });
  const body = signAsk({ d: 1, ask: askFor(h.key, 1) }, asker);
  const got = await Promise.all([h.signer.takeCommit(body), h.signer.takeCommit(body)]);
  assert.deepEqual(got.map((c) => c.ok).sort(), [false, true]);
  assert.equal(h.signer.sessions(), 1);
});

test('#6635 an ask for another node, or one that is malformed, counts as unsigned and never against the filer', async () => {
  const h = holder(1, [1, 2]);
  const bad = [askFor(toHex(schnorr.getPublicKey(secret(12))), 1), askFor(h.key.toUpperCase(), 2), askFor('zz'.repeat(32), 3), { to: h.key, nonce: 'xy' }, { to: h.key }, 'ab', null, []];
  assert.equal(bad.length, ASK_LIMITS.anonymousPerKey);
  for (const [i, ask] of bad.entries()) { const c = await h.signer.takeCommit(signAsk({ d: i, ask }, asker)); assert.equal(c.ok, true, c.why); }
  assert.match((await h.signer.takeCommit(signAsk({ d: 30, ask: askFor('AB'.repeat(32), 4) }, asker))).why, /unsigned signing sessions open for that key/);
  let mine = 0;
  for (let i = 0; i < 40; i += 1) if ((await h.signer.takeCommit(signAsk({ d: 40 + (i % 8), ask: askFor(h.key, 100 + i) }, asker))).ok) mine += 1;
  assert.equal(mine, ASK_LIMITS.perAskerKey, 'the filer\'s own count was not touched');
});

test('#6635 the memory of asks is bounded, the oldest goes; only a census node\'s signed ask takes a place; an ask is kept as long as it is fresh', async () => {
  const h = holder(1, [1, 2], { askLimits: { ...ASK_LIMITS, seen: 2 } });
  const stranger = { node: toHex(schnorr.getPublicKey(secret(77))), sign: (d) => schnorr.sign(d, secret(77)) };
  const [a, b, c] = [1, 2, 3].map((i) => signAsk({ d: i, ask: askFor(h.key, i) }, asker));
  assert.equal((await h.signer.takeCommit(a)).ok, true);
  for (let i = 0; i < 4; i += 1) await h.signer.takeCommit(signAsk({ d: 10 + i, ask: askFor(h.key, 10 + i) }, stranger));
  assert.match((await h.signer.takeCommit(a)).why, /that ask before/, 'a stranger pushed no ask out');
  assert.equal((await h.signer.takeCommit(b)).ok, true);
  assert.equal((await h.signer.takeCommit(c)).ok, true);
  assert.match((await h.signer.takeCommit(c)).why, /that ask before/);
  assert.match((await h.signer.takeCommit(b)).why, /that ask before/);
  assert.equal((await h.signer.takeCommit(a)).ok, true, 'full: the oldest went');
  // signed ten minutes ahead of the holder's clock, it stays fresh for twenty minutes, and is known that long
  let at = Date.now();
  const t = holder(1, [1, 2], { now: () => at });
  const early = signAsk({ d: 1, ask: askFor(t.key, 7) }, asker, at + ASK_FRESH_MS);
  assert.equal((await t.signer.takeCommit(early)).ok, true);
  at += 2 * ASK_FRESH_MS;
  assert.match((await t.signer.takeCommit(early)).why, /that ask before/);
});

// THE OLD CODE'S OWN LINES (census-sign.js before #6635): a holder that runs them verifies an ask with `ask` in it, since its id covers all but `asker`
const oldCanonical = (v) => (Array.isArray(v) ? `[${v.map(oldCanonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${oldCanonical(v[k])}`).join(',')}}` : JSON.stringify(v));
const oldAskId = (request, at) => { const { asker: _a, ...plain } = request || {}; return taggedHash('ARENA/v1/CensusSignAsk', new TextEncoder().encode(`${oldCanonical(plain)}|${at}`)); };

test('#6635 a holder of the old code verifies the new ask, and a filer of the old code is still counted as itself by a new holder', async () => {
  const hs = three(), posted = [];
  assert.equal((await file(hs, posted)).ok, true);
  for (const p of posted) {
    const body = JSON.parse(p.body);
    assert.ok(body.ask, 'the new filer sends the field');
    assert.equal(schnorr.verify(Buffer.from(body.asker.sig, 'hex'), oldAskId(body, body.asker.at), Buffer.from(body.asker.node, 'hex')), true);
  }
  // an ask without the `ask` field is counted against its signer, within the limits of #1386
  const h = holder(1, [1, 2]);
  const old = signAsk({ d: 5 }, asker);
  for (let i = 0; i < ASK_LIMITS.perAskerDigest; i += 1) assert.equal((await h.signer.takeCommit(old)).ok, true);
  assert.match((await h.signer.takeCommit(old)).why, /from you/);
});
