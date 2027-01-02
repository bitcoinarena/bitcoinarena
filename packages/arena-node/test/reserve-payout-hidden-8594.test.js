// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SIGNED PAYOUT ITS COORDINATOR SHOWS TO NOBODY (kanban #8594). Seven seats are the guardians of FED (5 of 7); two more seats, OUT, are the guardians of LOW,
// which sorts before FED and gets its cover only later. The seat on turn, seats[0], signs and pays, and every message of it is dropped.
import { BODY_MOST } from '../src/body-read.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { trustedDealerSplit } from '../../arena-protocol/src/frost.js';
import { evenGroupSecret } from '../../arena-protocol/src/frost-bip340.js';
import { standDigestOf } from '../src/reserve-payout-stands.js';
import { RUN_OUT_BLOCKS, askDigestOf, nonceOf, createReservePayouts, planIdOf, PAYER_WAIT_BLOCKS, PLAN_EXPIRY_BLOCKS } from '../src/reserve-payout.js';
import { openStore } from '../src/store.js';
import { world, curve, rand, FED, NODE_KEYS, DEAL, KEY, PROPOSAL } from './reserve-payout-fixture.js';

const LOW = 'a1'.repeat(32);
const LOW_SECRET = evenGroupSecret(0x7654321n, curve), LOW_DEAL = trustedDealerSplit({ secret: LOW_SECRET.secret, max: 2, min: 2, coefficients: [55n], curve }), LOW_KEY = LOW_DEAL.groupPublicKey;
const OUT = [21, 22].map((n) => { const secret = new Uint8Array(32).fill(n); return { secret, me: toHex(schnorr.getPublicKey(secret)) }; }).sort((a, b) => (a.me < b.me ? -1 : 1));
const OUT_KEYS = OUT.map((o) => o.me);

/** `gate`, read anew at every use: hide(rec, i) - that message of seat i reaches nobody; holdTx - the coordinator keeps its signed transaction back;
 *  noShare - no guardian of FED gives its share; ports[fed] false - nobody can read that federation; stopped - the federations that stand HALTED or CLOSED. */
