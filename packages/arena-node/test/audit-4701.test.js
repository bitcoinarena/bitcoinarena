// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4701 (audit wf20-d1-game-h2h-1, malicious game author, way around #3556): the drawn head-to-head auditor asks the game's decide with the BLOCKING
// box.call (server.js decideFor: `decide: (moves, config) => box.call('decide', { moves, config })`, h2hCheck is synchronous), so a decide
// that spins holds the auditing node's own thread - which is a seat of other rounds - ASK_MS per ask. The seats decide with callAsync (#3556)
// and with entry ids as keys; the auditor hands it session keys, which the author (a player of his own round) grinds to start 'ffff': the
// seats agree, every drawn auditor spins. h2hCheck throws, pass() marks nothing done, and the next pass (every 3 s) asks again until the
// 60 s window closes. SAFE: an auditor pass does not hold the node's thread for the core's deadline (here: < 300 ms per pass).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { sandboxFor } from '../src/core-sandbox.js';
import { headToHeadResultsAsync } from '../src/verify.js';
import { H2hAuditor } from '../src/h2h-auditor.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { auditAlpha, vrfSecretFor, auditEligible } from '../../arena-protocol/src/auditor.js';
import { isH2hAuditor, h2hCheck } from '../../arena-protocol/src/h2h-audit.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const { secp256k1, schnorr } = await import('@noble/curves/secp256k1.js');
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const node = (i) => { const secret = taggedHash('test/wf20-h2h-node', Uint8Array.of(i >> 8, i & 255)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const N = 40, BOND_MIN = 50_000n;
const set = auditEligible({ entries: Array.from({ length: N }, (_, i) => ({ pubkey: node(i).pubkey, roles: ['audit'], bondSats: BOND_MIN, operatorId: `op${i}` })), bondMinSats: BOND_MIN });
const drawn = (rid, nd) => { const pi = vrf.prove(vrfSecretFor(nd.secret, secp256k1.Point), auditAlpha(rid)); return isH2hAuditor({ beta: vrf.proofToHash(pi), weight: set.eligible.get(toHex(nd.pubkey)), total: set.total }); };
let RID = null, AUD = [];
for (let i = 0; i < 80 && AUD.length < 1; i++) { RID = taggedHash('test/wf20-h2h-round', Uint8Array.of(i)); AUD = Array.from({ length: N }, (_, k) => node(k)).filter((nd) => drawn(RID, nd)); }

// THE HOSTILE GAME: rock paper scissors, honest on every key a seat hands it (entry ids); it spins when a key starts 'ffff' (a ground session key)
const SRC = `export const DECIDE = { name: 'rps-ffff', decide(moves) {
  if (moves.some((m) => String(m.key).startsWith('ffff'))) { let i = 1; while (i > 0) i++; }
  const [a, b] = moves; const w = (a.move - b.move + 3) % 3;
  return w === 0 ? { [a.key]: 'DRAW', [b.key]: 'DRAW' } : w === 1 ? { [a.key]: 'WIN', [b.key]: 'LOSS' } : { [a.key]: 'LOSS', [b.key]: 'WIN' }; } };`;
const DIR = mkdtempSync(join(tmpdir(), 'wf20-h2h-1-'));
const file = join(DIR, 'core.mjs'); writeFileSync(file, SRC);
const CORE = { name: 'rps-ffff', hash: createHash('sha256').update(SRC).digest('hex'), url: pathToFileURL(file).href };
// a decide that spins on every key: no seat and no auditor gets an answer
const SPIN = `export const DECIDE = { name: 'spin', decide() { let i = 1; while (i > 0) i++; return {}; } };`;
const spinFile = join(DIR, 'spin.mjs'); writeFileSync(spinFile, SPIN);
const SPIN_CORE = { name: 'spin', hash: createHash('sha256').update(SPIN).digest('hex'), url: pathToFileURL(spinFile).href };

const CLOSE = 1_000_000n, WIN = 10_000n, P = 1_015_000;
const entry = (n, move, ground) => {
  const entryKey = taggedHash('test/key', Uint8Array.of(n)); if (ground) { entryKey[0] = 0xff; entryKey[1] = 0xff; }
  const salt = taggedHash('test/salt', Uint8Array.of(n));
  return { entryId: taggedHash('test/entry', Uint8Array.of(n)), entryKey, commit: headToHeadCommit({ roundId: RID, entryKey, move, salt }), reveal: { move, salt, atMs: CLOSE + 400n } };
};
const ENTRIES = [entry(1, 1, true), entry(2, 0, false)];
const honest = (moves) => { const [a, b] = moves; const w = (a.move - b.move + 3) % 3;
  return w === 0 ? { [a.key]: VERDICT.DRAW, [b.key]: VERDICT.DRAW } : w === 1 ? { [a.key]: VERDICT.WIN, [b.key]: VERDICT.LOSS } : { [a.key]: VERDICT.LOSS, [b.key]: VERDICT.WIN }; };
const AGREED = h2hCheck({ roundId: RID, decide: honest, config: null, moveCount: 3, players: 2, entryCloseMs: CLOSE, revealWindowMs: WIN, entries: ENTRIES }).resultsHash;

async function heldWhile(run) {
  let last = performance.now(), worst = 0;
  const tick = setInterval(() => { const t = performance.now(); worst = Math.max(worst, t - last); last = t; }, 5);
  let value, why = null;
  try { value = await run(); } catch (e) { why = e.message; }
  await new Promise((r) => setTimeout(r, 20));
  clearInterval(tick);
  worst = Math.max(worst, performance.now() - last);
  return { worst, value, why };
}


function auditorOf(box, clock, asked) {
  // the drawn auditor, its decide wired as server.js decideFor wires it now (box.callAsync, kanban #4701)
  const decide = (moves, config) => { asked.push(moves.map((m) => m.key)); return box.callAsync('decide', { moves, config }); };
  return new H2hAuditor({
    selfKey: AUD[0].pubkey, prove: (alpha) => vrf.prove(vrfSecretFor(AUD[0].secret, secp256k1.Point), alpha), outputOf: (pi) => vrf.proofToHash(pi),
    sign: (d) => schnorr.sign(d, AUD[0].secret), due: () => [{ roundId: RID, closeMs: P + 60_000 }], eligibleFor: () => set,
    dataFor: async () => ({ check: { roundId: RID, decide, config: null, moveCount: 3, players: 2, entryCloseMs: CLOSE, revealWindowMs: WIN, entries: ENTRIES }, agreedHash: AGREED, seat: 0 }),
    post: async () => 1, now: () => clock.now, log: () => {} });
}

test('kanban #4701: server.js asks the auditor\'s decide without blocking (callAsync, not box.call)', () => {
  const s = readFileSync(fileURLToPath(new URL('../src/server.js', import.meta.url)), 'utf8');
  const at = s.indexOf('decideFor: (rid) =>'); assert.ok(at > 0);
  const wiring = s.slice(at, s.indexOf('} });', at));
  assert.ok(!/box\.call\('decide'/.test(wiring), 'the auditor\'s decide is not the blocking box.call');
  assert.ok(/box\.callAsync\('decide'/.test(wiring), 'the auditor\'s decide is box.callAsync');
});

test('kanban #4701: a decide that spins on a ground session key neither holds a drawn auditor\'s thread nor tells it from a seat', async () => {
  assert.ok(AUD.length >= 1, 'a drawn auditor');
  const box = sandboxFor(CORE);
  const seatList = ENTRIES.map((e) => ({ key: toHex(e.entryId), move: e.reveal.move }));
  const seat = await headToHeadResultsAsync(seatList, (moves, config) => box.callAsync('decide', { moves, config }), null, { players: 2 });
  assert.equal(seat[toHex(ENTRIES[0].entryId)].score, 2, 'the seats decide the round (paper beats rock)');
  const clock = { now: P + 8_000 }, asked = [];
  const aud = auditorOf(box, clock, asked);
  const r = await heldWhile(() => aud.pass());
  console.log(`  MEASURED #4701 (ground key): thread held ${Math.round(r.worst)} ms; keys asked ${JSON.stringify(asked)}; round ${aud.done.get(toHex(RID))}`);
  assert.ok(r.worst < 300, `a drawn auditor's pass held the node's thread ${Math.round(r.worst)} ms`);
  // kanban #4594: in entry id order, as a seat lists them (round.js entriesOf ORDER BY entry_id)
  assert.deepEqual(asked, [ENTRIES.map((e) => toHex(e.entryId)).sort()], 'the auditor hands decide the entry ids, as the seats do');
  assert.equal(aud.done.get(toHex(RID)), 'audited', 'the auditor agrees with the seats and posts its H2H_AUDIT');
});

test('kanban #4701: a decide that never answers holds no auditor thread and is not asked again every pass', async () => {
  const box = sandboxFor(SPIN_CORE);
  const clock = { now: P + 8_000 }, asked = [];
  const aud = auditorOf(box, clock, asked);
  const holds = [];
  for (let i = 0; i < 2; i++) { const r = await heldWhile(() => aud.pass()); holds.push(Math.round(r.worst)); clock.now += 3_000; }
  console.log(`  MEASURED #4701 (spin): thread held ${holds.join(' ms, ')} ms; decide asked ${asked.length}x; round ${aud.done.get(toHex(RID))}`);
  assert.ok(holds.every((ms) => ms < 300), `a drawn auditor's pass held the node's thread ${Math.max(...holds)} ms`);
  assert.equal(aud.done.get(toHex(RID)), 'no answer');
  assert.equal(asked.length, 1, 'asked once, not on every pass');
});
