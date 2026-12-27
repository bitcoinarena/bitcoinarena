// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6027: the hosted Next Block price script (tools/hosted-nextblock/prices.js) must hand the committee's certification
// signatures (certSigs) to submitAttestedSample / submitAttestedTape when the round's seats serve a certified set - a round of
// protocol 42 refuses a player-assembled reading set at tick 0 ("requires a committee-certified sample"), and the run is a forfeit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../../tools/hosted-nextblock/prices.js', import.meta.url), 'utf8');
const h = (c, n) => c.repeat(n);
const K1 = h('a', 64), K2 = h('b', 64), K3 = h('c', 64), C1 = h('d', 64), C2 = h('e', 64);
const sig = (c) => h(c, 128);

function load(answer) {
  const sent = { sample: [], tape: [] };
  const client = { offered: 0, submitAttestedSample: (x) => sent.sample.push(x), submitAttestedTape: (x) => sent.tape.push(x) };
  const win = {
    unityInstance: { Module: { arenaNet: { inWorld: true, client } } },
    fetch: async () => ({ status: 200, ok: true, json: async () => answer() }),
  };
  const ctx = { window: win, console: { log() {} }, setInterval: () => 1, clearInterval() {}, AbortSignal: { timeout: () => undefined },
    ARENACLIENT: { centsToTapeUnits: (c) => c }, Promise, Map, Set, JSON, Math, Number, Array, String, Uint8Array, parseInt };
  ctx.fetch = win.fetch;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { P: win.ARENA_PRICES, sent, client };
}

const readings = [{ key: K1, priceCents: 100, signature: sig('1') }, { key: K2, priceCents: 100, signature: sig('2') }, { key: K3, priceCents: 100, signature: sig('3') }];
const certSigs = [{ key: C1, signature: sig('4') }, { key: C2, signature: sig('5') }];
const tapePrices = Array.from({ length: 64 }, () => 100);
const tReadings = readings.map((r) => ({ key: r.key, prices: tapePrices.slice(), signature: r.signature }));

test('#6027 a certified sample and tape served by the seats go into the batch WITH their certSigs', async () => {
  const answer = () => ({ feed: true, samples: [{ tick: 0, priceCents: 100, readings, certSigs }],
    tape: { prices: tapePrices, readings: tReadings, certSigs } });
  const { P, sent } = load(answer);
  P.watch('ab'.repeat(32), ['https://s1', 'https://s2', 'https://s3']);
  await new Promise((r) => setTimeout(r, 20));
  const core = { step() {}, submitSample() {}, submitTape() {} };
  P.wrap(core);
  core.step({});
  assert.equal(sent.tape.length, 1, 'the tape was applied');
  assert.equal(sent.sample.length, 1, 'the tick-0 sample was applied');
  assert.ok(Array.isArray(sent.tape[0].certSigs) && sent.tape[0].certSigs.length === 2, 'the tape carries the committee certSigs');
  assert.ok(Array.isArray(sent.sample[0].certSigs) && sent.sample[0].certSigs.length === 2, 'the sample carries the committee certSigs');
  assert.equal(sent.sample[0].readings.length, 3);
});

test('#6027 seats serving readings only (protocol 41) still give a sample without certSigs', async () => {
  const answer = () => ({ feed: true, samples: [{ tick: 0, priceCents: 100, readings }] });
  const { P, sent } = load(answer);
  P.watch('cd'.repeat(32), ['https://s1', 'https://s2', 'https://s3']);
  await new Promise((r) => setTimeout(r, 20));
  const core = { step() {}, submitSample() {}, submitTape() {} };
  P.wrap(core);
  core.step({});
  assert.equal(sent.sample.length, 1);
  assert.equal(sent.sample[0].certSigs, undefined);
  assert.equal(sent.sample[0].readings.length, 3);
});
