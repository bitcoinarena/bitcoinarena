// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4654 (wf20 d1 update-gossip 1): GET /update-stage gathers each fellow guardian's GET /release?nonce= answer keyed by the node key the ANSWER names
// (answers.set(a.node, a), last one wins), not by the peer it asked. One fellow guardian answers in another fellow's name with a junk signature:
// that fellow's own valid signed answer is overwritten, it reads SILENT (on trial), its healthy hour row is cleared, and with the attacker silent
// too, f = 2 places of 7 are taken on every ask - no guardian of the federation ever auto-updates.
// SAFE: a fellow's answer counts only from that fellow's own peer, or an answer in another's name never displaces a valid one.
// The gathering lines are taken from server.js as built (the route's own code), then stageDecision decides as the route does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { stageDecision, signReleaseAnswer, verifiedAnswer } from '../src/update-stage.js';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const from = src.indexOf('const answers = new Map(fed.members.map');
const loopAt = src.indexOf('for (const a of reads)', from);
const block = src.slice(from, src.indexOf('\n', loopAt));
// eslint-disable-next-line no-new-func
const gatherWith = new Function('fed', 'reads', 'toHex', 'nonce', 'verifiedAnswer', 'schnorrVerify', `${block}\nreturn answers;`);

const secrets = [1, 2, 3, 4, 5, 6, 7].map((i) => taggedHash('TEST/wf20-stage', Uint8Array.of(i)));
const keyOf = (s) => toHex(schnorr.getPublicKey(s));
const SEVEN = secrets.map(keyOf).sort();
const secretOf = new Map(secrets.map((s) => [keyOf(s), s]));
const verify = (sig, m, k) => { try { return schnorr.verify(sig, m, k); } catch { return false; } };
const NOW = Date.now(), V = '2026.2.1', OLD = '2026.2.0', NONCE = 'cd'.repeat(16);
const gather = (fed, reads, hex) => gatherWith(fed, reads, hex, NONCE, verifiedAnswer, verify);
const signedOld = (k) => signReleaseAnswer({ node: k, commit: 'c', version: OLD, startedAtMs: NOW - 86_400_000, healthy: true, nonce: NONCE, atMs: NOW }, (d) => schnorr.sign(d, secretOf.get(k)));

test('kanban #4654: one fellow guardian answering in another fellow\'s name does not displace that fellow\'s own signed answer at GET /update-stage', () => {
  assert.ok(from > 0 && loopAt > from, 'the route\'s gathering code is found in server.js');
  const self = SEVEN[0];
  const fellows = SEVEN.slice(1);
  const fed = { members: SEVEN.map((k) => Uint8Array.from(Buffer.from(k, 'hex'))), peers: fellows.map((k) => `http://seat-${k.slice(0, 6)}`) };
  // honest: every fellow answers itself, signed over the nonce; the lowest key goes
  const honest = fellows.map(signedOld);
  const h = stageDecision({ version: V, self, members: SEVEN, answers: gather(fed, honest, toHex), nonce: NONCE, verify, nowMs: NOW });
  assert.equal(h.go, true, h.why);
  // the attacker: the last fellow in the peers list answers in the name of the fellow before it, with a junk signature
  const attacker = fellows[5], victim = fellows[4];
  const reads = [...fellows.slice(0, 5).map(signedOld), { node: victim, version: OLD, commit: 'c', startedAtMs: 1, healthy: true, nonce: NONCE, atMs: NOW, signature: '00'.repeat(64) }];
  const answers = gather(fed, reads, toHex);
  const d = stageDecision({ version: V, self, members: SEVEN, answers, nonce: NONCE, verify, nowMs: NOW });
  console.log(`attacker ${attacker.slice(0, 8)} answered as ${victim.slice(0, 8)}: victim reads ${d.fellows.get(victim)}, onTrial ${d.onTrial}, go ${d.go}: ${d.why}`);
  assert.equal(d.fellows.get(victim), 'elsewhere', 'the victim\'s own signed answer was replaced by the attacker\'s answer in its name: it reads silent');
  assert.equal(d.go, true, 'one silent fellow takes one place of f = 2; the lowest key may still go');
  // the other order: the junk answer in the victim's name comes first, the victim's own signed answer after it still counts
  const early = gather(fed, [reads[5], ...reads.slice(0, 4), signedOld(victim)], toHex);
  const e = stageDecision({ version: V, self, members: SEVEN, answers: early, nonce: NONCE, verify, nowMs: NOW });
  assert.equal(e.fellows.get(victim), 'elsewhere', 'a junk answer filed first does not keep the victim\'s own signed answer out');
});
