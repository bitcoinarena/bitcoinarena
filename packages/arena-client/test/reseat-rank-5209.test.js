// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5209, its open edge: TWO EARLY RESEATS AT ONE H. The seats keep one of the two, the same at every seat (early-reseat-seat.js
// ranksBefore, kanban #5367: the table's own seating, scope 0, before a link, then the lower base); a seat that holds words of one of them
// only still serves the other. The page was left to the order of the answers. Here random sets of STALLED words make random sets of reseats
// with the seats' own code: a seat that holds every word decides what the seats hold, the page is handed everything any seat serves, in a
// random order, and both must name the same newest reseat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../../arena-node/src/store.js';
import { createEarlyReseat } from '../../arena-node/src/early-reseat-seat.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { makeStalled, reseatDigest } from '../../arena-protocol/src/early-reseat.js';
import { signSeating, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { earlyReseatOf, forgetReseats } from '../src/committee.js';

const GAME = new Uint8Array(32).fill(0x3b);
const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ANCHOR = toHex(b32(0xa7));
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 2,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], seriesId: b32(3), roundIndex: 12,
};
const secrets = Array.from({ length: 14 }, (_, i) => taggedHash('TEST/5209', Uint8Array.of(i)));
const pks = secrets.map((s) => schnorr.getPublicKey(s));
const hexOf = pks.map(toHex);
const secretOf = (h) => secrets[hexOf.indexOf(h)];
const census = pks.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));
const TIP = 400;
const newSeat = () => createEarlyReseat({ db: openStore(':memory:'), me: pks[0], sign: (d) => schnorr.sign(d, secrets[0]), verify, fetcher: async () => new Response('', { status: 404 }),
  tipHeight: async () => TIP, blockHashAt: async (h) => toHex(taggedHash('TEST/5209/block', Uint8Array.of(h & 255, h >> 8))), censusEntriesAt: async () => census, log: () => {} });

// mulberry32: the same sets on every run
const randomOf = (seed) => () => { let t = (seed += 0x6d2b79f5); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const shuffled = (list, rnd) => list.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

/** A seating of seven of the fourteen (in the draw's order), with the certificate that proves it. */
function certified(rnd) {
  const seated = shuffled(hexOf.map((_, i) => i), rnd).slice(0, 7).sort((a, b) => a - b).map((i) => pks[i]);
  const s = { roundId: fromHex(ANCHOR), role: 'settlement', seated };
  const signatures = seated.map((k) => ({ nodePubkey: k, signature: signSeating(s, (m) => schnorr.sign(m, secretOf(toHex(k)))) }));
  return { nodes: seated.map(toHex).sort(), cert: toHex(encodeSeatingCertificate({ ...s, signatures })) };
}
const ctxOf = (own) => ({ anchorHex: ANCHOR, ownNodes: own, seriesId: CONTRACT.seriesId, roundIndex: CONTRACT.roundIndex, drawn: pks, slots: 7 });
/** f + 1 = 3 STALLED words of a seating at `scope`, at one tip, all naming the same two other members absent: the draw leaves those out. */
const wordsOf = ({ nodes, cert = null }, scope, tip, rnd) => {
  const [a, b, c, x, y] = shuffled(nodes, rnd);
  return [a, b, c].map((signer) => {
    const w = makeStalled({ anchor: ANCHOR, scope, keyEpoch: 0, tip, nodes, absent: [x, y], signer }, (d) => schnorr.sign(d, secretOf(signer)));
    return cert ? { ...w, cert, certIndex: 0 } : w;
  });
};
/** A seat takes a batch of words and evaluates until nothing more comes of them. */
async function feed(seat, batch) {
  seat.takeWords(batch.words, ctxOf(batch.nodes));
  for (let i = 0; i < 40; i++) if (!(await seat.evaluate(ctxOf(batch.nodes), CONTRACT)).reseated) return;
  assert.fail('the seat kept drawing');
}
/** The page's answers: every reseat served by every member of its new seating, signed by it. */
const answersOf = (records) => records.flatMap((r) => r.seated.settlement.map((k) => ({ node: k, reseats: [{ ...r, sig: toHex(schnorr.sign(reseatDigest(r), secretOf(k))) }] })));
async function pageTakes(answers, base) {
  forgetReseats();
  const nodes = answers.map((_, i) => `http://seat${i}`);
  if (!nodes.length) return null;
  const fetcher = async (url) => Response.json(answers[Number(new URL(url).hostname.slice(4))]);
  return earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes, fetcher, verify, base: base.map(fromHex), drawn: pks });
}
// what a page seats a round by (two reseats of one H that draw the very same members are one to it, and to the seats: the second is not kept)
const pick = (x) => (x ? { H: x.H, seated: x.seated } : null);

