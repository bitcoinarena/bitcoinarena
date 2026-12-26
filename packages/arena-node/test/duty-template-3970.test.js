// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DUTY POSTER FROM THE CATALOG AND THE MANIFESTS' DUTY TEMPLATES (kanban #3970, #3924 step 5, spec §25A.4): "The duty poster's game list
// is the listed games ... A game's round shapes are in its manifest ... The poster writes exactly these"; "On-demand tables are a duty too:
// POST /h2h-want is taken by every node; the node on duty for that slot (rank 1, then the next rank after 30 s) publishes the table."
// 1.9 compatibility (#3921): a legacy app's day below protocol 40 is posted exactly as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import * as guard from '../src/duty-guard.js';
import { createGridBase } from '../src/duty-day.js';
import { templateFamilies, wantDue, WANT_RANK_STEP_MS } from '../src/duty-poster.js';

const DEV = 'ab'.repeat(32), DEV2 = 'cd'.repeat(32);
const id = (n) => toHex(new Uint8Array(32).fill(n));
const MAINNETISH = new Uint8Array(32).fill(7);   // no test network: the census bracket is enforced
// a census of `n` nodes, each bonded `bond` sat, hosting `hosts` (game ids hex), every role
const census = (n, hosts, bond = 1_000_000n) => Array.from({ length: n }, (_, i) => ({ pubkey: new Uint8Array(32).fill(0x10 + i), bondSats: bond,
  roles: ['game', 'verify', 'settlement'], hostedGames: hosts.map(fromHex), advert: { protocolVersions: [27, 33, 40] } }));
const NB_DUTY = [{ kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [0n, 100n], perDay: 960 }];
const RPS_DUTY = [{ kind: DUTY_KIND.TABLE_GRID, roundMs: 60000n, entryMs: 80000n, lateJoinMs: 0, players: 2, stakesSat: [0n, 100n], perDay: 1440 }];
const core = { hash: fromHex(id(0x7d)), configs: [fromHex(id(0x21)), fromHex(id(0xf5))] };
const entry = (n, { name = 'nextblock', dev = DEV, version, duty = null, required = 33, resultType = 1, extra = {} }) => ({ id: id(n), name, version, dev,
  requiredProtocolVersion: required, manifest: { gameName: name, gameDevPubkey: fromHex(dev), version, resultType, cores: [core], minScore: 1, runTicksMax: 10800, rankNumerator: 3, rankDenominator: 4,
    requiredProtocolVersion: required, ...(duty ? { duty } : {}), ...extra } });

test('the families come from the catalog: a legacy app keeps its own day for shape 0, any other family is keyed by name and developer', () => {
  const cat = new Map([[id(7), entry(7, { version: 7 })], [id(8), entry(8, { version: 8, duty: NB_DUTY, required: 40 })],
    [id(9), entry(9, { name: 'stacker', dev: DEV2, version: 1, duty: [...NB_DUTY, ...NB_DUTY], required: 40 })]]);
  const f = templateFamilies(cat, { nextblock: { name: 'nextblock', dev: DEV } });
  assert.deepEqual([...f.keys()], [`t-stacker-${DEV2.slice(0, 16)}`, `t-stacker-${DEV2.slice(0, 16)}-s1`], 'Next Block shape 0 stays the legacy nextblock day');
  assert.equal(f.get(`t-stacker-${DEV2.slice(0, 16)}`).item, `t-stacker-${DEV2.slice(0, 16)}-day`);
  assert.equal(f.get(`t-stacker-${DEV2.slice(0, 16)}-s1`).shapeIndex, 1);
  // the same name under another developer key is another family, never the legacy app
  const g = templateFamilies(new Map([[id(8), entry(8, { dev: DEV2, version: 8, duty: NB_DUTY, required: 40 })]]), { nextblock: { name: 'nextblock', dev: DEV } });
  assert.deepEqual([...g.keys()], [`t-nextblock-${DEV2.slice(0, 16)}`]);
});

test('the version a template day posts is the family\'s newest LISTED one, and only when that one names the shape', () => {
  const v7 = entry(7, { version: 7 }), v8 = entry(8, { version: 8, duty: NB_DUTY, required: 40 });
  const cat = new Map([[v7.id, v7], [v8.id, v8]]);
  const c = { networkId: NETWORK_ID_TESTNET4 };
  const listed = guard.pickTemplateVersion({ name: 'nextblock', dev: DEV, catalog: cat, entries: census(10, [v7.id, v8.id]), contract: c });
  assert.equal(listed.ok, true, listed.why);
  assert.equal(listed.pick.version, 8);
  // v8 hosted by 6 nodes only: not listed (7 nodes, 34 %) - the newest LISTED is v7, which has no template: no template duty, the legacy day posts
  const few = guard.pickTemplateVersion({ name: 'nextblock', dev: DEV, catalog: cat, entries: [...census(6, [v7.id, v8.id]), ...census(4, [v7.id]).map((e, i) => ({ ...e, pubkey: new Uint8Array(32).fill(0x60 + i) }))], contract: c });
  assert.equal(few.ok, false); assert.equal(few.none, true); assert.match(few.why, /v?7.*no duty template|names no duty template/);
  // no shape 1
  assert.equal(guard.pickTemplateVersion({ name: 'nextblock', dev: DEV, catalog: cat, entries: census(10, [v8.id]), contract: c, shapeIndex: 1 }).none, true);
  // another developer's family of the same name is not this one
  assert.equal(guard.pickTemplateVersion({ name: 'nextblock', dev: DEV2, catalog: cat, entries: census(10, [v8.id]), contract: c }).ok, false);
});

