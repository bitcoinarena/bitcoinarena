// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #2990 (audit 2026-11-18 hosting r2-1): ONE RELAYING SEAT MAKES AN AUTO-UPDATING SEAT REFUSE A GENUINE UPDATE FOR 24 H.
// autoUpdateSweep (server.js) keeps a trial refusal (`r.trial`) as the verdict on the game id for TRIAL_REFUSED_MS (24 h), on the
// promise (kanban #1880/#1913) that "the trial runs only bytes checked against [the id] ... no seat can make this one refuse another
// seat's genuine copy". But verifyPackage hands the trial the package's cores[].name (plugin-package.js: `name: c.name || ...`),
// which nobody signs and checkPackage never types: a relaying seat that serves the developer's genuine package with
// cores[0].name = {"toString":1} (or a deeply nested array) makes loadCore throw ("Cannot convert object to primitive value" /
// "Maximum call stack size exceeded"), the trial answers a plain refusal (no `retry`), and the seat files the GENUINE version as
// refused by its trial - every later source holding the same bytes is skipped (refusedByTrial) for 24 h.
// SAFE: the unsigned core name cannot turn a genuine version into a trial refusal; the honest source's copy is taken.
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
import { refusalsOf, updateTaken } from './update-taken.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcDir = mkdtempSync(join(tmpdir(), 'audit-hosting-r2-1-'));
const ticSource = (tag) => `export const DECIDE = { name: 'tic ${tag}', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
function ticGame({ version, parent = NO_PARENT, tag = 'v' + version, name = 'tic', src = ticSource(tag) }) {
  const file = join(srcDir, `decide-${tag}.mjs`);
  writeFileSync(file, src);
  const hash = sha(Buffer.from(src)), cfg = '22'.repeat(32);
  const set = testDonationSet('tic');
  const key = testDevKey('tic dev');
  const manifest = signManifest({ gameName: name, gameDevPubkey: key.pubkey, version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
    cores: [{ hash: Buffer.from(hash, 'hex'), configs: [Buffer.from(cfg, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
    rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(set), players: 2, moveCount: 3, revealWindowMs: 60000n }, key);
  return { name, manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [],
    cores: new Map([[hash, { name: `tic ${tag}`, hash, url: pathToFileURL(file).href, configs: new Map([[cfg, {}]]) }]]) };
}

test('r2-1a: the unsigned cores[].name turns the developer\'s genuine package into a trial refusal (kept as a verdict)', async () => {
  const v1 = ticGame({ version: 1 });
  const v2 = ticGame({ version: 2, parent: v1.gameId });
  const c = await serve(openStore(), { plugins: [{ ...v2, ancestors: [v1.manifest] }], port: 0 });
  try {
    const pkg = await (await fetch(`http://127.0.0.1:${c.port}/plugin?game=${toHex(v2.gameId)}`)).json();
    const honest = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: toHex(v2.gameId) }));
    assert.equal(honest.ok, true, honest.why);
    const relayed = { ...pkg, cores: pkg.cores.map((x) => ({ ...x, name: { toString: 1 } })) };
    const v = await askedAgain(() => verifyPackage(relayed, { verify: verifyEd25519, want: toHex(v2.gameId) }));
    console.log('  FACTS:', JSON.stringify({ honestOk: honest.ok, relayedOk: v.ok, relayedTrial: v.trial, relayedRetry: v.retry, why: v.why }));
    // the bytes are the genuine signed ones: a field nobody signed must not make them a trial refusal kept for the game id
    assert.ok(v.ok || !v.trial, `a relaying seat's core name made the genuine version a trial verdict: ${v.why}`);
  } finally { await c.close(); }
});

