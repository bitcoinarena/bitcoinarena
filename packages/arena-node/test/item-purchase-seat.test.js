// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ITEM PURCHASE, AS A SEAT KEEPS IT: its own terms, then every output with the federation; one payment, one purchase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { keepItemPurchase, itemsOwned, purchasesSince } from '../src/item-purchase-seat.js';
import { purchaseServed } from '../src/purchase-served.js';
import { purchaseOutputsReserves, encodePurchase, decodePurchase } from '../../arena-protocol/src/purchase.js';
import { RESERVES_VERSION } from '../../arena-protocol/src/constants.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { MANIFEST_V3 } from '../../nextblock/plugin/nextblock-v3.js';
import { mergeServedRounds, servedNodes } from '../../arena-protocol/src/served-nodes.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { keyFor } from './curve.js';
import { NODES as SEAT_NODES, LIAR, HEIGHT, roundTrip, census, TEMPLATE, SHORT, REAL, seat } from './series-draw-fixture.js';
import { purchaseOutputs, purchaseId } from '../../arena-protocol/src/purchase.js';
import { ITEMS_VERSION } from '../../arena-protocol/src/constants.js';
import { SERVED_WINDOW_MS } from '../../arena-protocol/src/served-nodes.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';  // kanban #1675: fixture keys are curve points

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const SECRET = b32(0x77), BUYER = schnorr.getPublicKey(SECRET);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const MANIFEST = { gameDevPubkey: b32(0xde), gameName: 'nextblock', items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], requiredProtocolVersion: ITEMS_VERSION };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const NODES = Array.from({ length: 7 }, (_, i) => ({ key: (i + 1).toString(16).padStart(2, '0').repeat(32), rounds: 1 }));
const TO = 1792090683000n, FROM = TO - BigInt(SERVED_WINDOW_MS);
const SERVED = { fromMs: FROM, toMs: TO, nodes: NODES, root: 'ab'.repeat(32) };
// a federation that holds, at each outpoint, the contract whose id is the hash of its fields
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const fedWith = (held) => ({ status: async (o) => { const c = held.get(`${toHex(o.txid)}:${o.outIdx}`); return c ? { stored: { contractId: c } } : null; }, contractId: async (f) => cid(f) });

function bought(txid = b32(0x7a)) {
  const { outputs } = purchaseOutputs({ priceSat: 500n, servedKeys: NODES.map((n) => n.key), networkSet: NET, gameSet: NET });
  const p = { gameDevPubkey: MANIFEST.gameDevPubkey, gameName: 'nextblock', itemId: 'large-truck', priceSat: 500n, playerPubkey: BUYER, federationId: b32(0xfe),
    txid, servedFromMs: FROM, servedToMs: TO, servedRoot: b32(0xab), outputs: outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })), boughtAtMs: TO + 60000n };
  return { ...p, signature: schnorr.sign(purchaseId(p), SECRET) };
}
const heldFor = (p) => new Map(p.outputs.map((o) => [`${toHex(p.txid)}:${o.outIdx}`, cid({ paymentImage: { kind: 'hash', bytes: p.playerPubkey }, amountMsat: o.msat, claimPk: o.pk, refundPk: o.pk, expiration: 0 })]));

test('a purchase whose outputs the federation holds is kept once, and is the buyer\'s ownership', async () => {
  const db = openStore(':memory:');
  const p = bought();
  const args = { p, manifest: MANIFEST, networkSet: NET, gameSet: NET, served: SERVED, port: fedWith(heldFor(p)), db, verify };
  const a = await keepItemPurchase(args);
  assert.deepEqual([a.ok, a.kept, a.id], [true, 'new', toHex(purchaseId(p))]);
  assert.equal((await keepItemPurchase(args)).kept, 'held', 'handed again: the same purchase');
  const owned = itemsOwned(db, { player: toHex(BUYER) });
  assert.deepEqual(owned.map((o) => [o.gameName, o.itemId, o.txid]), [['nextblock', 'large-truck', toHex(p.txid)]]);
  assert.deepEqual(itemsOwned(db, { player: toHex(BUYER), gameName: 'other' }), []);
  assert.deepEqual(itemsOwned(db, { player: 'cd'.repeat(32) }), [], 'not transferable: nobody else owns it');
});

