// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3989 (step 4 of #3926, spec §25A.8; ruling 12010 on #3986, the day shape of #3966): Orange Pill Run's first manifest, a protocol-40
// body with its signed info and a duty template naming the day round (tools/manifest-v40.mjs, unsigned like the other three until the devnet
// day of #3970). Its core is the replayed simulation of #3987 by its tree hash, its one config opr-6, its level the attested day of #3988.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { encodeManifest, encodeManifestBody, decodeManifest, manifestBodyId, gameIdOf, manifestStands, RESULT_TYPE, PAYOUT_RULE, NO_PARENT,
  dutyJson, infoJson, factsJson, roundFitsManifest } from '../src/manifest.js';
import { DAY_LEVEL_VALUE_ID, dayLevelValueBytes } from '../src/day-level.js';
import { TWO_ZERO_VERSION, TAG } from '../src/constants.js';
import { toHex, fromHex, taggedHash } from '../src/hash.js';
import { RULED, FIRST, oprBody } from '../../../tools/manifest-v40.mjs';
import { BODY as OPR_BODY } from '../../../tools/manifest-v40/orange-pill-run.mjs';
import { OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_CONFIG, OPR_RUN_TICKS, OPR_ATTEMPTS, oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { coreTreeHashHex } from '../../arena-node/src/core-hash.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { fileURLToPath } from 'node:url';

const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3a)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const verifyEd25519 = (sig, msg, key) => verify(null, Buffer.from(msg),
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const signed = (body) => ({ ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) });
const SHARED_SET = 'a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c23779';

test('#3989 the day level is named by one attested value id: H_tag(DayLevelValue, BTC-USD, 1,800 s, 48, cents)', () => {
  assert.equal(TAG.dayLevelValue, 'ARENA/v1/DayLevelValue');
  assert.equal(toHex(dayLevelValueBytes()), '0007' + Buffer.from('BTC-USD').toString('hex') + '00000708' + '0030' + '0005' + Buffer.from('cents').toString('hex'));
  assert.equal(toHex(DAY_LEVEL_VALUE_ID), toHex(taggedHash(TAG.dayLevelValue, dayLevelValueBytes())));
  assert.equal(toHex(DAY_LEVEL_VALUE_ID), '7cb4595b2379630686ac82c3992f542d04186aba540a446d81dd25e22e73a0f3');
});

