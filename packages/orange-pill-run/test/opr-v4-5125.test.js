// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN V4, THE PAID DAY ROUND (kanban #5125, rulings 14997 and 15371): version 3 with protocol 43, its day template staking
// [100] sat and its own hosted client - the client library LIB_OPR_V4 (SUPPORTED up to 43) and room for the pot, which it shows only as
// `needed` seats name it. Signed by release key 2 alone for testnet (kanban #5124), never by key 1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { decodeManifest, manifestBodyId, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { dutyFits } from '../../arena-protocol/src/manifest-info.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { GAMES, clientHtml, clientHash, scriptsOf, LIB_OPR_V4 } from '../../../tools/hosted-games/client.mjs';
import { oprV4Body, v3Manifest, OPR_V4_CLIENT_GAME } from '../../../tools/manifest-v40/orange-pill-run-v4.mjs';
import { verifyEd25519 } from '../../../tools/manifest-v40/combine-sigs.mjs';
import { agreedPot, potTerms, sharePct } from '../client/src/hosted-plan.js';
import { MANIFEST_V4_HEX, MANIFEST_V4, GAME, GAME_ID_V4 } from '../plugin/orange-pill-run-v4.js';

const SIGNED = new URL('../../../tools/manifest-v40/signed/', import.meta.url);
const KEY2 = '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const v4File = () => readdirSync(SIGNED).filter((f) => /^orange-pill-run-v4-[0-9a-f]{16}\.testnet-key2\.manifest\.hex$/.test(f));

test('#5125 v4 is v3 with protocol 43, stakes [100] and its own client; parent v3', () => {
  const v3 = v3Manifest(), m = MANIFEST_V4;
  assert.equal(m.gameName, 'orange-pill-run');
  assert.equal(m.version, 4);
  assert.equal(m.requiredProtocolVersion, 43);
  assert.equal(toHex(m.parentManifestId), toHex(gameIdOf(v3)));
  assert.equal(toHex(gameIdOf(v3)), 'be54256063665068b0bb12d99ffa8daadda0d865ef3326b5c784658e517baad9');
  assert.deepEqual(m.duty.map((s) => s.stakesSat), [[100n]]);
  const { stakesSat: _a, ...d4 } = m.duty[0], { stakesSat: _b, ...d3 } = v3.duty[0];
  assert.deepEqual(d4, d3, 'the rest of the day template is version 3\'s');
  for (const k of ['info', 'roundFacts', 'cores', 'resultType', 'payoutRule', 'rankNumerator', 'rankDenominator', 'minScore', 'runTicksMax', 'gameDonationSetId', 'devKeySet', 'gameDevPubkey'])
    assert.deepEqual(m[k], v3[k], k);
  assert.deepEqual(m.clients.map(toHex), [clientHash(OPR_V4_CLIENT_GAME)]);
  assert.equal(dutyFits(m.duty, m).ok, true, dutyFits(m.duty, m).why);
  assert.equal(toHex(manifestBodyId(m)), toHex(manifestBodyId(oprV4Body())), 'the tree builds the same body');
});

test('#5125 v4 is signed by release key 2 alone (testnet), never key 1; the plugin carries the same bytes', () => {
  const files = v4File();
  assert.equal(files.length, 1, files.join(', '));
  assert.equal(readFileSync(new URL(files[0], SIGNED), 'utf8').trim(), MANIFEST_V4_HEX);
  const m = decodeManifest(fromHex(MANIFEST_V4_HEX));
  assert.equal(m.signatures.length, 1);
  assert.equal(m.signatures[0].index, 1);
  assert.equal(toHex(m.devKeySet.keys[1]), KEY2);
  assert.ok(verifyEd25519(m.signatures[0].signature, manifestBodyId(m), Buffer.from(KEY2, 'hex')));
  for (const i of [0, 2]) assert.equal(verifyEd25519(m.signatures[0].signature, manifestBodyId(m), Buffer.from(m.devKeySet.keys[i])), false);
  assert.ok(files[0].startsWith(`orange-pill-run-v4-${toHex(manifestBodyId(m)).slice(0, 16)}`));
  assert.equal(toHex(GAME_ID_V4), toHex(gameIdOf(m)));
  assert.equal(toHex(GAME.gameId), toHex(gameIdOf(m)));
});

