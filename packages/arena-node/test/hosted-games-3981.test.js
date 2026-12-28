// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ROCK PAPER SCISSORS AND UP OR DOWN AS HOSTED CLIENTS (kanban #3981, #3925 step 7, spec §25B.3, §25B.4, §25B.8): each game's one HTML file a node
// serves at /play for a round of protocol 40, every script by hash (its client library and curve frozen copies, ruling 12099 (4)); the 2.0
// manifests name them; a seat serves them under the play policy; the entry is chosen in the game and asked of the login page as a stake request
// with a commit (RPS) or a pick (Up or Down); the hidden move opens at the reveal; the page lists such a game's rounds and hands the player over
// "looking"; a free round's stake request is taken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign as edSign, webcrypto } from 'node:crypto';
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import { GAMES, LIBS, clientHtml, clientHash, scriptsOf, buildPackage, registrationOf } from '../../../tools/hosted-games/client.mjs';
import { bodyOf } from '../../../tools/manifest-v40.mjs';
import { playCsp, inlineHashes } from '../src/hosted-client.js';
import { assetRefsOf } from '../src/plugin-check.js';
import { hostedPlugins } from '../src/plugins.js';
import { encodeManifest, manifestBodyId, NO_PARENT, decodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { confirmCheck, confirmWords, handoffEntersInGame, handoffMake, handoffEncode, handoffDecode, handoffCheck, handoffSignedResult, CONFIRM_REQUEST, CONFIRM_ANSWER, CONFIRM_READY }
  from '../../arena-client/src/handoff.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { moveCommitment } from '../../arena-client/src/head-to-head.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const RPS_PLACED = existsSync(join(ROOT, 'packages/rock-paper-scissors/plugin/rock-paper-scissors-v14.js'));
const UPDOWN_PLACED = existsSync(join(ROOT, 'packages/btc-updown/plugin/btc-updown-v26.js'));

for (const game of Object.keys(GAMES)) {
  test(`#3981 ${game}: the hosted client names its four scripts by hash, with their integrity, the libraries the frozen copies`, () => {
    const html = clientHtml(game), again = clientHtml(game);
    assert.deepEqual(html, again, 'the same tree gives the same bytes');
    assert.equal(clientHash(game), sha(html));
    const s = scriptsOf(game);
    // kanban #5122: Rock Paper Scissors loads three.js and its 3D table (v14's stage) between the hosted part and its game script
    // kanban #5126: Up or Down v30 loads 1.9's React view (v26, frozen) and its market screen between the hosted part and its game script
    assert.deepEqual(s.map((x) => x.key), game === 'rock-paper-scissors' ? ['curve', 'client', 'hosted', 'three', 'stage', 'game']
      : game === 'btc-updown-15m' ? ['curve', 'client', 'hosted', 'view', 'market', 'game'] : ['guard', 'curve', 'client', 'hosted', 'game']);
    // kanban #6084: Orange Pill Run's guard stands in the HTML itself (it moves the tab on when its node dies while the scripts load), allowed by its hash
    const loaded = s.filter((x) => !x.inline), inline = s.length - loaded.length;
    assert.equal(inline, game === 'orange-pill-run' ? 1 : 0);
    // FROZEN (ruling 12099 (4)): the client library and the curve are the game's own copies, held to their pinned hashes - not the page's bundle
    // each game's own frozen libraries (GAMES[game].libs): Up or Down's newer one since #4414 (812f62f50, ruling 12921 point 3), LIBS for the others
    for (const [key, path, pinned] of (GAMES[game].libs || LIBS).filter((l) => l[2])) {
      assert.match(path, /^tools\/hosted-games\/lib\//, `${key} is a copy of the game's own`);
      assert.equal(s.find((x) => x.key === key).hash, pinned);
    }
    assert.deepEqual(assetRefsOf(html), new Set(loaded.map((x) => x.hash)), 'it references exactly its scripts');
    const t = html.toString('utf8');
    const tags = [...t.matchAll(/<script src="\/asset\/([0-9a-f]{64})" integrity="sha256-([A-Za-z0-9+/=]+)"><\/script>/g)];
    assert.deepEqual(tags.map((x) => x[1]), loaded.map((x) => x.hash), 'curve, library, the hosted part, then the game');
    for (const [, hex, b64] of tags) assert.equal(Buffer.from(b64, 'base64').toString('hex'), hex);
    // no other inline code but Up or Down's and Rock Paper Scissors' loading bar (kanban #6259), Up or Down's last line for the lobby (kanban #6074) and Orange
    // Pill Run's guard, allowed by their hashes; its look one inline style, allowed by its hash. Rock Paper Scissors' data block (#6934) is no code, and is hashed like any
    // element of that name
    assert.equal(inlineHashes(html, 'script').length, game === 'orange-pill-run' ? inline : 2);
    // kanban #5126: Up or Down v30 carries the exchange's look as its own second inline style (#xv-style), so the library injects none
    assert.equal(inlineHashes(html, 'style').length, game === 'btc-updown-15m' ? 2 : 1);
    const csp = playCsp({ origin: 'http://127.0.0.1:9', client: html, peers: ['ws://127.0.0.1:10'] });
    assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|'self'/);
    for (const h of inlineHashes(html, 'style')) assert.ok(csp.includes(h));
    // no outside address in the file: nothing but this node's /asset/ (ruling 12099 (1))
    assert.doesNotMatch(t, /https?:\/\/(?!127\.0\.0\.1)/);
  });
}

test('#3981 the 2.0 versions of Rock Paper Scissors and Up or Down name their hosted clients, and only them', async (t) => {
  for (const [game, placed] of [['rock-paper-scissors', RPS_PLACED], ['btc-updown-15m', UPDOWN_PLACED]]) {
    if (!placed) { t.diagnostic(`${game} is not placed in this tree`); continue; }
    const body = await bodyOf(game);
    assert.deepEqual(body.clients.map(toHex), [clientHash(game)], game);
    assert.equal(body.requiredProtocolVersion >= 40, true);
    assert.equal(handoffEntersInGame(body), true, `${game}'s entry is chosen in its game`);
  }
  if (existsSync(join(ROOT, 'packages/nextblock/plugin/nextblock-v7.js'))) assert.equal(handoffEntersInGame(await bodyOf('nextblock')), false, 'Next Block is entered on the login page');
});

// the devnet key of tools/devnet-v40/make.mjs: a fixed test key, never a real developer's
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3c)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));

