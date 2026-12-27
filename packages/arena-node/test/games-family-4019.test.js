// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4019 (ruling 12447, follow-up of #3944): (1) from protocol 40 a package is taken only if it holds every client its manifest lists
// and every asset they reference; a version below 40 is taken as before. (2) A seat's automatic update takes only a family's HEAD, at most
// once per family per hour; GET /games lists per family the newest 4 versions held and every older one still in use (#3706), with every
// version between (#5952), the rest held and answered by ?family=; nothing is deleted. TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { checkPackage } from '../src/plugin-check.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { updateTaken } from './update-taken.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'games-family-4019-'));
const SRC = `export const DECIDE = { name: 'fam', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
const FILE = join(dir0, 'decide-fam.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '33'.repeat(32);
const DEV = testDevKey('games family 4019');
const SET = testDonationSet('games family 4019');
const bodyOf = (version, parent, { protocol = 40, clients = [] } = {}) => ({ gameName: 'famgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: clients.map((h) => Buffer.from(h, 'hex')), gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey, requiredProtocolVersion: protocol, ...(protocol >= 40 ? { roundFacts: { sharedWorld: [], seatsPerTable: 2 } } : {}) });
// a family v1..vN, each a plugin a seat hosts with its chain
function family(n) {
  const out = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= n; v++) {
    const manifest = signManifest(bodyOf(v, parent), DEV);
    out.push({ name: 'famgame', manifest, gameId: gameIdOf(manifest), donationSet: SET, clientUrls: [], ancestors: out.map((x) => x.manifest),
      cores: new Map([[HASH, { name: 'fam', hash: HASH, url: pathToFileURL(FILE).href, configs: new Map([[CFG, {}]]) }]]) });
    parent = out[out.length - 1].gameId;
  }
  return out;
}

test('(1) a protocol-40 package missing a listed client or a referenced asset is refused; a pre-40 package without its clients is taken as today', () => {
  const asset = Buffer.from('asset bytes 4019'), assetHash = sha(asset);
  const c1 = Buffer.from(`<html>client one <script src="/asset/${assetHash}"></script></html>`), c2 = Buffer.from('<html>client two</html>');
  const pkgOf = (protocol, clients, { assets = null } = {}) => {
    const manifest = signManifest(bodyOf(1, NO_PARENT, { protocol, clients: [sha(c1), sha(c2)] }), DEV);
    return { format: assets ? 'arena-plugin/v2' : 'arena-plugin/v1', manifest: toHex(encodeManifest(manifest)),
      donationSet: SET.map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label || '' })),
      cores: [{ hash: HASH, source: Buffer.from(SRC).toString('base64') }], clients: clients.map((b) => ({ hash: sha(b), body: b.toString('base64') })),
      ...(assets ? { assets } : {}), ancestors: [] };
  };
  const full = [{ hash: assetHash, type: 'js', size: asset.length, body: asset.toString('base64') }];
  const take = (p) => checkPackage(p, { verify: verifyEd25519, hosting: true, assets: p.format === 'arena-plugin/v2' ? 'all' : 'listed' });
  const ok = take(pkgOf(40, [c1, c2], { assets: full }));
  assert.equal(ok.ok, true, `every client and asset: taken (${ok.why})`);
  const noClient = take(pkgOf(40, [c1], { assets: full }));
  assert.equal(noClient.ok, false, 'a listed client missing: refused');
  assert.match(noClient.why, /lists client .* which the package does not carry/);
  const noAsset = take(pkgOf(40, [c1, c2], { assets: [] }));
  assert.equal(noAsset.ok, false, 'a referenced asset missing: refused');
  const extraAsset = take(pkgOf(40, [c1, c2], { assets: [...full, { hash: sha(Buffer.from('x')), type: 'js', size: 1, body: Buffer.from('x').toString('base64') }] }));
  assert.equal(extraAsset.ok, false, 'an asset no client references: refused');
  const old = take(pkgOf(39, []));
  assert.equal(old.ok, true, `a pre-40 package without its clients is taken as today (${old.why})`);
  // and only when taken in to host: a start's re-check of what is held is unchanged
  assert.equal(checkPackage(pkgOf(40, [c1], { assets: full }), { verify: verifyEd25519, assets: 'all' }).ok, true);
});

async function seat(plugins, extra = {}) { return serve(openStore(), { plugins, port: 0, ...extra }); }
const listed = async (base, q = '') => (await (await fetch(`${base}/games${q}`)).json()).games.filter((g) => g.name === 'famgame').map((g) => g.version).sort((a, b) => a - b);

test('(2) with 130 versions of one family offered, a seat takes the head once, lists 4, and a second head inside the hour waits; nothing is removed', { timeout: 170000 }, async () => {
  const fam = family(131);
  const c = await seat(fam.slice(0, 130));        // the source: v1..v130
  const d = await seat(fam.slice(0, 131));        // later: v131 appears
  const C = `http://127.0.0.1:${c.port}`, D = `http://127.0.0.1:${d.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'games-family-4019-b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(41));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await seat([fam[0]], { pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const onC = await listed(C);
    console.log('  source lists', JSON.stringify(onC));
    assert.deepEqual(onC, [127, 128, 129, 130], 'the source lists the newest 4 of its 130');
    assert.equal((await listed(C, `?family=${toHex(DEV.pubkey)}&name=famgame`)).length, 130, '?family= answers all it holds');
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const settings = async (sources) => assert.equal((await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources })) })).status, 200);
    const head = updateTaken(toHex(fam[129].gameId), B, 30000);   // it listens before the first sweep can refuse
    await settings([C]);
    const { ok: taken, why } = await head;
    assert.ok(taken, why);
    await new Promise((ok) => setTimeout(ok, 1500));   // more sweeps: nothing in between is taken
    let onB = await listed(B, `?family=${toHex(DEV.pubkey)}&name=famgame`);
    console.log('  seat B holds', JSON.stringify(onB));
    assert.deepEqual(onB, [1, 130], 'the head is taken once over the 128 versions in between, none of which is taken');
    // a newer head inside the hour waits for the next take
    await settings([D]);
    await new Promise((ok) => setTimeout(ok, 2500));
    onB = await listed(B, `?family=${toHex(DEV.pubkey)}&name=famgame`);
    assert.deepEqual(onB, [1, 130], 'v131 inside the hour waits');
    assert.deepEqual(readdirSync(dir).filter((x) => x.startsWith('.removed')), [], 'nothing under the package store is removed');
    assert.ok(readdirSync(dir).includes(toHex(fam[129].gameId)), 'the head is kept on disk');
  } finally { await b.close(); await c.close(); await d.close(); }
});

