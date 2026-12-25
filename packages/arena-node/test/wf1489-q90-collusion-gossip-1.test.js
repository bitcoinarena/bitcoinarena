// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
// a version-40 round on regtest locks to an Arena lock from height 0, which these fixtures do not make: the regtest test switch moves that point
// out of reach, so the round keeps stock LNv2 locks as on 1.9 (arena-lock.js namedClaimHeightOverride) - the rule under test is the cancel/batch one
process.env.ARENA_DONATION_NETWORK ||= 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT ||= '999999999';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { MARKET } from './plugins/market/index.js';
import { CANCEL_PLAYER_DOOR_MARGIN_MS, CANCEL_HANDON_GRACE_MS } from '../src/server.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { cancelReadyId } from '../../arena-protocol/src/cancel-ready.js';
import { decideCancels, cancelDecisionMs } from '../src/cancel-ready.js';
import { pluginForRound } from '../src/plugins.js';
import { schnorr } from '@noble/curves/secp256k1.js';

const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
// a version-40 round locks to an Arena lock: its federation answers LNv2 1.100 (as market-kind-1425)
const v40Port = () => { const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 }); return port; };
// the two seats must take the cancel inside the grace and hand it on past it, on a slow machine too: they have 250 ms to answer the post (10 ms
// was a race, kanban #7568), and a hand-on that takes longer than that lands past the grace whenever it left
const TAKEN_BEFORE_MS = 250, HAND_ON_MS = 300;
const player = (n) => ({ ...LOSER, name: `p${n}`, key: b32(0x40 + n), worldSecret: b32(0) });

// q90-collusion-gossip-1: FIX DOES NOT HOLD #2843 - THE #3295 GRACE (CANCEL_HANDON_GRACE_MS) REOPENS THE HELD DOOR ON ONE COLLUDING SEAT'S
// UNCHECKED GET /cancels LISTING. For the first 400 ms of the 800 ms margin aSeatHoldsCancel needs one listing (need = 1), and the listing is
// still unchecked. A player with one seat posts his relayed cancel to two honest seats just before the grace ends: the
// colluder lists it, both take it. Their hand-ons land past the grace (a tunnel round trip), where f + 1 = 3 listings are needed; the
// colluder now lists nothing, only the two takers do - every other honest seat answers 409 until the close. Tables: 2 honest seats with the
// cancel, 4 without; the 4 reach 5 of 7 only with the colluder, who signs or stalls the market's settlement (payouts wait for the lock expiry).
// Safe behaviour: every honest seat ends with the same table.
// RULED #4422 (comment 13015) and #4425 (comment 13038), kanban #4181: on 2.0, version 40, a cancel taken in the margin on fewer than f + 1 held
// listings is PROVISIONAL; it stands only with 2f + 1 seats' signed READY marks (READY at 2f + 1 signed lists or f + 1 READY) at the decision
// instant - the market's common cut plus its grace - and no table is built before it. On 1.9 (below 40) accepted as is (release notes).
const seatUrl = (w, i) => `http://127.0.0.1:${w.nodes[i].port}`;
const decideAt = async (w, seats, nowMs) => Promise.all(seats.map((i) => decideCancels({ round: w.nodes[i].round, roundIdBytes: w.rid, contract: w.c,
  manifest: pluginForRound(w.c, w.nodes[i].round.plugins).plugin.manifest, peers: w.nodes.map((_, j) => j).filter((j) => j !== i).map((j) => seatUrl(w, j)), nowMs })));
