// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3994, the spec's rulings Q1-Q5 (card comment 12028) on the sync service as built: a "no PIN yet" record is never opened and is
// dropped 24 h after its rev 1; a PUT, unlock or forget whose signature fails waits like a try (no longer counts as one: kanban #4869); 429 always with retry-after, 507 full;
// a spent bond gives no age and no weight; the service on by default, said in one sentence by the installer and the owner page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import { createSyncService, syncNotice, SYNC_NO_PIN_DROP_MS } from '../src/sync-service.js';
import { syncServersOf } from '../src/sync-book.js';
import { CONF_KEYS, confToRun } from '../src/arena-conf.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';

function server({ seed = 7, nowRef = { t: 1_800_000_000_000 }, ...limits } = {}) {
  const secret = fill(32, 40 + seed);
  const node = { pubkey: schnorr.getPublicKey(secret), secret };
  const oprf = S.oprfKeyPair({ seed: fill(32, seed) });
  const db = openStore(':memory:');
  return { svc: createSyncService({ db, oprf, node, nowMs: () => nowRef.t, ...limits }), db, oprf, node, nowRef };
}

/** The create of ruling 12028 Q4: rev 1 owner-signed with auth_pub all zero, then (later) rev 2 with the real auth key. */
async function create(s, { name = 'alice.w', walletSeed = fill(32, 9) } = {}) {
  const id = S.lookupId(s.node.pubkey, name), owner = S.ownerKeyOf(walletSeed);
  const out = S.evaluateDirect(s.oprf.secretKey, id, PIN), auth = S.authKeyOf(out, id);
  const [share] = S.shamirSplit(fill(32, 5), 2, 3);
  const blob = await S.sealBlob(fill(32, 5), { seed: toHex(walletSeed), set: [toHex(s.node.pubkey)], created: 1 }, 1);
  const rev1 = S.encodeSyncRecord({ id, rev: 1, threshold: 2, count: 3, index: 1, authPub: new Uint8Array(32), ownerPub: owner.pub, encShare: fill(60, 1), blob },
    { signer: S.SIGNER_OWNER, secret: owner.secret });
  const rev2 = S.encodeSyncRecord({ id, rev: 2, threshold: 2, count: 3, index: 1, authPub: auth.pub, ownerPub: owner.pub,
    encShare: await S.sealShare(S.shareKeyOf(out, id), share.y, id, 2), blob }, { signer: S.SIGNER_OWNER, secret: owner.secret });
  return { id, owner, auth, out, rev1, rev2 };
}

function evalOnce(s, id, pin = PIN, from = '203.0.113.5') {
  const b = S.blindPin(pin, id, s.oprf.publicKey);
  const e = s.svc.evaluate({ id: toHex(id), blinded: toHex(b.blinded) }, from);
  return { e, out: e.status === 200 ? S.finalizePin(pin, id, b, { evaluated: fromHex(e.body.evaluated), proof: fromHex(e.body.proof) }) : null };
}

test('#3994 Q4 a: "no PIN yet" is never opened, and is dropped 24 h after its rev 1 - an abandoned create frees the id', async () => {
  const s = server();
  const c = await create(s);
  assert.equal(s.svc.put({ record: toHex(c.rev1) }, '203.0.113.5').status, 201);
  const { e, out } = evalOnce(s, c.id);
  assert.equal(e.status, 200);
  // an open signed with any key: refused, there is no auth key yet
  const o = s.svc.open({ id: toHex(c.id), nonce: e.body.nonce, sig: toHex(S.signOpen(S.authKeyOf(out, c.id).secret, c.id, fromHex(e.body.nonce))) });
  assert.equal(o.status, 400); assert.match(o.body.why, /no PIN yet/);
  s.nowRef.t += SYNC_NO_PIN_DROP_MS - 1000;
  assert.equal(s.svc.record(toHex(c.id)).status, 200, 'still held just before 24 h');
  s.nowRef.t += 1000;
  assert.equal(s.svc.record(toHex(c.id)).status, 404, 'dropped at 24 h');
  assert.equal(s.svc.put({ record: toHex(c.rev1) }, '203.0.113.5').status, 201, 'the id is free again');
  // and the sweep drops one nobody reads
  const d = await create(s, { name: 'bob.w', walletSeed: fill(32, 8) });
  assert.equal(s.svc.put({ record: toHex(d.rev1) }, '203.0.113.6').status, 201);
  s.nowRef.t += SYNC_NO_PIN_DROP_MS + 61e3;
  s.svc.record(toHex(fill(32, 1)));
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM sync_records WHERE id = ?').get(toHex(d.id)).n, 0);
});

