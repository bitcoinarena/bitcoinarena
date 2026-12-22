// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5969 (spec/tla/updown-window, OrderPage P2, P3): the tab closes after three seats hold an order's locks. Prints what a leader makes of the order
// and what each seat's return door says once the round is VOID; an order all seven hold stands beside it. Run as few-seats-event.probe.js; it measures.
import { test } from 'node:test';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5969', outcomes: [...UP_DOWN_OUTCOMES],
  marketTerms: { nodeFeeBps: 50, donationBps: 50, question: 'Is BTC/USD up?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n, sourceRule: 'median of test feeds' } });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book', stakeExpiryBlocks: Number(process.env.EXPIRY || 500) };
const B = 500, player = (n) => ({ ...LOSER, name: `p5969-${n}`, key: b32(0xb0 + n), worldSecret: b32(0) }), cents = (c) => ({ price: BigInt(c) * 1000n });

test('#5969 an order three of seven seats hold', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const rid = toHex(w.rid), say = (what, x) => console.log(`  MEASURED ${what}: ${JSON.stringify(x)}`);
  const holders = (e) => w.nodes.filter((d) => d.round.stakeLock(e.eid)).length;
  try {
    const all = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: cents(60) });
    const few = await lockAndPlay({ ...w, nodes: w.nodes.slice(0, 3) }, player(1), { noMarks: true, pick: NO, order: cents(60) });
    await wait(12000);   // time for any hand-on between the seats
    say('seats that hold the lock: the first order, the second', [holders(all), holders(few)]);
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const got = await w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k);
    say('the batch', { ok: got.ok, certified: got.certified, holds: (got.orderIds || []).map((x) => (x === toHex(few.eid) ? 'the second' : 'the first')), why: got.why });
    const door = async (e) => Promise.all(w.nodes.map(async (d) => { const r = await fetch(`http://127.0.0.1:${d.port}/forfeit?round=${rid}&entry=${toHex(e.eid)}`); return `${r.status} ${r.status === 200 ? '' : (await r.text()).trim().slice(0, 150)}`; }));
    skipTo(Number(w.c.entryCloseMs) + 600000 + 40000); await wait(1000);
    say('return door, 40 s past the deadline, the order seven hold', await door(all));
    say('return door, the order three hold', await door(few));
    skipTo(Number(w.c.entryCloseMs) + 3 * 3600000); await wait(3000);
    say('three hours after the close, the order three hold', await door(few));
  } finally { await w.close(); }
});
