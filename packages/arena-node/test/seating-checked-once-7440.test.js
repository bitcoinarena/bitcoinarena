// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A PEER HANDS ON IS CHECKED ONCE, OR COUNTS AGAINST IT (kanban #7440): a member's good signature with a slash_presig that does not stand, or with another
// justification than the one held, was kept nowhere and counted nowhere, so each tick checked it again. A relay whose slash_presigs do not stand here
// may be honest (it read the round's bonds or its beacon differently): the same bytes from it are not checked twice, and never counted.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatingAgent } from '../src/seating-agent.js';
import { signSlashPresig } from '../../arena-protocol/src/slash-presig.js';
import { justificationHash, seatingSignedId } from '../../arena-protocol/src/seating.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ROLE, hex, nodes, seats } from './seating-seen-fixture.js';

const EVIL = 1, SILENT = 5, BOUND = 8;   // BAD_VERIFIES_PER_BATCH
const FROM = 10000, UNTIL = 60000, TICKS = (UNTIL - FROM) / 2000 + 1;
const bond = { txid: 'aa'.repeat(32), vout: 0, digest: new Uint8Array(32).fill(7) };
const presigOver = (digest) => ({ txid: bond.txid, vout: bond.vout, signature: toHex(signSlashPresig(digest, (m) => schnorr.sign(m, nodes[SILENT].secret, new Uint8Array(32)))) });
const good = presigOver(bond.digest);
/** One spoiled a different way for each `n`. */
const spoiled = (n) => { const b = Buffer.from(good.signature, 'hex'); b.writeUInt32BE(n + 1, 40); return { ...good, signature: b.toString('hex') }; };

/**
 * Member SILENT answers nobody but gives EVIL its signature, and EVIL lists `relayed(net, tick)` to every asker from close + 10 s on, and `own` as its own signature.
 * -> the most checks one honest seat made in one tick, and in all of them, of what EVIL listed
 */
async function run(relayed, { asks = false, before = () => {}, own = (_, e) => e.sig, early = (e) => e.sig, plan = () => new Map([[hex[SILENT], [bond]]]) } = {}) {
  const seen = new Map();   // seat|at -> checks
  let on = false;
  const holdsOf = () => { const p = plan(net); return p ? { ok: true, plan: p } : { ok: false, why: "the census is not read" }; };
  let net = null;
  const agentOf = () => (o) => seatingAgent({ ...o, ...(asks ? { holdsOf } : {}) });
  net = seats({ agentOf, dishonest: { [SILENT]: () => ({ sig: null, relay: [] }), [EVIL]: (e) => ({ sig: e.at < FROM ? early(e) : own(net, e), relay: e.at < FROM ? before(net, e) || [] : relayed(net, e) }) },
    onVerify: (seat, _, at) => { if (on && net.honest.includes(seat)) seen.set(`${seat}|${at}`, (seen.get(`${seat}|${at}`) || 0) + 1); } });
  await net.run(FROM - 2000);
  on = true;
  await net.run(UNTIL);
  const of = (seat) => [...seen].filter(([k]) => k.startsWith(`${seat}|`)).map(([, n]) => n);
  const all = net.honest.map((i) => of(i).reduce((a, b) => a + b, 0));
  return { net, seen, most: Math.max(0, ...seen.values()), all: Math.max(...all) };
}
const kept = (net, i) => net.dbs.get(i).prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE role = ? AND node = ?').get(ROLE, hex[SILENT]).n;
/** A good signature of `secret` over the first seating, which does not seat its key. */
const strangerSignature = (net, _, secret) => { const seated = net.signOver(EVIL, '0123456').seated;
  return { node: toHex(schnorr.getPublicKey(secret)), seated, signature: toHex(schnorr.sign(seatingSignedId({ roundId: net.rid, role: ROLE, seated: seated.map(fromHex) }, justificationHash(null)), secret)) }; };
const signature = (net, more) => ({ ...net.signOver(SILENT, '0123456'), ...more });

test('#7440: a good signature whose slash_presig does not stand is checked once, not again each tick', async (t) => {
  const { net, all } = await run((n) => [signature(n, { presigs: [spoiled(0)] })], { asks: true });
  t.diagnostic(`${all} checks a seat in ${TICKS} ticks`);
  assert.equal(kept(net, 0), 0);
  assert.equal(all, 2, 'the signature and its slash_presig, once');
});

test('#7440: and one that comes without a slash_presig the round asks for costs no check', async (t) => {
  const { net, all } = await run((n) => [signature(n)], { asks: true });
  t.diagnostic(`${all} checks a seat in ${TICKS} ticks`);
  assert.equal(kept(net, 0), 0);
  assert.equal(all, 0);
});

test('#7440: nor does any while this seat cannot say what the round asks, and once it can the signature is kept', async (t) => {
  // a seat signs nothing while it cannot say: it is taken away after the close
  const READS = 40000, plan = (net) => (net.at < FROM || net.at >= READS ? new Map([[hex[SILENT], [bond]]]) : null);
  const { net, seen } = await run((n) => [signature(n, { presigs: [good] })], { asks: true, plan });
  const blind = [...seen].filter(([k]) => Number(k.split('|')[1]) < READS).reduce((n, [, x]) => n + x, 0);
  t.diagnostic(`${blind} checks by all seats while they could not say`);
  assert.equal(blind, 0);
  assert.equal(kept(net, 0), 1);
});

test('#7440: another slash_presig that does not stand each time, up to all a seat reads of one answer: at most the budget a tick', async (t) => {
  let n = 0;
  const { net, most } = await run((x) => Array.from({ length: 36 }, () => signature(x, { presigs: [spoiled(n++)] })), { asks: true });
  t.diagnostic(`${most} checks a seat in its dearest tick`);
  assert.equal(kept(net, 0), 0);
  assert.ok(most <= 2 * (BOUND + 1), `${most} checks: two for each of ${BOUND} counted, and two for the first, which an honest seat might hand`);
});