function hidden() {
  const gate = { hide: (rec, i) => i === 0, holdTx: false, noShare: false, ports: {}, stopped: new Set() }, said = [], lowRows = [];
  const portAt = (i) => async (fed) => { if (gate.ports[fed] === false) return null;
    if (gate.noGateway && fed === FED) return { ...w.port, gateways: async () => ({ ...(await w.port.gateways()), gateways: [] }) };
    return i !== 0 ? w.port : { ...w.port, settle: async (x) => { if (gate.holdTx && x.signature) throw new Error('kept back'); return w.port.settle(x); } }; };
  const sayOf = (i) => (rec) => { const lost = !!gate.hide(rec, i); said.push({ i, rec, lost }); if (!lost) w.seats.forEach((o, j) => { if (j !== i) o.inbox.push(structuredClone(rec)); }); };
  const low = (i) => ({ members: OUT_KEYS, key: LOW_KEY, needed: 2, signer: i < 7 ? null : { id: i - 6, share: LOW_DEAL.shares[i - 7].share },
    peers: i < 7 ? [] : w.seats.filter((_, j) => j >= 7 && j !== i).map((o) => ({ commit: (x) => o.api.commit(x), share: (x) => o.api.share(x) })) });
  const high = (i) => ({ members: NODE_KEYS, key: KEY, needed: 5, signer: i < 7 ? { id: i + 1, share: DEAL.shares[i].share } : null,
    peers: i >= 7 ? [] : w.seats.filter((_, j) => j < 7 && j !== i).map((o) => ({ commit: (x) => o.api.commit(x), share: async (x) => (gate.onAsk && await gate.onAsk(x, i, o), gate.noShare || (gate.down && gate.down(w.seats.indexOf(o), i)) ? { ok: false, why: 'down' } : o.api.share(x)) })) });
  const seat = (i) => ({ reserveRows: (fed) => (fed === LOW ? lowRows : [...w.reserveRows, ...w.state.kept.filter((k) => k.seat === i).map((k) => k.row)]),
    portOf: portAt(i), broadcast: sayOf(i), stopped: (fed) => gate.stopped.has(fed), guardians: () => new Map([[LOW, low(i)], [FED, high(i)]]) });
  const dbs = [];
  const w = world({ more: (i) => ({ ...seat(i), db: (dbs[i] = openStore(':memory:')) }) });
  let tip = null;
  const open = (i) => createReservePayouts({ db: dbs[i], me: i < 7 ? NODE_KEYS[i] : OUT_KEYS[i - 7], heightNow: () => tip, curve, random: rand, network: 'testnet4', sign: (d) => schnorr.sign(d, i < 7 ? SECRET(i) : OUT[i - 7].secret),
    passed: () => w.state.passed, payRequest: w.lnurl.payRequest, invoiceFor: w.lnurl.invoiceFor, payeeFor: w.lnurl.payeeFor, invoiceProof: (q) => w.lnurl.invoiceProof(q), ...seat(i) });
  for (const i of [7, 8]) { dbs[i] = openStore(':memory:'); w.seats.push({ me: OUT_KEYS[i - 7], inbox: [], api: open(i) }); }
  const pass = async (from, to, who = () => true) => { const out = []; for (let h = from; h <= to; h += 2) { tip = h;
    for (let i = 0; i < 9; i++) if (who(i)) out.push(...await w.seats[i].api.round({ height: h })); await w.deliver(); } return out; };
  const donate = (tag = 'e1', msat = 150000000, verifiedMs = Date.now()) => { const r = { outpoint: `${tag.repeat(32)}:0`, amountMsat: String(msat), verifiedMs };
    w.fed.contracts.set(r.outpoint, { key: toHex(LOW_KEY), msat: BigInt(msat), expiration: 0, spent: false }); lowRows.push(r); return r; };
  const stands = (i) => { try { return dbs[i].prepare('SELECT * FROM reserve_payout_stands ORDER BY attempt').all().map((r) => ({ ...r, signers: JSON.parse(r.signers), asks: JSON.parse(r.asks), plan: JSON.parse(r.plan) })); } catch { return []; } };
  const states = () => w.seats.map((s) => { const r = s.api.stateOf(PROPOSAL); return r ? `${r.state} ${r.federation.slice(0, 2)}` : null; });
  return { ...w, gate, said, lowRows, dbs, open, pass, donate, stands, states };
}
const SECRET = (i) => { for (let n = 1; n <= 7; n++) { const sk = Uint8Array.from({ length: 32 }, (_, j) => (j === 31 ? n : 9)); if (toHex(schnorr.getPublicKey(sk)) === NODE_KEYS[i]) return sk; } return null; };

test('a) the coordinator signs, pays and tells nobody: a lower federation that covers the proposal later does not pay it again', async () => {
  const w = hidden();
  await w.pass(500, 500);
  assert.equal(w.fed.payments.length, 1, 'the hidden attempt paid');
  assert.ok(w.said.some((x) => x.i === 0 && x.lost), 'and its coordinator\'s messages were dropped');
  w.donate();
  await w.pass(502, 600);
  assert.equal(w.fed.payments.length, 1);
  for (const i of [7, 8]) { const [s] = w.stands(i);
    assert.equal(s.signers.length, 4, 'four co-signers'); assert.ok(!s.signers.some((x) => x.from === NODE_KEYS[0]));
    assert.equal(s.asks[0].from, NODE_KEYS[0], 'and the coordinator\'s signed ask: 5 of 7'); assert.equal(s.stood, 1); }
});

test('a) the same with the signed transaction kept back until the lower federation had its time', async () => {
  const w = hidden();
  w.gate.holdTx = true;
  await w.pass(500, 500);
  assert.equal(w.fed.submits.length, 0);
  w.donate();
  await w.pass(502, 540, (i) => i >= 7);   // the other guardians of FED plan nothing meanwhile
  const before = w.fed.payments.length;
  w.gate.holdTx = false;
  await w.pass(542, 542, (i) => i === 0);
  await w.pass(544, 600);
  assert.equal(w.fed.payments.length, 1);
  assert.equal(before, 0, 'the lower federation waits');
});

const only = (...is) => (i) => is.includes(i), OUTSIDE = only(7, 8);
/** The signed attempt of FED that stands at the outside seats, its transaction not handed in, and LOW able to pay. */
async function stood() {
  const w = hidden(); w.gate.holdTx = true;
  await w.pass(500, 500);
  for (const i of [7, 8]) assert.equal(w.stands(i)[0].stood, 1);
  w.donate();
  return w;
}
const spend = (w, outpoint) => { w.fed.contracts.get(outpoint).spent = true; };
const paidBy = (w) => w.fed.submits.length;

