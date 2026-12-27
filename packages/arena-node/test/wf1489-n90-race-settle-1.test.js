// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 n90-race-settle #1: A RESERVE PAYOUT'S ATTEMPT EXPIRES AT THE CO-SIGNERS WHILE ITS SIGNED TRANSACTION IS STILL OUT THERE.
// One guardian seat (seat 0, the turn's coordinator at the decision height) plans attempt 0 from the SECOND reserve output (planStands accepts
// any inputs that cover X), gathers the threshold signature over it and does not hand it in. The co-signers expire attempt 0 after
// PLAN_EXPIRY_BLOCKS (its inputs are unspent at the federation) and free its inputs; the next turn's honest guardian plans attempt 1 from
// the FIRST reserve output, and it pays. The withheld attempt-0 transaction still spends an unspent output, so seat 0 hands it in later and
// the federation takes it: one proposal, two contracts funded from the reserve.
// SAFE BEHAVIOUR: one proposal moves reserve money at most once - the next attempt spends the expired attempt's inputs (or the expiry is
// otherwise bound to the signed transaction), so the withheld signature can no longer land beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as rp from '../src/reserve-payout.js';
import { proposedExpiration } from '../../arena-protocol/src/winnings-send.js';
import { aggregate340 } from '../../arena-protocol/src/frost-bip340.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { world, PROPOSAL, curve, FED, KEY, NODE_KEYS, SECRET_OF, FEES, GW, LNURL } from './reserve-payout-fixture.js';

const { PAYOUT, planIdOf, nonceOf, askDigestOf, commitmentListOf, recordDigestOf, contractForInvoice, payoutAmounts } = rp;
const pass = async (w, heights) => { for (const h of heights) for (const s of w.seats) { try { await s.api.round({ height: h }); } catch { /* next */ } } await w.deliver(); };
const heights = (from, to) => Array.from({ length: (to - from) / 2 + 1 }, (_, k) => from + 2 * k);
const states = (w) => w.seats.map((s) => (s.api.stateOf(PROPOSAL) || {}).state || '-').join(',');

test('n90-1 a withheld signed attempt lands after the co-signers expired it and paid the next attempt: the reserve pays one proposal twice', async () => {
  const sess = { n: 40 };
  let w;
  // seat 0 (the attacker's modified seat) reads the second reserve output as its oldest: its own pick (a modified seat picks any inputs) is the second output
  w = world({ rows: [80000000n, 80000000n], amountSats: 70000n,
    more: (i) => ({ sessionsOf: () => ({ session: sess.n }), ...(i === 0 ? { reserveRows: () => w.reserveRows.map((r, k) => ({ ...r, verifiedMs: k === 1 ? 0 : r.verifiedMs })) } : {}) }) });
  const { settle } = w.port;
  const withheld = [];
  // seat 0 keeps its signed attempt 0 instead of handing it in (from the co-signers' side: no transaction ever appears)
  w.port.settle = async (a) => {
    if (a.signature && Buffer.from(a.nonce).toString('hex') === Buffer.from(rp.nonceOf(PROPOSAL, 0)).toString('hex')) { if (!withheld.length) withheld.push(a); return { accepted: false, error: 'not handed in' }; }
    return settle(a);
  };
  await pass(w, [500]);
  assert.equal(withheld.length, 1, `seat 0 gathered a threshold signature over attempt 0 (${states(w)})`);
  assert.equal(withheld[0].refunds.length, 1);
  const attempt0Input = `${Buffer.from(withheld[0].refunds[0].outpoint.txid).toString('hex')}:${withheld[0].refunds[0].outpoint.outIdx}`;
  for (const h of heights(502, 600)) { sess.n += 1; await pass(w, [h]); }
  console.log(`  n90-1 after the honest passes: ${states(w)}; ${w.fed.submits.length} transaction(s), ${w.fed.payments.length} payment(s); attempt 0 spends ${attempt0Input.slice(0, 8)}`);
  { const pl = w.seats[3].api.stateOf(PROPOSAL).plan; console.log(`  n90-1 paid plan: attempt ${pl.attempt || 0}, inputs ${pl.refunds.map((x) => x.outpoint.slice(0, 8)).join(',')}`); }
  // seat 0 now hands in the attempt-0 transaction it kept
  const late = await settle(withheld[0]);
  console.log(`  n90-1 the withheld attempt 0 handed in late: accepted=${late.accepted} ${late.error || ''}; ${w.fed.submits.length} transaction(s) for one proposal`);
  assert.equal(w.fed.submits.length, 1, `the reserve funded ${w.fed.submits.length} payout contracts for one proposal (the expired attempt's signed transaction landed beside the next attempt)`);
});

