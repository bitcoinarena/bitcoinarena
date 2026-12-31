// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ONE GRID OF A DAY (kanban #6108): every seat keeps the same posting, by the poster's own order, and
// from a fixed height on (the role's beacon block + 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gridOfDay, dayOrderReader, coversDay, coverOf, placeOfPosting, decideLine } from '../src/day-grid.js';
import { dayShape, templateShapeOf, DUTY_DAY_COMMITTEE_LEAD_MS } from '../src/duty-guard.js';
import { anchorHeight, dutyDrawOrder, DUTY_DAY_MS, dutyMarkerOutput, backupMarkerOutput, familyItemBase } from '../../arena-protocol/src/duty.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');

const networkId = new Uint8Array(32).fill(7), network = toHex(networkId);
const SLOT = 20021, START = (SLOT + 1) * DUTY_DAY_MS;
const entry = (i, bondSats) => ({ pubkey: new Uint8Array(32).fill(i), txid: new Uint8Array(32).fill(100 + i), vout: 0, bondSats: BigInt(bondSats) });
const census = [entry(1, 200000), entry(2, 200000), entry(3, 200000), entry(9, 50000)];   // 9: at the default, under the floor in force
const order = dutyDrawOrder({ networkId, slot: SLOT, entries: census }).map((k) => toHex(k));
const posting = (rank, height, more = {}) => ({ txid: `${rank}`.repeat(64), height, pos: 0, role: 'primary', slot: SLOT, startMs: START, creator: order[rank], signed: true, dead: false, late: false, covers: true, ...more });
const ask = (postings, more = {}) => gridOfDay({ postings, role: 'primary', slot: SLOT, networkId, entries: census, tip: 1005, beaconHeight: 1000, ...more });

test('6108 case 3: below B + 5 the day is open, at B + 5 it is final', () => {
  assert.equal(ask([posting(0, 990)], { tip: 1004 }).state, 'open');
  assert.equal(ask([posting(0, 990)], { tip: 1005 }).state, 'final');
  assert.equal(ask([posting(0, 990)], { beaconHeight: null }).state, 'open');
});

test('6108 case 4 and 5: candidates only below B; rank before height', () => {
  assert.equal(ask([posting(0, 1000), posting(1, 990)]).counts.txid, '1'.repeat(64));
  assert.equal(ask([posting(3, 900), posting(0, 999)]).counts.txid, '0'.repeat(64));
  assert.equal(ask([posting(1, 990, { txid: 'b'.repeat(64), pos: 4 }), posting(1, 990, { txid: 'c'.repeat(64), pos: 2 })]).counts.txid, 'c'.repeat(64));
});

test('6108: what covers nothing, is unsigned, dead, late or of no census node is no candidate; a backup is never rank 0', () => {
  for (const more of [{ covers: false }, { signed: false }, { dead: true }, { late: true }, { creator: 'f'.repeat(64) }, { slot: SLOT - 1 }]) assert.equal(ask([posting(0, 990, more)]).state, 'none', JSON.stringify(more));
  const backups = [posting(0, 990, { role: 'backup' }), posting(2, 995, { role: 'backup' })];
  assert.equal(ask(backups, { role: 'backup' }).counts.txid, '2'.repeat(64));
});

test('6108 case 9: no census read, or a ballot that throws: wait', async () => {
  assert.equal(ask([posting(0, 990)], { entries: null }).state, 'wait');
  for (const ballot of [null, { censusEntriesAt: async () => { throw new Error('not yet'); } }, { censusEntriesAt: async () => [] }]) {
    assert.equal(await dayOrderReader({ ballot, network: () => network }).read({ slot: SLOT, view: viewOf() }), null);
  }
});

// A view whose block h has median time past (anchor's want) + (h - ANCHOR) * 600 s
const BASE = 1000, ANCHOR = 1050;
function viewOf({ firstHeight = BASE, blocks = 100, salt = 0 } = {}) {
  const want = (SLOT * DUTY_DAY_MS - 3 * 3600000) / 1000;
  return { firstHeight, blocks: Array.from({ length: blocks }, (_, i) => {
    const header = new Uint8Array(80); header[0] = salt;
    new DataView(header.buffer).setUint32(68, want + (firstHeight + i + 5 - ANCHOR) * 600 + 300, true);
    return { header };
  }) };
}

