// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ONE GRID OF A DAY THROUGH THE SEAT'S OWN PASS (kanban #6108): the day's grid is written by the real
// poster (createDayDuty with the real buildGrid) and read by a real seat from a chain view of mined, linked headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore, adoptIdentity } from '../src/store.js';
import { serve } from '../src/server.js';
import { buildGrid } from '../src/grid-build.js';
import { createDayDuty } from '../src/duty-day.js';
import { dayShape, DUTY_DAY_COMMITTEE_LEAD_MS } from '../src/duty-guard.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { parseSeriesLine } from '../src/series-line.js';
import { seriesId, seriesPublicationMessage } from '../../arena-protocol/src/series.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyMarkerOutput, backupMarkerOutput, dutyDrawOrder, familyDayItems, DUTY_DAY_MS } from '../../arena-protocol/src/duty.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { blockHashOf, meetsTarget } from '../../arena-protocol/src/chain.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
import { contractFor } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { DUTY_KIND, gameIdOf, manifestBodyId } from '../../arena-protocol/src/manifest.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
setTagNetwork('regtest');

const H = 3600000, MIN = 60000, FIRST = 1000;
const SLOT = Math.floor(Date.now() / DUTY_DAY_MS) + 1, T0 = SLOT * DUTY_DAY_MS, T1 = T0 + DUTY_DAY_MS;   // the day played is not begun
const SECRETS = Array.from({ length: 6 }, () => schnorr.utils.randomSecretKey()), STRANGER = schnorr.utils.randomSecretKey();
const ENTRIES = SECRETS.map((s, i) => ({ pubkey: schnorr.getPublicKey(s), txid: new Uint8Array(32).fill(i + 1), vout: 0, bondSats: 1000000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot: SLOT, entries: ENTRIES }).map((k) => toHex(k));
const secretAt = (rank) => (rank === null ? STRANGER : SECRETS.find((s) => toHex(schnorr.getPublicKey(s)) === ORDER[rank]));
const ITEM = 'nextblock-day';

// one block each 10 minutes from 12 h before the posting day: mined at regtest's target, each after the one before
const CHAIN = (() => {
  const headers = [];
  for (let t = T0 - 12 * H; t <= T0 + 16 * H; t += 10 * MIN) {
    const h = new Uint8Array(80), v = new DataView(h.buffer); v.setUint32(0, 0x20000000, true);
    if (headers.length) h.set(blockHashOf(headers[headers.length - 1]), 4);
    v.setUint32(68, t / 1000, true); v.setUint32(72, 0x207fffff, true);
    for (let n = 0; !meetsTarget(h); n++) v.setUint32(76, n, true);
    headers.push(h);
  }
  return headers;
})();
const heightAt = (t) => FIRST + Math.floor((t - (T0 - 12 * H)) / (10 * MIN));
const BEACON = beaconFromChain({ committeeTimeMs: BigInt(T1 - DUTY_DAY_COMMITTEE_LEAD_MS), censusConfirmations: 1 }, { headers: CHAIN, firstHeight: FIRST }).height;

let nonce = 0;
const txOf = (outs) => fromHex(serializeUnsigned([{ txid: String(++nonce).padStart(64, '0'), vout: 0 }], outs, null));
const outBytes = (o) => Buffer.concat([Buffer.alloc(8), Buffer.from([o.script.length]), Buffer.from(o.script)]);
const TEMPLATE = () => ({ ...contractFor(SECRETS.map((s) => schnorr.getPublicKey(s)), 3000n), startDeadlineTicks: undefined, networkId: NETWORK_ID_REGTEST, stakeMsat: 1000n, protocolVersion: 30 });

/** THE POSTER'S OWN GRID of the day: createDayDuty at 00:10Z of the posting day, its openGrid the real buildGrid. */
async function posterGrid(rank = 0) {
  const built = [], secretKey = secretAt(rank), nowMs = T0 + 10 * MIN, tip = heightAt(nowMs), said = [];
  const blocks = CHAIN.slice(0, tip - FIRST + 1).map((header) => ({ header, transactions: [] }));
  const base = TEMPLATE();
  const d = createDayDuty({ game: 'nextblock', item: ITEM, networkId: NETWORK_ID_REGTEST, local: new Set([ORDER[rank]]), dir: mkdtempSync(join(tmpdir(), 'duty-6108-')),
    chain: { view: async () => ({ blocks, firstHeight: FIRST }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => { if (m === 'getrawmempool') return []; if (m === 'getblockhash') return `hash-${p[0]}`; if (m === 'getblockcount') return tip; throw new Error(`no ${m}`); },
    walletRpc: async () => ({ confirmations: 0 }),
    gridBase: async () => ({ ok: true, fields: {}, periodMs: 90000, version: 1, id: toHex(base.gameId), censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: base.donationSetId }),
    openGrid: async (kind, o) => {
      const g = buildGrid({ contract: base, kind: { ...kind, mustDraw: false, creatorSecret: secretKey }, ...o, censusRootFor: () => new Uint8Array(32).fill(9), censusEntries: () => ENTRIES });
      built.push(g);
      return { ok: true, txid: 'e'.repeat(64), series: g.ids.map((i) => toHex(i)), lines: g.lines, rounds: g.rounds };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [toHex(base.federationId || new Uint8Array(32).fill(3))], seatCatalog: async () => new Map(),
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs, say: (l) => said.push(l), creatorOf: async () => ORDER[rank] });
  await d.look();
  // it may write an emergency grid after it in the same look (no seat of this test draws the day): the first is the day's own
  const wrote = built.map((g) => toHex(g.outs[g.outs.length - 1]));
  assert.equal(wrote[0], toHex(outBytes(dutyMarkerOutput(SLOT, ITEM))), `the poster's first grid is the day's primary: ${JSON.stringify(d.state().error)} ${JSON.stringify(said).slice(0, 600)}`);
  return built[0];
}

/** A grid like the poster's by another hand: `rank` of its creator (null: no node of the census), `mark` its marker output or null, `fields` over the contract. */
function gridBy(rank, { mark = dutyMarkerOutput(SLOT, ITEM), leadMs = DUTY_DAY_COMMITTEE_LEAD_MS, slots = 960, fields = {}, contract = {} } = {}) {
  const s = dayShape('nextblock');
  return buildGrid({ contract: { ...TEMPLATE(), censusHeight: heightAt(T0) - 6, ...contract }, kind: { fields, creatorSecret: secretAt(rank) }, tables: 1, slots, windowMs: BigInt(s.periodMs), entryAfterStartMs: BigInt(s.entryAfterStartMs),
    firstCloseMs: BigInt(T1 + s.entryAfterStartMs), committeeTimeMs: BigInt(T1 - leadMs), censusRootFor: () => new Uint8Array(32).fill(9), extraOutputs: mark ? [mark] : [] });
}

/**
 * THE SEAT: takes every grid ({ grid, height }), reads its chain up to `tip`, and names the grids that are not the day's.
 * -> { dropped: the indexes of those `grids`, said, to(tip): the chain goes on, seat }
 */
async function seat(t, grids, { tip, entries = ENTRIES, ballot, rosterSays = {}, plugins = HOSTED, proofs = false }) {
  const node = schnorr.utils.randomSecretKey(), db = openStore(':memory:'); adoptIdentity(db, node);
  const said = [], log = console.log; let top = tip, view = null;
  const remake = () => { view = { firstHeight: FIRST, blocks: CHAIN.slice(0, top - FIRST + 1).map((header, i) => ({ header, transactions: grids.filter((g) => g.height === FIRST + i).map((g) => (g.tx ||= txOf(g.grid.outs))) })) }; };
  remake();
  console.log = (...a) => { said.push(a.join(' ')); };
  process.env.ARENA_DUP_EVERY_MS = '50'; delete process.env.ARENA_DUP_DROP;
  let d;
  t.after(async () => { console.log = log; delete process.env.ARENA_DUP_EVERY_MS; if (d) await d.close(); });
  d = await serve(db, { plugins, port: 0, funded: () => true, chain: 'bitcoin-regtest', chainFor: () => view, gridSeriesFile: join(mkdtempSync(join(tmpdir(), 'grid-6108-')), 'grid'),
    ballot: ballot || { censusEntriesAt: async () => entries } });
  Object.assign(d.roster, { publishedBelowBeacon: () => ({ ok: true }), censusFor: () => ({ ok: true, entries: ENTRIES }) }, rosterSays);
  for (const g of grids) for (const line of g.grid.lines) {
    if (proofs) {
      // the creator's proof over (series id, publication txid), as a seat keeps it (a version-40 series counts no other publication)
      const sid = seriesId(parseSeriesLine(line)), txid = parseTransaction((g.tx ||= txOf(g.grid.outs))).txid;
      d.round.putSeriesPublicationSig(sid, toHex(txid), schnorr.sign(seriesPublicationMessage(sid, txid), g.secretKey));
    }
    const took = await fetch(`http://127.0.0.1:${d.port}/series`, { method: 'POST', body: line });
    assert.equal(took.status, 200, await took.text());
  }
  const dropped = () => grids.map((g, i) => i).filter((i) => grids[i].grid.lines.some((l) => said.some((s) => s.includes(`would drop ${toHex(seriesId(parseSeriesLine(l))).slice(0, 16)}:`))));
  // every posting looked at, and the pass run on: one series each 50 ms
  const settle = async () => { await new Promise((r) => setTimeout(r, 400 + 150 * grids.length)); return dropped(); };
  return { settle, said, to: (h) => { top = h; remake(); }, d };
}

test('6108 case 1: of the poster\'s own grid of tomorrow and a stranger\'s two earlier unmarked ones the seat keeps the poster\'s alone, once it is fixed', async (t) => {
  const own = await posterGrid(0);
  const s = await seat(t, [{ grid: gridBy(null, { mark: null }), height: heightAt(T0) + 1 }, { grid: gridBy(null, { mark: null, slots: 959 }), height: heightAt(T0) + 2 },
    { grid: own, height: heightAt(T0) + 3 }], { tip: BEACON + 5 });
  assert.deepEqual(await s.settle(), [0, 1], s.said.filter((l) => /series/.test(l)).slice(-6).join('\n'));
});

// the two orders of the old rules (kanban #6705), decided by the one order of a day's grid (ruling 23237): one grid stays
const at = (i, grid) => ({ grid, height: heightAt(T0) + 1 + i });
const tail = (s) => s.said.filter((l) => /series/.test(l)).slice(-8).join('\n');

test('6108 ruling 23237 (was #6705, which dropped only the third): an unmarked stranger\'s grid before the rank 0 marked one goes as the one after it does', async (t) => {
  const s = await seat(t, [at(0, gridBy(null, { mark: null })), at(1, gridBy(0)), at(2, gridBy(null, { mark: null, slots: 959 }))], { tip: BEACON + 5 });
  assert.deepEqual(await s.settle(), [0, 2], tail(s));
});

test('6108 ruling 23237 (was #6705, which kept the earlier marked one beside rank 0): of marked grids of rank 5, 0 and 3 and an unmarked one only rank 0 stays', async (t) => {
  const s = await seat(t, [at(0, gridBy(5)), at(1, gridBy(0)), at(2, gridBy(3)), at(3, gridBy(null, { mark: null }))], { tip: BEACON + 5 });
  assert.deepEqual(await s.settle(), [0, 2, 3], tail(s));
});

// Next Block with a duty template of two shapes: its game family has day items of its own, each with an emergency one
const SHAPE = { kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, lateJoinMs: 45000, players: 0, stakesSat: [0n], perDay: 960 };
const FAMILY_DEV = ed25519.utils.randomSecretKey();
const FAMILY_UNSIGNED = { ...NEXTBLOCK.manifest, gameDevPubkey: ed25519.getPublicKey(FAMILY_DEV), requiredProtocolVersion: 40, duty: [SHAPE, SHAPE] };
const FAMILY_MANIFEST = { ...FAMILY_UNSIGNED, signature: ed25519.sign(manifestBodyId(FAMILY_UNSIGNED), FAMILY_DEV) };
const FAMILY_ID = gameIdOf(FAMILY_MANIFEST);
const FAMILY = [{ ...NEXTBLOCK, manifest: FAMILY_MANIFEST, gameId: FAMILY_ID, cores: new Map([...NEXTBLOCK.cores].map(([h, c]) => [h, { ...c }])) }];
// every role of these grids can be drawn
const DRAWN = { seedFor: () => ({ ok: true }), committeeFor: () => ({ ok: true, drawn: Array(99).fill(null) }) };

test('7969 a family item\'s emergency marker is known as an emergency: three such grids of a day are kept, the fourth goes', async (t) => {
  const item = familyDayItems({ name: 'nextblock', devHex: toHex(FAMILY_MANIFEST.gameDevPubkey), shapes: 2 })[1];
  const mark = dutyMarkerOutput(SLOT, `${item}-emergency`);
  const s = await seat(t, [0, 1, 2, 3].map((rank) => ({ grid: gridBy(rank, { mark, contract: { gameId: FAMILY_ID, protocolVersion: 40 } }), height: heightAt(T0) + 1 + rank, secretKey: secretAt(rank) })), { tip: BEACON + 5, plugins: FAMILY, rosterSays: DRAWN, proofs: true });
  assert.deepEqual(await s.settle(), [3], s.said.filter((l) => !/taken at POST/.test(l)).slice(-8).join('\n'));
});

// D, the block the day is fixed at: the sixth from the beacon block B, B counted
const FIXED = BEACON + 5;

test('6108 case 3: one block before the decision block nothing is dropped, at it exactly one grid of the day is left', async (t) => {
  const s = await seat(t, [at(0, gridBy(null, { mark: null })), at(1, gridBy(3)), at(2, gridBy(0))], { tip: FIXED - 1 });
  assert.deepEqual(await s.settle(), [], tail(s));
  s.to(FIXED);
  assert.deepEqual(await s.settle(), [0, 1], tail(s));
});

test('6108 case 4: the rank 0 grid confirmed at the beacon block is none of the day, the rank 1 grid below it stays', async (t) => {
  const s = await seat(t, [{ grid: gridBy(0), height: BEACON }, at(0, gridBy(1))], { tip: FIXED });
  assert.deepEqual(await s.settle(), [0], tail(s));
});

test('6108 case 5: of a rank 3 grid posted early and a rank 0 grid posted later, still below the beacon block, rank 0 stays', async (t) => {
  const s = await seat(t, [at(0, gridBy(3)), { grid: gridBy(0), height: BEACON - 1 }], { tip: FIXED });
  assert.deepEqual(await s.settle(), [0], tail(s));
});

test('6108 case 6: a free round of the day posted twice leaves one, and the paid grid of that day is a line of its own', async (t) => {
  const free = { contract: { stakeMsat: 0n } };
  const s = await seat(t, [at(0, gridBy(0, free)), at(1, gridBy(0, { ...free, slots: 959 })), at(2, gridBy(0, { slots: 958 }))], { tip: FIXED });
  assert.deepEqual(await s.settle(), [1], tail(s));
});

// two versions of one family: the same name and developer key, two manifests and so two game ids
const VERSIONS = [40, 41].map((requiredProtocolVersion) => {
  const unsigned = { ...NEXTBLOCK.manifest, gameDevPubkey: ed25519.getPublicKey(FAMILY_DEV), requiredProtocolVersion };
  const manifest = { ...unsigned, signature: ed25519.sign(manifestBodyId(unsigned), FAMILY_DEV) };
  return { ...NEXTBLOCK, manifest, gameId: gameIdOf(manifest), cores: new Map([...NEXTBLOCK.cores].map(([h, c]) => [h, { ...c }])) };
});

test('6108 case 7: two versions of one game family on one line are one group, one grid is left', async (t) => {
  assert.notEqual(toHex(VERSIONS[0].gameId), toHex(VERSIONS[1].gameId));
  const s = await seat(t, VERSIONS.map((v, rank) => ({ ...at(rank, gridBy(rank, { contract: { gameId: v.gameId, protocolVersion: v.manifest.requiredProtocolVersion } })), secretKey: secretAt(rank) })),
    { tip: FIXED, plugins: VERSIONS, rosterSays: DRAWN, proofs: true });
  assert.deepEqual(await s.settle(), [1], tail(s));
});

test('6705: a version listed on the census the grid names, not yet on the anchor\'s, has its rank 0 grid for the day', async (t) => {
  const named = heightAt(T0) - 6, hosting = [...ENTRIES, { ...ENTRIES[0], pubkey: schnorr.getPublicKey(STRANGER), txid: new Uint8Array(32).fill(50) }].map((e) => ({ ...e, hostedGames: [FAMILY_ID] }));
  const item = familyDayItems({ name: 'nextblock', devHex: toHex(FAMILY_MANIFEST.gameDevPubkey), shapes: 2 })[0];
  const free = { gameId: FAMILY_ID, protocolVersion: 40, stakeMsat: 0n };
  const s = await seat(t, [{ ...at(0, gridBy(0, { mark: dutyMarkerOutput(SLOT, item), contract: free })), secretKey: secretAt(0) },
    { ...at(1, gridBy(null, { mark: null, contract: free })), secretKey: STRANGER }],
    { tip: FIXED, plugins: FAMILY, rosterSays: DRAWN, proofs: true, ballot: { censusEntriesAt: async (net, h) => (h === named ? hosting : ENTRIES) } });
  assert.deepEqual(await s.settle(), [1], tail(s));
});

test('6705: a day decided from 3 h 10 before its start on drops nothing, and says so once', async (t) => {
  const s = await seat(t, [at(0, gridBy(null, { mark: null })), at(1, gridBy(0))], { tip: FIXED - 1 });
  assert.deepEqual(await s.settle(), [], tail(s));
  const real = Date.now, shift = T1 - 3 * H - real();
  t.mock.method(Date, 'now', () => real() + shift);
  s.to(FIXED);
  assert.deepEqual(await s.settle(), [], tail(s));
  assert.equal(s.said.filter((l) => l.includes('decided too late, nothing dropped')).length, 1, tail(s));
});
