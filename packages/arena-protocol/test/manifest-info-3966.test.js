// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3966 (#3924 step 1, §25A.2, §25A.4): a manifest's signed info and duty template - sign/verify vectors, refusals, and every
// manifest written before them still verifying with its bytes and its id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readdirSync, existsSync } from 'node:fs';
import { encodeManifest, encodeManifestBody, decodeManifest, manifestBodyId, gameIdOf, manifestStands, RESULT_TYPE, PAYOUT_RULE, NO_PARENT,
  ORIENTATION, LIVE_COUNT, DUTY_KIND, INFO_MARKER, infoFits, dutyFits, infoJson, dutyJson } from '../src/manifest.js';
import { TWO_ZERO_VERSION } from '../src/constants.js';
import { toHex, fromHex } from '../src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// A FIXED DEVELOPER KEY (seed 0x39 x 32): Ed25519 signs deterministically, so the bytes and ids below are vectors
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x39)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const verifyEd25519 = (sig, msg, key) => verify(null, Buffer.from(msg),
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const signed = (body) => ({ ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) });

const CLIENT = b32(0xc1), ICON = b32(0xc2);
const BASE = {
  gameName: 'tally', gameDevPubkey: PUB, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: b32(1), configs: [b32(0x10)] }], runTicksMax: 600, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 5, clients: [CLIENT, ICON], gameDonationSetId: b32(0xd0),
};
const INFO = { title: 'Tally', icon: ICON, category: 'arcade', orientation: ORIENTATION.LANDSCAPE, olderSelectable: false, liveCount: LIVE_COUNT.GAME };
const DUTY = [{ kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 60000n, lateJoinMs: 45000, players: 0, stakesSat: [0n, 100n], perDay: 960 }];
const V2 = { ...BASE, info: INFO, duty: DUTY, requiredProtocolVersion: TWO_ZERO_VERSION };

test('#3966 vector: info and duty template ride in the signed body, read back whole, and are part of the game id', () => {
  assert.equal(toHex(PUB), VECTOR.pub, 'the fixed key');
  const m = signed(V2);
  const wire = encodeManifest(m);
  const back = decodeManifest(wire);
  assert.deepEqual(back.info, INFO);
  assert.deepEqual(back.duty, DUTY);
  assert.equal(toHex(encodeManifest(back)), toHex(wire), 'one encoding');
  assert.equal(manifestStands(back, { verify: verifyEd25519 }).ok, true);
  // THE VECTOR: these bytes and this id, at this key - any change to the encoding is a red here
  const body = encodeManifestBody(V2);
  const tail = toHex(body.subarray(encodeManifestBody(BASE).length));
  assert.equal(tail.slice(0, 2), INFO_MARKER.toString(16).padStart(2, '0'), 'the info follows everything the old body wrote');
  assert.equal(tail, VECTOR.tail);
  assert.equal(toHex(manifestBodyId(V2)), VECTOR.bodyId);
  assert.equal(toHex(gameIdOf(m)), VECTOR.gameId);
  assert.deepEqual(infoJson(back.info), { title: 'Tally', icon: toHex(ICON), category: 'arcade', orientation: 'LANDSCAPE', olderSelectable: false, liveCount: 'GAME' });
  assert.deepEqual(dutyJson(back.duty), [{ kind: 'SERIES', roundMs: '90000', entryMs: '60000', lateJoinMs: 45000, players: 0, stakesSat: ['0', '100'], perDay: 960 }]);
});

test('#3966: a changed info or duty field is another body - the old signature no longer stands, the id moves', () => {
  const m = signed(V2);
  for (const [what, edit] of [['title', { info: { ...INFO, title: 'Tallx' } }], ['orientation', { info: { ...INFO, orientation: ORIENTATION.PORTRAIT } }],
    ['older', { info: { ...INFO, olderSelectable: true } }], ['live count', { info: { ...INFO, liveCount: LIVE_COUNT.VERSION } }],
    ['stake', { duty: [{ ...DUTY[0], stakesSat: [0n, 1000n] }] }], ['per day', { duty: [{ ...DUTY[0], perDay: 959 }] }],
    ['late join', { duty: [{ ...DUTY[0], lateJoinMs: 0 }] }]]) {
    const forged = { ...m, ...edit };
    const st = manifestStands(forged, { verify: verifyEd25519 });
    assert.equal(st.ok, false, what);
    assert.match(st.why, /signature is not its developer key/, what);
    assert.notEqual(toHex(gameIdOf(forged)), toHex(gameIdOf(m)), what);
  }
  // and a wire byte flipped inside the info (the title's last letter) fails the signature too
  const wire = encodeManifest(m);
  const at = wire.length - 64 - toHex(encodeManifestBody(V2).subarray(encodeManifestBody(BASE).length)).length / 2 + 1 + 2 + 4;
  const bent = wire.slice(); bent[at] ^= 0x01;
  assert.equal(manifestStands(decodeManifest(bent), { verify: verifyEd25519 }).ok, false);
});

