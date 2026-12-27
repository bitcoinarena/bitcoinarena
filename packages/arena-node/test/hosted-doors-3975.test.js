// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND'S GAME IS SERVED BY ITS NODES (kanban #3975, #3925 step 1, spec §25B.3, §25B.7): GET /play/<round_id> serves the round's game client
// (the HTML file its manifest names) for a round of protocol 40+ this node sits on, with a strict policy and the node's signature; GET
// /asset/<sha256> serves every file a client loads by hash; a game package arena-plugin/v2 carries those assets (the closure of the clients'
// "/asset/<hash>" references), each held to its hash, and a node hosts a game only with all of them. A 1.9 seat asks /plugin without ?v=2 and
// gets the v1 package as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { packageOf, verifyPackage, loadInstalled } from '../src/plugin-package.js';
import { withAssetsFrom } from '../src/plugin-assets.js';
import { trialThreadsLingering } from '../src/plugin-trial.js';
import { checkPackage, assetRefsOf, PACKAGE_FORMAT_V1, PACKAGE_FORMAT_V2 } from '../src/plugin-check.js';
import { hostedPlugins } from '../src/plugins.js';
import { playAnswer, playCsp, connectOriginsOf } from '../src/hosted-client.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { servedStands, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { joinedWithLock } from './lock-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verifySchnorr = (sig, d, k) => schnorr.verify(sig, d, k);

// A HOSTED GAME WITH ASSETS: its client loads asset A by hash, A loads asset B by hash (a closure two deep)
function hostedGame(tag = 'a') {
  const dir = mkdtempSync(join(tmpdir(), 'hosted-3975-'));
  const B = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d]), Buffer.from(`wasm bytes ${tag}`)]);
  const hB = sha(B);
  const A = Buffer.from(`fetch('/asset/${hB}').then((r) => r.arrayBuffer()); // ${tag}`);
  const hA = sha(A);
  const client = Buffer.from(`<!doctype html><title>hosted ${tag}</title><script src="/asset/${hA}"></script>`);
  writeFileSync(join(dir, 'a.js'), A); writeFileSync(join(dir, 'b.wasm'), B); writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: `hosted-3975-${tag}`, core, clients: [fromHex(sha(client))] });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href],
    assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js' }, { url: pathToFileURL(join(dir, 'b.wasm')).href, type: 'wasm' }] };
  return { dir, reg, A, B, hA, hB, client, hClient: sha(client), gameId: toHex(g.gameId) };
}

// verifyPackage's verdict: a trial run that a stalled machine cut off is none yet, so it is asked again, as a seat's start does (kanban #7739)
async function verdict(pkg, opts) {
  let r;
  for (let tries = 0; tries < 10; tries++) {
    r = verifyPackage(pkg, { verify: verifyEd25519, ...opts });
    if (!r.outOfTime) break;
    for (let i = 0; i < 300 && trialThreadsLingering(); i++) await new Promise((ok) => setTimeout(ok, 50));
  }
  return r;
}