test('b) one co-signer and the coordinator\'s ask may both cheat: the lower federation pays', async () => {
  const w = hidden(); w.gate.holdTx = true; w.gate.hide = (rec, i) => i === 0 || (i < 7 && !(rec.cosigned && rec.cosigned.signers.every((s) => s.from === NODE_KEYS[1])));
  await w.pass(500, 500);
  const [s] = w.stands(7); assert.ok(s && s.signers.length === 1); assert.equal(s.stood, 0);
  w.donate(); await w.pass(502, 520, OUTSIDE);
  assert.equal(w.fed.payments.length, 1);
});

test('b) a plan heard without its co-signers binds for its 432 blocks and no longer', async () => {
  const w = hidden(); w.gate.holdTx = true; w.gate.hide = (rec) => !!rec.cosigned;
  await w.pass(500, 500); w.donate();
  await w.pass(502, 500 + PAYER_WAIT_BLOCKS - 2, OUTSIDE); assert.equal(w.fed.payments.length, 0);
  await w.pass(500 + PAYER_WAIT_BLOCKS, 500 + PAYER_WAIT_BLOCKS + 20, OUTSIDE); assert.equal(w.fed.payments.length, 1);
});

/** What each guardian of FED said of one signed attempt, its own signature alone, and a world that has heard nothing. */
async function heard() {
  const a = hidden(); a.gate.holdTx = true; await a.pass(500, 500);
  const by = (k) => a.said.filter((x) => x.rec.cosigned && x.rec.cosigned.signers.some((s) => s.from === k)).map((x) => x.rec)[0];
  const msgs = NODE_KEYS.map((k) => { const m = by(k); return m && { cosigned: { ...structuredClone(m.cosigned), signers: m.cosigned.signers.filter((s) => s.from === k) } }; }).filter(Boolean);
  return { msgs, b: hidden() };
}

test('b) one guardian never counts twice: not as signer, not as asker and signer', async () => {
  const { msgs, b } = await heard(), api = b.seats[7].api, row = () => b.stands(7)[0];
  assert.equal(msgs.length, 5); assert.equal(msgs[0].cosigned.signers[0].from, NODE_KEYS[0], 'the coordinator signs too');
  const ask = msgs[1].cosigned.asks[0]; assert.equal(ask.from, NODE_KEYS[0]);
  await api.learn({ cosigned: { ...msgs[1].cosigned, signers: Array(5).fill(msgs[1].cosigned.signers[0]) } });
  assert.equal(row().signers.length, 1); assert.equal(row().stood, 0);
  for (const m of [msgs[0], msgs[1]]) await api.learn({ cosigned: { ...m.cosigned, asks: [ask] } });
  assert.equal(row().signers.length, 2); assert.equal(row().asks[0].from, NODE_KEYS[0]); assert.equal(row().stood, 0, 'two guardians, one of them as asker and as signer: both may cheat');
  await api.learn(msgs[2]); assert.equal(row().stood, 1, 'three of 5 of 7: one of them at least is honest');
});

test('c) a signature shown for another attempt, proposal or federation, or with a changed plan, is refused', async () => {
  const { msgs, b } = await heard(), api = b.seats[7].api, c = msgs[1].cosigned, OTHER = 'bb'.repeat(32);
  b.state.passed.push({ ...b.state.passed[0], id: OTHER });
  const as = (x, plan = {}) => { const p = { ...c.plan, ...plan }; return { cosigned: { ...c, ...x, plan: p, planId: planIdOf(p) } }; };
  const cases = { proposal: as({ proposal: OTHER }), 'proposal and plan': as({ proposal: OTHER }, { proposal: OTHER }), attempt: as({ attempt: c.attempt + 1 }), 'attempt and plan': as({ attempt: c.attempt + 1 }, { attempt: c.attempt + 1 }),
    federation: as({ federation: LOW }), 'federation and plan': as({ federation: LOW }, { federation: LOW }), plan: { cosigned: { ...c, plan: { ...c.plan, paymentHash: 'cc'.repeat(32) } } }, 'plan and id': as({}, { paymentHash: 'cc'.repeat(32) }) };
  for (const [name, m] of Object.entries(cases)) { const r = await api.learn(m); assert.equal(r.ok, false, name); assert.deepEqual(b.stands(7), [], name); }
  assert.equal((await api.learn(msgs[1])).ok, true, 'control: unchanged it is kept');
});

