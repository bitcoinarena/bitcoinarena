// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3966, spec ruling in card comment 12016: the ruled values of the 2.0 manifest versions of Next Block, RPS and Up or Down
// (tools/manifest-v40.mjs), the fixed category list, the entry lengths as today, and the day shape of #3986 in the format before signing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { encodeManifest, encodeManifestBody, decodeManifest, manifestBodyId, gameIdOf, manifestStands, RESULT_TYPE, PAYOUT_RULE, NO_PARENT,
  ORIENTATION, LIVE_COUNT, DUTY_KIND, CATEGORIES, categoryOf, dutyFits, dutyJson, factsFits, factsJson, FACTS_MARKER } from '../src/manifest.js';
import { entryOfManifest } from '../src/game-registry.js';
import { LEGACY_GAME_FACTS } from '../src/legacy-game-facts.js';
import { TWO_ZERO_VERSION } from '../src/constants.js';
import { toHex } from '../src/hash.js';
import { RULED, shippedManifests, newestOf, nextBody, RELEASE_DEV_SET } from '../../../tools/manifest-v40.mjs';
import { devKeySetId } from '../src/manifest.js';
import { clientHash } from '../../../tools/hosted-nextblock/client.mjs';
import { clientHash as hostedGameClient } from '../../../tools/hosted-games/client.mjs';

const b32 = (n) => new Uint8Array(32).fill(n);
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x39)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const verifyEd25519 = (sig, msg, key) => verify(null, Buffer.from(msg),
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const signed = (body) => ({ ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) });

// Orange Pill Run's shape as #3986 ruled it: 10,800 ticks, 5 attempts, entries from 600 s, the level an attested value
const RUN = { gameName: 'run', gameDevPubkey: PUB, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: b32(1), configs: [b32(0x10)] }], runTicksMax: 10800, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 5, clients: [b32(0xc1)], gameDonationSetId: b32(0xd0), requiredProtocolVersion: TWO_ZERO_VERSION };
const DAY = { kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
  runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: b32(0x0e) };

test('#3966 day shape: rides in the signed duty template after the shape\'s fields, reads back whole, and stands', () => {
  const m = signed({ ...RUN, duty: [DAY] });
  const wire = encodeManifest(m), back = decodeManifest(wire);
  assert.deepEqual(back.duty, [DAY]);
  assert.equal(toHex(encodeManifest(back)), toHex(wire));
  assert.equal(manifestStands(back, { verify: verifyEd25519 }).ok, true);
  // the vector: the day's own fields follow perDay - u32 run ticks, u8 attempts, u32 entry open, 32-byte level id - then version 40
  const tail = toHex(encodeManifestBody({ ...RUN, duty: [DAY] }).subarray(encodeManifestBody({ ...RUN, requiredProtocolVersion: undefined }).length));
  assert.equal(tail, '0d0001' + '04' + '0000000005265c00' + '0000000005265c00' + '00000000' + '00' + '000100000000000000000001'
    + '00002a30' + '05' + '00000258' + '0e'.repeat(32) + '020028');
  assert.deepEqual(dutyJson(back.duty)[0], { kind: 'DAY', roundMs: '86400000', entryMs: '86400000', lateJoinMs: 0, players: 0, stakesSat: ['0'], perDay: 1,
    runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: '0e'.repeat(32) });
  // a changed day field is another body
  for (const edit of [{ runTicks: 10799 }, { attempts: 4 }, { entryOpenAfterS: 601 }, { levelValueId: b32(0x0f) }])
    assert.equal(manifestStands({ ...m, duty: [{ ...DAY, ...edit }] }, { verify: verifyEd25519 }).ok, false, Object.keys(edit)[0]);
});

