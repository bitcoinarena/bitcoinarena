// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 a44-refute-82: tries to refute #1790 (a pool pick whose locks reached one seat still settles at every seat)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, closeRound, standing } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { attestorSign } from './plugins/sign.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { MARKET } from './plugins/market/index.js';

const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 1_000_000n;
const ROUND = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };
const [A0, , A2] = MARKET.attestors;
const player = (n) => ({ ...LOSER, name: `p${n}`, key: b32(0x40 + n), worldSecret: b32(0) });
const signedBy = (body, by) => ({ ...body, signatures: by.map((a) => attestorSign(a, body)) });
const post = async (d, rid, a) => { const r = await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(rid)}`, { method: 'POST', body: encodeAttestation(a) }); return r.status; };
const outcome = async (d, rid) => (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(rid)}`)).json();

test("#1489 a44-refute-82-s1-2 the seat holding the locks unreachable for 15 s across the close: the other seat does not take them after its own door closed (kanban #2529)", { timeout: 150000 }, async () => {
  const w = await lockRound({ stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const realFetch = globalThis.fetch;
  try {
    await lockAndPlay(w, player(0), { noMarks: true, pick: 0 });
    await lockAndPlay(w, player(1), { noMarks: true, pick: 1 });
    // the hand-on lost (seat a restarted before it ran), as in #1790's own second test
    const peers = w.a.verifier.peers;
    w.a.verifier.peers = ['http://127.0.0.1:1'];
    const late = await lockAndPlay(w, player(2), { noMarks: true, pick: 0, only: [0] });
    await wait(3000);
    assert.equal(!!w.b.round.stakeSeen(late.eid), false, 'the hand-on was not cut');
    w.a.verifier.peers = peers;
    // seat a down for a restart across the close: its /order-locks answers nobody for 15 s (the pull runs 4 passes over ~12 s, once per close)
    const downUntil = Date.now() + 15000;
    const lateHex = toHex(late.eid);
    const aLocks = `http://127.0.0.1:${w.a.port}/order-locks`;
    let askedClose = 0;
    let askedAfter = 0;
    globalThis.fetch = (u, ...r) => {
      const url = String(u);
      if (url.startsWith(aLocks) && new URL(url).searchParams.get('entry') === lateHex) askedClose += 1;
      return url.includes('/order-locks') && Date.now() < downUntil ? Promise.reject(new Error('ECONNREFUSED (seat restarting)')) : realFetch(u, ...r);
    };
    const pulls0 = w.nodes.map((d) => d.pickPulls(w.rid).runs);
    await closeRound(w);
    // kanban #5839: seat a stays unreachable until every seat's close pull has run (all four passes), not a fixed 16 s
    for (const stop = Date.now() + 20000; Date.now() < stop && w.nodes.some((d, i) => d.pickPulls(w.rid).runs <= pulls0[i]); await wait(250));
    assert.ok(w.nodes.every((d, i) => d.pickPulls(w.rid).runs > pulls0[i]), 'a seat\'s close pull did not run');
    assert.ok(askedClose > 0, `seat b's close pull never asked seat a for ${lateHex}`);
    w.a.http.on('request', (req) => {
      if (req.method !== 'GET' || !req.url) return;
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/order-locks' && u.searchParams.get('entry') === lateHex) askedAfter += 1;
    });
    globalThis.fetch = realFetch;
    const pulled = w.b.pickPulls(w.rid).runs;
    const at = w.c.entryCloseMs + 1n;
    await Promise.all(w.nodes.map((d) => post(d, w.rid, signedBy({ roundId: w.rid, outcome: 0, observedAtMs: at }, [A0, A2]))));
    skipTo(Number((await outcome(w.a, w.rid)).finalAtMs) + 100);
    let got;
    for (const stop = Date.now() + 25000; Date.now() < stop; await wait(250)) {
      got = await standing(w.a, w);
      if (got.state === 'ACCEPTED') break;
      if (w.b.pickPulls(w.rid).runs > pulled) break;   // kanban #5839: the settlement's own pull ran again (bookResync) and took nothing new
    }
    const facts = { seenAtA: !!w.a.round.stakeSeen(late.eid), seenAtB: !!w.b.round.stakeSeen(late.eid), askedClose, askedAfter, state: got.state, why: String(got.why || '').slice(0, 200) };
    console.log('  FACTS:', JSON.stringify(facts));
    if (w.b.pickPulls(w.rid).runs > pulled) assert.ok(askedAfter > 0, `seat b's settlement pull never asked seat a for ${lateHex}`);
    // DECIDED 2026-11-14 (kanban #2529, "each seat verifies itself"): seat b never verified the pick's locks before its own door closed, so it
    // does not take them on seat a's word - it does not hold the pick as staked. (Left open: with 2 seats and the pick held at one, the two
    // tables differ and this market does not settle by 2-of-2 - the cost of never taking one seat's word.)
    assert.equal(facts.seenAtB, false, `seat b took a pick's locks after its own door closed, on its peer's word: ${JSON.stringify(facts)}`);
    assert.equal(facts.seenAtA, true);
  } finally { globalThis.fetch = realFetch; await w.close(); }
});