test('6108 case 2: the seat draws the poster\'s order - the network\'s own census at the day\'s anchor, a bond under the floor in force in it', async () => {
  const asked = [];
  const ballot = { censusEntriesAt: async (net, h) => { asked.push([net, h]); return census; } };
  const reader = dayOrderReader({ ballot, network: () => network });
  const view = viewOf(), got = await reader.read({ slot: SLOT, view });
  assert.deepEqual(asked, [[network, ANCHOR]]);
  assert.equal(got.anchor, ANCHOR);
  assert.deepEqual(dutyDrawOrder({ networkId, slot: SLOT, entries: got.entries }).map((k) => toHex(k)), order);
  assert.equal(order.length, 4);
  await reader.read({ slot: SLOT, view });
  assert.equal(asked.length, 1, 'kept per anchor hash');
  await reader.read({ slot: SLOT, view: viewOf({ salt: 1 }) });
  assert.equal(asked.length, 2, 'another block at the anchor height: read again');
});

test('6108 case 11: a view that starts above the anchor reads nothing', async () => {
  const reader = dayOrderReader({ ballot: { censusEntriesAt: async () => census }, network: () => network });
  assert.equal(await reader.read({ slot: SLOT, view: viewOf({ firstHeight: ANCHOR + 2 }) }), null);
});

// The times the poster writes (duty-day.js post): a day's primary or backup starts with the day, committee the lead before it, as many rounds as the
// day holds and the template names at most
function gridOf(shape, more = {}) {
  const count = Math.min(Math.floor(DUTY_DAY_MS / shape.periodMs), shape.perDay || Infinity);
  return { contract: { startTimeMs: BigInt(START), entryCloseMs: BigInt(START + shape.entryAfterStartMs), seriesPeriodMs: BigInt(shape.periodMs), seriesCount: count,
    committeeTimeMs: BigInt(START - DUTY_DAY_COMMITTEE_LEAD_MS), stakeMsat: 21000n, bondMinSats: 100000n, censusHeight: ANCHOR, ...more },
  slot: SLOT, shape, leadMs: DUTY_DAY_COMMITTEE_LEAD_MS, stakes: [0n, 21000n], listed: true, floorSats: 100000n, anchor: ANCHOR };
}

test('6108: a grid covers the day with the poster\'s own shapes, and nothing less does', () => {
  const shapes = [dayShape('nextblock'), dayShape('rps'), dayShape('updown', 60000), templateShapeOf({ kind: 'x', roundMs: 90000, entryMs: 45000, perDay: 500 }),
    templateShapeOf({ kind: 1, roundMs: 3600000, entryMs: 0, perDay: 24 })];
  for (const shape of shapes) assert.equal(coversDay(gridOf(shape)), true, JSON.stringify(shape));
  const rps = dayShape('rps');
  for (const more of [{ seriesCount: 1 }, { startTimeMs: BigInt(START + 60000) }, { seriesPeriodMs: 120000n }, { entryCloseMs: BigInt(START + 1000) }, { stakeMsat: 1000n },
    { committeeTimeMs: BigInt(START - 3600000) }, { bondMinSats: 99999n }, { censusHeight: ANCHOR - 13 }]) assert.equal(coversDay(gridOf(rps, more)), false, Object.keys(more)[0]);
  assert.equal(coversDay(gridOf(rps, { censusHeight: ANCHOR - 12 })), true);
  assert.equal(coversDay({ ...gridOf(rps), listed: false }), false);
  assert.equal(coversDay({ ...gridOf(rps), floorSats: null }), true);
  // #6705: the census a grid names lies below its own posting; a height at or above it never reads
  assert.equal(coversDay({ ...gridOf(rps), height: ANCHOR }), false);
  assert.equal(coversDay({ ...gridOf(rps, { censusHeight: 10_000_000 }), height: ANCHOR + 20 }), false);
  assert.equal(coversDay({ ...gridOf(rps), height: ANCHOR + 1 }), true);
});

