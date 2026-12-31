// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Protocol 42, seven whole seats, stock locks. One winner, two losers. L1 was locked 10 blocks before the others, so it runs out first: its player
// takes it back between the seats' signature and the landing. L2 still stands: the winner is paid from it, in one settlement. kanban #8190.
process.env.ARENA_DONATION_NETWORK = 'regtest'; process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockRound, lockAndPlay, standing, closeRound } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, wait, WINNER, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { assumeAssigned } from './assignment.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
const key = (o) => `${toHex(o.txid)}:${o.outIdx}`;

// SEVEN SEATS ON FILES, so one can be started again on its file and its port; `seen.seat` is the seat whose settlement went to the federation last
function seats(n, seen) {
  const dir = mkdtempSync(join(tmpdir(), 'c8190-'));
  const kept = [];
  const serves = Array.from({ length: n }, (_, i) => async (_memory, o) => {
    const port = Object.create(o.stakeLocks);
    port.settle = (a) => { if (a.signature) seen.seat = i; return o.stakeLocks.settle(a); };
    kept[i] = { ...o, stakeLocks: port };
    return serve(openStore(join(dir, `${i}.sqlite`)), kept[i]);
  });
  const restart = async (w, which) => {
    const at = new Map(which.map((i) => [i, w.nodes[i].port]));
    for (const i of which) await w.nodes[i].close();
    for (const i of which) { const d = await serve(openStore(join(dir, `${i}.sqlite`)), { ...kept[i], port: at.get(i) }); d.round.chainView = CLOCK.chainView(); w.nodes[i] = d; }
    for (const d of w.nodes) {
      const there = w.nodes.filter((o) => o !== d).map((o) => `http://127.0.0.1:${o.port}`);
      d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there;
    }
    for (const i of which) assumeAssigned(w.nodes[i].round, w.rid, w.c.nodes);
  };
  return { serves, restart };
}

