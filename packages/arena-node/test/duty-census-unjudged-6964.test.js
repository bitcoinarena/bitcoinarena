// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6964: measured 2026-12-23 04:01Z, the hosting root that governed a census was not judged yet, the built-in version stood in and a day went
// out at protocol 27 with 42 in force - no seat takes it. A node that cannot judge the census posts nothing, asks again on the next pass, and GET /duty
// names it (the watcher's alert) once it has lasted, or at once when the day has begun. The same for a node that does not know the version in force
// (ruled 2026-12-23): it posts nothing however long that lasts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { dutyDrawOrder, dayStartMs } from '../../arena-protocol/src/duty.js';
import { createDayDuty, createGridBase } from '../src/duty-day.js';
import * as poster from '../src/duty-poster.js';
import { playableProblems } from '../tools/health-watcher-playable.mjs';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');

const H = 3600000, MIN = 60000, SLOT = 20802, T0 = dayStartMs(SLOT), T1 = T0 + 24 * H;
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: SLOT, entries: ENTRIES });
const DEV = 'ab'.repeat(32), GID = '94'.repeat(32), FED = '33'.repeat(32);
const WHY = 'no census at 167816: the hosting root d6c5e5f13994e7cc of day 20809 that governs this census is not judged here yet';
const notJudged = () => Object.assign(new Error(WHY), { unjudged: true });
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };

test('#6964 the protocol: a census not judged at 42 stops the grid - nothing lower is asked or written', async () => {
  const asked = [];
  const drawableAt = async (v) => { asked.push(v); if (v >= 41) throw notJudged(); return { ok: true }; };
  await assert.rejects(poster.gridProtocolOf({ templateVersion: 33, required: 2, floor: 33, inForce: 42, drawableAt, capitalAt: async () => ({ ok: true }) }), /not judged here yet/);
  assert.deepEqual(asked, [42], 'no version below the one in force is tried');
  // the capital read the same way
  await assert.rejects(poster.gridProtocolOf({ templateVersion: 42, required: 2, floor: null, inForce: 42, drawableAt: async () => ({ ok: true }), capitalAt: async () => { throw notJudged(); } }), /not judged here yet/);
  // a census that was read and draws no committee is a verdict, as before
  const got = await poster.gridProtocolOf({ templateVersion: 42, required: 42, floor: null, drawableAt: async () => ({ ok: false, why: '0 game nodes' }), capitalAt: async () => ({ ok: true }) });
  assert.equal(got.version, 42);
  assert.match(got.why, /0 game nodes/);
});

test('#6964 the grid base: a census not judged is no base - the built-in version does not stand in', async () => {
  const hdr = header(1793000000, 7);
  const censusHash = toHex(Uint8Array.from(blockHashOf(hdr)).reverse());
  const seats = ['http://s1', 'http://s2', 'http://s3'];
  const gb = createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : censusHash),
    censusEntriesAt: async () => { throw notJudged(); }, contractAt: () => ({ networkId: NETWORK_ID_TESTNET4 }),
    catalogSeats: async () => seats, chainSeats: async () => seats, localCount: 1, devOf: { nextblock: DEV }, donationSetAt: () => new Uint8Array(32),
    decode: () => null, idOf: () => null, blockHashOf,
    fetchFn: async (url) => (url.endsWith('/games') ? { ok: true, json: async () => ({ games: [] }) } : { ok: true, arrayBuffer: async () => hdr.buffer.slice(0) }) });
  const base = await gb.gridBase('nextblock', SLOT);
  assert.equal(base.ok, false, `no base: ${JSON.stringify(base.why || base.version)}`);
  assert.equal(base.unjudged, true);
  assert.match(base.why, /not judged here yet/);
});

