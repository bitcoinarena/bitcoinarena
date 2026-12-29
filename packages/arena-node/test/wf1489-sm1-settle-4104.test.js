// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4104 (#1489 state audit sm1-settle-1 of 2026-12-04; renamed: wf1489-sm1-settle-1 is an older, unrelated test): A GATEWAY'S LATE CLAIM OF AN EXPIRED SEND, WHILE ITS RE-SEND IS IN FLIGHT, LEAVES THE SEND SENDING FOR GOOD.
// Attempt 0 of a send went to a gateway that did not answer; past the contract's expiration the seats agree attempt 1 through the next
// gateway (PLANNED). Before attempt 1's re-send lands, attempt 0's gateway claims its contract with the preimage (LNv2 lets a gateway
// claim until the refund is taken, expiration or not): the recipient is paid, the federation holds the gateway's claim (send-claimed).
// The re-send is refused (input spent). The next pass reads attempt 1 as FUNDING with its input gone - contractFate GONE - and marks it
// SENDING "went in before" (a contract that never existed); the gateway is asked to pay a contract that is not there, every pass, for
// good; expired() reads GONE, so no attempt 2 either. Attempt 0 stays SENDING: the payment the federation proves is never recorded.
// Safe: once the federation holds the gateway's claim of a send's contract, that send ends PAID (its preimage is in the claim).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockPort, TWO_GATEWAYS } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { WinningsSend } from '../src/winnings-send.js';
import { HOSTED } from './plugins/hosted.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const RID = b32(0x11), ENTRY = b32(0x21), PREIMAGE = b32(0x41), SETTLED = 'b0'.repeat(32), RESEND = 'c1'.repeat(32);
const BUILT = { txid: SETTLED, claimPk: Uint8Array.from([2, ...b32(5)]), named: false, plan: { payouts: [{ sent: { paymentHash: toHex(sha256(PREIMAGE)) } }] } };

/** One seat with a send whose attempt 0 is SENDING and whose attempt 1 is agreed, over a federation that holds a gateway's claim of attempt 0 (or none). */
function seat({ claimed = true, attempt1 = 'PLANNED' } = {}) {
  const round = new Round(openStore(':memory:'), () => 1_790_000_000_000, { plugins: HOSTED });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 1)').run(RID, Buffer.from('round'));
  round.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 1)').run(ENTRY, RID, Buffer.from('entry'));
  round.putWinnings({ entryId: ENTRY, roundId: RID, owedMsat: 1000n, state: 'OWED', why: 'the round is FINAL' });
  round.lockSettlement = () => ({ state: 'ACCEPTED', txid: SETTLED });
  for (const attempt of [0, 1]) round.putSendPlan({ entryId: ENTRY, roundId: RID, attempt, address: 'w@pay.example', invoice: `inv${attempt}`, paymentHash: toHex(sha256(PREIMAGE)),
    invoiceMsat: 1000n, payoutMsat: 1000n, owedMsat: 1000n, gatewayUrl: `http://gw${attempt}`, gatewayPk: '02' + 'cd'.repeat(32), expiration: 900, why: 'agreed' });
  round.markSend({ entryId: ENTRY, attempt: 0, state: 'SENDING', txid: SETTLED, outIdx: 0, why: 'asked' });
  if (attempt1 === 'FUNDING') round.markSend({ entryId: ENTRY, attempt: 1, state: 'FUNDING', txid: RESEND, outIdx: 0, why: 'handed to the guardians, who refused it: its input was spent' });
  const asked = [];
  const port = {
    status: async () => ({ blockCount: 1000, stored: null }),
    sendClaimed: async (at) => (claimed && toHex(at.txid) === SETTLED ? { claimed: true, preimage: PREIMAGE } : { claimed: false }),
    settle: async ({ signature }) => ({ txid: RESEND, message: '00'.repeat(32), ...(signature ? { accepted: false, error: 'its input is spent' } : {}) }),
    send: async ({ gateway }) => { asked.push(gateway); return { sent: false, why: 'nothing to pay from' }; },
  };
  const sender = new WinningsSend({ round, port, curve: {}, random: () => b32(1), peersFor: () => [] });
  sender.sign = async () => ({ ok: true, signature: new Uint8Array(64) });
  return { pass: () => sender.sendAll(RID, BUILT), asked, winnings: () => round.winnings(ENTRY).state, states: () => round.sendAttemptsOf(RID).map((r) => r.state) };
}