test('r2-1b: one relaying seat listed first makes the auto-updating seat skip the honest source\'s genuine update', async () => {
  const v1 = ticGame({ version: 1, tag: 'b1' });
  const v2 = ticGame({ version: 2, parent: v1.gameId, tag: 'b2' });
  const id2 = toHex(v2.gameId);
  // C: an honest seat hosting v2 (with v1 as its ancestor), as any seat that took the update does
  const c = await serve(openStore(), { plugins: [{ ...v2, ancestors: [v1.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`;
  // R: a relaying seat - lists exactly what C lists, hands over C's genuine package with one unsigned field changed
  const r = createServer(async (req, res) => {
    try {
      const got = await fetch(C + req.url);
      if (req.url.startsWith('/plugin')) {
        const pkg = await got.json();
        res.writeHead(got.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ...pkg, cores: pkg.cores.map((x) => ({ ...x, name: { toString: 1 } })) }));
      }
      res.writeHead(got.status, { 'content-type': got.headers.get('content-type') || 'application/json' });
      res.end(Buffer.from(await got.arrayBuffer()));
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise((ok) => r.listen(0, '127.0.0.1', ok));
  const R = `http://127.0.0.1:${r.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'audit-hosting-r2-1b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const post = async (path, body) => { const x = await fetch(B + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [x.status, await x.json()]; };
    // the network's seats as sources: the relaying one happens to come first, the honest one holds the same genuine version
    const [st] = await post('/owner/settings', req('settings', { autoUpdate: true, sources: [R, C] }));
    assert.equal(st, 200);
    const { ok: taken } = await updateTaken(id2, B, 4000);
    assert.ok(taken, `the genuine v2 ${id2.slice(0, 16)} that the honest source C holds was never taken: one relaying seat's unsigned core name filed it as refused by the trial`);
  } finally { await b.close(); await c.close(); await new Promise((ok) => r.close(ok)); }
});

test('#7586: a version whose check ran out of time is asked for again soon, one refused for what it is only after a day', { timeout: 115000 }, async () => {
  const seen = await askedAgain(updatesAskedFor);
  assert.equal(seen.ok, true, seen.why);
});

// the whole course once; the machine may cut off the first trial of `wrong` too: that says nothing of the pause after a refusal of its own
async function updatesAskedFor() {
  const of = (name, body) => {
    const v1 = ticGame({ name, version: 1, tag: `${name}1` });
    return { v1, v2: ticGame({ name, version: 2, parent: v1.gameId, tag: `${name}2`, src: `export const DECIDE = { name: '${name}', decide(moves) { ${body} } };\n` }) };
  };
  const slow = of('slow', 'while (moves.length) {}');
  const OWN_WORDS = 'the words of the game itself';
  const wrong = of('wrong', `throw new Error('${OWN_WORDS}: the core did not stop within 1500 ms: the trial did not finish within 1500 ms');`);
  // its version 2 is installed on the seat already, off for time, and the seat asks it again itself
  const off = of('off', ticSource('off').match(/decide\(moves\) \{([^]*)\} \};/)[1]);
  const c = await serve(openStore(), { plugins: [slow, wrong, off].map(({ v1, v2 }) => ({ ...v2, ancestors: [v1.manifest] })), port: 0 });
  const asked = new Map();
  let sweeps = 0;
  const r = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://seat');
    if (u.pathname === '/games') sweeps++;
    if (u.pathname === '/plugin') asked.set(u.searchParams.get('game'), (asked.get(u.searchParams.get('game')) || 0) + 1);
    // a kept connection the other side has just let go of answers with a reset: read again, as the seat's own ask counts only once
    const read = () => fetch(`http://127.0.0.1:${c.port}${req.url}`);
    const got = await read().catch(read).catch(() => null);
    if (!got) return res.destroy();   // asked after the course was over and its source closed (kanban #8882)
    res.writeHead(got.status, { 'content-type': got.headers.get('content-type') || 'application/json' });
    res.end(Buffer.from(await got.arrayBuffer()));
  });
  await new Promise((ok) => r.listen(0, '127.0.0.1', ok));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1, settings: { autoUpdate: true, sources: [`http://127.0.0.1:${r.address().port}`], takeMarkets: false } };
  process.env.ARENA_AUTO_UPDATE_MS = '200';
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  const b = await serve(openStore(), { plugins: [slow.v1, wrong.v1, off.v1], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'w7586-update-')),
    lateInstalled: [{ id: toHex(off.v2.gameId), dir: '/nowhere', name: 'off', why: 'out of time', late: true }], lateWait: () => new Promise(() => {}),
    owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  const counts = () => [slow, wrong, off].map(({ v2 }) => asked.get(toHex(v2.gameId)) || 0);
  // three listings read after the last ask: at least one whole sweep decided not to ask
  const settled = async (want) => {
    for (let i = 0; i < 600 && counts().some((n, k) => n < want[k]); i++) await new Promise((ok) => setTimeout(ok, 50));
    const from = sweeps;
    for (let i = 0; i < 600 && sweeps < from + 3; i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.ok(sweeps >= from + 3, 'the sweeps go on');
    assert.deepEqual(counts(), want);
  };
  try {
    await settled([1, 1, 0]);
    const why = refusalsOf(toHex(wrong.v2.gameId)).at(-1);
    if (!why?.includes(OWN_WORDS)) return { ok: false, outOfTime: true, why };
    ahead += 3600000 + 1000;   // past the first pause, and past the hour a family waits whose trial thread still ended
    await settled([2, 1, 0]);
    ahead += 24 * 3600000;
    await settled([3, 2, 0]);
    return { ok: true };
  } finally { Date.now = real; await b.close(); await c.close(); await new Promise((ok) => r.close(ok)); }
}