test('refused by name: outputs the federation does not hold, or holds otherwise; a payment counted twice; a record that does not stand', async () => {
  const db = openStore(':memory:');
  const p = bought();
  const base = { manifest: MANIFEST, networkSet: NET, gameSet: NET, served: SERVED, db, verify };
  const none = await keepItemPurchase({ ...base, p, port: fedWith(new Map()) });
  assert.deepEqual([none.ok, none.status], [false, 409]); assert.match(none.why, /holds nothing at/);
  const wrong = heldFor(p); wrong.set(`${toHex(p.txid)}:0`, 'ff'.repeat(32));
  const bad = await keepItemPurchase({ ...base, p, port: fedWith(wrong) });
  assert.deepEqual([bad.ok, bad.status], [false, 422]); assert.match(bad.why, /is not \d+ msat to key/);
  assert.equal((await keepItemPurchase({ ...base, p, port: fedWith(heldFor(p)) })).ok, true);
  // the same transaction under another record (signed again with another bought-at time)
  const again = { ...p, boughtAtMs: p.boughtAtMs + 1n }; again.signature = schnorr.sign(purchaseId(again), SECRET);
  const twice = await keepItemPurchase({ ...base, p: again, port: fedWith(heldFor(p)) });
  assert.deepEqual([twice.ok, twice.status], [false, 409]); assert.match(twice.why, /one payment is one purchase/);
  const unsigned = await keepItemPurchase({ ...base, p: { ...bought(b32(0x7b)), signature: new Uint8Array(64) }, port: fedWith(new Map()) });
  assert.deepEqual([unsigned.ok, unsigned.status], [false, 422]); assert.match(unsigned.why, /signature does not verify/);
  const noFed = await keepItemPurchase({ ...base, p: bought(b32(0x7c)), port: null });
  assert.deepEqual([noFed.ok, noFed.status], [false, 503]);
});

// THE BUYER'S DEVELOPERS' SHARE (2026-10-16: "fully optional ... Node fees are never optional"): a 0 % purchase pays
// the seven nodes alone - 250 sat - and a seat keeps it as the buyer's, the record handed as the page sends it (decoded from its bytes)
test('a purchase at 0 % - the nodes alone, 250 sat - is kept as the buyer\'s, read back from its bytes as the door reads it', async () => {
  const { decodePurchase, encodePurchase } = await import('../../arena-protocol/src/purchase.js');
  const db = openStore(':memory:');
  const { outputs } = purchaseOutputs({ priceSat: 500n, servedKeys: NODES.map((n) => n.key), networkSet: NET, gameSet: NET, devsPct: 0 });
  assert.equal(outputs.length, 7);
  assert.equal(outputs.reduce((t, o) => t + o.msat, 0n), 249998n, '7 x 35714 msat');
  const rec = { gameDevPubkey: MANIFEST.gameDevPubkey, gameName: 'nextblock', itemId: 'large-truck', priceSat: 500n, devsPct: 0, playerPubkey: BUYER, federationId: b32(0xfe),
    txid: b32(0x7d), servedFromMs: FROM, servedToMs: TO, servedRoot: b32(0xab), outputs: outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })), boughtAtMs: TO + 60000n };
  const signature = schnorr.sign(purchaseId(rec), SECRET);
  const p = { ...decodePurchase(encodePurchase(rec)), signature };
  const a = await keepItemPurchase({ p, manifest: MANIFEST, networkSet: NET, gameSet: NET, served: SERVED, port: fedWith(heldFor(p)), db, verify });
  assert.deepEqual([a.ok, a.kept], [true, 'new'], a.why);
  assert.deepEqual(itemsOwned(db, { player: toHex(BUYER) }).map((o) => o.itemId), ['large-truck']);
});