test('#3966: info and duty are 2.0 only - a manifest naming either below protocol 40 does not encode', () => {
  for (const v of [undefined, 2, 36, 37, 38, 39]) {
    assert.throws(() => encodeManifestBody({ ...BASE, info: INFO, requiredProtocolVersion: v }), /requires protocol version .*40|1\.9/, `info at ${v}`);
    assert.throws(() => encodeManifestBody({ ...BASE, duty: DUTY, requiredProtocolVersion: v }), /requires protocol version .*40|1\.9/, `duty at ${v}`);
  }
  assert.doesNotThrow(() => encodeManifestBody({ ...BASE, info: INFO, requiredProtocolVersion: 40 }));
  assert.doesNotThrow(() => encodeManifestBody({ ...BASE, duty: DUTY, requiredProtocolVersion: 41 }));
  // either alone reads back alone
  const onlyDuty = decodeManifest(encodeManifest(signed({ ...BASE, duty: DUTY, requiredProtocolVersion: 40 })));
  assert.equal(onlyDuty.info, undefined); assert.deepEqual(onlyDuty.duty, DUTY);
  const onlyInfo = decodeManifest(encodeManifest(signed({ ...BASE, info: INFO, requiredProtocolVersion: 40 })));
  assert.deepEqual(onlyInfo.info, INFO); assert.equal(onlyInfo.duty, undefined);
});