test('7969: the emergency marker of every game is known, and a posting without a marker of its own game has no place in the day', () => {
  const dev = new Uint8Array(32).fill(5), manifest = { gameName: 'Some Game', gameDevPubkey: dev, duty: [{}, {}] };
  const item = `${familyItemBase('Some Game', toHex(dev))}-day`;
  const marks = (out) => [{ slot: SLOT, tag: toHex(itemTagOf(out)), kind: String.fromCharCode(out.script[5]) }];
  const itemTagOf = (out) => out.script.slice(-4);
  for (const it of [item, `${item}-s1`]) {
    assert.deepEqual(placeOfPosting(marks(dutyMarkerOutput(SLOT, it)), manifest), { role: 'primary', slot: SLOT, item: it });
    assert.deepEqual(placeOfPosting(marks(backupMarkerOutput(SLOT, it)), manifest), { role: 'backup', slot: SLOT, item: it });
    assert.deepEqual(placeOfPosting(marks(dutyMarkerOutput(SLOT, `${it}-emergency`)), manifest), { role: 'emergency', slot: SLOT, item: it });
    assert.deepEqual(placeOfPosting(marks(dutyMarkerOutput(SLOT, `${it}-late`)), manifest), { role: 'late', slot: SLOT, item: it });
  }
  for (const app of ['updown', 'rps', 'nextblock']) assert.equal(placeOfPosting(marks(dutyMarkerOutput(SLOT, `${app}-day-emergency`))).role, 'emergency');
  assert.equal(placeOfPosting(marks(dutyMarkerOutput(SLOT, 'rps-day')), manifest), null, 'another game\'s marker');
  assert.equal(placeOfPosting([], manifest), null);
});

test('6108: of a line only what stands beside a fixed grid is dropped, and nothing while something is open or not known', () => {
  let n = 0;
  const row = (rank, height, more = {}) => { n++; return { k: `k${n}`, item: 'rps-day', ...posting(rank, height), txid: String(n).padStart(64, '0'), ...more }; };
  const decide = (rows, more = {}) => decideLine({ rows, slot: SLOT, networkId, entries: census, tip: 1008, beaconOf: (role) => (role === 'backup' ? 1003 : 1000), ...more });
  const gone = (d) => d.drop.map((x) => x.row.k).sort();
  const own = row(0, 990), stranger = row(1, 980, { role: null, item: null, creator: 'f'.repeat(64) }), second = row(2, 985);
  const day = [stranger, second, own];
  assert.deepEqual(gone(decide(day)), [stranger.k, second.k].sort());
  assert.deepEqual(decide(day).drop.map((x) => x.height), [1000, 1000]);
  assert.deepEqual(gone(decide(day, { tip: 1004 })), [], 'one block before it is fixed');
  assert.equal(decide(day, { entries: null }).state, 'wait');
  assert.deepEqual(gone(decide([...day, row(3, 991, { covers: null })])), [], 'one posting not judged yet');
  assert.deepEqual(gone(decide([stranger, row(1, 985, { covers: false })])), [], 'nothing counts: nothing is dropped');
  assert.deepEqual(gone(decide(day, { seated: new Set([second.txid]) })), [stranger.k], 'a seated round keeps its posting');
  assert.deepEqual(gone(decide([own, row(1, 980, { refused: true })])), []);
  // a backup beside the primary; its own beacon fixes it
  const b1 = row(1, 1001, { role: 'backup' }), b2 = row(2, 1000, { role: 'backup' });
  assert.deepEqual(gone(decide([own, b1, b2], { tip: 1007 })), []);
  assert.deepEqual(gone(decide([own, b1, b2])), [b2.k]);
  // case 8: an emergency beside the primary is kept; up to three, and an undrawn one is not counted
  const em = [990, 991, 992, 993].map((h) => row(1, h, { role: 'emergency', covers: false, undrawn: false }));
  assert.deepEqual(gone(decide([own, ...em.slice(0, 3)])), []);
  assert.deepEqual(gone(decide([own, ...em])), [em[3].k]);
  assert.deepEqual(gone(decide([own, { ...em[0], undrawn: true }, ...em.slice(1)])), []);
  assert.deepEqual(gone(decide([own, ...em], { tip: 996 })), [], 'the third is not deep yet');
  // case 7: two versions of a family on one line are one line
  assert.deepEqual(gone(decide([row(0, 990, { version: 1 }), row(1, 991, { version: 2 })])).length, 1);
});

