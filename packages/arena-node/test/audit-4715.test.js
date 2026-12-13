// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4715 (audit wf20 c1-pat-attest-2, P5 no limits): day-level.js levelHeld() re-checks the whole held certificate - every reading's and every
// countersignature's BIP-340 signature - on EVERY call, and the day round's entry door calls it for every entry new to the seat
// (round.js dayGate -> entryOpen -> levelHeld). A day round is free: a stranger posts entries under fresh keys, each one costs the seat's
// one thread ~12 Schnorr verifies of a certificate that stood long ago and never changes (it is kept first-wins).
// SAFE BEHAVIOUR: a certificate that stood is checked once; asking the gate again costs no signature check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CANDLE_S, dayLevelHash, dayLevelReadingId, dayLevelReadingsStand, dayLevelCertificateId } from '../../arena-protocol/src/day-level.js';
import { DayLevel, SERVE_AFTER_MS, LEAD_SLOT_MS, ENTRY_OPEN_AFTER_MS, VOID_AFTER_MS } from '../src/day-level.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = Date.UTC(2026, 10, 29);       // the day round of 2026-11-29: its level is 2026-11-28
const DAY = START / 1000 - 86400;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const dayOf = (d = 0) => Array.from({ length: 48 }, (_, i) => {
  const o = 9100000 + i * 1234 + d, c = o + (i % 2 ? -5000 : 7000);
  return [DAY + i * CANDLE_S, o, Math.max(o, c) + 2500, Math.min(o, c) - 3100, c];
});
// what each seat's sources answer: a few cents apart, seat 6 lies by $9,000
const READS = [0, 3, -2, 1, 2, 4, 900000];

function network({ reads = READS, down = new Set(), dbs = null, failing = new Set() } = {}) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(Buffer.from(CONTRACT_HEX, 'hex'));
  const bytes = encodeRoundContract({ ...base, nodes: keys.map((k) => k.pubkey), gameVerifySlots: 7, startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes);
  const rid = roundIdOf(contract);
  // the committee's order is the contract's: `order[r]` is the seat at rank r (rank 0 leads first)
  const order = contract.nodes.map((k) => keys.findIndex((x) => toHex(x.pubkey) === toHex(k)));
  const clock = { now: START };
  const seats = [], posts = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    if (down.has(i)) throw new Error('that seat is down');
    let got;
    const q = /^seat\d\/day-level\?round=([0-9a-f]{64})$/.exec(url);
    if (q) got = seats[i].list(q[1]);
    else {
      const door = /^seat\d\/(day-level-reading|day-level-sign|day-level-attested)$/.exec(url)[1];
      posts.push(door);
      const body = JSON.parse(o.body);
      got = door === 'day-level-reading' ? seats[i].reading(body) : door === 'day-level-sign' ? seats[i].sign(body) : seats[i].hold(body);
    }
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  const roundOf = (i) => ({ identity: keys[i], get pubkey() { return keys[i].pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
    openRounds: () => [{ roundId: rid, contract: bytes }], ...(dbs ? { db: dbs[i] } : {}) });
  const make = (i) => new DayLevel(roundOf(i), { dayRound: () => true, now: () => clock.now, fetcher, log: () => {},
    readDay: async (d) => { assert.equal(d, DAY); if (failing.has(i)) throw new Error('every source failed'); return { source: 'test', candles: dayOf(reads[i]) }; },
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) });
  keys.forEach((_, i) => seats.push(make(i)));
  const restart = (i) => { seats[i] = make(i); return seats[i]; };
  return { seats, rid, rh: toHex(rid), keys, clock, posts, restart, down, order };
}

const beatAll = async (net) => { for (const i of net.order) if (!net.down.has(i)) await net.seats[i].beat(); };
const readingOf = (net, i, candles) => ({ key: toHex(net.keys[i].pubkey), candles, signature: toHex(schnorr.sign(dayLevelReadingId({ roundId: net.rid, dayStartS: DAY, candles }), net.keys[i].secret)) });