test('#3981 a seat hosts Rock Paper Scissors\' hosted client with its scripts and serves it for a protocol-40 round', { skip: RPS_PLACED ? false : 'rock-paper-scissors is not placed' }, async () => {
  const { GAME: RPS_V14, RPS_ROUND_FIELDS_V14 } = await import('../../rock-paper-scissors/plugin/rock-paper-scissors-v14.js');
  const out = mkdtempSync(join(tmpdir(), 'hosted-games-3981-'));
  const p = buildPackage('rock-paper-scissors', out);
  assert.equal(p.client, clientHash('rock-paper-scissors'));
  for (const a of p.assets) assert.equal(sha(readFileSync(join(out, a.file))), a.hash);
  const body = { ...(await bodyOf('rock-paper-scissors', undefined, PUB)), version: 1, parentManifestId: NO_PARENT };
  const m = decodeManifest(encodeManifest({ ...body, signature: new Uint8Array(edSign(null, Buffer.from(manifestBodyId(body)), KEY)) }));
  // the app hands its cores frozen; under this version-40 manifest the seat marks each with the version-40 rules (plugins.js, kanban #4453), as a
  // package install's own cores are: a copy of each, its getters too
  const cores = new Map([...RPS_V14.cores].map(([h, c]) => [h, Object.defineProperties({}, Object.getOwnPropertyDescriptors(c))]));
  const reg = { ...RPS_V14, cores, manifest: m, gameId: gameIdOf(m), ...registrationOf(out) };
  assert.equal(hostedPlugins([...HOSTED, reg]).get(toHex(reg.gameId)).assets.size, 6, 'its six scripts (kanban #5122: three.js and the 3D table) read and hashed at the start');
  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  try {
    const other = new Uint8Array(32).fill(0x44), otherPk = schnorr.getPublicKey(other);
    const [coreHash, core] = [...RPS_V14.cores.entries()][0];
    const drafted = { ...contractFor([d.round.pubkey, otherPk], 1000n, [`http://127.0.0.1:${d.port}`]), ...RPS_ROUND_FIELDS_V14, gameId: reg.gameId, protocolVersion: 40,
      simCoreHash: fromHex(coreHash), configHash: fromHex([...core.configs.keys()][0]), minScore: m.minScore };
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'],
      hostedGames: [reg.gameId], protocolVersions: Array.from({ length: 40 }, (_, i) => i + 1), signers: [d.round.identity.secret, other] }).censusRoot };
    d.round.open(c);
    const r = await fetch(`http://127.0.0.1:${d.port}/play/${toHex(roundId(c))}`);
    const html = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, html.toString().slice(0, 300));
    assert.equal(sha(html), p.client, 'the pinned file, byte for byte');
    assert.equal(r.headers.get('content-security-policy'), playCsp({ origin: `http://127.0.0.1:${d.port}`, client: html, peers: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'] }));
    for (const a of p.assets) {
      const x = await fetch(`http://127.0.0.1:${d.port}/asset/${a.hash}`);
      assert.equal(x.status, 200);
      assert.equal(sha(Buffer.from(await x.arrayBuffer())), a.hash);
    }
  } finally { await d.close(); }
});

