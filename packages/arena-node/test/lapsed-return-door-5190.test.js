// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5190 (measured 2026-12-17 on testnet4): 48 Up/Down orders with no fill, in 15 rounds of 2026-12-16, never got their locks back.
// Their seats' /standing says "refund: its locks come back whole by the return door", but GET /forfeit answers "that order is in a batch
// not decided yet: its locks wait for it" at every seat that holds a LAPSED batch naming (or filling) the order - for good, since no seat may
// sign a lapsed batch late. The seats without that batch cannot reach the threshold alone, so the player's stake waits for its lock's
// expiry ("waiting" in the wallet). #5162 opened the share door from G = final_after + 30 min (ruling #4408) for the same lapsed batch, as
// the settlement's #bookPlan reads the book; the return door kept refusing. From G it now reads the book the same way: an order held only by
// a lapsed batch is decided by the certified book - unfilled, its locks come back whole. Before G a lapsed batch still holds it (#4493).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, closeRound, standing } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { RETURN_G_MS } from '../src/forfeit.js';
import { GATHER_DEADLINE_MS } from '../src/settlement.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5190', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const [A0, A1] = UPDOWN.attestors;
const player = (n) => ({ ...LOSER, name: `l5190${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('#5190: from G an order held only by a lapsed batch gets its locks back whole at the return door; before G it waits (#4493)', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const back = async (d, e, lock = '') => { const r = await fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(e.eid)}${lock}`); return r.status === 200 ? '200' : `${r.status} ${(await r.text()).trim().slice(0, 80)}`; };
  try {
    // R rests on the book (certified in b0, nothing crosses it)
    const R = await order(0, YES, 70);
    const k0 = Math.floor(testNow() / B) + 1;
    await untilCutoff(k0);
    const b0 = await leaderOf(k0).orderBook.lead(w.rid, k0);
    assert.equal(b0.ok, true, b0.why);
    // Y crosses R. Batch k = {Y} is signed by FOUR seats only (the threshold is five) - as live under load: it is never certified and lapses
    const Y = await order(1, NO, 40);
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const Lk = leaderOf(k);
    const signers = [Lk, ...w.nodes.filter((d) => d !== Lk).slice(0, 3)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(Y.eid)] });
    const recK = { k: String(k), orders: [toHex(Y.eid)], cancels: [], sells: [], leader: toHex(Lk.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lk.round.identity.secret)) };
    for (const d of signers) await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(recK) });
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, k) === 'SIGNED'), 'k signed by its four');
    skipTo((k + 1) * B + 10000 + 50);   // k lapses (BATCH_LAPSE_MS)
    // RESOLUTION: Up - R picked it, so this is no "nobody picked it" refund; neither order filled on the certified book
    skipTo(Number(w.c.entryCloseMs) + 2 * B + 10);
    await closeRound(w, { window: false });
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs + 1n };
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/outcome?round=${rid}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) }) })));
    const o = await (await fetch(`${base(w.nodes[0])}/outcome?round=${rid}`)).json();
    skipTo(Number(o.finalAtMs) + 100);
    const held = signers.map((d) => d.orderBook.standing(w.rid, Y.eid));
    assert.ok(held.every((s) => s.inPending && s.lapsedOnly && !s.filled), `the four hold Y for the lapsed batch only: ${JSON.stringify(held)}`);
    // BEFORE G (#4493): the seats holding the lapsed batch refuse, the other three cannot reach five - no return
    const before = { Y: await back(signers[0], Y), R: await back(signers[0], R) };
    assert.match(before.Y, /^409 that order is in a batch not decided yet/, `Y before G: ${before.Y}`);
    assert.match(before.R, /^409 that order is in a batch not decided yet/, `R before G: ${before.R}`);
    // FROM G: the return door reads the book as the settlement does - Y and R unfilled, both locks of each back whole
    const G = Number(windowsOf(w.c).finalAfterMs) + 30 * 60 * 1000;
    skipTo(Math.max(G, testNow()) + 1000);
    const after = { Y: [await back(signers[0], Y), await back(signers[0], Y, '&lock=fee')], R: [await back(signers[1], R), await back(signers[1], R, '&lock=fee')] };
    console.log('  MEASURED #5190:', JSON.stringify({ k, before, after }));
    assert.deepEqual(after.Y, ['200', '200'], `Y's locks from G: ${after.Y}`);
    assert.deepEqual(after.R, ['200', '200'], `R's locks from G: ${after.R}`);
  } finally { await w.close(); }
});

