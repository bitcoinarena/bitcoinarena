// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5962: when a drawn round leaves due() without this seat's word, look up the draw once and log one line with the short
// round id and reason; never one per tick, none when signed or not drawn, and throws from sign/runSource propagate as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DrawnAttestor, READ_MS } from '../src/drawn-attestor.js';
import { MARKET_RULE } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const S = 1_797_721_200_000;
const E = S + 900_000;
const WINDOW = { startMs: BigInt(S), endMs: BigInt(E) };
const secretOf = (i) => { const s = new Uint8Array(32); s[31] = i + 1; return s; };
const KEYS = Array.from({ length: 7 }, (_, i) => toHex(schnorr.getPublicKey(secretOf(i))));
const verify = (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } };
const ridOf = (b) => new Uint8Array(32).fill(b);
const shortOf = (rid) => toHex(rid).slice(0, 16);

const fullSamples = (from = S - 120_000, to = E) => {
  const out = [];
  for (let t = from; t <= to; t += READ_MS) out.push({ atMs: BigInt(t), price: BigInt(4_700_000 + Math.floor((t - S) / 1000)) });
  return out;
};

function makeSeat(opts = {}) {
  const logs = [];
  const seat = new DrawnAttestor({
    selfKey: KEYS[0], sign: (d) => schnorr.sign(d, secretOf(0)), verify, attestorsFor: () => KEYS, peersFor: () => [],
    due: () => [], hold: async () => false, readPrice: async () => null, now: () => E + 6000, log: (m) => logs.push(m), ...opts,
  });
  return { seat, logs };
}

async function runUntilDropped(seat, round, passes = 3) {
  seat.due = () => [round];
  for (let i = 0; i < passes; i++) await seat.pass();
  seat.due = () => [];
  await seat.pass();
  await seat.pass();
}

test('#5962 no draw logs reason from drawFor', async () => {
  const rid = ridOf(0x11);
  let drawCalls = 0;
  const { seat, logs } = makeSeat({
    attestorsFor: () => null,
    drawFor: () => { drawCalls++; return { keys: null, why: 'no census yet' }; },
  });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW });
  assert.equal(drawCalls, 1, 'drawFor called once when leaving due()');
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(no draw: no census yet\\)`));
});

test('#5962 window not read reports average and gap length (or no reading in force)', async () => {
  const ridGap = ridOf(0x12), ridNone = ridOf(0x13);
  const gap = makeSeat();
  gap.seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(E - 55_000) && s.atMs < BigInt(E - 10_000)));
  await runUntilDropped(gap.seat, { roundId: ridGap, window: WINDOW });
  assert.equal(gap.logs.length, 1);
  assert.match(gap.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridGap)}: no word signed \\(window not read \\(end average: 50 s gap\\)\\)`));

  const none = makeSeat();
  await runUntilDropped(none.seat, { roundId: ridNone, window: WINDOW });
  assert.equal(none.logs.length, 1);
  assert.match(none.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridNone)}: no word signed \\(window not read \\(start average: no reading in force\\)\\)`));
});

test('#5962 window not read logs the last reason when it changes between passes', async () => {
  const rid = ridOf(0x18);
  const { seat, logs } = makeSeat();
  seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(S - 55_000) && s.atMs < BigInt(S - 10_000)));
  seat.due = () => [{ roundId: rid, window: WINDOW }];
  await seat.pass();
  seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(E - 55_000) && s.atMs < BigInt(E - 10_000)));
  await seat.pass();
  seat.due = () => [];
  await seat.pass();
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(window not read \\(end average: 50 s gap\\)\\)`));
});

test('#5962 no opening value logs once', async () => {
  const rid = ridOf(0x14);
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: true, out: 'Up' }) });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.RISES }, outcomes: ['Up', 'Down'] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(no opening value\\)`));
});

test('#5962 source gave no answer logs its why', async () => {
  const rid = ridOf(0x15);
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: false, why: 'timeout' }) });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(source gave no answer: timeout\\)`));
});

test('#5962 source names no outcome logs once', async () => {
  const rid = ridOf(0x16);
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: true, out: 'Maybe' }) });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(source names no outcome\\)`));
});

test('#5962 outcome rule failure logs its why', async () => {
  const rid = ridOf(0x17);
  const { seat, logs } = makeSeat();
  seat.samples = fullSamples().map((s) => ({ atMs: s.atMs, price: 0n }));
  await runUntilDropped(seat, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(outcome rule: .*\\)`));
});

