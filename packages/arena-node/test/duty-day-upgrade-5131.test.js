// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TESTNET4 UPGRADE DAY (kanban #5131, owner 2026-12-15 ~21:10Z: "Es soll ab morgen spielbar sein, fixe das jetzt"): the 12-16 RPS and Up/Down
// days were posted at 00:06Z at v17 / v29; v18 / v30 reached every seat at 21:04Z. The duty posts an emergency grid only for a day that is dead or
// not drawable, and an old version's healthy day is neither. With ARENA_DUTY_UPGRADE_DAY=<game>:<YYYY-MM-DD> the app's primary duty posts ONE
// emergency grid of that day at the newest version the census draws, when every posting held for the day is of an older version - testnet4 only,
// at the emergency grid's own times (emergencyPlan), not again once it is held.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyDrawOrder, dayStartMs, itemTag } from '../../arena-protocol/src/duty.js';
import { medianTimePast } from '../../arena-protocol/src/beacon.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { createDayDuty } from '../src/duty-day.js';
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';

setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000, SLOT = 20802, T0 = dayStartMs(SLOT), T1 = T0 + 24 * H;   // SLOT: the duty day 2026-12-15, its target 2026-12-16
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: SLOT, entries: ENTRIES });
const OLD = 'f7'.repeat(32), NEW = '94'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32), ITEM = 'rps-day';
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
// one plain transaction (1 in, 1 out): the day's primary publication, in a block at 02:00Z
const RAW = fromHex(`0200000001${'11'.repeat(32)}00000000` + `00ffffffff01e803000000000000015100000000`);
// three more like it: the day's emergency grids of that version
const MORE = [2, 3, 4].map((n) => { const raw = RAW.slice(); raw[5] = 0x11 * n; return { raw, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) }; });
const PRIMARY_TXID = toHex(Uint8Array.from(parseTransaction(RAW).txid).reverse());

function world({ nowMs, upgradeDay = null, newestDrawn = NEW, keptVersion = 17, keptGameId = OLD, emergencies = 0, emergencyIds = OLD }) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-5131-'));
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: t === T0 + 2 * H ? [RAW, ...MORE.slice(0, emergencies).map((m) => m.raw)] : [], t });
  const tip = firstHeight + blocks.length - 1;
  const mtpMs = medianTimePast(blocks.map((b) => b.header), firstHeight, tip) * 1000;
  // THE DAY'S PRIMARY, POSTED AT 00:06Z AT THE OLD VERSION: in a block below its beacon, deep - drawable by the chain
  writeFileSync(join(dir, `${ITEM}-${SLOT}.json`), JSON.stringify({ item: ITEM, slot: SLOT, target: new Date(T1).toISOString(), txid: PRIMARY_TXID, series: ['aa'.repeat(32)],
    lines: ['line'], posted: [{ took: 1, of: 1 }], postedAtMs: T0 + 3 * H, emergency: false, committeeMs: T0 + 12 * H, firstStartMs: T1, censusHeight: firstHeight + 100,
    censusHash: `hash-${firstHeight + 100}`, gameId: keptGameId, version: keptVersion, publishedAtMs: T0 + 6 * MIN, announcedTxid: PRIMARY_TXID }) + '\n');
  for (const [i, m] of MORE.slice(0, emergencies).entries()) writeFileSync(join(dir, `${ITEM}-${SLOT}-e${i + 1}.json`), JSON.stringify({ item: `${ITEM}-emergency`, slot: SLOT, target: new Date(T1).toISOString(), txid: m.txid,
    series: [`b${i}`.repeat(32)], lines: ['line'], posted: [{ took: 1, of: 1 }], postedAtMs: T0 + 3 * H, emergency: true, committeeMs: T0 + 12 * H, firstStartMs: T1, censusHeight: firstHeight + 100,
    censusHash: `hash-${firstHeight + 100}`, gameId: emergencyIds, version: 17, publishedAtMs: T0 + 6 * MIN, announcedTxid: m.txid }) + '\n');
  const did = { published: [] };
  const opts = {
    game: 'rps', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir,
    ...(upgradeDay ? { upgradeDay } : {}),
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    walletRpc: async (m) => { if (m === 'gettransaction') return { confirmations: 20 }; throw new Error(`no ${m}`); },
    gridBase: async () => ({ ok: true, fields: { gameId: fromHex(newestDrawn) }, periodMs: 60000, version: newestDrawn === NEW ? 18 : 17, id: newestDrawn, censusHeight: tip - 6,
      censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }),
    openGrid: async (kind, o2) => {
      const s = o2.extraOutputs[0].script;
      did.published.push({ marker: { kind: String.fromCharCode(s[5]), slot: new DataView(s.buffer, s.byteOffset).getUint32(6, false), tag: toHex(s.subarray(10, 14)) },
        committeeTimeMs: Number(o2.committeeTimeMs), firstCloseMs: Number(o2.firstCloseMs), entryAfterStartMs: Number(o2.entryAfterStartMs), windowMs: Number(o2.windowMs), slots: o2.slots,
        gameId: toHex(kind.fields.gameId) });
      const n = did.published.length + 1;
      return { ok: true, txid: n.toString(16).padStart(64, 'e'), series: [n.toString(16).padStart(64, 'c')], lines: ['line'], rounds: o2.slots };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[OLD, { id: OLD, name: 'rock-paper-scissors', version: 17, dev: DEV }], [NEW, { id: NEW, name: 'rock-paper-scissors', version: 18, dev: DEV }]]),
    devOf: { rps: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs, say: () => {},
    creatorOf: async () => toHex(ORDER[0]),
  };
  return { opts, did, dir, mtpMs };
}
const EMERGENCY_TAG = toHex(itemTag(`${ITEM}-emergency`));
const NOW = T0 + 21 * H + 30 * MIN;   // 2026-12-15 21:30Z