test('ruling 12016: a stake over the census\'s bracket is skipped that day, 0 always posts; a test network skips none', () => {
  const shape = NB_DUTY[0];
  const small = guard.templateStakes(shape, { entries: census(10, []), networkId: MAINNETISH });
  assert.deepEqual(small.stakesSat, [0n]);
  assert.equal(small.skipped[0].stakeSat, '100');
  const big = guard.templateStakes(shape, { entries: census(16, [], 100_000_000n), networkId: MAINNETISH });
  assert.deepEqual(big.stakesSat, [0n, 100n]);
  assert.deepEqual(guard.templateStakes(shape, { entries: census(3, []), networkId: NETWORK_ID_TESTNET4 }).stakesSat, [0n, 100n]);
});

test('a template version\'s fields come from its manifest by result type alone - no game named', () => {
  const nb = guard.templateFieldsOf(entry(8, { version: 8, duty: NB_DUTY, required: 40 }), NB_DUTY[0], { fromHex });
  assert.equal(nb.ok, true);
  assert.deepEqual(nb.configs, [id(0x21), id(0xf5)]);
  assert.deepEqual([nb.minScoreAtLeast, nb.runTicksMax, nb.requiredProtocol, nb.fields.rankNumerator], [1, 10800, 40, 3]);
  const t = guard.templateFieldsOf(entry(15, { name: 'rock-paper-scissors', version: 15, duty: RPS_DUTY, required: 40, resultType: 3, extra: { minScore: 2, players: 2 } }), RPS_DUTY[0],
    { fromHex, h2h: { blockTicks: 301, startDeadlineTicks: 150 } });
  assert.equal(t.ok, true);
  assert.deepEqual([t.fields.blockTicks, t.fields.startDeadlineTicks, t.fields.minScore, toHex(t.fields.configHash)], [301, 150, 2, id(0x21)]);
  const mk = guard.templateFieldsOf(entry(27, { name: 'btc-updown-15m', version: 27, required: 40, resultType: 2, extra: { cores: [], marketTerms: { nodeFeeBps: 50 }, roundPeriodMs: 900000n } }),
    { kind: DUTY_KIND.MARKET_PERIOD, roundMs: 900000n, entryMs: 0n, perDay: 96, stakesSat: [100n], marketKind: 'book' }, { fromHex });
  assert.equal(mk.ok, true);
  assert.equal(mk.fields.marketKind, 'book', 'kanban #4410: the shape\'s kind is written into the round');
  assert.equal(mk.periodMs, 900000);
  assert.equal(toHex(mk.fields.simCoreHash), id(0));
});

// a grid base over a fake catalog and census (the duty-poster.test.js harness's shape)
function gridBaseWith({ games, entries, capitalAt = null, templateOf = () => null }) {
  const hdr = new Uint8Array(80);
  return createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : 'aa'.repeat(32)), censusEntriesAt: async () => entries,
    contractAt: () => ({ networkId: NETWORK_ID_TESTNET4 }), catalogSeats: async () => ['http://s1'], chainSeats: async () => [], localCount: 0,
    devOf: { nextblock: DEV }, donationSetAt: () => new Uint8Array(32), decode: (b) => games.find((g) => g.id === toHex(b)).manifest,
    idOf: (m) => fromHex(games.find((g) => g.manifest === m).id), manifestSigned: () => true, blockHashOf: () => hdr, capitalAt, templateOf,
    fetchFn: async () => ({ ok: true, json: async () => ({ games: games.map((g) => ({ id: g.id, manifest: g.id })) }) }) });
}