test('#5962 signed round and not-drawn round log nothing; silent round logs once and clears memory', async () => {
  const ridSigned = ridOf(0x21), ridNotDrawn = ridOf(0x22), ridSilent = ridOf(0x23);
  const checked = new Set();
  const { seat, logs } = makeSeat({
    attestorsFor: (rid) => { const h = toHex(rid); checked.add(h); return h === toHex(ridNotDrawn) ? KEYS.slice(1) : KEYS; },
  });
  seat.samples = fullSamples();
  await runUntilDropped(seat, { roundId: ridSigned, window: WINDOW });
  assert.ok(seat.served(ridSigned));
  await runUntilDropped(seat, { roundId: ridNotDrawn, window: WINDOW });
  assert.ok(checked.has(toHex(ridNotDrawn)));
  assert.deepEqual(logs, []);

  seat.samples = [];
  seat.due = () => [{ roundId: ridSilent, window: WINDOW }];
  for (let i = 0; i < 4; i++) await seat.pass();
  assert.equal(logs.length, 0, 'not logged while still in due()');
  assert.equal(seat.unsigned.size, 1);
  seat.due = () => [];
  await seat.pass();
  await seat.pass();
  assert.equal(logs.length, 1);
  assert.equal(seat.unsigned.size, 0, 'memory cleared after leaving due()');
});

test('#5962 draw missing on first pass only: drawn logs real reason, not-drawn logs nothing', async () => {
  const ridDrawn = ridOf(0x28), ridNotDrawn = ridOf(0x29);
  let ready = false;
  const { seat, logs } = makeSeat({
    attestorsFor: (rid) => (!ready ? null : toHex(rid) === toHex(ridNotDrawn) ? KEYS.slice(1) : KEYS),
  });
  seat.due = () => [{ roundId: ridDrawn, window: WINDOW }, { roundId: ridNotDrawn, window: WINDOW }];
  await seat.pass();
  ready = true;
  await seat.pass();
  seat.due = () => [];
  await seat.pass();
  assert.equal(logs.length, 1, `expected 1 line, got ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(ridDrawn)}: no word signed \\(window not read \\(start average: no reading in force\\)\\)`));
});

test('#5962 draw lookup throwing on a departing round does not prevent a due plain round from signing', async () => {
  const ridGone = ridOf(0x2a), ridGood = ridOf(0x2b);
  const { seat, logs } = makeSeat({
    attestorsFor: (rid) => (toHex(rid) === toHex(ridGone) ? null : KEYS),
    drawFor: (rid) => { if (toHex(rid) === toHex(ridGone)) throw new Error('roster down'); return { keys: KEYS, why: null }; },
  });
  seat.samples = fullSamples();
  seat.due = () => [{ roundId: ridGone, window: WINDOW }];
  await seat.pass();
  assert.equal(seat.served(ridGone), null, 'departing round was not signed');
  seat.due = () => [{ roundId: ridGood, window: WINDOW }];
  await seat.pass();
  assert.ok(seat.served(ridGood), 'the plain round was still signed');
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(ridGone)}: no word signed \\(no draw: roster down\\)`));

  const ridPlainThrow = ridOf(0x2e), ridAfter = ridOf(0x20);
  const plainThrow = makeSeat({
    attestorsFor: (rid) => { if (toHex(rid) === toHex(ridPlainThrow)) throw new Error('chain read failed'); return KEYS; },
    drawFor: (rid) => { if (toHex(rid) === toHex(ridPlainThrow)) throw new Error('departure read failed'); return { keys: KEYS, why: null }; },
  });
  plainThrow.seat.samples = fullSamples();
  plainThrow.seat.due = () => [{ roundId: ridPlainThrow, window: WINDOW }, { roundId: ridAfter, window: WINDOW }];
  await assert.rejects(() => plainThrow.seat.pass(), /chain read failed/);
  assert.deepEqual(plainThrow.logs, []);
  plainThrow.seat.due = () => [];
  await plainThrow.seat.pass();
  assert.equal(plainThrow.logs.length, 2);
  assert.ok(plainThrow.logs.some((l) => l.includes(`[attest] ${shortOf(ridPlainThrow)}: no word signed (round failed: chain read failed)`)));
  assert.ok(plainThrow.logs.some((l) => l.includes(`[attest] ${shortOf(ridAfter)}: no word signed (not tried while due)`)));

  const ridSrcThrow = ridOf(0x2f);
  let srcCalls = 0;
  const srcThrow = makeSeat({
    attestorsFor: () => { throw new Error('chain read failed'); },
    drawFor: () => ({ keys: KEYS, why: null }),
    runSource: async () => { srcCalls++; return { ok: false, why: 'should not run' }; },
  });
  srcThrow.seat.due = () => [{ roundId: ridSrcThrow, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] }];
  await srcThrow.seat.pass();
  assert.equal(srcCalls, 0, 'source was not asked when draw lookup threw');
  assert.deepEqual(srcThrow.logs, []);
  srcThrow.seat.due = () => [];
  await srcThrow.seat.pass();
  assert.equal(srcThrow.logs.length, 1);
  assert.match(srcThrow.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridSrcThrow)}: no word signed \\(round failed: chain read failed\\)`));
});