test('#3989 Orange Pill Run v1: its core and config, the ruled day shape, its info, protocol 40 - and it stands once its developer signs it', () => {
  // the core is the replayed simulation (#3987) by its tree hash; one config, opr-6
  assert.equal(OPR_CORE_HASH, coreTreeHashHex(fileURLToPath(new URL('../../orange-pill-run/src/sim/', import.meta.url))));
  assert.deepEqual(OPR_CONFIG, { version: 'opr-6' });
  assert.equal(OPR_RUN_TICKS, CORE.RUN_TICKS);
  assert.equal(OPR_RUN_TICKS, 10800);
  assert.equal(OPR_ATTEMPTS, 5);
  const b = oprBody(PUB);
  assert.equal(b.gameName, 'orange-pill-run');
  assert.equal(b.version, 1);
  assert.deepEqual(b.parentManifestId, NO_PARENT);
  assert.equal(b.resultType, RESULT_TYPE.REPLAY);
  assert.equal(b.payoutRule, PAYOUT_RULE.RANK_CURVE);
  assert.equal(b.minScore, 0, 'a free board ranks every run, a failed one too');
  assert.equal(b.runTicksMax, 10800);
  assert.equal(b.roundPeriodMs, 0n);
  assert.deepEqual(b.cores.map((c) => [toHex(c.hash), c.configs.map(toHex)]), [[OPR_CORE_HASH, [OPR_CONFIG_HASH]]]);
  assert.equal(toHex(b.gameDonationSetId), SHARED_SET, 'the donation set every game of the network names');
  assert.equal(b.requiredProtocolVersion, TWO_ZERO_VERSION);
  assert.deepEqual(infoJson(b.info), { title: 'Orange Pill Run', icon: '00'.repeat(32), category: 'arcade', orientation: 'ANY', olderSelectable: false, liveCount: 'GAME' });
  assert.deepEqual(dutyJson(b.duty), [{ kind: 'DAY', roundMs: '86400000', entryMs: '86400000', lateJoinMs: 0, players: 0, stakesSat: ['0'], perDay: 1,
    runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: toHex(DAY_LEVEL_VALUE_ID) }]);
  assert.deepEqual(factsJson(b.roundFacts), { sharedWorld: [OPR_CONFIG_HASH], seatsPerTable: 0 }, 'one level for every player of a round');
  // the body as the tool hands it: its developer the release key set, 2 of 3 (kanban #3989, ruling 12109), everything else the same
  assert.equal(OPR_BODY.devKeySet.threshold, 2);
  assert.deepEqual(OPR_BODY.devKeySet.keys.map(toHex), ['5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95',
    '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e', 'ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892']);
  assert.equal(toHex(encodeManifestBody({ ...OPR_BODY, gameDevPubkey: PUB, devKeySet: undefined })), toHex(encodeManifestBody(b)));
  assert.equal(FIRST['orange-pill-run'].info.title, 'Orange Pill Run');
  assert.equal(RULED['orange-pill-run'], undefined, 'a first version, built on no placed manifest');
  // signed, it stands, reads back byte for byte and keeps its id
  const m = signed(b), wire = encodeManifest(m), back = decodeManifest(wire);
  assert.equal(toHex(encodeManifest(back)), toHex(wire));
  const st = manifestStands(back, { verify: verifyEd25519 });
  assert.equal(st.ok, true, st.why);
  assert.equal(toHex(st.gameId), toHex(gameIdOf(m)));
  // the body's tail is the vector: info, the day shape, the round facts, protocol 40
  const plain = encodeManifestBody({ ...b, info: undefined, duty: undefined, roundFacts: undefined, requiredProtocolVersion: undefined });
  const tail = toHex(encodeManifestBody(b).subarray(plain.length));
  assert.equal(tail, '0c' + '000f' + Buffer.from('Orange Pill Run').toString('hex') + '00'.repeat(32) + '0006' + Buffer.from('arcade').toString('hex') + '00' + '00' + '01'
    + '0d0001' + '04' + '0000000005265c00' + '0000000005265c00' + '00000000' + '00' + '000100000000000000000001' + '00002a30' + '05' + '00000258' + toHex(DAY_LEVEL_VALUE_ID)
    + '0e0001' + OPR_CONFIG_HASH + '00' + '020028');
});

test('#3989 a day round of the game fits its manifest: its core, its config, a run of 10,800 ticks; another core or a longer run does not', () => {
  const m = signed(oprBody(PUB)), id = gameIdOf(m);
  const c = { gameId: id, protocolVersion: TWO_ZERO_VERSION, simCoreHash: fromHex(OPR_CORE_HASH), configHash: fromHex(OPR_CONFIG_HASH), blockTicks: 10800,
    rankNumerator: m.rankNumerator, rankDenominator: m.rankDenominator, minScore: 0 };
  assert.equal(roundFitsManifest(c, m, id).ok, true, roundFitsManifest(c, m, id).why);
  assert.match(roundFitsManifest({ ...c, protocolVersion: 39 }, m, id).why, /requires protocol version/);
  assert.match(roundFitsManifest({ ...c, blockTicks: 10801 }, m, id).why, /at most 10800/);
  assert.match(roundFitsManifest({ ...c, simCoreHash: new Uint8Array(32).fill(1) }, m, id).why, /lists no core/);
  assert.match(roundFitsManifest({ ...c, configHash: new Uint8Array(32).fill(2) }, m, id).why, /lists no config/);
});

test('#3989 the registration a node hosts it by: the core tree, the opr-6 config, the shared donation set', () => {
  const m = signed(oprBody(PUB)), reg = oprRegistration(m);
  assert.equal(reg.name, 'orange-pill-run');
  assert.equal(toHex(reg.gameId), toHex(gameIdOf(m)));
  assert.deepEqual([...reg.cores.keys()], [OPR_CORE_HASH]);
  const core = reg.cores.get(OPR_CORE_HASH);
  assert.deepEqual([...core.configs], [[OPR_CONFIG_HASH, { version: 'opr-6' }]]);
  assert.equal(core.runTicks, 10800);
  assert.equal(reg.title, 'Orange Pill Run');
});