test('every output of a purchase is a donation row naming its game and item, grouped later by both (kanban #578)', async () => {
  const { donationRowsOf, itemOfRow, itemLabel } = await import('../src/item-purchase-seat.js');
  const pk = (n) => new Uint8Array(33).fill(n);
  const p = { txid: new Uint8Array(32).fill(7), federationId: new Uint8Array(32).fill(3), playerPubkey: new Uint8Array(32).fill(9), gameName: 'Tick Tock, Next Block', itemId: 'turbo',
    outputs: [{ outIdx: 0, pk: pk(2), msat: 4000n }, { outIdx: 1, pk: pk(4), msat: 6000n }] };
  const rows = donationRowsOf(p, 'ab'.repeat(32), (i) => `c${i}`);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.item, r.contractId, r.amountMsat, r.roundId.every((x) => x === 0)]), [['Tick Tock, Next Block · turbo', 'c0', 4000n, true], ['Tick Tock, Next Block · turbo', 'c1', 6000n, true]]);
  assert.deepEqual(itemOfRow(itemLabel('Tick Tock, Next Block', 'turbo')), { game: 'Tick Tock, Next Block', item: 'turbo' });
  assert.equal(itemOfRow('no separator'), null);
});

// EVERY ITEM BOUGHT, FOR THE EXPLORER (kanban #683, 2026-10-26: "I don't see item purchases in the explorer"): what GET /payments lists
test('the explorer\'s list: purchases kept after a time, oldest first, at most a limit, each with its item, price, federation and outputs', async () => {
  const db = openStore(':memory:');
  assert.deepEqual(purchasesSince(db, { since: 0 }), [], 'none kept: the table made, nothing listed');
  const p = bought(), q = bought(b32(0x7b));
  const base = { manifest: MANIFEST, networkSet: NET, gameSet: NET, served: SERVED, db, verify };
  assert.equal((await keepItemPurchase({ ...base, p, port: fedWith(heldFor(p)), nowMs: 1000 })).ok, true);
  assert.equal((await keepItemPurchase({ ...base, p: q, port: fedWith(heldFor(q)), nowMs: 2000 })).ok, true);
  const all = purchasesSince(db, { since: 0 });
  const total = String(p.outputs.reduce((t, o) => t + o.msat, 0n));
  assert.equal(total, '500000', 'the outputs pay the price');
  assert.deepEqual(all.map((x) => [x.id, x.kind, x.item, x.gameName, x.itemId, x.priceSat, x.totalMsat, x.txid, x.keptMs]),
    [[toHex(purchaseId(p)), 'item', 'nextblock · large-truck', 'nextblock', 'large-truck', '500', total, '7a'.repeat(32), 1000],
      [toHex(purchaseId(q)), 'item', 'nextblock · large-truck', 'nextblock', 'large-truck', '500', total, '7b'.repeat(32), 2000]]);
  assert.deepEqual([all[0].player, all[0].federation, all[0].outputs.length, all[0].atMs], [toHex(BUYER), 'fe'.repeat(32), p.outputs.length, Number(p.boughtAtMs)]);
  assert.deepEqual(purchasesSince(db, { since: 1000 }).map((x) => x.keptMs), [2000], 'after the time, not at it');
  assert.deepEqual(purchasesSince(db, { since: 0, limit: 1 }).map((x) => x.keptMs), [1000]);
});

// A RECORD OF LAYOUT 38 AT THE DOOR (kanban #7598): purchaseServed merges, keepItemPurchase keeps, as server.js calls them
const templates = new Map([TEMPLATE, SHORT].map((t) => [toHex(seriesId(t)), t]));
const template = (id) => templates.get(id) || null;
const bondedKeys = new Set(census.entries.map((e) => toHex(e.pubkey)));
const V4 = { ...MANIFEST_V3, version: 4, requiredProtocolVersion: RESERVES_VERSION, signature: new Uint8Array(64) };
const RESERVE = Uint8Array.from([0x02, ...new Uint8Array(32).fill(0xc3)]);
const genuine = (i) => roundTrip(seriesRound(TEMPLATE, i));
const drawnKeys = (c) => [...seat().roster.servedDraw(roundId(c), encodeRoundContract(c)).keys];
const finalBy = (rid, key) => {
  const n = [...SEAT_NODES, LIAR].find((x) => toHex(keyFor(x)) === key);
  return signFinalSig({ roundId: rid, entryId: b32(1), runId: b32(2), signerPubkey: keyFor(n), signedAtMs: TO - 1000n }, (m) => schnorr.sign(m, b32(n)));
};
// a round as GET /served hands it, signed by `signers` of its committee `keys`
const answerRow = (c, { keys = drawnKeys(c), signers = keys } = {}) => ({ roundId: roundId(c), committee: keys.map((k) => new Uint8Array(Buffer.from(k, 'hex'))),
  finals: signers.map((k) => finalBy(roundId(c), k)), contract: encodeRoundContract(c) });