// kanban #7703, seen live 2026-12-24 and 12-27: a backup grid of Rock Paper Scissors went out at protocol 27 with 42 in force, its record naming no version.
// No seat had answered GET /games (or the deeper census drew no version), and an empty built-in version stood in: no game id, so no node hosts it at
// any protocol, and gridProtocolOf ends at its lowest.
test('#7703 the grid base: no version known is no base on a node, which has no pin and no built-in version', async () => {
  const hdr = header(1793000000, 7);
  const censusHash = toHex(Uint8Array.from(blockHashOf(hdr)).reverse());
  const seats = ['http://s1', 'http://s2', 'http://s3'];
  const baseWith = (games, more = {}) => createGridBase({ chainCall: async (m) => (m === 'getblockcount' ? 2000 : censusHash),
    censusEntriesAt: async () => ENTRIES, contractAt: () => ({ networkId: NETWORK_ID_TESTNET4 }),
    catalogSeats: async () => seats, chainSeats: async () => seats, localCount: 1, devOf: { rps: DEV }, donationSetAt: () => new Uint8Array(32),
    decode: () => null, idOf: () => null, blockHashOf, ...more,
    fetchFn: async (url) => (url.endsWith('/games') ? (games ? { ok: true, json: async () => ({ games }) } : { ok: false, status: 503 }) : { ok: true, arrayBuffer: async () => hdr.buffer.slice(0) }) }).gridBase('rps', SLOT);
  for (const [what, games] of [['no seat answers', null], ['no version is drawn', []]]) {
    const base = await baseWith(games);
    assert.equal(base.ok, false, `${what}: ${JSON.stringify({ version: base.version, id: base.id, fallback: base.fallback })}`);
    assert.match(base.why, /no newest version known/);
  }
  // the runner names its own, as before
  const own = await baseWith(null, { builtinFor: () => ({ gameId: fromHex(GID), fields: { gameId: fromHex(GID) } }) });
  assert.equal(own.ok, true, own.why);
  assert.equal(own.id, GID);
});

/**
 * A duty of one app on testnet4, no posting of any day yet (a primary of rank 0 unless said): `t.judged` whether the census can be judged, `t.grid` what
 * openGrid answers instead of a posting (null: it posts), `t.base` a refusal of the grid base that is no matter of judging, `t.nowMs` the clock.
 */
function world({ emergencyOn, role = 'primary', local = ORDER[0], startMs = T0 + 10 * MIN }) {
  const t = { nowMs: startMs, judged: false, grid: null, base: null };
  const firstHeight = 1000, blocks = [];
  for (let at = T0 - 40 * H, i = 0; at <= T0 + 6 * H; at += 10 * MIN, i++) blocks.push({ header: header(Math.floor(at / 1000), i), transactions: [], at });
  const view = () => blocks.filter((b) => b.at <= t.nowMs);
  const tip = () => firstHeight + view().length - 1;
  const did = { published: [], said: [] };
  const duty = createDayDuty({
    game: 'rps', item: 'rps-day', networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(local)]), dir: mkdtempSync(join(tmpdir(), 'duty-6964-')), emergencyOn, role,
    postedPrimary: async () => false,
    chain: { view: async () => ({ blocks: view(), firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip();
      throw new Error(`no ${m}`);
    },
    walletRpc: async (m) => { throw new Error(`no ${m}`); },
    gridBase: async () => (t.base ? t.base : t.judged ? { ok: true, fields: { gameId: fromHex(GID) }, periodMs: 60000, version: 18, id: GID, censusHeight: tip() - 6, censusHash: `hash-${tip() - 6}`,
      donationSetId: new Uint8Array(32) } : { ok: false, unjudged: true, why: WHY }),
    openGrid: async (kind, o) => { if (t.grid) return t.grid; did.published.push({ slots: o.slots }); return { ok: true, txid: 'e'.repeat(64), series: ['c'.repeat(64)], lines: ['line'], rounds: o.slots }; },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'rock-paper-scissors', version: 18, dev: DEV }]]), devOf: { rps: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => t.nowMs, say: (l) => did.said.push(l),
    creatorOf: async () => toHex(ORDER[0]),
  });
  const records = () => (duty.state().unjudged || []).map((r) => ({ ...r, game: 'rps' }));
  return { t, did, duty, records };
}
const alerts = (notPosted, nowMs) => { const problems = []; playableProblems({ duty: [{ node: 'aa', notPosted }], lists: [] }, { problems, streak: () => 1, nowMs }); return problems.filter((p) => p.key.startsWith('not-posted:')); };