test('a listed 2.0 version with a template is the legacy app\'s day at 40 - and while 40 may not be written (#3921) the day is v7 below 40 as before', async () => {
  const v7 = entry(7, { version: 7 }), v8 = entry(8, { version: 8, duty: NB_DUTY, required: 40 });
  const games = [v7, v8], entries = census(10, [v7.id, v8.id]);
  const gb = gridBaseWith({ games, entries });
  gb.censusAgreed = undefined;
  const nf = await gb.newestFields('nextblock', { censusHeight: 1994, slot: 1 });
  assert.equal(nf.ok, true, nf.why);
  assert.equal(nf.version, 8);
  assert.deepEqual(nf.template.stakesSat, [0n, 100n]);
  assert.deepEqual([nf.template.periodMs, nf.template.entryAfterStartMs, nf.template.perDay, nf.template.kind], [90000, 45000, 960, DUTY_KIND.SERIES]);
  assert.equal(nf.requiredProtocol, 40);
  const short = gridBaseWith({ games, entries, capitalAt: async () => ({ ok: false, why: 'the nodes listing 40 hold 60 % of the census\'s bonded capital, under 80 %' }) });
  const old = await short.newestFields('nextblock', { censusHeight: 1994, slot: 1 });
  assert.equal(old.ok, true, old.why);
  assert.equal(old.version, 7, 'the 1.9 day: the newest version below 40');
  assert.equal(old.template, undefined);
  // and the legacy path never takes a 2.0 version as a legacy day, even when the 2.0 one is the newest drawable and has no template
  const bare = entry(9, { version: 9, required: 40 });
  const legacyOnly = await gridBaseWith({ games: [v7, bare], entries: census(10, [v7.id, bare.id]) }).newestFields('nextblock', { censusHeight: 1994, slot: 1 });
  assert.equal(legacyOnly.version, 7);
});

test('#7678 the version of the day\'s own grid is posted from its own template beside a newer listed one; unlisted, the newest is, and why', async () => {
  const v8 = entry(8, { version: 8, duty: NB_DUTY, required: 40 }), v9 = entry(9, { version: 9, duty: NB_DUTY, required: 40 });
  const ask = (hosted, o) => gridBaseWith({ games: [v8, v9], entries: census(10, hosted) }).newestFields('nextblock', { censusHeight: 1994, slot: 1, ...o });
  const own = await ask([v8.id, v9.id], { gameId: v8.id }), newest = await ask([v8.id, v9.id], {}), gone = await ask([v9.id], { gameId: v8.id });
  assert.deepEqual([own.version, own.versionWhy, own.template.perDay], [8, undefined, 960]);
  assert.deepEqual([newest.version, newest.versionWhy], [9, undefined]);
  assert.equal(gone.version, 9);
  assert.match(gone.versionWhy, /^version 9, the newest: the day's own 8 /);
});

test('a family that is no legacy app posts only from its template, and nothing when it is unlisted', async () => {
  const s1 = entry(0x51, { name: 'stacker', dev: DEV2, version: 1, duty: NB_DUTY, required: 40 });
  const fam = { name: 'stacker', dev: DEV2, shapeIndex: 0 };
  const key = `t-stacker-${DEV2.slice(0, 16)}`;
  const on = await gridBaseWith({ games: [s1], entries: census(10, [s1.id]), templateOf: (k) => (k === key ? fam : null) }).newestFields(key, { censusHeight: 1994, slot: 1 });
  assert.equal(on.ok, true, on.why);
  assert.equal(on.id, s1.id);
  const off = await gridBaseWith({ games: [s1], entries: census(5, [s1.id]), templateOf: (k) => (k === key ? fam : null) }).newestFields(key, { censusHeight: 1994, slot: 1 });
  assert.equal(off.ok, false);
  assert.match(off.why, /no version of stacker is listed/);
});

test('/h2h-want by duty: rank 1 at once, rank 2 after 30 s, rank 4 never; a table already published for the want is not published again', () => {
  const now = 10_000_000, at = now - 1000;
  assert.equal(wantDue({ nowMs: now, rank: 0, wantAtMs: at, aheadMs: 6e6 }).due, true);
  assert.equal(wantDue({ nowMs: now, rank: 1, wantAtMs: at, aheadMs: 6e6 }).due, false);
  assert.equal(wantDue({ nowMs: at + WANT_RANK_STEP_MS, rank: 1, wantAtMs: at, aheadMs: 6e6 }).due, true);
  assert.equal(wantDue({ nowMs: now, rank: 3, wantAtMs: at, aheadMs: 6e6 }).due, false);
  assert.equal(wantDue({ nowMs: now, rank: -1, wantAtMs: at, aheadMs: 6e6 }).due, false);
  assert.equal(wantDue({ nowMs: now, rank: 0, wantAtMs: now - 4 * 60000, aheadMs: 6e6 }).due, false, 'a want older than 3 min');
  // rank 1 published at the want; rank 2, 30 s later, sees its announcement
  assert.equal(wantDue({ nowMs: at + WANT_RANK_STEP_MS, rank: 1, wantAtMs: at, covering: [{ announcedAtMs: at + 2000, lastCloseMs: now + 3e6 }], aheadMs: 6e6 }).due, false);
  // an on-demand table running far ahead holds a new want back; one ending soon does not
  assert.equal(wantDue({ nowMs: now, rank: 0, wantAtMs: at, covering: [{ announcedAtMs: 1, lastCloseMs: now + 7e6 }], aheadMs: 6e6 }).due, false);
  assert.equal(wantDue({ nowMs: now, rank: 0, wantAtMs: at, covering: [{ announcedAtMs: 1, lastCloseMs: now + 1e6 }], aheadMs: 6e6 }).due, true);
  assert.equal(wantDue({ nowMs: now, rank: 0, wantAtMs: at, lastOwnMs: now - 60000, aheadMs: 6e6 }).due, false, 'its own, a minute ago');
});