test('#3975 package v2: the assets are the closure of the clients\' references, each held to its hash; v1 stays v1', async () => {
  const h = hostedGame('v');
  const hosted = hostedPlugins([h.reg]);
  const g = hosted.get(h.gameId);
  assert.deepEqual([...g.assets.keys()].sort(), [h.hA, h.hB].sort());
  assert.deepEqual([...assetRefsOf(h.client)], [h.hA]);
  // without ?v=2: the v1 package, no assets - and a 2.0 check refuses it for hosting, since its client names an asset it does not carry
  const v1 = packageOf(g);
  assert.equal(v1.format, PACKAGE_FORMAT_V1); assert.equal(v1.assets, undefined);
  assert.match(verifyPackage(v1, { verify: verifyEd25519, want: h.gameId }).why, /name asset .* which the package does not carry/);
  const judged = await verdict(v1, { want: h.gameId, assets: 'none' });
  assert.equal(judged.ok, true, `a judge needs no asset: ${judged.why}`);
  // v2 listed (as GET /plugin?v=2 serves it): stands as a listing, refused for hosting until every body is here
  const listed = packageOf(g, { v2: true });
  assert.equal(listed.format, PACKAGE_FORMAT_V2);
  assert.deepEqual(listed.assets.map((a) => a.hash), [h.hA, h.hB].sort());
  assert.ok(listed.assets.every((a) => a.body === undefined));
  const stands = await verdict(listed);
  assert.equal(stands.ok, true, stands.why);
  assert.match(verifyPackage(listed, { verify: verifyEd25519, assets: 'all' }).why, /listed but not carried/);
  const full = packageOf(g, { v2: true, bodies: true });
  const ok = await verdict(full, { want: h.gameId, assets: 'all' });
  assert.equal(ok.ok, true, ok.why);
  // the refusals, by name
  const chk = (pkg, assets = 'all') => checkPackage(pkg, { verify: verifyEd25519, assets });
  const without = (hash) => ({ ...full, assets: full.assets.filter((a) => a.hash !== hash) });
  assert.match(chk(without(h.hB)).why, new RegExp(`name asset ${h.hB.slice(0, 16)}`), 'B is named by A, not by the client: still needed');
  assert.match(chk(without(h.hA)).why, new RegExp(`name asset ${h.hA.slice(0, 16)}`));
  const extraBody = Buffer.from('not named by anyone');
  const extra = { ...full, assets: [...full.assets, { hash: sha(extraBody), type: 'data', size: extraBody.length, body: extraBody.toString('base64') }] };
  assert.match(chk(extra).why, /named by none of its clients/);
  const tampered = { ...full, assets: full.assets.map((a) => (a.hash === h.hB ? { ...a, body: Buffer.from('other').toString('base64') } : a)) };
  assert.match(chk(tampered).why, /not the file it is named by/);
  assert.match(chk({ ...full, assets: [...full.assets, full.assets[0]] }).why, /twice/);
  assert.match(chk({ ...full, assets: full.assets.map((a) => ({ ...a, type: 'html' })) }).why, /its type is one of/, 'never an HTML asset');
  assert.match(chk({ ...full, assets: full.assets.map((a) => ({ ...a, type: 'svg' })) }).why, /its type is one of/, 'never an SVG asset');
  assert.match(chk({ ...full, assets: full.assets.map((a) => ({ ...a, size: a.size + 1 })) }).why, /not the file it is named by/);
  assert.match(chk({ ...v1, assets: full.assets }).why, /v1 package carries no assets/);
  assert.match(chk({ ...full, assets: {} }).why, /not a list/);
  assert.match(chk({ ...full, format: 'arena-plugin/v3' }).why, /not an arena-plugin\/v1 or arena-plugin\/v2 package/);
  // a registration whose client names an asset it is not handed with is not hosted
  assert.throws(() => hostedPlugins([{ ...h.reg, assets: h.reg.assets.slice(0, 1) }]), /names asset .* not handed with/);
});

