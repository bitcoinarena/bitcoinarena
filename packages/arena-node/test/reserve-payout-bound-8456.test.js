// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE PROPOSAL IS PAID BY ONE FEDERATION (kanban #8456): which one while another cannot be read, and after an attempt that expired. The seats of these worlds
// are the guardians of FED; LOW sorts before it, HIGH and TOP after it, and their own guardians are only heard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { PAYOUT, planIdOf, recordDigestOf, nonceOf } from '../src/reserve-payout.js';
import { world, FED, NODE_KEYS, DEAL, KEY, GW, LNURL, PROPOSAL } from './reserve-payout-fixture.js';

const LOW = 'a1'.repeat(32), HIGH = 'c1'.repeat(32), TOP = 'd1'.repeat(32);
const SECRET = new Uint8Array(32).fill(7), OTHER = toHex(schnorr.getPublicKey(SECRET));   // the one guardian of each other federation: always its turn
const row = (tag, msat, verifiedMs = 1) => ({ outpoint: `${tag.repeat(32)}:0`, amountMsat: String(msat), verifiedMs });

// `others`: federation -> { rows, port (false: none), needed, key }, read anew at every ask; `gate.shares` false: no co-signer gives a share
function several(others, { rows } = {}) {
  const gate = { shares: true };
  const w = world({ ...(rows ? { rows } : {}), more: (i) => ({
    reserveRows: (fed) => (fed === FED ? [...w.reserveRows, ...w.state.kept.filter((k) => k.seat === i).map((k) => k.row)] : (others[fed] || {}).rows || []),
    portOf: async (fed) => (fed !== FED && others[fed].port === false ? null : w.port),
    guardians: () => new Map([...Object.entries(others).map(([fed, o]) => [fed, { members: [OTHER], key: o.key === undefined ? KEY : o.key, needed: o.needed === undefined ? 1 : o.needed, signer: null, peers: [] }]),
      [FED, { members: NODE_KEYS, key: KEY, needed: 5, signer: { id: i + 1, share: DEAL.shares[i].share },
        peers: w.seats.filter((_, j) => j !== i).map((o) => ({ commit: (x) => o.api.commit(x), share: async (x) => (gate.shares ? o.api.share(x) : { ok: false, why: 'down' }) })) }]]),
  }) });
  const store = (r) => w.fed.contracts.set(r.outpoint, { key: toHex(KEY), msat: BigInt(r.amountMsat), expiration: 0, spent: false });
  const pass = async (from, to) => { const said = []; for (let h = from; h <= to; h += 2) { for (const s of w.seats) said.push(...await s.api.round({ height: h })); await w.deliver(); } return said; };
  // a PLANNED record the guardian of `fed` signs, over `inputs`
  const heard = async (fed, inputs, attempt = 0) => {
    const plan = { proposal: PROPOSAL, federation: fed, reserveKey: toHex(KEY), lnurl: LNURL, amountSats: '70000', invoiceMsat: '70000000', contractMsat: '70072000', changeMsat: '0',
      refunds: inputs.map((r) => ({ outpoint: r.outpoint, amountMsat: r.amountMsat })), invoice: 'lntb1', paymentHash: fed.slice(0, 62) + String(10 + attempt), gatewayUrl: GW.url, gatewayPk: GW.modulePublicKey, expiration: '1144',
      nonce: toHex(nonceOf(PROPOSAL, attempt)), ...(attempt ? { attempt: String(attempt) } : {}) };
    const rec = { proposal: PROPOSAL, planId: planIdOf(plan), federation: fed, state: PAYOUT.PLANNED, plan, from: OTHER };
    rec.sig = toHex(schnorr.sign(recordDigestOf(rec), SECRET));
    return Promise.all(w.seats.map((s) => s.api.learn(rec)));
  };
  const states = () => w.seats.map((s) => { const r = s.api.stateOf(PROPOSAL); return r ? `${r.state} ${r.federation.slice(0, 2)}` : null; });
  return { ...w, gate, store, pass, heard, states };
}
const all = (x) => Array(7).fill(x);