// the pure parts of the three scripts, in a sandbox (no document: nothing but the parts runs)
function sandbox() {
  const W = {};
  for (const f of ['tools/hosted-games/hosted.js', 'tools/hosted-games/rps.js', 'tools/hosted-games/updown.js'])
    runInNewContext(readFileSync(join(ROOT, f), 'utf8'), { window: W, URL, TextEncoder, globalThis: W });
  const plain = (o) => Object.fromEntries(Object.entries(o).map(([k, f]) => [k, typeof f !== 'function' ? f : (...a) => { const r = f(...a); return r && typeof r === 'object' && !(r instanceof Uint8Array) ? JSON.parse(JSON.stringify(r)) : r; }]));
  return { A: plain(W.ARENA_HOSTED), R: plain(W.ARENA_RPS), U: plain(W.ARENA_UPDOWN), raw: W };
}
const C = { handoffDecode, handoffCheck, CONFIRM_REQUEST, CONFIRM_ANSWER, CONFIRM_READY };
const SESSION = '302e020100300506032b657004220420' + '5a'.repeat(32);
const hand = (over = {}) => handoffMake({ roundId: 'ab'.repeat(32), entryId: null, gameId: 'cd'.repeat(32), clientHash: 'ef'.repeat(32), sessionKeyPkcs8: SESSION,
  committee: [{ node: '01'.repeat(32), endpoint: 'ws://127.0.0.1:10' }, { node: '02'.repeat(32), endpoint: 'ws://127.0.0.1:11' }], name: 'p',
  hoster: { node: '01'.repeat(32), rank: 1 }, expiresMs: 10_000, back: 'http://127.0.0.1:20/index.html', ...over });

