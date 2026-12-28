// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6655: two seats certify the same readings at the same time, so two certificates of the same price are out, each whole, with other signers and other signatures of the
// same signer. The hosted page merged them key by key: with as many seats serving the one as the other a key in both was dropped, and what was left could be fewer than five
// signatures. The page's own prices.js, the player's real client and the seats' own checkBatchPrices, on the virtual clock of seven-seats-sim.js. NB_PRICES=<file>, NB_CLIENT=<file>: another build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Clock, World } from './seven-seats-sim.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { priceReadingId, priceTapeReadingId, certifiedPriceSampleId, certifiedPriceTapeId, checkBatchPrices, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
const { Client } = process.env.NB_CLIENT ? createRequire(import.meta.url)(process.env.NB_CLIENT) : await import('../src/client.js');
const PRICES = readFileSync(process.env.NB_PRICES || new URL('../../../tools/hosted-nextblock/prices.js', import.meta.url), 'utf8');
const done = new Map(), verify = (s, m, k) => { const at = toHex(s) + toHex(m) + toHex(k); if (!done.has(at)) { let ok = false; try { ok = schnorr.verify(s, m, k); } catch { ok = false; } done.set(at, ok); } return done.get(at); };
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = new Uint8Array(32).fill(n + 60); return { secret, pubkey: schnorr.getPublicKey(secret) }; }), committee = seats.map((s) => s.pubkey);
const signed = (i, id) => ({ key: toHex(seats[i].pubkey), signature: toHex(schnorr.sign(id, seats[i].secret)) });   // a new signature each time, as a seat gives it
const u8 = (h) => Uint8Array.from(Buffer.from(h, 'hex')), clock = new Clock(); clock.install();
/** The readings of one price (or of the opening tape), and `certs(signers)`: a whole certificate of them. */
function price(roundId, tick, tape, of = 7) {
  const cents = [0, 1, 2, 3, 4, 5, 6].map((i) => 8300000 + i * 10), prices = (i) => Array.from({ length: 64 }, (_, j) => cents[i] + j);
  const readings = seats.slice(0, of).map((_, i) => (tape ? { ...signed(i, priceTapeReadingId({ roundId, tick, prices: prices(i) })), prices: prices(i) } : { ...signed(i, priceReadingId({ roundId, tick, priceCents: cents[i] })), priceCents: cents[i] }));
  const raw = readings.map((r) => ({ ...r, key: u8(r.key), signature: u8(r.signature) })), id = tape ? certifiedPriceTapeId({ roundId, tick, tapes: raw }) : certifiedPriceSampleId({ roundId, tick, readings: raw });
  return (signers) => ({ tick, ...(tape ? { prices: prices(3) } : { priceCents: cents[Math.floor((of - 1) / 2)] }), readings, certSigs: signers.map((i) => signed(i, id)) });
}
/** The page: prices.js beside a core that does nothing. `serve(seat)`: what that seat answers to GET /price-samples, or null. */
let checks = 0;
async function page(client, serve, inWorld = true, roundId = new Uint8Array(32).fill(1)) {
  const net = { inWorld, client }, window = { unityInstance: { Module: { arenaNet: net } } };
  const fetch = async (u) => { const j = serve(Number(/s(\d)/.exec(u)[1]), Number(/since=(\d+)/.exec(u)[1])); if (!j) throw new Error('no answer'); return { status: 200, ok: true, json: async () => JSON.parse(JSON.stringify(j)) }; };
  const ctx = vm.createContext({ window, fetch, console: { log() {} }, setInterval: (f) => { window.again = f; return 1; }, clearInterval() {}, AbortSignal: { timeout: () => undefined }, ARENACLIENT: { centsToTapeUnits, toHex, sharesNeededFor: () => 5, certifiedPriceSampleId, certifiedPriceTapeId }, Uint8Array });
  window.ARENA_CURVE = { verify: (s, m, k) => { checks++; return verify(s, m, k); } }; window.ARENA_ROUND = { nodes: committee };
  vm.runInContext(PRICES, ctx); const P = window.ARENA_PRICES, core = { step() {}, submitSample() {}, submitTape() {} }; P.wrap(core); P.watch(toHex(roundId), [0, 1, 2, 3, 4, 5, 6].map((i) => `https://s${i}`)); await clock.settle(); await clock.settle();
  return { P, core, net, again: async () => { window.again(); await clock.settle(); await clock.settle(); } };
}
/** Seats that refuse a batch as round.js does: by checkBatchPrices, before they look at its place. */
class Priced extends World {
  batch(s, bytes) { const { batch } = splitSignedBatch(bytes), p = checkBatchPrices({ batch, roundId: this.roundId, committee, threshold: 5, verify, require: true, certified: true, heldSize: () => this.held7 ? 7 : 0 }); if (!p.ok) { this.refused = p.why; this.refusals = (this.refusals || 0) + 1; return `error ${p.why}`; } return super.batch(s, bytes); }
}
const A = [0, 1, 2, 3, 4], ODD = [[0, 1, 2, 3, 5], [2, 3, 4, 5, 6], A];   // the other certificate: four, three or all five signers in both
/** A run of `end` ticks whose price at `tick` (or the opening tape) is out in two certificates, three seats serving each. */
async function run({ tape = false, tick = tape ? 0 : 300, other = ODD[0], split = [[0, 1, 2], [3, 4, 5]], end = 900, serve = null }) {
  clock.q = []; const w = new Priced(clock), c = w.client(Client, 0); await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 500)]); w.start = clock.t;
  c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks });
  const of = price(w.roundId, tick, tape), one = of(A), two = of(other), has = serve ? serve(one, w.roundId, tick, tape) : (i) => (split[0].includes(i) ? one : split[1].includes(i) ? two : null);
  const { P, core } = await page(c, (i) => has(i) && ({ feed: true, samples: tape ? [] : [has(i)], tape: tape ? has(i) : null }), true, w.roundId), hash = (t) => toHex(sha256(new TextEncoder().encode('st' + t)));
  let t = 0; while (t < end && !c.over) {
    await clock.run(w.start + Math.ceil((t + 6) * 50 / 3)); for (let i = 0; i < 6; i++) { core.step({}); c.record([t++, 0, 0, 0, 0]); }
    if (t % 60 === 0 && t < end) { const m = c.markNow(hash(t), t); if (m && m.catch) m.catch(() => {}); } const d = c.drain(); if (d && d.catch) d.catch(() => {});
  }
  if (!c.over) c.coreWord({ state: 1, stateHash: hash(t), tick: t }); await clock.run(clock.t + 30000);
  const got = tape ? P.tape : P.samples.get(tick);
  return { sigs: got && got.certSigs ? got.certSigs.length : 0, refusals: w.refusals || 0, why: w.refused || null, over: c.over, ending: c.ending, reason: c.endingReason, line: c.endingLine ? c.endingLine() : '', held: w.seats.map((s) => s.next), marks: w.holders(end).length, last: Math.max(0, ...w.seats.flatMap((s) => s.marks.map((m) => m.c.tick))), at: ((clock.t - 30000 - w.start) / 1000).toFixed(1) };
}
const show = (n, o) => console.log(`  FACTS ${n}: ${o.sigs} signatures in the page's price, ${o.refusals} refusals${o.why ? ` ("${o.why}")` : ''}; inputs held before tick ${o.held}; last carried mark ${o.last}; the run: ${o.ending || 'played to its end'} ${o.reason || ''} ${o.line}`);
for (const tape of [false, true]) for (const other of ODD) test(`#6655 ${tape ? 'the opening tape' : 'a price in mid-run'} in two certificates, ${other.filter((i) => A.includes(i)).length} signers in both, three seats for each: a whole one is played, the run ends well`, async () => {
  const o = await run({ tape, other }); show(`${tape ? 'tape' : 'price'}, ${other.filter((i) => A.includes(i)).length} in both`, o);
  assert.ok(o.sigs >= 5, `${o.sigs} signatures`); assert.equal(o.refusals, 0); assert.equal(o.marks, 7);
});
/** Seat 6 led the price: each other seat got a valid five of its seven signatures, 0 to 3 and one more, and seat 6 serves 0 to 3 and five made up: no list is served twice, and its own has the most known ones. */
const lyingLeader = (one, roundId, tick, tape) => { const all = price(roundId, tick, tape)([0, 1, 2, 3, 4, 5, 6]), of = (more) => ({ ...all, readings: one.readings, certSigs: [...all.certSigs.slice(0, 4), ...more] }), made = ['c1', 'c2', 'c3', 'c4', 'c5'].map((x) => ({ key: x.repeat(32), signature: 'ab'.repeat(64) }));
  return (i) => of(i < 6 ? [i % 3 === 0 ? all.certSigs[4] : i % 3 === 1 ? all.certSigs[5] : all.certSigs[6]] : made); };