test('d) an unread federation holds; stopped and unread it lets go; read again before another paid it holds again', async () => {
  const w = hidden(); w.gate.holdTx = true;
  await w.pass(500, 500);
  w.gate.ports[FED] = false; const gift = w.donate(); await w.pass(502, 560, OUTSIDE);
  assert.equal(w.fed.payments.length, 0, 'unread: it holds');
  w.lowRows.length = 0; w.gate.stopped.add(FED); await w.pass(412 + 150, 570, OUTSIDE);   // let go, and nobody can pay yet
  w.gate.ports[FED] = true; w.lowRows.push(gift); await w.pass(572, 620, OUTSIDE);
  assert.equal(w.fed.payments.length, 0, 'stopped but read: it holds');
  w.gate.ports[FED] = false; await w.pass(622, 760, OUTSIDE);
  assert.equal(w.fed.payments.length, 0, 'not read for less than a day: it holds');
  const end = Number(w.stands(7)[0].plan.expiration) + RUN_OUT_BLOCKS; await w.pass(762, Math.max(790, end + 20), OUTSIDE);
  assert.equal(w.fed.payments.length, 1, 'stopped and unread: let go');
});

test('f) a co-signer restarted before it announced says it after the start', async () => {
  const w = hidden(); w.gate.holdTx = true; w.gate.hide = (rec, i) => i === 0 || ([1, 3, 4].includes(i) && !!rec.cosigned);
  await w.pass(500, 500);
  const said = () => w.said.filter((x) => x.i === 1 && x.rec.cosigned && !x.lost).length;
  assert.equal(said(), 0); assert.equal(w.stands(7)[0].stood, 0);
  w.dbs[1].exec('DELETE FROM reserve_payout_stands');   // it stopped between its share and its word
  w.seats[1].api = w.open(1); w.gate.hide = (rec, i) => [0, 3, 4].includes(i);
  await w.pass(502, 502, only(1));
  assert.ok(said() >= 1); assert.equal(w.stands(7)[0].stood, 1);
});

test('f) a dropped message is said again', async () => {
  const w = hidden(); w.gate.holdTx = true; w.gate.hide = (rec, i) => i < 7;
  await w.pass(500, 500); assert.deepEqual(w.stands(7), []);
  w.gate.hide = (rec, i) => i === 0;
  await w.pass(502, 504); for (const i of [7, 8]) assert.equal(w.stands(i)[0].stood, 1);
});

for (const at of [0, -1]) test(`g) an attempt whose ${at ? 'last' : 'first'} input something unknown spent lets go after three passes that read it`, async () => {
  const w = await stood(), refunds = w.stands(7)[0].plan.refunds; assert.ok(refunds.length > 1);
  spend(w, refunds.at(at).outpoint);
  await w.pass(502, 504, OUTSIDE); assert.equal(paidBy(w), 0, 'two passes');
  w.gate.ports[FED] = false; await w.pass(506, 520, OUTSIDE); assert.equal(paidBy(w), 0, 'unread passes count for nothing');
  w.gate.ports[FED] = true; await w.pass(522, 524, OUTSIDE); assert.equal(paidBy(w), 0, 'and the count began anew');
  await w.pass(526, 540); assert.equal(w.fed.payments.length, 1);
  w.gate.holdTx = false; await w.pass(542, 542 + 2 * PLAN_EXPIRY_BLOCKS); assert.equal(w.fed.payments.length, 1, 'and its own guardians pay no second time');
});

test('g) while every input is there it holds, and a transaction that lands then is the one payment', async () => {
  const w = await stood();
  await w.pass(502, 1100, OUTSIDE); assert.equal(paidBy(w), 0);
  w.gate.holdTx = false; await w.pass(1102, 1102, only(0)); await w.pass(1104, 1130, OUTSIDE);
  assert.ok(w.fed.payments.length <= 1); assert.ok(w.fed.submits.every((x) => x.refunds > 1), 'nothing out of the lower federation');
});

