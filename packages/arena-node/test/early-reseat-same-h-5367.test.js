// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #5367: TWO EARLY RESEATS OF ONE TABLE AT THE SAME H. A seat holds an early reseat A of the table at H1 (scope 0). Later two sets of
// STALLED words trigger at the same H2: words of A's seating (scope H1, a link on A) and words of the table's own seating as a newer
// certificate seats it (scope 0). evaluate() tried the groups in an order that put the seat's own words first (wordsOf) and kept the first
// draw under the key (table, H) - INSERT OR IGNORE - so the other one could never be kept there. Measured live 2026-12-17 (RPS v19 table
// 3141a210): the 3 seats that had signed a word of the link kept the link reseat C (H 166854, scope 166848) for good, 11 seats and the page
// took the scope-0 reseat B; B's own members on C left B at 5 of 7. The safe behaviour: every seat holding the same words keeps the same
// reseat at an H, whatever words it signed itself - the reseat of the table's own seating (scope 0) before a link, then the lower base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { toHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const GAME = new Uint8Array(32).fill(0x3b);
const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 2,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};

test('two triggers at the same H: every seat keeps the same early reseat, whatever words it signed itself', async () => {
  const secrets = Array.from({ length: 14 }, (_, i) => taggedHash('TEST/5367', Uint8Array.of(i)));
  const pks = secrets.map((s) => schnorr.getPublicKey(s));
  const hexOf = pks.map(toHex);
  const idx = (h) => hexOf.indexOf(h);
  const census = pks.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));
  const sign = (i) => (d) => schnorr.sign(d, secrets[i]);
  const chain = { tip: 102, hashAt: (h) => toHex(taggedHash('TEST/5367/block', Uint8Array.of(h & 255))) };
  const seat = (i) => createEarlyReseat({ db: openStore(':memory:'), me: pks[i], sign: sign(i), verify, fetcher: async () => new Response('', { status: 404 }),
    tipHeight: async () => chain.tip, blockHashAt: async (h) => (h <= chain.tip ? chain.hashAt(h) : null), censusEntriesAt: async () => census, log: () => {} });

  // the table's seating at the first certificate (S0) stalls: f+1 = 3 words at tip 100 -> early reseat A at H1 = 102 (scope 0)
  const S0 = hexOf.slice(0, 7).sort();
  const wordsA = S0.slice(0, 3).map((h) => makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: S0, absent: [], signer: h }, sign(idx(h))));
  const ctxA = { anchorHex: ANCHOR, ownNodes: S0, seriesId: b32(3), roundIndex: 12, drawn: [], slots: 7 };
  const probe = seat(13);
  probe.takeWords(wordsA, ctxA);
  const a = (await probe.evaluate(ctxA, CONTRACT)).reseated;
  assert.ok(a && a.H === 102, `precondition: reseat A at 102 (${JSON.stringify(a && a.H)})`);
  const seatedA = [...a.seated.settlement].sort();

  // the table's own seating at a later certificate (S1) - another seven of the census
  const S1 = hexOf.slice(7, 14).sort();
  // X signed a word of the link on A; Y signed a word of S1. Both hold reseat A and every word.
  const xHex = seatedA[0];
  const yHex = S1.find((h) => !seatedA.includes(h)) || S1[0];
  assert.notEqual(xHex, yHex, 'precondition: two different seats');
  const wordsLink = seatedA.slice(0, 3).map((h) => makeStalled({ anchor: ANCHOR, scope: 102, keyEpoch: 0, tip: 104, nodes: seatedA, absent: [], signer: h }, sign(idx(h))));
  const s1Signers = [yHex, ...S1.filter((h) => h !== yHex)].slice(0, 3);
  const wordsB = s1Signers.map((h) => makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 106, nodes: S1, absent: [], signer: h }, sign(idx(h))));
  assert.ok(!wordsLink.some((w) => w.signer === yHex) && !wordsB.some((w) => w.signer === xHex), 'precondition: X signed only a link word, Y only a word of S1');

  const ctxLink = { ...ctxA, ownNodes: seatedA };
  const ctxB = { ...ctxA, ownNodes: S1 };
  const X = seat(idx(xHex)), Y = seat(idx(yHex));
  chain.tip = 102;
  for (const s of [X, Y]) {
    s.takeWords(wordsA, ctxA);
    assert.ok((await s.evaluate(ctxA, CONTRACT)).reseated, 'precondition: each seat holds reseat A');
    assert.equal(s.takeWords(wordsLink, ctxLink), 3, 'precondition: the link words are taken (A is held)');
    assert.equal(s.takeWords(wordsB, ctxB), 3, 'precondition: the words of S1 are taken');
  }
  chain.tip = 109;
  // the seats' minute passes: X watches a round of the table seated by A (its own committee is A's seating), Y one whose contract names
  // neither seating (its own words come first in what it holds)
  for (let pass = 0; pass < 4; pass++) { await X.evaluate(ctxLink, CONTRACT); await Y.evaluate(ctxA, CONTRACT); }
  const atX = X.reseatsOf(ANCHOR).find((r) => r.H === 108), atY = Y.reseatsOf(ANCHOR).find((r) => r.H === 108);
  assert.ok(atX && atY, `both seats hold a reseat at 108 (X ${!!atX}, Y ${!!atY})`);
  assert.deepEqual({ scope: atX.scope, base: atX.base, seated: atX.seated }, { scope: atY.scope, base: atY.base, seated: atY.seated },
    `the two seats hold different reseats at 108: X (signed a link word) scope ${atX.scope}, Y (signed a word of S1) scope ${atY.scope}`);
  assert.equal(atX.scope, 0, 'the reseat of the table\'s own seating (scope 0) stands before a link at the same H');
  assert.equal(X.latest(ANCHOR).base, Y.latest(ANCHOR).base, 'latest() is the same reseat at both seats');
});

