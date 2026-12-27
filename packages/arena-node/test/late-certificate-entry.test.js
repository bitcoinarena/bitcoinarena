// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SERVED SEAT HANDED A CERTIFICATE AFTER ENTRY CLOSE ASKS ITS SEATS FOR AN ENTRY (kanban #5211, #5216), through its real doors: POST /seating, then what it
// reads of its peers and what its own doors answer. The rule itself is tested in first-seating-checkin-5108. One served seat holds the round and no entry; its
// eight drawn peers are plain HTTP servers. The certificate seats five of them, as many as an entry needs. Entry close was hours ago.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { GAME as RPS_V2 } from '../../rock-paper-scissors/plugin/rock-paper-scissors-v2.js';
import { GAME as RPS } from '../../rock-paper-scissors/plugin/rock-paper-scissors-v3.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore, adoptIdentity } from '../src/store.js';
import { Roster } from '../src/roster.js';
import { signSeating, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeRoundContract, decodeRoundContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { chainOf, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { bondSetFor } from '../src/curve.js';
import { bondFor } from './curve.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { HOSTED } from './plugins/hosted.js';
import { serve } from '../src/server.js';
import { seatView } from '../src/entry-relay.js';
import { seriesEndIn } from '../src/series-writer.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const keyOf = (b) => { const secret = b32(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const HEIGHT = 900000, TIP = HEIGHT + 10, FROM = HEIGHT - 20, SPACING = 600;
// the chain's blocks end about now, so the round's entry close (block 15's time + 200 s) is some hours back: inside the 24 h it asks for
const BASE = Math.floor(Date.now() / 1000) - (TIP - FROM + 2) * SPACING;
const timeOf = (i) => BASE + i * SPACING;
const COMMITTEE_MS = BigInt(BASE + 15 * SPACING) * 1000n;
const advertFor = (key, endpoint) => ({
  nodePubkey: key, operatorId: 'operator', protocolVersions: [2], hostedGames: [NEXTBLOCK_GAME_ID, RPS.gameId], roles: ['game', 'settlement'], endpoint, region: 'eu-west',
  capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: b32(3), guardianOf: [], timestamp: BigInt(BASE) * 1000n,
});
const bondOf = (key, n, endpoint) => bondTransaction(advertFor(key, endpoint), { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(key) });
const chainWith = (bonds, contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM, { timeOf });
};
const contractFor = (nodes, censusRoot) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, protocolVersion: 2,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: COMMITTEE_MS, startTimeMs: COMMITTEE_MS + 60500n, entryCloseMs: COMMITTEE_MS + 200000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});
// a table of 900 rounds of 8 s, all begun: the entry close of its first round is 50 minutes back, that of its last an hour ahead
const [RPS_CORE] = RPS.cores.values(), [RPS_CONFIG] = RPS_CORE.configs.keys(), NOW = BigInt(Date.now());
const TABLE = { gameId: RPS.gameId, simCoreHash: fromHex(RPS_CORE.hash), configHash: fromHex(RPS_CONFIG), startTimeMs: NOW - 7440000n, entryCloseMs: NOW - 3000000n,
  seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 900, minScore: 2, blockTicks: 600, startDeadlineTicks: 300 };
const entryOf = (rid) => {
  const fields = {
    roundId: rid, playerPubkey: keyOf(0x61).pubkey, sessionPubkey: keyOf(0x71).pubkey, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: entryFeeMsat(0n), donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  return { bytes: encodeEntryContract(fields), hex: toHex(entryId(fields)) };
};

// a peer lists `view`, hands out `entry` and names `cert`; `asked`: the paths it was asked
const peer = () => new Promise((resolve) => {
  const p = { view: [], entry: null, cert: null, asked: [] };
  p.server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    p.asked.push(pathname);
    const json = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (pathname === '/api/round-result') return json({ players: p.view.map((entry) => ({ entry })) });
    if (pathname === '/seating' && p.cert) return json({ cert: p.cert, index: 0 });
    if (pathname === '/seating-batch') return json({ rounds: {} });
    if (pathname === '/entry' && p.entry) { res.writeHead(200); return res.end(Buffer.from(p.entry)); }
    res.writeHead(404); res.end('nothing here');
  });
  p.server.listen(0, '127.0.0.1', () => { p.base = `http://127.0.0.1:${p.server.address().port}`; resolve(p); });
});

