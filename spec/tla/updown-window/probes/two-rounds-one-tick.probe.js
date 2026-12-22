// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5969, #5843 (spec/tla/updown-window, BatchTurn): the same seven seats serve two rounds. The seats' own batch timer runs (server.js orderBatchTick:
// one batch number, one round after the other, each lead awaited). Every lead in the OTHER round is made to last LEAD_MS; two crossing orders wait in OURS.
// Prints which turns in ours were led and when the two orders filled. LEAD_MS=0 is the control. FIRST=other | ours: which round the walk meets first.
// Run it from packages/arena-node/test (a copy there): node --test --test-timeout=60000 two-rounds-one-tick.probe.js. It measures.
import { test } from 'node:test';
import { lockRound, openLockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, skipBy, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const LEAD_MS = Number(process.env.LEAD_MS || 0), FIRST = process.env.FIRST || 'other', WATCH_MS = Number(process.env.WATCH_MS || 15000);
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5969', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const B = 500, player = (n) => ({ ...LOSER, name: `p5969-${n}`, key: b32(0xb0 + n), worldSecret: b32(0) }), cents = (c) => ({ price: BigInt(c) * 1000n });

test(`#5969 two rounds, one timer: leads of ${LEAD_MS} ms in the other round, walked first: ${FIRST}`, { timeout: 58000 }, async () => {
  const say = (what, x) => console.log(`  MEASURED ${what}: ${JSON.stringify(x)}`);
  const one = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  try {
    const two = await openLockRound(one, { stakeMsat: 10_000n, round: ROUND, endMs: Number(one.endMs) + 60000 });
    const [low, high] = [one, two].sort((x, y) => (toHex(x.rid) < toHex(y.rid) ? -1 : 1)), [other, ours] = FIRST === 'other' ? [low, high] : [high, low];
    skipTo(Math.max(Number(one.c.committeeTimeMs), Number(two.c.committeeTimeMs)) + 100);
    skipBy((B - ((testNow() - Date.now()) % B)) % B);   // the timer fires on the wall clock's half seconds: the seats' clock has the same ones
    const leads = [], t0 = Date.now();
    for (const [i, d] of one.nodes.entries()) {
      const lead = d.orderBook.lead.bind(d.orderBook);
      d.orderBook.lead = async (rid, k, o) => {
        const mine = toHex(rid) === toHex(ours.rid), at = Date.now(), got = await lead(rid, k, o);
        if (!mine && LEAD_MS) await wait(Math.max(0, LEAD_MS - (Date.now() - at)));
        leads.push({ seat: i + 1, round: mine ? 'ours' : 'other', k, at: at - t0, behind: Math.round(at + (testNow() - Date.now()) - (k + 1) * B), ms: Date.now() - at, certified: !!got.certified, why: got.why ? String(got.why).slice(0, 90) : undefined });
        return got;
      };
    }
    await lockAndPlay(other, player(2), { noMarks: true, pick: YES, order: cents(40) });
    await wait(2000);
    const up = await lockAndPlay(ours, player(0), { noMarks: true, pick: YES, order: cents(60) }), down = await lockAndPlay(ours, player(1), { noMarks: true, pick: NO, order: cents(60) }), placed = Date.now();
    let filled = null;
    const has = (e) => { const p = one.nodes[0].orderBook.ledger(ours.rid).positions.get(toHex(e.eid)); return !!p && p.shares[0] + p.shares[1] > 0n; };
    while (filled === null && Date.now() - placed < WATCH_MS) { if (has(up) && has(down)) filled = Date.now() - placed; else await wait(50); }
    const mine = leads.filter((x) => x.round === 'ours' && x.at + t0 >= placed - B), turns = Math.floor((Math.min(Date.now(), placed + WATCH_MS) - placed) / B);
    say('the two orders of ours', filled === null ? `not filled in ${WATCH_MS} ms` : `filled after ${filled} ms`);
    say('cutoffs passed since they were placed, turns taken in ours', [turns, mine.length]);
    say('begun this long after the cutoff', mine.map((x) => x.behind)); say('what those said', [...new Set(mine.map((x) => (x.certified ? 'certified' : x.why || 'nothing to batch')))]);
    say('leads in the other round', leads.filter((x) => x.round === 'other').map((x) => x.ms));
  } finally { await one.close(); }
});
