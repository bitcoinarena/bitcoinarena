// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A SEAT LEAVES A CLAIM KEY FOR THE RUNNING SLOT'S KEY EPOCH (kanban #6202, ruling 22024). Number and start come from the clock alone: in slot m
// the only epoch a seat can open or join has number m and start G(m). So no healthy key is left for a number somebody made up, and live members that
// were out of step meet in the next slot. Each watch below makes the calls server.js keyEpochWatchTable makes, in its order, on a real store. In the
// first part the attestation count is a parameter and no key is run; in the last two cases five of seven members run their keys and count for themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { keyEpochToJoin, keyEpochTrigger, keyEpochSlotAt, keyEpochSlotStart, keyEpochSlotMs, parseOpenEpoch, KEY_EPOCH_SHORT_MS } from '../src/key-epochs.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const MIN = 60000, DAY = 24 * 60 * MIN, SHORT = KEY_EPOCH_SHORT_MS, SLOT = keyEpochSlotMs(), M = 100, G = keyEpochSlotStart;
const random = (n) => new Uint8Array(randomBytes(n));
const curve = { ...feldmanGroup, tweakPoint };
const others = (n) => Array.from({ length: n }, () => random(32));

/** Keeps a formed key (this seat's share and the group key) under `epochId`; answers the group key. */
function formKey(round, nodes, epochId) {
  const share = random(32); share[0] = 1;
  const groupPubkey = Uint8Array.from([2, ...random(32)]);
  round.putEpoch({ epochId, signerNodes: nodes, share, signerNodeNo: 1, groupPubkey });
  return groupPubkey;
}

/** One watch of a seat's committee: `said` the members' open-epoch headers, `attested` threshold attest the served key, `elsewhere` a newer one. */
function watcher(dkg, nodes, now) {
  let short = null;
  return (said = [], { attested = false, elsewhere = false } = {}) => {
    const nowMs = now(), held = dkg.signerNodeFor(nodes, { served: true }), servedEpoch = dkg.servedKeyEpochOf(nodes), own = held.ok && attested;
    const join = keyEpochToJoin(said.map(parseOpenEpoch), { openNow: dkg.keyEpochOf(nodes), nowMs, attested: own, among: 3 });
    if (join) assert.equal(dkg.openKeyEpoch(nodes, join.keyEpoch, join.clockMs).ok, true);
    if (!held.ok) return { join, opened: null };
    const step = keyEpochTrigger({ short, servedEpoch, openEpoch: dkg.keyEpochOf(nodes), attested: own || elsewhere, nowMs });
    short = step.short;
    if (step.open) assert.equal(dkg.openKeyEpoch(nodes, step.open.keyEpoch, step.open.clockMs).ok, true);
    return { join, opened: step.open };
  };
}
const headerOf = (dkg, nodes) => { const e = dkg.keyEpochOf(nodes); return e > 0 ? `${e}:${dkg.keyEpochClockOf(nodes, e)}` : null; };

/** A seat that holds a share of its table committee's first key, at `now` (1 minute into slot 100). */
function seat({ now = G(M) + MIN } = {}) {
  const round = new Round(openStore(':memory:')), nodes = [round.pubkey, ...others(6)], clock = { now };
  const dkg = new Dkg(round, { curve: feldmanGroup, random, qualified: true, now: () => clock.now });
  const baseId = dkg.epochFor(nodes).baseId;
  formKey(round, nodes, baseId);
  return { clock, round, dkg, nodes, baseId, watch: watcher(dkg, nodes, () => clock.now), open: () => dkg.keyEpochOf(nodes),
    read: () => dkg.keyEpochsOf(baseId).map((r) => r.keyEpoch), stored: () => round.keyEpochRows(baseId).map((r) => r.keyEpoch) };
}

test('#6202 a seat whose own watch found its key short for 30 minutes opens the running slot\'s epoch, with the slot\'s number and start', () => {
  const s = seat();
  s.watch();
  s.clock.now += SHORT - MIN;                               // minute 30 of slot 100: short for 29 minutes
  assert.equal(s.watch().opened, null);
  s.clock.now = G(M + 1) + 5000;
  assert.deepEqual(s.watch().opened, { keyEpoch: M + 1, clockMs: G(M + 1) });
  assert.equal(headerOf(s.dkg, s.nodes), `${M + 1}:${G(M + 1)}`);
  assert.equal(s.watch().opened, null, 'once');
});

test('#6202 a seat short for 30 minutes late in a slot waits for the next one', () => {
  const s = seat({ now: G(M) - 10 * MIN });
  s.watch();
  s.clock.now = G(M) + 20 * MIN;
  assert.equal(s.watch().opened, null, 'minute 20 of the slot: too little time for its key');
  s.clock.now = G(M + 1);
  assert.deepEqual(s.watch().opened, { keyEpoch: M + 1, clockMs: G(M + 1) });
});