// control: nothing leaves. before: L1 gone before the first build. race: L1 taken back while the signed settlement is on its way.
// n5: race, and the other seats' confirmSoon is used up by then. n6: as n5, and the asker and one peer are started again after the refusal.
for (const mode of ['control', 'before', 'race', 'n5', 'n6'])
  test(`p42, 7 seats, ${mode}: the winner is paid from the loser's lock that stands`, { timeout: 150000 }, async () => {
    const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
    const seen = { seat: null }, on = seats(7, seen);
    const w = await lockRound({ n: 7, port, endMs: testNow() + 600000, serves: on.serves,
      serveOpts: { donationSets: [TEST_DONATION_SET_KEYS_REGTEST], finality: { everyMs: 500 }, audit: { h2hEveryMs: 0, everyMs: 0 } },
      round: { protocolVersion: 42, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients) } });
    const F = { mode, submits: [] };
    try {
      skipTo(Number(w.c.committeeTimeMs) + 20);
      const l1 = await lockAndPlay(w, { ...LOSER, name: 'l1', key: b32(0x71) });
      port.height += 10;
      const l2 = await lockAndPlay(w, { ...LOSER, name: 'l2', key: b32(0x72) });
      const win = await lockAndPlay(w, WINNER, { address: true });
      const names = { [key(l1.outpoint)]: 'L1', [key(l2.outpoint)]: 'L2', [key(win.outpoint)]: 'W' };
      const goes = () => { port.height = l1.fields.expiration; port.locks.delete(key(l1.outpoint)); };   // run out, taken back by its own refund key
      const real = port.settle; let first = true, asker = null;
      port.settle = async (a) => {
        if (!a.signature) return real(a);
        const s = { seat: seen.seat, claims: a.claims.map((c) => names[key(c.outpoint)] || 'fee').join('+') }; F.submits.push(s);
        if (first && (mode === 'race' || mode === 'n5' || mode === 'n6')) {
          first = false; asker = seen.seat;
          // used up: the count is at its end, and a timer already waiting does not run
          if (mode === 'n5' || mode === 'n6') w.nodes.forEach((d, i) => {
            if (i === asker) return;
            d.settlements.planRetries.set(`confirm:${toHex(w.rid)}`, 60);
            for (const t of d.settlements.retryTimers) clearTimeout(t);
            d.settlements.retryTimers.clear();
          });
          goes();
        }
        const r = await real(a); s.said = r.accepted ? 'accepted' : r.error; return r;
      };
      if (mode === 'before') goes();
      await closeRound(w);
      let st = [];
      const read = async () => { st = await Promise.all(w.nodes.map(async (d) => { const s = await standing(d, w).catch(() => standing(d, w)); return `${s.state} ${String(s.why || '').slice(0, 230)}`; })); return st.some((s) => s.startsWith('ACCEPTED')); };
      if (mode === 'n6') {
        // the asker's row is REFUSED: it and one peer are started again before anything asks again (confirmSoon waits 2 s)
        let refused = false;
        for (const stop = Date.now() + 40000; Date.now() < stop && !refused;) { await wait(100); if (asker !== null) refused = (await standing(w.nodes[asker], w)).state === 'REFUSED'; }
        assert.ok(refused, 'the asker did not refuse its dead settlement');
        const peer = (asker + 1) % 7;
        F.rowsAtRestart = w.nodes.map((d) => { const r = d.round.lockSettlement(w.rid); return r ? r.state : '-'; }).join();
        await on.restart(w, [asker, peer]);
        F.restarted = [asker, peer];
        F.atRestart = F.submits.length;
        // #refuseDead kept the lock read gone on disk (putGoneStake): the restarted asker reads it
        assert.ok(w.nodes[asker].round.goneStakesOf(w.rid).includes(key(l1.outpoint)), 'the gone lock is kept on disk');
      }
      // race, n5 and n6: no test call asks another seat (a seat asked to settle() frees its own row without the doors). In race only the
      // seats' own timers run; in n5 and n6 the asker retries with its settle() (after n6's restart its timers are gone)
      // the asker is known only once the first signed settlement was sent: until then nothing is asked (kanban #8190)
      const own = mode === 'race' || mode === 'n5' || mode === 'n6';
      for (const stop = Date.now() + 40000; Date.now() < stop && !(await read());) {
        await wait(2000); skipTo(testNow() + 30000);
        if ((mode === 'n5' || mode === 'n6') && asker !== null) await w.nodes[asker].settlements.settle(w.rid).then((g) => { F.asked = `${g.state || ''} ${String(g.why || '').slice(0, 230)}`; }, (e) => { F.asked = `threw ${e.message}`; });
      }
      if (!own && !st.some((s) => s.startsWith('ACCEPTED'))) { F.asked = []; for (const d of w.nodes) F.asked.push(await d.settlements.settle(w.rid).then((g) => `${g.state || ''} ${String(g.why || '').slice(0, 230)}`, (e) => `threw ${e.message}`)); F.asked = [...new Set(F.asked)]; }
      F.rows = w.nodes.map((d) => { const r = d.round.lockSettlement(w.rid); return r ? r.state : '-'; }).join();
      await read(); F.states = [...new Set(st)]; F.l2Held = port.locks.has(key(l2.outpoint)); F.nSubmits = F.submits.length;
      const landed = port.settlements.filter((s, i) => F.submits[i] && F.submits[i].said === 'accepted');
      F.landed = [...new Set(landed.map((s) => s.claims.map((c) => names[key(c.outpoint)] || 'fee').join('+')))];
      F.landedTxids = port.accepted.size;
      const invoices = new Map(w.lnurl.issued.map((v) => [v.paymentHash, v.host]));
      F.payouts = landed.length ? landed[0].payouts.map((p) => `${p.sent ? invoices.get(p.sent.paymentHash) || 'sent' : 'contract'}:${p.msat}`) : [];
      F.stake = String(w.c.stakeMsat);
      const after = mode === 'n6' ? F.submits.slice(F.atRestart) : [];
      F.afterRestart = [...new Set(after.map((s) => s.claims))];
      F.submits = F.submits.slice(0, 6);
      // the winner's payout: the loser's lock(s) after the 10 % fee - two locks in control, the one that stands elsewhere
      const due = mode === 'control' ? 180000n : 90000n;
      F.winnerPaid = landed.length ? landed[0].payouts.filter((p) => BigInt(p.msat) === due).length : 0;
      console.log('ROWS', mode, F.rowsAtRestart || '', '|', F.rows);
      console.log('FACTS', JSON.stringify(F));
      assert.ok(F.states.some((s) => s.startsWith('ACCEPTED')) && !F.l2Held, `not settled: ${JSON.stringify(F.states)}`);
      assert.equal(F.landedTxids, 1, 'one settlement lands');
      assert.equal(F.winnerPaid, 1, `the winner's payout of ${due} msat, once`);
      assert.ok(F.states.some((s) => s.includes(`paid 1 qualifier(s) ${due} msat`)), `the winner reads ${due} msat`);
      if (mode === 'n6') assert.ok(after.length && after.every((s) => !s.claims.includes('L1')), 'every build after the restart is over the locks that stand');
    } catch (e) { console.log('FACTS at the end', JSON.stringify(F)); throw e; } finally { try { await w.close(); } catch { /* closed */ } }
  });