test('#5962 a throwing sign propagates as at the base', async () => {
  const rid = ridOf(0x24);
  const { seat, logs } = makeSeat({ sign: () => { throw new Error('key locked'); } });
  seat.samples = fullSamples();
  seat.due = () => [{ roundId: rid, window: WINDOW }];
  await assert.rejects(() => seat.pass(), /key locked/);
  assert.deepEqual(logs, []);
  seat.due = () => [];
  await seat.pass();
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(round failed: key locked\\)`));
});

test('#5962 a round that fails first and is signed later logs nothing', async () => {
  const rid = ridOf(0x25);
  let answer = { ok: false, why: 'temporary outage' };
  const { seat, logs } = makeSeat({ runSource: async () => answer });
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  seat.due = () => [r];
  await seat.pass();
  assert.equal(seat.served(rid), null, 'first pass failed');
  answer = { ok: true, out: 'Yes' };
  await seat.pass();
  assert.ok(seat.served(rid), 'second pass signed');
  seat.due = () => [];
  await seat.pass();
  assert.deepEqual(logs, []);
});

test('#5962 the last reason is logged, not the first', async () => {
  const rid = ridOf(0x26);
  let answer = { ok: false, why: 'first error' };
  const { seat, logs } = makeSeat({ runSource: async () => answer });
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  seat.due = () => [r];
  await seat.pass();
  answer = { ok: false, why: 'second error' };
  await seat.pass();
  seat.due = () => [];
  await seat.pass();
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(source gave no answer: second error\\)`));
});

test('#5962 a failed or throwing last draw lookup keeps an already known reason', async () => {
  const ridRefused = ridOf(0x2c), ridThrown = ridOf(0x2d);
  let drawResult = { keys: KEYS, why: null };
  const refused = makeSeat({
    runSource: async () => ({ ok: false, why: 'known failure' }),
    drawFor: () => drawResult,
  });
  const r1 = { roundId: ridRefused, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  refused.seat.due = () => [r1];
  await refused.seat.pass();
  drawResult = { keys: null, why: 'late lookup failed' };
  refused.seat.due = () => [];
  await refused.seat.pass();
  assert.equal(refused.logs.length, 1);
  assert.match(refused.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridRefused)}: no word signed \\(source gave no answer: known failure\\)`));

  const thrown = makeSeat({
    runSource: async () => ({ ok: false, why: 'known failure' }),
    drawFor: () => { throw new Error('roster down'); },
  });
  const r2 = { roundId: ridThrown, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  thrown.seat.due = () => [r2];
  await thrown.seat.pass();
  thrown.seat.due = () => [];
  await thrown.seat.pass();
  assert.equal(thrown.logs.length, 1);
  assert.match(thrown.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridThrown)}: no word signed \\(source gave no answer: known failure\\)`));
});