test('#7440: an honest relay whose slash_presigs do not stand here is not counted: what it lists after them is read', async () => {
  // EVIL plays the honest relay of another view of the round's bonds: the same bytes each tick, and a signature this seat can use last
  const list = (n) => [...Array.from({ length: 12 }, () => signature(n, { presigs: [spoiled(0)] })), { ...n.signOver(6, '0123456') }];
  const { net } = await run(list, { asks: true });
  assert.equal(net.dbs.get(0).prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE node = ?').get(hex[6]).n, 1);
  assert.equal(net.logs[0].filter((l) => /do not verify: the rest/.test(l)).length, 0, net.logs[0].join('\n'));
});

test('#7440: once the round asks for something else (another beacon), what was refused is read again', async () => {
  const other = new Uint8Array(32).fill(9);
  const plan = (net) => new Map([[hex[SILENT], [net.at < 30000 ? { ...bond, digest: other } : bond]]]);
  const { net } = await run((n) => [signature(n, { presigs: [good] })], { asks: true, plan });
  assert.equal(kept(net, 0), 1);
});

test('#7440: another justification than the one held here, or the held one written otherwise, is not checked at all', async (t) => {
  const first = (n) => n.rebound(SILENT, n.signOver(SILENT, '0123456'));
  const others = { 'another one': (n) => n.rebound(SILENT, n.signOver(SILENT, '0123456'), () => {}, [nodes[7].pubkey, nodes[8].pubkey].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1))),
    'the held one with an unused byte set': (n) => n.rebound(SILENT, n.signOver(SILENT, '0123456'), (b) => { b[2 + 2 * 32 + 2 + 32 + 32 + 64] = 1; }) };
  for (const [what, other] of Object.entries(others)) {
    // no SEEN: with one the seating would be certified, and nothing read any more
    const bare = ({ seen, ...x }) => x;
    const { net, all } = await run((n) => [bare(other(n))], { before: (n, e) => (e.at >= 0 ? [bare(first(n))] : []) });
    t.diagnostic(`${what}: ${all} checks a seat in ${TICKS} ticks`);
    assert.equal(kept(net, 0), 1);
    assert.equal(all, 0, what);
  }
});

// ---- what a bad peer could still make a seat pay (review of #7440)
const presents = (n) => { const k = (n % 127) + 1; return [nodes[8].pubkey, ...[0, 1, 2, 3, 4, 6, 7].filter((_, i) => k & (1 << i)).map((i) => nodes[i].pubkey)].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)); };

test('#7440: a slash_presig of another length than one is none: nothing of it is checked or kept, however long', async (t) => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc'), nets = [], heap = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
  const long = { ...good, signature: 'ab'.repeat(500_000) };
  const bytes = async (presig) => { const before = heap(), { net, all } = await run((n) => [signature(n, { presigs: [presig] })], { asks: true }); nets.push(net); return { all, grown: heap() - before }; };
  await bytes(long);   // what loads once, and the string itself
  const short = await bytes(spoiled(0)), huge = await bytes(long), more = huge.grown - short.grown;
  t.diagnostic(`${huge.all} checks a seat; ${(more / 1e6).toFixed(1)} million bytes more kept by the seats than for one of 130 characters`);
  assert.equal(huge.all, 0);
  assert.ok(more < 500_000, `${more} bytes`);
});

for (const [what, more] of [['with the same refused slash_presig', { presigs: [spoiled(0)] }], ['without a slash_presig', {}]]) {
  test(`#7440: another justification each time, ${what}, is not checked`, async (t) => {
    let n = 0;
    const made = new Map(), step = (x, k) => made.get(k) || made.set(k, x.rebound(SILENT, x.signOver(SILENT, '0123456'), () => {}, presents(k))).get(k);
    const { net, most, all } = await run((x) => Array.from({ length: 36 }, () => ({ ...step(x, n++ % 127), ...more })), { asks: true });
    t.diagnostic(`${most} checks a seat in its dearest tick, ${all} in ${TICKS} ticks`);
    assert.equal(kept(net, 0), 0);
    assert.equal(all, more.presigs ? 3 : 0, 'the first one whole: its step, the signature and the slash_presig');
  });
}

test('#7440: a seat whose relayed signatures spent its budget here still has its own good one read', async () => {
  const junk = (net) => Array.from({ length: 36 }, (_, i) => signature(net, { signature: Buffer.alloc(64, i + 1).toString('hex') }));
  // its own comes late, when every tick begins with its junk
  const { net } = await run(junk, { own: (n) => n.signOver(EVIL, '0123456'), early: () => null });
  assert.ok(net.logs[0].some((l) => /do not verify: the rest/.test(l)));
  assert.equal(net.dbs.get(0).prepare('SELECT COUNT(*) AS n FROM seat_sigs WHERE node = ?').get(hex[EVIL]).n, 1);
});

test('#7440: a signature over this seat\'s seating by a key that is no member of it is not checked and not kept', async (t) => {
  // a key of its own each tick, its signature good
  let n = 0;
  const own = (net, e) => { const secret = new Uint8Array(32).fill(99); new DataView(secret.buffer).setUint32(0, ++n); return strangerSignature(net, e, secret); };
  const { net } = await run(() => [], { own });
  const rows = net.dbs.get(0).prepare('SELECT node FROM seat_sigs WHERE role = ?').all(ROLE).filter((r) => !hex.includes(r.node)).length;
  t.diagnostic(`${rows} rows of strangers' keys after ${TICKS} ticks`);
  assert.equal(rows, 0);
});