test('h) an honest round: one payment, and nothing is bound after PAID', async () => {
  const w = hidden(); w.gate.hide = () => false;
  await w.pass(500, 506); w.donate(); await w.pass(508, 560);
  assert.equal(w.fed.payments.length, 1); assert.deepEqual(w.states(), Array(9).fill('PAID b1'));
  w.state.passed.push({ ...w.state.passed[0], id: 'bb'.repeat(32), decidableAt: 560 }); await w.pass(562, 580);
  assert.equal(w.fed.payments.length, 2, 'the next proposal is paid'); assert.equal(w.seats[0].api.stateOf('bb'.repeat(32)).federation, LOW);
});

test('h) an attempt that expired unsigned frees the proposal', async () => {
  const w = hidden(); w.gate.hide = () => false; w.gate.noShare = true;
  await w.pass(500, 500 + PLAN_EXPIRY_BLOCKS - 2, only(0, 7, 8)); assert.equal(w.fed.payments.length, 0);   // one coordinator: each one in its turn gives its own share
  for (const i of [7, 8]) assert.deepEqual(w.stands(i).filter((s) => s.stood).map((s) => [s.attempt, s.signers.length]), []);
  w.gate.noShare = false; await w.pass(500 + PLAN_EXPIRY_BLOCKS, 500 + 3 * PLAN_EXPIRY_BLOCKS);
  assert.equal(w.fed.payments.length, 1);
});

// what one guardian can make of the plan before the others announce it
const made = (w, i, plan, more = {}) => { const c = { proposal: PROPOSAL, attempt: 0, federation: FED, planId: planIdOf(plan), plan };
  return { cosigned: { ...c, signers: [{ from: NODE_KEYS[i], sig: toHex(schnorr.sign(standDigestOf({ ...c, from: NODE_KEYS[i] }), SECRET(i))) }], asks: [], ...more } }; };

test('i) a plan padded before the co-signers announce it is not taken, and their word still goes out', async () => {
  const w = hidden(), own = w.gate.hide, answers = []; w.gate.holdTx = true;
  w.gate.hide = (rec, i) => own(rec, i) || JSON.stringify(rec).length > BODY_MOST;
  const given = new Set();
  w.gate.onAsk = async (x, i, o) => { if (i !== 0 || x.kind !== 'tx' || given.has(o.me)) return; given.add(o.me);
    const m = made(w, 0, { ...w.seats[0].api.stateOf(PROPOSAL).plan, junk: '' }); m.cosigned.plan.junk = 'x'.repeat(BODY_MOST - 50 - JSON.stringify(m).length);
    answers.push((await o.api.learn(m)).ok); };
  await w.pass(500, 500); w.donate();
  assert.ok(answers.length >= 4); assert.ok(answers.every((ok) => !ok), 'a plan with a field it does not have');
  assert.equal(w.stands(7)[0].stood, 1);
  await w.pass(502, 502, (i) => i >= 7); w.gate.holdTx = false; await w.pass(504, 504, (i) => i === 0 || i >= 7);
  assert.equal(w.fed.payments.length, 1);
});

test('i2) a plan that is none is refused, and the seat goes on', async () => {
  const w = hidden(), api = w.seats[7].api, good = { proposal: PROPOSAL, federation: FED, nonce: toHex(nonceOf(PROPOSAL, 0)) };
  const row = { outpoint: `${'ab'.repeat(32)}:0`, amountMsat: '1' };
  for (const plan of [{ ...good, refunds: [null] }, { ...good, refunds: [{}] }, { ...good, refunds: [{ ...row, more: 1 }] }, { ...good, refunds: [row], lnurl: { a: 1 } }, { ...good, refunds: [row], lnurl: 'x'.repeat(5000) }]) {
    const r = await api.learn(made(w, 0, plan)); assert.equal(r.ok, false, JSON.stringify(plan).slice(0, 80)); }
  assert.deepEqual(w.stands(7), []); await api.round({ height: 500 });
  assert.equal((await api.learn(made(w, 0, { ...good, refunds: [row] }))).ok, true, 'control');
});