test('the day round gate does not re-verify the held certificate on every entry', async () => {
  const net = network();
  net.clock.now = START + 1000;
  await beatAll(net); await beatAll(net);
  const s = net.seats[3];
  assert.ok(s.levelHeld(net.rid), 'the level is held');
  // one BIP-340 verify of a held reading, for scale
  const r0 = s.list(net.rh).certificate.readings[0];
  const id0 = dayLevelReadingId({ roundId: net.rid, dayStartS: DAY, candles: r0.candles });
  let t = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) schnorr.verify(Buffer.from(r0.signature, "hex"), id0, Buffer.from(r0.key, "hex"));
  const oneVerifyMs = Number(process.hrtime.bigint() - t) / 1e6 / 20;
  t = process.hrtime.bigint();
  for (let i = 0; i < 100; i++) assert.ok(s.entryOpen(net.rid, START + ENTRY_OPEN_AFTER_MS + i).ok);
  const gateMs = Number(process.hrtime.bigint() - t) / 1e6;
  const perEntry = gateMs / 100 / oneVerifyMs;
  assert.ok(perEntry < 1, `each entry at the day round's door costs ${perEntry.toFixed(1)} BIP-340 verifies (${(gateMs / 100).toFixed(2)} ms; one verify ${oneVerifyMs.toFixed(2)} ms) to re-check the certificate that stood`);
});


// the cost of one BIP-340 verify of a held reading, in ms (schnorr is frozen: verifies are counted by time)
function oneVerifyMs(s, net) {
  const r0 = s.list(net.rh).certificate.readings[0];
  const id0 = dayLevelReadingId({ roundId: net.rid, dayStartS: DAY, candles: r0.candles });
  const t = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) schnorr.verify(Buffer.from(r0.signature, 'hex'), id0, Buffer.from(r0.key, 'hex'));
  return Number(process.hrtime.bigint() - t) / 1e6 / 20;
}
const timed = (n, f) => { const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) f(i); return Number(process.hrtime.bigint() - t) / 1e6 / n; };

test('a replay of the held certificate (or one naming another level) at POST /day-level-attested costs no signature check', async () => {
  const net = network();
  net.clock.now = START + 1000;
  await beatAll(net); await beatAll(net);
  const s = net.seats[3];
  const cert = s.list(net.rh).certificate;
  assert.ok(cert, 'the level is held');
  const one = oneVerifyMs(s, net);
  const replay = timed(50, () => assert.equal(s.hold({ round: net.rh, certificate: cert }).kept, false));
  assert.ok(replay / one < 1, `a replay of the held certificate costs ${(replay / one).toFixed(1)} BIP-340 verifies`);
  const other = { ...cert, levelHash: 'ab'.repeat(32) };
  const differ = timed(50, () => assert.match(s.hold({ round: net.rh, certificate: other }).why, /a different level .* is refused/));
  assert.ok(differ / one < 1, `a certificate naming another level costs ${(differ / one).toFixed(1)} BIP-340 verifies before it is refused`);
  assert.equal(s.levelHeld(net.rid).levelHash, cert.levelHash, 'the first level is kept');
});

test('after a restart the held certificate on disk is checked once and serves the same level', async () => {
  const dbs = [1, 2, 3, 4, 5, 6, 7].map(() => new DatabaseSync(':memory:'));
  const net = network({ dbs });
  net.clock.now = START + 1000;
  await beatAll(net); await beatAll(net);
  const before = net.seats[2].levelHeld(net.rid);
  assert.ok(before);
  const s = net.restart(2);
  const first = s.levelHeld(net.rid);
  assert.ok(first, 'the certificate read back from disk stands');
  assert.equal(first.levelHash, before.levelHash);
  assert.deepEqual(first.candles, before.candles);
  const one = oneVerifyMs(s, net);
  const gate = timed(50, (i) => assert.ok(s.entryOpen(net.rid, START + ENTRY_OPEN_AFTER_MS + i).ok));
  assert.ok(gate / one < 1, `after a restart each entry costs ${(gate / one).toFixed(1)} BIP-340 verifies`);
});
