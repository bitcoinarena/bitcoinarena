// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE GRID OF A NEW VERSION, NOT ONE A SEAT (kanban #6654): fourteen seats, one chain, one mempool, one clock, while Up or Down v35 comes onto the list beside v33. Two grids of
// one version seat two players who tap at the same moment at two tables, and both rounds are void. Before: 2 to 8 grids, posted in the minute the census drew v35.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { dutyDrawOrder, dayStartMs, itemTag } from '../../arena-protocol/src/duty.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { createDayDuty as NEW } from '../src/duty-day.js';
// the duty of the seats not restarted yet: src/duty-day-base.js, put there by hand for the run of a roll (not in the repo)
const OLD = await import('../src/duty-day-base.js').then((m) => m.createDayDuty, () => null);
import * as guard from '../src/duty-guard.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');
const H = 3600000, MIN = 60000, SLOT = 20802, T0 = dayStartMs(SLOT), T1 = T0 + 24 * H, N = 14, ITEM = 'updown-day', P = 900000;
const KEYS = Array.from({ length: N }, (_, i) => new Uint8Array(32).fill(i + 1));
const ENTRIES = KEYS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const orderOf = (slot) => dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot, entries: ENTRIES });
const V33 = '33'.repeat(32), V35 = '35'.repeat(32), DEV = 'ab'.repeat(32), NAME = guard.DUTY_APP_NAMES.updown;
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 255; h[1] = n >> 8; new DataView(h.buffer).setUint32(68, timeS, true); return h; };
const out = (s) => `0000000000000000${(s.length / 2).toString(16).padStart(2, '0')}${s}`;
let seq = 1;
const mkTx = (slot, tag, creator, grid) => { const n = (seq++).toString(16).padStart(8, '0'), series = n.repeat(8);
  const b = Buffer.alloc(14); b[0] = 0x6a; b[1] = 12; b.write('ARND', 2, 'latin1'); b.writeUInt32BE(slot, 6); Buffer.from(tag).copy(b, 10);
  const hex = `0200000001${n.repeat(8)}00000000` + `00ffffffff02${out(b.toString('hex'))}${out(`6a2441524e53${series}`)}00000000`;
  return { hex, raw: fromHex(hex), txid: toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()), series, slot, creator, ...grid }; };

