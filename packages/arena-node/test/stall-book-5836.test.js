// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5836 (two follow-ups from #5537): (1) the presence book answers a round's duty by its 32-byte id (dutyOfId), so the stall book's walk
// over a census root's packed round ids makes no hex string per round; it must answer exactly what the hex dutyOf answers, in either order of
// asking. (2) A census root's packed list starts with room for 1 round and doubles; the walk must still see every round of the root, in rowid order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';
import { stallBook } from '../src/stall-book.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { publicationOutput } from '../../arena-protocol/src/publication.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { dutyMarkerOutput, dutyDrawOrder, daySlotOf, familyDayItems } from '../../arena-protocol/src/duty.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { roundContract } from './signed-season-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);

test('#5836 dutyOfId answers what dutyOf answers, by the id\'s bytes at any offset, whichever is asked first', () => {
  const GAME = b32(0x9a), DEV = b32(0xd1);
  const MANIFEST = { gameName: 'orbit-run-335199', gameDevPubkey: DEV, duty: Array.from({ length: 8 }, () => ({})) };
  const ITEM = familyDayItems({ name: MANIFEST.gameName, devHex: toHex(DEV), shapes: 8 })[0];
  const keys = Array.from({ length: 10 }, (_, i) => schnorr.getPublicKey(b32(i + 1)));
  const entries = keys.map((k, i) => ({ pubkey: k, txid: b32(0x60 + i), vout: i, bondSats: 1_000_000n, hostedGames: i < 8 ? [GAME] : [] }));
  const START = BigInt(Date.UTC(2026, 10, 30, 9, 15));
  const SLOT = daySlotOf(Number(START)) - 1;
  const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot: SLOT, entries, sw: null });
  const contractAt = (n, creator) => decodeRoundContract(encodeRoundContract({
    protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3,
    gameId: GAME, simCoreHash: b32(0x32), startTimeMs: START + BigInt(n) * 1000n, entryCloseMs: START + 140000n, objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60500n,
    randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 30, exposureReference: 1000, corridorHalfWidth: 40,
    spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], creatorPubkey: creator,
  }));
  // round 0: the rank-1 duty node's marked day posting (ok); round 1: a later duplicate (not ok); round 2: posted without a marker (not ok);
  // round 3: a held round never posted (not ok); and an id this seat does not hold (null)
  const cs = [contractAt(0, order[0]), contractAt(1, order[0]), contractAt(2, order[1]), contractAt(3, order[0])];
  const rids = cs.map((c) => roundId(c));
  const tx = (i, marked) => serializeSpend({ inputs: [{ txid: b32(7 + i), vout: 0, sequence: 0xffffffff }],
    outputs: marked ? [publicationOutput(rids[i]), dutyMarkerOutput(SLOT, ITEM)] : [publicationOutput(rids[i])], witnesses: [[new Uint8Array(64)]] });
  const view = { firstHeight: 900001, blocks: [{ transactions: [tx(0, true), tx(1, true), tx(2, false)] }] };
  const held = new Map(cs.map((c, i) => [toHex(rids[i]), encodeRoundContract(c)]));
  const bookOf = () => presenceBook({
    round: { db: openStore(), get: (r) => (held.has(toHex(r)) ? { contract: held.get(toHex(r)) } : null), now: () => Number(START) },
    roster: { chainFor: () => view, censusFor: () => ({ ok: true, entries }) }, verify: () => true, manifestOf: () => MANIFEST,
  });
  const all = [...rids, b32(0xab)];
  // the ids packed in one Buffer, as the stall book keeps them
  const packed = Buffer.alloc(32 * all.length + 5);
  all.forEach((r, i) => packed.set(r, 5 + 32 * i));
  const fresh = bookOf();
  const want = all.map((r) => fresh.dutyOf(toHex(r)));
  assert.equal(want[0] && want[0].ok, true, `round 0 is a duty posting: ${want[0] && want[0].why}`);
  assert.equal(want[1] && want[1].ok, false);
  assert.equal(want[2] && want[2].ok, false);
  assert.match(want[3].why, /no duty marker/);
  assert.equal(want[4], null);
  for (const idFirst of [true, false]) {
    const book = bookOf();
    for (let pass = 0; pass < 2; pass++) {
      all.forEach((r, i) => {
        const byHex = () => book.dutyOf(toHex(r));
        const byId = () => book.dutyOfId(packed, 5 + 32 * i);
        const [a, b] = idFirst ? [byId(), byHex()] : [byHex(), byId()];
        assert.deepEqual(a, want[i], `round ${i}, pass ${pass}`);
        assert.deepEqual(b, want[i], `round ${i}, pass ${pass}`);
        assert.deepEqual(book.dutyOfId(Buffer.from(r)), want[i], `round ${i} as its own Buffer`);
      });
    }
  }
  // the kept answer is a copy: overwriting the caller's buffer later changes nothing
  const book = bookOf();
  const one = Buffer.from(rids[0]);
  assert.equal(book.dutyOfId(one).ok, true);
  one.fill(0);
  assert.equal(book.dutyOf(toHex(rids[0])).ok, true);
  assert.deepEqual(book.dutyOf('zz'), { ok: false, why: 'that is no round id' });
});

