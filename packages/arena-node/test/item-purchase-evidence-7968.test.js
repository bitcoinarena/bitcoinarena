// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7968: a node that shows the page other rounds than the seats made them refuse a paid item. A seat judges what the buyer brings
// with its own rounds and asks no seat; before he pays, POST /item-purchase/check answers the same and signs its yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { donationContractFields } from '../src/stake-lock-signer-node.js';
import { testDevKey } from './plugins/sign.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { NEXTBLOCK, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { ITEMS_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_KEYS_REGTEST as KEYS } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId, vestedShares } from '../../arena-protocol/src/donation.js';
import { encodePurchase, purchaseId, purchaseImage, purchaseOutputs } from '../../arena-protocol/src/purchase.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { toHex } from '../../arena-protocol/src/hash.js';

import { serve } from '../src/server.js';
import { opts } from './window-fixture.js';
import * as served from '../src/purchase-served.js';
import { purchaseCheckDigest } from '../../arena-protocol/src/purchase.js';
import { mergeServedRounds, servedNodes } from '../../arena-protocol/src/served-nodes.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { keyFor } from './curve.js';
import { NODES, roundTrip, census, TEMPLATE, seat } from './series-draw-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const DEV = testDevKey('items dev 4020');
const { signature: _s, ...BODY } = NEXTBLOCK.manifest;
const MANIFEST = signManifest({ ...BODY, gameDevPubkey: DEV.pubkey, items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }],
  requiredProtocolVersion: ITEMS_VERSION }, DEV);
const GAME = { ...NEXTBLOCK, manifest: MANIFEST, gameId: gameIdOf(MANIFEST) };
const CENSUS_HEIGHT = 900000;
const SECRETS = [b32(0x41), b32(0x42), b32(0x43)];
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const BUYER = b32(0x77);
const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3, gameId: GAME.gameId, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(KEYS.recipients), censusHeight: CENSUS_HEIGHT, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: ITEMS_VERSION, nodes: SEATS,
};
// the federation: it holds exactly the outputs it is handed
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const fedHolding = (held) => ({ status: async (o) => { const c = held.get(`${toHex(o.txid)}:${o.outIdx}`); return c ? { stored: { contractId: c } } : null; }, contractId: async (f) => cid(f) });