for (const attempt1 of ['PLANNED', 'FUNDING']) test(`one seat: the gateway claimed attempt 0 while attempt 1 is ${attempt1}: the send is PAID and no gateway is asked again`, async () => {
  const s = seat({ attempt1 });
  for (let pass = 0; pass < 3; pass++) await s.pass();
  assert.deepEqual({ states: s.states(), winnings: s.winnings(), asked: s.asked }, { states: ['PAID', attempt1], winnings: 'PAID', asked: [] });
});

test('one seat, control: with no claim at the federation nothing is called PAID', async () => {
  const s = seat({ claimed: false });
  await s.pass();
  assert.ok(!s.states().includes('PAID'));
  assert.equal(s.winnings(), 'OWED');
});

const WALKER = { ...LOSER, name: 'walker', key: b32(0x21) };

test('two seats: a send whose expired contract the gateway claimed while its re-send was in flight ends PAID', async () => {
  const port = lockPort();
  // BOTH GATEWAYS DOWN (kanban #4330 step 3): each share's attempt 0 goes through the first seated gateway of its own order (ruling #4359)
  port.gatewayDown = new Set(TWO_GATEWAYS.map((g) => g.url));
  // A REAL GATEWAY PAYS ONLY A CONTRACT THE FEDERATION HOLDS (the fixture's pays any invoice it knows)
  const send = port.send.bind(port);
  port.send = async (a) => {
    if (a.auth && a.outpoint && !port.locks.has(`${toHex(a.outpoint.txid)}:${a.outpoint.outIdx}`)) {
      const said = await send({ ...a, auth: null });
      return { ...said, sent: false, why: 'the outgoing contract is not in the federation: nothing to pay from' };
    }
    return send(a);
  };
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250, winningsEveryMs: 300, donationSets: [TEST_DONATION_SET_REGTEST] } });
  try {
    await lockAndPlay(w, WALKER, { noMarks: true });
    await closeRound(w);
    const st = await untilSettled(w, 90000);
    assert.equal(st.state, 'ACCEPTED', st.why);
    const p = proposerOf(w);
    for (const stop = Date.now() + 30000; Date.now() < stop; await wait(250))
      if (p.round.sendPlansOf(w.rid).filter((r) => r.donation && r.state === 'SENDING').length === TEST_DONATION_SET_REGTEST.recipients.length) break;
    // the sweeps are held while the re-send is agreed; this test drives the proposer's passes itself
    const sendAll = new Map([w.a, w.b].map((d) => [d, d.winnings.sendAll.bind(d.winnings)]));
    for (const d of [w.a, w.b]) d.winnings.sendAll = async () => [];
    await wait(1000);
    const sends0 = p.round.sendPlansOf(w.rid).filter((r) => r.donation);
    assert.ok(sends0.length && sends0.every((r) => r.attempt === 0 && r.state === 'SENDING'), JSON.stringify(sends0.map((r) => [r.attempt, r.state])));
    const entryHex = toHex(sends0[0].entryId);

    // past attempt 0's expiration: the proposer proposes attempt 1 through the next gateway, its peer takes it
    port.height += 1500;
    const built = await p.settlements.message(w.rid);
    assert.ok(built.ok, built.why);
    const re = await p.winnings.proposeResend(w.rid, p.winnings.rowOf(w.rid, entryHex, 0), built);
    assert.ok(re.ok, re.why);
    assert.equal(p.winnings.rowOf(w.rid, entryHex).attempt, 1);

    // ...and attempt 0's gateway claims its expired contract with the preimage now (it paid the recipient late)
    const row0 = p.winnings.rowOf(w.rid, entryHex, 0);
    const at0 = await p.winnings.contractOf(w.rid, row0, built);
    const k0 = `${toHex(at0.txid)}:${at0.outIdx}`;
    assert.ok(port.locks.has(k0), 'attempt 0\'s contract is held before the claim');
    port.locks.delete(k0); port.claimedSends.add(k0);
    assert.equal((await port.sendClaimed(at0)).claimed, true, 'the federation holds the gateway\'s claim of attempt 0');

    // the proposer's passes go on (each sweep would)
    for (let i = 0; i < 6 && p.winnings.rowOf(w.rid, entryHex, 0).state !== 'PAID'; i++) { await sendAll.get(p)(w.rid, built); await wait(100); }
    const rows = p.round.sendAttemptsOf(w.rid).filter((r) => toHex(r.entryId) === entryHex).map((r) => ({ attempt: r.attempt, state: r.state, why: String(r.why).slice(0, 90) }));
    console.log('  MEASURED wf1489-sm1-settle-1:', JSON.stringify(rows));
    assert.ok(rows.some((r) => r.state === 'PAID'),
      `the federation holds the gateway's claim of attempt 0 (the recipient is paid), and no attempt of the send is PAID: ${JSON.stringify(rows)}`);
  } finally { await w.close(); }
});
