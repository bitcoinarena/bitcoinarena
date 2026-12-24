// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5845 (devnet RPS pocket round 211cb9f3, 12-18): a winner whose entry went in under the wallet frame's round key read
// "No payout · No stake back: this tab keeps no lock for this round" the moment the round was final, the pending line went away, and the
// 1,800 sat came in only ~4 min later at the frame's next minute collect (its backoff 30 s x tries). The tab's own look runs on the session
// seed, which holds no key of a framed entry: its "none" is no answer for that round. Now the tab keeps the round open until the frame's
// collect answers, asks the frame at once when it sees the round final, and says the amount the frame credited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { framedRoundOf, noteFramedRound, collectFramedRound, framedSawFinal, framedHold, FRAMED_AFTER_FINAL_ASKS } from '../src/pocket-lobby.js';
import { walletFrameServer, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const RID = 'ab'.repeat(32);
const framedMap = () => ({ [`${RID}:0`]: { contractHex: '00', order: 0 }, [`${RID}:1`]: { contractHex: '01', order: 1 } });
const frame = (answers) => { const asked = []; return { asked, collect: async (c, o) => { asked.push([c, o]); return answers.shift() || { ok: true, collected: false }; } }; };

test('#5845 a framed round is found by its round and order', () => {
  const f = framedMap();
  assert.equal(framedRoundOf(f, RID, 0).contractHex, '00');
  assert.equal(framedRoundOf(f, RID.toUpperCase(), 1).contractHex, '01');
  assert.equal(framedRoundOf(f, RID, 2), null);
  assert.equal(framedRoundOf(null, RID, 0), null);
  assert.equal(framedRoundOf({ [`${RID}:0`]: 'x' }, RID, 0), null);
});

test('#6149 a join tried again keeps what the tab knows of the framed round: that its ticket was paid for', () => {
  const f = noteFramedRound(null, RID.toUpperCase(), 0, '00'), row = framedRoundOf(f, RID, 0);
  row.funded = true;
  assert.equal(noteFramedRound(f, RID, 0, '00'), f);
  assert.deepEqual(framedRoundOf(f, RID, 0), { contractHex: '00', order: 0, funded: true });
  assert.equal(framedRoundOf(f, RID, 0), row, 'the same row, which a collect may be waiting on');
  assert.deepEqual(framedRoundOf(noteFramedRound(f, RID, 1, '01'), RID, 1), { contractHex: '01', order: 1 }, 'another order of the round is its own');
});

test('#5845 the round is held open until the frame collects; final asks the frame at once, past its backoff; the amount is kept', async () => {
  const r = framedMap()[`${RID}:0`];
  const P = frame([{ ok: true, collected: false, why: 'nothing is owed yet' }, { ok: true, collected: true, creditedMsat: '1800000' }]);
  let now = 1000;
  await collectFramedRound(P, r, { nowMs: now });
  assert.equal(P.asked.length, 1);
  assert.equal(framedHold(r).state, 'hold', 'not collected yet: the tab keeps the round open and its pending line');
  // within the backoff nothing is asked
  now += 5000;
  assert.equal(await collectFramedRound(P, r, { nowMs: now }), null);
  assert.equal(P.asked.length, 1);
  // the tab's own look reads the round final: the backoff goes and the frame is asked on this look
  framedSawFinal(r);
  await collectFramedRound(P, r, { nowMs: now });
  assert.equal(P.asked.length, 2, 'asked at once when the round is final');
  const h = framedHold(r);
  assert.equal(h.state, 'collected');
  assert.equal(h.creditedMsat, 1800000n);
  assert.equal(r.done, true, 'the minute timer asks no more');
  assert.equal(await collectFramedRound(P, r, { nowMs: now + 600000 }), null);
});

test('#5845 a final answer of the frame with nothing collected releases the round (a lost round)', async () => {
  const r = framedMap()[`${RID}:0`];
  const P = frame([{ ok: true, collected: false, final: true, why: 'nothing owed' }]);
  framedSawFinal(r);
  await collectFramedRound(P, r, { nowMs: 0 });
  assert.equal(framedHold(r).state, 'released');
  assert.equal(r.done, true);
});

test('#5845 an older frame that never says final: released after a few asks past the final, still asked on its timer', async () => {
  const r = framedMap()[`${RID}:0`];
  const P = frame([]);
  let now = 0;
  await collectFramedRound(P, r, { nowMs: now });   // before final: no count toward the release
  framedSawFinal(r);
  for (let i = 0; i < FRAMED_AFTER_FINAL_ASKS; i++) {
    assert.equal(framedHold(r).state, 'hold');
    now += 700000;
    await collectFramedRound(P, r, { nowMs: now });
  }
  assert.equal(framedHold(r).state, 'released');
  assert.notEqual(r.done, true, 'a payout the frame still finds later is collected by its timer');
  // a refused or failing ask does not throw
  const bad = { collect: async () => { throw new Error('gone'); } };
  const r2 = framedMap()[`${RID}:1`];
  const got = await collectFramedRound(bad, r2, { nowMs: 0 });
  assert.equal(got.ok, false);
  assert.equal(framedHold(r2).state, 'hold');
});

test('#5845 two asks at once for one round go to the frame once', async () => {
  const r = framedMap()[`${RID}:0`];
  let release; const asked = [];
  const P = { collect: (c, o) => { asked.push([c, o]); return new Promise((res) => { release = () => res({ ok: true, collected: true, creditedMsat: '5' }); }); } };
  const a = collectFramedRound(P, r, { nowMs: 0 });
  const b = collectFramedRound(P, r, { nowMs: 0 });
  assert.equal(await b, null);
  release();
  await a;
  assert.equal(asked.length, 1);
  assert.equal(framedHold(r).state, 'collected');
});

test('#5845 the frame\'s collect says whether the round was final', async () => {
  const SEAT = 'https://seat1.testnet.example';
  const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n));
  const contract = { ...contractFor(seats, 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n };
  const hexContract = toHex(encodeRoundContract(contract));
  const mk = (got) => walletFrameServer({ nodes: [{ node: 'ab'.repeat(32), endpoint: SEAT }], parentOrigin: SEAT, wallet: { balanceMsat: async () => '0' },
    identity: { pubkey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, committeeOf: async () => null, verify: () => false, collect: async () => got });
  const ask = (f) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: 'collect', args: { contract: hexContract, order: 0 } }, SEAT);
  const lost = await ask(mk({ collected: false, creditedMsat: 0n, why: 'nothing owed', final: true }));
  assert.equal(lost.ok, true); assert.equal(lost.collected, false); assert.equal(lost.final, true);
  const early = await ask(mk({ collected: false, creditedMsat: 0n, why: 'nothing is owed yet' }));
  assert.equal(early.final, false);
  const page = readFileSync(new URL('../src/wallet-page.js', import.meta.url), 'utf8');
  assert.match(page, /final: !!look\.final/, 'the login page\'s collect says whether its look was final');
});

