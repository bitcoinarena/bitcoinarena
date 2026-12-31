// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SILENCE NEVER LOWERS THE VOTES NEEDED (kanban #7613, the other side of #3574). The live seats share one host and differ by path, so they are
// told apart by the key each proves at GET /identity. Where those proofs could not be read (a timeout, a 502 of the proxy, a restart), all of
// them became their host's ONE seat, and the threshold was capped by the seats counted: five needed of seven became "1 of 1". One seat that
// answered /lock-settlement while the others hung then decided alone what the round paid - a settlement that left the winner out was final,
// the stake came back by the forfeit in the same look, and the page closed the record: "no payout", never collected.
// Now an address whose proof could not be read may still be a seat of its own and is counted when the threshold is capped. An address that
// answered and proved nothing is no seat: #3574 stands (its own test, audit-client-a7-1-1, and the last ones here).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { fetchFees } from '../src/fee-proposal-page.js';
import { handToSeats } from '../src/item-buy.js';
import { seatsOf, seatsPossible, proofsAhead, identityProofDigest, forgetProofs, forgetAdverts } from '../src/seat-identity.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { identityBoundDigest, identityHostKey } from '../../arena-protocol/src/identity-proof.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { FEES_TODAY } from '../../arena-protocol/src/fee-proposal.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SEATS = 7;
const secrets = Array.from({ length: SEATS }, (_, i) => b32(0x41 + i));
const nodeKeys = secrets.map((s) => schnorr.getPublicKey(s));
const keys = nodeKeys.map(toHex);
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const urls = secrets.map((_, i) => `https://seats.example/guardian-${i + 1}`);
const at = (url) => urls.findIndex((u) => url.startsWith(`${u}/`));

const now = BigInt(Date.now());
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: nodeKeys,
};
const rid = roundId(round);
const seed = b32(0x51);
const player = playerFor({ ...round, id: rid }, { seed, curve: pageCurve });
const mine = toHex(refundKeyOf(player.pubkey));
const CLAIM_SECRET = b32(0x77);
const CLAIM_PK = Uint8Array.from([0x02, ...schnorr.getPublicKey(CLAIM_SECRET)]);
const STORED = 'c0'.repeat(32);
const lock = { paymentImage: { kind: 'point', bytes: Uint8Array.from([0x03, ...b32(0x5e)]) }, amountMsat: 980000n, claimPk: CLAIM_PK, refundPk: refundKeyOf(player.pubkey), expiration: 464 };
const forfeit = toHex(schnorr.sign(fromHex(STORED), CLAIM_SECRET));

const timedOut = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
const boundProof = (i, nonce, host, secret) => { const at = identityHostKey(host);
  return Response.json({ node: keys[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])), at, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, at), secret)) }); };
const PROOFS = {
  signs: (i, nonce) => Response.json({ node: keys[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])) }),
  hangs: timedOut,
  refused: () => { throw new TypeError('fetch failed'); },
  502: () => new Response('<html>Bad Gateway</html>', { status: 502 }),
  429: () => new Response('slow down', { status: 429 }),
  'a page instead of an answer': () => new Response('<html>back soon</html>', { status: 200 }),
  'no such door': () => new Response('no', { status: 404 }),
  'a bad signature': (i) => Response.json({ node: keys[i], sig: '00'.repeat(64) }),
  'no key named': () => Response.json({}),
  'a proof for another host': (i, nonce) => boundProof(i, nonce, 'elsewhere.example', secrets[i]),
  'a bound proof signed by another key': (i, nonce) => boundProof(i, nonce, 'seats.example', b32(0x66)),
};
const SILENT = ['hangs', 'refused', '502', '429', 'a page instead of an answer'];
const LIE = { state: 'ACCEPTED', txid: 'ab'.repeat(32), moved: { payouts: [] } };
const TRUTH = { state: 'ACCEPTED', txid: 'ef'.repeat(32), moved: { payouts: [{ kind: 'qualifier', pk: mine, msat: '978000' }] } };
/** Seven seats of one host: `proof(i)` names how seat i answers /identity, `settled(i)` what it says of the settlement (null: it hangs). */
const live = ({ proof, settled }) => async (url) => {
  const i = at(url);
  if (url.includes('/identity')) return PROOFS[proof(i)](i, fromHex(new URL(url).searchParams.get('nonce')));
  if (url.includes('/lock-settlement')) { const s = settled(i); return s ? Response.json(s) : timedOut(); }
  if (url.includes('/stake-lock')) return Response.json([{ entryId: 'ee'.repeat(32), outpoint: `${'cd'.repeat(32)}:0`, fields: lockFieldsToJson(lock), contractId: STORED }]);
  if (url.includes('/forfeit')) return Response.json({ signature: forfeit, contractId: STORED, claimPk: toHex(CLAIM_PK) });
  return new Response('no', { status: 404 });
};
const client = {
  async lockStatus() { return JSON.stringify({ block_count: 364, stored: { contract_id: STORED, blocks_left: 100 } }); },
  async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; },
};
const settle = (fetcher, more = {}) => PL.settlementOf({ roundId: rid, nodes: urls, fetcher, needed: PL.settlementAgreement(round, urls), payee: mine, keys, verify, ...more });
const oneLiar = (proof) => live({ proof, settled: (i) => (i === 0 ? LIE : null) });