// kanban #6425 (audit #6135): a co-signer reads the attempts it signed, then waits on the federation and the payee's server before it writes the later attempt.
// A share of the expired attempt given in that time would stand beside the later one's.
async function laterAttempt({ race }) {
  let onProof = async () => {}, answers = (i) => i <= 4;               // the payee's LNURL server: which seat it answers now
  let w = null;
  const shut = { ok: false, why: 'no answer', status: 503 };
  w = world({ rows: [90000000n, 90000000n, 90000000n], amountSats: 70000n, more: (i) => ({ payRequest: async (...a) => (answers(i) ? w.lnurl.payRequest(...a) : shut),
    invoiceFor: async (...a) => (answers(i) ? w.lnurl.invoiceFor(...a) : shut), payeeFor: async (...a) => (answers(i) ? w.lnurl.payeeFor(...a) : shut), invoiceProof: async (q) => { await onProof(i); return w.lnurl.invoiceProof(q); } }) });
  const ME = NODE_KEYS[0], signAs = (d) => toHex(schnorr.sign(d, SECRET_OF.get(ME)));
  const ask = (a) => { const x = { ...a, from: ME }; return { ...x, sig: signAs(askDigestOf(x)) }; };
  await w.seats[6].api.round({ height: 500 });                       // sets the one chain's tip; not that seat's turn

  // ATTEMPT 0: seat 0 on its turn, over the LAST reserve output
  const invoiceMsat = 70000000n, contractMsat = contractForInvoice(invoiceMsat, GW.sendFeeDefault);
  const inv = await w.lnurl.invoiceFor(LNURL, invoiceMsat);
  const refunds = [{ outpoint: w.reserveRows[2].outpoint, amountMsat: w.reserveRows[2].amountMsat }];
  const plan = { proposal: PROPOSAL, federation: FED, reserveKey: toHex(KEY), lnurl: LNURL, amountSats: '70000', invoiceMsat: String(invoiceMsat), contractMsat: String(contractMsat),
    changeMsat: String(payoutAmounts({ inputs: refunds, contractMsat, fees: FEES }).changeMsat), refunds, invoice: inv.invoice, paymentHash: inv.paymentHash, gatewayUrl: GW.url,
    gatewayPk: GW.modulePublicKey, expiration: String(proposedExpiration(w.fed.height, GW)), nonce: toHex(nonceOf(PROPOSAL, 0)), verify: inv.verify };
  const planId = planIdOf(plan), signers = [0, 1, 2, 3, 4];
  const commitAll = async (kind, txid) => { const out = []; for (const i of signers) { const r = await w.seats[i].api.commit({ plan, kind, txid, ...ask({ ask: 'commit', kind, planId, txid }) }); assert.equal(r.ok, true, `setup ${kind}: ${r.why}`); out.push(r.commitment); }
    return out.sort((a, b) => a.id - b.id); };
  const shareOf = (i, kind, commitments) => w.seats[i].api.share({ planId, kind, commitments, ...ask({ ask: 'share', kind, planId, list: commitmentListOf(commitments) }) });
  const listTx = await commitAll('tx', null);
  const tx0 = { claimPk: KEY, claims: [], refunds: refunds.map((x) => ({ outpoint: { txid: fromHex(x.outpoint.split(':')[0]), outIdx: 0n }, amountMsat: BigInt(x.amountMsat) })), payouts: w.seats[0].api.payoutsOfRecord({ plan }), nonce: fromHex(plan.nonce) };
  const txid0 = (await w.port.settle(tx0)).message;
  // the invoice's auth of a transaction nobody submitted: given while the plan is only PLANNED
  const send0 = { gateway: GW.url, outpoint: { txid: fromHex(txid0), outIdx: 0n }, paymentHash: plan.paymentHash, amountMsat: contractMsat, expiration: BigInt(plan.expiration), claimPk: GW.modulePublicKey, refundPk: KEY, invoice: plan.invoice };
  const listAuth = await commitAll('auth', txid0), authShares = [];
  for (const i of signers) { const r = await shareOf(i, 'auth', listAuth); assert.equal(r.ok, true, `setup auth: ${r.why}`); authShares.push(r.share); }
  const auth = aggregate340({ commitments: listAuth, message: (await w.port.send(send0)).message, groupPublicKey: KEY, shares: authShares, curve }).signature;
  const rec = { ...w.seats[0].api.stateOf(PROPOSAL), from: ME };
  w.seats[0].down = true;

  // ATTEMPT 1: the next guardian on turn, 12 blocks later; a co-signer that asks for the proof is asked for its attempt-0 share at that moment
  const txShares = new Map([[1, (await shareOf(0, 'tx', listTx)).share]]), said = [];
  if (race) onProof = async (i) => { if (!signers.includes(i) || txShares.has(i + 1) || w.seats[i].api.stateOf(PROPOSAL)?.state === undefined) return;
    const r = await shareOf(i, 'tx', listTx); said.push(`${i}:${r.ok ? 'share' : r.why}`); if (r.ok) txShares.set(i + 1, r.share); };
  const why = new Set();
  answers = () => false;
  for (let h = 501; h <= 540 && !w.fed.payments.length; h++) {
    // on seat 0's next turn (514) the four hold the plan EXPIRED: seat 6 is told of attempt 0 now, so that it plans attempt 1 on its own turn (526)
    if (h === 514) { await w.seats[5].api.round({ height: h }); answers = (i) => i === 6; const l = await w.seats[6].api.learn({ ...rec, sig: signAs(recordDigestOf(rec)) }); assert.equal(l.ok, true, `setup learn: ${l.why}`); answers = () => false; }
    if (h === 526) answers = () => true;
    for (const s of w.seats.slice(1)) { const out = await s.api.round({ height: h }); await w.deliver(); for (const x of out) if (x.why) why.add(`${h}/${w.seats.indexOf(s)}: ${x.why}`); }
  }
  if (!w.fed.payments.length) console.log([...why].join('\n'));
  const paidFirst = w.fed.payments.length;
  let late = { accepted: false };
  if (txShares.size === 5) {
    const { signature } = aggregate340({ commitments: listTx, message: fromHex(txid0), groupPublicKey: KEY, shares: listTx.map((c) => txShares.get(Number(c.id))), curve });
    late = await w.port.settle({ ...tx0, signature });
    if (late.accepted) await w.port.send({ ...send0, auth });
  }
  return { w, paidFirst, late, said };
}

test('#6425 control: no share asked meanwhile, the later attempt pays the proposal once', async () => {
  const { w, paidFirst } = await laterAttempt({ race: false });
  assert.equal(paidFirst, 1);
  assert.equal(w.fed.payments.length, 1);
});

test('#6425 a share of the expired attempt asked while the later attempt is being checked is refused, and the proposal is paid once', async () => {
  const { w, paidFirst, late, said } = await laterAttempt({ race: true });
  assert.ok(said.length >= 4 && said.every((x) => /expired here: nothing more is signed/.test(x)), said.join(', '));
  assert.equal(late.accepted, false);
  assert.equal(paidFirst, 1, 'the later attempt is paid as without it');
  assert.equal(w.fed.payments.length, 1, `the reserves paid one proposal ${w.fed.payments.length} times`);
});
