// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8068: while the hosting root that governs a census is not judged yet, every ask of the records' basis (censusKeys, censusNow) derived the
// census of every held round again and threw it away: 29,952 derivations of ~49 ms in 20 minutes on a seat whose key scan was empty. Counted here are
// the derivations (census.js deriveCensus), on the real Roster and the real federationRecords; and a root judged is read by the very next ask.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as real from '../../arena-protocol/src/census.js';

let derived = 0;
mock.module('../../arena-protocol/src/census.js', { namedExports: { ...real, deriveCensus: (...a) => { derived += 1; return real.deriveCensus(...a); } } });
const { setTagNetwork } = await import('../../arena-protocol/src/tag-switch.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');
const { roundId } = await import('../../arena-protocol/src/contracts.js');
const { hostingMarkerOutput, hostingRoot } = await import('../../arena-protocol/src/hosting-standing.js');
const { dutyMarkerOutput } = await import('../../arena-protocol/src/duty.js');
const { openStore } = await import('../src/store.js');
const { serve } = await import('../src/server.js');
const { federationRecords } = await import('../src/federation-records.js');
const { bondedChainSlot, bondedChainFor } = await import('./lock-fixture.js');
const { contractFor, opts } = await import('./window-fixture.js');
const { HOSTED } = await import('./plugins/hosted.js');
setTagNetwork('testnet4');

const NOT_YET = () => ({ ok: false, notYet: true, why: 'not judged' });

/** A version-2 transaction with one input and these outputs (no witness). */
function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...new Array(32).fill(0x3a)); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}

/** A seat holding three rounds of 41 (two at census height 900000, one at 900001) under a hosting root `holder.answer` judges. */
async function seat() {
  const slot = bondedChainSlot();
  const holder = { dayMs: 86400000, answer: NOT_YET, verdict(root) { return this.answer(root); } };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, hosting: { holder } });
  const sec = [d.round.identity.secret, new Uint8Array(32).fill(0x52), new Uint8Array(32).fill(0x53)];
  const nodes = [d.round.pubkey, schnorr.getPublicKey(sec[1]), schnorr.getPublicKey(sec[2])];
  slot.extra = { 899990: [rawTx([hostingMarkerOutput(0, toHex(hostingRoot({ day: 0, anchor: 899000, noStanding: [] }))), dutyMarkerOutput(0, 'rps-day')])] };
  const url = `127.0.0.1:${d.port}`;
  const base = { ...contractFor(nodes, 1000n, [`http://${url}`]), protocolVersion: 41 };
  const { censusRoot } = bondedChainFor(nodes, base, slot, { protocolVersions: Array.from({ length: 41 }, (_, i) => i + 1), signers: sec,
    endpoints: [`ws://${url}`, 'ws://n2.example', 'ws://n3.example'] });
  const rounds = [{ ...base, censusRoot }, { ...base, censusRoot, stakeExpiryBlocks: 145 }, { ...base, censusRoot, censusHeight: 900001 }];
  for (const c of rounds) d.round.open(c);
  const records = federationRecords({ round: d.round, roster: d.roster, inviteFor: () => null, networkId: base.networkId });
  return { d, holder, records, rounds, nodes, slot };
}

test('#8068 a census whose hosting root is not judged yet is derived at most once per round and height, however often it is asked', async () => {
  const { d, records, rounds } = await seat();
  try {
    // no await from here to the count: nothing else of the seat runs between
    derived = 0;
    const said = [];
    for (let i = 0; i < 5; i++) { assert.deepEqual(records.censusKeys(), []); said.push(records.censusNow()); }
    const n = derived;
    assert.ok(said.every((x) => x.ok === false && /not judged here yet/.test(x.why)), JSON.stringify(said[0]));
    assert.ok(n >= 1, 'the census was derived at all');
    assert.ok(n <= rounds.length, `10 asks of ${rounds.length} rounds derived ${n} censuses, at most ${rounds.length} are needed`);
  } finally { await d.close(); }
});

