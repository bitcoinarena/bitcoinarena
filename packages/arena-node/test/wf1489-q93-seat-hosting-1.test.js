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
import { verifyPackage, installPackage, registrationFromPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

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

test('q93-1a: a package whose ancestors are one-element arrays passes every check and the trial, then does not load', async () => {
  const v1 = ticGame({ version: 1, tag: 'a1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'a2' });
  const v3 = ticGame({ version: 3, parent: v2.gameId, tag: 'a3' });
  const c = await serve(openStore(), { plugins: [{ ...v3, ancestors: [v1.manifest, v2.manifest] }], port: 0 });
  try {
    const pkg = wrapAncestors(await (await fetch(`http://127.0.0.1:${c.port}/plugin?game=${toHex(v3.gameId)}`)).json());
    const v = verifyPackage(pkg, { verify: verifyEd25519, want: toHex(v3.gameId) });
    let loads = true, why = '';
    if (v.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'wf1489-q93-sh1a-'));
      const at = installPackage(dir, pkg, toHex(v3.gameId));
      try { await registrationFromPackage(at, pkg); } catch (e) { loads = false; why = e.message; }
    }
    console.log('  FACTS:', JSON.stringify({ checkOk: v.ok, trialRan: v.ok, loads, why }));
    assert.ok(!v.ok || loads, `checkPackage and the trial passed the relayed package, and registrationFromPackage refuses the same bytes: ${why}`);
  } finally { await c.close(); }
});

test('q93-1b: one relaying seat listed first makes the auto-updating seat refuse the genuine family head (honest source skipped)', async () => {
  const v1 = ticGame({ version: 1, tag: 'b1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'b2' });
  const v3 = ticGame({ version: 3, parent: v2.gameId, tag: 'b3' });
  const id3 = toHex(v3.gameId);
  // C: an honest seat hosting the family head v3 (its chain v1, v2), as any seat that took the updates
  const c = await serve(openStore(), { plugins: [{ ...v3, ancestors: [v1.manifest, v2.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`;
  // R: a relaying seat - lists exactly what C lists, hands over C's genuine package with the ancestors' JSON shape changed
  const r = createServer(async (req, res) => {
    try {
      const got = await fetch(C + req.url);
      if (req.url.startsWith('/plugin')) {
        const pkg = await got.json();
        res.writeHead(got.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(wrapAncestors(pkg)));
      }
      res.writeHead(got.status, { 'content-type': got.headers.get('content-type') || 'application/json' });
      res.end(Buffer.from(await got.arrayBuffer()));
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise((ok) => r.listen(0, '127.0.0.1', ok));
  const R = `http://127.0.0.1:${r.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q93-sh1b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const logs = [];
  const log0 = console.log;
  console.log = (...a) => { const s = a.join(' '); if (s.includes('[plugins]')) logs.push(s.slice(0, 300)); log0(...a); };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const post = async (path, body) => { const x = await fetch(B + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [x.status, await x.json()]; };
    const games = async () => (await (await fetch(`${B}/games`)).json()).games.map((g) => g.id);
    // the network's seats as sources: the relaying one happens to come first, the honest one holds the same genuine head
    const [st] = await post('/owner/settings', req('settings', { autoUpdate: true, sources: [R, C] }));
    assert.equal(st, 200);
    let seen = [];
    for (let i = 0; i < 40 && !seen.includes(id3); i++) { await new Promise((ok) => setTimeout(ok, 100)); seen = await games(); }
    console.log = log0;
    console.log('  FACTS:', JSON.stringify({ hostedAfter4s: seen.map((g) => g.slice(0, 16)), v3: id3.slice(0, 16), sweepLog: logs.filter((l) => /automatic update|refused/.test(l)).slice(0, 4) }));
    assert.ok(seen.includes(id3), `the genuine head v3 ${id3.slice(0, 16)} that the honest source C holds was never taken: one relaying seat's array-shaped ancestors filed it as "does not load" (24 h)`);
  } finally { console.log = log0; await b.close(); await c.close(); await new Promise((ok) => r.close(ok)); }
});

test('q93-1c (control, passes): with the honest source alone the same seat takes the genuine head v3', async () => {
  const v1 = ticGame({ version: 1, tag: 'c1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'c2' });
  const v3 = ticGame({ version: 3, parent: v2.gameId, tag: 'c3' });
  const id3 = toHex(v3.gameId);
  const c = await serve(openStore(), { plugins: [{ ...v3, ancestors: [v1.manifest, v2.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q93-sh1c-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const x = await fetch(B + '/owner/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: [C] })) });
    assert.equal(x.status, 200);
    let seen = [];
    for (let i = 0; i < 40 && !seen.includes(id3); i++) { await new Promise((ok) => setTimeout(ok, 100)); seen = (await (await fetch(`${B}/games`)).json()).games.map((g) => g.id); }
    assert.ok(seen.includes(id3), 'control: the honest source alone hands over the head');
  } finally { await b.close(); await c.close(); }
});

test('q93-1d: the same with the signed manifest itself sent as a one-element array: the normal direct-child update is refused 24 h', async () => {
  const v1 = ticGame({ version: 1, tag: 'd1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'd2' });
  const id2 = toHex(v2.gameId);
  const c = await serve(openStore(), { plugins: [{ ...v2, ancestors: [v1.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`;
  const r = createServer(async (req, res) => {
    try {
      const got = await fetch(C + req.url);
      if (req.url.startsWith('/plugin')) {
        const pkg = await got.json();
        res.writeHead(got.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ...pkg, manifest: [pkg.manifest] }));
      }
      res.writeHead(got.status, { 'content-type': got.headers.get('content-type') || 'application/json' });
      res.end(Buffer.from(await got.arrayBuffer()));
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise((ok) => r.listen(0, '127.0.0.1', ok));
  const R = `http://127.0.0.1:${r.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q93-sh1d-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const logs = [];
  const log0 = console.log;
  console.log = (...a) => { const s = a.join(' '); if (s.includes('[plugins]')) logs.push(s.slice(0, 300)); log0(...a); };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const x = await fetch(B + '/owner/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: [R, C] })) });
    assert.equal(x.status, 200);
    let seen = [];
    for (let i = 0; i < 40 && !seen.includes(id2); i++) { await new Promise((ok) => setTimeout(ok, 100)); seen = (await (await fetch(`${B}/games`)).json()).games.map((g) => g.id); }
    console.log = log0;
    console.log('  FACTS:', JSON.stringify({ hostedAfter4s: seen.map((g) => g.slice(0, 16)), v2: id2.slice(0, 16), sweepLog: logs.filter((l) => /automatic update|refused/.test(l)).slice(0, 2) }));
    assert.ok(seen.includes(id2), `the genuine direct-child v2 ${id2.slice(0, 16)} the honest source C holds was never taken: the relay's array-shaped manifest filed it as "does not load" (24 h)`);
  } finally { console.log = log0; await b.close(); await c.close(); await new Promise((ok) => r.close(ok)); }
});
