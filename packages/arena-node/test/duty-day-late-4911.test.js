// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TESTNET4 LATE DAY, POSTED ONCE BY THE DAY'S DUTY (kanban #4911, owner decision 2026-12-14 ~10:55Z: "Mach es dass es heute läuft"): with
// ARENA_DUTY_LATE_DAY=<game>:<YYYY-MM-DD>[:<HH>] a day family's primary duty posts one day round for what is left of that UTC day - its start a
// whole hour (lateDayPlan), its end the day's midnight, its entry close the day's rule - under the day's emergency marker, once. Testnet4 only.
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

function world({ nowMs, lateDay = null, playable = { playable: false } }) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-4911-'));
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  const tip = firstHeight + blocks.length - 1;
  const mtpMs = medianTimePast(blocks.map((b) => b.header), firstHeight, tip) * 1000;
  const did = { published: [] };
  const template = { ...guard.templateShapeOf({ kind: DUTY_KIND.DAY, runTicks: RUN }), stakesSat: [0n], skipped: [] };
  const opts = {
    game: GAME, name: 'orange-pill-run', template: true, item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir, clock: CLOCK, emergencyOn: false,
    ...(lateDay ? { lateDay, dayPlayable: async () => playable } : {}),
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

test('#4911 lateDayPlan: committee 45 min past the tip\'s median, the start the next whole hour leaving the seed wait and an hour from now, the end midnight', () => {
  const nowMs = T0 + 10 * H + 52 * MIN, mtpMs = nowMs - 60 * MIN;
  const p = guard.lateDayPlan({ nowMs, mtpMs, dayStartMs: T0 });
  assert.equal(p.ok, true, p.why);
  assert.equal(p.committeeMs, mtpMs + 45 * MIN + 500);
  assert.equal(p.firstStartMs, T0 + 13 * H, 'max(now + 60 min, committee + 90 min) = 12:07:00.5 -> 13:00');
  assert.equal(p.firstStartMs % H, 0);
  assert.ok(p.firstStartMs - p.committeeMs >= 45 * MIN, 'the grid\'s 45 min of lead');
  assert.deepEqual([p.endMs, p.dayMs, p.slots], [T0 + 24 * H, 11 * H, 1]);
  // the operator's hour: taken when the grid's lead holds, refused by name when it does not
  assert.equal(guard.lateDayPlan({ nowMs, mtpMs, dayStartMs: T0, hour: 12 }).firstStartMs, T0 + 12 * H);
  assert.match(guard.lateDayPlan({ nowMs, mtpMs, dayStartMs: T0, hour: 11 }).why, /45 min/);
  assert.match(guard.lateDayPlan({ nowMs: T0 - H, mtpMs, dayStartMs: T0 }).why, /has not begun/);
  assert.match(guard.lateDayPlan({ nowMs: T0 + 22 * H + 30 * MIN, mtpMs: T0 + 21 * H + 30 * MIN, dayStartMs: T0 }).why, /no whole hour is left/);
});

test('#4911 ARENA_DUTY_LATE_DAY: <game>:<YYYY-MM-DD>[:<HH>] on testnet4 only; named by the game\'s name or the duty key', () => {
  const s = guard.lateDaySetting('orange-pill-run:2026-12-14', NETWORK_ID_TESTNET4);
  assert.deepEqual(s, { ok: true, name: 'orange-pill-run', dayStartMs: T0, hour: null });
  assert.equal(guard.lateDaySetting('orange-pill-run:2026-12-14:15', NETWORK_ID_TESTNET4).hour, 15);
  assert.equal(guard.lateDaySetting('', NETWORK_ID_TESTNET4), null);
  assert.match(guard.lateDaySetting('orange-pill-run:2026-12-14', NETWORK_ID_REGTEST).why, /testnet4's only/);
  assert.match(guard.lateDaySetting('orange-pill-run:2026-12-14', new Uint8Array(32).fill(0x77)).why, /testnet4's only/);
  assert.match(guard.lateDaySetting('orange-pill-run 2026-12-14', NETWORK_ID_TESTNET4).why, /is not/);
  assert.equal(guard.lateDayNames(s, GAME, { name: 'orange-pill-run' }), true);
  assert.equal(guard.lateDayNames(s, GAME, { name: 'Orange Pill Run' }), true);
  assert.equal(guard.lateDayNames(s, 'nextblock', { name: 'nextblock' }), false);
});

test('#4911 the day duty posts the named late day once: one free round from the next whole hour to midnight, the day\'s entry close, marked LATE', async () => {
  const nowMs = T0 + 10 * H + 52 * MIN;
  const w = world({ nowMs, lateDay: guard.lateDaySetting('orange-pill-run:2026-12-14', NETWORK_ID_TESTNET4) });
  const d = createDayDuty(w.opts);
  await d.look();
  const l = lates(w.did);
  assert.equal(l.length, 1, `one late day: ${JSON.stringify(w.did.published.map((p) => p.marker))} ${JSON.stringify(d.state().error)}`);
  const plan = guard.lateDayPlan({ nowMs, mtpMs: w.mtpMs, dayStartMs: T0 });
  const p = l[0], startMs = p.firstCloseMs - p.entryAfterStartMs;
  assert.deepEqual(p.marker, { kind: 'D', slot: DAY - 1, tag: LATE_TAG }, 'marked LATE: the day\'s (slot of the day before) <item>-late marker, not its primary\'s nor an emergency grid\'s');
  assert.equal(startMs, plan.firstStartMs);
  assert.equal(startMs % H, 0, 'on a whole hour');
  assert.ok(startMs >= nowMs + H);
  assert.equal(p.committeeTimeMs, plan.committeeMs);
  assert.ok(startMs - p.committeeTimeMs >= 45 * MIN, 'the grid\'s lead');
  assert.equal(p.windowMs, T0 + 24 * H - startMs, 'its round runs to midnight');
  assert.equal(p.slots, 1);
  assert.deepEqual(p.stakes, [0n], 'free');
  assert.equal(BigInt(p.firstCloseMs), dayEntryCloseMs(BigInt(startMs), { dayMs: BigInt(T0 + 24 * H - startMs), runTicks: RUN, deadlineTicks: START_DEADLINE_TICKS }),
    'entry close = round_end - (run_ticks x tick_ms + 2 x start_deadline)');
  const files = readdirSync(w.dir).filter((f) => f.startsWith(`${ITEM}-${DAY - 1}-e`));
  assert.equal(files.length, 1, readdirSync(w.dir).join(','));
  const k = JSON.parse(readFileSync(join(w.dir, files[0]), 'utf8'));
  assert.deepEqual([k.late, k.emergency, k.firstStartMs, k.target], [true, true, startMs, new Date(T0).toISOString()]);
  await d.look(); await d.look();
  assert.equal(lates(w.did).length, 1, 'posted once');
});

test('#4911 no late day without the setting, nor on another day than the one named', async () => {
  const w = world({ nowMs: T0 + 10 * H + 52 * MIN });
  await createDayDuty(w.opts).look();
  assert.equal(lates(w.did).length, 0, 'not named');
  const w2 = world({ nowMs: T0 + 10 * H + 52 * MIN, lateDay: guard.lateDaySetting('orange-pill-run:2026-12-13', NETWORK_ID_TESTNET4) });
  await createDayDuty(w2.opts).look();
  assert.equal(lates(w2.did).length, 0, 'yesterday named');
});

test('#4911 (spec 14849 point 2) no late day while the day has a playable day round, nor while that is not known', async () => {
  const lateDay = guard.lateDaySetting('orange-pill-run:2026-12-14', NETWORK_ID_TESTNET4);
  const w = world({ nowMs: T0 + 10 * H + 52 * MIN, lateDay, playable: { playable: true, why: 'series 0123: protocol 40, version 2 speaks up to 40' } });
  await createDayDuty(w.opts).look();
  assert.equal(lates(w.did).length, 0, 'a playable round');
  const w2 = world({ nowMs: T0 + 10 * H + 52 * MIN, lateDay, playable: { why: 'no seat answered GET /games' } });
  await createDayDuty(w2.opts).look();
  assert.equal(lates(w2.did).length, 0, 'not known');
});

// kanban #4912 (measured 2026-12-14 17:12Z: the late round 04a7a92e was written at 41 - raised to the version in force past Orange Pill Run v3's
// pinned client, which speaks up to 40 - and the hosted client refused it): no raise past the game; a late posting above the client is no late day
test('#4912 the raise to the version in force stops at the most the game version speaks', async () => {
  const { raiseToInForce } = await import('../src/duty-poster.js');
  assert.deepEqual(raiseToInForce({ written: 40, inForce: 41, most: 40, required: 40 }), { version: 40, held: true }, 'Orange Pill Run v3: 40');
  assert.deepEqual(raiseToInForce({ written: 40, inForce: 41, most: null, required: 40 }), { version: 41, held: false }, 'no most named: as before');
  assert.deepEqual(raiseToInForce({ written: 40, inForce: 41, most: 41, required: 40 }), { version: 41, held: false });
  assert.deepEqual(raiseToInForce({ written: 33, inForce: 41, most: 40, required: 40 }), { version: 40, held: true }, 'raised to its most');
  assert.deepEqual(raiseToInForce({ written: 41, inForce: 41, most: 40, required: 40 }), { version: 41, held: false }, 'nothing raised');
});

test('#4912 a kept late posting whose series are all held above the game\'s client is no late day: a replacement is posted, once', async () => {
  const nowMs = T0 + 17 * H + 20 * MIN;
  const days = ['orange-pill-run:2026-12-13', 'orange-pill-run:2026-12-14'].map((x) => guard.lateDaySetting(x, NETWORK_ID_TESTNET4));
  const w = world({ nowMs, lateDay: days });
  // the first late posting (04a7a92e's): kept, its series held at 41
  const first = world({ nowMs: T0 + 10 * H + 52 * MIN, lateDay: days[1] });
  first.opts.dir = w.opts.dir;
  await createDayDuty(first.opts).look();
  assert.equal(lates(first.did).length, 1);
  const kept = JSON.parse(readFileSync(join(w.opts.dir, readdirSync(w.opts.dir).find((f) => f.startsWith(`${ITEM}-${DAY - 1}-e`))), 'utf8'));
  // the seats hold it, above the client: not playable, and not the game's late day
  let playable = { playable: false, unplayable: [...kept.series] };
  w.opts.dayPlayable = async () => playable;
  const d = createDayDuty(w.opts);
  await d.look();
  assert.equal(lates(w.did).length, 1, 'a replacement');
  // until the replacement is held its posting counts; once held and playable, the day is played
  await d.look();
  playable = { playable: true, why: 'series of the replacement at 40', unplayable: [...kept.series] };
  await d.look();
  assert.equal(lates(w.did).length, 1, 'once');
  assert.equal(readdirSync(w.opts.dir).filter((f) => f.startsWith(`${ITEM}-${DAY - 1}-e`)).length, 2);
});

test('#4912 a kept late posting not known to be above the client still counts: no second late day', async () => {
  const days = guard.lateDaySetting('orange-pill-run:2026-12-14', NETWORK_ID_TESTNET4);
  const w = world({ nowMs: T0 + 10 * H + 52 * MIN, lateDay: days });
  const d = createDayDuty(w.opts);
  await d.look();
  await d.look();
  assert.equal(lates(w.did).length, 1);
});