test('#6964 the duty: not judged posts nothing, asks again each pass, is named after 30 min, and posts once judged', async () => {
  const w = world({ emergencyOn: false });
  await w.duty.look();
  assert.equal(w.did.published.length, 0);
  assert.equal(w.records().length, 1, 'the day that waits is kept');
  assert.equal(w.records()[0].targetMs, T1);
  assert.deepEqual(poster.unjudgedSaid(w.records(), w.t.nowMs), [], 'a few minutes are no alert');
  const since = w.records()[0].sinceMs;
  for (let i = 0; i < 4; i++) { w.t.nowMs += 8 * MIN; await w.duty.look(); }
  assert.equal(w.did.published.length, 0);
  assert.equal(w.records()[0].sinceMs, since, 'one spell, asked at every pass');
  const said = poster.unjudgedSaid(w.records(), w.t.nowMs);
  assert.equal(said.length, 1);
  assert.match(said[0].why, /no grid of 2026-12-16 since 00:10Z, .*not judged here yet/);
  const [p] = alerts(said.map((x) => ({ ...x, atMs: String(x.atMs) })), w.t.nowMs);
  assert.equal(p && p.alert, true, 'the watcher alerts it');
  w.t.judged = true; w.t.nowMs += MIN;
  await w.duty.look();
  assert.equal(w.did.published.length, 1, 'posted on the first pass that can judge');
  assert.deepEqual(w.records(), []);
});

test('#6964 the day has begun and the census is still not judged: named at once, the emergency grid waits and takes no turn', async () => {
  const w = world({ emergencyOn: true });
  await w.duty.look();
  const today = w.records().filter((r) => r.targetMs === T0);
  assert.equal(today.length, 1);
  assert.equal(poster.unjudgedSaid(today, w.t.nowMs).length, 1, 'no 30 minutes for a day that runs');
  assert.ok(w.did.said.some((l) => l.dutyDay === 'EMERGENCY WAITS FOR THE CENSUS'));
  assert.ok(!w.did.said.some((l) => l.dutyDay === 'EMERGENCY NOT POSTED'));
  w.t.judged = true; w.t.nowMs += MIN;
  await w.duty.look();
  assert.ok(w.did.published.length >= 1);
});

test('#6964 the version in force not known: nothing posted however long, one record, said after 30 minutes', async () => {
  const w = world({ emergencyOn: false });
  w.t.judged = true;
  w.t.grid = { ok: false, unjudged: true, why: 'the version in force at census height 1010 is not known here yet' };
  await w.duty.look();
  const since = w.records()[0] && w.records()[0].sinceMs;
  assert.ok(since, 'the day that waits is kept');
  for (let i = 0; i < 3; i++) { w.t.nowMs += 90 * MIN; await w.duty.look(); }
  assert.equal(w.did.published.length, 0, 'no release after 20 minutes');
  assert.equal(w.records()[0].sinceMs, since);
  assert.equal(poster.unjudgedSaid(w.records(), w.t.nowMs).length, 1);
});

