// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TESTNET4 UPGRADE DAY (kanban #5131). On 2026-12-16 the duty raised the fees of its upgrade grids; a pool block then mined the ORIGINALS
// (not the raises), after their beacons. The duty judged its own kept raise "never mined" and counted the mined original as another node's
// live posting at the newest version - no further upgrade grid could be posted. Here: the mined original is ours (it never blocks), the
// raise is judged by the block that mined its original, the upgrade grid's committee lead and its number of tries are the operator's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { dutyDrawOrder, dutyMarkerOutput, dayStartMs } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { createDayDuty } from '../src/duty-day.js';
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';

setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000, DAY = 20800, T0 = dayStartMs(DAY), NEXT = dayStartMs(DAY + 1);
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const OLD = 'c4'.repeat(32), NEW = 'c5'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32);
const ITEM = 'nextblock-day', EITEM = `${ITEM}-emergency`;
const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
let nonce = 0;
function txOf(outputs) {
  const raw = fromHex(serializeUnsigned([{ txid: (++nonce).toString(16).padStart(64, '0'), vout: 0 }], outputs.map(outBytes), null));
  return { raw, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) };
}
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };

// 13:00Z of the posting day: the next day's primary (older version) is held; `ups` dead upgrade grids of ours, each a fee raise whose ORIGINAL
// was mined at 11:00Z, past its beacon (committee 10:00Z)
function world({ nowMs = T0 + 13 * H, ups = 1, upgradeTries, upgradeCommitteeLeadMs, originalAtMs = T0 + 11 * H } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-5131-'));
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  const tip = firstHeight + blocks.length - 1;
  const put = (atMs, raw) => blocks.find((x) => x.t >= atMs).transactions.push(raw);
  // the day's primary at the older version, mined at 00:20Z
  const prim = txOf([dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(5))]);
  put(T0 + 20 * MIN, prim.raw);
  writeFileSync(join(dir, `${ITEM}-${DAY}.json`), JSON.stringify({ item: ITEM, slot: DAY, target: new Date(NEXT).toISOString(), txid: prim.txid, series: ['05'.repeat(32)],
    lines: ['line'], posted: [{ took: 1, of: 1 }], emergency: false, gameId: OLD, version: 2, committeeMs: NEXT - 12 * H, firstStartMs: NEXT }) + '\n');
  const raises = new Set(), originals = [];
  for (let n = 1; n <= ups; n++) {
    const orig = txOf([dutyMarkerOutput(DAY, EITEM), seriesPublicationOutput(new Uint8Array(32).fill(0x60 + n))]);
    put(originalAtMs, orig.raw); originals.push(orig.txid);
    const raise = (0x70 + n).toString(16).repeat(32);
    raises.add(raise);
    writeFileSync(join(dir, `${ITEM}-${DAY}-e${n}.json`), JSON.stringify({ item: ITEM, slot: DAY, target: new Date(NEXT).toISOString(), txid: raise, replaced: [orig.txid],
      bump: { state: 'DONE', atMs: T0 + 9 * H }, bumped: true, series: [(0x60 + n).toString(16).repeat(32)], lines: ['line'], posted: [{ took: 1, of: 1 }], emergency: true, upgrade: true,
      gameId: NEW, version: 3, committeeMs: T0 + 10 * H, firstStartMs: NEXT, announcedTxid: raise }) + '\n');
  }
  const did = { published: [], said: [] };
  const opts = {
    game: 'nextblock', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir,
    upgradeDay: [{ ok: true, name: 'nextblock', dayStartMs: NEXT }],
    ...(upgradeTries ? { upgradeTries } : {}), ...(upgradeCommitteeLeadMs ? { upgradeCommitteeLeadMs } : {}),
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    // the raises: conflicted by their mined originals (confirmations < 0), as the wallet said on 12-16
    walletRpc: async (m, p) => { if (m === 'gettransaction' && raises.has(p[0])) return { confirmations: -6 }; throw new Error('not the wallet\'s'); },
    gridBase: async () => ({ ok: true, fields: { gameId: fromHex(NEW) }, periodMs: 900000, version: 3, id: NEW, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }),
    openGrid: async (kind, o2) => {
      const sc = o2.extraOutputs[0].script;
      // only the posting day's slot counts here: the day before's (today, nothing held in this world) may get its own emergency grid
      if (new DataView(sc.buffer, sc.byteOffset).getUint32(6, false) !== DAY) return { ok: true, txid: 'f'.repeat(64), series: ['ce'.repeat(32)], lines: ['line'], rounds: 1 };
      did.published.push({ committeeTimeMs: Number(o2.committeeTimeMs), firstCloseMs: Number(o2.firstCloseMs), entryAfterStartMs: Number(o2.entryAfterStartMs) });
      return { ok: true, txid: (did.published.length + 1).toString(16).padStart(64, 'e'), series: ['cd'.repeat(32)], lines: ['line'], rounds: 1 };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[OLD, { id: OLD, name: 'nextblock', version: 2, dev: DEV }], [NEW, { id: NEW, name: 'nextblock', version: 3, dev: DEV }]]), devOf: { nextblock: DEV },
    seriesInfoOf: async (id) => (String(id).startsWith('05') ? { gameId: OLD } : { gameId: NEW }),
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs,
    say: (l) => did.said.push(l), creatorOf: async () => toHex(ORDER[0]),
  };
  return { opts, did, originals, nowMs };
}
const upgradeLines = (w) => w.did.said.filter((l) => /upgrade day|UPGRADE DAY/i.test(String(l.dutyDay || '')));

