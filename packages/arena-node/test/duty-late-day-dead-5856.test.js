// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LATE DAY FOR A DAY WHOSE DAY ROUND DIED UNSEATED (kanban #5856, 2026-12-19: Orange Pill Run's day round 35e2cb51 passed its 00:00Z start with
// no seating certificate; ARENA_DUTY_LATE_DAY was refused 00:51:57Z 'the day has a playable day round (series 15c40885: protocol 40)' - dayPlayable
// judged the protocol only). (1) the operator's switch ARENA_DUTY_LATE_DAY_DEAD=[<game>:]<YYYY-MM-DD>, testnet4 only, as live since 01:19Z;
// (2) the real fix: a day round past its start, drawn here and unseated for the game or the settlement role, is no playable day round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyDrawOrder, dayStartMs, itemTag } from '../../arena-protocol/src/duty.js';
import { medianTimePast } from '../../arena-protocol/src/beacon.js';
import { dayEntryCloseMs } from '../../arena-protocol/src/day-round.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest.js';
import { START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';
import { createDayDuty } from '../src/duty-day.js';
import { dayPlayableAmong } from '../src/duty-poster.js';
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';

setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000, DAY = 20801, T0 = dayStartMs(DAY);   // DAY: 2026-12-14
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const GID = 'c4'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32);
const GAME = `t-orange-pill-run-${DEV.slice(0, 16)}`, ITEM = `${GAME}-day`, RUN = 10800;
const CLOCK = guard.dayClockOf(NETWORK_ID_TESTNET4, 86400000).clock;
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };

function world({ nowMs, lateDay = null, playable = { playable: false }, lateDayDead = null, dayPlayable = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-4911-'));
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  const tip = firstHeight + blocks.length - 1;
  const mtpMs = medianTimePast(blocks.map((b) => b.header), firstHeight, tip) * 1000;
  const did = { published: [] };
  const template = { ...guard.templateShapeOf({ kind: DUTY_KIND.DAY, runTicks: RUN }), stakesSat: [0n], skipped: [] };
  const opts = {
    game: GAME, name: 'orange-pill-run', template: true, item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir, clock: CLOCK, emergencyOn: false,
    ...(lateDay ? { lateDay, dayPlayable: dayPlayable || (async () => playable), ...(lateDayDead ? { lateDayDead } : {}) } : {}),
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    walletRpc: async () => ({ confirmations: 0 }),
    gridBase: async () => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 86400000, version: 3, id: GID, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`,
      donationSetId: new Uint8Array(32), template }),
    openGrid: async (kind, o2) => {
      const s = o2.extraOutputs[0].script;
      did.published.push({ marker: { kind: String.fromCharCode(s[5]), slot: new DataView(s.buffer, s.byteOffset).getUint32(6, false), tag: toHex(s.subarray(10, 14)) },
        committeeTimeMs: Number(o2.committeeTimeMs), firstCloseMs: Number(o2.firstCloseMs), entryAfterStartMs: Number(o2.entryAfterStartMs), windowMs: Number(o2.windowMs),
        slots: o2.slots, stakes: kind.tableFields.map((f) => f.stakeMsat) });
      return { ok: true, txid: (did.published.length + 1).toString(16).padStart(64, 'e'), series: [(did.published.length + 1).toString(16).padStart(64, 'c') + ''], lines: ['line'], rounds: 1 };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'orange-pill-run', version: 3, dev: DEV }]]), devOf: { [GAME]: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs, say: () => {},
    creatorOf: async () => toHex(ORDER[0]),
  };
  return { opts, did, dir, mtpMs };
}
const LATE_TAG = toHex(itemTag(`${ITEM}-late`));
const lates = (did) => did.published.filter((p) => p.marker.tag === LATE_TAG);


const LATE = guard.lateDaySetting('orange-pill-run:2026-12-14', NETWORK_ID_TESTNET4);
const NOW = T0 + 0 * H + 51 * MIN + 57000;   // 00:51:57Z, the live refusal
const tpl = (startMs, protocolVersion = 40) => ({ gameId: fromHex(GID), startTimeMs: BigInt(startMs), protocolVersion });
const among = (held, seating, nowMs = NOW) => dayPlayableAmong({ held, ids: new Set([GID]), dayStartMs: T0, nowMs, versionOf: () => ({ version: 3, most: 40 }),
  seatingOf: typeof seating === 'function' ? seating : () => seating });
const UNSEATED = { drawn: true, seated: { game: false, settlement: false } };

test('#5856 ARENA_DUTY_LATE_DAY_DEAD: [<game>:]<YYYY-MM-DD> on testnet4 only', () => {
  assert.deepEqual(guard.lateDayDeadSetting('2026-12-14', NETWORK_ID_TESTNET4), { ok: true, name: null, dayStartMs: T0 });
  assert.deepEqual(guard.lateDayDeadSetting('orange-pill-run:2026-12-14', NETWORK_ID_TESTNET4), { ok: true, name: 'orange-pill-run', dayStartMs: T0 });
  assert.equal(guard.lateDayDeadSetting('', NETWORK_ID_TESTNET4), null);
  assert.match(guard.lateDayDeadSetting('2026-12-14', NETWORK_ID_REGTEST).why, /testnet4's only/);
  assert.match(guard.lateDayDeadSetting('2026-12-14:03', NETWORK_ID_TESTNET4).why, /is not/);
  assert.match(guard.lateDayDeadSetting('orange-pill-run:2026-13-45', NETWORK_ID_TESTNET4).why, /no day/);
});

test('#5856 (1) the operator names the day\'s round dead: the late day is posted though dayPlayable still reads a playable round', async () => {
  const held = { playable: true, why: 'series 15c40885: protocol 40, version 3 speaks up to 40' };
  const w = world({ nowMs: NOW, lateDay: LATE, playable: held });
  await createDayDuty(w.opts).look();
  assert.equal(lates(w.did).length, 0, 'without the switch: refused, as live 00:51:57Z');
  const w2 = world({ nowMs: NOW, lateDay: LATE, playable: held, lateDayDead: [T0] });
  const d = createDayDuty(w2.opts);
  await d.look(); await d.look();
  assert.equal(lates(w2.did).length, 1, `posted once: ${JSON.stringify(d.state().error)}`);
  const w3 = world({ nowMs: NOW, lateDay: LATE, playable: held, lateDayDead: [T0 - 86400000] });
  await createDayDuty(w3.opts).look();
  assert.equal(lates(w3.did).length, 0, 'another day named dead');
});

test('#5856 (2) a day whose only day round passed its start unseated has no playable day round: the late day posts without the switch', async () => {
  const p = among([tpl(T0)], UNSEATED);
  assert.equal(p.playable, false, JSON.stringify(p));
  assert.match(p.why, /unseated \(no seating certificate for game and settlement\)/);
  assert.deepEqual(p.unplayable, [], 'not listed unplayable: a late posting of it still counts as the day\'s one late day');
  assert.equal(among([tpl(T0)], { drawn: true, seated: { game: true, settlement: false } }).playable, false, 'one role unseated');
  const w = world({ nowMs: NOW, lateDay: LATE, dayPlayable: async () => among([tpl(T0)], UNSEATED) });
  await createDayDuty(w.opts).look();
  assert.equal(lates(w.did).length, 1, 'the late day');
});

test('#5856 (2) a seated round, one not begun, one not drawn here or no seating read: still playable (no late day on a guess)', async () => {
  assert.equal(among([tpl(T0)], { drawn: true, seated: { game: true, settlement: true } }).playable, true, 'seated');
  assert.equal(among([tpl(T0 + 2 * H)], UNSEATED).playable, true, 'not begun: it may still be seated');
  assert.equal(among([tpl(T0)], { drawn: false }).playable, true, 'not drawn here');
  assert.equal(among([tpl(T0)], null).playable, true, 'no seating read');
  assert.equal(among([tpl(T0)], () => { throw new Error('x'); }).playable, true, 'a failing read');
  assert.equal(among([tpl(T0), tpl(T0 + 2 * H)], (t) => (Number(t.startTimeMs) === T0 ? UNSEATED : null)).playable, true, 'another day round still to come');
  const w = world({ nowMs: NOW, lateDay: LATE, dayPlayable: async () => among([tpl(T0)], { drawn: true, seated: { game: true, settlement: true } }) });
  await createDayDuty(w.opts).look();
  assert.equal(lates(w.did).length, 0, 'seated: no late day');
  // #4912 kept: a series above its client is listed unplayable, as before
  const hi = among([tpl(T0, 41)], null);
  assert.equal(hi.playable, false);
  assert.equal(hi.unplayable.length, 0, 'a bare template has no series id to list');
});

test('#5856 the duty poster reads the switch and passes the seat\'s seating to dayPlayable', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  assert.match(src, /guard\.lateDayDeadSetting\(raw, fromHex\(nid\)\)/);
  assert.match(src, /lateDayDead \? \{ lateDayDead \} : \{\}/);
  assert.match(src, /seat\.seatingOf\(seriesRound\(t, 0\)\)/);
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /seatingOf: \(contract\) => \{ const k = committeeOf\(roundIdOf\(contract\)\)/);
});