const record = (extra) => ({ priceSat: 500n, federationId: b32(0xfe), playerPubkey: BUYER, servedFromMs: FROM, servedToMs: TO, boughtAtMs: TO + 60000n, ...extra });
const merge = (s, p, held, ownContract) => purchaseServed({ p, held, ownHeld: true, ownContract, ownPublished: (rows) => rows, servedDraw: (rid, c, o) => s.roster.servedDraw(rid, c, o), template,
  fetchTemplate: async () => null, bonded: () => bondedKeys, recentKeySets: () => [], network: 'regtest', height: HEIGHT, fromMs: FROM, toMs: TO, verify });
// the page's way: a reader with no record of its own, the same answers
const readerRoot = (s, answers) => servedNodes({ rounds: mergeServedRounds(answers, { own: false, bonded: bondedKeys, strict: true,
  drawn: (rid, c) => s.roster.servedDraw(rid, c, { template }) }).rounds, fromMs: FROM, toMs: TO, verify });

test('a record of layout 38 is kept with the root a reader of the posted rounds gets (kanban #7598)', async () => {
  const good = [500, 501, 502].map((i) => answerRow(genuine(i)));
  const altered = roundTrip({ ...REAL, gameVerifySlots: 2, settlementSlots: 2 });
  const pastShort = roundTrip({ ...seriesRound(SHORT, 99), roundIndex: 500 });
  const held = [[], good, [answerRow(altered), answerRow(pastShort)]];
  const want = readerRoot(seat(), [good]);
  assert.equal(want.rounds, 3, 'fixture: three genuine rounds are credited');
  const built = purchaseOutputsReserves({ priceSat: 500n, servedKeys: want.nodes.map((n) => n.key), networkSet: NET, gameSet: NET, devsPct: 40, reserveKey: RESERVE });
  const rec = record({ gameDevPubkey: MANIFEST_V3.gameDevPubkey, gameName: 'nextblock', itemId: 'large-truck', devsPct: 40, gameId: gameIdOf(V4), reserveKey: RESERVE, drawn: true, series: true,
    txid: b32(0x7e), servedRoot: new Uint8Array(Buffer.from(want.root, 'hex')), outputs: built.outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })) });
  const p = { ...decodePurchase(encodePurchase(rec)), signature: schnorr.sign(purchaseId(rec), SECRET) };
  assert.equal(p.series, true);
  const merged = await merge(seat(), p, held);
  assert.equal(merged.root, want.root, 'the root is the one of the posted rounds');
  const a = await keepItemPurchase({ p, manifest: V4, networkSet: NET, gameSet: NET, served: merged, port: fedWith(heldFor(p)), db: openStore(':memory:'), verify, reserveKey: RESERVE });
  assert.deepEqual([a.ok, a.kept], [true, 'new'], a.why);
  const old = await merge(seat(), { ...p, series: false }, held);
  assert.equal(old.root, servedNodes({ rounds: mergeServedRounds(held, { bonded: bondedKeys, drawn: (rid, c) => seat().roster.servedDraw(rid, c) }).rounds, fromMs: FROM, toMs: TO, verify }).root, '37 as before');
});