/** The same, but every seat got 0 to 3 and seat 6's own signature, made anew for each: only four signatures are served twice, and five need the leader's own. */
const ownAnew = (liars) => (one, roundId, tick, tape) => { const of = price(roundId, tick, tape), base = of([0, 1, 2, 3]), made = ['c1', 'c2', 'c3', 'c4', 'c5'].map((x) => ({ key: x.repeat(32), signature: 'ab'.repeat(64) }));
  const lists = [0, 1, 2, 3, 4, 5].map(() => [...base.certSigs, ...of([6]).certSigs]); return (i) => ({ ...base, readings: one.readings, certSigs: i < 7 - liars ? lists[i] : [...base.certSigs, ...made] }); };
for (const [how, serve] of [['another of the others\' signatures', lyingLeader], ['its own, signed anew', ownAnew(1)], ['its own, signed anew, with a second lying seat beside it', ownAnew(2)]]) for (const tape of [false, true]) test(`#6655 a lying seat led ${tape ? 'the opening tape' : 'a price'}, gave every seat ${how} and serves made-up ones: enough good ones are played`, async () => {
  checks = 0; const o = await run({ tape, serve }); show(`lying leader, ${how}, ${tape ? 'tape' : 'price'}, ${checks} checks`, o); assert.equal(o.refusals, 0); assert.equal(o.marks, 7);
});
test('#6655 one certificate, or one that more seats serve: as before', async () => {
  for (const split of [[[0, 1, 2, 3, 4, 5, 6], []], [[0, 1, 2, 3], [4, 5, 6]], [[0], [1]]]) { checks = 0; const o = await run({ split }); if (split[0].length === 7) assert.equal(checks, 0, 'nothing is checked where the seats agree'); show(`${split[0].length} : ${split[1].length} seats`, o); assert.equal(o.refusals, 0); assert.equal(o.marks, 7); }
});
test('#6655 the seats come to hold a larger set of the readings before the price is played: the page plays that one', async () => {
  clock.q = []; const w = new Priced(clock), c = w.client(Client, 0); await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 500)]); w.start = clock.t; c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks });
  const small = price(w.roundId, 300, false, 5)(A), large = price(w.roundId, 300, false, 7)([0, 1, 2, 3, 4, 5]); let now = small, asked = 0;
  const { P, core, again } = await page(c, () => { asked++; return { feed: true, samples: [now], tape: null }; }); assert.equal(P.samples.get(300).readings.length, 5);
  now = large; w.held7 = true; await again(); let t = 0;
  while (t < 360 && !c.over) { await clock.run(w.start + Math.ceil((t + 6) * 50 / 3)); for (let i = 0; i < 6; i++) { core.step({}); c.record([t++, 0, 0, 0, 0]); } const d = c.drain(); if (d && d.catch) d.catch(() => {}); }
  await clock.run(clock.t + 3000); console.log(`  FACTS a larger set: ${P.samples.get(300).readings.length} readings played, ${w.refusals || 0} refusals${w.refused ? ` ("${w.refused.slice(0, 160)}")` : ''}`);
  assert.equal(P.samples.get(300).readings.length, 7); assert.equal(P.samples.get(300).priceCents, 8300030); assert.equal(w.refusals || 0, 0);
  now = small; await again(); assert.equal(P.samples.get(300).readings.length, 7, 'a played price stays as it was played');
});
test('#6655 a thin poll: one honest seat and one that adds made-up readings do not replace a good price', async () => {
  const w = new Priced(clock), good = price(w.roundId, 300, false, 5)(A), real = good.readings;
  const junk = { ...good, readings: [...real, { key: 'aa'.repeat(32), priceCents: 8299990, signature: 'ab'.repeat(64) }, { key: 'bb'.repeat(32), priceCents: 8300100, signature: 'ab'.repeat(64) }] }; let thin = false;
  const { P, again } = await page({ offered: 0 }, (i) => (!thin ? { feed: true, samples: [good], tape: null } : i === 0 ? { feed: true, samples: [good], tape: null } : i === 6 ? { feed: true, samples: [junk], tape: null } : null));
  thin = true; await again(); assert.equal(P.samples.get(300).readings.length, 5);
});
test('#6655 a page that is taking its run back asks for the prices since the start once, not every 2 s', async () => {
  const w = new Priced(clock), of = price(w.roundId, 0, false)(A), all = [0, 300, 600, 900].map((tick) => ({ ...of, tick })), asked = [];
  const { again, net } = await page({ offered: 0 }, (i, since) => { if (i === 0) asked.push(since); return { feed: true, samples: all.filter((x) => x.tick >= since), tape: null }; }, false);
  await again(); await again(); assert.deepEqual(asked, [0, 901, 901]); net.inWorld = true; net.client.offered = 700; await again(); assert.equal(asked.at(-1), 900, 'the run is on: only what is not played yet');
});