const decisionOf = (w) => cancelDecisionMs(w.c, pluginForRound(w.c, w.nodes[0].round.plugins).plugin.manifest);
test('RULED #4425 (version 40): a colluding seat listing a cancel inside the hand-on grace does not split the honest seats', async () => {
  const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n, protocolVersion: TWO_ZERO_VERSION, marketKind: 'pool' };
  const w = await lockRound({ port: v40Port(), n: 7, stakeMsat: 1_000_000n, round, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const realFetch = globalThis.fetch;
  try {
    const e = await lockAndPlay(w, player(80), { noMarks: true, pick: 1 });
    await lockAndPlay(w, player(81), { noMarks: true, pick: 0 });
    const close = Number(w.c.entryCloseMs), hex = toHex(e.eid);
    const graceEnd = close - CANCEL_PLAYER_DOOR_MARGIN_MS + CANCEL_HANDON_GRACE_MS;
    const colluder = w.nodes[6].port;
    const far = new Set([2, 3, 4, 5].map((i) => w.nodes[i].port));
    globalThis.fetch = (url, init = {}) => {
      const u = String(url);
      // the colluding seat lists the cancel while one listing is enough (the grace), and nothing after it
      if (u.includes(`:${colluder}/cancels?`)) {
        const cancels = testNow() < graceEnd ? [{ entry: hex, signature: '00'.repeat(64) }] : [];
        return Promise.resolve(new Response(JSON.stringify({ round: toHex(w.rid), cancels }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      // a seat's hand-on to seats 2-5 takes a tunnel round trip
      const port = Number((u.match(/:(\d+)\/cancel\?/) || [])[1]);
      if (far.has(port)) return new Promise((r) => setTimeout(r, HAND_ON_MS)).then(() => realFetch(url, init));
      return realFetch(url, init);
    };
    skipTo(graceEnd - TAKEN_BEFORE_MS);   // inside the margin (the player's own door is shut), just before the grace ends
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: e.eid }), e.session);
    const said = await Promise.all([0, 1].map((i) => realFetch(`http://127.0.0.1:${w.nodes[i].port}/cancel?entry=${hex}`,
      { method: 'POST', body: sig, headers: { 'x-arena-relayed': '1' } }).then((r) => r.status)));
    assert.deepEqual(said, [201, 201], 'both seats took the cancel inside the grace');
    await wait(Math.max(0, close - testNow()) + 2600);
    const heldAt = w.nodes.slice(0, 6).map((d) => !!d.round.cancelled(e.eid));
    console.log('  q90-collusion-gossip-1:', JSON.stringify({ said, heldAt }));
    assert.equal(new Set(heldAt).size, 1, `the honest seats hold different tables: ${JSON.stringify(heldAt)}`);
    // three lists (seats 0, 1 and the colluder, whose list is not even signed): no seat turns READY
    const readyAt = w.nodes.slice(0, 6).map((d) => d.round.cancelReadyMarks(w.rid).length);
    assert.deepEqual(readyAt, [0, 0, 0, 0, 0, 0], `no READY mark anywhere: ${JSON.stringify(readyAt)}`);
    // no table before the decision instant; at it the provisional cancel is dropped at every honest seat
    const early = await decideAt(w, [0], testNow());
    assert.equal(early[0].ok, false, 'not decided before the decision instant');
    skipTo(decisionOf(w) + 10);
    const d = await decideAt(w, [0, 1, 2, 3, 4, 5], testNow());
    assert.ok(d.every((x) => x.ok), JSON.stringify(d));
    const after = w.nodes.slice(0, 6).map((n) => !!n.round.cancelled(e.eid));
    console.log('  q90-collusion-gossip-1 decided:', JSON.stringify({ readyAt, after }));
    assert.deepEqual(after, [false, false, false, false, false, false], 'dropped at every honest seat alike');
  } finally { globalThis.fetch = realFetch; await w.close(); }
});

// #3295's honest case at version 40: a cancel two seats took at their player door just before the margin, handed on into the grace - every seat
// lists it (two held, five provisional), all turn READY, it stands at all seven at the decision instant
test('RULED #4425 (version 40): a handed-on cancel listed by all seven turns READY everywhere and stands everywhere', async () => {
  const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n, protocolVersion: TWO_ZERO_VERSION, marketKind: 'pool' };
  const w = await lockRound({ port: v40Port(), n: 7, stakeMsat: 1_000_000n, round, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const realFetch = globalThis.fetch;
  try {
    const e = await lockAndPlay(w, player(90), { noMarks: true, pick: 1 });
    await lockAndPlay(w, player(91), { noMarks: true, pick: 0 });
    const close = Number(w.c.entryCloseMs), hex = toHex(e.eid);
    globalThis.fetch = (url, init = {}) => {
      const u = String(url);
      if (/\/cancel\?entry=/.test(u)) return new Promise((r) => setTimeout(r, 60)).then(() => realFetch(url, init));
      return realFetch(url, init);
    };
    skipTo(close - 830);
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: e.eid }), e.session);
    const said = await Promise.all([0, 1].map((i) => realFetch(`${seatUrl(w, i)}/cancel?entry=${hex}`, { method: 'POST', body: sig }).then((r) => r.status)));
    await wait(Math.max(0, close - testNow()) + 2600);
    const listed = w.nodes.map((n) => !!n.round.cancelled(e.eid) || n.round.provisionalCancel(e.eid));
    const readyAt = w.nodes.map((n) => n.round.cancelReadyMarks(w.rid).length);
    skipTo(decisionOf(w) + 10);
    const d = await decideAt(w, [0, 1, 2, 3, 4, 5, 6], testNow());
    const after = w.nodes.map((n) => !!n.round.cancelled(e.eid));
    console.log('  a5-1-1 at v40:', JSON.stringify({ said, listed, readyAt, after }));
    assert.deepEqual(said, [201, 201]);
    assert.deepEqual(listed, [true, true, true, true, true, true, true], 'all seven list it');
    assert.ok(d.every((x) => x.ok), JSON.stringify(d));
    assert.deepEqual(after, [true, true, true, true, true, true, true], 'it stands at every seat');
  } finally { globalThis.fetch = realFetch; await w.close(); }
});