test('a round this seat sat on, fewer FINALs than its threshold: its root of layout 38 is the reader\'s (kanban #7598)', async () => {
  const c = genuine(503), keys = drawnKeys(c), threshold = seat().roster.servedDraw(roundId(c), encodeRoundContract(c)).threshold;
  assert.ok(threshold > 2, 'fixture: two FINALs are fewer than the threshold');
  const row = answerRow(c, { keys, signers: keys.slice(0, 2) });
  const good = answerRow(genuine(500));
  const holding = seat(); holding.open(c);
  const own = [{ roundId: row.roundId, finals: row.finals, committee: row.committee }];   // server.js: round.finalSigsBetween + signerNodes, no contract
  const want = readerRoot(seat(), [[row], [good]]);
  assert.equal(want.rounds, 1, 'the reader does not credit the round short of its threshold');
  const p = { series: true, drawn: true, servedRoot: new Uint8Array(Buffer.from(want.root, 'hex')) };
  const ownContract = (rid) => (toHex(rid) === toHex(row.roundId) ? row.contract : null);   // the door: the contract of the round it holds
  const got = await merge(holding, p, [own, [good]], ownContract);
  assert.deepEqual([got.rounds, got.root], [want.rounds, want.root]);
  // no other answer names the series: the seat still asks for its template and keeps the threshold
  const alone = await merge(holding, p, [own], ownContract), none = readerRoot(seat(), [[row]]);
  assert.deepEqual([alone.rounds, alone.root], [0, none.root]);
  assert.equal((await merge(holding, { ...p, series: false }, [own, [good]], ownContract)).rounds, 2, 'layout 37 as before');
});

// THE SEAT'S OWN COPY UNDER LAYOUT 38 IS COUNTED AS A READER OF ITS ANSWER COUNTS IT (kanban #7598)
const ownOnly = (row) => [{ roundId: row.roundId, finals: row.finals, committee: row.committee }];   // server.js: no contract
const contractOf = (row) => (rid) => (toHex(rid) === toHex(row.roundId) ? row.contract : null);
const mute = { roster: { servedDraw: () => null } };   // the draw gives this seat no answer now
const as38 = (root) => ({ series: true, drawn: true, servedRoot: new Uint8Array(Buffer.from(root, 'hex')) });

test('an own round whose committee names a node outside the draw is not counted, as at a reader (kanban #7598)', async () => {
  const c = genuine(503), keys = drawnKeys(c), out = [...bondedKeys].find((k) => !keys.includes(k));
  const row = answerRow(c, { keys: [...keys.slice(0, -1), out] });
  const holding = seat(); holding.open(c);
  const want = readerRoot(seat(), [[row]]);
  assert.equal(want.rounds, 0, 'fixture: the reader refuses that committee');
  const got = await merge(holding, as38(want.root), [ownOnly(row)], contractOf(row));
  assert.deepEqual([got.rounds, got.root], [want.rounds, want.root]);
});

test('an own round without a draw answer counts only with the threshold of its own contract, and not without that contract (kanban #7598)', async () => {
  const c = genuine(503), keys = drawnKeys(c), { threshold } = seat().roster.servedDraw(roundId(c), encodeRoundContract(c));
  for (const [signers, rounds] of [[2, 0], [threshold - 1, 0], [threshold, 1], [keys.length, 1]]) {
    const row = answerRow(c, { keys, signers: keys.slice(0, signers) }), want = readerRoot(seat(), [[row]]);
    assert.equal(want.rounds, rounds, `fixture: a reader with its draw, ${signers} FINALs`);
    const got = await merge(mute, as38(want.root), [ownOnly(row)], contractOf(row));
    assert.deepEqual([got.rounds, got.root], [want.rounds, want.root], `${signers} FINALs`);
  }
  const row = answerRow(c);
  assert.equal((await merge(mute, as38('11'.repeat(32)), [ownOnly(row)], () => null)).rounds, 0, 'no contract readable');
});

