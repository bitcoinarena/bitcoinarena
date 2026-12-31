// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4745 (wf20 d1-game-halt 1): a hostile game's slow core starves the auditor of every other game's rounds.
// RoundAuditor.pass() walks the due rounds one after another and awaits each entry's replay in turn, with no budget per round.
// A game author publishes a core whose replay takes just under the sandbox's CALL_MS (120 s) - within the limit, so its committee
// signs its runs - and plays (or gets played) a round of it with a handful of entries. A drawn auditor's pass spends N x ~110 s on
// that round; an honest round of ANOTHER game, due and well in time when the pass began, is reached only after its close - AUDIT_LEAD_MS
// and is marked 'late' for good: no AUDIT, its auditor unpaid, the round unaudited.
// SAFE: a slow round of one game must not make another game's round, in time when the pass began, miss its AUDIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoundAuditor } from '../src/round-auditor.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { vrfSecretFor } from '../../arena-protocol/src/auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const { secp256k1, schnorr } = await import('@noble/curves/secp256k1.js');
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const secret = taggedHash('test/wf20-d1-1', new Uint8Array(1));
const selfKey = schnorr.getPublicKey(secret);
const hostile = taggedHash('test/round', new Uint8Array([1]));
const honest = taggedHash('test/round', new Uint8Array([2]));
const entriesOf = (seed, n) => Array.from({ length: n }, (_, i) => ({ entryId: new Uint8Array(32).fill(seed + i), runId: new Uint8Array(32).fill(100 + seed + i) }));
const hostileEntries = entriesOf(1, 8), honestEntries = entriesOf(50, 3);
const census = { eligible: new Map([[toHex(selfKey), 1n]]), total: 1n };

test('a slow core of one game does not make an honest round of another game miss its AUDIT', async () => {
  let t = 1_000_000;
  const posted = [];
  const a = new RoundAuditor({
    selfKey, prove: (alpha) => vrf.prove(vrfSecretFor(secret, secp256k1.Point), alpha), outputOf: (pi) => vrf.proofToHash(pi),
    sign: (d) => schnorr.sign(d, secret),
    // the hostile game's round opened first (DB order); both windows open and far from their close when the pass begins
    due: () => [{ roundId: hostile, closeMs: t + 3_600_000 }, { roundId: honest, closeMs: 1_000_000 + 10 * 60_000 }].filter((r) => r.closeMs > 0),
    eligibleFor: () => census,
    entriesFor: async (rid) => (toHex(rid) === toHex(hostile) ? hostileEntries : honestEntries),
    replay: async (rid, eid) => {
      const list = toHex(rid) === toHex(hostile) ? hostileEntries : honestEntries;
      if (toHex(rid) === toHex(hostile)) t += 110_000;   // the hostile core's replay: just under CALL_MS, as signed
      else t += 1_400;                                      // an honest replay (~1.4 s measured live)
      return list.find((e) => toHex(e.entryId) === toHex(eid)).runId;
    },
    object: async () => true,
    post: async (_signed, rid) => { posted.push(toHex(rid)); return 7; },
    now: () => t,
  });
  await a.pass();
  assert.ok(posted.includes(toHex(honest)),
    `the honest round (due 10 min ahead when the pass began) got no AUDIT: marked '${a.done.get(toHex(honest))}' after the hostile round's replays took ${(t - 1_000_000) / 1000} s`);
});

// kanban #4745: the same with both rounds closing together and the hostile one listed first - taking the soonest close first is not
// enough; the entries are replayed in turns, so the honest round waits one hostile replay per entry of its own, not all eight
test('rounds closing together: the honest round is replayed in turns with the slow one and still gets its AUDIT', async () => {
  let t = 1_000_000;
  const posted = [];
  const close = 1_000_000 + 10 * 60_000;
  const a = new RoundAuditor({
    selfKey, prove: (alpha) => vrf.prove(vrfSecretFor(secret, secp256k1.Point), alpha), outputOf: (pi) => vrf.proofToHash(pi),
    sign: (d) => schnorr.sign(d, secret),
    due: () => [{ roundId: hostile, closeMs: close }, { roundId: honest, closeMs: close }],
    eligibleFor: () => census,
    entriesFor: async (rid) => (toHex(rid) === toHex(hostile) ? hostileEntries : honestEntries),
    replay: async (rid, eid) => {
      const list = toHex(rid) === toHex(hostile) ? hostileEntries : honestEntries;
      t += toHex(rid) === toHex(hostile) ? 110_000 : 1_400;
      return list.find((e) => toHex(e.entryId) === toHex(eid)).runId;
    },
    object: async () => true,
    post: async (_signed, rid) => { posted.push(toHex(rid)); return 7; },
    now: () => t,
  });
  await a.pass();
  assert.ok(posted.includes(toHex(honest)), `honest round marked '${a.done.get(toHex(honest))}'`);
  // the slow round is left as soon as its own lead passes: no replay of it is started after close - AUDIT_LEAD_MS
  assert.equal(a.done.get(toHex(hostile)), 'late');
  assert.ok(t <= close - 30_000 + 110_000, `a replay was started after the lead: ${t}`);
});
