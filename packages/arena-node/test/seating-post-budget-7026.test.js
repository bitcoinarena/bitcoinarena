// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// POST /seating judges every certificate it has not refused before (kanban #7026). A served seat: 60 refused from one caller address in a minute, then 429.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { chainOf, FIRST_TIME, SPACING, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { Roster } from '../src/roster.js';
import { bondSetFor } from '../src/curve.js';
import { bondFor } from './curve.js';
import { HOSTED } from './plugins/hosted.js';
import { packageOf, installPackage, loadInstalled } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { testGame } from './plugins/sign.js';
import { TALLY, TALLY_CORE_HASH, TALLY_CONFIG_HASH } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000, TIP = HEIGHT + 10, FROM = HEIGHT - 20;
const bondOf = (key, n) => bondTransaction({
  nodePubkey: key, operatorId: 'operator', protocolVersions: [1], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: 'ws://127.0.0.1:1',
  region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0,
  bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n,
}, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(key) });
const chainWith = (bonds, contract) => {
  const blocks = [];
  for (let h = FROM; h <= TIP; h++) blocks.push({ transactions: h === FROM ? bonds : [] });
  if (contract) blocks[1] = { transactions: [publicationOf(contract)] };
  return chainOf(blocks, FROM);
};
const at = BigInt(FIRST_TIME + 15 * SPACING) * 1000n;
const contractFor = (nodes, censusRoot) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: at, startTimeMs: at + 60500n, entryCloseMs: at + 200000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
  slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes,
});

/** A round (`change`: its own contract fields) that a seat, whose store is `db`, and one other node are drawn for. */
async function drawnRound(change = {}) {
  const mk = (nodes, root) => ({ ...contractFor(nodes, root), ...change });
  const first = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const keys = [first.round.pubkey, b32(9)];
  const bonds = keys.map(bondOf);
  const view = chainWith(bonds);
  const byTxid = new Map(view.blocks.flatMap((b) => b.transactions).map((raw) => [toHex(parseTransaction(raw).txid), raw]));
  const census = deriveCensus(view, { contract: decodeRoundContract(encodeRoundContract(mk(keys, b32(2)))), bond: bondSetFor('regtest'),
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(census.ok, true, census.why);
  const c = mk(keys, census.root), published = chainWith(bonds, c);
  const named = beaconFromChain(c, { headers: published.blocks.map((b) => b.header), firstHeight: published.firstHeight });
  const chain = { chainFor: () => published, randomnessFor: () => ({ hash: named.hash, height: named.height, timeMs: named.timeMs }) };
  const db = first.round.db;
  await first.close();
  return { c, chain, db };
}

test('#7026: POST /seating checks 60 refused certificates a minute for one caller address, then answers 429; another address is still judged', async () => {
  const { c, chain, db } = await drawnRound();
  const seat = await serve(db, { plugins: HOSTED, port: 0, funded: () => true, seatingOn: true, ...chain });
  try {
    const rid = seat.round.open(c);
    const drawn = new Roster(seat.round, chain).committeeFor(rid, 'game');
    assert.equal(drawn.ok, true, drawn.why);
    const seated = drawn.drawn.map((e) => e.pubkey);
    // a certificate of the drawn nodes whose signatures are junk, another one each time
    const junk = (n) => encodeSeatingCertificate({ roundId: rid, role: 'game', seated, signatures: seated.map((k) => ({ nodePubkey: k, signature: new Uint8Array(64).fill(n) })) });
    const post = async (n, headers = {}) => { const r = await fetch(`http://127.0.0.1:${seat.port}/seating`, { method: 'POST', body: junk(n), headers }); return [r.status, await r.text()]; };
    for (let n = 1; n <= 60; n++) { const [status, why] = await post(n); assert.equal(status, 409, `${n}: ${why}`); assert.doesNotMatch(why, /cannot draw/); }
    assert.equal((await post(61))[0], 429);
    // behind this seat's own proxy, the caller is the address it names
    assert.equal((await post(62, { 'x-forwarded-for': '203.0.113.9' }))[0], 409);
  } finally { await seat.close(); }
});

// PRESENT says that a drawn seat serves the round. One whose game is off for time serves none of its rounds: with a PRESENT it takes a place
// that a reserve could fill (ruling #2781 (c)).
for (const later of ['hosted', 'refused for good']) test(`#7586: a seat signs no PRESENT for a round of its advertised game while that is off for time; later ${later}`, { timeout: 60000 }, async () => {
  const game = testGame({ name: 'other', cores: TALLY.cores, runTicksMax: TALLY_RUN_TICKS });
  const dir = mkdtempSync(join(tmpdir(), 'w7586-present-'));
  installPackage(dir, packageOf(game), toHex(game.gameId));
  const { refused } = await loadInstalled(dir, { verify: verifyEd25519, trial: () => ({ ok: false, outOfTime: true, cases: 0, why: 'the trial did not finish within 1500 ms' }) });
  const start = BigInt(Date.now() + 150000);
  const { c, chain, db } = await drawnRound({ gameId: game.gameId, simCoreHash: TALLY_CORE_HASH, configHash: TALLY_CONFIG_HASH, blockTicks: TALLY_RUN_TICKS, startTimeMs: start, entryCloseMs: start - 30000n });
  // the round is stored while the game is hosted, as before a restart
  const before = await serve(db, { plugins: [...HOSTED, game], port: 0, funded: () => true, ...chain });
  const rid = before.round.open(c);
  await before.close();
  let open;
  const gate = new Promise((ok) => { open = ok; });
  const seat = await serve(db, { plugins: HOSTED, pluginsDir: dir, lateInstalled: refused, lateWait: () => gate, ownAdvert: { hostedGames: [game.gameId] },
    port: 0, funded: () => true, seatingOn: true, ...chain });
  const presents = async (ms) => {
    const until = Date.now() + ms;
    for (;;) {
      const roles = seat.round.db.prepare('SELECT role FROM seat_presents WHERE round_id = ? AND node = ?').all(Buffer.from(rid), toHex(seat.round.pubkey)).map((r) => r.role);
      if (roles.length || Date.now() > until) return roles;
      await new Promise((ok) => setTimeout(ok, 50));
    }
  };
  try {
    assert.deepEqual(await presents(4000), [], 'the game is off');
    if (later !== 'hosted') renameSync(join(dir, toHex(game.gameId)), join(dir, '.removed'));
    open(true);
    assert.deepEqual(await presents(later === 'hosted' ? 20000 : 4000), later === 'hosted' ? ['settlement'] : []);
  } finally { await seat.close(); }
});
