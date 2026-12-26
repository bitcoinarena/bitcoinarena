// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3989 (ruling 12109): a version whose developer moves from its parent's single key to a KEY SET (the release keys, 2 of 3, for
// Next Block v8, RPS v15, Up or Down v27) is taken by a seat's automatic update only with its parent's HANDOVER; without one it is a new
// game of a new developer, never an update. TEST keys only. Two seats: C hosts the new version (with its chain), B hosts v1 and sweeps C.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ownerSecretFromSeed } from '../src/owner.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, manifestBodyId, devKeySetId } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { signOwnerRequest } from '../src/owner.js';
import { closeEach } from './close-each.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcDir = mkdtempSync(join(tmpdir(), 'keyset-update-3989-'));
const source = (tag) => `export const DECIDE = { name: 'g ${tag}', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
const OLD = testDevKey('keyset 3989 old developer');
const SETK = [testDevKey('keyset 3989 a'), testDevKey('keyset 3989 b'), testDevKey('keyset 3989 c')].sort((a, b) => Buffer.compare(Buffer.from(a.pubkey), Buffer.from(b.pubkey)));
const SET = { threshold: 2, keys: SETK.map((k) => k.pubkey) };
const ed = (key, digest) => new Uint8Array(sign(null, Buffer.from(digest), key));

function body(version, parent, tag, dev) {
  const src = source(tag), file = join(srcDir, `decide-${tag}.mjs`);
  writeFileSync(file, src);
  const hash = sha(Buffer.from(src)), cfg = '22'.repeat(32), set = testDonationSet('keyset 3989');
  const b = { gameName: 'kgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
    cores: [{ hash: Buffer.from(hash, 'hex'), configs: [Buffer.from(cfg, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
    rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(set), players: 2, moveCount: 3, revealWindowMs: 60000n,
    roundFacts: { sharedWorld: [], seatsPerTable: 2 }, requiredProtocolVersion: 40,
    ...(dev === 'set' ? { gameDevPubkey: devKeySetId(SET), devKeySet: SET } : { gameDevPubkey: OLD.pubkey }) };
  return { b, set, reg: { cores: new Map([[hash, { name: `g ${tag}`, hash, url: pathToFileURL(file).href, configs: new Map([[cfg, {}]]) }]]) } };
}
const v1 = (() => { const { b, set, reg } = body(1, NO_PARENT, 'v1', 'old'); const manifest = signManifest(b, OLD);
  return { name: 'kgame', manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [], ...reg }; })();
function v2(withHandover) {
  const { b, set, reg } = body(2, v1.gameId, withHandover ? 'v2h' : 'v2n', 'set');
  const d = manifestBodyId(b);
  const manifest = { ...b, signatures: [0, 2].map((i) => ({ index: i, signature: ed(SETK[i].key, d) })), ...(withHandover ? { handover: [{ index: 0, signature: ed(OLD.key, d) }] } : {}) };
  return { name: 'kgame', manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [], ...reg, ancestors: [v1.manifest] };
}

async function sweep(withHandover) {
  const next = v2(withHandover), id2 = toHex(next.gameId);
  let c = null, b = null, failed = false;
  // kanban #5210: a seat start that throws closes the seat already up, or its server holds the test file open forever
  try {
    c = await serve(openStore(), { plugins: [next], port: 0 });
    const C = `http://127.0.0.1:${c.port}`;
    const dir = mkdtempSync(join(tmpdir(), 'keyset-update-3989-b-'));
    const secret = ownerSecretFromSeed(new Uint8Array(32).fill(withHandover ? 11 : 12));
    const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
    process.env.ARENA_AUTO_UPDATE_MS = '300';
    b = await serve(openStore(), { plugins: [v1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
    delete process.env.ARENA_AUTO_UPDATE_MS;
    const B = `http://127.0.0.1:${b.port}`;
    // C lists the new version (it stands there on its chain, by the set - with or without the handover a hosting seat may serve it)
    const onC = (await (await fetch(`${C}/games`)).json()).games.map((g) => g.id);
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const r = await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: [C] })) });
    assert.equal(r.status, 200);
    let games = [];
    for (let i = 0; i < (withHandover ? 60 : 25) && !games.some((g) => g.id === id2); i++) { await new Promise((ok) => setTimeout(ok, 100)); games = (await (await fetch(`${B}/games`)).json()).games; }
    return { onC, id2, onB: games.map((g) => g.id), row: games.find((g) => g.id === id2) || null };
  } catch (e) { failed = true; throw e; } finally { await closeEach([b && (() => b.close()), c && (() => c.close())], failed); }
}

test('#3989 v2 by the key set WITH v1\'s handover: the automatic update takes it (the same family)', async () => {
  const r = await sweep(true);
  console.log('  FACTS:', JSON.stringify({ id2: r.id2.slice(0, 16), listedOnC: r.onC.includes(r.id2), takenByB: r.onB.includes(r.id2), title: r.row && r.row.title }));
  assert.ok(r.onC.includes(r.id2), 'the source seat hosts it');
  assert.ok(r.onB.includes(r.id2), 'the seat took the handed-over version as an update');
});

test('#3989 v2 by the key set WITHOUT a handover: no seat hosts it as v1\'s update (so no sweep can take it from one)', async () => {
  const next = v2(false);
  await assert.rejects(async () => serve(openStore(), { plugins: [next], port: 0 }), /not one this node can host: .*another developer key - not a game.*no handover/);
  // and a seat that holds v1 refuses it the same way as an update of v1 (adoptPackage's checkPackage -> manifestStands)
  const { checkPackage } = await import('../src/plugin-check.js');
  const { packageOf } = await import('../src/plugin-package.js');
  let pkg; try { pkg = packageOf(next, { ancestors: [v1.manifest] }); } catch (e) { console.log("  packageOf:", e.message); pkg = null; }
  if (pkg) {
    const v = checkPackage(pkg, { verify: (await import('../src/ed25519.js')).verifyEd25519, parentOf: (id) => (toHex(id) === toHex(v1.gameId) ? v1.manifest : null) });
    console.log('  FACTS:', JSON.stringify({ hosted: false, packageRefused: !v.ok, why: v.why }));
    assert.equal(v.ok, false);
    assert.match(v.why, /another developer key/);
  }
});
