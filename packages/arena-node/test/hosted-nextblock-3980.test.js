// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK AS A HOSTED CLIENT (kanban #3980, #3925 step 6, spec §25B.3, §25B.8): the one HTML file a node serves at /play for a Next Block round
// of protocol 40, built from the pinned WebGL build (not rebuilt) and the tree; every file it loads named by hash; the 2.0 manifest names it; a
// seat hosts it with all its assets and serves it under the play policy; the shell's own rules.
// NB_WEBGL=<the pinned release's files at their paths> also builds the whole package (the 35 MB build) and serves it from a seat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign as edSign } from 'node:crypto';
import { readFileSync, readdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import { clientHtml, clientHash, buildOf, treeAssets, buildPackage, registrationOf, CORE_HASH, PARTS } from '../../../tools/hosted-nextblock/client.mjs';
import { bodyOf } from '../../../tools/manifest-v40.mjs';
import { playCsp, inlineHashes } from '../src/hosted-client.js';
import { assetRefsOf } from '../src/plugin-check.js';
import { hostedPlugins } from '../src/plugins.js';
import { encodeManifest, manifestBodyId, NO_PARENT, decodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { GAME as NEXTBLOCK_V7 } from '../../nextblock/plugin/nextblock-v7.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#3980 the hosted client names every file it loads by hash, with its integrity, and nothing it does not load', () => {
  const html = clientHtml(), again = clientHtml();
  assert.deepEqual(html, again, 'the same tree and pin give the same bytes');
  assert.equal(clientHash(), sha(html));
  const b = buildOf(), t = treeAssets();
  const want = new Set([t.client.hash, t.curve.hash, t.core.hash, t.prices.hash, t.shell.hash, b.loader.hash, b.framework.hash, ...Object.values(PARTS[b.code.hash].parts).map((x) => x.hash),
    ...b.streamed.map((f) => f.hash)]);
  assert.deepEqual(assetRefsOf(html), want, 'the references (#3975 ruling: "/asset/" and 64 hex) are exactly the build\'s files, code and data in their parts (#7566), and the tree\'s five (prices.js since #4009)');
  const s = html.toString('utf8');
  // every script tag that loads a file carries the sha256 its name is (subresource integrity: a hoster that serves other bytes runs nothing)
  const tags = [...s.matchAll(/<script src="\/asset\/([0-9a-f]{64})" integrity="sha256-([A-Za-z0-9+/=]+)"><\/script>/g)];
  assert.equal(tags.length, 6);
  for (const [, hex, b64] of tags) assert.equal(Buffer.from(b64, 'base64').toString('hex'), hex);
  assert.deepEqual(tags.map((x) => x[1]), [t.curve.hash, t.client.hash, t.core.hash, t.prices.hash, b.loader.hash, t.shell.hash], 'curve, bundle, core, the committee\'s price, loader, then the shell');
  // two scripts without src: the JSON block of the build's paths (not run), and the last line that tells the lobby framing the page whether all came (#7561); the play policy names their hashes
  assert.equal(inlineHashes(html, 'script').length, 2);
  assert.match(s, /<script id="nb-files" type="application\/json">\{/);
  const csp = playCsp({ origin: 'http://127.0.0.1:9', client: html, peers: ['ws://127.0.0.1:10'] });
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|'self'|script-src[^;]*blob:/);
  assert.match(csp, /^default-src 'none'; script-src http:\/\/127\.0\.0\.1:9\/asset\/ 'sha256-[A-Za-z0-9+/]{43}=' 'sha256-[A-Za-z0-9+/]{43}=' 'wasm-unsafe-eval'; style-src http:\/\/127\.0\.0\.1:9\/asset\/ 'sha256-/);
  const files = JSON.parse(/<script id="nb-files" type="application\/json">([^<]*)<\/script>/.exec(s)[1]);
  assert.equal(files.core, CORE_HASH);
  assert.equal(files.framework, `/asset/${b.framework.hash}`, 'the framework unpacked: it runs from a script tag, never a blob');
  assert.equal(files.paths['StreamingAssets/aa/settings.json'], `/asset/${JSON.parse(readFileSync(join(ROOT, 'src/arena-ui/apps/nextblock.webgl-pin.json'), 'utf8')).files['StreamingAssets/aa/settings.json'].sha256}`);
});

test('#3980 Next Block\'s 2.0 version names the hosted client, and only it', async () => {
  const body = await bodyOf('nextblock');
  assert.deepEqual(body.clients.map(toHex), [clientHash()]);
  assert.equal(body.requiredProtocolVersion >= 40, true);
  assert.deepEqual(body.cores.map((c) => toHex(c.hash)), [CORE_HASH], 'the core the client carries is the core the version names');
});

test('#3980 the shell: a client file only by its pinned path or its hash, the handoff\'s seats, the join held to the start', () => {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8'), { window: W, URL, btoa, globalThis: W });
  // the sandbox's objects are of another realm: compared as plain data
  const N = Object.fromEntries(Object.entries(W.NB_HOSTED).map(([k, f]) => [k, (...a) => { const r = f(...a); return r && typeof r === 'object' ? JSON.parse(JSON.stringify(r)) : r; }]));
  const play = 'http://127.0.0.1:9/play/' + 'ab'.repeat(32);
  const files = { 'StreamingAssets/aa/settings.json': '/asset/' + '11'.repeat(32), 'ServerData/WebGL/x.bundle': '/asset/' + '22'.repeat(32) };
  assert.deepEqual(N.routeOf('StreamingAssets/aa/settings.json', play, files), { asset: '/asset/' + '11'.repeat(32), hash: '11'.repeat(32) });
  assert.deepEqual(N.routeOf('http://127.0.0.1:9/play/ServerData/WebGL/x.bundle?t=1', play, files), { asset: '/asset/' + '22'.repeat(32), hash: '22'.repeat(32) });
  assert.deepEqual(N.routeOf('/asset/' + '33'.repeat(32), play, files), { asset: '/asset/' + '33'.repeat(32), hash: '33'.repeat(32) });
  assert.match(N.routeOf('StreamingAssets/aa/other.json', play, files).refused, /StreamingAssets\/aa\/other\.json is not a file of the pinned client/);
  assert.match(N.routeOf('http://127.0.0.1:9/play/owner', play, files).refused, /owner is not a file of the pinned client/, 'nothing else under the play page');
  assert.match(N.routeOf('/asset/x.js', play, files).refused, /names no asset by its hash/);
  assert.equal(N.routeOf('/entry?id=1', play, files), null, 'the hoster is a seat too: its doors are no client files');
  assert.equal(N.routeOf('http://127.0.0.1:10/entry?id=1', play, files), null, 'a seat is no client file');
  assert.equal(N.integrityOf('ab'.repeat(32)), 'sha256-' + Buffer.from('ab'.repeat(32), 'hex').toString('base64'));
  const h = { round: 'ab'.repeat(32), committee: [{ node: '01'.repeat(32), endpoint: 'ws://127.0.0.1:10' }, { node: '02'.repeat(32), endpoint: 'https://n2.example/' },
    { node: '03'.repeat(32), endpoint: 'ws://127.0.0.1:10/' }, { node: '04'.repeat(32), endpoint: 'nonsense' }] };
  assert.deepEqual(N.seatsOf(h), ['http://127.0.0.1:10', 'https://n2.example']);
  assert.equal(N.joinSearchOf(h), `?round=${h.round}&node=http%3A%2F%2F127.0.0.1%3A10,https%3A%2F%2Fn2.example&bond=http%3A%2F%2F127.0.0.1%3A10`);
  assert.equal(N.joinSearchOf({ ...h, committee: h.committee.slice(0, 1) }), null, 'a chain is read from two sources: one seat is not enough');
  const r = { startTimeMs: 100000n };
  assert.deepEqual([N.joinAt(99000, r, 10000000n).state, N.joinAt(99000, r, 10000000n).held, N.joinAt(99000, r, 10000000n).stage], ['joining', true, 'round starts in 0:01']);
  assert.deepEqual([N.joinAt(100000, r, 0n).state, N.joinAt(100000, r, 0n).held, N.joinAt(100000, r, 0n).free], ['joined', false, true]);
  assert.equal(N.joinAt(1, r, 10000000n).stakeSats, 10000);
  const C = { toHex, entryId: (e) => e.id };
  const e = { id: fromHex('cd'.repeat(32)), roundId: fromHex(h.round), sessionPubkey: fromHex('ef'.repeat(32)) };
  const hh = { ...h, entry: 'cd'.repeat(32) };
  assert.equal(N.entryRefusal(e, hh, 'ef'.repeat(32), C), null);
  assert.match(N.entryRefusal(e, hh, '00'.repeat(32), C), /another session key/);
  assert.match(N.entryRefusal({ ...e, id: fromHex('00'.repeat(32)) }, hh, 'ef'.repeat(32), C), /not the handoff's/);
  assert.match(N.entryRefusal(null, hh, 'ef'.repeat(32), C), /no seat/);
  const lobby = N.lobbyOf({ state: 'joining' }, { name: 'p' }, ['a', 'b']);
  assert.deepEqual([lobby.mode, lobby.rows.length, lobby.join.state, lobby.nodes, lobby.you.name], ['lobby', 0, 'joining', 2, 'p']);
});

// the devnet key of tools/devnet-v40/make.mjs: a fixed test key, never a real developer's
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3c)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
// the round's core is the newest placed version's (client.mjs CORE_HASH), which is not always version 7's: the core is taken from a placed
// version that installs it, looked up by that hash, so that a newer core does not leave the registration behind (kanban #3919)
async function placedCores() {
  const dir = new URL('packages/nextblock/plugin/', `file://${ROOT}`);
  for (const f of readdirSync(dir).filter((x) => /^nextblock(-v\d+)?\.js$/.test(x))) {
    const { GAME } = await import(new URL(f, dir).href);
    if (GAME?.cores.has(CORE_HASH)) return new Map([[CORE_HASH, GAME.cores.get(CORE_HASH)]]);
  }
  assert.fail(`no placed Next Block version installs the core ${CORE_HASH.slice(0, 16)} the hosted client carries: run tools/fetch-apps.mjs`);
}
async function devnetFamily() {
  const body = { ...(await bodyOf('nextblock', undefined, PUB)), version: 1, parentManifestId: NO_PARENT };
  const m = decodeManifest(encodeManifest({ ...body, signature: new Uint8Array(edSign(null, Buffer.from(manifestBodyId(body)), KEY)) }));
  return { ...NEXTBLOCK_V7, name: 'nextblock-hosted', manifest: m, gameId: gameIdOf(m), cores: await placedCores() };
}

const WEBGL = process.env.NB_WEBGL;
test('#3980 a seat hosts the hosted client with every asset and serves it for a protocol-40 round', { skip: !WEBGL || !existsSync(WEBGL) ? 'NB_WEBGL names no pinned build here' : false }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'hosted-nextblock-3980-'));
  const p = buildPackage(WEBGL, out);
  assert.equal(p.client, clientHash());
  // THE ASSET SET IS THE CLOSURE (#3975 ruling): what the client names, and what the script/JSON assets name, is exactly what the package carries
  const refs = assetRefsOf(readFileSync(join(out, 'client.html')));
  for (const a of p.assets) if (['js', 'json'].includes(a.type)) for (const r of assetRefsOf(readFileSync(join(out, a.file)))) refs.add(r);
  assert.deepEqual(new Set(p.assets.map((a) => a.hash)), refs);
  for (const a of p.assets) assert.equal(sha(readFileSync(join(out, a.file))), a.hash);
  const reg = { ...(await devnetFamily()), ...registrationOf(out) };
  const hosted = hostedPlugins([...HOSTED, reg]);
  assert.equal(hosted.get(toHex(reg.gameId)).assets.size, p.assets.length, 'every asset read and hashed at the start');
  // a registration missing one asset is not hosted (#3975: a node hosts a game only with all of them)
  assert.throws(() => hostedPlugins([{ ...reg, assets: reg.assets.slice(1) }]), /names asset [0-9a-f]{16}, which it is not handed with/);

  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  try {
    const other = new Uint8Array(32).fill(0x44), otherPk = schnorr.getPublicKey(other);
    const drafted = { ...contractFor([d.round.pubkey, otherPk], 1000n, [`http://127.0.0.1:${d.port}`]), gameId: reg.gameId, protocolVersion: 40,
      simCoreHash: fromHex(CORE_HASH), configHash: fromHex('2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d') };
    const versions = Array.from({ length: 40 }, (_, i) => i + 1);
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'],
      hostedGames: [reg.gameId], protocolVersions: versions, signers: [d.round.identity.secret, other] }).censusRoot };
    d.round.open(c);
    const r = await fetch(`http://127.0.0.1:${d.port}/play/${toHex(roundId(c))}`);
    const body = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, body.toString().slice(0, 300));
    assert.equal(sha(body), p.client, 'the pinned file, byte for byte');
    assert.equal(r.headers.get('content-security-policy'), playCsp({ origin: `http://127.0.0.1:${d.port}`, client: body, peers: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'] }));
    // the framework, unpacked, and the wasm in the parts it is carried in (#7566): served by hash, content type from the type
    const b = buildOf(), parts = Object.values(PARTS[b.code.hash].parts);
    assert.ok(parts.length > 1, 'the wasm is carried in parts');
    for (const [hash, type] of [[b.framework.hash, 'text/javascript; charset=utf-8'], ...parts.map((x) => [x.hash, 'application/octet-stream'])]) {
      const a = await fetch(`http://127.0.0.1:${d.port}/asset/${hash}`);
      assert.equal(a.status, 200);
      assert.equal(a.headers.get('content-type'), type);
      assert.equal(sha(Buffer.from(await a.arrayBuffer())), hash);
    }
  } finally { await d.close(); }
});