test('#5131 ARENA_DUTY_UPGRADE_DAY: <game>:<YYYY-MM-DD> on testnet4 only; named by the duty key or the app\'s name', () => {
  const s = guard.upgradeDaySetting('rps:2026-12-16', NETWORK_ID_TESTNET4);
  assert.deepEqual(s, { ok: true, name: 'rps', dayStartMs: T1 });
  assert.equal(guard.upgradeDaySetting('', NETWORK_ID_TESTNET4), null);
  assert.match(guard.upgradeDaySetting('rps:2026-12-16', NETWORK_ID_REGTEST).why, /testnet4's only/);
  assert.match(guard.upgradeDaySetting('rps:2026-12-16', new Uint8Array(32).fill(0x77)).why, /testnet4's only/);
  assert.match(guard.upgradeDaySetting('rps:2026-12-16:05', NETWORK_ID_TESTNET4).why, /is not/);
  assert.equal(guard.upgradeDayNames(s, 'rps', 'rock-paper-scissors'), true);
  assert.equal(guard.upgradeDayNames(guard.upgradeDaySetting('rock-paper-scissors:2026-12-16', NETWORK_ID_TESTNET4), 'rps', 'rock-paper-scissors'), true);
  assert.equal(guard.upgradeDayNames(guard.upgradeDaySetting('btc-updown-15m:2026-12-16', NETWORK_ID_TESTNET4), 'updown', 'btc-updown-15m'), true);
  assert.equal(guard.upgradeDayNames(s, 'updown', 'btc-updown-15m'), false);
});

test('#5131 without the setting a healthy day of the old version gets no emergency grid (the day the owner found)', async () => {
  const w = world({ nowMs: NOW });
  const d = createDayDuty(w.opts);
  await d.look();
  assert.equal(w.did.published.length, 0, JSON.stringify(d.state().days));
});

test('#5131 the named day gets ONE emergency grid at the newest version, at the emergency grid\'s times, kept as an upgrade', async () => {
  const w = world({ nowMs: NOW, upgradeDay: [guard.upgradeDaySetting('rps:2026-12-16', NETWORK_ID_TESTNET4)] });
  const d = createDayDuty(w.opts);
  await d.look();
  assert.equal(w.did.published.length, 1, `one grid: ${JSON.stringify(d.state().error)} ${JSON.stringify(d.state().days)}`);
  const p = w.did.published[0];
  assert.deepEqual(p.marker, { kind: 'D', slot: SLOT, tag: EMERGENCY_TAG }, 'the day\'s emergency marker: the seats keep the primary beside it (dup-ask.js dayPostingsKept)');
  assert.equal(p.gameId, NEW);
  const plan = guard.emergencyPlan({ nowMs: NOW, mtpMs: w.mtpMs, day: { startMs: T1, endMs: T1 + 24 * H }, shape: guard.dayShape('rps', 900000) });
  assert.equal(plan.ok, true, plan.why);
  assert.equal(p.committeeTimeMs, plan.committeeMs, 'committee: the tip\'s median + 2 h, as every emergency grid');
  assert.equal(p.firstCloseMs - p.entryAfterStartMs, plan.firstStartMs);
  const files = readdirSync(w.dir).filter((f) => new RegExp(`^${ITEM}-${SLOT}-e\\d+\\.json$`).test(f));
  assert.equal(files.length, 1, readdirSync(w.dir).join(','));
  const k = JSON.parse(readFileSync(join(w.dir, files[0]), 'utf8'));
  assert.deepEqual([k.emergency, k.upgrade, k.version, k.gameId], [true, true, 18, NEW]);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 1, 'posted once');
  // and a duty started again on the same files posts none either
  await createDayDuty(w.opts).look();
  assert.equal(w.did.published.length, 1, 'not again after a restart');
});

test('#5131 nothing posted when the newest version the census draws is the held one, when the day is held at the newest, or on another day', async () => {
  const named = [guard.upgradeDaySetting('rps:2026-12-16', NETWORK_ID_TESTNET4)];
  const w = world({ nowMs: NOW, upgradeDay: named, newestDrawn: OLD });
  await createDayDuty(w.opts).look();
  assert.equal(w.did.published.length, 0, 'the census draws only the old version: no grid of it again');
  const w2 = world({ nowMs: NOW, upgradeDay: named, keptVersion: 18, keptGameId: NEW });
  await createDayDuty(w2.opts).look();
  assert.equal(w2.did.published.length, 0, 'the day is held at the newest version');
  const w3 = world({ nowMs: NOW, upgradeDay: [guard.upgradeDaySetting('rps:2026-12-17', NETWORK_ID_TESTNET4)] });
  await createDayDuty(w3.opts).look();
  assert.equal(w3.did.published.length, 0, 'another day named');
});

test('#7581 a day named after three emergency grids of the old version are out, all alive, gets its grid at the newest version, once; not named, none', async () => {
  const named = [guard.upgradeDaySetting('rps:2026-12-16', NETWORK_ID_TESTNET4)];
  const w = world({ nowMs: NOW, upgradeDay: named, emergencies: 3 }), d = createDayDuty(w.opts);
  await d.look();
  assert.deepEqual(w.did.published.map((p) => p.gameId), [NEW], JSON.stringify(d.state().days));
  await d.look(); await createDayDuty(w.opts).look();
  assert.equal(w.did.published.length, 1);
  const plain = world({ nowMs: NOW, emergencies: 3 });
  await createDayDuty(plain.opts).look();
  assert.equal(plain.did.published.length, 0);
});

test('#5131 upgradeDayDue: due only while every live posting of the day is older than the newest, none of its own upgrades live, within its own tries', () => {
  const day = { startMs: T1, endMs: T1 + 24 * H };
  const newest = new Set([NEW]);
  const base = { nowMs: NOW, day, newestIds: newest, postings: [{ gameId: OLD, dead: false }], emergencies: 0, inFlight: false, upgrades: 0 };
  assert.equal(guard.upgradeDayDue(base).due, true);
  assert.equal(guard.upgradeDayDue({ ...base, postings: [] }).due, false, 'nothing held: the day\'s own duty and emergency grid post it');
  assert.equal(guard.upgradeDayDue({ ...base, postings: [{ gameId: OLD, dead: true }] }).due, false, 'only dead postings: the ordinary emergency grid');
  assert.equal(guard.upgradeDayDue({ ...base, postings: [{ gameId: OLD, dead: false }, { gameId: NEW, dead: false }] }).due, false);
  assert.equal(guard.upgradeDayDue({ ...base, newestDrawn: true }).due, false);
  assert.equal(guard.upgradeDayDue({ ...base, inFlight: true }).due, false);
  assert.equal(guard.upgradeDayDue({ ...base, upgrades: 2 }).due, false, 'at most two tries a day');
  assert.equal(guard.upgradeDayDue({ ...base, nowMs: day.endMs }).due, false);
  assert.equal(guard.upgradeDayDue({ ...base, newestIds: new Set() }).due, false, 'the newest not known');
});