test('#3975 GET /play: the client of a round of 40+ this node sits on, its policy and its signature; refusals by name', () => {
  const h = hostedGame('p');
  const hosted = hostedPlugins([h.reg]);
  const secret = new Uint8Array(32).fill(0x21), node = schnorr.getPublicKey(secret);
  const rid = new Uint8Array(32).fill(0x5a);
  const contract = { protocolVersion: 40, gameId: fromHex(h.gameId) };
  const drawn = { ok: true, committee: [{ pubkey: new Uint8Array(32).fill(1) }, { pubkey: node }] };
  const peers = ['https://quiet-river-4821.trycloudflare.com', 'http://127.0.0.1:24011', 'wss://n3.example:8443/guardian', 'javascript:alert(1)', "https://x.example'; script-src *"];
  const ask = (over = {}) => playAnswer({ rid, contract, hosted, committeeOf: () => drawn, peersOf: () => peers, nodePubkey: node,
    sign: (d) => schnorr.sign(d, secret), nowSec: 1795000000, origin: 'https://quiet-river-4821.trycloudflare.com', ...over });
  const a = ask();
  assert.equal(a.status, 200, a.why);
  assert.deepEqual(Buffer.from(a.body), h.client, 'the file its manifest names, byte for byte');
  assert.equal(a.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(a.headers['x-arena-client'], h.hClient);
  assert.equal(a.headers['set-cookie'], undefined, 'no cookie');
  assert.equal(a.headers['content-disposition'], undefined, 'the game is a page at the node (the frontend never is, #3969)');
  const csp = a.headers['content-security-policy'];
  assert.equal(csp, playCsp({ origin: 'https://quiet-river-4821.trycloudflare.com', client: a.body, peers }));
  assert.match(csp, /^default-src 'none'; /);
  // kanban #3975 ruling (12053): this node's own origin first, then the committee's (its own not twice)
  assert.match(csp, /connect-src https:\/\/quiet-river-4821\.trycloudflare\.com wss:\/\/quiet-river-4821\.trycloudflare\.com http:\/\/127\.0\.0\.1:24011 https:\/\/n3\.example:8443 ws:\/\/127\.0\.0\.1:24011 wss:\/\/n3\.example:8443;/);
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|'self'/);
  assert.doesNotMatch(csp, /javascript|x\.example|script-src \*/, 'an endpoint that is not a plain URL adds nothing');
  assert.match(csp, /frame-ancestors https:$/);   // kanban #5126: framed by the lobby in the player's own tab, https pages only
  assert.equal(a.headers['x-frame-options'], undefined, 'kanban #5126: no DENY beside it');
  const s = servedStands(a.headers[SERVED_HEADER], { kind: SERVED_KIND.PLAY, subject: rid, bodyHash: fromHex(sha(a.body)), node, verify: verifySchnorr });
  assert.equal(s.ok, true, s.why); assert.equal(s.time, 1795000000);
  assert.equal(servedStands(a.headers[SERVED_HEADER], { kind: SERVED_KIND.ASSET, subject: rid, bodyHash: fromHex(sha(a.body)), verify: verifySchnorr }).ok, false);
  // 1.9 compatibility (#3921): a round below 40 is played in the frontend
  assert.equal(ask({ contract: { ...contract, protocolVersion: 39 } }).status, 409);
  assert.match(ask({ contract: { ...contract, protocolVersion: 27 } }).why, /below protocol 40/);
  assert.equal(ask({ contract: null }).status, 404);
  assert.equal(ask({ contract: { ...contract, gameId: new Uint8Array(32).fill(9) } }).status, 404);
  assert.match(ask({ committeeOf: () => ({ ok: true, committee: [{ pubkey: new Uint8Array(32).fill(1) }] }) }).why, /does not sit on that round/);
  assert.equal(ask({ committeeOf: () => ({ ok: false, why: 'no census' }) }).status, 503);
  assert.equal(ask({ committeeOf: (role) => (role === 'game' ? { ok: false, why: 'x' } : drawn) }).status, 200, 'a settlement seat serves too');
  // a client that changed on disk is not served
  writeFileSync(join(h.dir, 'client.html'), Buffer.concat([h.client, Buffer.from(' ')]));
  assert.match(ask().why, /holds no client of that game whose bytes its manifest names/);
  assert.deepEqual(connectOriginsOf('ftp://x.example'), []);
  assert.deepEqual(connectOriginsOf('https://u:p@x.example'), []);
});

