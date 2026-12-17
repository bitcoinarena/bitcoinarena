// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A RESTARTED DUTY POSTER DOES NOT POST A DAY AGAIN (kanban #4035, measured on the #4031 devnet 2026-11-29): rank 1 of the day was stopped,
// rank 2 posted the day at 20:02:37Z and announced it to every seat that was up. Rank 1, restarted at 20:02:58Z, held neither the line (its
// seat takes the series only once its view passes the beacon) nor the announcement (it was down), read rank 2's marker UNREAD and posted the
// same day again at 20:03:29Z - two day rounds for one day at all 7 seats.
//   A. The day engine of the restarted rank 1 (an empty posting directory), rank 2's marker in a block: with the series line served by a
//      seat (GET /series-template), the poster reads rank 2 as the day's poster and posts nothing. Without it (what a restart had): posted.
//   B. A line a seat makes up - another key's signature, or one that hashes to another id - names no poster: the day is posted.
//   C. The same for the on-demand tables (§25A.4): a table rank 2 published for a want while rank 1 was down covers the want at rank 1.
//   D. A seat serves the line of a grid announced to it (POST /expected) at GET /series-template before it holds the series.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seriesCreatorMessage } from '../../arena-protocol/src/creator.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { dutyDrawOrder, dutyMarkerOutput, dayStartMs } from '../../arena-protocol/src/duty.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { parseSeriesLine, seriesLineOf } from '../src/series-line.js';
import { createDayDuty } from '../src/duty-day.js';
import { peerSeriesInfoReader, peerTablesOf, wantDue } from '../src/duty-poster.js';
import { joinedWithLock } from './lock-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { announceGrid } from '../src/grid-build.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const H = 3600000, MIN = 60000;
const DAY = 20753;
const T0 = dayStartMs(DAY);
const SECRETS = [1, 2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n));
const PUBS = SECRETS.map((s) => schnorr.getPublicKey(s));
const ENTRIES = PUBS.map((k, i) => ({ pubkey: k, txid: new Uint8Array(32).fill(0x40 + i), vout: 0, bondSats: 1_000_000n }));
const ORDER = dutyDrawOrder({ networkId: NETWORK_ID_TESTNET4, slot: DAY, entries: ENTRIES });
const secretOf = (key) => SECRETS[PUBS.findIndex((p) => toHex(p) === toHex(key))];
const GID = 'c4'.repeat(32), DEV = 'ab'.repeat(32), FED = '33'.repeat(32);

// a real grid line (expected-announce.test.js's), moved and signed again by `secret`
const LIVE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'expected-announce.test.js'), 'utf8').match(/const LIVE = '([^']+)'/)[1];
function aGrid(secret, over = {}) {
  const t = parseSeriesLine(LIVE);
  const u = { ...t, creatorPubkey: schnorr.getPublicKey(secret), ...over };
  delete u.creatorSignature;
  const sid = seriesId(u);
  u.creatorSignature = schnorr.sign(seriesCreatorMessage(sid), secret);
  return { line: seriesLineOf(u, encodeRoundContract), sid, id: toHex(sid), t: u };
}
const tomorrowGrid = (secret, over = {}) => {
  const first = BigInt(dayStartMs(DAY + 1) + 90000);
  return aGrid(secret, { gameId: fromHex(GID), entryCloseMs: first, startTimeMs: first - 90000n, committeeTimeMs: BigInt(dayStartMs(DAY + 1) - 12 * H), ...over });
};

const outBytes = (o) => Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(o.value || 0)); return b; })(), Buffer.from([o.script.length]), Buffer.from(o.script)]);
let nonce = 0;
function txOf(outputs) {
  const hex = serializeUnsigned([{ txid: (++nonce).toString(16).padStart(64, '0'), vout: 0 }], outputs.map(outBytes), null);
  const raw = fromHex(hex);
  return { raw, hex, txid: toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()) };
}
const header = (timeS, n) => { const h = new Uint8Array(80); h[0] = n & 0xff; h[1] = (n >> 8) & 0xff; new DataView(h.buffer).setUint32(68, timeS, true); return h; };