test('#3981 the hosted part: the handoff from the fragment, then from this tab after a reload; the stake request and the window\'s answer', () => {
  const { A } = sandbox();
  const h = hand(), frag = '#' + handoffEncode(h), path = '/play/' + h.round;
  const mem = new Map(), store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  const got = A.handoffOf({ pathname: path, hash: frag }, store, C, 5000);
  assert.deepEqual([got.ok, got.from, got.handoff.round, got.handoff.entry], [true, 'fragment', h.round, null], 'looking: no entry yet');
  assert.match(A.handoffOf({ pathname: '/play/' + '00'.repeat(32), hash: frag }, store, C, 5000).why, /another round than this address/);
  assert.match(A.handoffOf({ pathname: '/owner', hash: frag }, store, C, 5000).why, /not a round's play address/);
  assert.match(A.handoffOf({ pathname: path, hash: frag }, store, C, 20_000).why, /expired/);
  // a reload: the address carries no fragment any more (taken out at the first load), the tab kept the handoff
  assert.match(A.handoffOf({ pathname: path, hash: '' }, store, C, 5000).why, /no handoff/);
  store.setItem(A.keptKey(h.round), JSON.stringify(h));
  assert.deepEqual([A.handoffOf({ pathname: path, hash: '' }, store, C, 5000).from, A.handoffOf({ pathname: path, hash: '' }, store, C, 20_000).ok], ['kept', false]);
  store.setItem(A.keptKey(h.round), JSON.stringify({ ...h, seed: 'x' }));
  assert.match(A.handoffOf({ pathname: path, hash: '' }, store, C, 5000).why, /only the fields of §25B\.4, not seed/, 'a kept handoff is checked as one in the address');
  assert.deepEqual(A.seatsOf(h), ['http://127.0.0.1:10', 'http://127.0.0.1:11']);
  assert.equal(A.backOrigin(h), 'http://127.0.0.1:20');
  // THE STAKE REQUEST (ruling 12093): a commit or a pick, never both - the confirmation page's own check takes exactly these fields
  const reqC = A.stakeRequest(C, h, { id: 'r1', stake: 100, session: 'AA'.repeat(32), commit: 'BB'.repeat(32) });
  assert.deepEqual(reqC, { type: CONFIRM_REQUEST, v: 1, id: 'r1', round: h.round, kind: 'stake', game: h.game, stake: 100, session: 'aa'.repeat(32), commit: 'bb'.repeat(32) });
  const reqP = A.stakeRequest(C, h, { id: 'r2', stake: 100, session: 'aa'.repeat(32), pick: 1 });
  assert.equal(reqP.pick, 1); assert.equal('commit' in reqP, false);
  assert.throws(() => A.stakeRequest(C, h, { id: 'r3', stake: 100, session: 'aa'.repeat(32), commit: 'bb'.repeat(32), pick: 0 }), /a commit or a pick, not both/);
  const record = { round: h.round, game: h.game, entry: null, session: 'aa'.repeat(32), expires: 10_000, sent: [{ origin: 'http://127.0.0.1:10', node: h.hoster }] };
  const opener = {};
  for (const req of [reqC, reqP]) {
    const chk = confirmCheck({ event: { data: req, origin: 'http://127.0.0.1:10', source: opener }, opener, record, round: h.round, nowMs: 5000 });
    assert.equal(chk.ok, true, chk.why);
  }
  // THE WINDOW'S ANSWER is taken only from that window, at the login page's origin, for that request
  const win = {}, other = {};
  const ans = { type: CONFIRM_ANSWER, v: 1, id: 'r1', ok: true, result: { entry: '77'.repeat(32) } };
  assert.equal(A.answerOf({ source: win, origin: 'http://127.0.0.1:20', data: ans }, C, win, 'http://127.0.0.1:20', 'r1').result.entry, '77'.repeat(32));
  assert.equal(A.answerOf({ source: other, origin: 'http://127.0.0.1:20', data: ans }, C, win, 'http://127.0.0.1:20', 'r1'), null, 'another window');
  assert.equal(A.answerOf({ source: win, origin: 'http://evil.example', data: ans }, C, win, 'http://127.0.0.1:20', 'r1'), null, 'another origin');
  assert.equal(A.answerOf({ source: win, origin: 'http://127.0.0.1:20', data: ans }, C, win, 'http://127.0.0.1:20', 'r9'), null, 'another request');
  assert.equal(A.readyOf({ source: win, origin: 'http://127.0.0.1:20', data: { type: CONFIRM_READY, v: 1, round: h.round } }, C, win, 'http://127.0.0.1:20', h.round), true);
  assert.equal(A.readyOf({ source: win, origin: 'http://127.0.0.1:20', data: { type: CONFIRM_READY, v: 1, round: '00'.repeat(32) } }, C, win, 'http://127.0.0.1:20', h.round), false);
  assert.equal(A.stakeSatsOf({ stakeMsat: 10_000_000n }), 10000);
  assert.equal(A.stakeSatsOf({ stakeMsat: 0n }), 0);
});

test('#3981 Rock Paper Scissors hosted: the move hidden under a salt from the session key, opened at the reveal; the verdict by the game\'s rule', async () => {
  const { R, raw } = sandbox();
  assert.deepEqual([R.verdict(1, 0), R.verdict(0, 1), R.verdict(2, 2), R.verdict(0, 2), R.verdict(2, 1)], ['win', 'loss', 'draw', 'win', 'win'], 'paper beats rock, rock beats scissors');
  assert.equal(R.secretOfPkcs8(SESSION), '5a'.repeat(32));
  assert.throws(() => R.secretOfPkcs8('00'), /not a session key/);
  // the salt: SHA-256(tag || secret || round) - the same at any hoster for whoever holds the session key, never sent before the reveal
  const round = 'ab'.repeat(32);
  const input = raw.ARENA_RPS.saltInput(fromHex, SESSION, round);
  assert.equal(Buffer.from(input).toString('hex'), Buffer.from('ARENA/v1/HostedRpsSalt').toString('hex') + '5a'.repeat(32) + round);
  const salt = new Uint8Array(await webcrypto.subtle.digest('SHA-256', input));
  const key = await webcrypto.subtle.importKey('pkcs8', fromHex(SESSION), { name: 'Ed25519' }, true, ['sign']);
  const jwk = await webcrypto.subtle.exportKey('jwk', key);
  const pub = new Uint8Array(Buffer.from(jwk.x, 'base64url'));
  const commit = moveCommitment({ roundId: fromHex(round), sessionPubkey: pub, move: 1, salt });
  // what the seats check at the reveal (POST /reveal { move, salt }): the commit the entry carries opens to the move, and to no other
  assert.equal(toHex(headToHeadCommit({ roundId: fromHex(round), entryKey: pub, move: 1, salt })), toHex(commit));
  assert.notEqual(toHex(headToHeadCommit({ roundId: fromHex(round), entryKey: pub, move: 0, salt })), toHex(commit));
  assert.deepEqual(R.theirMove({ ['11'.repeat(32)]: 1, ['22'.repeat(32)]: 0 }, '11'.repeat(32)), { entry: '22'.repeat(32), move: 0 });
  assert.equal(R.theirMove({ ['11'.repeat(32)]: 1 }, '11'.repeat(32)), null, 'no opponent move yet');
});

test('#3981 Up or Down hosted: the window from the round\'s close on its grid; the outcome once the answering seats agree', () => {
  const { U } = sandbox();
  assert.deepEqual(U.windowOf(1_800_000n, 900_000n), { startMs: 900_000, endMs: 1_800_000 });
  assert.equal(U.windowOf(1_800_001n, 900_000n), null, 'off the grid');
  assert.equal(U.windowOf(1_800_000n, 0n), null);
  assert.deepEqual(U.agreedOutcome([{ outcome: 0, label: 'Up' }, { outcome: 0, label: 'Up' }, { outcome: 0, label: 'Up' }, { outcome: 1, label: 'Down' }, null]), { outcome: 0, label: 'Up', seats: 3 });
  // more than half of the round's seats, a silent one included (kanban #4780): 2 of 4 decides nothing
  assert.equal(U.agreedOutcome([{ outcome: 0, label: 'Up' }, { outcome: 0, label: 'Up' }, { outcome: 1, label: 'Down' }, null]), null);
  assert.equal(U.agreedOutcome([{ outcome: 0 }, { outcome: 1 }]), null, 'a tie decides nothing');
  assert.equal(U.agreedOutcome([{ status: 'OPEN' }, null]), null, 'nothing attested yet');
});

test('#3981 the confirmation page takes a free round\'s stake request and says it is free; the page hands such a game\'s round over looking', () => {
  const h = hand();
  const record = { round: h.round, game: h.game, entry: null, session: 'aa'.repeat(32), expires: 10_000, sent: [{ origin: 'http://127.0.0.1:10', node: h.hoster }] };
  const opener = {};
  const req = { type: CONFIRM_REQUEST, v: 1, id: 'f1', round: h.round, kind: 'stake', game: h.game, stake: 0, session: 'aa'.repeat(32), commit: 'bb'.repeat(32) };
  const chk = confirmCheck({ event: { data: req, origin: 'http://127.0.0.1:10', source: opener }, opener, record, round: h.round, nowMs: 5000 });
  assert.equal(chk.ok, true, chk.why);
  assert.match(confirmWords(chk.request, { title: 'Rock Paper Scissors' }), /a free round: nothing is staked\.\nYour choice was made in the game and is not shown here\./);
  assert.match(confirmWords({ ...chk.request, stake: 100 }, { title: 'Rock Paper Scissors' }), /with a stake of 100 sat from your wallet/);
  for (const bad of [-1, 1.5, '100']) assert.equal(confirmCheck({ event: { data: { ...req, stake: bad }, origin: 'http://127.0.0.1:10', source: opener }, opener, record, round: h.round, nowMs: 5000 }).ok, false);
  // which games: by the signed manifest's result type (a category is a label, never a rule)
  assert.equal(handoffEntersInGame({ resultType: 3 }), true);
  assert.equal(handoffEntersInGame({ resultType: 2 }), true);
  assert.equal(handoffEntersInGame({ resultType: 1, info: { category: 'table' } }), false);
  assert.equal(handoffEntersInGame(null), false);
  // THE PAGE: such a game has no client here - its rounds are listed and PLAY goes to the hoster looking (ARENA_HOSTED_LOOK); the confirmation's own
  // join (a stake asked, or an order's confirmed pick) comes back to the in-page entry
  const page = readFileSync(join(ROOT, 'src/arena-ui/index.html'), 'utf8');
  assert.match(page, /if \(game && game\.manifest && Number\(game\.manifest\.requiredProtocolVersion \|\| 0\) >= 40\) return hostedGameLobby\(game\);/);   // kanban #4503: every 2.0 version
  assert.match(page, /const asked = \(window\.ARENA_STAKE_ASKED && window\.ARENA_STAKE_ASKED\.round === id\) \|\| \(window\.ARENA_PICK_CHOSEN && window\.ARENA_PICK_CHOSEN\.confirmed && window\.ARENA_PICK_CHOSEN\.round === id\);/);
  assert.match(page, /Promise\.resolve\(\)\.then\(\(\) => window\.ARENA_HOSTED_LOOK\(id, c\)\)/);
  const bundle = readFileSync(join(ROOT, 'src/arena-ui/arena-client.js'), 'utf8');
  assert.match(bundle, /handoffEntersInGame: handoffEntersInGame/, 'the page bundle carries the rule');
});

test('#3981 the result as the committee signs it: one result signed by five nodes is final, though each node\'s record names its own key', async () => {
  // measured on dn3981: a hosted RPS win read "signed by 1 of the 5 nodes the result needs" while all seven seats had signed it - each record's
  // id covers its node key, and the reader grouped the records by that id
  const round = 'ab'.repeat(32), entry = 'cd'.repeat(32);
  const keys = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(i + 1));
  const committee = keys.map((k, i) => ({ node: toHex(schnorr.getPublicKey(k)), endpoint: `ws://127.0.0.1:${100 + i}` }));
  const recordOf = (k, outcome = 'DELIVERED') => {
    const r = { roundId: fromHex(round), playerPubkey: new Uint8Array(32).fill(9), outcome, score: 2, transcriptHash: new Uint8Array(32).fill(3),
      simCoreHash: new Uint8Array(32).fill(4), nodePubkey: schnorr.getPublicKey(k) };
    return joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), k));
  };
  const said = new Map(committee.map((c, i) => [`http://127.0.0.1:${100 + i}`, i < 5 ? recordOf(keys[i]) : i === 5 ? recordOf(keys[i], 'FAILED') : null]));
  const fetcher = async (u) => { const b = said.get(new URL(u).origin); return b ? new Response(b) : new Response('', { status: 404 }); };
  const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
  const got = await handoffSignedResult({ roundId: round, entryId: entry, committee, verify, fetcher });
  assert.deepEqual([got.ok, got.final, got.outcome, got.score, got.signers.length, got.needed], [true, true, 'DELIVERED', 2, 5, 5]);
  assert.deepEqual(new Set(got.signers), new Set(committee.slice(0, 5).map((c) => c.node)));
  // a record signed by another key than the one it names counts for nobody
  said.set('http://127.0.0.1:104', (() => { const b = recordOf(keys[4]); b.set(schnorr.sign(new Uint8Array(32), keys[0]), b.length - 64); return b; })());
  const four = await handoffSignedResult({ roundId: round, entryId: entry, committee, verify, fetcher });
  assert.deepEqual([four.ok, four.final, four.signers.length], [true, false, 4]);
});
