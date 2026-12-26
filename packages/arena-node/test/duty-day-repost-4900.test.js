// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DEAD DAY PRIMARY IS POSTED AGAIN (kanban #4900 Q2, RULED 2026-12-14; #4898: the 12-15 Orange Pill Run primary d8c04f4b died when its census block
// 166357 left the chain, its confirmed marker still counted as the day posted, and a day round has no emergency grid - ruling 12090 - so the day would
// have had no round). On a day round's clock the duty order posts the day's primary again while the committee time is an hour ahead; not later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { dutyDrawOrder, dutyMarkerOutput, dayStartMs, itemTag } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { createDayDuty } from '../src/duty-day.js';
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000, DAY = 20800, T0 = dayStartMs(DAY);
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const GID = 'c4'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32);
const CLOCK = guard.dayClockOf(NETWORK_ID_TESTNET4, 86400000).clock;
const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
let nonce = 0;
function txOf(outputs) {
  const raw = fromHex(serializeUnsigned([{ txid: (++nonce).toString(16).padStart(64, '0'), vout: 0 }], outputs.map(outBytes), null));
  return { raw, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) };
}
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
const ITEM = 'nextblock-day';

function world({ nowMs, dir, inBlocks, blockHash }) {
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  for (const { atMs, raw } of inBlocks) blocks.find((x) => x.t >= atMs).transactions.push(raw);
  const tip = firstHeight + blocks.length - 1;
  const did = { published: [] };
  const opts = {
    game: 'nextblock', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir, clock: CLOCK, emergencyOn: false,
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return blockHash[p[0]] || `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    walletRpc: async () => { throw new Error('not the wallet\'s'); },
    gridBase: async () => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 86400000, version: 2, id: GID, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }),
    openGrid: async (kind, o2) => {
      const s = o2.extraOutputs[0].script;
      did.published.push({ marker: { kind: String.fromCharCode(s[5]), slot: new DataView(s.buffer, s.byteOffset).getUint32(6, false), tag: toHex(s.subarray(10, 14)) },
        committeeTimeMs: Number(o2.committeeTimeMs), firstCloseMs: Number(o2.firstCloseMs), entryAfterStartMs: Number(o2.entryAfterStartMs) });
      return { ok: true, txid: (did.published.length + 1).toString(16).padStart(64, 'e'), series: ['cd'.repeat(32)], lines: ['line'], rounds: 1 };
    },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 2, dev: DEV }]]), devOf: { nextblock: DEV },
    fetchFn: async () => ({ ok: true, json: async () => ({ rounds: [] }) }), canPay: async () => ({ ok: true }), now: () => nowMs, say: () => {},
    creatorOf: async () => toHex(ORDER[0]),
  };
  return { opts, did };
}
// the day's primary, posted at 00:20Z: in a block, its census block since left by the chain
function deadPrimary(nowMs) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-4900-'));
  const pub = txOf([dutyMarkerOutput(DAY, ITEM), seriesPublicationOutput(new Uint8Array(32).fill(5))]);
  const w = world({ nowMs, dir, inBlocks: [{ atMs: T0 + 20 * MIN, raw: pub.raw }], blockHash: { 1100: 'the-branch-the-chain-follows' } });
  writeFileSync(join(dir, `${ITEM}-${DAY}.json`), JSON.stringify({ item: ITEM, slot: DAY, target: new Date(dayStartMs(DAY + 1)).toISOString(), txid: pub.txid, series: ['ab'.repeat(32)],
    lines: ['line'], posted: null, emergency: false, gameId: GID, version: 2, censusHeight: 1100, censusHash: 'the-branch-we-left', committeeMs: dayStartMs(DAY + 1) - 12 * H,
    firstStartMs: dayStartMs(DAY + 1) }) + '\n');
  return { ...w, dir, pub };
}

test('#4900 Q2 a day primary whose census block left the chain does not count as posted: the duty node posts the day primary again, a new census, from the day start', async () => {
  const w = deadPrimary(T0 + 9 * H);
  const d = createDayDuty(w.opts);
  await d.look();   // judged dead
  await d.look();   // posted again
  assert.equal(w.did.published.length, 1, 'one re-post');
  const p = w.did.published[0];
  assert.deepEqual(p.marker, { kind: 'D', slot: DAY, tag: toHex(itemTag(ITEM)) }, 'the day\'s own marker, not an emergency grid\'s');
  assert.equal(p.committeeTimeMs, dayStartMs(DAY + 1) - CLOCK.committeeLeadMs);
  assert.equal(p.firstCloseMs - p.entryAfterStartMs, dayStartMs(DAY + 1), 'the round starts at the day start');
  const files = readdirSync(w.dir).sort();
  assert.ok(files.includes(`${ITEM}-${DAY}-dead1.json`), 'the dead primary kept aside: ' + files.join(','));
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 1, 'posted once');
});

test('#4900 Q2 no re-post within an hour of the committee time (ruling 12090: at the day start or not at all), and no emergency grid on a day clock', async () => {
  const w = deadPrimary(T0 + 11 * H + 5 * MIN);
  const d = createDayDuty(w.opts);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 0);
});

test('#4900 Q2 a primary whose census block the chain still holds is not posted again', async () => {
  const w = deadPrimary(T0 + 9 * H);
  w.opts.chainCall = ((orig) => async (m, p) => (m === 'getblockhash' && p[0] === 1100 ? 'the-branch-we-left' : orig(m, p)))(w.opts.chainCall);
  const d = createDayDuty(w.opts);
  await d.look(); await d.look();
  assert.equal(w.did.published.length, 0);
});