beforeEach(() => { forgetProofs(); forgetAdverts(); });

test('the round needs five of its seven seats', () => assert.equal(PL.settlementAgreement(round, urls), 5));

for (const how of SILENT) {
  test(`one seat's word is not the settlement when no seat's proof could be read (${how})`, async () => {
    const s = await settle(oneLiar(() => how));
    assert.deepEqual([s.ok, s.needed], [false, 5]);
    assert.match(s.why, /only 1 of the 5 seats needed agree/);
  });
}

test('a winner is not told "no payout" on one seat\'s word while the other seats are silent', async () => {
  const lo = await PL.lookOwed({ round, roundId: rid, seed, curve: pageCurve, nodes: urls, fetcher: oneLiar(() => 'hangs'), client });
  assert.notEqual(lo.payout.state, 'none');
  assert.equal(lo.final, false);
});

test('proofs read in part: the silent addresses still count as possible seats', async () => {
  // two seats prove their keys and lie, five are silent: 2 + 1 seats were counted, and three "agreed"
  const s = await settle(live({ proof: (i) => (i < 2 ? 'signs' : 'hangs'), settled: (i) => (i < 3 ? LIE : null) }));
  assert.deepEqual([s.ok, s.needed], [false, 5]);
});

test('five proven seats settle the round though two stay silent', async () => {
  const s = await settle(live({ proof: (i) => (i < 5 ? 'signs' : 'hangs'), settled: (i) => (i < 5 ? TRUTH : null) }));
  assert.deepEqual([s.ok, s.agreeing, s.needed, s.short], [true, 5, 5, undefined]);
});

test('forty made-up addresses that never answer do not hold up a round whose seats agree, nor raise the votes above its threshold', async () => {
  for (const extra of [Array.from({ length: 40 }, (_, i) => `https://box.example/${i}`), Array.from({ length: 40 }, (_, i) => `https://box${i}.example`), Array.from({ length: 40 }, (_, i) => `https://seats.example/extra-${i}`)]) {
    forgetProofs();
    const nodes = [...extra, ...urls], good = live({ proof: (i) => (i < 5 ? 'signs' : 'hangs'), settled: (i) => (i < 5 ? TRUTH : null) });
    const fetcher = async (url) => (at(url) < 0 ? timedOut() : good(url));
    const s = await PL.settlementOf({ roundId: rid, nodes, fetcher, needed: PL.settlementAgreement(round, nodes), payee: mine, keys, verify });
    assert.deepEqual([s.ok, s.agreeing, s.needed, s.short], [true, 5, 5, undefined], extra[0]);
    const none = await PL.settlementOf({ roundId: rid, nodes, fetcher: async () => timedOut(), needed: PL.settlementAgreement(round, nodes), payee: mine, keys, verify });
    assert.deepEqual([none.ok, none.needed], [false, 5]);
  }
});

test('a settlement that pays the player is still handed over, marked short, when the proofs cannot be read', async () => {
  const s = await settle(live({ proof: () => 'hangs', settled: () => TRUTH }));
  assert.deepEqual([s.ok, s.short, s.needed, s.txid], [true, true, 5, TRUTH.txid]);
});

