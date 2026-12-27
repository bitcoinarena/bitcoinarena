// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SYNC SERVICE'S DOORS (kanban #3994, #3930 step 2, spec §24C.1): a record created first come, the share handed out only after the
// PIN is proven, every evaluation a try, tries 6..10 spaced, 10 tries lock without destroying, unlock only by the owner key, writes only
// by the stored keys, the per-address limit, 413 / 409 / 423 / 429; a stolen database without the OPRF key opens nothing; and who is
// a sync server (bond floor, 1008 blocks in the census, an announcement of at most 7 days) at GET /sync-servers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import { createSyncService, addressBucket, SYNC_TRY_SPACING_MS } from '../src/sync-service.js';
import { createSyncBook, syncServersOf, gossipSyncAnnouncements } from '../src/sync-book.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
// #5133: break a signature by flipping the low bit of its last byte (a fixed '00' is already there in 1 of 256 random signatures)
const flipLast = (h) => h.slice(0, -2) + (parseInt(h.slice(-2), 16) ^ 1).toString(16).padStart(2, '0');

const toHex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';

function server({ seed = 7, nowRef = { t: 1_800_000_000_000 }, ...limits } = {}) {
  const secret = fill(32, 40 + seed);
  const node = { pubkey: schnorr.getPublicKey(secret), secret };
  const oprf = S.oprfKeyPair({ seed: fill(32, seed) });
  const db = openStore(':memory:');
  const svc = createSyncService({ db, oprf, node, nowMs: () => nowRef.t, ...limits });
  return { svc, db, oprf, node, nowRef };
}

/** What the wallet does to write its share to one server (index 1 of 2 of 3), at rev. */
async function makeRecord({ oprf, node }, { name = 'alice.w', pin = PIN, rev = 1, walletSeed = fill(32, 9), K = fill(32, 5) } = {}) {
  const id = S.lookupId(node.pubkey, name);
  const out = S.evaluateDirect(oprf.secretKey, id, pin);   // what the client obtains through eval + finalize
  const auth = S.authKeyOf(out, id), owner = S.ownerKeyOf(walletSeed);
  const [share] = S.shamirSplit(K, 2, 3);
  const encShare = await S.sealShare(S.shareKeyOf(out, id), share.y, id, rev);
  const blob = await S.sealBlob(K, { seed: toHex(walletSeed), set: [toHex(node.pubkey)], created: 1 }, rev);
  const rec = { id, rev, threshold: 2, count: 3, index: 1, authPub: auth.pub, ownerPub: owner.pub, encShare, blob };
  return { id, out, auth, owner, rec, share, bytes: S.encodeSyncRecord(rec, { signer: S.SIGNER_AUTH, secret: auth.secret }) };
}

/** The client's sign-in against one server: eval (one try) then open with the auth key from the output. */
function signIn(svc, oprfPub, id, pin, from = '203.0.113.5') {
  const b = S.blindPin(pin, id, oprfPub);
  const e = svc.evaluate({ id: toHex(id), blinded: toHex(b.blinded) }, from);
  if (e.status !== 200) return { eval: e };
  const out = S.finalizePin(pin, id, b, { evaluated: fromHex(e.body.evaluated), proof: fromHex(e.body.proof) });
  const auth = S.authKeyOf(out, id);
  const o = svc.open({ id: toHex(id), nonce: e.body.nonce, sig: toHex(S.signOpen(auth.secret, id, fromHex(e.body.nonce))) });
  return { eval: e, open: o, out };
}