test('#5125 v4\'s hosted client: its own library (SUPPORTED up to 43), the pot\'s room, the built package the same bytes', () => {
  const lib = readFileSync(new URL('../../../' + LIB_OPR_V4[1], import.meta.url));
  assert.equal(sha(lib), LIB_OPR_V4[2]);
  assert.ok(LIB_OPR_V4[1].endsWith(`arena-client-${LIB_OPR_V4[2].slice(0, 8)}.js`));
  const src = lib.toString('utf8');
  for (const w of ['holdShippedNetworkManifestsAsBuilt', 'SIGNED_NETWORK_MANIFESTS']) assert.ok(src.includes(w), w);
  const sup = /SUPPORTED_PROTOCOL_VERSIONS\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(src);
  assert.ok(sup && sup[1].split(',').map((x) => x.trim()).includes('43'), 'the library reads protocol 43');
  assert.deepEqual(scriptsOf(OPR_V4_CLIENT_GAME).map((s) => s.key), ['curve', 'client', 'hosted', 'game']);
  assert.equal(scriptsOf(OPR_V4_CLIENT_GAME)[1].hash, LIB_OPR_V4[2]);
  const html = clientHtml(OPR_V4_CLIENT_GAME).toString('utf8');
  assert.ok(html.includes('id="potLine"') && html.includes('id="pTable"'));
  assert.equal(GAMES[OPR_V4_CLIENT_GAME].body, GAMES['orange-pill-run'].body, 'the screen of the tree; only the library is its own');
  const dir = new URL('../hosted-v4/', import.meta.url), hosted = JSON.parse(readFileSync(new URL('hosted.json', dir), 'utf8'));
  assert.equal(sha(readFileSync(new URL('client.html', dir))), clientHash(OPR_V4_CLIENT_GAME));
  assert.equal(hosted.client, clientHash(OPR_V4_CLIENT_GAME));
  for (const a of hosted.assets) assert.equal(sha(readFileSync(new URL(a.file, dir))), a.hash, a.file);
  assert.deepEqual(GAME.assets.map((a) => a.hash), hosted.assets.map((a) => a.hash));
  assert.ok(GAMES[OPR_V4_CLIENT_GAME] && Object.isFrozen(GAMES));
});

test('#5125 apps.lock pins orange-pill-run@4 at 43, the highest its library reads', () => {
  const lock = JSON.parse(readFileSync(new URL('../../../apps.lock.json', import.meta.url), 'utf8'));
  assert.equal(lock.protocolMost['orange-pill-run@4'], 43);
  assert.equal(lock.protocolMost['orange-pill-run@3'], 40, 'version 3 keeps its pin');
});

const pot = (over = {}) => ({ stakeMsat: '100000', attempts: 5, minPlayers: 3, maxPlayers: 50, full: false, players: 4, potMsat: '400000', shares: [10000],
  refunded: false, why: null, decided: false, ranking: [{ place: 1, player: 'aa'.repeat(32), best: 1234, payoutMsat: '380000', bot: false }], ...over });

test('#5125 the pot is shown only as `needed` seats name it; a free day shows none', () => {
  assert.deepEqual(agreedPot([{ level: {} }, { level: {} }], 2), { ok: false, free: true, why: 'a free day round' });
  const two = agreedPot([{ pot: pot() }, { pot: pot() }, null], 2);
  assert.equal(two.ok, true);
  assert.equal(two.seats, 2);
  assert.deepEqual({ stake: two.pot.stakeSat, pot: two.pot.potSat, players: two.pot.players, pay: two.pot.ranking[0].payoutSat }, { stake: 100, pot: 400, players: 4, pay: 380 });
  assert.equal(potTerms(two.pot), '100 sat per day, 5 attempts, refunded if fewer than 3 players');
  assert.equal(sharePct(6000), '60 %');
  const split = agreedPot([{ pot: pot() }, { pot: pot({ potMsat: '900000000' }) }], 2);
  assert.equal(split.ok, false);
  assert.match(split.why, /only 1 of the round's nodes name the same pot, 2 are needed/);
  assert.equal(agreedPot([{ pot: { why: 'no table' } }, { pot: 'x' }], 1).ok, false);
  assert.equal(agreedPot([{ pot: pot({ stakeMsat: 'lots' }) }], 1).ok, false, 'an unreadable amount is no pot');
  const ref = agreedPot([{ pot: pot({ refunded: true, players: 2, shares: null, ranking: [] }) }], 1);
  assert.equal(ref.ok, true);
  assert.equal(ref.pot.refunded, true);
  assert.deepEqual(ref.pot.shares, []);
});