/** The fake chain of duty-markers-1168.test.js; `served` the lines a seat serves at GET /series-template (id -> line). */
function world({ nowMs, local, inBlocks = [], served = {}, withPeers = true }) {
  const firstHeight = 1000, blocks = [];
  for (let t = T0 - 40 * H, i = 0; t <= nowMs; t += 10 * MIN, i++) blocks.push({ header: header(Math.floor(t / 1000), i), transactions: [], t });
  for (const { atMs, raw } of inBlocks) blocks.find((x) => x.t >= atMs).transactions.push(raw);
  const tip = firstHeight + blocks.length - 1;
  const did = { published: [], asked: [] };
  const fetchFn = async (url) => {
    const m = /\/series-template\?id=([0-9a-f]{64})$/.exec(url);
    if (m) { did.asked.push(m[1]); return served[m[1]] ? { ok: true, text: async () => served[m[1]] } : { ok: false, status: 404 }; }
    return { ok: true, json: async () => ({ rounds: [0, 1, 2].map((i) => ({ game: { id: GID }, startTime: new Date(Math.max(T0, nowMs) + 10 * MIN + i * 90000).toISOString(),
      committee: { drawn: { game: ['k'], settlement: ['k'] } } })) }) };
  };
  // the poster's seriesInfoOf after a restart: no line held, nothing announced here - the seats' line (kanban #4035), or nothing (before)
  const fromSeats = peerSeriesInfoReader({ seatUrls: async () => ['http://s1'], fetchFn, now: () => nowMs });
  const opts = {
    game: 'nextblock', item: 'nextblock-day', role: 'primary', postedPrimary: async () => false, networkId: NETWORK_ID_TESTNET4, local: new Set(local.map(toHex)),
    dir: mkdtempSync(join(tmpdir(), 'duty4035-')),
    chain: { view: async () => ({ blocks, firstHeight }), censusEntriesAt: async () => ENTRIES, seatUrls: async () => ['http://s1'] },
    chainCall: async (m, p) => {
      if (m === 'getrawmempool') return [];
      if (m === 'getrawtransaction') throw new Error('gone');
      if (m === 'getblockhash') return `hash-${p[0]}`;
      if (m === 'getblockcount') return tip;
      throw new Error(`no ${m}`);
    },
    walletRpc: async () => { throw new Error('not the wallet\'s'); },
    gridBase: async (g, slot, o2 = {}) => ({ ok: true, fields: { gameId: fromHex(GID) }, periodMs: 90000, version: 24, id: GID, censusHeight: tip - (o2.depth || 6), censusHash: `hash-${tip - (o2.depth || 6)}`, donationSetId: new Uint8Array(32) }),
    openGrid: async (kind, o2) => { did.published.push(o2.extraOutputs[0]); return { ok: true, txid: (did.published.length + 1).toString(16).padStart(64, 'e'), series: ['ab'.repeat(32)], lines: ['line'], rounds: o2.slots }; },
    postSeries: async () => ({ took: 1, of: 1, refused: [] }), fedsNow: async () => [FED],
    seatCatalog: async () => new Map([[GID, { id: GID, name: 'nextblock', version: 24, dev: DEV }]]), devOf: { nextblock: DEV },
    fetchFn, canPay: async () => ({ ok: true }), now: () => nowMs, say: () => {},
    seriesInfoOf: withPeers ? fromSeats : async () => null,
  };
  return { opts, did };
}

test('kanban #4035: a restarted rank 1 reads the day rank 2 posted from the seats\' line, and posts it not again', async () => {
  const rank2 = ORDER[1];
  const g = tomorrowGrid(secretOf(rank2));
  const posting = txOf([dutyMarkerOutput(DAY, 'nextblock-day'), seriesPublicationOutput(g.sid)]);
  // rank 2's hour (rank 1 was stopped through its own), its posting in a block; rank 1 restarted 10 min later
  const at = { nowMs: T0 + 80 * MIN, local: [ORDER[0]], inBlocks: [{ atMs: T0 + 62 * MIN, raw: posting.raw }] };
  const before = world({ ...at, withPeers: false });
  const sb = await createDayDuty(before.opts).look();
  const after = world({ ...at, served: { [g.id]: g.line } });
  const sa = await createDayDuty(after.opts).look();
  // B. lines a seat made up: another key's signature over the id; a line of another series served for this id
  const forged = parseSeriesLine(g.line); forged.creatorSignature = schnorr.sign(seriesCreatorMessage(g.sid), new Uint8Array(32).fill(9));
  const bad1 = world({ ...at, served: { [g.id]: seriesLineOf(forged, encodeRoundContract) } });
  await createDayDuty(bad1.opts).look();
  const other = tomorrowGrid(secretOf(rank2), { seriesCount: g.t.seriesCount + 1 });
  const bad2 = world({ ...at, served: { [g.id]: other.line } });
  await createDayDuty(bad2.opts).look();
  const facts = { before: { published: before.did.published.length, standing: (sb.markers || []).map((m) => m.standing) },
    after: { published: after.did.published.length, posted: sa.posted, standing: (sa.markers || []).map((m) => m.standing), asked: after.did.asked.length },
    forgedSignature: bad1.did.published.length, otherSeriesLine: bad2.did.published.length };
  console.log('  MEASURED #4035 day:', JSON.stringify(facts));
  assert.equal(facts.before.published, 1, 'the fault as it was: rank 2\'s marker unread, the day posted again');
  assert.deepEqual(facts.after, { published: 0, posted: true, standing: ['DUTY'], asked: 1 });
  assert.equal(facts.forgedSignature, 1, 'a line with another key\'s signature named a poster');
  assert.equal(facts.otherSeriesLine, 1, 'a line of another series named a poster');
});

