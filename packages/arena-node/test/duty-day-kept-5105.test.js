// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5105: a dead day primary posted again (#4900 Q2) is moved aside to <item>-<slot>-dead<n>.json and the new posting written in its place.
// The move came after the new transaction was published and before its file was written, so a crash between them left no file of the live
// posting: after the restart the day read as not posted and the node posted it a third time. The new record is on the disk first (.next), and a
// restart finishes the move. Here the fs write that follows the first one after the publication throws, as a crash there would stop it.
// Run with --experimental-test-module-mocks (npm test passes it).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const crash = { armed: false, writes: 0, at: 0 };
const step = (name, f) => { if (process.env.T5105) console.log("fs", name, String(f).split("/").pop(), crash.armed, crash.writes); if (!crash.armed) return; crash.writes += 1; if (crash.writes === crash.at) { crash.armed = false; throw new Error(`crashed at ${name}`); } };
mock.module('node:fs', { namedExports: { ...Object.fromEntries(Object.entries(fs).filter(([k]) => k !== 'constants' && k !== 'default')),
  writeFileSync: (...a) => { step('write'); return fs.writeFileSync(...a); },
  renameSync: (...a) => { step('rename'); return fs.renameSync(...a); } } });
const { mkdtempSync, writeFileSync, readdirSync, readFileSync } = fs;
const { toHex, fromHex } = await import('../../arena-protocol/src/hash.js');
const { NETWORK_ID_TESTNET4 } = await import('../../arena-protocol/src/genesis-ids.js');
const { parseTransaction } = await import('../../arena-protocol/src/tx.js');
const { seriesPublicationOutput } = await import('../../arena-protocol/src/series.js');
const { dutyDrawOrder, dutyMarkerOutput, dayStartMs } = await import('../../arena-protocol/src/duty.js');
const { serializeUnsigned } = await import('../src/fund-at-rate.js');
const { createDayDuty } = await import('../src/duty-day.js');
const guard = await import('../src/duty-guard.js');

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
      crash.armed = crash.at > 0; did.published.push({ marker: { kind: String.fromCharCode(s[5]), slot: new DataView(s.buffer, s.byteOffset).getUint32(6, false), tag: toHex(s.subarray(10, 14)) },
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


const txidOf = (f) => JSON.parse(readFileSync(f, 'utf8')).txid;

for (const at of [2, 3]) test(`#5105 a crash at the ${at === 2 ? 'second' : 'third'} file write after the re-post: after a restart the live posting is the day's primary, the dead one kept aside, nothing posted again`, async () => {
  const w = deadPrimary(T0 + 9 * H);
  crash.at = at; crash.writes = 0;
  const d = createDayDuty(w.opts);
  await d.look();   // judged dead
  await d.look().catch(() => {});   // posted again - and the seat stops at the crash
  assert.equal(w.did.published.length, 1, 'the re-post was published');
  crash.at = 0;
  const live = (2).toString(16).padStart(64, 'e');
  // the restart: a new duty on the same folder
  const again = createDayDuty(w.opts);
  await again.look(); await again.look();
  const files = readdirSync(w.dir).sort();
  assert.ok(files.includes(`${ITEM}-${DAY}.json`) && txidOf(join(w.dir, `${ITEM}-${DAY}.json`)) === live, `the live posting is the day's primary: ${files.join(', ')}`);
  assert.ok(files.includes(`${ITEM}-${DAY}-dead1.json`) && txidOf(join(w.dir, `${ITEM}-${DAY}-dead1.json`)) === w.pub.txid, 'the dead primary kept aside');
  assert.equal(w.did.published.length, 1, 'the day is not posted a third time');
});

test('#5105 no crash: one re-post, the dead primary kept aside, no file left over', async () => {
  const w = deadPrimary(T0 + 9 * H);
  crash.at = 0;
  const d = createDayDuty(w.opts);
  await d.look(); await d.look(); await d.look();
  assert.equal(w.did.published.length, 1);
  assert.deepEqual(readdirSync(w.dir).filter((f) => f.startsWith(`${ITEM}-`)).sort(), [`${ITEM}-${DAY}-dead1.json`, `${ITEM}-${DAY}.json`]);
});