test('k) a stopped federation that still works and could not be read once holds its attempt', async () => {
  const w = hidden(); w.gate.holdTx = true; await w.pass(500, 500); w.donate(); w.gate.stopped.add(FED);
  await w.pass(502, 502, OUTSIDE); w.gate.ports[FED] = false; await w.pass(504, 504, OUTSIDE);
  assert.equal(w.fed.payments.length, 0); w.gate.ports[FED] = true; w.gate.holdTx = false;
  await w.pass(506, 506, (i) => i === 0 || i >= 7); await w.pass(508, 560, OUTSIDE); assert.equal(w.fed.payments.length, 1);
});

test('l) two guardians down, one co-signs the second coordinator only: the second ask is told too', async () => {
  const w = hidden(); w.gate.holdTx = true; w.gate.hide = (rec, i) => i === 1;
  w.gate.down = (j, i) => j === 5 || j === 6 || (i === 0 && j === 1);
  await w.pass(500, 500); await w.pass(502, 502, (i) => i === 1);
  const s = w.stands(7)[0]; assert.deepEqual(s.asks.map((a) => a.from).sort(), [NODE_KEYS[0], NODE_KEYS[1]].sort()); assert.equal(s.stood, 1);
});

for (const [name, change] of [['a further key in a refund row', (p) => { p.refunds[0].more = 1; }], ['a number for a string', (p) => { p.amountSats = Number(p.amountSats); }], ['a field the id names and a funding plan has not', (p) => { p.to = 'x'; }], ['a kind that is empty', (p) => { p.kind = ''; }]])
  test(`m) nothing is signed of a plan the signers could not tell of: ${name}`, async () => {
    const w = hidden(); w.gate.holdTx = true; await w.pass(500, 500);
    const plan = structuredClone(w.seats[0].api.stateOf(PROPOSAL).plan), b = hidden(); change(plan);
    await b.pass(500, 500, only(1)); const ask = (x) => b.seats[1].api.commit({ plan: x, kind: 'tx', from: NODE_KEYS[0], sig: toHex(schnorr.sign(askDigestOf({ ask: 'commit', kind: 'tx', planId: planIdOf(x), txid: null, from: NODE_KEYS[0] }), SECRET(0))) });
    for (const [id, c] of w.fed.contracts) b.fed.contracts.set(id, structuredClone(c));
    const no = await ask(plan); assert.equal(no.ok, false); assert.match(no.why, /not a funding plan/);
  });

test('n) the coordinator and one co-signer say nothing: the other three are enough to hold it', async () => {
  const w = hidden(); w.gate.hide = (rec, i) => i <= 1; w.gate.down = (j) => j >= 5;
  await w.pass(500, 500); assert.equal(w.fed.payments.length, 1);
  assert.equal(w.stands(7)[0].signers.length, 3); assert.equal(w.stands(7)[0].stood, 1);
  w.donate(); await w.pass(502, 600, (i) => i <= 1 || i >= 7); assert.equal(w.fed.payments.length, 1);
});

test('o) blocks in which nobody looked count for nothing: one failed read, a gap, one failed pass', async () => {
  const w = hidden(); w.gate.holdTx = true; await w.pass(500, 500); w.donate(); w.gate.stopped.add(FED);
  await w.pass(502, 502, OUTSIDE); w.gate.ports[FED] = false; await w.pass(504, 504, OUTSIDE);
  await w.pass(706, 708, OUTSIDE); assert.equal(w.fed.payments.length, 0);
});

test('p) an attempt that never landed holds until its contract has run out, in a federation that is read', async () => {
  const w = hidden(); w.gate.holdTx = true; await w.pass(500, 500); w.donate();
  const end = Number(w.stands(7)[0].plan.expiration); assert.ok(end > 500);
  w.gate.stopped.add(FED); w.gate.noGateway = true;
  await w.pass(502, end + RUN_OUT_BLOCKS - 2, OUTSIDE); assert.equal(w.fed.payments.length, 0, 'its transaction may still pay');
  w.fed.height = end - 1; await w.pass(end + RUN_OUT_BLOCKS, end + RUN_OUT_BLOCKS + 10, OUTSIDE); assert.equal(w.fed.payments.length, 0, 'the federation stood still: by its own count the contract runs');
  w.fed.height = end;
  await w.pass(end + RUN_OUT_BLOCKS + 12, end + RUN_OUT_BLOCKS + 32, OUTSIDE); assert.equal(w.fed.payments.length, 1, 'run out, no gateway for a day: the next federation pays');
});