test('(2) GET /games: a version with an open round stays listed although it is the 9th newest; ?family= answers all held', { timeout: 60000 }, async () => {
  const fam = family(10);
  const db = openStore();
  // an open round of v2 (the 9th newest), as the store keeps it: its contract names the game at byte 36
  const contract = Buffer.concat([Buffer.from([1, 0, 40]), Buffer.alloc(32, 7), Buffer.from(toHex(fam[1].gameId), 'hex'), Buffer.alloc(64)]);
  const cols = db.prepare('PRAGMA table_info(rounds)').all(), row = { round_id: Buffer.alloc(32, 9), contract, state: 0, opened_ms: Date.now(), closed_ms: null };
  for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value === null) row[c.name] = /INT/i.test(c.type) ? 0 : /BLOB/i.test(c.type) ? Buffer.alloc(1) : 'x';
  const k = Object.keys(row); db.prepare(`INSERT INTO rounds (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).run(...k.map((x) => row[x]));
  const s = await serve(db, { plugins: fam, port: 0 });
  const s2 = await seat(fam);
  try {
    const A = `http://127.0.0.1:${s.port}`, A2 = `http://127.0.0.1:${s2.port}`;
    // and every version between it and the newest 4 with it, so the listed parents stay linked (kanban #5952); v1, older than the one in use, is not
    assert.deepEqual(await listed(A), [2, 3, 4, 5, 6, 7, 8, 9, 10], 'the 9th newest with its open round, no gap up to the newest, nothing older');
    assert.deepEqual(await listed(A2), [7, 8, 9, 10], 'without a round: the newest 4');
    assert.deepEqual(await listed(A, `?family=${toHex(DEV.pubkey)}&name=famgame`), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], '?family= answers all held');
    assert.equal((await fetch(`${A}/games?family=xyz&name=famgame`)).status, 400);
  } finally { await s.close(); await s2.close(); }
});