test('6108: the rules the old pass held - a refused grid is no candidate, a late or not yet judged emergency is none of the three, every rank counts', () => {
  let n = 0;
  const row = (rank, height, more = {}) => { n++; return { k: `k${n}`, item: 'rps-day', ...posting(rank, height), txid: String(n).padStart(64, '0'), ...more }; };
  const decide = (rows) => decideLine({ rows, slot: SLOT, networkId, entries: census, tip: 1008, beaconOf: () => 1000 });
  const gone = (d) => d.drop.map((x) => x.row.k).sort();
  // #3380: a posting this seat refuses takes no place, and is not dropped for that
  const refused = row(0, 980, { refused: true }), next = row(2, 985);
  assert.equal(decide([refused, next]).counts.primary.k, next.k);
  assert.deepEqual(gone(decide([refused, next])), []);
  // #5222: an emergency grid published at or after its beacon is not one of the three
  const own = row(0, 990), em = [990, 991, 992, 993].map((h) => row(1, h, { role: 'emergency', covers: false, undrawn: false }));
  assert.deepEqual(gone(decide([own, { ...em[0], late: true }, ...em.slice(1)])), []);
  // #7703 and #5222: while it is not known whether one can be drawn (its beacon not named included) no emergency grid is dropped; the
  // primaries do not wait for that
  const stranger = row(1, 980, { role: null, item: null, creator: 'f'.repeat(64) });
  assert.deepEqual(gone(decide([own, stranger, { ...em[0], undrawn: null }, ...em.slice(1)])), [stranger.k]);
  // #6705: every rank of the day's census counts, not only the first three
  assert.equal(ask([posting(3, 990)]).counts.txid, '3'.repeat(64));
});

test('6705: the emergency cap takes each node\'s first grid before anyone\'s second, only sound ones count, and an unknown one holds the drops', () => {
  let n = 0;
  const em = (rank, height, more = {}) => { n++; return { k: `e${n}`, item: 'rps-day', ...posting(rank, height, { role: 'emergency', covers: false, undrawn: false }), txid: String(n).padStart(64, '0'), ...more }; };
  const decide = (rows, more = {}) => decideLine({ rows, slot: SLOT, networkId, entries: census, tip: 1008, beaconOf: () => 1000, ...more });
  const gone = (d) => d.drop.map((x) => x.row.k).sort();
  // three of one node and an honest fourth: the honest one stays, the third of the one node goes
  const x1 = em(1, 990), x2 = em(1, 991), x3 = em(1, 992), honest = em(0, 993);
  assert.deepEqual(gone(decide([x1, x2, x3, honest])), [x3.k]);
  // what stands before it within the cap has to be deep
  const late = em(0, 1000);
  assert.deepEqual(gone(decide([x1, x2, x3, late], { tip: 1004 })), []);
  assert.deepEqual(gone(decide([x1, x2, x3, late], { tip: 1005 })), [x3.k]);
  // an unsound emergency takes no place and is not dropped for that
  assert.deepEqual(gone(decide([x1, x2, x3, honest], { soundOf: (r) => r !== x1 && r.k !== x1.k })), []);
  // not known: nothing of the emergencies is dropped, and it is named; the primaries do not wait for that
  const own = { k: 'own', item: 'rps-day', ...posting(0, 990), txid: 'a'.repeat(64) }, second = { k: 'second', item: 'rps-day', ...posting(2, 991), txid: 'b'.repeat(64) };
  const d = decide([own, second, x1, x2, x3, honest], { soundOf: (r) => (r.k === x2.k ? null : true) });
  assert.deepEqual(gone(d), [second.k]);
  assert.equal(d.unread.k, x2.k);
});

test('6705: a version listed on the census its grid names covers, on the anchor\'s alone it does not, and an unread one is not known', () => {
  const gameId = new Uint8Array(32).fill(4);
  const bare = [1, 2, 3, 4, 5, 6, 7].map((i) => entry(i, 200000)), hosting = bare.map((e) => ({ ...e, hostedGames: [gameId] }));
  const own = { kind: 'x', roundMs: 90000, entryMs: 45000, perDay: 500, stakesSat: [21] };
  const x = { ...gridOf(templateShapeOf(own)).contract, gameId };
  const ask = (entries, named, more = {}) => coverOf({ x: { ...x, ...more }, place: { role: 'primary', slot: SLOT, item: 'x-day' }, manifest: { duty: [own] },
    clock: { dayMs: DUTY_DAY_MS, committeeLeadMs: DUTY_DAY_COMMITTEE_LEAD_MS }, anchor: ANCHOR, entries, named, height: ANCHOR + 20 }).covers;   // `entries`: the anchor's, not asked any more
  assert.equal(ask(bare, hosting), true);
  assert.equal(ask(hosting, bare), false);
  assert.equal(ask(hosting, null), null);
  assert.equal(ask(hosting, null, { censusHeight: ANCHOR + 20 }), false, 'a height that never reads holds no day');
  assert.equal(ask(hosting, null, { seriesCount: 1 }), false, 'what covers nothing anyway does not wait');
});