test('a seat that already keeps the link at H (the live state of 3 seats on 2026-12-17) takes the scope-0 reseat and sets the link aside', async () => {
  const secrets = Array.from({ length: 14 }, (_, i) => taggedHash('TEST/5367', Uint8Array.of(i)));
  const pks = secrets.map((s) => schnorr.getPublicKey(s));
  const hexOf = pks.map(toHex);
  const idx = (h) => hexOf.indexOf(h);
  const census = pks.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));
  const sign = (i) => (d) => schnorr.sign(d, secrets[i]);
  const chain = { tip: 102, hashAt: (h) => toHex(taggedHash('TEST/5367/block', Uint8Array.of(h & 255))) };
  const lines = [];
  const seat = (i, db = openStore(':memory:')) => createEarlyReseat({ db, me: pks[i], sign: sign(i), verify, fetcher: async () => new Response('', { status: 404 }),
    tipHeight: async () => chain.tip, blockHashAt: async (h) => (h <= chain.tip ? chain.hashAt(h) : null), censusEntriesAt: async () => census, log: (l) => lines.push(l) });
  const S0 = hexOf.slice(0, 7).sort(), S1 = hexOf.slice(7, 14).sort();
  const ctxA = { anchorHex: ANCHOR, ownNodes: S0, seriesId: b32(3), roundIndex: 12, drawn: [], slots: 7 };
  const wordsA = S0.slice(0, 3).map((h) => makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: S0, absent: [], signer: h }, sign(idx(h))));
  const db = openStore(':memory:');
  let X = seat(0, db);
  X.takeWords(wordsA, ctxA);
  const a = (await X.evaluate(ctxA, CONTRACT)).reseated;
  assert.ok(a && a.H === 102, 'precondition: reseat A at 102');
  const seatedA = [...a.seated.settlement].sort();
  const ctxLink = { ...ctxA, ownNodes: seatedA };
  const wordsLink = seatedA.slice(0, 3).map((h) => makeStalled({ anchor: ANCHOR, scope: 102, keyEpoch: 0, tip: 104, nodes: seatedA, absent: [], signer: h }, sign(idx(h))));
  // only the link's words are there when block 108 comes: the seat keeps the link at 108 (as seat 2 did live)
  assert.equal(X.takeWords(wordsLink, ctxLink), 3);
  chain.tip = 109;
  const link = (await X.evaluate(ctxLink, CONTRACT)).reseated;
  assert.ok(link && link.H === 108 && link.scope === 102, `precondition: the link kept at 108 (${JSON.stringify(link && { H: link.H, scope: link.scope })})`);
  // as live: the words of the table's own seating leave out a member the link's draw seats (2fca1090 live), so the two draws at 108 differ
  const gone = link.seated.settlement.find((h) => S1.includes(h));
  assert.ok(gone, 'precondition: the link seats a member of S1');
  const signersB = S1.filter((h) => h !== gone).slice(0, 3);
  const wordsB = signersB.map((h) => makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 106, nodes: S1, absent: [gone], signer: h }, sign(idx(h))));
  // the words of the table's own seating come later; the seat restarts on the same db (the record is read again from it)
  X = seat(0, db);
  assert.equal(X.takeWords(wordsB, { ...ctxA, ownNodes: S1 }), 3);
  for (let pass = 0; pass < 3; pass++) await X.evaluate(ctxLink, CONTRACT);
  const at = X.reseatsOf(ANCHOR).find((r) => r.H === 108);
  assert.ok(at, 'a reseat at 108 is kept');
  assert.equal(at.scope, 0, `the scope-0 reseat replaces the link kept at 108 (it holds scope ${at.scope})`);
  assert.equal(X.latest(ANCHOR).scope, 0);
  const aside = db.prepare('SELECT h, chain_hash, body FROM early_reseats_set_aside WHERE anchor = ?').all(ANCHOR);
  assert.ok(aside.some((r) => r.h === 108 && JSON.parse(r.body).scope === 102 && /^superseded:/.test(r.chain_hash)), 'the link is kept aside (never deleted)');
  assert.ok(lines.some((l) => /two early reseats at 108/.test(l)), 'the seat says so in its log');
});