// ANOTHER SEAT OF THE NETWORK: answers GET /served with nothing it holds, takes a handed-on purchase, and counts every request
async function otherSeat() {
  const seen = [];
  const srv = createServer((req, res) => {
    seen.push(`${req.method} ${new URL(req.url, 'http://x').pathname}`);
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET' && req.url.startsWith('/served')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ held: [] })); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"kept":"new"}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => new Promise((r) => srv.close(r)) };
}

// THE ROUNDS: a drawn round of a series, as series-draw-fixture's seat draws it
const TO = 1792090683000n, FROM = TO - 86400000n;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const bonded = new Set(census.entries.map((e) => toHex(e.pubkey)));
const fin = (rid, key, at = TO - 1000n) => signFinalSig({ roundId: rid, entryId: b32(1), runId: b32(2), signerPubkey: fromHex(key), signedAtMs: at }, (m) => schnorr.sign(m, b32(NODES.find((x) => toHex(keyFor(x)) === key))));
const genuine = (i) => roundTrip(seriesRound(TEMPLATE, i));
const template = (id) => (id === toHex(seriesId(TEMPLATE)) ? TEMPLATE : null);
const draw = (c) => { const d = seat().roster.servedDraw(roundId(c), encodeRoundContract(c)); return { keys: [...d.keys], threshold: d.threshold }; };
const row = (c, keys, signers, at) => ({ roundId: roundId(c), committee: keys.map(fromHex), finals: signers.map((k) => fin(roundId(c), k, at)), contract: encodeRoundContract(c) });
const whole = (i, at) => { const c = genuine(i), d = draw(c); return row(c, d.keys, d.keys, at); };
const listed = (n) => Array.from({ length: n }, (_, i) => whole(503 + i));
const rootOfRows = (rows) => { const s = seat(); return servedNodes({ rounds: mergeServedRounds([rows], { own: false, bonded, strict: true, drawn: (r, c) => s.roster.servedDraw(r, c, { template }) }).rounds, fromMs: FROM, toMs: TO, verify }).root; };
const judge = (own, rows, root, { now = bonded, recent = [] } = {}) => {
  const s = seat();
  return served.purchaseOnEvidence({ p: { drawn: true, series: true, servedFromMs: FROM, servedToMs: TO, servedRoot: fromHex(root) }, own, rows, answers: 3, ownPublished: (x) => x,
    ownContract: (rid) => own.find((r) => toHex(r.roundId) === toHex(rid))?.contract || null, servedDraw: (r, c, o) => s.roster.servedDraw(r, c, o), template,
    bonded: () => now, recentKeySets: () => recent, fromMs: FROM, toMs: TO, verify });
};

test('G a FINAL only the buyer was shown: the seat reads his root', async () => {
  const c = genuine(503), d = draw(c), rest = d.keys.slice(1);
  const want = rootOfRows([row(c, d.keys, d.keys)]);
  assert.notEqual(want, rootOfRows([row(c, d.keys, rest)]), 'the FINAL makes a difference');
  const got = await judge([row(c, d.keys, rest)], [row(c, d.keys, d.keys)], want);
  assert.equal(got.ok, true, got.why);
});
test('G2 the list is judged by this seat\'s own rounds and by what was brought; no seat is asked', async () => {
  const c = genuine(503), d = draw(c), rest = d.keys.slice(1);
  const got = await judge([row(c, d.keys, rest)], [row(c, d.keys, rest)], rootOfRows([row(c, d.keys, rest)]));
  assert.equal(got.ok, true, got.why);
});
test('controls: a round of the seat that was not brought, one made up, one under its threshold', async () => {
  const a = genuine(503), b = genuine(504), da = draw(a), db = draw(b);
  const full = [row(a, da.keys, da.keys)], want = rootOfRows(full);
  const missing = await judge([row(b, db.keys, db.keys), ...full], full, want);
  assert.equal(missing.ok, false);
  assert.match(missing.why, new RegExp(toHex(roundId(b))), 'the round is named');
  // a root that counts a round of a committee the draw does not give, or of one FINAL under the threshold, is not read
  const counted = rootOfRows([...full, row(b, db.keys, db.keys)]);
  assert.notEqual(counted, want);
  const made = { ...row(b, db.keys, db.keys), committee: [b32(0x33)] };
  for (const [what, extra] of [['made-up', made], ['under threshold', row(b, db.keys, db.keys.slice(0, 1))]]) assert.equal((await judge([], [...full, extra], counted)).ok, false, what);
});
// ruling 23402: a node judges by its own rounds plus what is proven
test('a node with 1 of 12 rounds says yes to the honest list', async () => {
  const rows = listed(12), got = await judge([rows[0]], rows, rootOfRows(rows));
  assert.equal(got.ok, true, got.why);
});
test('a node with no round of its own says yes to an honest list', async () => {
  const rows = listed(3), got = await judge([], rows, rootOfRows(rows));
  assert.equal(got.ok, true, got.why);
});
test('a node that holds a round of the window which was not brought says no and names it (kanban #7968)', async () => {
  const a = genuine(503), b = genuine(504), da = draw(a), db = draw(b);
  const all = [row(a, da.keys, da.keys), row(b, db.keys, db.keys)];
  const cut = da.keys.slice(0, da.threshold), few = [row(a, cut, cut)];
  assert.notEqual(rootOfRows(all), rootOfRows(few));
  const sat = await judge([all[1]], few, rootOfRows(few));
  assert.equal(sat.ok, false, 'a held round that was not brought');
  assert.match(sat.why, new RegExp(toHex(roundId(b))));
});
test('an own FINAL of a listed round left out of the rows and out of the root of the buyer: no', async () => {
  const c = genuine(503), d = draw(c), cut = [row(c, d.keys, d.keys.slice(1))];
  const got = await judge([row(c, d.keys, d.keys)], cut, rootOfRows(cut));
  assert.equal(got.ok, false, 'an own FINAL was cut and the node said yes');
});
test('a round with a committee key outside the census of the list is not asked for; any other held round is (kanban #7968)', async () => {
  const rows = listed(12), gone = toHex(rows[0].committee[0]), left = new Set([...bonded].filter((k) => k !== gone));
  const kept = rows.filter((r) => !r.committee.some((k) => toHex(k) === gone)), dropped = rows.filter((r) => !kept.includes(r));
  assert.ok(kept.length > 1 && dropped.length, `${kept.length} rounds without that node, ${dropped.length} with it`);
  const want = rootOfRows(kept);
  const got = await judge(dropped, kept, want, { now: left });
  assert.equal(got.ok, true, got.why);
  // the same list under the present census, and under a recent one
  const still = await judge(dropped, kept, want, { now: bonded });
  assert.equal(still.ok, false);
  const near = await judge(dropped, kept, want, { now: bonded, recent: [left] });
  assert.equal(near.ok, true, near.why);
  const other = await judge([kept[0], ...dropped], kept.slice(1), rootOfRows(kept.slice(1)), { now: left });
  assert.match(other.why, new RegExp(`was not brought: ${toHex(kept[0].roundId)}`));
});
test('a round finished after the window is not asked for', async () => {
  const rows = listed(1), got = await judge([...rows, whole(504, TO + 1000n)], rows, rootOfRows(rows));
  assert.equal(got.ok, true, got.why);
});
test('an own round with no FINAL that counts is not asked for, and never throws', async () => {
  const rows = listed(1), c = genuine(504), d = draw(c), r = row(c, d.keys, []);
  const outsider = toHex(keyFor(NODES.find((x) => !d.keys.includes(toHex(keyFor(x))))));
  for (const [what, f] of [['unreadable', new Uint8Array(3)], ['about another round', fin(roundId(genuine(505)), d.keys[0])], ['of a key outside the committee', fin(roundId(c), outsider)], ['before the window', fin(roundId(c), d.keys[0], FROM - 1n)], ['at its end', fin(roundId(c), d.keys[0], TO)]]) {
    const got = await judge([...rows, { ...r, finals: [f] }], rows, rootOfRows(rows));
    assert.equal(got.ok, true, `${what}: ${got.why}`);
  }
  const first = await judge([...rows, { ...r, finals: [fin(roundId(c), d.keys[0], FROM)] }], rows, rootOfRows(rows));
  assert.equal(first.ok, false, 'a FINAL at the start of the window counts');
});
test('junk rows change nothing', async () => {
  const rows = listed(2), want = rootOfRows(rows);
  const junk = [0xf1, 0xf2, 0xf3].map((n) => ({ roundId: b32(n), committee: [b32(0x33)], finals: [new Uint8Array(3)], contract: null }));
  const got = await judge([rows[0]], [...rows, ...junk], want);
  assert.equal(got.ok, true, got.why);
  assert.equal(got.root, want);
});
test('a no of the list is asked anew', async () => {
  const rows = listed(2);
  const missing = await judge(rows, [rows[0]], rootOfRows([rows[0]]));
  assert.equal(missing.ok, false);
  assert.equal(missing.again, true, 'a round not brought');
  const other = await judge([rows[0]], rows, '09'.repeat(32));
  assert.equal(other.ok, false);
  assert.equal(other.again, true, 'another root');
  const undrawn = await served.purchaseOnEvidence({ p: { drawn: false } });
  assert.equal(undrawn.ok, false);
  assert.equal(undrawn.again, undefined, 'a purchase not marked drawn stays a no');
});
test('rounds brought with no FINAL do not change a yes', async () => {
  const [a, b, c] = listed(3);
  const silent = [b, c].map((x) => ({ ...x, finals: [] }));
  const market = await judge([a], [a, ...silent], rootOfRows([a]));
  assert.equal(market.ok, true, market.why);
});
test('what is brought is bounded and names a round once', () => {
  const x = { roundId: '00'.repeat(32), committee: [], finals: [], contract: null };
  const heldOf = (r) => ({ roundId: fromHex(r.roundId), committee: [], finals: [], contract: null });
  assert.equal(served.readEvidence([x], heldOf).length, 1);
  assert.throws(() => served.readEvidence([x, x], heldOf), /twice/);
  assert.throws(() => served.readEvidence([{ ...x, finals: Array(10).fill('00') }], heldOf), /FINALs/);
  assert.throws(() => served.readEvidence({}, heldOf), /list/);
});

// F1: anyone may ask the check, unsigned - it must cost the seat little
const many = () => Array.from({ length: 300 }, (_, i) => { const c = genuine(503 + i), d = draw(c); return row(c, d.keys, d.keys); });
test('a wrong root is refused with no signature checked, a right one is checked in slices of at most 50', async () => {
  const rows = many(), s = seat();
  let checks = 0; const counted = (g, m, k) => { checks++; return verify(g, m, k); };
  const ask = (root, brought, checked, own = brought) => served.purchaseOnEvidence({ p: { drawn: true, series: true, servedFromMs: FROM, servedToMs: TO, servedRoot: fromHex(root) }, own, rows: brought, answers: 3, ownPublished: (x) => x,
    ownContract: (rid) => own.find((r) => toHex(r.roundId) === toHex(rid))?.contract || null, servedDraw: (r, c, o) => s.roster.servedDraw(r, c, o), template, bonded: () => bonded, recentKeySets: () => Array(6).fill(bonded), fromMs: FROM, toMs: TO, verify: checked });
  const sliced = async (root, brought, own) => { checks = 0; const at = [0]; const got = await served.signaturesSliced((v) => ask(root, brought, v, own), counted, { pause: async () => { at.push(checks); } }); at.push(checks); return { got, at }; };

  const wrong = await sliced('09'.repeat(32), rows);
  assert.equal(wrong.got.ok, false);
  assert.equal(checks, 0, 'a wrong root costs no signature check');

  const root = (await ask('09'.repeat(32), rows, verify)).root, right = await sliced(root, rows);   // as a judge that checks every signature reads them
  assert.equal(right.got.ok, true, right.got.why);
  assert.ok(checks >= 600, `the signatures were checked (${checks})`);
  assert.equal(right.at[1], 0, 'nothing is checked before the first pause');
  for (let i = 1; i < right.at.length; i++) assert.ok(right.at[i] - right.at[i - 1] <= 50, `${right.at[i] - right.at[i - 1]} checks between two pauses`);

  // a FINAL that does not verify: the answer is the one of a judge that checks every signature as it goes, not the one assumed
  const junk = { ...rows[0], finals: rows[0].finals.map((f) => { const x = f.slice(); x[x.length - 1] ^= 1; return x; }) };
  const forged = [junk, ...rows.slice(1, 4)], claimed = rootOfRows([rows[0], ...rows.slice(1, 4)]);
  const half = forged.slice(2);   // the seat's own: half of what is brought, not the junk one
  assert.equal((await ask(claimed, forged, verify, half)).ok, false);
  assert.equal((await sliced(claimed, forged, half)).got.ok, false, 'junk signatures got a yes');
});

test('one check at a time; who waited too long runs nothing', async () => {
  const turn = served.oneAtATime({ waitMs: 30 });
  let free; const first = turn(() => new Promise((res) => { free = res; }));
  let ran = false;
  assert.equal(await turn(async () => { ran = true; return 'second'; }), null);
  assert.equal(ran, false);
  free('first');
  assert.equal(await first, 'first');
  assert.equal(await turn(async () => 'third'), 'third');
});

test('an answer is remembered for 10 minutes, at most 64 of them', () => {
  let at = 0; const kept = served.checkMemory({ now: () => at });
  for (let i = 0; i < 65; i++) kept.set(`ask ${i}`, `answer ${i}`);
  assert.equal(kept.get('ask 0'), null, 'the oldest went');
  assert.equal(kept.get('ask 1'), 'answer 1');
  at = 10 * 60 * 1000 - 1; assert.equal(kept.get('ask 64'), 'answer 64');
  at += 1; assert.equal(kept.get('ask 64'), null);
});

test('the draws of a check spend their own budget', () => {
  const s = seat(), c = genuine(503);
  s.roster.servedDraw(roundId(c), encodeRoundContract(c), { template, check: true });
  assert.equal(s.roster.servedDerived.length, 0, 'the budget of GET /served and of a hand-in is untouched');
  assert.ok(s.roster.checkDerived.length > 0, 'the check paid for its derivation');
});

test('the check asks no seat, keeps nothing and signs its yes; a hand-in passes what was brought on to the other seats', async () => {
  const now = Date.now(), to = now - 60000, from = to - 86400000;
  const store = openStore(':memory:');
  new Round(store, () => now, { plugins: [GAME] }).open(contract);
  const bodies = [], seen = [];
  const srv = createServer((req, res) => {
    let b = ''; req.on('data', (x) => { b += x; });
    req.on('end', () => {
      seen.push(`${req.method} ${new URL(req.url, 'http://x').pathname}`);
      if (req.method === 'POST' && req.url === '/item-purchase') bodies.push(JSON.parse(b));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url.startsWith('/served') ? '{"held":[]}' : '{"kept":"new"}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const held = new Map();
  const d = await serve(store, { port: 0, ...opts, plugins: [GAME], donationSets: [KEYS], stakeLocks: fedHolding(held), peers: [`http://127.0.0.1:${srv.address().port}`] });
  try {
    const at0 = `http://127.0.0.1:${d.port}`;
    const empty = servedNodes({ rounds: [], fromMs: BigInt(from), toMs: BigInt(to), verify }).root;
    const q = { gameDevPubkey: toHex(DEV.pubkey), gameName: MANIFEST.gameName, itemId: 'large-truck', priceSat: '500', playerPubkey: toHex(schnorr.getPublicKey(BUYER)),
      servedFromMs: from, servedToMs: to, servedRoot: empty, drawn: true, series: true, served: [] };
    const check = async (body) => { const res = await fetch(`${at0}/item-purchase/check`, { method: 'POST', body: JSON.stringify(body) }); const t = await res.text(); return [res.status, res.status === 200 ? JSON.parse(t) : t]; };
    seen.length = 0;
    const [st, yes] = await check(q);
    assert.equal(st, 200, String(yes));
    assert.equal(yes.ok, true, yes.why);
    const digest = purchaseCheckDigest({ gameDevPubkey: DEV.pubkey, gameName: q.gameName, itemId: q.itemId, priceSat: 500n, playerPubkey: fromHex(q.playerPubkey), servedFromMs: from, servedToMs: to, servedRoot: fromHex(empty), series: true });
    assert.equal(schnorr.verify(fromHex(yes.signature), digest, fromHex(yes.node)), true, 'the yes is signed by the node key it names');
    // the same ask again is answered from memory: a signature made anew would differ
    assert.equal((await check(q))[1].signature, yes.signature);
    const [, no] = await check({ ...q, servedRoot: '11'.repeat(32) });
    assert.equal(no.ok, false);
    assert.equal(no.signature, undefined, 'a no is not signed');
    // F2: no yes for what the hand-in refuses, and the no names the reason
    for (const [what, x, why] of [['a version on the old terms', { gameId: toHex(GAME.gameId) }, /old terms/], ['a version not hosted', { gameId: '22'.repeat(32) }, /hosts no/], ['another price', { priceSat: '1' }, /costs 500 sat/], ['no such item', { itemId: 'nothing' }, /hosts no/]]) {
      const [, y] = await check({ ...q, ...x });
      assert.equal(y.ok, false, what);
      assert.equal(y.signature, undefined, what);
      assert.match(y.why, why, what);
    }
    // a check above 6 MiB is refused: what passes it must pass the hand-in too
    assert.equal((await check({ ...q, more: 'x'.repeat(6 * 1024 * 1024) }))[0], 413);
    for (const bad of [{ servedFromMs: from - 1 }, { servedFromMs: from - 3600000, servedToMs: to - 3600000 }, { served: 'x' }]) assert.equal((await check({ ...q, ...bad }))[0], 400, JSON.stringify(bad));
    await new Promise((ok) => setTimeout(ok, 100));
    assert.deepEqual(seen, [], 'the check asked no seat');
    assert.deepEqual((await (await fetch(`${at0}/items?player=${q.playerPubkey}`)).json()).items, [], 'the check kept nothing');

    // THE HAND-ON: a purchase handed in with what was brought goes on to the other seats with it
    const rid = b32(0x5a), at = now - 3600000;
    for (const k of SEATS) store.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, k);
    for (const k of SECRETS) {
      const bytes = signFinalSig({ roundId: rid, entryId: b32(1), runId: b32(0x77), signerPubkey: schnorr.getPublicKey(k), signedAtMs: BigInt(at) }, (m) => schnorr.sign(m, k));
      store.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, bytes.subarray(35, 67), b32(0x77), bytes.subarray(99, 131), bytes, at);
    }
    const list = await (await fetch(`${at0}/served?to=${to}&from=${from}`)).json();
    const p = { gameDevPubkey: DEV.pubkey, gameName: MANIFEST.gameName, itemId: 'large-truck', priceSat: 500n, playerPubkey: schnorr.getPublicKey(BUYER), federationId: TEST_FEDERATION_ID,
      txid: b32(0x7a), servedFromMs: BigInt(from), servedToMs: BigInt(to), servedRoot: fromHex(list.root), boughtAtMs: BigInt(now - 1000),
      outputs: purchaseOutputs({ priceSat: 500n, servedKeys: list.nodes.map((n) => n.key), networkSet: vestedShares(KEYS.recipients, CENSUS_HEIGHT), gameSet: GAME.donationSet }).outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })) };
    for (const o of p.outputs) held.set(`${toHex(p.txid)}:${o.outIdx}`, cid(donationContractFields({ recipientPk: o.pk, amountMsat: o.msat, image: purchaseImage(p) })));
    const res = await fetch(`${at0}/item-purchase`, { method: 'POST', body: JSON.stringify({ purchase: toHex(encodePurchase(p)), signature: toHex(schnorr.sign(purchaseId(p), BUYER)), served: [], nodes: 'x'.repeat(7 * 1024 * 1024) }) });
    const t = await res.text();
    assert.equal(res.status, 200, t);
    for (let i = 0; i < 50 && !bodies.length; i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(JSON.stringify(bodies[0]).length < 100000, `junk was handed on: ${JSON.stringify(bodies[0]).length} bytes`);
    assert.deepEqual(bodies[0]?.served, [], 'served goes along where no yes was used');
  } finally { await d.close(); await new Promise((r) => srv.close(r)); }
});

// kanban #7968: the hand-on with what was brought goes only to a seat that does not say it holds the purchase
test('handOnWhereMissing: a seat that lists the id gets nothing, one that lists nothing or answers 500 gets the body', async () => {
  const id = 'ab'.repeat(32), player = 'cd'.repeat(32), posts = [], asked = [];
  const start = async (name, status, items) => {
    const srv = createServer((req, res) => {
      let b = ''; req.on('data', (x) => { b += x; });
      req.on('end', () => {
        if (req.method === 'POST') posts.push([name, req.url, b]); else asked.push(req.url);
        res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ items }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
  };
  const seats = [await start('holds', 200, [{ id }]), await start('lacks', 200, []), await start('fails', 500, [{ id }])];
  try {
    let made = 0, waited = false;
    await served.handOnWhereMissing({ seats: ['http://127.0.0.1:1', ...seats.map((s) => s.url)], id, player, fetch, read: async (r) => r.json(),
      wait: async () => { assert.equal(asked.length, 0, 'asked before the wait was over'); waited = true; },
      body: async () => { made++; return JSON.stringify({ served: [] }); } });
    assert.equal(waited, true);
    assert.deepEqual(asked, Array(3).fill(`/items?player=${player}`));
    assert.deepEqual(posts.map(([name, url]) => `${name} ${url}`).sort(), ['fails /item-purchase', 'lacks /item-purchase']);
    assert.ok('served' in JSON.parse(posts[0][2]), 'the body carries served');
    assert.equal(made, 1, 'the body is made once');
    await served.handOnWhereMissing({ seats: [seats[1].url], id, player, fetch, read: async (r) => r.json(), wait: async () => {}, body: async () => { throw new Error('no body'); } });
  } finally { for (const s of seats) await s.close(); }
});

// kanban #7968: enough OTHER nodes' yeses of one census this node checked stand for a yes of its own
const nodeSecret = (i) => b32(0x90 + i);
const nodeKey = (i) => toHex(schnorr.getPublicKey(nodeSecret(i)));
const keysOf = (n) => new Set(Array.from({ length: n }, (_, i) => nodeKey(i)));
const ASKED = { gameDevPubkey: DEV.pubkey, gameName: MANIFEST.gameName, itemId: 'large-truck', priceSat: 500n, playerPubkey: schnorr.getPublicKey(BUYER), servedFromMs: FROM, servedToMs: TO,
  servedRoot: b32(0x0c), series: true };
const yesOf = (i, over = ASKED) => ({ node: nodeKey(i), signature: toHex(schnorr.sign(purchaseCheckDigest(over), nodeSecret(i))) });
const yeses = (n, over) => Array.from({ length: n }, (_, i) => yesOf(i, over));
const asked = (checked, { bonded = keysOf(7), recent = [], p = ASKED, count = null } = {}) => served.othersYes(p, checked,
  { bonded: () => bonded, recentKeySets: () => recent, verify: (g, m, k) => { if (count) count.n++; return verify(g, m, k); } });

test('yeses of others: 5 of 7 nodes are enough, 4 are not; one node twice, a false signature or a key outside the census does not count', () => {
  assert.equal(asked(yeses(5)), true);
  assert.equal(asked(yeses(4)), false);
  assert.equal(asked([...yeses(4), yesOf(0)]), false, 'one node twice');
  assert.equal(asked([...yeses(4), { ...yesOf(4), signature: yesOf(3).signature }]), false, 'a false signature');
  assert.equal(asked([...yeses(4), yesOf(20)]), false, 'a key outside the census');
  assert.equal(asked(yeses(5, { ...ASKED, priceSat: 1n })), false, 'a yes over another price');
  assert.equal(asked(yeses(5, { ...ASKED, servedRoot: b32(0x0d) })), false, 'a yes over another root');
  for (const none of [null, undefined, 'x', [null, {}, { node: 1 }]]) assert.equal(asked(none), false);
  assert.equal(asked(yeses(5), { bonded: null }), false, 'no census, no count');
});
test('yeses of others: 14 nodes need 10; one census alone, never a union; a recent one counts', () => {
  assert.equal(asked(yeses(9), { bonded: keysOf(14) }), false);
  assert.equal(asked(yeses(10), { bonded: keysOf(14) }), true);
  const low = keysOf(7), high = new Set(Array.from({ length: 7 }, (_, i) => nodeKey(7 + i)));
  const split = [0, 1, 2, 7, 8, 9].map((i) => yesOf(i));
  assert.equal(asked(split, { bonded: low, recent: [high] }), false, 'three of each are not five of one');
  assert.equal(asked(yeses(5), { bonded: null, recent: [high, low] }), true);
});
test('yeses of others: outsiders cost no signature check, a key is checked once, 64 rows are read', () => {
  const count = { n: 0 }, outsiders = Array.from({ length: 30 }, (_, i) => yesOf(20 + i));
  assert.equal(asked([...outsiders, ...yeses(4), yesOf(0), yesOf(0)], { count }), false);
  assert.equal(count.n, 0, 'too few rows of the census: nothing is checked');
  assert.equal(asked([...outsiders, ...yeses(5)], { count, recent: [keysOf(7)] }), true);
  assert.equal(count.n, 5);
  count.n = 0;
  assert.equal(asked([...yeses(4), { ...yesOf(4), signature: '00'.repeat(64) }], { count, recent: [keysOf(7), keysOf(6)] }), false);
  assert.equal(count.n, 5, 'the same key is not checked again for another census');
  const junk = Array.from({ length: 64 }, (_, i) => ({ node: toHex(b32(i)), signature: '00'.repeat(64) }));
  assert.equal(asked([...junk, ...yeses(5)]), false, 'rows past the first 64 are not read');
});