async function world(t, { table = null } = {}) {
  const prior = process.env.ARENA_SEATING_TICK_MS;
  process.env.ARENA_SEATING_TICK_MS = '100';
  t.after(() => { if (prior === undefined) delete process.env.ARENA_SEATING_TICK_MS; else process.env.ARENA_SEATING_TICK_MS = prior; });
  const others = [];
  for (let i = 0; i < 8; i++) others.push(await peer());
  t.after(() => { for (const p of others) p.server.close(); });
  const ka = keyOf(0x11), kothers = others.map((_, i) => keyOf(0x12 + i));
  others.forEach((p, i) => { p.key = toHex(kothers[i].pubkey); });
  const keys = [ka.pubkey, ...kothers.map((k) => k.pubkey)];
  const bonds = [bondOf(keys[0], 1, 'ws://127.0.0.1:1'), ...others.map((p, i) => bondOf(keys[i + 1], i + 2, p.base.replace('http', 'ws')))];
  const view = chainWith(bonds);
  const byTxid = new Map();
  for (const block of view.blocks) for (const raw of block.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const census = deriveCensus(view, {
    contract: decodeRoundContract(encodeRoundContract(contractFor(keys, b32(2)))), bond: bondSetFor('regtest'),
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; },
  });
  assert.equal(census.ok, true, census.why);
  const template = { ...contractFor(keys, census.root), ...(table && TABLE) }, contract = table ? seriesRound(template, 0) : template;
  const published = chainWith(bonds, contract);
  const named = beaconFromChain(contract, { headers: published.blocks.map((x) => x.header), firstHeight: published.firstHeight });
  const beacon = { hash: named.hash, height: named.height, timeMs: named.timeMs };
  const chain = { chainFor: () => published, randomnessFor: () => beacon };
  const db = openStore(':memory:');
  adoptIdentity(db, ka.secret);
  const a = await serve(db, { plugins: [...HOSTED, ROCK_PAPER_SCISSORS, RPS_V2, RPS], port: 0, funded: () => true, seatingOn: true, series: table === 'its series held' ? [template] : [], ...chain });
  t.after(() => a.close());
  const rid = a.round.open(contract);
  const roster = new Roster(a.round, chain);
  const joined = roster.assignSignerNodes(rid);
  assert.equal(joined.ok, true, joined.why);
  const secretOf = new Map([ka, ...kothers].map((k) => [toHex(k.pubkey), k.secret]));
  // the certificate the first five drawn peers sign
  const seated = roster.committeeFor(rid, 'game').drawn.map((e) => e.pubkey).filter((k) => toHex(k) !== toHex(ka.pubkey)).slice(0, 5);
  const cert = encodeSeatingCertificate({ roundId: rid, role: 'game', seated, signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeating({ roundId: rid, role: 'game', seated }, (d) => schnorr.sign(d, secretOf.get(toHex(k)))) })) });
  const sitting = others.filter((p) => seated.some((k) => toHex(k) === p.key));
  assert.equal(sitting.length, 5);
  for (const p of others) p.cert = toHex(cert);
  const at = (path, init) => fetch(`http://127.0.0.1:${a.port}${path}`, init);
  const status = async (path) => { const r = await at(path); await r.arrayBuffer(); return r.status; };
  return { a, cert, sitting, others, entry: entryOf(rid), hand: () => at('/seating', { method: 'POST', body: cert }), status, seating: `/seating?round=${toHex(rid)}&role=game` };
}
const until = async (ok, ms = 15000) => { for (const stop = Date.now() + ms; Date.now() < stop; await new Promise((r) => setTimeout(r, 50))) if (await ok()) return true; return false; };

test('a served seat handed a certificate after entry close takes the entry its five seats list, then the certificate', async (t) => {
  const w = await world(t);
  for (const p of w.sitting) { p.view = [w.entry.hex]; p.entry = w.entry.bytes; }
  const first = await w.hand();
  assert.equal(first.status, 409);
  assert.match(await first.text(), /entry close has passed/);
  assert.ok(await until(async () => await w.status(w.seating) === 200), 'GET /seating answers the certificate');
  assert.equal(await w.status(`/entry?id=${w.entry.hex}`), 200, 'and GET /entry the entry');
});
test('it takes neither when four of the five seats and three unseated ones list the entry', async (t) => {
  const w = await world(t);
  for (const p of [...w.sitting.slice(0, 4), ...w.others.filter((x) => !w.sitting.includes(x))]) { p.view = [w.entry.hex]; p.entry = w.entry.bytes; }
  assert.equal((await w.hand()).status, 409);
  assert.ok(await until(() => w.sitting.every((p) => p.asked.includes('/api/round-result'))), 'its seats were asked');
  assert.equal((await w.hand()).status, 409);
  assert.equal(await w.status(w.seating), 404);
  assert.equal(await w.status(`/entry?id=${w.entry.hex}`), 404);
});
test('after the first close of a table a served seat takes its certificate while it holds the series, whose last round is open, and not without it', async (t) => {
  for (const [table, status] of [['its series held', 201], ['only its first round held', 409]]) {
    const w = await world(t, { table }), r = await w.hand();
    assert.equal(r.status, status, `${table}: ${await r.text()}`);
    assert.equal(await w.status(w.seating), status === 201 ? 200 : 404);
  }
});
test('a view read of a seat that holds no such round closes the answer', async () => {
  let closed = false;
  const answer = new Response(new ReadableStream({ cancel: () => { closed = true; } }), { status: 404 });
  assert.deepEqual([await seatView(async () => answer)('http://seat', '00'), closed], [new Set(), true]);
});
test('the end of a table is the entry close of its series\' last round; a series no writer holds has none', () => {
  const template = { ...contractFor([], b32(2)), nodes: [], seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 30 };
  const writer = { id: seriesId(template), template }, last = seriesRound(template, 29);
  assert.deepEqual(seriesEndIn([writer], writer.id), { index: 29, closeMs: last.entryCloseMs });
  assert.equal(last.entryCloseMs, template.entryCloseMs + 29n * 8000n);
  assert.equal(seriesEndIn([writer], b32(9)), null);
  const cut = (seriesCutFrom) => seriesEndIn([{ id: writer.id, template: { ...template, seriesCutFrom } }], writer.id);
  assert.deepEqual([cut(10), cut(0)], [{ index: 9, closeMs: template.entryCloseMs + 9n * 8000n }, null], 'cut: up to its cut');
});
