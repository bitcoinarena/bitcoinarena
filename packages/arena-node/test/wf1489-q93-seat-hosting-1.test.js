// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 seat-hosting 1 (angle: one malicious seat operator).
// A RELAYING SEAT SENDS THE GENUINE FAMILY HEAD WITH ITS ANCESTORS AS ONE-ELEMENT ARRAYS, NOT HEX STRINGS.
// checkPackage reads each ancestor as fromHex(String(h)) - String(['<hex>']) is the same hex, so every check passes and the trial runs -
// but adoptPackage keeps the relay's raw array (boundedAncestors(pkg.ancestors), a head over skipped versions: v.parent !== replaces) and
// registrationFromPackage decodes it as fromHex(h) with no String(): ['<hex>'].length is 1, "odd-length hex", the GENUINE version
// "does not load" (loads: false), autoUpdateSweep files it in trialRefused for 24 h and breaks out of its sources - the honest seat
// listed after the relay is never asked.
// SAFE: what the check took is what the seat loads; a relay's JSON shape of an unsigned field does not refuse the developer's genuine
// head for 24 h, and the honest source's copy is taken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { verifyPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { askedAgain } from './asked-again.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcDir = mkdtempSync(join(tmpdir(), 'wf1489-q93-sh1-'));
const ticSource = (tag) => `export const DECIDE = { name: 'tic ${tag}', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
function ticGame({ version, parent = NO_PARENT, tag = 'v' + version }) {
  const src = ticSource(tag), file = join(srcDir, `decide-${tag}.mjs`);
  writeFileSync(file, src);
  const hash = sha(Buffer.from(src)), cfg = '22'.repeat(32);
  const set = testDonationSet('tic');
  const key = testDevKey('tic dev');
  const manifest = signManifest({ gameName: 'tic', gameDevPubkey: key.pubkey, version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
    cores: [{ hash: Buffer.from(hash, 'hex'), configs: [Buffer.from(cfg, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
    rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(set), players: 2, moveCount: 3, revealWindowMs: 60000n }, key);
  return { name: 'tic', manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [],
    cores: new Map([[hash, { name: `tic ${tag}`, hash, url: pathToFileURL(file).href, configs: new Map([[cfg, {}]]) }]]) };
}
// the relay's only change: every ancestor entry wrapped in a one-element array (JSON; nobody signs the ancestors list's shape)
const wrapAncestors = (pkg) => ({ ...pkg, ancestors: (pkg.ancestors || []).map((h) => [h]) });

/** A relaying seat: it lists what the seat at C lists and hands over C's packages changed by `change`. */
async function relayOf(C, change) {
  const r = createServer(async (req, res) => {
    try {
      const got = await fetch(C + req.url);
      if (req.url.startsWith('/plugin')) {
        const pkg = await got.json();
        res.writeHead(got.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(change(pkg)));
      }
      res.writeHead(got.status, { 'content-type': got.headers.get('content-type') || 'application/json' });
      res.end(Buffer.from(await got.arrayBuffer()));
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise((ok) => r.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${r.address().port}`, close: () => new Promise((ok) => { r.close(ok); r.closeAllConnections(); }) };
}

const OUT_OF_TIME = /did not (?:stop|finish|compile|all pass) within|is still ending/;
/** A fresh seat that hosts v1 and updates itself from `sources`, until one of them settled what becomes of game `id`: { ok, why, from, outOfTime }. */
async function updatedFrom(v1, id, sources) {
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const log0 = console.log;
  let settled = null;
  // a relay's shape refused by the check settles nothing: the next source is asked
  console.log = (...a) => {
    const said = a.join(' ').match(/^\[plugins\] automatic update of .* from (http:\S+): (.*)$/);
    if (said && !settled && (said[1] === sources.at(-1) || !/is not hex text/.test(said[2]))) settled = { from: said[1], why: said[2] };
    log0(...a);
  };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'wf1489-q93-sh1-seat-')),
    owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const body = signOwnerRequest({ node, action: 'settings', args: { autoUpdate: true, sources }, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const x = await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(x.status, 200);
    for (let i = 0; i < 200 && !settled; i++) await new Promise((ok) => setTimeout(ok, 50));
    const ok = (await (await fetch(`${B}/games`)).json()).games.some((g) => g.id === id);
    return { ok, from: settled?.from, why: settled?.why ?? 'no source was asked for it', outOfTime: OUT_OF_TIME.test(settled?.why) };
  } finally { console.log = log0; await b.close(); }
}
/** The honest source is asked, and its genuine head is taken. Where the machine cut off every trial, the package reached its trial: the check took it. */
async function takesFrom(C, v1, id, sources) {
  const got = await askedAgain(() => updatedFrom(v1, id, sources));
  if (!got.ok) console.log(`  not taken: ${got.why}`);
  assert.ok(got.from === C && (got.ok || got.outOfTime), `the genuine head ${id.slice(0, 16)} the honest source holds was not taken: ${got.from === C ? 'it' : 'the relay, which'} was answered "${got.why}"`);
}

test('q93-1a: a package whose ancestors are one-element arrays is refused by the check', async () => {
  const v1 = ticGame({ version: 1, tag: 'a1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'a2' });
  const v3 = ticGame({ version: 3, parent: v2.gameId, tag: 'a3' });
  const c = await serve(openStore(), { plugins: [{ ...v3, ancestors: [v1.manifest, v2.manifest] }], port: 0 });
  try {
    const pkg = wrapAncestors(await (await fetch(`http://127.0.0.1:${c.port}/plugin?game=${toHex(v3.gameId)}`)).json());
    const v = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: toHex(v3.gameId) }));
    assert.equal(v.ok, false, 'the check took what registrationFromPackage cannot decode');
    assert.match(v.why, /its manifest or an earlier version is not hex text/);
  } finally { await c.close(); }
});

test('q93-1b: a relaying seat listed first with array-shaped ancestors does not keep the auto-updating seat from the honest source\'s family head', async () => {
  const v1 = ticGame({ version: 1, tag: 'b1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'b2' });
  const v3 = ticGame({ version: 3, parent: v2.gameId, tag: 'b3' });
  const c = await serve(openStore(), { plugins: [{ ...v3, ancestors: [v1.manifest, v2.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`, r = await relayOf(C, wrapAncestors);
  try { await takesFrom(C, v1, toHex(v3.gameId), [r.url, C]); } finally { await r.close(); await c.close(); }
});

test('q93-1c (control): with the honest source alone the same seat takes the genuine head v3', async () => {
  const v1 = ticGame({ version: 1, tag: 'c1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'c2' });
  const v3 = ticGame({ version: 3, parent: v2.gameId, tag: 'c3' });
  const c = await serve(openStore(), { plugins: [{ ...v3, ancestors: [v1.manifest, v2.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`;
  try {
    const got = await askedAgain(() => updatedFrom(v1, toHex(v3.gameId), [C]));
    assert.equal(got.ok, true, `the seat did not take it: ${got.why}`);
  } finally { await c.close(); }
});

test('q93-1d: nor does a relay that sends the signed manifest itself as a one-element array keep it from the direct child v2', async () => {
  const v1 = ticGame({ version: 1, tag: 'd1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'd2' });
  const c = await serve(openStore(), { plugins: [{ ...v2, ancestors: [v1.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`, r = await relayOf(C, (pkg) => ({ ...pkg, manifest: [pkg.manifest] }));
  try { await takesFrom(C, v1, toHex(v2.gameId), [r.url, C]); } finally { await r.close(); await c.close(); }
});
