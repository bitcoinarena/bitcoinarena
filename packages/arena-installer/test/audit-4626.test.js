// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4626 (audit wf20 d0-game-installer-1). A hostile game developer's family of versions (auto-update takes one per hour, nothing is removed),
// each with cores that spin at load just inside the trial. The seat's start leaves every superseded version unloaded (#3679), but the
// seat's own games check (advert-refresh.js, every 30 min, kanban #3965 -> refreshGamesNow -> change-roles.js refreshHostedGames ->
// apps.js hostedGameIdsOf) calls loadInstalled WITHOUT keepUnloaded and then hostedPlugins: every installed version's cores are compiled
// apart (spawnSync) and loaded TWICE, synchronously, on the seat's thread. Safe: the games check holds the seat's thread no longer for a
// hostile family than without it (it needs only the ids, which the signed manifests give). TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from '../../arena-node/test/plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { packageOf, installPackage, loadInstalled } from '../../arena-node/src/plugin-package.js';
import { verifyEd25519 } from '../../arena-node/src/ed25519.js';
import { hostedGameIdsOf } from '../src/apps.js';
import { startedAgain } from '../../arena-node/test/asked-again.js';

const repo = join(import.meta.dirname, '..', '..', '..');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'wf20-d0-1-'));
const SPIN = Number(process.env.WF20_SPIN || 3e6);
const SRC = `let spin = 0; for (let i = 0; i < ${SPIN}; i++) spin = (spin + i) % 1000003;\n` +
  `export const DECIDE = { name: 'slow', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
const FILE = join(dir0, 'decide-slow.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '45'.repeat(32);
const DEV = testDevKey('wf20 d0 game installer 1');
const SET = testDonationSet('wf20 d0 game installer 1');
const bodyOf = (version, parent) => ({ gameName: 'slowfamily', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey });

function family(n) {
  const out = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= n; v++) {
    const manifest = signManifest(bodyOf(v, parent), DEV);
    out.push({ name: 'slowfamily', manifest, gameId: gameIdOf(manifest), donationSet: SET, clientUrls: [],
      ancestors: out.slice(-64).map((x) => x.manifest),
      cores: new Map([[HASH, { name: 'slow', hash: HASH, url: pathToFileURL(FILE).href, configs: new Map([[CFG, {}]]) }]]) });
    parent = out[out.length - 1].gameId;
  }
  return out;
}

// the longest the event loop was held while `fn` ran
async function held(fn) {
  let last = performance.now(), worst = 0;
  const t = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; }, 5);
  try { await new Promise((r) => setTimeout(r, 20)); last = performance.now(); const v = await fn(); await new Promise((r) => setTimeout(r, 20)); return { v, worst }; }
  finally { clearInterval(t); }
}

test('the seat\'s games check does not load every installed version of a family on the seat\'s thread', { timeout: 600000 }, async () => {
  const N = 12;
  const plugins = join(dir0, 'node.db.plugins'); mkdirSync(plugins, { recursive: true });
  for (const g of family(N)) installPackage(plugins, packageOf(g, { ancestors: g.ancestors }), toHex(g.gameId));
  // the seat's start (main.js): every version's trial once (marked), the superseded ones left unloaded
  await startedAgain(() => loadInstalled(plugins, { verify: verifyEd25519 }));   // the start that took them in: each trial run once and marked
  const start = await startedAgain(() => loadInstalled(plugins, { verify: verifyEd25519, keepUnloaded: (ids) => ids }));
  assert.deepEqual(start.refused, [], 'every version of the family is installed and hosted');
  assert.equal(start.registrations.length, N);
  console.log(`  start: ${start.unloaded.length} of ${N} versions left unloaded`);
  // the release's games alone, then with the family installed beside them
  const base = await held(() => hostedGameIdsOf(repo, ['orange-pill-run']));
  const withFamily = await held(() => hostedGameIdsOf(repo, ['orange-pill-run'], undefined, { pluginsDir: plugins }));
  assert.equal(withFamily.v.length, base.v.length + N, 'all versions are named');
  const extra = withFamily.worst - base.worst;
  console.log(`  seat thread held: ${base.worst.toFixed(0)} ms for the release's games, ${withFamily.worst.toFixed(0)} ms with ${N} installed versions (+${extra.toFixed(0)} ms, every 30 min)`);
  // kanban #4626: the 24 loads held a fast machine's thread +812 ms (the audit's +2.5 s); with no core loaded for the ids it is near 0
  assert.ok(extra < 400, `the games check held the seat's thread ${extra.toFixed(0)} ms longer for one developer's ${N} installed versions (${start.unloaded.length} of them left unloaded at start, #3679), loading each core again on every pass`);
});