test('kanban #4035: an on-demand table rank 2 published while rank 1 was down covers the want at a restarted rank 1', async () => {
  const nowMs = T0 + 5 * H, wantAtMs = nowMs - 60000, LEAD = 45 * MIN;
  const rank2 = ORDER[1];
  // rank 2's table, published 30 s after the want: committee its publication + the lead, 30 short rounds of 60 s, its seed wait 0 (a devnet's)
  const committee = wantAtMs + 30000 + LEAD;
  const table = aGrid(secretOf(rank2), { gameId: fromHex(GID), seriesCount: 30, seriesPeriodMs: 60000n, committeeTimeMs: BigInt(committee), entryCloseMs: BigInt(committee + 46 * MIN), startTimeMs: BigInt(committee + 45 * MIN) });
  const stranger = aGrid(new Uint8Array(32).fill(9), { gameId: fromHex(GID), seriesCount: 30, seriesPeriodMs: 60000n, committeeTimeMs: BigInt(committee), entryCloseMs: BigInt(committee + 46 * MIN), startTimeMs: BigInt(committee + 45 * MIN) });
  const entry = (g) => ({ series: g.id, gameId: GID, slots: 30, lastCloseMs: String(Number(g.t.entryCloseMs) + 29 * 60000) });
  const lines = { [table.id]: table.line, [stranger.id]: stranger.line };
  const peerInfo = peerSeriesInfoReader({ seatUrls: async () => ['http://s1'], fetchFn: async (u) => { const id = u.slice(-64); return lines[id] ? { ok: true, text: async () => lines[id] } : { ok: false }; }, now: () => nowMs });
  const ahead = 100 * MIN;
  // before: rank 1's own seat was told of nothing - the want is due again
  const before = wantDue({ nowMs, rank: 0, wantAtMs, covering: [], lastOwnMs: 0, aheadMs: ahead });
  const seen = await peerTablesOf({ listings: [[entry(table)]], local: [], order: ORDER, nowMs, peerInfo, leadMs: LEAD, maxSlots: 30 });
  const after = wantDue({ nowMs, rank: 0, wantAtMs, covering: seen, lastOwnMs: 0, aheadMs: ahead });
  // a table a stranger (no node of the order) signed covers nothing
  const byStranger = await peerTablesOf({ listings: [[entry(stranger)]], local: [], order: ORDER, nowMs, peerInfo, leadMs: LEAD, maxSlots: 30 });
  const facts = { before, after, seen: seen.map((x) => [x.series === table.id, x.announcedAtMs >= wantAtMs]), byStranger: byStranger.length };
  console.log('  MEASURED #4035 want:', JSON.stringify(facts));
  assert.equal(before.due, true);
  assert.deepEqual(facts.seen, [[true, true]]);
  assert.deepEqual(after, { due: false, why: 'a table was published for this want already' });
  assert.equal(facts.byStranger, 0);
});

test('kanban #4035: a seat serves the line of a grid announced to it at GET /series-template, before it holds the series', async () => {
  const s = await joinedWithLock({});
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const t = parseSeriesLine(LIVE);
    const shift = BigInt(Date.now() + 86400000) - t.startTimeMs;
    const g = aGrid(new Uint8Array(32).fill(7), { gameId: [...HOSTED.values()][0].gameId, startTimeMs: t.startTimeMs + shift, entryCloseMs: t.entryCloseMs + shift, committeeTimeMs: t.committeeTimeMs + shift });
    const le = (n, k) => { const b = Buffer.alloc(k); b.writeUIntLE(n, 0, k); return b; };
    const script = seriesPublicationOutput(g.sid).script;
    const tx = Buffer.concat([le(2, 4), Buffer.from([1]), Buffer.alloc(32, 7), le(0, 4), Buffer.from([0]), Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from([1]),
      Buffer.alloc(8), Buffer.from([script.length]), Buffer.from(script), le(0, 4)]).toString('hex');
    const beforeAnnounce = (await fetch(`${base}/series-template?id=${g.id}`)).status;
    assert.deepEqual(await announceGrid({ lines: [g.line], tx, targets: [base] }), { took: 1, of: 1 });
    const r = await fetch(`${base}/series-template?id=${g.id}`);
    const body = await r.text();
    const info = await peerSeriesInfoReader({ seatUrls: async () => [base] })(g.id);
    console.log('  MEASURED #4035 door:', JSON.stringify({ beforeAnnounce, after: r.status, sameId: r.ok && toHex(seriesId(parseSeriesLine(body))) === g.id, creator: info && info.creator === toHex(schnorr.getPublicKey(new Uint8Array(32).fill(7))) }));
    assert.equal(beforeAnnounce, 404);
    assert.equal(r.status, 200, body);
    assert.equal(toHex(seriesId(parseSeriesLine(body))), g.id);
    assert.equal(info && info.creator, toHex(schnorr.getPublicKey(new Uint8Array(32).fill(7))));
  } finally { await s.d.close(); }
});