test('#3994 Q4: the create as ruled - rev 1, one evaluation, rev 2, open with the same nonce - stands past 24 h', async () => {
  const s = server();
  const c = await create(s);
  assert.equal(s.svc.put({ record: toHex(c.rev1) }, '203.0.113.5').status, 201);
  const { e } = evalOnce(s, c.id);
  assert.equal(e.body.tries_left, 9, 'the evaluation counted one try');
  assert.equal(s.svc.put({ record: toHex(c.rev2) }, '203.0.113.5').status, 200);
  const o = s.svc.open({ id: toHex(c.id), nonce: e.body.nonce, sig: toHex(S.signOpen(c.auth.secret, c.id, fromHex(e.body.nonce))) });
  assert.equal(o.status, 200, 'the same nonce opens rev 2');
  s.nowRef.t += 2 * SYNC_NO_PIN_DROP_MS;
  assert.equal(s.svc.record(toHex(c.id)).status, 200, 'a record with its PIN is never dropped by age');
  assert.equal(evalOnce(s, fill(32, 3)).e.status, 404, 'an unknown id is never evaluated, counted or not');
});

test('#3994 Q4 b, as changed by kanban #4869: a PUT, unlock or forget whose signature fails is no try; past 5 tries they wait like an evaluation', async () => {
  const s = server();
  const c = await create(s);
  s.svc.put({ record: toHex(c.rev1) }, '203.0.113.5');
  const { e } = evalOnce(s, c.id);
  s.svc.put({ record: toHex(c.rev2) }, '203.0.113.5');
  s.svc.open({ id: toHex(c.id), nonce: e.body.nonce, sig: toHex(S.signOpen(c.auth.secret, c.id, fromHex(e.body.nonce))) });   // tries 0
  const tries = () => s.db.prepare('SELECT tries FROM sync_records WHERE id = ?').get(toHex(c.id)).tries;
  const stranger = S.ownerKeyOf(fill(32, 77)), strangerAuth = S.authKeyOf(fill(64, 3), c.id);
  const forged = S.encodeSyncRecord({ ...S.decodeSyncRecord(c.rev2), rev: 3 }, { signer: S.SIGNER_AUTH, secret: strangerAuth.secret });
  assert.equal(s.svc.put({ record: toHex(forged) }, '203.0.113.9').status, 400); assert.equal(tries(), 0, 'a forged PUT is no try (kanban #4869)');
  assert.equal(s.svc.unlock({ unlock: toHex(S.encodeSyncUnlock({ id: c.id, atMs: s.nowRef.t }, stranger.secret)) }, '203.0.113.9').status, 400); assert.equal(tries(), 0, 'nor a forged unlock');
  const badForget = S.encodeSyncForget({ id: c.id, atMs: s.nowRef.t }, { signer: S.SIGNER_OWNER, secret: stranger.secret });
  assert.equal(s.svc.forget({ forget: toHex(badForget) }, '203.0.113.9').status, 400); assert.equal(tries(), 0, 'nor a forged forget');
  for (let i = 0; i < 5; i++) assert.equal(evalOnce(s, c.id, '000000').e.status, 200);
  assert.equal(tries(), 5);
  assert.equal(evalOnce(s, c.id).e.status, 429, 'the evaluation now waits for try 6');
  for (const r of [s.svc.put({ record: toHex(forged) }, '203.0.113.9'), s.svc.forget({ forget: toHex(badForget) }, '203.0.113.9'),
    s.svc.unlock({ unlock: toHex(S.encodeSyncUnlock({ id: c.id, atMs: s.nowRef.t }, stranger.secret)) }, '203.0.113.9')]) {
    assert.equal(r.status, 429, 'a forged door waits too, nothing verified'); assert.ok(Number(r.headers['retry-after']) > 0);
  }
  assert.equal(tries(), 5, 'a refused wait is not a try');
  // the owner's real unlock is taken whenever it verifies - also while the tries wait
  assert.equal(s.svc.unlock({ unlock: toHex(S.encodeSyncUnlock({ id: c.id, atMs: s.nowRef.t }, c.owner.secret)) }, '203.0.113.5').status, 200);
  assert.equal(tries(), 0);
  // a forged PUT or forget on a locked record: 423, as an evaluation
  s.db.prepare('UPDATE sync_records SET tries = 10 WHERE id = ?').run(toHex(c.id));
  assert.equal(s.svc.put({ record: toHex(forged) }, '203.0.113.9').status, 423);
  assert.equal(s.svc.forget({ forget: toHex(badForget) }, '203.0.113.9').status, 423);
});

