// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NEWEST VERSION IS NOT LISTED BY THE GRID'S OWN CENSUS (kanban #6066; live 2026-12-21, devnet scenario a): the duty posts the newest version that
// census does list, whose rounds a page takes stakes on - and only when there is none the newest one, so that no day is without rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dutyDrawOrder, dayStartMs, itemTag } from '../../arena-protocol/src/duty.js';
import { medianTimePast } from '../../arena-protocol/src/beacon.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { createDayDuty } from '../src/duty-day.js';
import { belowInForce, forceStillUnknown, FORCE_UNKNOWN_MS } from '../src/duty-poster.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');

const H = 3600000, MIN = 60000, SLOT = 20802, T0 = dayStartMs(SLOT), T1 = T0 + 24 * H;   // SLOT: the duty day 2026-12-15, its target 2026-12-16
const KEYS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: SLOT, entries: ENTRIES });
const OLD = 'f7'.repeat(32), NEW = '94'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32), ITEM = 'rps-day';
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
// one plain transaction (1 in, 1 out): the day's primary publication, in a block at 02:00Z
const RAW = fromHex(`0200000001${'11'.repeat(32)}00000000` + `00ffffffff01e803000000000000015100000000`);
const PRIMARY_TXID = toHex(Uint8Array.from(parseTransaction(RAW).txid).reverse());

// `listed` the versions the grid's own census lists; `versions` those the seats' catalog and the whole census offer, newest first
function world({ nowMs, listed, versions = [NEW, OLD] }) {
  const dir = mkdtempSync(join(tmpdir(), 'duty-5131-'));
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: t === T0 + 2 * H ? [RAW] : [], t });
  const tip = firstHeight + blocks.length - 1;
  const mtpMs = medianTimePast(blocks.map((b) => b.header), firstHeight, tip) * 1000;
  const did = { published: [], asked: [] };
  const opts = {
    game: 'rps', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(ORDER[0])]), dir,
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    walletRpc: async (m) => { if (m === 'gettransaction') return { confirmations: 20 }; throw new Error(`no ${m}`); },
    gridBase: async (game, slot, { without = [] } = {}) => { const id = versions.find((v) => !without.includes(v)); did.asked.push(without);
      return id ? { ok: true, fields: { gameId: fromHex(id) }, periodMs: 60000, version: id === NEW ? 18 : 17, id, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }
        : { ok: false, why: 'no version left' }; },
    // the poster's rule (duty-poster.js openGrid): an unlisted version is answered, not sent, unless the duty says there is no other
    openGrid: async (kind, o2) => {
      const id = toHex(kind.fields.gameId);
      if (!listed.includes(id) && !kind.postUnlisted) return { ok: false, unlisted: id, why: 'NOT LISTED: hosted by 6 nodes' };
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
const NOW = T0 + 21 * H + 30 * MIN;   // past the duty's own hours with nothing posted: an emergency grid of the day is due
const kept = (w) => readdirSync(w.dir).filter((f) => /-e\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(w.dir, f), 'utf8')));

test('#6066 the newest version is unlisted, the older one listed: ONE grid goes out, at the older version', async () => {
  const w = world({ nowMs: NOW, listed: [OLD] }), d = createDayDuty(w.opts);
  await d.look();
  assert.deepEqual(w.did.published.map((p) => p.gameId), [OLD], JSON.stringify(d.state().error));
  assert.deepEqual(w.did.asked, [[], [NEW]]);
  assert.deepEqual(kept(w).map((k) => [k.version, k.gameId]), [[17, OLD]], 'kept as what it is');
});
test('#6066 the newest version is listed: it goes out, nothing else is asked', async () => {
  const w = world({ nowMs: NOW, listed: [NEW, OLD] }), d = createDayDuty(w.opts);
  await d.look();
  assert.deepEqual(w.did.published.map((p) => p.gameId), [NEW]); assert.deepEqual(w.did.asked, [[]]);
});
test('#6066 no version is listed: the day still gets its rounds, at the newest one', async () => {
  const w = world({ nowMs: NOW, listed: [] }), d = createDayDuty(w.opts);
  await d.look();
  assert.deepEqual(w.did.published.map((p) => p.gameId), [NEW], JSON.stringify(d.state().error));
  assert.deepEqual(w.did.asked, [[], [NEW], [NEW, OLD], []]);
});
test('#6066 one version alone, unlisted: it goes out', async () => {
  const w = world({ nowMs: NOW, listed: [], versions: [NEW] }), d = createDayDuty(w.opts);
  await d.look();
  assert.deepEqual(w.did.published.map((p) => p.gameId), [NEW], JSON.stringify(d.state().error));
});
test('#6066 a grid below the version in force is not posted; the most a game speaks is its measure; not known is not judged', () => {
  assert.equal(belowInForce({ version: 27, inForce: 42 }), true);
  assert.equal(belowInForce({ version: 42, inForce: 42 }), false);
  assert.equal(belowInForce({ version: 40, inForce: 42, most: 40 }), false, 'Orange Pill Run v3 speaks up to 40');
  assert.equal(belowInForce({ version: 27, inForce: 42, most: 40 }), true);
  assert.equal(belowInForce({ version: 27, inForce: null }), false);
});
test('#6066 openGrid asks it of the finished grid: after the raise to the version in force, before anything is sent', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  const raise = src.indexOf("dutyDay: 'RAISED TO THE VERSION IN FORCE'"), ask = src.indexOf('if (belowInForce({ version: protocolVersion'), sent = src.indexOf('await publishGridTx({ outs: built.outs');
  assert.ok(raise > 0 && ask > raise && sent > ask);
  assert.equal(src.slice(ask, sent).includes('built = buildGrid('), false);
});
test('#6066 no answer about the version in force: the posting waits, but not for ever', () => {
  const t0 = 1_000_000;
  assert.equal(forceStillUnknown({ asked: true, forceKnown: null, sinceMs: t0, nowMs: t0 }), true);
  assert.equal(forceStillUnknown({ asked: true, forceKnown: null, sinceMs: t0, nowMs: t0 + FORCE_UNKNOWN_MS }), false, 'a day keeps its rounds');
  assert.equal(forceStillUnknown({ asked: true, forceKnown: 42, sinceMs: t0, nowMs: t0 }), false);
  assert.equal(forceStillUnknown({ asked: false, forceKnown: null, sinceMs: t0, nowMs: t0 }), false, 'a seat without that read posts as before');
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8'), wait = src.indexOf('if (forceStillUnknown({'), sent = src.indexOf('await publishGridTx({ outs: built.outs');
  assert.ok(wait > src.indexOf("dutyDay: 'RAISED TO THE VERSION IN FORCE'") && wait < sent);
});