// RULE 3 (ruling #5245 point 3, rule 3 of 15278): batch k = {Y} is signed by FIVE seats (the threshold) but nobody gathers the certificate before
// it lapses. From G the doors read the book without k and Y and R come back whole; a certificate of k that surfaces only after G must not
// enter the book - else it would fill R and Y after their locks were returned (the doors and the plan would disagree)
test('#5190/#5245: a certificate of a lapsed batch that comes only after G is not taken; the returns from G stand', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(10 + n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const back = async (d, e, lock = '') => { const r = await fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(e.eid)}${lock}`); return r.status === 200 ? '200' : `${r.status} ${(await r.text()).trim().slice(0, 80)}`; };
  try {
    const R = await order(0, YES, 70);
    const k0 = Math.floor(testNow() / B) + 1;
    await untilCutoff(k0);
    const b0 = await leaderOf(k0).orderBook.lead(w.rid, k0);
    assert.equal(b0.ok, true, b0.why);
    const Y = await order(1, NO, 40);
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const Lk = leaderOf(k);
    const signers = [Lk, ...w.nodes.filter((d) => d !== Lk).slice(0, 4)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(Y.eid)] });
    const recK = { k: String(k), orders: [toHex(Y.eid)], cancels: [], sells: [], leader: toHex(Lk.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lk.round.identity.secret)) };
    for (const d of signers) await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(recK) });
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, k) === 'SIGNED'), 'k signed by its five');
    // the threshold's own signatures over k, as a seat that gathered them before the lapse would hand them on later
    const sigs = signers.map((d) => ({ seat: toHex(d.round.pubkey), signature: d.orderBook.db.prepare('SELECT own_sig FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), k).own_sig }));
    assert.ok(sigs.every((x) => /^[0-9a-f]{128}$/.test(String(x.signature))), 'every signer holds its signature over k');
    skipTo((k + 1) * B + 10000 + 50);
    skipTo(Number(w.c.entryCloseMs) + 2 * B + 10);
    await closeRound(w, { window: false });
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs + 1n };
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/outcome?round=${rid}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) }) })));
    const o = await (await fetch(`${base(w.nodes[0])}/outcome?round=${rid}`)).json();
    skipTo(Math.max(Number(o.finalAtMs), Number(windowsOf(w.c).finalAfterMs) + 30 * 60 * 1000) + 1000);
    // FROM G: the returns the plan (k passed over) gives - Y and R unfilled
    const first = { Y: await back(signers[0], Y), R: await back(signers[1], R) };
    // THE LATE CERTIFICATE: k's record with five valid signatures, handed to every seat after G
    const certs = [];
    for (const d of w.nodes) { const r = await fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify({ record: recK, sigs }) }); certs.push(`${r.status} ${(await r.text()).trim().slice(0, 90)}`); }
    const states = w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
    const standY = w.nodes.map((d) => !!d.orderBook.standing(w.rid, Y.eid).filled);
    const then = { Yfee: await back(signers[2], Y, '&lock=fee'), Rfee: await back(signers[3], R, '&lock=fee') };
    console.log('  MEASURED #5245 rule 3:', JSON.stringify({ k, first, certs, states, standY, then }));
    assert.deepEqual([first.Y, first.R], ['200', '200'], `from G the unfilled orders come back: ${JSON.stringify(first)}`);
    assert.ok(certs.every((c) => /^409 batch \d+ lapsed here and the round is past G/.test(c)), `no seat takes k's certificate after G: ${certs.join(' | ')}`);
    assert.ok(states.every((s) => s !== 'CERTIFIED'), `k is certified nowhere: ${states}`);
    assert.ok(standY.every((f) => !f), 'Y filled nowhere');
    assert.deepEqual([then.Yfee, then.Rfee], ['200', '200'], `the returns still stand after the late certificate: ${JSON.stringify(then)}`);
  } finally { await w.close(); }
});