test('#3994 Q3: every 429 carries retry-after; a full server answers 507', async () => {
  const s = server({ evalsPerAddressHour: 1, createsPerAddressDay: 1, recordsMost: 2 });
  const a = await create(s), b = await create(s, { name: 'b.w', walletSeed: fill(32, 8) }), c = await create(s, { name: 'c.w', walletSeed: fill(32, 6) });
  assert.equal(s.svc.put({ record: toHex(a.rev1) }, '203.0.113.5').status, 201);
  const w = s.svc.put({ record: toHex(b.rev1) }, '203.0.113.5');
  assert.equal(w.status, 429); assert.ok(Number(w.headers['retry-after']) > 0, 'per-address creates');
  assert.equal(s.svc.put({ record: toHex(b.rev1) }, '203.0.113.6').status, 201);
  assert.equal(s.svc.put({ record: toHex(c.rev1) }, '203.0.113.7').status, 507, 'full');
  assert.equal(evalOnce(s, a.id).e.status, 200);
  const e2 = evalOnce(s, b.id).e;
  assert.equal(e2.status, 429); assert.ok(Number(e2.headers['retry-after']) > 0, 'per-address evaluations');
});

test('#3994 Q1, Q2: the census floor summed per key; the age of the oldest UNSPENT bond, 1008 blocks before the tip', () => {
  const k = 'aa'.repeat(32), held = new Map([[k, { atMs: 1000, oprfPub: '00', maxRecord: 1280, hex: '00' }]]);
  const entry = (height, sats, spent = false) => ({ pubkey: k, bondSats: BigInt(sats), height, spent, advert: { nodePubkey: k, operatorId: 'op' } });
  const at = (entries, tip = 2000) => syncServersOf({ entries, tip, held, bondMinSats: 50000n, nowMs: 2000 });
  assert.equal(at([entry(900, 30000), entry(1500, 30000)]).length, 1, 'two bonds of one key summed to the floor; the older one gives the age');
  assert.equal(at([entry(900, 30000)]).length, 0, 'below the floor');
  assert.equal(at([entry(900, 60000, true), entry(1500, 60000)]).length, 0, 'a spent bond gives no age');
  assert.equal(at([entry(900, 30000, true), entry(900, 30000)]).length, 0, 'and no weight');
  assert.equal(at([entry(992, 60000)]).length, 1, 'exactly 1008 below the tip');
  assert.equal(at([entry(993, 60000)]).length, 0, '1007: not yet');
});

test('#3994 Q5: on by default, `sync 0` in arena.conf switches it off, and the installer and the owner page say so in one sentence', () => {
  assert.ok(CONF_KEYS.some(([k]) => k === 'sync'), 'arena.conf lists sync');
  assert.equal(confToRun({ sync: '0' }).env.ARENA_SYNC, '0', 'the seat reads it as ARENA_SYNC=0');
  const sentence = syncNotice();
  assert.match(sentence, /^This node keeps encrypted wallet backups for players\. It cannot read them\. Switch off: bitcoinarena config set sync 0/);
  const page = readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8');
  assert.ok(page.includes(`'${sentence}'`), 'the owner page says it word for word');
  assert.ok(page.includes("fetch(at('/sync/info')"), 'only while the service runs');
  const installer = readFileSync(new URL('../../arena-installer/bin/arena-install.mjs', import.meta.url), 'utf8');
  assert.match(installer, /console\.log\(syncNotice\(/);
});