test('#5131 our own upgrade grid whose ORIGINAL was mined past its beacon (its raise conflicted) does not block the next upgrade grid', async () => {
  const w = world();
  const d = createDayDuty(w.opts);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 1, 'one new upgrade grid: ' + JSON.stringify(upgradeLines(w)));
  assert.ok(!upgradeLines(w).some((l) => /newest version is held|on its way/.test(String(l.why))), 'the mined original is not another node\'s posting');
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 1, 'posted once while it lives');
});

test('#5131 the raise is judged by the block that mined its original: dead past its beacon, not "never mined"', async () => {
  const w = world({ upgradeTries: 1 });
  const d = createDayDuty(w.opts);
  await d.look();
  const st = d.state ? d.state() : null;
  const said = w.did.said.filter((l) => l.dutyStatus && l.day === new Date(NEXT).toISOString().slice(0, 10));
  const p = said.flatMap((l) => l.postings || []).find((x) => x.txid && x.txid.startsWith('71'));
  assert.ok(p, 'the raise is in the status line: ' + JSON.stringify(said).slice(0, 400) + (st ? '' : ''));
  assert.equal(p.state, 'dead');
  assert.doesNotMatch(String(p.why), /never mined/, 'judged by its mined original');
});

test('#5131 an original mined BEFORE its beacon keeps our upgrade grid alive: no second grid', async () => {
  const w = world({ originalAtMs: T0 + 9 * H });
  const d = createDayDuty(w.opts);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 0, JSON.stringify(upgradeLines(w)));
});

test('#5131 ARENA_DUTY_UPGRADE_TRIES: two dead upgrade grids stop the default (2), four tries post a third', async () => {
  const a = world({ ups: 2 });
  const da = createDayDuty(a.opts);
  await da.look(); await da.look();
  assert.equal(a.did.published.length, 0);
  assert.ok(upgradeLines(a).some((l) => /2 upgrade grids were posted/.test(String(l.why))), JSON.stringify(upgradeLines(a)));
  const b = world({ ups: 2, upgradeTries: 4 });
  const db = createDayDuty(b.opts);
  await db.look(); await db.look();
  assert.equal(b.did.published.length, 1, JSON.stringify(upgradeLines(b)));
});

test('#5131 ARENA_DUTY_UPGRADE_LEAD_MS: the upgrade grid\'s committee time is the operator\'s lead past the tip\'s median, not the 2 h of an emergency grid', async () => {
  const short = world();
  const ds = createDayDuty(short.opts);
  await ds.look(); await ds.look();
  const long = world({ upgradeCommitteeLeadMs: 10 * H });
  const dl = createDayDuty(long.opts);
  await dl.look(); await dl.look();
  assert.equal(short.did.published.length, 1); assert.equal(long.did.published.length, 1);
  const s = short.did.published[0].committeeTimeMs, l = long.did.published[0].committeeTimeMs;
  assert.equal(l - s, 10 * H - guard.DUTY_EMERGENCY_COMMITTEE_LEAD_MS, 'the lead differs by exactly 10 h - 2 h');
  assert.ok(l > long.nowMs + 8 * H, 'committee hours ahead');
  assert.ok(long.did.published[0].firstCloseMs - long.did.published[0].entryAfterStartMs >= l + 45 * MIN, 'first round after the committee');
});

test('#5131 upgradeDayDue: tries is the operator\'s, the default stays 2', () => {
  const day = { startMs: NEXT, endMs: NEXT + 24 * H };
  const base = { nowMs: T0 + 13 * H, day, newestIds: new Set([NEW]), postings: [{ gameId: OLD, dead: false }], upgrades: 2 };
  assert.equal(guard.upgradeDayDue(base).due, false);
  assert.equal(guard.upgradeDayDue({ ...base, tries: 4 }).due, true);
  assert.equal(guard.upgradeDayDue({ ...base, upgrades: 4, tries: 4 }).due, false);
  assert.equal(guard.upgradeDayDue({ ...base, tries: 0 }).due, false, 'a bad value keeps the default');
});