test('#5962 a throwing source round sets its reason and replaces an older one', async () => {
  const rid = ridOf(0x27);
  let mode = 'fail';
  const { seat, logs } = makeSeat({
    runSource: async () => { if (mode === 'fail') return { ok: false, why: 'old reason' }; throw new Error('boom'); },
  });
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  seat.due = () => [r];
  await seat.pass();
  mode = 'throw';
  await seat.pass();
  seat.due = () => [];
  await seat.pass();
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(round failed: boom\\)`));
});

test('#5962 nine source rounds with a dead source log nine lines', async () => {
  const rounds = Array.from({ length: 9 }, (_, i) => ({
    roundId: ridOf(0x30 + i), window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'],
  }));
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: false, why: 'dead' }) });
  seat.due = () => rounds;
  await seat.pass();
  await seat.pass();
  seat.due = () => [];
  await seat.pass();
  assert.equal(logs.length, 9, `expected 9 log lines, got ${logs.length}: ${JSON.stringify(logs)}`);
  for (const r of rounds) assert.ok(logs.some((l) => l.includes(`[attest] ${shortOf(r.roundId)}: no word signed (`)), `missing line for ${shortOf(r.roundId)}`);
  assert.ok(logs.some((l) => l.includes('source gave no answer: dead')));
  assert.ok(logs.some((l) => l.includes('not tried while due')));
});

test('#5962 not-drawn round stays silent when final draw lookup fails (plain and source)', async () => {
  for (const r of [
    { roundId: ridOf(0x41), window: WINDOW },
    { roundId: ridOf(0x42), window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] },
  ]) {
    let seenWhileDue = 0, flushed = 0, sourceRan = 0;
    const { seat, logs } = makeSeat({
      attestorsFor: () => { seenWhileDue++; return KEYS.slice(1); },
      drawFor: () => { flushed++; return { keys: null, why: 'no chain view' }; },
      runSource: async () => { sourceRan++; return { ok: false, why: 'should not run' }; },
    });
    await runUntilDropped(seat, r, 1);
    assert.ok(seenWhileDue > 0 && flushed === 1 && sourceRan === 0);
    assert.deepEqual(logs, []);
  }
});

test('#5962 not-drawn round stays silent when final or later draw lookup throws', async () => {
  let plainSeen = 0, plainFlushed = 0;
  const plain = makeSeat({
    attestorsFor: () => { plainSeen++; if (plainSeen === 1) return KEYS.slice(1); throw new Error('roster down'); },
    drawFor: () => { plainFlushed++; throw new Error('roster down'); },
  });
  plain.seat.due = () => [{ roundId: ridOf(0x43), window: WINDOW }];
  await plain.seat.pass();
  await assert.rejects(() => plain.seat.pass(), /roster down/);
  plain.seat.due = () => [];
  await plain.seat.pass();
  assert.ok(plainSeen >= 2 && plainFlushed === 1);
  assert.deepEqual(plain.logs, []);

  let srcCalls = 0, srcFlushed = 0;
  const src = makeSeat({
    attestorsFor: () => { srcCalls++; if (srcCalls === 1) return KEYS.slice(1); throw new Error('roster down'); },
    drawFor: () => { srcFlushed++; throw new Error('roster down'); },
    runSource: async () => ({ ok: false, why: 'should not run' }),
  });
  await runUntilDropped(src.seat, { roundId: ridOf(0x44), window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] }, 2);
  assert.ok(srcCalls >= 2 && srcFlushed === 1);
  assert.deepEqual(src.logs, []);
});

test('#5962 a later lookup that includes this seat overrides an earlier not-drawn lookup', async () => {
  const ridFlush = ridOf(0x45), ridDue = ridOf(0x46);
  const onFlush = makeSeat({
    attestorsFor: () => KEYS.slice(1),
    drawFor: () => ({ keys: KEYS, why: null }),
  });
  await runUntilDropped(onFlush.seat, { roundId: ridFlush, window: WINDOW }, 1);
  assert.equal(onFlush.logs.length, 1);
  assert.match(onFlush.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridFlush)}: no word signed \\(not tried while due\\)`));

  let step = 0, clock = E + 6000;
  const whileDue = makeSeat({
    now: () => clock,
    attestorsFor: () => (step++ === 0 ? KEYS.slice(1) : KEYS),
    drawFor: () => ({ keys: null, why: 'no chain view' }),
  });
  whileDue.seat.due = () => [{ roundId: ridDue, window: WINDOW }];
  await whileDue.seat.pass();
  clock = E + 1000;
  await whileDue.seat.pass();
  whileDue.seat.due = () => [];
  await whileDue.seat.pass();
  assert.equal(whileDue.logs.length, 1);
  assert.match(whileDue.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridDue)}: no word signed \\(no draw: no chain view\\)`));
});

test('#5962 multiline and overlong reasons log one bounded physical line', async () => {
  const ridSrc = ridOf(0x47), ridDraw = ridOf(0x48);
  const src = makeSeat({
    runSource: async () => ({ ok: false, why: `line1\nline2\r\nline3\u2028line4\u2029line5\x00${'x'.repeat(300)}` }),
  });
  await runUntilDropped(src.seat, { roundId: ridSrc, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] }, 1);
  assert.equal(src.logs.length, 1);
  assert.doesNotMatch(src.logs[0], /[\p{Cc}\u2028\u2029]/u);
  const m = src.logs[0].match(/no word signed \((.*)\)$/);
  assert.ok(m && m[1].length <= 200, `expected bounded reason, got ${m && m[1].length}`);

  const draw = makeSeat({
    attestorsFor: () => null,
    drawFor: () => ({ keys: null, why: 'bad\nview\u2028here\r\nend' }),
  });
  await runUntilDropped(draw.seat, { roundId: ridDraw, window: WINDOW }, 1);
  assert.equal(draw.logs.length, 1);
  assert.doesNotMatch(draw.logs[0], /[\p{Cc}\u2028\u2029]/u);
});

test('#5962 a 30001 ms gap does not read 30 s gap', async () => {
  const rid = ridOf(0x49);
  const { seat, logs } = makeSeat();
  seat.samples = [...fullSamples(S - 120_000, E - 40_000), { atMs: BigInt(E - 30_001), price: 4_700_000n }];
  await runUntilDropped(seat, { roundId: rid, window: WINDOW }, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(window not read \\(end average: 30001 ms gap\\)\\)`));
});
