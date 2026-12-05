// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r50 hosting-3 (copy of hosting-2's setup): a DIRECT child taken by the automatic update - the developer's genuine next
// version - keeps every field the serving seat added to the package: adoptPackage spreads the relayed object into package.json
// (installPackage withoutBodies), so a field nobody signed and nothing reads ({ "note": 6 MiB }) is written to disk for good, read back and
// JSON-parsed at every start of every seat that took the version from that relay.
// SAFE: package.json keeps the package's own fields only (manifest, ancestors, donation set, cores, clients, info), never a relay's extras.
// (hosting-2's text follows for the shared setup)
// kanban #1489 r50 hosting-2: since #4019 the automatic update takes a family's HEAD over versions the seat never held, and such a head
// keeps the ancestors the SERVING seat sent (adoptPackage: boundedAncestors(pkg.ancestors) - only a direct child gets the seat's own chain).
// boundedAncestors keeps the entry below the checked window as the opaque "cut marker", never decoded and of ANY size. One network seat that
// relays the developer's genuine head with 63 copies of a held version as padding and megabytes of junk as the marker gets that junk kept
// on disk and re-served by every seat that takes the head from it (GET /plugin, and on to the seats that take it from those).
// SAFE: what a seat keeps and serves below its checked window is bounded like a manifest (2 x MAX_MANIFEST_BYTES hex), not the relay's choice.
// TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { MAX_MANIFEST_BYTES } from '../src/plugin-check.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'r50-hosting-2-'));
const SRC = `export const DECIDE = { name: 'fam', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
const FILE = join(dir0, 'decide-fam.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '33'.repeat(32);
const DEV = testDevKey('r50 hosting 2');
const SET = testDonationSet('r50 hosting 2');
const bodyOf = (version, parent) => ({ gameName: 'famgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: [], gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey });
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
const seat = (plugins, extra = {}) => serve(openStore(), { plugins, port: 0, ...extra });
const JUNK = 'ab'.repeat(3 * 1048576);   // 6 MiB of hex: no manifest, never decoded by anyone

test('a direct child taken from a relay keeps none of the relay\'s own fields on disk', { timeout: 120000 }, async () => {
  const fam = family(7);
  const c = await seat(fam);                    // an honest seat: v1..v7, the developer's genuine versions
  const C = `http://127.0.0.1:${c.port}`;
  const head = toHex(fam[6].gameId), hex = (m) => toHex(encodeManifest(m));
  // ONE network seat: lists what C lists and hands the genuine head on - its ancestors [junk marker, v6, 63 x v1 (a version every taker holds)]
  const liar = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    let r;
    try { r = await fetch(`${C}${u.pathname}${u.search}`); } catch { res.writeHead(502); return res.end(); }   // C closed after the test (a late sweep)
    if (u.pathname === '/plugin' && u.searchParams.get('game') === head) {
      const pkg = await r.json();
      pkg.note = JUNK;   // a field nobody signs and nothing reads
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(pkg));
    }
    res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => liar.listen(0, '127.0.0.1', ok));
  const L = `http://127.0.0.1:${liar.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'r50-hosting-2-b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(52));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await seat(fam.slice(0, 6), { pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });   // holds v1..v6: v7 is its direct child
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    assert.equal((await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: [L] })) })).status, 200);
    let has = false;
    for (let i = 0; i < 100 && !has; i++) { await new Promise((ok) => setTimeout(ok, 200)); has = (await (await fetch(`${B}/games`)).json()).games.some((g) => g.id === head); }
    assert.ok(has, 'seat B took the developer\'s genuine v7, the direct child of its v6');
    const onDisk = statSync(join(dir, head, 'package.json')).size;
    const kept = JSON.parse(readFileSync(join(dir, head, 'package.json'), 'utf8'));
    console.log(`  package.json on disk ${onDisk} bytes; fields ${Object.keys(kept).join(',')}; note kept: ${typeof kept.note === 'string' ? kept.note.length : 'no'}`);
    assert.ok(kept.note === undefined, `the relay's own field (${typeof kept.note === 'string' ? kept.note.length : 0} chars) is kept in package.json`);
    assert.ok(onDisk < 1048576, `package.json of a 1-core, no-client version is ${onDisk} bytes`);
  } finally { await b.close(); await c.close(); liar.close(); }
});