// NOT STRICT IS AS BEFORE (kanban #7598): 1500 random sets of answers of the layouts before 38; the digest is what the code before this change gave
const NOT_STRICT_DIGEST = '4ed26a707b1f30649ae3a66f4c5269c1485afe97f784f9530b7a82f7c27b2736';
test('layouts before 38 are merged as before: root, rounds, nodes and refusals of 1500 random sets of answers (kanban #7598)', async () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const all = [...bondedKeys], rounds = [500, 501, 502, 503, 504].map(genuine), drawn = rounds.map(drawnKeys), made = new Map(), sum = createHash('sha256');
  const fin = (i, k, at) => { const q = `${i} ${k} ${at}`; if (!made.has(q)) made.set(q, signFinalSig({ roundId: roundId(rounds[i]), entryId: b32(1), runId: b32(2),
    signerPubkey: new Uint8Array(Buffer.from(k, 'hex')), signedAtMs: at }, (m) => schnorr.sign(m, b32([...SEAT_NODES, LIAR].find((x) => toHex(keyFor(x)) === k))))); return made.get(q); };
  let credited = 0;
  for (let n = 0; n < 1500; n++) {
    const held = Array.from({ length: 1 + rnd(4) }, () => Array.from({ length: rnd(5) }, () => {
      const i = rnd(5), pool = rnd(4) ? drawn[i] : all, keys = pool.slice(0, 2 + rnd(pool.length - 1)).slice(0, 9);
      return { roundId: roundId(rounds[i]), committee: keys.map((k) => new Uint8Array(Buffer.from(k, 'hex'))),
        finals: keys.slice(0, rnd(keys.length + 1)).map((k) => fin(i, k, rnd(8) ? TO - 1000n : FROM - 1000n)), contract: rnd(6) ? encodeRoundContract(rounds[i]) : null };
    }));
    if (held.length > 2 && !rnd(5)) held[1] = undefined;
    const sets = [bondedKeys, new Set(all.slice(0, 9)), new Set(all.slice(2))], bonded = sets[rnd(3)], recent = sets.filter(() => rnd(2));
    const pubOk = rnd(3), ownPublished = (r) => r.filter((x) => pubOk || x.roundId[0] & 1), isDrawn = !!rnd(2), threshold = 2 + rnd(4);
    const servedDraw = (rid, c) => (c ? { keys: new Set(drawn[rounds.findIndex((x) => toHex(roundId(x)) === toHex(rid))]), threshold } : null);
    const roots = [bonded, ...recent].flatMap((b) => [servedDraw, null].map((d) => servedNodes({ rounds: mergeServedRounds(held.filter(Boolean), { bonded: b, drawn: d }).rounds,
      fromMs: FROM, toMs: TO, verify: () => true }).root));
    const root = rnd(6) ? roots[rnd(roots.length)] : '11'.repeat(32);
    const got = await purchaseServed({ p: { ...(isDrawn ? { drawn: true } : {}), servedRoot: new Uint8Array(Buffer.from(root, 'hex')) }, held, ownHeld: true, ownPublished, servedDraw,
      bonded: () => bonded, recentKeySets: () => recent, network: 'regtest', height: 5, fromMs: FROM, toMs: TO, verify: () => true });
    sum.update(JSON.stringify([got.root, got.rounds, got.nodes, got.refused], (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v)));
    credited += got.rounds;
  }
  assert.ok(credited > 500, `fixture: rounds are credited (${credited})`);
  assert.equal(sum.digest('hex'), NOT_STRICT_DIGEST);
});

test('kanban #7598: a real round with its seats written in counts at both', async () => {
  const c = genuine(503), keys = drawnKeys(c), row = answerRow(c, { keys: keys.slice(0, 7) });
  row.contract = encodeRoundContract({ ...c, nodes: row.committee });
  const holding = seat(); holding.open(c);
  const want = readerRoot(seat(), [[row]]), got = await merge(holding, as38(want.root), [ownOnly(row)], contractOf(row));
  assert.deepEqual([want.rounds, got.rounds, got.root === want.root], [1, 1, true]);
});
test('kanban #7598: an own round its series does NOT derive, template at hand, is not counted, as at a reader', async () => {
  const alt = roundTrip({ ...genuine(503), gameVerifySlots: 2, settlementSlots: 2 }), keys = drawnKeys(genuine(503));
  const row = { ...answerRow(genuine(503), { keys, signers: keys.slice(0, 2) }), contract: encodeRoundContract(alt) };
  const holding = seat(); holding.open(alt);
  const want = readerRoot(seat(), [[row]]), got = await merge(holding, as38(want.root), [ownOnly(row)], contractOf(row));
  assert.deepEqual([got.rounds, got.root], [want.rounds, want.root]);
});
