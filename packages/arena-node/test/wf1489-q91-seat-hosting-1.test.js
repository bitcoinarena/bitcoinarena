// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q91 seat-hosting 1 (angle: one malicious seat operator who also develops a game other seats host). The #4019 sweep
// (server.js autoUpdateSweep) walks every hosted family in turn and runs at most one trial per family. The trial refuses at once with
// `retry` while an earlier trial's thread still lingers in an uninterruptible builtin (plugin-trial.js, #1880/#1913), and the sweep takes
// `retry` as "done for this sweep" (seen + break): no other source is asked and no later family waits for the thread to go. #2711 made
// loadInstalled wait for a lingering trial; the sweep does not. So the operator signs a new version of HIS game every sweep whose first
// decide is one long default sort: its own trial is refused (kept 24 h on that id only), its thread lingers, and every family after his
// in the seat's hosted order gets `retry` - the honest developer's genuine update is never taken while he keeps signing (one manifest
// signature per sweep, nothing staked).
// Safe behaviour: an honest family's genuine update is never turned away because ANOTHER family's trial thread is still ending.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { lingeringCores } from '../src/core-sandbox.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'wf1489-q91-1-'));
const CFG = '33'.repeat(32);
const HONEST = `export const DECIDE = { name: 'h', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
// the operator's next versions: the first decide runs ONE long default sort (TerminateExecution waits until it returns)
const LCG = 'let s = 12345; const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0);';
// kanban #3919 round 10: the lingering sort is 2e6 numbers (was 6e6). #4206 (a919b2c28) waits a bounded AUTO_LINGER_WAIT_MS (15 s) for another
// family's thread; 6e6 string-sorted numbers ran past 15 s on the loaded test machine, so the test measured the machine, not the sweep. 2e6 still
// lingers well past the trial's decide bound (~1.4 s), which is the case this test is about
const LINGER = (tag) => `let done = 0;\nexport const DECIDE = { name: "${tag}", decide(moves) { if (!done) { done = 1; ${LCG} const a = new Array(2e6); for (let i = 0; i < a.length; i++) a[i] = rnd(); a.sort(); }\nconst out = {}; for (const m of moves) out[m.key] = "DRAW"; return out; } };\n`;
const coreFile = (src, tag) => { const f = join(dir0, `${tag}.mjs`); writeFileSync(f, src); return { hash: sha(Buffer.from(src)), url: pathToFileURL(f).href }; };

const bodyOf = (name, dev, set, version, parent, hash) => ({ gameName: name, version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(hash, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(set), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: dev.pubkey });
// a family of `srcs.length` versions, version i running srcs[i]
function family(name, word, srcs) {
  const dev = testDevKey(word), set = testDonationSet(word);
  const out = [];
  let parent = NO_PARENT;
  srcs.forEach((src, i) => {
    const c = coreFile(src, `${name}-${i + 1}`);
    const manifest = signManifest(bodyOf(name, dev, set, i + 1, parent, c.hash), dev);
    out.push({ name, manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [], ancestors: out.map((x) => x.manifest),
      cores: new Map([[c.hash, { name, hash: c.hash, url: c.url, configs: new Map([[CFG, {}]]) }]]) });
    parent = out[out.length - 1].gameId;
  });
  return out;
}

test('q91-1: an honest family\'s genuine update is not turned away because another family\'s trial thread still lingers', { timeout: 120000 }, async () => {
  // the operator's game X: v1 honest (installed on the victim seat), v2..v5 each signed with a lingering first decide
  const X = family('opgame', 'q91 operator', [HONEST.replace("'h'", "'x1'"), LINGER('x2'), LINGER('x3'), LINGER('x4'), LINGER('x5')]);
  // the honest developer's game H: v1 installed, v2 its genuine update
  const H = family('honestgame', 'q91 honest dev', [HONEST, HONEST.replace("'h'", "'h2'")]);
  const src = await serve(openStore(), { plugins: [...X, ...H], port: 0 });   // the operator's seat: lists both families
  const SRC = `http://127.0.0.1:${src.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q91-1-b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(91));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const logs = [];
  const log0 = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); log0(...a); };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [X[0], H[0]], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  const t0 = Date.now();
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    assert.equal((await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: [SRC] })) })).status, 200);
    const hv2 = toHex(H[1].gameId);
    const hosted = async () => (await (await fetch(`${B}/games`)).json()).games.map((g) => g.id);
    let took = false;
    for (let i = 0; i < 100 && !took; i++) { await new Promise((ok) => setTimeout(ok, 200)); took = (await hosted()).includes(hv2); }
    const honestTries = logs.filter((l) => l.includes('automatic update of') && l.includes('honestgame'));
    const turnedAway = honestTries.filter((l) => /still ending/.test(l));
    console.log = log0;
    console.log('  MEASURED honest family tries:', JSON.stringify(honestTries.map((l) => l.replace(/.*: /, '').slice(0, 120))));
    console.log('  MEASURED H v2 taken:', took, 'after', Date.now() - t0, 'ms;', 'tries turned away by another family\'s lingering trial:', turnedAway.length);
    assert.equal(turnedAway.length, 0, `the honest developer's genuine v2 was turned away ${turnedAway.length} time(s) by the operator's lingering trial: "${(turnedAway[0] || '').slice(0, 220)}"`);
    assert.ok(took, 'the honest family\'s genuine update was taken');
  } finally {
    console.log = log0;
    await b.close(); await src.close();
    for (let t = Date.now(); lingeringCores() && Date.now() - t < 60000;) await new Promise((r) => setTimeout(r, 100));
  }
});