test('#3994 create first come (201, a taken id 409), the right PIN opens the record and the share inside, GET /sync/record tells no secret', async () => {
  const s = server();
  const m = await makeRecord(s);
  assert.equal(s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5').status, 201);
  assert.equal(s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5').status, 409, 'same rev again: taken / not higher');
  const r = s.svc.record(toHex(m.id));
  assert.deepEqual(r.body, { exists: true, rev: '1', threshold: 2, count: 3, locked: false });
  assert.equal(s.svc.record(toHex(fill(32, 1))).status, 404);
  const got = signIn(s.svc, s.oprf.publicKey, m.id, PIN);
  assert.equal(got.open.status, 200);
  const rec = S.decodeSyncRecord(fromHex(got.open.body.record));
  assert.deepEqual(await S.openShare(S.shareKeyOf(got.out, m.id), rec.encShare, m.id, rec.rev), m.share.y);
  assert.equal(s.svc.info().body.oprfPub, toHex(s.oprf.publicKey));
  assert.ok(S.decodeSyncAnnounce(fromHex(s.svc.info().body.announce)).valid);
});

test('#3994 wrong PIN twice then the right one on try 3: the open resets the tries; a guesser never gets the record (open refused 400)', async () => {
  const s = server();
  const m = await makeRecord(s);
  s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5');
  for (let i = 0; i < 2; i++) {
    const g = signIn(s.svc, s.oprf.publicKey, m.id, '000000');
    assert.equal(g.eval.status, 200);
    assert.equal(g.open.status, 400, 'the wrong PIN gives the wrong auth key');
    assert.equal(g.open.body.record, undefined);
    assert.equal(g.eval.body.tries_left, 10 - (i + 1));
  }
  const ok = signIn(s.svc, s.oprf.publicKey, m.id, PIN);
  assert.equal(ok.eval.body.tries_left, 7);
  assert.equal(ok.open.status, 200);
  assert.equal(signIn(s.svc, s.oprf.publicKey, m.id, '000000').eval.body.tries_left, 9, 'forgiven: the count starts again');
  // the open window: 60 s
  const b = S.blindPin(PIN, m.id, s.oprf.publicKey);
  const e = s.svc.evaluate({ id: toHex(m.id), blinded: toHex(b.blinded) }, '203.0.113.5');
  s.nowRef.t += 61_000;
  const out = S.finalizePin(PIN, m.id, b, { evaluated: fromHex(e.body.evaluated), proof: fromHex(e.body.proof) });
  const late = s.svc.open({ id: toHex(m.id), nonce: e.body.nonce, sig: toHex(S.signOpen(S.authKeyOf(out, m.id).secret, m.id, fromHex(e.body.nonce))) });
  assert.equal(late.status, 400);
});

test('#3994 ten wrong tries: 6..10 spaced 1 min, 5 min, 30 min, 2 h, 12 h (429 retry-after), then LOCKED 423 with data kept; owner unlock opens', async () => {
  const s = server({ evalsPerAddressHour: 1000 });
  const m = await makeRecord(s);
  s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5');
  const wrong = () => signIn(s.svc, s.oprf.publicKey, m.id, '111111');
  for (let i = 1; i <= 5; i++) assert.equal(wrong().eval.status, 200, `try ${i} at once`);
  for (let k = 0; k < 5; k++) {
    const early = wrong();
    assert.equal(early.eval.status, 429, `try ${6 + k} before its wait`);
    assert.equal(Number(early.eval.headers['retry-after']), SYNC_TRY_SPACING_MS[k] / 1000);
    s.nowRef.t += SYNC_TRY_SPACING_MS[k];
    assert.equal(wrong().eval.status, 200, `try ${6 + k} after ${SYNC_TRY_SPACING_MS[k] / 60000} min`);
  }
  s.nowRef.t += 61_000;   // the 10th try's open window passed
  assert.equal(s.svc.record(toHex(m.id)).body.locked, true);
  assert.equal(wrong().eval.status, 423);
  s.nowRef.t += 30 * 24 * 3600e3;
  assert.equal(signIn(s.svc, s.oprf.publicKey, m.id, PIN).eval.status, 423, 'the right PIN too: locked until the owner unlocks, whatever time passed');
  assert.equal(s.svc.record(toHex(m.id)).body.exists, true, 'data kept');
  // unlock: not by a stranger's key, not stale, not replayed
  const stranger = S.ownerKeyOf(fill(32, 77));
  assert.equal(s.svc.unlock({ unlock: toHex(S.encodeSyncUnlock({ id: m.id, atMs: s.nowRef.t }, stranger.secret)) }).status, 400);
  assert.equal(s.svc.unlock({ unlock: toHex(S.encodeSyncUnlock({ id: m.id, atMs: s.nowRef.t - 3600e3 }, m.owner.secret)) }).status, 400, 'an old signed unlock');
  const u = toHex(S.encodeSyncUnlock({ id: m.id, atMs: s.nowRef.t }, m.owner.secret));
  assert.equal(s.svc.unlock({ unlock: u }).status, 200);
  assert.equal(s.svc.unlock({ unlock: u }).status, 409, 'the same unlock replayed');
  assert.equal(s.svc.record(toHex(m.id)).body.locked, false);
  assert.equal(signIn(s.svc, s.oprf.publicKey, m.id, PIN).open.status, 200);
});

test('#3994 the 10th try with the right PIN is still forgiven inside its 60 s', async () => {
  const s = server({ evalsPerAddressHour: 1000 });
  const m = await makeRecord(s);
  s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5');
  for (let i = 1; i <= 9; i++) { if (i > 5) s.nowRef.t += SYNC_TRY_SPACING_MS[i - 6]; assert.equal(signIn(s.svc, s.oprf.publicKey, m.id, '1').eval.status, 200); }
  s.nowRef.t += SYNC_TRY_SPACING_MS[4];
  const last = signIn(s.svc, s.oprf.publicKey, m.id, PIN);
  assert.equal(last.eval.body.tries_left, 0);
  assert.equal(last.open.status, 200);
  assert.equal(s.svc.record(toHex(m.id)).body.locked, false);
});

test('#3994 C1: an evaluation under another id is another key - the victim\'s blinded PIN evaluated under the attacker\'s id does not finalize', async () => {
  const s = server();
  const victim = await makeRecord(s, { name: 'victim' });
  const mine = await makeRecord(s, { name: 'attacker', walletSeed: fill(32, 3) });
  s.svc.put({ record: toHex(victim.bytes) }, '203.0.113.5');
  s.svc.put({ record: toHex(mine.bytes) }, '198.51.100.1');
  const b = S.blindPin(PIN, victim.id, s.oprf.publicKey);
  const e = s.svc.evaluate({ id: toHex(mine.id), blinded: toHex(b.blinded) }, '198.51.100.1');
  assert.equal(e.status, 200);
  assert.throws(() => S.finalizePin(PIN, victim.id, b, { evaluated: fromHex(e.body.evaluated), proof: fromHex(e.body.proof) }));
  assert.notDeepEqual(S.evaluateDirect(s.oprf.secretKey, mine.id, PIN), S.evaluateDirect(s.oprf.secretKey, victim.id, PIN));
});

test('#3994 C3: a replacement needs a higher rev and the STORED auth or owner key; a stranger\'s own-signed record under the id is refused', async () => {
  const s = server();
  const m = await makeRecord(s);
  s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5');
  const thief = await makeRecord(s, { pin: '999999', rev: 2, walletSeed: fill(32, 66) });   // same name -> same id, own keys
  assert.deepEqual(thief.id, m.id);
  assert.equal(s.svc.put({ record: toHex(thief.bytes) }, '198.51.100.1').status, 400);
  const lower = S.encodeSyncRecord({ ...m.rec, rev: 1 }, { signer: S.SIGNER_OWNER, secret: m.owner.secret });
  assert.equal(s.svc.put({ record: toHex(lower) }, '203.0.113.5').status, 409);
  // the owner key re-shares with a new PIN (new auth key) at rev 2
  const fresh = await makeRecord(s, { pin: '777777', rev: 2 });
  const byOwner = S.encodeSyncRecord(fresh.rec, { signer: S.SIGNER_OWNER, secret: m.owner.secret });
  assert.equal(s.svc.put({ record: toHex(byOwner) }, '203.0.113.5').status, 200);
  assert.equal(signIn(s.svc, s.oprf.publicKey, m.id, '777777').open.status, 200);
  // and by the (new) stored auth key at rev 3
  const r3 = S.encodeSyncRecord({ ...fresh.rec, rev: 3 }, { signer: S.SIGNER_AUTH, secret: fresh.auth.secret });
  assert.equal(s.svc.put({ record: toHex(r3) }, '203.0.113.5').status, 200);
  assert.equal(s.svc.record(toHex(m.id)).body.rev, '3');
  // a body past 1280 bytes: 413; not a record: 400
  assert.equal(s.svc.put({ record: 'ab'.repeat(1281) }, '203.0.113.5').status, 413);
  assert.equal(s.svc.put({ record: 'abcd' }, '203.0.113.5').status, 400);
});

test('a record that has no PIN yet is replaced and dropped by its owner key alone', async () => {
  const s = server(), m = await makeRecord(s), owner = { signer: S.SIGNER_OWNER, secret: m.owner.secret };
  const first = S.encodeSyncRecord({ ...m.rec, authPub: fill(32, 0) }, owner); assert.equal(s.svc.put({ record: toHex(first) }, '203.0.113.5').status, 201);
  // a signature nobody made: R the neutral element, S zero, in the place of the last 64 bytes, signer 0
  const none = new Uint8Array(64); none[0] = 1;
  const other = await makeRecord(s, { pin: '999999', rev: 5, walletSeed: fill(32, 66) }), forged = new Uint8Array(other.bytes); forged.set(none, forged.length - 64);
  assert.equal(s.svc.put({ record: toHex(forged) }, '198.51.100.1').status, 400);
  const drop = new Uint8Array(S.encodeSyncForget({ id: m.id, atMs: s.nowRef.t }, { signer: S.SIGNER_AUTH, secret: other.auth.secret })); drop.set(none, drop.length - 64);
  assert.equal(s.svc.forget({ forget: toHex(drop) }, '198.51.100.1').status, 400); assert.equal(s.svc.record(toHex(m.id)).body.rev, '1');
  assert.equal(s.svc.put({ record: toHex(S.encodeSyncRecord({ ...m.rec, rev: 2 }, owner)) }, '203.0.113.5').status, 200); assert.equal(signIn(s.svc, s.oprf.publicKey, m.id, PIN).open.status, 200);
});
test('#3994 SYNC_FORGET by the auth key drops the record; by a stranger it is refused', async () => {
  const s = server();
  const m = await makeRecord(s);
  s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5');
  const bad = S.encodeSyncForget({ id: m.id, atMs: s.nowRef.t }, { signer: S.SIGNER_OWNER, secret: S.ownerKeyOf(fill(32, 55)).secret });
  assert.equal(s.svc.forget({ forget: toHex(bad) }).status, 400);
  const ok = S.encodeSyncForget({ id: m.id, atMs: s.nowRef.t }, { signer: S.SIGNER_AUTH, secret: m.auth.secret });
  assert.equal(s.svc.forget({ forget: toHex(ok) }).status, 200);
  assert.equal(s.svc.record(toHex(m.id)).status, 404);
  assert.equal(s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5').status, 201, 'the id is free again');
});

test('#3994 per address: one caller cannot burn many names (429 past the hour\'s evaluations; an IPv6 /64 is one caller); creates limited per day', async () => {
  const s = server({ evalsPerAddressHour: 3, createsPerAddressDay: 2 });
  const names = ['n-one', 'n-two', 'n-three', 'n-four'];
  const recs = [];
  for (const [i, n] of names.entries()) recs.push(await makeRecord(s, { name: n, walletSeed: fill(32, 20 + i) }));
  assert.equal(s.svc.put({ record: toHex(recs[0].bytes) }, '2001:db8:1:2::1').status, 201);
  assert.equal(s.svc.put({ record: toHex(recs[1].bytes) }, '2001:db8:1:2::ffff').status, 201);
  assert.equal(s.svc.put({ record: toHex(recs[2].bytes) }, '2001:db8:1:2:aaaa::9').status, 429, 'the same /64');
  assert.equal(s.svc.put({ record: toHex(recs[2].bytes) }, '192.0.2.10').status, 201);
  assert.equal(s.svc.put({ record: toHex(recs[3].bytes) }, '192.0.2.11').status, 201);
  const ev = (r, from) => s.svc.evaluate({ id: toHex(r.id), blinded: toHex(S.blindPin('1', r.id, s.oprf.publicKey).blinded) }, from);
  assert.equal(ev(recs[0], '2001:db8:1:2::1').status, 200);
  assert.equal(ev(recs[1], '2001:db8:1:2::2').status, 200);
  assert.equal(ev(recs[2], '2001:db8:1:2::3').status, 200);
  const no = ev(recs[3], '2001:db8:1:2::4');
  assert.equal(no.status, 429);
  assert.ok(Number(no.headers['retry-after']) > 0);
  assert.equal(s.svc.record(toHex(recs[3].id)).body.exists, true);
  assert.equal(ev(recs[3], '198.51.100.7').status, 200, 'another caller');
  assert.equal(addressBucket('2001:0db8:0001:0002:0000:0000:0000:0001'), addressBucket('2001:db8:1:2::77'));
  s.nowRef.t += 3600e3;
  assert.equal(ev(recs[3], '2001:db8:1:2::4').status, 200, 'the hour passed');
});

test('#3994 a stolen database without the OPRF key opens nothing: another key gives another output, the share does not open', async () => {
  const s = server();
  const m = await makeRecord(s);
  s.svc.put({ record: toHex(m.bytes) }, '203.0.113.5');
  const thiefKey = S.oprfKeyPair({ seed: fill(32, 99) });
  const thief = createSyncService({ db: s.db, oprf: thiefKey, node: s.node, nowMs: () => s.nowRef.t });   // the same rows, not the key
  const g = signIn(thief, thiefKey.publicKey, m.id, PIN);
  assert.equal(g.eval.status, 200);
  assert.equal(g.open.status, 400, 'the auth key from a foreign OPRF key is not the record\'s');
  const row = s.db.prepare('SELECT body FROM sync_records WHERE id = ?').get(toHex(m.id));
  const rec = S.decodeSyncRecord(new Uint8Array(row.body));
  await assert.rejects(S.openShare(S.shareKeyOf(S.evaluateDirect(thiefKey.secretKey, m.id, PIN), m.id), rec.encShare, m.id, rec.rev));
  const cols = s.db.prepare("SELECT name FROM pragma_table_info('sync_records')").all().map((c) => c.name);
  assert.deepEqual(cols.sort(), ['body', 'created_ms', 'id', 'last_try_ms', 'last_unlock_ms', 'no_pin', 'touched_ms', 'tries'], 'no key column; created_ms and no_pin for ruling 12028 Q4 a');
});

// ---- who is a sync server

const NOW = 1_800_000_000_000;
function announcer(seed, atMs = NOW) {
  const secret = fill(32, seed);
  const pub = schnorr.getPublicKey(secret);
  const oprf = S.oprfKeyPair({ seed: fill(32, seed + 100) });
  return { pub, hex: toHex(pub), announce: toHex(S.encodeSyncAnnounce({ node: pub, oprfPub: oprf.publicKey, atMs }, secret)) };
}
const entry = (a, { bondSats = 100000n, height = 1000, operatorId = 'op-' + a.hex.slice(0, 4) } = {}) => ({ pubkey: a.pub, bondSats, height, txid: fill(32, height % 256), vout: 0, advert: { nodePubkey: a.pub, operatorId } });

test('#3994 who is a sync server: bond >= bond_min, 1008 blocks in the census, an announcement of at most 7 days; a non-census node refused 409', () => {
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map((i) => announcer(i));
  const old = announcer(6, NOW - 8 * 24 * 3600e3);
  const census = new Set([a, b, c, d, e, old].map((x) => x.hex));
  const book = createSyncBook({ db: openStore(':memory:'), nowMs: () => NOW, isCensusNode: (k) => census.has(k) });
  for (const x of [a, b, c, d]) assert.equal(book.take(x.announce).kept, true);
  assert.equal(book.take(old.announce).status, 400, 'older than 7 days is not taken');
  const stranger = announcer(9);
  assert.equal(book.take(stranger.announce).status, 409);
  assert.equal(book.take(flipLast(a.announce)).status, 400, 'a bad signature');
  const tip = 3000;
  const entries = [entry(a), entry(b, { bondSats: 40000n }), entry(b, { bondSats: 20000n, height: 1500 }), entry(c, { bondSats: 10000n }), entry(d, { height: tip - 1007 }), entry(e)];
  const list = book.servers({ entries, tip, bondMinSats: 50000n });
  assert.deepEqual(list.map((s) => s.node).sort(), [a.hex, b.hex].sort(), 'b: two outputs summed to 60000; c below the floor; d 1007 blocks; e no announcement');
  const sb = list.find((s) => s.node === b.hex);
  assert.equal(sb.bondSats, '60000'); assert.equal(sb.censusSince, 1000);
  assert.equal(syncServersOf({ entries, tip, held: book.held(), bondMinSats: 50000n, nowMs: NOW + 7 * 24 * 3600e3 + 1 }).length, 0, 'their announcements aged past 7 days');
});

test('#3994 gossip: a seat pushes its own announcement to every census seat and takes the census nodes\' from the lists it pulls', async () => {
  const [me, peer, far] = [11, 12, 13].map((i) => announcer(i));
  const census = new Set([me, peer, far].map((x) => x.hex));
  const book = createSyncBook({ db: openStore(':memory:'), nowMs: () => NOW, isCensusNode: (k) => census.has(k), ownKey: me.hex });
  const posted = [];
  const entries = [entry(me), entry(peer), entry(far)];
  const g = await gossipSyncAnnouncements({ own: me.announce, entries, book, ownKey: me.hex, endpointOf: (e) => `https://${toHex(e.pubkey).slice(0, 8)}.example`,
    post: async (u, body) => { posted.push([u, body.announce]); return true; },
    get: async (u) => (u.startsWith(`https://${peer.hex.slice(0, 8)}`) ? { servers: [{ node: far.hex, announce: far.announce }, { node: 'ff'.repeat(32), announce: announcer(14).announce }] } : null) });
  assert.equal(g.pushed, 2); assert.equal(g.kept, 1);
  assert.ok(posted.every(([u, a]) => u.endsWith('/sync-announcement') && a === me.announce));
  assert.ok(book.held().has(far.hex)); assert.equal(book.held().size, 1);
});

test('#3994 the doors over HTTP: /sync/info, PUT /sync/record, /sync/eval + /sync/open, GET /sync-servers at a seat; no service, no /sync/* door', async () => {
  const oprf = S.oprfKeyPair({ seed: fill(32, 31) });
  const seat = await serve(openStore(':memory:'), { port: 0, sync: { oprf } });
  const plain = await serve(openStore(':memory:'), { port: 0 });
  try {
    const at = (s, p) => `http://127.0.0.1:${s.port}${p}`;
    const info = await (await fetch(at(seat, '/sync/info'))).json();
    assert.equal(info.oprfPub, toHex(oprf.publicKey));
    const node = fromHex(info.node);
    const id = S.lookupId(node, 'alice.w');
    const out = S.evaluateDirect(oprf.secretKey, id, PIN);
    const auth = S.authKeyOf(out, id), owner = S.ownerKeyOf(fill(32, 9));
    const K = fill(32, 5), [share] = S.shamirSplit(K, 2, 3);
    const rec = { id, rev: 1, threshold: 2, count: 3, index: 1, authPub: auth.pub, ownerPub: owner.pub,
      encShare: await S.sealShare(S.shareKeyOf(out, id), share.y, id, 1), blob: await S.sealBlob(K, { seed: 'aa', set: [info.node], created: 1 }, 1) };
    const put = await fetch(at(seat, '/sync/record'), { method: 'PUT', body: JSON.stringify({ record: toHex(S.encodeSyncRecord(rec, { signer: 0, secret: auth.secret })) }) });
    assert.equal(put.status, 201);
    const b = S.blindPin(PIN, id, oprf.publicKey);
    const e = await (await fetch(at(seat, '/sync/eval'), { method: 'POST', body: JSON.stringify({ id: toHex(id), blinded: toHex(b.blinded) }) })).json();
    const fin = S.finalizePin(PIN, id, b, { evaluated: fromHex(e.evaluated), proof: fromHex(e.proof) });
    const o = await fetch(at(seat, '/sync/open'), { method: 'POST', body: JSON.stringify({ id: toHex(id), nonce: e.nonce, sig: toHex(S.signOpen(S.authKeyOf(fin, id).secret, id, fromHex(e.nonce))) }) });
    assert.equal(o.status, 200);
    assert.ok((await o.json()).record.length > 0);
    const st = await (await fetch(at(seat, `/sync/record?id=${toHex(id)}`))).json();
    assert.deepEqual(st, { exists: true, rev: '1', threshold: 2, count: 3, locked: false });
    const pre = await fetch(at(seat, '/sync/record'), { method: 'OPTIONS' });
    assert.match(pre.headers.get('access-control-allow-methods') || '', /PUT/);
    const list = await (await fetch(at(seat, '/sync-servers'))).json();
    assert.deepEqual(list.servers, []);
    assert.equal((await fetch(at(seat, '/sync-announcement'), { method: 'POST', body: JSON.stringify({ announce: announcer(9, Date.now()).announce }) })).status, 409, 'no census read: a stranger\'s is not taken');
    assert.equal((await fetch(at(seat, '/sync-announcement'), { method: 'POST', body: JSON.stringify({ announce: 'zz' }) })).status, 400);
    assert.equal((await fetch(at(plain, '/sync/info'))).status, 404);
    assert.equal((await fetch(at(plain, '/sync-servers'))).status, 200, 'every seat lists');
  } finally { await seat.close(); await plain.close(); }
});