async function sim({ name, listAt, rollEvery, allNew, flipAfter, before, latency, hours, blockMin = 10, named = 6 }) {
  const w = { t: T1 + 30 * MIN }, t0 = w.t, flip = t0 + flipAfter, grids = [];
  const add = (g) => { grids.push(g); return g; };
  add(mkTx(SLOT, itemTag(ITEM), toHex(orderOf(SLOT)[0]), { at: T0 + 100000, game: V33, first: T1, end: T1 + 24 * H, committee: T1 - 12 * H, primary: true }));
  add(mkTx(SLOT + 1, itemTag(ITEM), toHex(orderOf(SLOT + 1)[0]), { at: T1 + 100000, game: V33, first: T1 + 24 * H, end: T1 + 48 * H, committee: T1 + 12 * H, primary: true }));
  const BM = blockMin * MIN, C0 = T0 - 30 * H;
  let kept = null;
  const view = () => { const n = Math.floor((w.t - C0) / BM) + 1; if (kept && kept.n === n) return kept.v;
    const blocks = Array.from({ length: n }, (_, i) => { const t = C0 + i * BM; return { header: header(Math.floor(t / 1000), i), transactions: grids.filter((g) => g.at <= t && g.at > t - BM).map((g) => g.raw) }; });
    kept = { n, v: { blocks, firstHeight: 1000 } }; return kept.v; };
  const minedAt = (g) => C0 + Math.ceil((g.at - C0) / BM) * BM;
  const drawn = (g) => w.t >= C0 + (Math.floor((g.committee - C0) / BM) + 6) * BM + 5 * BM;    // the first block whose median is past the committee time, six deep
  const rounds = (i) => { const t = w.t, rows = []; for (const g of grids) { if (minedAt(g) > t) continue; let open = 0, closed = 0;
    for (let s = g.first; s < Math.min(g.end, t + 3 * H); s += P) { if (s + P <= t) continue; const roomy = t + 30000 < s; if ((roomy ? open++ : closed++) >= 1) continue;
      const d = drawn(g), seat = s - t <= 5 * MIN; rows.push({ id: g.series + s, startTime: new Date(s).toISOString(), entryCloseMs: String(s), game: { id: g.game }, committee: d ? { drawn: { game: [], settlement: [] }, drawnCount: { game: 9, settlement: 9 }, seated: { game: seat, settlement: seat } } : { drawn: false, why: 'no beacon yet' } }); } }
    return { nowMs: String(t), rounds: rows }; };
  const catalog = () => new Map([[V33, { id: V33, name: NAME, version: 33, dev: DEV }], ...(w.t >= t0 + listAt ? [[V35, { id: V35, name: NAME, version: 35, dev: DEV }]] : [])]);
  const posted = [], fails = {};
  const mk = (i, make, dir) => make({ game: 'updown', item: ITEM, networkId: NETWORK_ID_TESTNET4, local: new Set([toHex(KEYS[i])]), dir,
    ...(i === named ? { upgradeDay: [guard.upgradeDaySetting(`updown:${new Date(T1).toISOString().slice(0, 10)}`, NETWORK_ID_TESTNET4)] } : {}),
    chain: { view: async () => view(), censusEntriesAt: async () => ENTRIES, seatUrls: async () => KEYS.map((_, j) => `http://s${j}`) },
    chainCall: async (m, p) => { if (m === 'getrawmempool') return grids.filter((g) => g.at <= w.t && minedAt(g) > w.t).map((g) => g.txid); if (m === 'getrawtransaction') return grids.find((g) => g.txid === p[0]).hex; if (m === 'getblockhash') return `hash-${p[0]}`; throw new Error(`no ${m}`); },
    walletRpc: async (m) => { if (m === 'gettransaction') return { confirmations: 1 }; throw new Error(`no ${m}`); },
    gridBase: async () => { const v35 = w.t >= flip; if (!v35 && before === 'throws') return { ok: false, why: 'no committee can be drawn for it yet' }; const id = v35 ? V35 : V33; const tip = 1000 + view().blocks.length - 1;
      return { ok: true, fields: { gameId: fromHex(id) }, periodMs: P, version: v35 ? 35 : 33, id, censusHeight: tip - 6, censusHash: `hash-${tip - 6}`, donationSetId: new Uint8Array(32) }; },
    openGrid: async (kind, o) => { const s = o.extraOutputs[0].script, slot = new DataView(s.buffer, s.byteOffset).getUint32(6, false), first = Number(o.firstCloseMs);
      const g = add(mkTx(slot, s.subarray(10, 14), toHex(KEYS[i]), { at: w.t + latency, game: toHex(kind.fields.gameId), first, end: dayStartMs(slot + 2), committee: Number(o.committeeTimeMs) }));
      posted.push({ min: Math.round((w.t - t0) / 6000) / 10, seat: i + 1, rank: orderOf(SLOT + 1).findIndex((k) => toHex(k) === toHex(KEYS[i])), v: g.game === V35 ? 35 : 33, up: !!kind.upgrade, code: make === NEW ? 'new' : 'old', day: slot === SLOT ? 'today' : 'tomorrow', firstMin: Math.round((first - t0) / MIN) });
      return { ok: true, txid: g.txid, series: [g.series], lines: ['l'], rounds: o.slots }; },
    postSeries: async () => ({ took: 14, of: 14, refused: [] }), fedsNow: async () => ['33'.repeat(32)], seatCatalog: async () => catalog(), devOf: { updown: DEV },
    fetchFn: async () => new Response(JSON.stringify(rounds()), { status: 200 }), canPay: async () => ({ ok: true }), now: () => w.t, say: (l) => { if (/upgrade day not/.test(l.dutyDay || '') || l.dutyDay === 'UPGRADE DAY NOT POSTED') (fails[i + 1] ||= []).push(`${Math.round((w.t - t0) / MIN)}: ${l.why.slice(0, 110)}`); },
    seriesInfoOf: async (id) => { const g = grids.find((x) => x.series === id); return g ? { creator: g.creator, gameId: g.game, firstCloseMs: g.first } : null; } });
  const seats = KEYS.map((_, i) => { const dir = mkdtempSync(join(tmpdir(), 'roll-')); return { i, dir, next: t0 + ((i * 5) % 14) * 4285, duty: mk(i, allNew ? NEW : OLD, dir), restart: allNew ? Infinity : t0 + i * rollEvery }; });
  const endAt = t0 + hours * H;
  for (;;) { const s = seats.reduce((a, b) => (b.next < a.next ? b : a)); w.t = s.next; if (w.t > endAt || grids.some((g) => g.game === V35 && g.first <= w.t)) break;
    if (w.t >= s.restart) { s.duty = mk(s.i, NEW, s.dir); s.restart = Infinity; }
    await s.duty.look(); s.next += MIN; }
  if (process.env.ROLL_SAY) { console.log(`== ${name}: ${posted.filter((x) => x.v === 33).length} of v33, ${posted.filter((x) => x.v === 35).length} of v35`); for (const x of posted) console.log('  ', JSON.stringify(x)); console.log('   seat 7 upgrade:', JSON.stringify((fails[7] || []).slice(0, 8))); }
  return posted;
}
const roll = { listAt: 0, rollEvery: 10 * MIN, flipAfter: 130 * MIN, before: 'v33', hours: 9 }, isNew = (x) => x.code === 'new';
for (const latency of [5000, 30000]) for (const [name, o] of [
  ['the census draws v33 till the switch', {}], ['the census can draw nothing till the switch', { before: 'throws' }], ['no seat is named for the upgrade', { named: -1 }],
  ['a block every 5 min', { blockMin: 5 }], ['the census draws v35 at once', { flipAfter: 0 }], ['v35 listed 40 min into it', { listAt: 40 * MIN, flipAfter: 200 * MIN }]].slice(0, latency === 5000 ? 3 : 6))
  test(`#6654 v35 comes beside v33, ${latency / 1000} s to the mempool, ${name}: ${o.named === -1 ? 'no grid beside the one that runs (kanban #7678)' : 'one grid of v35, none of v33'}`, async () => {
    const posted = await sim({ name, ...roll, allNew: true, latency, ...o });
    assert.deepEqual([posted.filter((x) => x.v === 33).length, posted.filter((x) => x.v === 35).length], [0, o.named === -1 ? 0 : 1], JSON.stringify(posted));
  });
for (const latency of [5000, 30000])
  test(`#6654 the seats are restarted one every 10 min, ${latency / 1000} s to the mempool: one grid of v35, none of v33 by the new code`, { skip: !OLD && 'needs src/duty-day-base.js' }, async () => {
    const posted = await sim({ name: 'roll', ...roll, latency });
    assert.deepEqual([posted.filter((x) => x.v === 33 && isNew(x)).length, posted.filter((x) => x.v === 35).length], [0, 1], JSON.stringify(posted));
  });