test('a lower federation that cannot be read and holds enough is waited for; once it is read and short, the higher one pays', async () => {
  const low = { rows: [row('e1', 70000000)], port: false }, w = several({ [LOW]: low });
  const said = await w.pass(500, 516);
  assert.equal(w.fed.payments.length, 0);
  assert.equal(w.fed.invoiceAsks, 0, 'no invoice is asked for while it waits');
  assert.ok(said.length && said.every((x) => /not decided this pass.*a1a1a1a1: no port/.test(x.why)), JSON.stringify(said[0]));
  low.rows = []; low.port = true;
  await w.pass(518, 524);
  assert.equal(w.fed.payments.length, 1);
});

test('a lower federation with no key here is waited for; one whose rows are under the amount, or with too few guardians, is not', async () => {
  for (const [low, paid] of [[{ rows: [], key: null }, 0], [{ rows: [row('e1', 69999999)], port: false }, 1], [{ rows: [row('e1', 150000000)], needed: null }, 1], [{ rows: [row('e1', 150000000)], needed: null, port: false }, 1]]) {
    const w = several({ [LOW]: low });
    await w.pass(500, 508);
    assert.equal(w.fed.payments.length, paid, JSON.stringify(low));
  }
});

test('a plan its signers checked goes on, and so does a next attempt after it expired, though the lower federation covers the proposal by then', async () => {
  for (const back of [504, 530]) {
    const low = { rows: [] }, w = several({ [LOW]: low });
    w.gate.shares = false;
    await w.pass(500, 502);
    assert.deepEqual(w.states(), all('PLANNED b1'));
    low.rows = [row('e1', 150000000)];
    await w.pass(504, back);
    assert.equal(w.fed.payments.length, 0);
    w.gate.shares = true;
    await w.pass(back + 2, back + 40);
    assert.equal(w.fed.payments.length, 1, `shares back at ${back}`);
    assert.deepEqual(w.states(), all('PAID b1'));
  }
});

test('after an attempt of the higher federation expired, a lower one that covers the proposal only now does not pay it, until the higher one cannot any more', async () => {
  const there = row('f1', 150000000), high = { rows: [there] }, w = several({ [HIGH]: high }, { rows: [] });
  w.store(there);
  await w.pass(500, 500);
  assert.ok((await w.heard(HIGH, [there])).every((x) => x.ok));
  const mine = row('01', 150000000, Date.now()); w.store(mine); w.reserveRows.push(mine);
  await w.pass(502, 540);
  assert.deepEqual(w.states(), all('EXPIRED c1'));
  assert.equal(w.fed.payments.length, 0, 'the expired attempt\'s transaction may still land');
  high.rows = [];   // its reserves are gone by this seat's rows: no attempt of it can land
  await w.pass(542, 556);
  assert.equal(w.fed.payments.length, 1);
});

test('a plan of a third federation does not take the place of the attempt a proposal is bound to', async () => {
  const there = row('f1', 150000000), top = row('f2', 150000000), w = several({ [HIGH]: { rows: [there] }, [TOP]: { rows: [top] } }, { rows: [] });
  w.store(there); w.store(top);
  await w.pass(500, 500);
  await w.heard(HIGH, [there]);
  assert.ok((await w.heard(TOP, [top], 1)).every((x) => !x.ok), 'while it is planned');
  await w.pass(502, 520);
  assert.ok((await w.heard(TOP, [top], 1)).every((x) => !x.ok), 'after it expired');
  assert.deepEqual(w.states(), all('EXPIRED c1'));
});

test('a stray plan of a higher federation does not hold the proposal: the lower one that covered it all along pays after it expired', async () => {
  const there = row('f1', 150000000);
  for (const inputs of [[there], [row('f9', 150000000)]]) {   // reserves it has, and made-up ones
    const w = several({ [HIGH]: { rows: [there] } });
    w.store(there);
    await w.seats[6].api.round({ height: 500 });   // the height is known; the turn is another seat's
    assert.ok((await w.heard(HIGH, inputs)).every((x) => x.ok));
    assert.deepEqual(w.states(), all('PLANNED c1'));
    await w.pass(502, 560);
    assert.equal(w.fed.payments.length, 1, inputs[0].outpoint.slice(0, 2));
  }
});