test('#3975 seats: /plugin v1 and ?v=2, /asset signed and held to its hash, an install takes the assets, a start checks them, /play refuses a 1.9 round', async () => {
  const h = hostedGame('s');
  const a = await serve(openStore(), { plugins: [h.reg], port: 0 });
  const dir = mkdtempSync(join(tmpdir(), 'arena-plugins-3975-'));
  const seed = new Uint8Array(32).fill(7), secret = ownerSecretFromSeed(seed);
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: () => {}, writeCode: () => {} } } });
  try {
    const A = `http://127.0.0.1:${a.port}`, B = `http://127.0.0.1:${b.port}`;
    const v1 = await (await fetch(`${A}/plugin?game=${h.gameId}`)).json();
    assert.equal(v1.format, PACKAGE_FORMAT_V1, 'a 1.9 seat asks without ?v=2 and gets v1');
    assert.equal(v1.assets, undefined);
    const v2 = await (await fetch(`${A}/plugin?game=${h.gameId}&v=2`)).json();
    assert.equal(v2.format, PACKAGE_FORMAT_V2);
    assert.deepEqual(v2.assets, [{ hash: h.hA, type: 'js', size: h.A.length }, { hash: h.hB, type: 'wasm', size: h.B.length }].sort((x, y) => (x.hash < y.hash ? -1 : 1)));
    assert.equal((await (await fetch(`${A}/plugin?game=${h.gameId}`)).json()).format, PACKAGE_FORMAT_V1, 'each form kept apart in the cache');
    // GET /asset: the bytes, its type, a policy that runs nothing, the seat's signature
    const ra = await fetch(`${A}/asset/${h.hA}`);
    assert.equal(ra.status, 200);
    const body = Buffer.from(await ra.arrayBuffer());
    assert.deepEqual(body, h.A);
    assert.equal(ra.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(ra.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(ra.headers.get('x-content-type-options'), 'nosniff');
    assert.match(ra.headers.get('cache-control'), /immutable/);
    const nodeA = fromHex((await (await fetch(`${A}/release/running`)).json()).node);
    const st = servedStands(ra.headers.get(SERVED_HEADER), { kind: SERVED_KIND.ASSET, subject: fromHex(h.hA), bodyHash: fromHex(sha(body)), node: nodeA, verify: verifySchnorr });
    assert.equal(st.ok, true, st.why);
    assert.equal((await fetch(`${A}/asset/${h.hB}`)).headers.get('content-type'), 'application/wasm');
    assert.equal((await fetch(`${A}/asset/${'ab'.repeat(32)}`)).status, 404);
    assert.equal((await fetch(`${A}/asset/${h.hA.toUpperCase()}`)).status, 404);
    assert.equal((await fetch(`${A}/asset/../../etc/passwd`)).status, 404);
    // withAssetsFrom: a seat that serves other bytes under a hash is refused
    await assert.rejects(withAssetsFrom(v2, A, { fetch: async (u) => new Response(u.endsWith(h.hB) ? 'other' : h.A) }), /not the file it is named by/);
    // an install from A: the v2 package and every asset fetched, checked, kept once per seat by hash
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (args) => signOwnerRequest({ node, action: 'install', args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const r = await fetch(`${B}/owner/plugins/install`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req({ game: h.gameId, from: A })) });
    const j = await r.json();
    assert.equal(r.status, 200, j.why);
    assert.deepEqual(readdirSync(join(dir, 'assets')).sort(), [h.hA, h.hB].sort());
    const kept = JSON.parse(readFileSync(join(dir, h.gameId, 'package.json'), 'utf8'));
    assert.equal(kept.format, PACKAGE_FORMAT_V2); assert.ok(kept.assets.every((x) => x.body === undefined), 'package.json keeps no body');
    const rb = await fetch(`${B}/asset/${h.hB}`);
    assert.equal(rb.status, 200, 'the installing seat serves the assets at once');
    assert.deepEqual(Buffer.from(await rb.arrayBuffer()), h.B);
    // the next start: loaded with its assets; an asset changed on disk is refused, never hosted without it
    const got = await loadInstalled(dir, { verify: verifyEd25519 });
    assert.deepEqual(got.refused, []);
    assert.equal(hostedPlugins(got.registrations).get(h.gameId).assets.size, 2);
    writeFileSync(join(dir, 'assets', h.hB), 'changed');
    const again = await loadInstalled(dir, { verify: verifyEd25519 });
    assert.equal(again.registrations.length, 0);
    assert.match(again.refused[0].why, /changed on disk/);
    assert.equal((await fetch(`${B}/asset/${h.hB}`)).status, 503, 'a changed asset is not served');
    assert.ok(existsSync(join(dir, h.gameId, 'package.json')));
  } finally { await a.close(); await b.close(); }
  // /play on a seat holding a real round (the lock fixture's, below protocol 40): refused by name; no such round, no such path
  const s = await joinedWithLock();
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const p = await fetch(`${base}/play/${toHex(s.rid)}`);
    assert.equal(p.status, 409);
    assert.match(await p.text(), /below protocol 40 is played in the frontend/);
    assert.equal((await fetch(`${base}/play/${'cd'.repeat(32)}`)).status, 404);
    assert.equal((await fetch(`${base}/play/xyz`)).status, 404);
  } finally { await s.d.close(); }
});
