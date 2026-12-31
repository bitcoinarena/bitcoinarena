// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5381: Orange Pill Run's day round 67066f0d (2026-12-18) had no level on any seat: its core's level seed was refused by the
// version-40 count ("the core allocated more than ... objects") and the seat asked again every DAY_LEVEL_REFUSED_MS (60 s), each try
// holding a GET /day-board 6-15 s on the seat's own thread, all day. A refusal by the core's own count is fixed by the inputs (the round,
// the core, the held candles): the seat keeps it and answers at once. A refusal that depends on the seat (a timeout, a thread or heap death,
// a load) keeps the minute's retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { coreTreeHashHex } from '../src/core-hash.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, ORIENTATION, LIVE_COUNT, DUTY_KIND } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { OPR_DONATION_SET } from '../../orange-pill-run/plugin/opr.js';
import { manifestBodyId, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { signedBatchOf, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { ticksGone, dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;   // 2026-12-01 00:00:00 UTC

// THE GAME'S CORE: its level seed refuses by the core's own count for one day (allocations past any bound, the same at every try) and
// throws a plain error for another (what a refusal that may pass on a later try looks like to the seat)
const dir = mkdtempSync(join(tmpdir(), 'level-refused-5381-'));
writeFileSync(join(dir, 'core.js'), `export const CORE = {
  name: 'refused-day', RUN_TICKS: 10800, INPUT_WORDS: 5,
  levelSeed(candles) {
    if (candles[0][1] === 1) throw new Error('not this time');
    let x = null; for (let i = 0; i < 100000000; i++) x = { i };
    return { seed: 1, k: 0 };
  },
  eventsOf() { return { before() {}, count: {} }; },
  start() { throw new Error('no run'); },
  step() {}, stateHash() { return '00'.repeat(32); }, result() { return { outcome: 'DELIVERED', score: 1 }; },
};
`);
const CORE_HASH = coreTreeHashHex(dir);
const CONFIG = { version: 'refused-1' };
const CONFIG_HASH = createHash('sha256').update(JSON.stringify(CONFIG)).digest('hex');
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x5e)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
// a third-party developer's own signed manifest with the day shape (Orange Pill Run's duty template), its own core
const body = { gameName: 'refused-day', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: fromHex(CORE_HASH), configs: [fromHex(CONFIG_HASH)] }], runTicksMax: 10800, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0, clients: [], gameDonationSetId: donationSetId(OPR_DONATION_SET),
  info: { title: 'Refused Day', icon: new Uint8Array(32), category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
  duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
    runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
  roundFacts: { sharedWorld: [fromHex(CONFIG_HASH)], seatsPerTable: 0 }, requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: PUB, devKeySet: undefined };
const manifest = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
const registration = { name: 'refused-day', manifest, gameId: gameIdOf(manifest), donationSet: OPR_DONATION_SET,
  cores: new Map([[CORE_HASH, { name: 'refused-day', hash: CORE_HASH, url: pathToFileURL(join(dir, 'core.js')).href, root: pathToFileURL(dir + '/').href,
    runTicks: 10800, configs: new Map([[CONFIG_HASH, { ...CONFIG }]]) }]]) };

function dayContract(node = 4) {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(manifest), configHash: fromHex(CONFIG_HASH), simCoreHash: fromHex(CORE_HASH),
    startTimeMs: DAY0, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xf0 + node), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: DAY0 - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)] };
  c.entryCloseMs = dayEntryCloseMs(DAY0, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

test('kanban #5381: a level seed the core\'s own count refused is not asked again for that round; another refusal is asked again after its minute', { timeout: 300000 }, async () => {
  const seat = await serve(openStore(':memory:'), { port: 0, plugins: [registration] });
  const said = [], log0 = console.log, now0 = Date.now;
  console.log = (...a) => { const s = a.join(' '); if (s.includes('[day-round]')) said.push(s); return log0(...a); };
  let skew = 0;
  Date.now = () => now0() + skew;
  try {
    const r = seat.round;
    let now = Number(DAY0 + 700000n);
    r.now = () => now;
    const counted = dayContract(4), flaky = dayContract(5);
    const ridF = roundId(flaky);
    const S = Number(DAY0 / 1000n) - 86400;
    // the day's level is held (a stood certificate's answer shape): candles that make the core's count refuse, and candles it throws on
    const hexOf = (rid) => (typeof rid === 'string' ? rid : toHex(rid));
    seat.dayLevels.levelHeld = (rid) => (hexOf(rid) === toHex(ridF)
      ? { levelHash: 'cd'.repeat(32), dayStartS: S, candles: [[S, 100, 100, 100, 100]] }
      : { levelHash: 'ab'.repeat(32), dayStartS: S, candles: [[S, 9100000, 9200000, 9000000, 9150000]] });
    // (held before the rounds open: the open asks the day's level once)
    const ridC = r.open(counted);
    assert.equal(toHex(r.open(flaky)), toHex(ridF));
    r.dayGate = () => ({ ok: true });
    const asked = (rid) => said.filter((s) => s.includes(toHex(rid).slice(0, 16)) && s.includes('no level seed from its core')).length;
    const get = async (rid) => { const t0 = now0(); const res = await fetch(`http://127.0.0.1:${seat.port}/day-board?round=${toHex(rid)}`); const why = (await res.text()).slice(0, 160); return { status: res.status, ms: now0() - t0, why }; };
    // RULED #5363 (kanban #5144): the seed is derived off the request thread - the first ask starts it and answers 503 "not ready"; wait until both
    // cores have answered (the seat's own log line), then ask
    const started = [await get(ridC), await get(ridF)];
    assert.equal(started[0].status, 503, JSON.stringify(started));
    // the flaky core throws at once, and the seat may have asked it by itself before this ask: then its refusal is said and is the answer
    assert.ok(started[1].status === 503 || (started[1].status === 409 && asked(ridF) === 1), JSON.stringify(started));
    while (!(asked(ridC) && asked(ridF))) await new Promise((r2) => setTimeout(r2, 50));
    const first = [await get(ridC), await get(ridF)];
    assert.equal(asked(ridC), 1, JSON.stringify({ first, said }));
    assert.match(said.find((s) => s.includes(toHex(ridC).slice(0, 16))), /allocated more than \d+ objects/);
    assert.equal(asked(ridF), 1);
    // past DAY_LEVEL_REFUSED_MS (60 s): the count's refusal is answered from what the seat kept, the other refusal is asked again
    skew = 61000;
    const again = [await get(ridC), await get(ridC), await get(ridF)];
    skew = 200000;
    again.push(await get(ridC));
    while (asked(ridF) < 2) await new Promise((r2) => setTimeout(r2, 50));   // the flaky round's second derivation, started by its ask above
    console.log('  FACTS:', JSON.stringify({ first, again, askedCounted: asked(ridC), askedFlaky: asked(ridF) }));
    for (const g of [...first, again[0], again[1], again[3]]) assert.equal(g.status, 409, 'no level, no board');
    assert.equal(again[2].status, 503, 'the refusal that may pass is derived again: not ready while it is');
    assert.equal(asked(ridC), 1, 'the refusal by the core\'s own count is the same at every try: it is not asked again for this round');
    assert.ok(again[0].ms < 1000 && again[1].ms < 1000 && again[3].ms < 1000, `a kept refusal is answered at once: ${JSON.stringify(again)}`);
    assert.equal(asked(ridF), 2, 'a refusal that may pass on a later try is asked again once its minute is over');
  } finally {
    console.log = log0; Date.now = now0;
    await seat.close();
  }
});