test('with its cover new here, the lower federation takes no heard plan for a stray one', async () => {
  const there = row('f1', 150000000), w = several({ [HIGH]: { rows: [there] } }, { rows: [] });
  w.store(there);
  const mine = row('01', 150000000, Date.now()); w.store(mine); w.reserveRows.push(mine);
  await w.seats[6].api.round({ height: 500 });
  assert.ok((await w.heard(HIGH, [there])).every((x) => x.ok));
  await w.pass(502, 560);
  assert.equal(w.fed.payments.length, 0);
  assert.deepEqual(w.states(), all('EXPIRED c1'));
});

test('a heard plan this seat cannot judge holds the proposal for three days, not for good, however often its guardian repeats it; while its federation cannot be read, until it is', async () => {
  const there = row('f1', 150000000);
  for (const port of [true, false]) {
    const high = { rows: [there], port: true }, w = several({ [HIGH]: high }, { rows: [] });
    w.store(there);
    const mine = row('01', 150000000, Date.now() - 3600 * 1000); w.store(mine); w.reserveRows.push(mine);   // kept here an hour: no stray by it
    await w.seats[6].api.round({ height: 500 });
    await w.heard(HIGH, [there]);
    high.port = port;
    for (let h = 502, n = 1; h < 920; h += 14) { await w.pass(h, h + 12); await w.heard(HIGH, [there], n++); }
    await w.pass(922, 930);
    assert.equal(w.fed.payments.length, 0, 'within the wait');
    await w.pass(932, 980);
    if (!port) { assert.equal(w.fed.payments.length, 0, 'it may have paid'); high.port = true; await w.pass(982, 1010); }
    assert.equal(w.fed.payments.length, 1, `port ${port}`);
    assert.deepEqual(w.states(), all('PAID b1'));
  }
});

test('a stray plan heard while the lower federation could not be read is judged at a later pass', async () => {
  const there = row('f1', 150000000), w = several({ [HIGH]: { rows: [there] } });
  w.store(there);
  await w.seats[6].api.round({ height: 500 });
  const fees = w.port.fees; w.port.fees = async () => { throw new Error('down'); };
  assert.ok((await w.heard(HIGH, [there])).every((x) => x.ok));
  w.port.fees = fees;
  await w.pass(502, 560);
  assert.equal(w.fed.payments.length, 1);
});

test('a lower federation that is never read, or has no key, and may cover the proposal holds the payment until it is read', async () => {
  for (const low of [{ rows: [row('e1', 70000000)], port: false }, { rows: [], key: null }]) {
    const w = several({ [LOW]: low });
    await w.pass(900, 930); await w.pass(932, 2010);
    assert.equal(w.fed.payments.length, 0);
  }
});

{
const there = row('f1', 150000000);
for (const [name, over] of [
  ['control: the real input', {}],
  ['control: a made-up input', { refunds: [{ outpoint: `${'f9'.repeat(32)}:0`, amountMsat: '150000000' }] }],
  ['an outpoint that is no outpoint', { refunds: [{ outpoint: 'zz:0', amountMsat: '150000000' }] }],
  ['an outpoint without an index', { refunds: [{ outpoint: 'f9'.repeat(32) + ':x', amountMsat: '150000000' }] }],
  ['a made-up input with an amount that is no number', { refunds: [{ outpoint: `${'f9'.repeat(32)}:0`, amountMsat: 'x' }] }],
  ['a made-up input and a reserve key that is no key', { refunds: [{ outpoint: `${'f9'.repeat(32)}:0`, amountMsat: '150000000' }], reserveKey: 'zz' }],
]) test(`one guardian's word, ${name}: let go after the wait`, async () => {
  const w = several({ [HIGH]: { rows: [there] } }, { rows: [] });
  w.store(there);
  const mine = row('01', 150000000, Date.now() - 3600 * 1000); w.store(mine); w.reserveRows.push(mine);
  await w.seats[6].api.round({ height: 500 });
  await w.heard(HIGH, [there], 0, over);
  await w.pass(502, 930);
  assert.equal(w.fed.payments.length, 0, 'within the wait');
  await w.pass(932, 1400);
  assert.equal(w.fed.payments.length, 1);
});
}