for (const [what, answer] of [
  ['judged and stands', (nodes) => () => ({ ok: true, standing: new Set(nodes.map(toHex)) })],
  ['refused, so it governs nothing', () => () => ({ ok: false, refused: true, why: 'refused here' })],
]) {
  test(`#8068 the hosting root is ${what}: the very next ask reads the census`, async () => {
    const { d, holder, records, nodes } = await seat();
    try {
      for (let i = 0; i < 3; i++) assert.equal(records.censusNow().ok, false);
      holder.answer = answer(nodes);
      const now = records.censusNow();
      assert.equal(now.ok, true, now.why);
      assert.equal(now.height, 900001);   // the newest height first, as before
      assert.deepEqual(records.censusKeys().map(toHex).sort(), nodes.map(toHex).sort());
    } finally { await d.close(); }
  });
}

// The cure keeps the CHAIN census and asks the hosting book every time; below, what that base must not hide.

/** The first held round's census at the named height mode, with how often deriveCensus ran for this ask. */
function ask(d, rid, posted = null) {
  derived = 0;
  const got = d.roster.censusFor(rid, null, { asRoundsOwn: false, posted });
  return { got, derived };
}

test('#8068 while the root is not judged the hosting book is asked at every ask: asking is what starts the judging', async () => {
  const { d, holder, records } = await seat();
  try {
    let asked = 0;
    holder.answer = () => { asked += 1; return NOT_YET(); };
    for (let i = 0; i < 5; i++) { records.censusKeys(); records.censusNow(); }
    assert.ok(asked >= 10, `10 asks asked the book ${asked} times`);
  } finally { await d.close(); }
});

test('#8068 a replaced block at the census height is derived afresh and answered by the new block', async () => {
  const { d, holder, nodes, rounds, slot } = await seat();
  try {
    const rid = roundId(rounds[0]);
    assert.equal(ask(d, rid).derived, 1);
    assert.equal(ask(d, rid).derived, 0);
    // another chain: one bond less below the census height, so another block stands at that height
    slot.bonds = slot.bonds.slice(0, 2);
    slot.views.clear();
    const after = ask(d, rid);
    assert.equal(after.derived, 1);
    assert.equal(after.got.notYet, true, after.got.why);
    holder.answer = () => ({ ok: true, standing: new Set(nodes.map(toHex)) });
    const judged = ask(d, rid);
    assert.equal(judged.derived, 0);
    assert.equal(judged.got.entries.length, 2);
  } finally { await d.close(); }
});

test('#8068 other standing keys are another census: derived afresh', async () => {
  const { d, rounds } = await seat();
  try {
    const rid = roundId(rounds[0]);
    assert.equal(ask(d, rid).derived, 1);
    assert.equal(ask(d, rid).derived, 0);
    d.roster.standingKeys = () => [{ epoch: 1, height: 899999, publicKey: new Uint8Array(32).fill(7) }];
    assert.equal(ask(d, rid).derived, 1);
    assert.equal(ask(d, rid).derived, 0);
  } finally { await d.close(); }
});

test('#8068 256 chain censuses are kept, the 257th pushes the first out', async () => {
  const { d, rounds } = await seat();
  try {
    const rid = roundId(rounds[0]);
    // each bond floor is another census (deriveCensus reads it)
    const floor = (i) => ask(d, rid, { ...rounds[0], bondMinSats: rounds[0].bondMinSats - BigInt(i) });
    for (let i = 0; i < 256; i++) assert.equal(floor(i).derived, 1, `census ${i}`);
    assert.equal(floor(0).derived, 0);      // all 256 are held
    assert.equal(floor(1).derived, 0);
    assert.equal(floor(256).derived, 1);    // the 257th
    assert.equal(floor(1).derived, 0);      // the second oldest stays
    assert.equal(floor(0).derived, 1);      // the first went out, and is derived again
    assert.equal(floor(0).derived, 0);
  } finally { await d.close(); }
});