// NEVER BOTH, NEVER NEITHER (ruling #5245 point 2): from G the return door returns exactly the locks the book plan leaves unfilled and refuses
// the ones it fills - and the share door hands out exactly for the filled ones, so the settlement claims them. X (Up) and Z (Down) cross in a
// certified batch: both FILLED. Y sits in a batch signed by four seats only, which lapses: the plan passes it over, Y is unfilled.
test('#5190/#5245: from G a filled order is refused at the return door and its share handed out; the lapsed-only order the plan leaves unfilled is returned and its share kept', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(20 + n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const back = async (d, e, lock = '') => { const r = await fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(e.eid)}${lock}`); return r.status === 200 ? '200' : `${r.status} ${(await r.text()).trim().slice(0, 80)}`; };
  try {
    // X and Z cross (Up at 70 against Down at 40): one certified batch fills both
    const X = await order(0, YES, 70);
    const Z = await order(1, NO, 40);
    const k1 = Math.floor(testNow() / B) + 1;
    await untilCutoff(k1);
    const b1 = await leaderOf(k1).orderBook.lead(w.rid, k1);
    assert.equal(b1.ok, true, b1.why);
    assert.ok(w.nodes.every((d) => d.orderBook.standing(w.rid, X.eid).filled && d.orderBook.standing(w.rid, Z.eid).filled), 'X and Z filled on the certified book');
    // Y (Down at 20, crosses nothing left) - in batch k2, signed by four seats only: it lapses
    const Y = await order(2, NO, 20);
    const k2 = Math.floor(testNow() / B) + 1;
    await untilCutoff(k2);
    const Lk = leaderOf(k2);
    const signers = [Lk, ...w.nodes.filter((d) => d !== Lk).slice(0, 3)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k2), orderIds: [toHex(Y.eid)] });
    const rec = { k: String(k2), orders: [toHex(Y.eid)], cancels: [], sells: [], leader: toHex(Lk.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lk.round.identity.secret)) };
    for (const d of signers) await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(rec) });
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, k2) === 'SIGNED'), 'k2 signed by its four');
    skipTo((k2 + 1) * B + 10000 + 50);
    skipTo(Number(w.c.entryCloseMs) + 2 * B + 10);
    await closeRound(w, { window: false });
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs + 1n };
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/outcome?round=${rid}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) }) })));
    const o = await (await fetch(`${base(w.nodes[0])}/outcome?round=${rid}`)).json();
    skipTo(Math.max(Number(o.finalAtMs), Number(windowsOf(w.c).finalAfterMs) + 30 * 60 * 1000) + 1000);
    // FROM G, at a seat that holds the lapsed batch: each lock goes one way
    const S = signers[0];
    const share = (e) => { const r = S.stakeSecrets.mayRelease(w.rid, e.eid); return r.ok ? 'share' : `kept: ${String(r.why).slice(0, 70)}`; };
    const doors = {
      X: { back: [await back(S, X), await back(S, X, '&lock=fee')], share: share(X) },
      Z: { back: [await back(S, Z), await back(S, Z, '&lock=fee')], share: share(Z) },
      Y: { back: [await back(S, Y), await back(S, Y, '&lock=fee')], share: share(Y) },
    };
    // and the settlement, which claims what the plan fills - asked as the seats' sweep asks it
    let got;
    for (let nudged = 0, stop = Date.now() + 60000; Date.now() < stop; await wait(250)) {
      got = await standing(w.a, w);
      if (got.state === 'ACCEPTED') break;
      if (Date.now() - nudged > 3000) { nudged = Date.now(); await Promise.all(w.nodes.map((d) => d.settlements.settle(w.rid).catch(() => null))); }
    }
    const claims = ((got && got.moved && got.moved.claims) || []).map((c) => String(c.outpoint || c.lock || JSON.stringify(c)));
    const stored = async (e) => [!!(await w.port.status(e.outpoint)).stored, !!(await w.port.status(e.feeOutpoint)).stored];
    const locks = { X: await stored(X), Z: await stored(Z), Y: await stored(Y) };
    console.log('  MEASURED #5245 never both:', JSON.stringify({ k1, k2, doors, settlement: got && got.state, claims: claims.length, locks }));
    for (const n of ['X', 'Z']) {
      assert.ok(doors[n].back.every((b) => /^409 that order filled/.test(b)), `${n} is filled: its locks are never returned (${doors[n].back})`);
      assert.equal(doors[n].share, 'share', `${n} is filled: its share is handed out for the claim`);
    }
    assert.deepEqual(doors.Y.back, ['200', '200'], `Y is unfilled in the plan: both locks come back (${doors.Y.back})`);
    assert.match(doors.Y.share, /^kept: /, 'Y is unfilled: its stake secret stays sealed');
    assert.equal(got && got.state, 'ACCEPTED', `the settlement of the plan forms: ${got && got.why}`);
    assert.equal(claims.length, 4, 'the settlement claims exactly the two locks of X and of Z');
    assert.deepEqual([...locks.X, ...locks.Z], [false, false, false, false], 'X and Z claimed');
  } finally { await w.close(); }
});

test('#5190: the return door\'s G is the settlement\'s G', () => { assert.equal(RETURN_G_MS, GATHER_DEADLINE_MS); });