test('a round of several federations: silence leaves each federation pending', async () => {
  const fed = 'fd'.repeat(32);
  const fetcher = live({ proof: () => '502', settled: (i) => (i === 0 ? { state: 'ACCEPTED', federations: [{ federation: fed, ...LIE }] } : null) });
  const s = await PL.federationSettlementsOf({ roundId: rid, nodes: urls, fetcher, needed: 5, payee: mine, keys, verify });
  assert.deepEqual([s.needed, s.federations.length, s.pending.map((p) => p.federation)], [5, 0, [fed]]);
});

test('the fees are not one seat\'s word when the proofs cannot be read', async () => {
  const fetcher = async (url) => {
    if (url.includes('/identity')) return PROOFS[502]();
    return at(url) === 0 ? Response.json({ tip: 1, inForce: { ...FEES_TODAY, websitePct: 33 } }) : new Response('', { status: 503 });
  };
  const r = await fetchFees({ nodes: urls, fetcher, keys, verify });
  assert.equal(r.ok, false);
  assert.match(r.why, /and 5 must/);
});

test('a paid record is not handed over on one address of two whose proofs cannot be read', async () => {
  const fetch = async (url, o) => (o && o.method === 'POST' ? new Response('kept') : PROOFS.hangs());
  assert.equal((await handToSeats({ seats: urls.slice(0, 2), door: 'item-purchase', body: '{}', fetch, keys, verify })).keptBy, null);
});

for (const [how, bound] of [['no such door'], ['a bad signature'], ['no key named'], ['a proof for another host', true], ['a bound proof signed by another key', true]]) {
  test(`addresses that answer and prove nothing stay one seat, and the threshold is capped by it (#3574: ${how})`, async () => {
    const seats = await seatsOf(urls, { keys, verify, bound, fetcher: oneLiar(() => how) });
    assert.deepEqual([seats.length, seatsPossible(seats)], [1, 1]);
    const s = await settle(live({ proof: () => how, settled: () => TRUTH }), { bound });
    assert.deepEqual([s.ok, s.agreeing, s.needed, s.short], [true, 1, 1, undefined]);
  });
}

test('answered and silent addresses of one host: the answered ones are one seat, each silent one may be another', async () => {
  const seats = await seatsOf(urls, { keys, verify, fetcher: live({ proof: (i) => (i < 2 ? 'signs' : i < 4 ? 'no such door' : 'hangs'), settled: () => null }) });
  assert.deepEqual([seats.length, seatsPossible(seats)], [3, 2 + 1 + 3]);
});

test('seven silent addresses may be seven seats, not eight', async () => {
  assert.equal(seatsPossible(await seatsOf(urls, { keys, verify, fetcher: oneLiar(() => 'hangs') })), 7);
});

// the page asks for the proofs ahead of an order (kanban #6891): a read that comes while they are under way takes their keys, and for the rest what it heard itself
for (const [ahead, own, possible] of [['hangs', '502', 7], ['no such door', 'hangs', 7], ['hangs', 'no such door', 1]]) {
  test(`proofs asked ahead (${ahead}), then by the read itself (${own}): ${possible} possible`, async () => {
    const asked = new Set();
    const fetcher = async (url) => { const first = !asked.has(at(url)); asked.add(at(url)); await new Promise(setImmediate); return PROOFS[first ? ahead : own](at(url)); };
    proofsAhead(urls, { fetcher, verify, bound: false });
    assert.equal(asked.size, 7);
    assert.equal(seatsPossible(await seatsOf(urls, { keys, verify, fetcher })), possible);
  });
}

for (const [own, possible, ms] of [['hangs too', 7, 50], ['no such door', 1, 1200]]) {
  test(`proofs asked ahead that never end, and the read's own (${own}): ${possible} possible once its time is up`, async () => {
    const asked = new Set();
    const fetcher = (url) => { const first = !asked.has(at(url)); asked.add(at(url)); return first || own === 'hangs too' ? new Promise(() => {}) : Promise.resolve(PROOFS[own](at(url))); };
    proofsAhead(urls, { fetcher, verify, bound: false });
    assert.equal(seatsPossible(await seatsOf(urls, { keys, verify, fetcher, ms })), possible);
  });
}
