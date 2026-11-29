// audit hosting a9 r2-1: GAP IN THE #3847 FIX (and in #3874's read-side lane fix). #3847 bounded ONE manifest at MAX_MANIFEST_BYTES (16 KiB)
// so a seat's GET /games stays under PEER_LISTING_BYTES (4 MiB); #3874 cut a long listing by lineage on the read side, "the bytes are bounded
// by PEER_LISTING_BYTES already". Nothing bounds the SUM: GET /games lists every version a seat hosts, each with its manifest hex (2 x 16 KiB),
// and autoUpdateSweep takes every next version a hosted game's developer signs. ~130 versions of one game, each manifest padded to just under
// MAX_MANIFEST_BYTES (clients[] naming ~500 hashes it never ships - checkPackage does not ask they be carried), push the hosting seat's
// GET /games past 4 MiB, and every other seat's jsonUpTo drops the WHOLE listing: no honest game's update spreads from it.
// SAFE: a seat that hosts an honest game's newer version hands it to the network's automatic updates, however many bounded versions of
// another developer's game it also hosts.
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
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { PEER_LISTING_BYTES } from '../src/peer-read.js';
import { MAX_MANIFEST_BYTES, checkPackage } from '../src/plugin-check.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const srcDir = mkdtempSync(join(tmpdir(), 'audit-hosting-a9-2-1-'));
const coreOf = (tag) => {
  const src = `export const DECIDE = { name: 'g ${tag}', decide(moves) { const out = {}; const best = Math.max(...moves.map((m) => m.move));
  const winners = moves.filter((m) => m.move === best).length; for (const m of moves) out[m.key] = winners === moves.length ? 'DRAW' : m.move === best ? 'WIN' : 'LOSS'; return out; } };\n`;
  const file = join(srcDir, `decide-${tag}.mjs`);
  writeFileSync(file, src);
  return { hash: sha(Buffer.from(src)), url: pathToFileURL(file).href, src };
};
const CFG = '22'.repeat(32);
const padClients = (n, v) => Array.from({ length: n }, (_, i) => createHash('sha256').update(`pad ${v} ${i}`).digest()).sort(Buffer.compare);
function game({ name, dev, version, parent = NO_PARENT, core, clients = 0 }) {
  const set = testDonationSet(dev), key = testDevKey(dev);
  const manifest = signManifest({ gameName: name, gameDevPubkey: key.pubkey, version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
    cores: [{ hash: Buffer.from(core.hash, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
    rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: padClients(clients, version), gameDonationSetId: donationSetId(set), players: 2, moveCount: 3, revealWindowMs: 60000n }, key);
  return { name, manifest, gameId: gameIdOf(manifest), donationSet: set, clientUrls: [],
    cores: new Map([[core.hash, { name: `g ${name}`, hash: core.hash, url: core.url, configs: new Map([[CFG, {}]]) }]]) };
}

test('a9-2-1: ~130 bounded versions of one developer\'s game push GET /games past PEER_LISTING_BYTES and hide an honest update', async () => {
  const spamCore = coreOf('spam');
  // the most clients a version may name and still be within MAX_MANIFEST_BYTES (#3847's bound)
  let pad = 0;
  while (encodeManifest(game({ name: 'spam', dev: 'spam dev', version: 2, parent: Buffer.alloc(32, 1), core: spamCore, clients: pad + 1 }).manifest).length <= MAX_MANIFEST_BYTES) pad++;
  if (process.env.AUDIT_CONTROL_NOPAD) pad = 0;   // control: the same 132 versions unpadded - the listing stays small and B takes the update
  const spam = [game({ name: 'spam', dev: 'spam dev', version: 1, core: spamCore, clients: pad })];
  const VERSIONS = Math.ceil(PEER_LISTING_BYTES / (2 * MAX_MANIFEST_BYTES)) + 4;
  for (let v = 2; v <= VERSIONS; v++) spam.push(game({ name: 'spam', dev: 'spam dev', version: v, parent: spam[v - 2].gameId, core: spamCore, clients: pad }));
  // each version is one a seat takes by its update sweep: within #3847's bound, its package passes the checks (no client carried)
  const pkg = { format: 'arena-plugin/v1', name: 'spam', manifest: toHex(encodeManifest(spam[1].manifest)), ancestors: [toHex(encodeManifest(spam[0].manifest))],
    donationSet: testDonationSet('spam dev').map((r) => ({ recipientPk: toHex(r.recipientPk), shareBps: r.shareBps, label: r.label })),
    cores: [{ hash: spamCore.hash, name: 'g spam', configs: [CFG], source: Buffer.from(spamCore.src).toString('base64') }], clients: [] };
  const chk = checkPackage(pkg, { verify: verifyEd25519 });
  assert.ok(chk.ok, `a padded version passes checkPackage: ${chk.why}`);
  assert.ok(encodeManifest(spam[1].manifest).length <= MAX_MANIFEST_BYTES);
  const aCore = coreOf('aitch');
  const a1 = game({ name: 'aitch', dev: 'aitch dev', version: 1, core: aCore });
  const a2 = game({ name: 'aitch', dev: 'aitch dev', version: 2, parent: a1.gameId, core: aCore });
  const c = await serve(openStore(), { plugins: [...spam, { ...a2, ancestors: [a1.manifest] }], port: 0 });
  const C = `http://127.0.0.1:${c.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'audit-hosting-a9-2-1-b-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(11));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  process.env.ARENA_AUTO_UPDATE_MS = '300';
  const b = await serve(openStore(), { plugins: [a1], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: (o) => Object.assign(rec, o), writeCode: () => {} } } });
  delete process.env.ARENA_AUTO_UPDATE_MS;
  try {
    const raw = await (await fetch(`${C}/games`)).text();
    const listing = JSON.parse(raw).games.map((g) => g.id);
    assert.ok(listing.includes(toHex(a2.gameId)), 'seat C hosts and lists aitch v2');
    const B = `http://127.0.0.1:${b.port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (action, args) => signOwnerRequest({ node, action, args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const st = await fetch(`${B}/owner/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req('settings', { autoUpdate: true, sources: [C] })) });
    assert.equal(st.status, 200);
    let ids = [];
    for (let i = 0; i < 80 && !ids.includes(toHex(a2.gameId)); i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      ids = (await (await fetch(`${B}/games`)).json()).games.map((g) => g.id);
    }
    console.log('  FACTS:', JSON.stringify({ spamVersions: VERSIONS, clientsPerManifest: pad, manifestBytes: encodeManifest(spam[1].manifest).length, maxManifestBytes: MAX_MANIFEST_BYTES,
      listingBytes: Buffer.byteLength(raw), peerListingBytes: PEER_LISTING_BYTES, seatBTookAitchV2: ids.includes(toHex(a2.gameId)) }));
    assert.ok(ids.includes(toHex(a2.gameId)), `seat C hosts aitch v2, but its GET /games is ${Buffer.byteLength(raw)} bytes (> ${PEER_LISTING_BYTES}) after ${VERSIONS} bounded versions of another developer's game: seat B drops the whole listing and never takes the honest update`);
  } finally { await b.close(); await c.close(); }
});