test('#3966 day shape: what does not fit a day round is refused by name', () => {
  const why = (s, m = RUN) => dutyFits([s], m).why || '';
  assert.match(why({ ...DAY, roundMs: 90000n, entryMs: 90000n }), /the UTC day/);
  assert.match(why({ ...DAY, entryMs: 3600000n }), /the UTC day/);
  assert.match(why({ ...DAY, lateJoinMs: 45000 }), /no late join/);
  assert.match(why({ ...DAY, stakesSat: [0n, 100n] }), /free/);
  assert.match(why({ ...DAY, stakesSat: [100n] }), /free/);
  assert.match(why({ ...DAY, perDay: 2 }), /one day round a day/);
  assert.match(why({ ...DAY, runTicks: 10801 }), /1 to the game's 10800 ticks/);
  assert.match(why({ ...DAY, runTicks: 0 }), /1 to the game's/);
  assert.match(why({ ...DAY, attempts: 0 }), /attempts a day/);
  assert.match(why({ ...DAY, attempts: 33 }), /attempts a day/);
  assert.match(why({ ...DAY, entryOpenAfterS: 3600 }), /void/);
  assert.match(why({ ...DAY, levelValueId: b32(0) }), /32-byte id/);
  assert.match(why({ ...DAY, levelValueId: undefined }), /32-byte id/);
  assert.match(why({ ...DAY }, { ...RUN, resultType: RESULT_TYPE.ATTESTED }), /not a shape of this game's result type/);
  // one encoding: a series names none of the day's fields
  const series = { kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [0n, 100n], perDay: 960 };
  assert.equal(dutyFits([series], RUN).ok, true);
  assert.match(why({ ...series, attempts: 5 }), /only a day round names/);
  assert.match(why({ ...DAY }, { ...RUN, requiredProtocolVersion: 39 }), /requires protocol version/);
});

test('#3966 category: the fixed list, anything else reads as "other"', () => {
  assert.deepEqual([...CATEGORIES], ['arcade', 'table', 'market', 'other']);
  for (const c of CATEGORIES) assert.equal(categoryOf({ category: c }), c);
  for (const c of ['', 'puzzle', 'Arcade', 'markets']) assert.equal(categoryOf({ category: c }), 'other', c);
  assert.equal(categoryOf(null), 'other');
});

test('#3966 entry length as today: taken 0 to the round\'s length after its start; a grid\'s table up to a day (tables overlap)', () => {
  const h2h = { ...RUN, resultType: RESULT_TYPE.HEAD_TO_HEAD, runTicksMax: 0, minScore: 2, players: 2, moveCount: 3, revealWindowMs: 120000n, cores: [{ hash: b32(1), configs: [b32(0x10)] }] };
  const grid = { kind: DUTY_KIND.TABLE_GRID, roundMs: 60000n, entryMs: 80000n, lateJoinMs: 0, players: 2, stakesSat: [0n, 100n], perDay: 1440 };
  assert.equal(dutyFits([grid], h2h).ok, true, 'RPS: one table a minute, its entry 80 s as today');
  assert.match(dutyFits([{ ...grid, entryMs: 86400001n }], h2h).why, /0 ms to a day/);
  const series = { kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 0n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 960 };
  assert.equal(dutyFits([series], RUN).ok, true, 'an entry that closes at the start');
  assert.match(dutyFits([{ ...series, entryMs: 90001n }], RUN).why, /round's length/);
  assert.match(dutyFits([{ ...series, entryMs: -1n }], RUN).why, /0 ms to the round's length/);
});

// THE ROUND FACTS (ruling 12031 on #3967): shared-world configs and seats per table, signed, beside info and the duty template
const H2H = { ...RUN, gameName: 'duel', resultType: RESULT_TYPE.HEAD_TO_HEAD, runTicksMax: 0, minScore: 2, players: 2, moveCount: 3, revealWindowMs: 120000n };

test('#3966 round facts: ride after the duty template under marker 0x0E, read back whole, are part of the game id; a 2.0 table game must state them', () => {
  const facts = { sharedWorld: [b32(0x10)], seatsPerTable: 0 };
  const m = signed({ ...RUN, duty: [DAY], roundFacts: facts });
  const back = decodeManifest(encodeManifest(m));
  assert.deepEqual(back.roundFacts, facts);
  assert.equal(manifestStands(back, { verify: verifyEd25519 }).ok, true);
  const tail = toHex(encodeManifestBody({ ...RUN, roundFacts: facts }).subarray(encodeManifestBody({ ...RUN, requiredProtocolVersion: undefined }).length));
  assert.equal(tail, FACTS_MARKER.toString(16).padStart(2, '0') + '0001' + '10'.repeat(32) + '00' + '020028');
  assert.deepEqual(factsJson(back.roundFacts), { sharedWorld: ['10'.repeat(32)], seatsPerTable: 0 });
  assert.equal(manifestStands({ ...m, roundFacts: { sharedWorld: [], seatsPerTable: 0 } }, { verify: verifyEd25519 }).ok, false, 'a changed fact is another body');
  // a table game of 2.0: stands with its seats per table, not without
  const table = signed({ ...H2H, roundFacts: { sharedWorld: [], seatsPerTable: 2 } });
  assert.equal(manifestStands(decodeManifest(encodeManifest(table)), { verify: verifyEd25519 }).ok, true);
  assert.match(manifestStands(signed(H2H), { verify: verifyEd25519 }).why, /states its seats per table/);
  // below 40 the facts do not encode (2.0's only)
  assert.throws(() => encodeManifestBody({ ...RUN, requiredProtocolVersion: 39, roundFacts: facts }), /requires protocol version/);
});

test('#3966 round facts: what does not fit is refused by name', () => {
  const why = (f, m = RUN) => factsFits(f, m).why || '';
  assert.match(why({ sharedWorld: [b32(0x11)], seatsPerTable: 0 }), /none of this manifest's configs/);
  assert.match(why({ sharedWorld: [b32(0x10), b32(0x10)], seatsPerTable: 0 }, { ...RUN, cores: [{ hash: b32(1), configs: [b32(0x10)] }] }), /ascend/);
  const two = { ...RUN, cores: [{ hash: b32(1), configs: [b32(0x10), b32(0x20)] }] };
  assert.equal(factsFits({ sharedWorld: [b32(0x10), b32(0x20)], seatsPerTable: 0 }, two).ok, true);
  assert.match(why({ sharedWorld: [b32(0x20), b32(0x10)], seatsPerTable: 0 }, two), /ascend/);
  assert.match(why({ sharedWorld: [new Uint8Array(31)], seatsPerTable: 0 }), /32-byte hash/);
  assert.match(why({ sharedWorld: [], seatsPerTable: 2 }), /only a table game/);
  assert.match(why({ sharedWorld: [], seatsPerTable: 3 }, H2H), /seats its 2 players/);
  assert.match(why({ sharedWorld: [], seatsPerTable: 0 }, H2H), /seats its 2 players/);
  assert.match(why({ seatsPerTable: 0 }), /a list of at most 16/);
});

test('#3966 round facts: a 2.0 manifest is read from its own facts, never from the frozen legacy table', () => {
  const plain = entryOfManifest(signed({ ...RUN }));
  assert.deepEqual([plain.sharedWorld, plain.seatsPerTable], [[], false], 'not stated: the defaults');
  const shared = entryOfManifest(signed({ ...RUN, roundFacts: { sharedWorld: [b32(0x10)], seatsPerTable: 0 } }));
  assert.deepEqual(shared.sharedWorld, ['10'.repeat(32)]);
  const table = entryOfManifest(signed({ ...H2H, roundFacts: { sharedWorld: [], seatsPerTable: 2 } }));
  assert.equal(table.seatsPerTable, true);
  assert.ok(Object.keys(LEGACY_GAME_FACTS).length >= 16, 'the legacy table still holds the old ids');
});

// THE RULED VERSIONS, built on each game's newest placed manifest (tools/fetch-apps.mjs) - skipped for an app not placed in this tree
const RULING = {
  nextblock: { title: 'Next Block', category: 'arcade', liveCount: LIVE_COUNT.GAME, kind: DUTY_KIND.SERIES, roundMs: 90000n, lateJoinMs: 45000, players: 0, stakes: [0n, 100n], perDay: 960 },
  'rock-paper-scissors': { title: 'Rock Paper Scissors', category: 'table', liveCount: LIVE_COUNT.GAME, kind: DUTY_KIND.TABLE_GRID, roundMs: 60000n, lateJoinMs: 0, players: 2, stakes: [0n, 100n], perDay: 1440 },
  'btc-updown-15m': { title: 'Up or Down', category: 'market', liveCount: LIVE_COUNT.VERSION, kind: DUTY_KIND.MARKET_PERIOD, roundMs: 900000n, lateJoinMs: 0, players: 0, stakes: [100n], perDay: 96 },
};
for (const [game, want] of Object.entries(RULING)) {
  test(`#3966 ${game}: the next version carries exactly the ruled values (comment 12016), on its newest, at protocol 40`, async (t) => {
    const all = await shippedManifests(game);
    if (!all.length) { t.skip(`${game} is not placed in this tree`); return; }
    const newest = newestOf(all), b = nextBody(newest, RULED[game]);
    assert.equal(b.gameName, game); assert.equal(b.version, newest.version + 1);
    assert.equal(toHex(b.parentManifestId), toHex(gameIdOf(newest)), 'its parent is the newest version');
    // Check both the original handover from the last single key and the next update under the same release set.
    const legacyParent = newestOf(all.filter((m) => !m.devKeySet));
    const first = all.find((m) => m.version === legacyParent.version + 1);
    assert.deepEqual(first.parentManifestId, gameIdOf(legacyParent));
    assert.ok(first.handover?.length);
    assert.deepEqual(first.gameDevPubkey, b.gameDevPubkey);
    assert.notDeepEqual(first.gameDevPubkey, legacyParent.gameDevPubkey);
    assert.deepEqual(b.devKeySet, { threshold: 2, keys: RELEASE_DEV_SET.keys });
    assert.equal(toHex(b.gameDevPubkey), toHex(devKeySetId(RELEASE_DEV_SET)));
    assert.deepEqual(b.gameDevPubkey, newest.gameDevPubkey);
    assert.equal(b.requiredProtocolVersion, TWO_ZERO_VERSION);
    assert.deepEqual(b.cores, newest.cores);
    // EACH 2.0 CLIENT IS ITS HOSTED CLIENT (kanban #3980, #3981): the one HTML file a node serves at /play, not the in-page list of the version before
    assert.deepEqual(b.clients.map(toHex), [game === 'nextblock' ? clientHash() : hostedGameClient(game)]);
    assert.deepEqual(b.info, { title: want.title, icon: new Uint8Array(32), category: want.category, orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: want.liveCount });
    assert.equal(b.duty.length, 1, 'one shape');
    const s = b.duty[0];
    assert.deepEqual([s.kind, s.roundMs, s.lateJoinMs, s.players, s.stakesSat, s.perDay], [want.kind, want.roundMs, want.lateJoinMs, want.players, want.stakes, want.perDay]);
    if (want.kind === DUTY_KIND.MARKET_PERIOD) assert.equal(s.marketKind, 'book', 'kanban #4410 ruling 12921: Up or Down 15m is a book');
    if (game === 'btc-updown-15m') assert.equal(s.roundMs, newest.roundPeriodMs, 'the market\'s period');
    // the round facts the legacy table holds for the last single-key version, now signed (ruling 12031 on #3967)
    const legacy = LEGACY_GAME_FACTS[toHex(gameIdOf(legacyParent))] || {};
    assert.deepEqual((b.roundFacts ? b.roundFacts.sharedWorld : []).map(toHex), legacy.sharedWorld ? [...legacy.sharedWorld] : []);
    assert.equal(b.roundFacts ? b.roundFacts.seatsPerTable > 0 : false, legacy.seatsPerTable === true);
    if (legacy.seatsPerTable) assert.equal(b.roundFacts.seatsPerTable, newest.players);
    const e = entryOfManifest({ ...b, signatures: [{ index: 0, signature: new Uint8Array(64) }] });
    assert.deepEqual([e.sharedWorld, e.seatsPerTable], [legacy.sharedWorld ? [...legacy.sharedWorld] : [], legacy.seatsPerTable === true], 'the registry reads the same facts');
    // the body reads back whole, and its encoding is the one the dev client will sign
    const back = decodeManifest(encodeManifest({ ...b, signatures: [{ index: 0, signature: new Uint8Array(64) }] }));
    assert.deepEqual(back.info, b.info); assert.deepEqual(back.duty, b.duty); assert.deepEqual(back.roundFacts, b.roundFacts);
    assert.equal(toHex(manifestBodyId(back)), toHex(manifestBodyId(b)));
  });
}