test('#6964 a turn that comes late and another failure in between keep the spell: the 30 minutes are reached', async () => {
  const w = world({ emergencyOn: false });
  await w.duty.look();
  const since = w.records()[0].sinceMs;
  w.t.nowMs += 21 * MIN; w.t.base = { ok: false, why: 'no seat answered GET /games' };   // 7 nodes of 3 minutes a turn, and a failure that is another one
  await w.duty.look();
  w.t.nowMs += 21 * MIN; w.t.base = null;
  await w.duty.look();
  assert.equal(w.records()[0].sinceMs, since);
  assert.equal(poster.unjudgedSaid(w.records(), w.t.nowMs).length, 1);
  // and over: a day that has ended is no alert
  assert.deepEqual(poster.unjudgedSaid(w.records(), T1 + 24 * H), []);
});

test('#6964 a backup that cannot judge is no alert: whether the day has a grid is the primary\'s record', async () => {
  const w = world({ emergencyOn: false, role: 'backup', local: ORDER[1], startMs: T0 + 2 * H + 10 * MIN });
  await w.duty.look();
  assert.ok(w.did.said.some((l) => l.dutyDay === 'NOT PUBLISHED'), 'it tried and could not');
  assert.deepEqual(w.records(), []);
});

// THE REAL openGrid (duty-poster.js), up to the node's wallet: a grid that would be sent reaches it, a grid held back does not. The seat answers the version
// in force from a round's view, unread on the first ask for a new census height or committee time, and never for the day's fields alone (no round id)
const listed = (versions) => Array.from({ length: 10 }, (_, i) => ({ pubkey: new Uint8Array(32).fill(0x10 + i), txid: new Uint8Array(32).fill(0x40 + i), vout: 0,
  bondSats: 10_000_000n, roles: ['game', 'verify', 'settlement'], hostedGames: [fromHex(GID)], advert: { protocolVersions: versions } }));
const ALL = [27, 33, 40, 41, 42], UP_TO_40 = [27, 33, 40];
// no committee is drawn at 41 or 42 (a verdict of a census that was read): the grid is written at 40
const ONLY_40 = (v) => (v >= 41 ? [] : listed(ALL));
/** `draws(v)` the entries a committee of version `v` is drawn from; `census.entries` what the census read for the version in force holds. */
function grid({ written, census, draws = () => listed(ALL), forceReadMs }) {
  const did = { wallet: 0, read: 0, asked: new Set(), logs: [] };
  const p = poster.createDutyPoster({
    call: async (m) => { if (m === 'getblockcount') return 2000; throw new Error(`no ${m}`); },
    walletCall: () => async () => { did.wallet++; throw new Error('reached the wallet'); },
    networkIdHex: () => toHex(NETWORK_ID_TESTNET4), censusEntriesAt: async () => [], chainBlocks: async () => ({ blocks: [] }),
    dutyCensus: async (c) => {
      // the version in force is read at 27 with no bond floor; the other reads (the committee, the capital) are of the grid's own
      if (c.protocolVersion === 27 && c.bondMinSats === 0n) { did.read++; return census.answer ? census.answer() : { ok: true, entries: census.entries, root: new Uint8Array(32).fill(1) }; }
      return { ok: true, entries: c.protocolVersion === 27 ? listed(ALL) : draws(c.protocolVersion), root: new Uint8Array(32).fill(1) };
    },
    dir: mkdtempSync(join(tmpdir(), 'duty-6964-grid-')), nodeSecret: new Uint8Array(32).fill(7), log: (l) => did.logs.push(l), fetchFn: async () => ({ ok: false, status: 404 }),
    env: { ARENA_DUTY_POST: 'off' }, ...(forceReadMs ? { forceReadMs } : {}),
  });
  p.attach({ port: 1, host: '127.0.0.1', endpoint: null, heldTemplates: () => [], nameFunded: () => {}, donationSetAt: () => new Uint8Array(32), nodeKey: new Uint8Array(32).fill(2),
    clientReads: () => ({ ok: true, most: null }),
    versionInForceAt: (c, height) => {
      const key = `${height}:${c.committeeTimeMs}`;
      if (c.committeeTimeMs === undefined || !did.asked.has(key)) { did.asked.add(key); return { unknown: true, why: 'no chain view for that round' }; }
      return 42;
    } });
  const open = p.openGridOn('rps', { ...poster.DUTY_TEMPLATE, ...poster.RPS_TICKS, protocolVersion: written, networkId: NETWORK_ID_TESTNET4, gameId: fromHex(GID), publicationRelays: [] });
  const post = async ({ height = 1994, committeeMs = 1_800_000_000_000 } = {}) => {
    try {
      return await open({ creatorSecret: new Uint8Array(32).fill(3), fields: { gameId: fromHex(GID), censusHeight: height, donationSetId: new Uint8Array(32) },
        tableFields: [{ federationId: fromHex(FED), donationSetId: new Uint8Array(32), stakeMsat: 100000n }], base: { requiredProtocol: 40 } },
      { feeRate: 2, committeeTimeMs: BigInt(committeeMs), extraOutputs: [], waitBeacon: false, slots: 3, windowMs: 60000n, entryAfterStartMs: 80000n, firstCloseMs: BigInt(committeeMs + 3 * H) });
    } catch (e) { if (/reached the wallet/.test(e.message)) return { sent: true }; throw e; }
  };
  return { post, did, stop: () => p.stop() };
}

