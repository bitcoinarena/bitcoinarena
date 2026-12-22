// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5969 (spec/tla/updown-window, MarketOutcome M5): the attestation reaches HOLDERS seats in the last seconds before the market's deadline, the
// hand-on to the others lands only after it, and one seat is dead. Prints each seat's state and what its settlement and its return door say.
// HOLDERS=3 DEAD=none | holder | other. Run it from packages/arena-node/test (a copy there):
// node --test --test-timeout=60000 late-result-dead-seat.probe.js. It asserts nothing about the outcome: it measures.
import { test } from 'node:test';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const HOLDERS = Number(process.env.HOLDERS || 3), DEAD = process.env.DEAD || 'holder';
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5969', outcomes: [...UP_DOWN_OUTCOMES],
  marketTerms: { nodeFeeBps: 50, donationBps: 50, question: 'Is BTC/USD up?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n, sourceRule: 'median of test feeds' } });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book', stakeExpiryBlocks: 500 };
const B = 500, player = (n) => ({ ...LOSER, name: `p5969-${n}`, key: b32(0xb0 + n), worldSecret: b32(0) }), cents = (c) => ({ price: BigInt(c) * 1000n });

test(`#5969 the result at ${HOLDERS} seats before the deadline, dead: ${DEAD}`, { timeout: 58000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  const rid = toHex(w.rid), realFetch = globalThis.fetch, seats = [...w.nodes], name = (d) => `seat ${seats.indexOf(d) + 1}`;
  const say = (what, x) => console.log(`  MEASURED ${what}: ${JSON.stringify(x)}`), url = (d, p) => `http://127.0.0.1:${d.port}${p}`;
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  let cut = true;   // the hand-on between the seats does not get through yet
  globalThis.fetch = (u, o = {}) => (cut && o.method === 'POST' && new URL(String(u)).pathname === '/outcome' ? Promise.reject(new Error('cut')) : realFetch(u, o));
  const doors = async (what, e) => say(what, await Promise.all(w.nodes.map(async (d) => { const r = await realFetch(url(d, `/forfeit?round=${rid}&entry=${toHex(e.eid)}`)); return `${name(d)} ${r.status} ${r.status === 200 ? '' : (await r.text()).trim().slice(0, 110)}`; })));
  const states = async (what) => say(what, await Promise.all(w.nodes.map(async (d) => { const o = await (await realFetch(url(d, `/outcome?round=${rid}`))).json(); return `${name(d)} ${o.market || o.state}`; })));
  try {
    const up = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: cents(60) }), down = await lockAndPlay(w, player(1), { noMarks: true, pick: NO, order: cents(60) });
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const got = await w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k);
    say('the batch of the two crossing orders', { certified: got.certified, orders: (got.orderIds || []).length });
    await closeRound(w, { window: false });
    const deadline = Number(w.c.entryCloseMs) + 600000;
    skipTo(deadline - 3000);
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs };
    const bytes = encodeAttestation({ ...body, signatures: UPDOWN.attestors.slice(0, 2).map((a) => attestorSign(a, body)) });
    const post = (d) => Promise.race([realFetch(url(d, `/outcome?round=${rid}`), { method: 'POST', body: bytes }).then((r) => r.status), wait(900).then(() => 'taken, still handing on')]);
    say('posted before the deadline', await Promise.all(seats.slice(0, HOLDERS).map(post)));
    if (DEAD !== 'none') { const d = DEAD === 'holder' ? seats[0] : seats[6]; w.nodes.splice(w.nodes.indexOf(d), 1); await d.close(); say('dead', name(d)); }
    await states('before the deadline');
    skipTo(deadline + 1000); cut = false;
    await wait(6000);   // the seats' own hand-on posts again every 2 s
    await states('6 s into the 30 s of grace');
    skipTo(deadline + 31000); await states('after the grace');
    skipTo(deadline + 100000); await states('100 s after the deadline');
    const settle = async (what) => say(what, await Promise.all(w.nodes.map(async (d) => { const s = await d.settlements.settle(w.rid).catch((e) => ({ why: e.message })); return `${name(d)} ${s.state || ''} ${String(s.why || '').slice(0, 130)}`; })));
    await settle('the settlement');
    await doors('the return door, the winner\'s order', up); await doors('the return door, the loser\'s order', down);
    skipTo(Number(w.c.entryCloseMs) + 3 * 3600000); await wait(500);
    await settle('three hours after the close, the settlement'); await doors('three hours after the close, the return door, the winner\'s order', up);
  } finally { globalThis.fetch = realFetch; await w.close(); }
});
