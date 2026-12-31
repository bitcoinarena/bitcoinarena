// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /rounds?with=contracts (kanban #5990): the contracts of the rounds open for entry and their series' lines beside the list, the soonest first and bounded; whoever does not ask for them
// gets today's answer to the byte, and nothing in it is another round's contract or another series' line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { seriesTemplate, seriesIndexAt, seriesId } from '../../arena-protocol/src/series.js';
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { parseSeriesLine } from '../src/series-line.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const NOW = 1790600000000, b32 = (n) => new Uint8Array(32).fill(n);
const base = (nodes) => ({ networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes });

test('#5990 the contracts and the series\' lines come with the list when asked for, each what its row names, and today\'s answer stays as it is', async () => {
  const first = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, now: () => NOW }), nodes = [first.round.pubkey]; await first.close();
  const k0 = seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1, series = [0, 1, 2, 3].map((j) => seriesTemplate(base(nodes), k0 + j));
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, series });
  try {
    const get = async (q) => { const r = await fetch(`http://127.0.0.1:${s.port}/rounds${q}`); assert.equal(r.status, 200); return r.text(); };
    const q = `?next=8&compact=1&games=${toHex(NEXTBLOCK_GAME_ID)}`, plain = await get(q), along = await get(`${q}&with=contracts`), a = JSON.parse(along), p = JSON.parse(plain);
    assert.equal(p.contracts, undefined); assert.equal(await get(q), plain, 'the same answer after somebody asked for more'); assert.equal(await get(`${q}&with=x`), plain, 'a word it does not know'); assert.deepEqual({ ...a, contracts: undefined, series: undefined }, { ...p, contracts: undefined, series: undefined });
    const ids = Object.keys(a.contracts), open = a.rounds.filter((r) => Number(r.entryCloseMs) > NOW).sort((x, y) => Number(x.entryCloseMs) - Number(y.entryCloseMs)).map((r) => r.id);
    assert.ok(open.length > 0); assert.ok(ids.length > 0 && ids.length <= 48); assert.deepEqual([...ids].sort(), open.slice(0, ids.length).sort(), 'the soonest open ones'); assert.ok(along.length - plain.length < 200 * 1024, `${along.length - plain.length} bytes more`);
    for (const id of ids) {
      const bytes = Buffer.from(a.contracts[id], 'base64'), c = decodeRoundContract(new Uint8Array(bytes)); assert.equal(toHex(roundId(c)), id);
      assert.deepEqual(bytes, Buffer.from(await (await fetch(`http://127.0.0.1:${s.port}/round?id=${id}`)).arrayBuffer()), 'as GET /round hands it');
      const sid = toHex(c.seriesId); assert.equal(a.series[sid], await (await fetch(`http://127.0.0.1:${s.port}/series-template?id=${sid}`)).text(), 'as GET /series-template hands it'); assert.equal(toHex(seriesId(parseSeriesLine(a.series[sid]))), sid);
    }
    // a round this seat cannot read any more costs its own place, not the list; a store that fails altogether means today's answer
    const real = s.round.get.bind(s.round), broken = open[0], other = `?next=9&compact=1&games=${toHex(NEXTBLOCK_GAME_ID)}`;
    s.round.get = (id) => { const row = real(id); return row && toHex(new Uint8Array(id)) === broken ? { ...row, contract: Buffer.from([1, 2, 3]) } : row; };
    const b = JSON.parse(await get(`${other}&with=contracts`)); assert.ok(b.rounds.some((r) => r.id === broken)); assert.equal(b.contracts[broken], undefined); assert.ok(Object.keys(b.contracts).length > 0);
    s.round.get = () => { throw new Error('the store'); }; const c = JSON.parse(await get(`?next=7&compact=1&games=${toHex(NEXTBLOCK_GAME_ID)}&with=contracts`)); assert.ok(c.rounds.length > 0); assert.deepEqual(c.contracts || {}, {});
  } finally { await s.close(); }
});