test('#6964 openGrid: an on-demand table at the newest protocol is posted - each with a committee time of its own', async () => {
  const g = grid({ written: 42, census: { entries: listed(ALL) } });
  for (const committeeMs of [1_800_000_000_000, 1_800_000_060_000]) assert.deepEqual(await g.post({ committeeMs }), { sent: true });
  assert.equal(g.did.read, 0, 'a grid that cannot be too old asks nothing');
  g.stop();
});

test('#6964 openGrid: a day grid at the newest protocol is posted on the first pass', async () => {
  const g = grid({ written: 42, census: { answer: () => ({ ok: false, pending: true, why: 'not read' }) } });
  assert.deepEqual(await g.post(), { sent: true });
  g.stop();
});

test('#6964 openGrid: a grid at 40 with 42 in force and a census that cannot be read is not posted', async () => {
  const g = grid({ written: 40, draws: ONLY_40, census: { answer: () => ({ ok: false, pending: true, why: 'the hosting root is not judged here yet' }) } });
  const got = await g.post().catch((e) => ({ ok: false, unjudged: e.unjudged, why: e.message }));
  assert.equal(got.sent, undefined);
  assert.equal(got.unjudged, true, got.why);
  assert.equal(g.did.wallet, 0);
  g.stop();
});

test('#6964 openGrid: with a new block before every pass a grid below the newest is still posted once the census can be read', async () => {
  const census = { entries: listed(UP_TO_40) };
  const g = grid({ written: 40, draws: ONLY_40, census });
  for (const height of [1994, 1995, 1996]) assert.deepEqual(await g.post({ height }), { sent: true }, `height ${height}: the seat's view is new, the census says 40 is in force`);
  assert.equal(g.did.read, 3);
  // and the other way: the same census with 42 in force - the grid is raised to it and never sent at 40 (here nothing draws 42, so nothing is sent)
  census.entries = listed(ALL);
  const no = await g.post({ height: 1997 }).catch((e) => ({ ok: false, why: e.message }));
  assert.equal(no.sent, undefined, 'no grid below the version in force reaches the wallet');
  assert.ok(g.did.logs.some((l) => l.includes('RAISED TO THE VERSION IN FORCE') && l.includes('"to":42')), 'the version the census names is the one written');
  g.stop();
});

test('#6964 openGrid: a census read that does not end holds the grid back, and the pass goes on', async () => {
  const g = grid({ written: 40, draws: ONLY_40, census: { answer: () => new Promise(() => {}) }, forceReadMs: 50 });
  const got = await g.post();
  assert.equal(got.unjudged, true, got.why);
  assert.equal(g.did.wallet, 0);
  g.stop();
});
