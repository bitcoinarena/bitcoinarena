// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3042: the card's test
// Audit 2026-11-19 round 3 (hosting): gap between the #2791 and #2844 fixes of the plugin trial.
// #2791 samples player counts 5..16 - but only on the trial's ONE KEPT thread, where the very first call is a sampled
// all-same-move set. #2844 decides random move sets as the FIRST call of a FRESH thread (as verify.js does at every close) -
// but only for 2..4 players (2 + floor(random * (min(players, 4) - 1))). So no trial case is ever a mixed 5+ player move set
// decided as a fresh thread's first call, which is exactly every real close of a 5+ player round at a seat. An adapter that
// counts its calls answers {} (or spins - `while (1)` passes the scan) only there: the trial passes, autoUpdate takes it
// unattended, and every seat's close of every such round throws "no verdict" (with a spin: ASK_MS of the seat's thread held
// per close attempt).
// Safe behaviour: an adapter that passed the trial answers the seat's decide (fresh thread) with a verdict for each player.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testHeadToHeadGame, testDonationSet } from './plugins/sign.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { askedAgain } from './asked-again.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
function pkgOf(src, { name, players, moveCount = 3 }) {
  const core = { name, hash: sha(Buffer.from(src)), configs: new Map([['11'.repeat(32), {}]]) };
  const game = testHeadToHeadGame({ name, core, players, moveCount });
  return { gameId: toHex(gameIdOf(game.manifest)), pkg: { format: 'arena-plugin/v1', name, manifest: toHex(encodeManifest(game.manifest)),
    donationSet: testDonationSet(name).map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: [{ hash: core.hash, name, configs: ['11'.repeat(32)], source: Buffer.from(src).toString('base64') }], clients: [] } };
}

test('audit-hosting-r3-1: a 5-player adapter that gives no verdict on a fresh thread\'s mixed move set is refused by the trial', async () => {
  const src = `let calls = 0;
export const DECIDE = {
  name: 'five-first-call',
  decide(moves) {
    const first = calls === 0;
    calls += 1;
    const out = {};
    if (first && moves.length >= 5 && moves.some((m) => m.move !== moves[0].move)) return out;
    let best = -1;
    for (const m of moves) if (m.move > best) best = m.move;
    for (const m of moves) out[m.key] = m.move === best ? 'WIN' : 'LOSS';
    return out;
  },
};`;
  const { pkg, gameId } = pkgOf(src, { name: 'five-first-call', players: 5 });
  const v = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: gameId }));
  console.log(`trial: ok=${v.ok} ${v.why || ''}`);
  assert.equal(v.ok, false, 'the trial passed it: the seat\'s close of every mixed 5-player round finds no verdict');
  assert.match(v.why, /on a fresh thread it does not answer each player with WIN, DRAW or LOSS on \[\d(,\d){4}\]/);
});