test('#5209 at one H the page takes the reseat the seats keep: random sets of words, the same answer from both', async () => {
  const seen = { sameHSameScope: 0, sameHOtherScope: 0, link: 0, takenAtATie: 0 };
  for (let trial = 0; trial < 40; trial++) {
    const rnd = randomOf(1000 + trial);
    const S0 = certified(rnd);
    const own = [S0, certified(rnd), certified(rnd)];   // the table's seating as three certificates seat it (S0 is the one the page checked)
    const batches = [], served = new Map();   // served: digest -> record, everything any seat ever holds
    const serve = (seat) => { for (const r of seat.reseatsOf(ANCHOR)) served.set(toHex(reseatDigest(r)), r); };
    const used = new Set();
    for (let n = 0; n < 6; n++) {
      const held = [...served.values()];
      let batch;
      if (held.length && rnd() < 0.5) {   // a link on a reseat some seat holds
        const on = held[Math.floor(rnd() * held.length)];
        const nodes = [...on.seated.settlement].sort();
        if (used.has(`${on.H}|${nodes.join()}`)) continue;
        used.add(`${on.H}|${nodes.join()}`);
        batch = { nodes, words: wordsOf({ nodes }, on.H, 104 + 2 * Math.floor(rnd() * 6), rnd), after: on.batch };
      } else {   // the table's own seating
        const k = n === 0 ? 0 : Math.floor(rnd() * own.length);
        if (used.has(`0|${k}`)) continue;
        used.add(`0|${k}`);
        batch = { nodes: own[k].nodes, words: wordsOf(own[k], 0, rnd() < 0.5 ? 100 : 106, rnd), after: null };
      }
      batches.push(batch);
      // a seat that holds the words of this batch and of what it links on, nothing else
      const alone = newSeat();
      const chain = []; for (let b = batch; b; b = b.after) chain.unshift(b);
      for (const b of chain) await feed(alone, b);
      for (const r of alone.reseatsOf(ANCHOR)) { const d = toHex(reseatDigest(r)); if (!served.has(d)) served.set(d, { ...r, batch }); }
    }
    // a seat that holds every word, taken in any order
    const all = newSeat();
    for (let pass = 0; pass <= batches.length; pass++) for (const b of shuffled(batches, rnd)) await feed(all, b);
    serve(all);
    const records = [...served.values()].map(({ batch, ...r }) => r);
    const want = all.latest(ANCHOR);
    const got = await pageTakes(shuffled(answersOf(records), rnd), S0.nodes);
    assert.deepEqual(pick(got), pick(want), `trial ${trial}: the page names H ${got && got.H} scope ${got && got.scope}, the seats H ${want && want.H} scope ${want && want.scope}`);
    for (const a of records) for (const b of records) if (a !== b && a.H === b.H && a.seated.settlement.join() !== b.seated.settlement.join()) {
      if (a.scope === b.scope) seen.sameHSameScope++; else seen.sameHOtherScope++;
      if (want && want.H === a.H) seen.takenAtATie++;
    }
    if (want && want.scope > 0) seen.link++;
  }
  assert.ok(seen.sameHSameScope > 0 && seen.sameHOtherScope > 0 && seen.link > 0 && seen.takenAtATie > 0, `the sets held no tie of each kind between two seatings: ${JSON.stringify(seen)}`);
});

test('#5209 an answer whose H is no number changes nothing: the newest reseat that stands is still taken', async () => {
  const rnd = randomOf(7);
  const S0 = certified(rnd);
  const seat = newSeat();
  await feed(seat, { nodes: S0.nodes, words: wordsOf(S0, 0, 100, rnd) });
  const first = seat.latest(ANCHOR);
  const nodes = [...first.seated.settlement].sort();
  await feed(seat, { nodes, words: wordsOf({ nodes }, first.H, 110, rnd) });
  const newest = seat.latest(ANCHOR);
  assert.ok(newest.H > first.H, `two links (H ${first.H}, ${newest.H})`);
  const junk = Array.from({ length: 6 }, (_, i) => ({ node: hexOf[i], reseats: [{ ...newest, H: 'x', blockHash: toHex(b32(i + 1)) }] }));
  const good = answersOf([newest, first]);
  for (const answers of [[...good, ...junk], [...junk, ...good], good.flatMap((a, i) => (junk[i] ? [a, junk[i]] : [a]))]) {
    const got = await pageTakes(answers, S0.nodes);
    assert.equal(got && got.H, newest.H);
  }
});
