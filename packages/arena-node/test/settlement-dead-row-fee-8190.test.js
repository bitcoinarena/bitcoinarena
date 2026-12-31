// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #8190: a claimed FEE lock is gone while the stake locks stand. recordSubmit refuses the dead settlement and writes only STAKE locks as
// gone, so the next build claims the same fee lock and is the same txid. A seat does not sign and submit that txid again and again.
// The winner stays unpaid here: NOT cured by this (open card #fee-lock-gone).
process.env.ARENA_DONATION_NETWORK = 'regtest'; process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, standing, closeRound } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, wait, WINNER, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { assumeAssigned } from './assignment.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
const key = (o) => `${toHex(o.txid)}:${o.outIdx}`;
const text = (x) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v));

for (const whose of ['winner', 'loser'])
  test(`p42, 7 seats, the ${whose}'s fee lock gone: the dead settlement is not signed and sent again and again`, { timeout: 150000 }, async () => {
    const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
    const submits = []; let last = null;
    // the seat whose settlement went to the federation is named by its own port
    const serves = Array.from({ length: 7 }, (_, i) => async (memory, o) => {
      const own = Object.create(o.stakeLocks);
      own.settle = (a) => { if (a.signature) last = i; return o.stakeLocks.settle(a); };
      const { serve } = await import('../src/server.js');
      return serve(memory, { ...o, stakeLocks: own });
    });
    const w = await lockRound({ n: 7, port, endMs: testNow() + 600000, serves,
      serveOpts: { donationSets: [TEST_DONATION_SET_KEYS_REGTEST], finality: { everyMs: 500 }, audit: { h2hEveryMs: 0, everyMs: 0 } },
      round: { protocolVersion: 42, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients) } });
    try {
      skipTo(Number(w.c.committeeTimeMs) + 20);
      const l1 = await lockAndPlay(w, { ...LOSER, name: 'l1', key: b32(0x71) });
      port.height += 10;
      const l2 = await lockAndPlay(w, { ...LOSER, name: 'l2', key: b32(0x72) });
      const win = await lockAndPlay(w, WINNER, { address: true });
      const stakes = new Set([l1, l2, win].map((x) => key(x.outpoint)));
      const real = port.settle;
      let gone = null;
      port.settle = async (a) => {
        if (!a.signature) return real(a);
        if (!gone) {
          const of = text(whose === 'winner' ? win : l1);
          gone = a.claims.map((c) => key(c.outpoint)).find((k) => !stakes.has(k) && of.includes(k.split(':')[0]));
          assert.ok(gone, `the ${whose}'s fee lock is claimed`);
          port.locks.delete(gone);
        }
        const seat = last; const r = await real(a);
        submits.push({ seat, said: r.accepted ? 'accepted' : r.error });
        return r;
      };
      await closeRound(w);
      // 60 s of the test's clock, only the seats' own timers
      for (const stop = Date.now() + 60000; Date.now() < stop;) await wait(2000);
      const rows = w.nodes.map((d) => d.round.lockSettlement(w.rid));
      const bySeat = w.nodes.map((_, i) => submits.filter((s) => s.seat === i).length);
      console.log('FEE', whose, JSON.stringify({ submits: submits.length, bySeat, rows: rows.map((r) => r && r.state).join(), why: String((rows.find(Boolean) || {}).why || '').slice(0, 200) }));
      assert.ok(submits.length >= 1, 'the settlement was submitted');
      assert.ok(bySeat.every((n) => n <= 2), `at most 2 signed submits by a seat: ${bySeat.join()}`);
      // the confirm count ends: no seat has a confirm timer waiting for this round
      const waiting = w.nodes.filter((d) => d.settlements.planRetries.get(`confirm:${toHex(w.rid)}:pending`)).length;
      assert.equal(waiting, 0, 'no seat goes on asking');
      const held = rows.filter(Boolean);
      assert.ok(held.length && held.every((r) => r.state === 'REFUSED' && /it can never land: /.test(r.why)), `rows REFUSED with the why: ${held.map((r) => `${r.state} ${String(r.why).slice(0, 80)}`).join(' | ')}`);
      // AS IT IS TODAY, not cured here (#fee-lock-gone): nothing landed, the winner is unpaid
      assert.equal(port.accepted.size, 0, 'nothing landed');
    } finally { try { await w.close(); } catch { /* closed */ } }
  });