test('#3966: info that does not fit is refused by name', () => {
  const m = V2;
  assert.match(infoFits({ ...INFO, title: '' }, m).why, /title is 1 to 64/);
  assert.match(infoFits({ ...INFO, title: ' Tally' }, m).why, /no space at either end/);
  assert.match(infoFits({ ...INFO, title: 'x'.repeat(65) }, m).why, /title is 1 to 64/);
  assert.match(infoFits({ ...INFO, icon: b32(0x77) }, m).why, /one of its manifest's clients/);
  assert.equal(infoFits({ ...INFO, icon: b32(0) }, m).ok, true, 'no icon');
  assert.match(infoFits({ ...INFO, category: 'Arcade' }, m).why, /category/);
  assert.equal(infoFits({ ...INFO, category: '' }, m).ok, true, 'no category');
  assert.match(infoFits({ ...INFO, orientation: 3 }, m).why, /orientation 3/);
  assert.match(infoFits({ ...INFO, olderSelectable: 1 }, m).why, /true or false/);
  assert.match(infoFits({ ...INFO, liveCount: 2 }, m).why, /live count 2/);
  // a flag byte other than 0 or 1 on the wire is refused, not read as true
  const wire = encodeManifest(signed({ ...BASE, info: INFO, requiredProtocolVersion: 40 }));
  const flagAt = wire.length - 64 - 4 /* required version: marker + u16 = 3, then live count 1 */ - 1;
  assert.equal(wire[flagAt], 0);
  const bent = wire.slice(); bent[flagAt] = 2;
  assert.throws(() => decodeManifest(bent), /byte 0 or 1/);
});

test('#3966: a duty template that does not fit is refused by name', () => {
  const S = DUTY[0], m = V2;
  const why = (s, mm = m) => dutyFits([s], mm).why || '';
  assert.match(dutyFits([], m).why, /1 to 8 shapes/);
  assert.match(why({ ...S, kind: 5 }), /kind 5/);   // 4 is DAY since the #3966 ruling (comment 12016)
  assert.match(why({ ...S, kind: DUTY_KIND.TABLE_GRID }), /not a shape of this game's result type/);
  assert.match(why({ ...S, kind: DUTY_KIND.MARKET_PERIOD }), /not a shape of this game's result type/);
  assert.match(why({ ...S, roundMs: 999n }), /1 s to 1 day/);
  assert.match(why({ ...S, roundMs: 90000 }), /BigInt/);
  assert.match(why({ ...S, entryMs: 90001n }), /round's length/);
  assert.match(why({ ...S, lateJoinMs: 30000 }), /0 or 45000/);
  assert.match(why({ ...S, players: 2 }), /only a table grid/);
  assert.match(why({ ...S, stakesSat: [] }), /1 to 4 stakes/);
  assert.match(why({ ...S, stakesSat: [50n] }), /bracket of §5A\.10/);
  assert.match(why({ ...S, stakesSat: [100n, 10n] }), /ascend/);
  assert.match(why({ ...S, stakesSat: [10n, 10n] }), /ascend/);
  assert.match(why({ ...S, perDay: 0 }), /1 to 1440/);
  assert.match(why({ ...S, perDay: 961 }), /do not fit one day/);
  // a head-to-head game's grid seats its own players; an attested game's period is its manifest's
  const h2h = { ...BASE, resultType: RESULT_TYPE.HEAD_TO_HEAD, runTicksMax: 600, minScore: 2, players: 2, moveCount: 3, revealWindowMs: 120000n, requiredProtocolVersion: 40 };
  const grid = { kind: DUTY_KIND.TABLE_GRID, roundMs: 90000n, entryMs: 75000n, lateJoinMs: 0, players: 2, stakesSat: [10n, 100n, 1000n], perDay: 1440 };
  assert.equal(dutyFits([grid], h2h).ok, true, 'a table grid may hold more tables a day than back to back');
  assert.match(why({ ...grid, players: 3 }, h2h), /seats the game's 2 players/);
  const market = { gameName: 'updown', gameDevPubkey: PUB, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED, cores: [], runTicksMax: 0,
    roundPeriodMs: 900000n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0, clients: [CLIENT], gameDonationSetId: b32(0xd0),
    outcomes: ['Up', 'Down'], attestors: [b32(0xa1), b32(0xa2), b32(0xa3)], attestThreshold: 2, requiredProtocolVersion: 40 };
  const period = { kind: DUTY_KIND.MARKET_PERIOD, roundMs: 900000n, entryMs: 900000n, lateJoinMs: 0, players: 0, stakesSat: [100n], perDay: 96, marketKind: 'pool' };   // kanban #4410
  assert.equal(dutyFits([period], market).ok, true);
  assert.match(why({ ...period, roundMs: 600000n, entryMs: 600000n }, market), /its manifest's period, 900000 ms/);
  const back = decodeManifest(encodeManifest(signed({ ...market, duty: [period], info: { ...INFO, icon: b32(0) } })));
  assert.deepEqual(back.duty, [period]);
  assert.equal(manifestStands(back, { verify: verifyEd25519 }).ok, true, 'an attested game with both stands');
});

test('#3966: a manifest without info or duty template keeps its bytes and its id', () => {
  const plain = signed(BASE);
  assert.equal(decodeManifest(encodeManifest(plain)).info, undefined);
  assert.equal(toHex(encodeManifestBody({ ...BASE, info: null, duty: null })), toHex(encodeManifestBody(BASE)));
  assert.equal(toHex(gameIdOf(plain)), VECTOR.plainGameId);
});

// EVERY MANIFEST THE PINNED APPS SHIP (kanban #569: placed by tools/fetch-apps.mjs) still decodes to the same bytes, and every one that
// stood still stands - parents found among them
test('#3966: the games\' old manifests still verify, byte for byte', async () => {
  const roots = ['nextblock', 'rock-paper-scissors', 'btc-updown'].map((a) => new URL(`../../${a}/plugin/`, import.meta.url)).filter((u) => existsSync(u));
  if (!roots.length) return;   // no app placed in this tree
  const hexes = new Set();
  for (const u of roots) for (const f of readdirSync(u).filter((x) => x.endsWith('.js'))) {
    let mod; try { mod = await import(new URL(f, u).href); } catch { continue; }
    for (const [k, v] of Object.entries(mod)) if (/MANIFEST.*_HEX$/.test(k) && typeof v === 'string') hexes.add(v);
  }
  assert.ok(hexes.size >= 3, `found ${hexes.size} manifests`);
  const all = [...hexes].map((h) => decodeManifest(fromHex(h)));
  const byId = new Map(all.map((m) => [toHex(gameIdOf(m)), m]));
  let stood = 0;
  for (const [i, h] of [...hexes].entries()) {
    const m = all[i];
    assert.equal(toHex(encodeManifest(m)), h, `${m.gameName} v${m.version}: one encoding`);
    if (m.requiredProtocolVersion >= TWO_ZERO_VERSION) {
      assert.ok(m.info, 'the shipped 2.0 manifest carries signed info');
      assert.ok(m.duty?.length, 'the shipped 2.0 manifest carries its duty template');
    } else {
      assert.equal(m.info, undefined); assert.equal(m.duty, undefined);
    }
    const st = manifestStands(m, { verify: verifyEd25519, parentOf: (id) => byId.get(toHex(id)) || null });
    if (st.ok) stood++;
    else assert.match(st.why, /parent .* is not a manifest this node holds/, `${m.gameName} v${m.version}: ${st.why}`);
  }
  assert.ok(stood >= 3, `${stood} of ${hexes.size} stand`);
});

const VECTOR = Object.freeze({
  pub: '2f0a7b29f53652005cd4720a3fe7acd08c85a4e29cd6f48d1905e276dac6ffef',
  // 0c | title "Tally" | icon c2.. | category "arcade" | LANDSCAPE 01 | older 00 | GAME 01 | 0d | 1 shape: SERIES, 90000, 60000, 45000, 0 players,
  // stakes [0, 100], 960 a day | required version 40
  tail: '0c000554616c6c79' + 'c2'.repeat(32) + '0006617263616465010001' + '0d0001010000000000015f90000000000000ea600000afc80000020000000000000000000000000000006403c0' + '020028',
  bodyId: '065a2de951e18d21c1b9eb17141f3ff54e3cb222db0f15671e5e9cb181193fb7',
  gameId: '8bc63e8747919529211001bf402963ba846478d222fa2bee98703dbbfcd3a8b7',
  plainGameId: '9acd6a18e84c7c834934b4ddd18958a93a732f07cb3edb5a1f5103858188d5c4' });