test('#5845 the node page keeps a framed round open and shows what the frame credited', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  // the minute timer runs the same per-round step
  assert.match(html, /window\.ARENA_POCKET_COLLECT = async[\s\S]{0,600}ARENACLIENT\.collectFramedRound\(/);
  // the newest and the older round paths ask the framed step before the tab's own collect and its "MARKED DONE"
  const newest = html.indexOf('const { look, held, LockClient: lcn } = await lookRound(newest);');
  assert.ok(newest > 0);
  const nf = html.indexOf('window.ARENA_FRAMED_LOOK(newest, look)', newest);
  assert.ok(nf > newest && nf < html.indexOf('ARENACLIENT.collectIntoPlayerWallet({ look, ...roundAsk(newest, lcn) })', newest), 'newest round: framed step first');
  const older = html.indexOf('const { look: lo, held: ho, LockClient: lco } = await lookRound(older);');
  const of = html.indexOf('window.ARENA_FRAMED_LOOK(older, lo)', older);
  assert.ok(older > 0 && of > older && of < html.indexOf('ARENACLIENT.collectIntoPlayerWallet({ look: lo, ...roundAsk(older, lco) })', older), 'older round: framed step first');
  // a held round returns before any markCollectDone; a collected one names the credited amount
  const fn = html.slice(html.indexOf('window.ARENA_FRAMED_LOOK = async'), html.indexOf('window.ARENA_FRAMED_LOOK = async') + 3000);
  assert.match(fn, /ARENACLIENT\.framedSawFinal\(/);
  assert.match(fn, /ARENACLIENT\.framedHold\(/);
  assert.match(fn, /markCollectDone\(/);
  assert.match(fn, /ARENA_ROUND_RESULT\(rec, Object\.assign\(\{\}, look, \{ payoutMsat: h\.creditedMsat/);
});