test('#6202 a seat short for less joins on one member\'s word, and only the running slot\'s number with its start', () => {
  const s = seat();
  s.watch();
  s.clock.now += MIN;
  for (const h of [`1:${G(M)}`, `${M - 1}:${G(M - 1)}`, `${M + 1}:${G(M + 1)}`, `${M}:${G(M) + 1}`, `${M}:${G(M) - MIN}`, `${M + 1}:${G(M)}`, `65535:${G(65535)}`, '65535:999999999999999', `0:${G(M)}`, 'x', null])
    assert.equal(s.watch([h, h, h, h, h]).join, null, `five members name ${h}`);
  assert.equal(s.open(), 0); assert.deepEqual(s.stored(), []);
  assert.deepEqual(s.watch([null, `1:${G(M)}`, `${M}:${G(M)}`]).join, { keyEpoch: M, clockMs: G(M) });
  assert.equal(s.open(), M);
});

test('#6202 while threshold members attest the served key nobody joins on two words or opens; a newer key they attest opens nothing', () => {
  const s = seat(), word = () => { const k = keyEpochSlotAt(s.clock.now); return Array(2).fill(`${k.keyEpoch}:${k.clockMs}`); };
  for (let m = 0; m < 24 * 60; m += 2) {
    s.clock.now = G(M) + m * MIN;
    assert.deepEqual(s.watch(word(), { attested: true }), { join: null, opened: null });
  }
  for (let m = 0; m < 4 * 60; m += 2) { s.clock.now += 2 * MIN; assert.equal(s.watch([], { elsewhere: true }).opened, null); }
  assert.deepEqual(s.stored(), []);
  s.watch(); s.clock.now = G(keyEpochSlotAt(s.clock.now + SHORT).keyEpoch + 1);
  assert.notEqual(s.watch().opened, null, 'control: the same seat opens once its key is short');
});

test('#6202 a seat that counts its key as attested joins once three members name the running slot, and opens nothing itself (ruling 22174)', () => {
  const s = seat(), h = `${M}:${G(M)}`;
  for (const said of [[], [h], [h, h], [h, h, `${M}:${G(M) + 1}`], [h, h, `${M + 1}:${G(M + 1)}`, null], Array(6).fill(`65535:${G(65535)}`)]) assert.deepEqual(s.watch(said, { attested: true }), { join: null, opened: null });
  assert.deepEqual(s.watch([h, null, h, h], { attested: true }), { join: { keyEpoch: M, clockMs: G(M) }, opened: null });
  assert.equal(s.dkg.servedKeyEpochOf(s.nodes), 0, 'its key is served until the new one is made');
  s.clock.now = G(M) + 16 * MIN;
  const late = seat({ now: G(M) + 16 * MIN }); assert.equal(late.watch([h, h, h], { attested: true }).join, null, 'too late in the slot');
});

test('#6202 a slot that made no key is followed by the next slot, and the first key is served all the while', () => {
  const s = seat(), opened = [];
  for (let m = 0; m <= 5 * 31; m++) {
    s.clock.now = G(M) + m * MIN;
    const r = s.watch();
    if (r.opened) opened.push([r.opened.keyEpoch, m]);
    assert.equal(s.dkg.servedKeyEpochOf(s.nodes), 0);
  }
  assert.deepEqual(opened, [[M + 1, 31], [M + 2, 62], [M + 3, 93], [M + 4, 124], [M + 5, 155]]);
});

test('#6202 a stored row that is not the running slot\'s is not read and stays on disk', () => {
  for (const [no, at] of [[65535, G(65535)], [65535, G(M)], [1, G(M)], [M, G(M) + MIN], [M - 1, G(M - 1)]]) {
    const s = seat();
    const o = s.dkg.openKeyEpoch(s.nodes, no, at);
    assert.deepEqual(s.read(), [0], `row ${no}`); assert.equal(s.open(), 0);
    if (o.ok) assert.deepEqual(s.stored(), [no]);
    s.watch(); s.clock.now = G(M + 1) + MIN;
    assert.equal(s.watch().opened?.keyEpoch, M + 1, `beside the row ${no} the committee still opens the slot's epoch`);
    assert.deepEqual(s.read(), [0, M + 1]);
  }
});

test('#6202 the row of a formed key is always read and served, also days after its slot; the row of its unformed neighbour is not', () => {
  const s = seat();
  const o = s.dkg.openKeyEpoch(s.nodes, M, G(M));
  assert.equal(s.dkg.servedKeyEpochOf(s.nodes), 0, 'control: before its key is kept the first one is served');
  const key = formKey(s.round, s.nodes, o.epochId);
  s.clock.now = G(M + 1) + MIN;
  assert.equal(s.dkg.openKeyEpoch(s.nodes, M + 1, G(M + 1)).ok, true);
  assert.deepEqual(s.read(), [0, M, M + 1]);
  s.clock.now += 3 * DAY;
  assert.deepEqual(s.read(), [0, M]); assert.deepEqual(s.stored(), [M, M + 1]);
  assert.equal(s.dkg.servedKeyEpochOf(s.nodes), M);
  assert.deepEqual(s.dkg.signerNodeFor(s.nodes).pool.groupPublicKey, key);
  assert.equal(s.dkg.claimKeyEpoch(s.nodes, key), M);
});

