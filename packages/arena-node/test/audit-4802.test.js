// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4802 (wf1489 run #4535) d2-longrun-client-1: a node whose page was once PROVEN wrong (fixed since, matched by 3 checkers of 2 operators for days)
// stays "mismatch" - listed apart on every login page and seat - for the whole 30-day history, held there by ONE census checker that signs a
// bare (unproven) MISMATCH every few hours. The heal clock (pageStateOf `since`) restarts at the newest mismatch of ANY checker, while a lone
// unproven mismatch is otherwise "not a quorum".
// Safe behaviour: after 24 h of quorum matches following the proven mismatch, a lone unproven mismatch of one checker does not keep the node apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, decodePageCheck, pageStateOf, pathHashOf, RESULT, STATE, DAY_MS } from '../../arena-client/src/page-check.js';

const hex = (b) => Buffer.from(b).toString('hex');
const secretOf = (i) => Uint8Array.from(Buffer.alloc(32, i));
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const NOW = 1_800_000_000_000;
function check({ checker, result = RESULT.MATCH, atMs }) {
  return decodePageCheck(encodePageCheck({ subject: keyOf(9), checker: keyOf(checker), bundle: Buffer.from('aa'.repeat(32), 'hex'), result,
    pathHash: pathHashOf('verify.html'), bodyHash: Buffer.from('bb'.repeat(32), 'hex'), atMs }, secretOf(checker)));
}

test('d2-longrun-client-1: one checker\'s unproven mismatches keep a repaired node apart for 30 days', () => {
  const ops = { [hex(keyOf(1))]: 'A', [hex(keyOf(2))]: 'A', [hex(keyOf(3))]: 'B', [hex(keyOf(4))]: 'C', [hex(keyOf(5))]: 'D' };
  const operatorOf = (k) => ops[k] || null;
  // day 0: checker 4 proves a wrong file (the node signed it itself); the node operator fixes it within the hour
  const provenAt = NOW - 10 * DAY_MS;
  const proven = check({ checker: 4, result: RESULT.MISMATCH, atMs: provenAt });
  const isProven = (c) => c.hex === proven.hex;
  // since then: checkers 1, 2, 3 (operators A, A, B) and 4 match every 6 hours
  const matches = [];
  for (let t = provenAt + 3600e3; t <= NOW - 600e3; t += 6 * 3600e3) for (const i of [1, 2, 3, 4]) matches.push(check({ checker: i, atMs: t }));
  // honest control: healed after 24 h of quorum matches
  const honest = pageStateOf([proven, ...matches], { nowMs: NOW, operatorOf, proven: isProven, selfOf: hex(keyOf(9)) });
  assert.equal(honest.state, STATE.MATCHES, 'control: the repaired node is back to matches');
  // attacker: census checker 5 (its own operator) signs a bare MISMATCH (no evidence) every 12 hours
  const lone = [];
  for (let t = provenAt + 12 * 3600e3; t <= NOW - 60e3; t += 12 * 3600e3) lone.push(check({ checker: 5, result: RESULT.MISMATCH, atMs: t }));
  const s = pageStateOf([proven, ...matches, ...lone], { nowMs: NOW, operatorOf, proven: isProven, selfOf: hex(keyOf(9)) });
  assert.notEqual(s.state, STATE.MISMATCH,
    `ten days after its one proven mismatch and with quorum matches every 6 h since, one checker's lone unproven mismatches keep the node apart (state ${s.state}, since ${(NOW - s.since) / 60e3} min ago)`);
});