test('#5836 a census root\'s list grows from room for 1 round: the walk sees every round of the root in rowid order', async () => {
  const BASE = roundContract({ gameId: '11'.repeat(32), startMs: 1, n: 0 }).c;
  const H = 200_000;
  const node = toHex(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0x02 : j === 31 ? 1 : 0x44)));
  const ENTRIES = [{ pubkey: Buffer.from(node, 'hex'), bondSats: 1n }, ...Array.from({ length: 20 }, (_, i) => ({ pubkey: Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0x02 : j === 31 ? 100 + i : 0x44)), bondSats: 1_000_000n }))];
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)');
  const ROOTS = 3;
  const rootHex = (g) => toHex(Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0xc0 : j === 1 ? g : 0x33)));
  const inOrder = new Map(Array.from({ length: ROOTS }, (_, g) => [rootHex(g), []]));
  let made = 0;
  const add = (g) => {
    const c = { ...BASE, startTimeMs: 1_700_000_000_000n + BigInt(made++) * 1000n, censusRoot: Uint8Array.from(Buffer.from(rootHex(g), 'hex')), censusHeight: H - 3 };
    const rid = roundId(c);
    put.run(rid, encodeRoundContract(c));
    inOrder.get(rootHex(g)).push(toHex(rid));
  };
  const claims = Array.from({ length: ROOTS }, (_, g) => ({ root: rootHex(g),
    claim: { claims: [], certs: {}, stalled: [{ node, carried: { root: '00'.repeat(32), roundId: '00'.repeat(32), h3: H - 4 } }] } }));
  let duty = new Set();
  const presence = { claimsHeld: () => claims, heldCert: () => null, drawOf: () => null, dutyOf: (rid) => ({ ok: duty.has(rid) }),
    dutyOfId: (bytes, at) => {
      assert.ok(Buffer.isBuffer(bytes) && at % 32 === 0 && at + 32 <= bytes.length, 'the walk hands its packed list and a round\'s offset');
      const rid = bytes.toString('hex', at, at + 32);
      return { ok: duty.has(rid) };
    } };
  const round = { db, pubkey: new Uint8Array(32).fill(7), now: () => 0, signerNodes: () => [],
    contractOf: (rid) => { const r = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(rid); return r ? decodeRoundContract(new Uint8Array(r.contract)) : null; } };
  const book = stallBook({ round, presence, verify: () => true, sign: () => new Uint8Array(64) });
  const T = 1_800_000_000_000;
  const carriedRid = async () => {
    const got = await book.forPosting({ entries: ENTRIES, t: T, censusHeight: H });
    const e = got.stalled.find((x) => x.node === node);
    return e ? e.carried.roundId : null;
  };
  // root 0 fills 1, 2, 3, ... 33 rounds, between postings, beside rounds of the other roots; each time the last round of root 0 alone is a duty
  // round, so the book must walk past every earlier one (each growth step: 1 -> 2 -> 4 -> 8 -> 16 -> 32 -> 64)
  for (let n = 1; n <= 33; n++) {
    add(0);
    if (n % 3 === 0) add(1 + (n % 2));
    const list = inOrder.get(rootHex(0));
    duty = new Set([list[list.length - 1]]);
    assert.equal(await carriedRid(), list[list.length - 1], `root 0 at ${n} rounds`);
    // and the first round, when it is the duty one
    duty = new Set([list[0]]);
    assert.equal(await carriedRid(), list[0], `root 0 at ${n} rounds, first round`);
  }
});
