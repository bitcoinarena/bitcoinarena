// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5969, #5843 (spec/tla/updown-window, BatchTurn): where a long lead comes from. The same seven seats serve two rounds. In the OTHER one batch was
// signed by four seats and refused by three (STUCK=1): it lapsed, neither certified nor void, and every later lead of that round asks about it again. No lead is
// stretched. SLOW_MS: SLOW_SEATS seats (1) answer every /batch-... request of the others this late (0: none). Then two crossing orders are placed in OURS.
// Prints how long the leads in the other round took, and when our two orders filled. FIRST=other | ours: which round the seats' walk meets first.
// Run it from packages/arena-node/test (a copy there): node --test --test-timeout=60000 stuck-batch-other-round.probe.js. It measures.
import { test } from 'node:test';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, skipBy, testNow } from './test-clock.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const STUCK = process.env.STUCK !== '0', SLOW_MS = Number(process.env.SLOW_MS || 0), SLOW_SEATS = Number(process.env.SLOW_SEATS || 1), FIRST = process.env.FIRST || 'other', WATCH_MS = Number(process.env.WATCH_MS || 15000);
// the slow seat, seen from the others: its answer to a batch request comes late, or not within the asker's own limit
let slowPorts = [];
const plain = globalThis.fetch;
globalThis.fetch = async (u, o = {}) => {
  if (slowPorts.some((p) => String(u).includes(`:${p}/batch`))) await new Promise((r, no) => {
    const t = setTimeout(r, SLOW_MS), s = o.signal; if (!s) return;
    const end = () => { clearTimeout(t); no(s.reason || new Error('aborted')); };
    if (s.aborted) end(); else s.addEventListener('abort', end, { once: true });
  });
  return plain(u, o);
};
const { lockRound, openLockRound, lockAndPlay } = await import('./lock-round-fixture.js');
const { NEXTBLOCK } = await import('../../nextblock/plugin/nextblock.js');
const { testAttestedGame } = await import('./plugins/sign.js');
const { TEST_DONATION_SET_KEYS_REGTEST } = await import('../../arena-protocol/src/test-donation-set-keys-regtest.js');
const { donationSetId } = await import('../../arena-protocol/src/donation.js');
const { YES, NO } = await import('../../arena-protocol/src/order-book.js');
const { UP_DOWN_OUTCOMES } = await import('../../arena-protocol/src/up-down.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5969', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const B = 500, player = (n) => ({ ...LOSER, name: `p5969-${n}`, key: b32(0xb0 + n), worldSecret: b32(0) }), cents = (c) => ({ price: BigInt(c) * 1000n });

test(`#5969 a stuck batch in the other round: ${STUCK}, ${SLOW_SEATS} seat(s) ${SLOW_MS} ms late, walked first: ${FIRST}`, { timeout: 58000 }, async () => {
  const say = (what, x) => console.log(`  MEASURED ${what}: ${JSON.stringify(x)}`);
  const one = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  try {
    const two = await openLockRound(one, { stakeMsat: 10_000n, round: ROUND, endMs: Number(one.endMs) + 60000 });
    const [low, high] = [one, two].sort((x, y) => (toHex(x.rid) < toHex(y.rid) ? -1 : 1)), [other, ours] = FIRST === 'other' ? [low, high] : [high, low];
    const order = (w) => { const c = w.c.nodes.map(toHex); return one.nodes.map((d) => c.indexOf(toHex(d.round.pubkey))); };
    say('the seats\' places in ours and in the other', [order(ours), order(other)]);
    skipTo(Math.max(Number(one.c.committeeTimeMs), Number(two.c.committeeTimeMs)) + 100);
    skipBy((B - ((testNow() - Date.now()) % B)) % B);
    const leads = [], t0 = Date.now();
    for (const [i, d] of one.nodes.entries()) {
      const lead = d.orderBook.lead.bind(d.orderBook), accept = d.orderBook.accept.bind(d.orderBook);
      d.orderBook.lead = async (rid, k, o) => {
        const mine = toHex(rid) === toHex(ours.rid), at = Date.now(), got = await lead(rid, k, o);
        leads.push({ seat: i + 1, round: mine ? 'ours' : 'other', at, behind: Math.round(at + (testNow() - Date.now()) - (Number(k) + 1) * B), ms: Date.now() - at, certified: !!got.certified,
          why: got.why ? String(got.why).slice(0, 110) : undefined, left: (got.decided || []).map((x) => x.state).join() });
        return got;
      };
      // three seats refuse the other round's sets: as seats that verified the order's locks after the cutoff do
      if (STUCK && i >= 4) d.orderBook.accept = (rid, record, o) => (toHex(rid) === toHex(other.rid) && (record.orders || []).length ? { ok: false, status: 409, why: 'its locks came after the cutoff here (probe)' } : accept(rid, record, o));
    }
    if (STUCK) {
      await lockAndPlay(other, player(2), { noMarks: true, pick: YES, order: cents(40) });
      await wait(3500);
      say('the stuck batch at the seats', one.nodes.map((d) => d.orderBook.db.prepare('SELECT k, certificate IS NOT NULL AS c FROM market_batches WHERE round_id = ?').all(Buffer.from(other.rid)).map((r) => (r.c ? 'certified' : 'signed')).join() || 'none'));
      skipBy(11000);   // it lapses
      await wait(1500);
    }
    if (SLOW_MS) slowPorts = one.nodes.slice(7 - SLOW_SEATS).map((d) => d.port);
    await wait(1000);
    const up = await lockAndPlay(ours, player(0), { noMarks: true, pick: YES, order: cents(60) }), down = await lockAndPlay(ours, player(1), { noMarks: true, pick: NO, order: cents(60) }), placed = Date.now();
    let filled = null;
    const has = (e) => { const p = one.nodes[0].orderBook.ledger(ours.rid).positions.get(toHex(e.eid)); return !!p && p.shares[0] + p.shares[1] > 0n; };
    while (filled === null && Date.now() - placed < WATCH_MS) { if (has(up) && has(down)) filled = Date.now() - placed; else await wait(50); }
    const since = leads.filter((x) => x.at >= placed - B), mine = since.filter((x) => x.round === 'ours'), rest = since.filter((x) => x.round === 'other');
    say('the two orders of ours', filled === null ? `not filled in ${WATCH_MS} ms` : `filled after ${filled} ms`);
    say('turns taken in ours, [seat, begun this long after the cutoff]', mine.map((x) => [x.seat, x.behind])); say('what those said', [...new Set(mine.map((x) => (x.certified ? 'certified' : x.why || 'nothing to batch')))]);
    say('leads in the other round, ms', rest.map((x) => x.ms)); say('what those left', [...new Set(rest.map((x) => x.left || x.why || 'nothing'))]);
  } finally { slowPorts = []; await one.close(); }
});