// ---- five live members of seven, their real keys -------------------------------------------------------------------------------------------------------

/** Seven members; 5 and 6 are down. Every live one is given a first key that four of them attest at most (the fifth's is another), so it is short. */
function table() {
  const clock = { now: G(M) }, live = [0, 1, 2, 3, 4], dkgs = [];
  const fetcher = async (url, o = {}) => {
    const u = new URL(url), i = Number(u.hostname.slice(1)), post = o.method === 'POST', d = dkgs[i], epoch = fromHex(u.searchParams.get('epoch'));
    if (!live.includes(i)) return new Response('no answer', { status: 503 });
    if (u.pathname === '/dkg' && post) {
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})['x-arena-deal-sig'] || null);
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    const a = post ? await d.answerProposal(epoch, String(o.body)) : d.attemptsBytes(epoch, { abandon: u.searchParams.get('abandon') });
    return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
  };
  for (let i = 0; i < 7; i++) dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random, fetcher, qualified: true, deadlineMs: 30000, windowMs: 20000, lateMs: 10000, now: () => clock.now }));
  const nodes = dkgs.map((d) => d.round.pubkey), urls = (i) => nodes.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const base = dkgs[0].epochFor(nodes).baseId;
  for (const i of live) formKey(dkgs[i].round, nodes, base);
  const watches = dkgs.map((d) => watcher(d, nodes, () => clock.now));
  const run = async (i) => { if (dkgs[i].keyEpochOf(nodes) > dkgs[i].servedKeyEpochOf(nodes)) await dkgs[i].run(nodes, urls(i), { needed: 5 }); };
  /** The live members that hold a share of key epoch `e`, and the keys they hold there. */
  const holders = (e) => { const h = live.map((i) => dkgs[i].signerNodeFor(nodes, { keyEpoch: e })).filter((x) => x.ok); return { n: h.length, keys: new Set(h.map((x) => toHex(x.pool.groupPublicKey))).size }; };
  return { clock, live, dkgs, nodes, watches, run, holders };
}

test('#6202 five live members that noticed at different times hold one key of one epoch within two slots', { timeout: 50000 }, async () => {
  for (const since of [[-40, 0, 0, 0, 0], [0, 17, 0, 17, 0], [-29, 3, 11, 14, 25]]) {   // when each one's own watch first found its key short, minutes from G(100)
    const t = table(), names = () => t.live.map((i) => headerOf(t.dkgs[i], t.nodes));
    let e = null;
    for (let s = -40 * 6; s <= 2 * 31 * 6 && e === null; s++) {    // steps of 10 s, a watch a minute as at the seats
      t.clock.now = G(M) + s * 10000;
      const slot = keyEpochSlotAt(t.clock.now).keyEpoch;
      for (const i of t.live) if (s >= since[i] * 6) {
        if ((s + i) % 6 === 0) t.watches[i](names().filter((_, j) => j !== i));
        await t.run(i);
      }
      if (t.holders(slot).n === 5) e = slot;
    }
    assert.notEqual(e, null, `short since ${since}: no epoch all five hold`);
    assert.deepEqual(t.holders(e), { n: 5, keys: 1 });
    assert.deepEqual([...new Set(t.live.map((i) => t.dkgs[i].servedKeyEpochOf(t.nodes)))], [e], 'all serve the same');
  }
});

test('#6202 an epoch opened 4 minutes into its slot, the last member a minute later, makes its key in that slot', { timeout: 50000 }, async () => {
  const t = table(), opens = [0, 20, 60, 35, 50];   // seconds after the first
  let formedAt = null;
  for (let s = 0; formedAt === null && G(M) + 4 * MIN + s * 1000 < G(M + 1); s += 5) {
    t.clock.now = G(M) + 4 * MIN + s * 1000;
    for (const i of t.live) {
      if (s < opens[i]) continue;
      if (t.dkgs[i].keyEpochOf(t.nodes) !== M) assert.equal(t.dkgs[i].openKeyEpoch(t.nodes, M, G(M)).ok, true);
      if ((s / 5 + i) % 2 === 0) await t.run(i);
    }
    if (t.holders(M).n === 5) formedAt = s;
  }
  assert.notEqual(formedAt, null, 'no key in the slot');
  assert.deepEqual(t.holders(M), { n: 5, keys: 1 });
  assert.ok(formedAt <= 5 * 60, `${formedAt} s after the first opening`);
});