// the colluder shows its own (validly signed) READY mark to seats 0 and 1 only, and lists the cancel there: 1 READY < f + 1, 3 lists < 2f + 1
test('RULED #4425 (version 40): a READY mark the colluder shows to two seats only is not taken', async () => {
  const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n, protocolVersion: TWO_ZERO_VERSION, marketKind: 'pool' };
  const w = await lockRound({ port: v40Port(), n: 7, stakeMsat: 1_000_000n, round, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const realFetch = globalThis.fetch;
  try {
    const e = await lockAndPlay(w, player(82), { noMarks: true, pick: 1 });
    await lockAndPlay(w, player(83), { noMarks: true, pick: 0 });
    const close = Number(w.c.entryCloseMs), hex = toHex(e.eid);
    const graceEnd = close - CANCEL_PLAYER_DOOR_MARGIN_MS + CANCEL_HANDON_GRACE_MS;
    const col = w.nodes[6], colluder = col.port;
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: e.eid }), e.session);
    const mark = { entry: hex, signature: toHex(sig), seat: toHex(col.round.pubkey), readySig: toHex(schnorr.sign(cancelReadyId(w.rid, e.eid), col.round.identity.secret)) };
    const far = new Set([2, 3, 4, 5].map((i) => w.nodes[i].port));
    globalThis.fetch = (url, init = {}) => {
      const u = String(url);
      if (u.includes(`:${colluder}/cancels?`)) {
        // the colluder lists the cancel inside the grace and, from the close, serves its own signed READY mark (to every asker: stronger than two)
        const cancels = testNow() < graceEnd ? [{ entry: hex, signature: toHex(sig) }] : [];
        const ready = testNow() >= close ? [mark] : [];
        return Promise.resolve(new Response(JSON.stringify({ round: toHex(w.rid), cancels, ready }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      const port = Number((u.match(/:(\d+)\/cancel\?/) || [])[1]);
      if (far.has(port)) return new Promise((r) => setTimeout(r, HAND_ON_MS)).then(() => realFetch(url, init));
      return realFetch(url, init);
    };
    skipTo(graceEnd - TAKEN_BEFORE_MS);
    const said = await Promise.all([0, 1].map((i) => realFetch(`${seatUrl(w, i)}/cancel?entry=${hex}`, { method: 'POST', body: sig, headers: { 'x-arena-relayed': '1' } }).then((r) => r.status)));
    assert.deepEqual(said, [201, 201], 'both seats took the cancel inside the grace');
    await wait(Math.max(0, close - testNow()) + 2600);
    const own = (n) => n.round.cancelReadyMarks(w.rid).filter((m) => toHex(m.seat) === toHex(n.round.pubkey)).length;
    const ownReady = w.nodes.slice(0, 6).map(own);
    skipTo(decisionOf(w) + 10);
    await decideAt(w, [0, 1, 2, 3, 4, 5], testNow());
    const after = w.nodes.slice(0, 6).map((n) => !!n.round.cancelled(e.eid));
    console.log('  colluder READY to two:', JSON.stringify({ ownReady, after }));
    assert.deepEqual(ownReady, [0, 0, 0, 0, 0, 0], 'one READY mark is fewer than f + 1: no honest seat turns READY');
    assert.deepEqual(after, [false, false, false, false, false, false], 'dropped at every honest seat');
  } finally { globalThis.fetch = realFetch; await w.close(); }
});

// below version 40 (all of 1.9): ruling #4422 point 5, C - accepted as it is; the one-step door reads as before and the split stands
test('RULED #4422 (C): below version 40 the door reads as before (1.9 accepted) - the split stands', async () => {
  const round = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };
  const w = await lockRound({ n: 7, stakeMsat: 1_000_000n, round, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const realFetch = globalThis.fetch;
  try {
    const e = await lockAndPlay(w, player(84), { noMarks: true, pick: 1 });
    await lockAndPlay(w, player(85), { noMarks: true, pick: 0 });
    const close = Number(w.c.entryCloseMs), hex = toHex(e.eid);
    const graceEnd = close - CANCEL_PLAYER_DOOR_MARGIN_MS + CANCEL_HANDON_GRACE_MS;
    const colluder = w.nodes[6].port;
    const far = new Set([2, 3, 4, 5].map((i) => w.nodes[i].port));
    globalThis.fetch = (url, init = {}) => {
      const u = String(url);
      if (u.includes(`:${colluder}/cancels?`)) {
        const cancels = testNow() < graceEnd ? [{ entry: hex, signature: '00'.repeat(64) }] : [];
        return Promise.resolve(new Response(JSON.stringify({ round: toHex(w.rid), cancels }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      const port = Number((u.match(/:(\d+)\/cancel\?/) || [])[1]);
      if (far.has(port)) return new Promise((r) => setTimeout(r, HAND_ON_MS)).then(() => realFetch(url, init));
      return realFetch(url, init);
    };
    skipTo(graceEnd - TAKEN_BEFORE_MS);
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: e.eid }), e.session);
    await Promise.all([0, 1].map((i) => realFetch(`${seatUrl(w, i)}/cancel?entry=${hex}`, { method: 'POST', body: sig, headers: { 'x-arena-relayed': '1' } })));
    await wait(Math.max(0, close - testNow()) + 2600);
    const heldAt = w.nodes.slice(0, 6).map((d) => !!d.round.cancelled(e.eid));
    assert.deepEqual(heldAt, [true, true, false, false, false, false], `1.9 behaviour unchanged: ${JSON.stringify(heldAt)}`);
  } finally { globalThis.fetch = realFetch; await w.close(); }
});
