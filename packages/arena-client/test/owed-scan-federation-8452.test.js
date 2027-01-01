// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8452: the 24 h owed scan keeps a round with the invite of the round's own federation, not the lobby's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { inviteFederationId } from '../src/federations.js';
import { pageFunction } from './page-script.js';
import { signedSeats } from './settled-signed.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const b32 = (n) => new Uint8Array(32).fill(n);
const FED_A = b32(0xa1), FED_B = b32(0xb2);
const INVITE_A = inviteForGuardians(FED_A, [{ url: 'wss://a.example/', peer: 0 }]);
const INVITE_B = inviteForGuardians(FED_B, [{ url: 'wss://b.example/', peer: 0 }]);
const now = BigInt(Date.now());
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(0x13), censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: b32(0x15), simCoreHash: b32(0x14), startTimeMs: now - 3600000n, entryCloseMs: now - 3600000n + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: FED_B,
  stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 7200000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: 10800, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)],
};
const rid = roundId(round), RID = toHex(rid), seed = b32(0x52), SEED = toHex(seed);
const key = toHex(refundKeyOf(playerFor({ ...round, id: rid }, { seed, curve: pageCurve, order: 0 }).pubkey));
const NODES = ['http://a.test', 'http://b.test'];
function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } };
}
const seats = async (url) => {
  if (url.includes('/settled')) return new Response(JSON.stringify({ rounds: [{ id: RID, madeMs: Date.now() - 60000, payouts: [key], refunds: [key] }] }), { status: 200 });
  if (url.includes('/round?id=')) return new Response(encodeRoundContract(round), { status: 200 });
  return new Response('no', { status: 404 });
};
const SCAN_FROM = '    async function findTheRoundsOwed(named) {';
const SCAN_END = "      } catch (e) { console.error('[arena] owed: ' + e.message); return []; }\n    }\n";

test('#8452: a round of federation B found by the scan of lobby A is never kept with federation A\'s invite', async () => {
  let known = false;
  const storage = memStore();
  storage.setItem('arena.seeds', JSON.stringify([{ hex: SEED }]));
  const html = readFileSync(PAGE, 'utf8');
  const a = html.indexOf(SCAN_FROM); assert.ok(a > 0);
  const b = html.indexOf(SCAN_END, a); assert.ok(b > a);
  const ARENACLIENT = { ...PL, toHex, fromHex, inviteFederationId, findOwedRounds: (ask) => PL.findOwedRounds({ ...ask, fetcher: signedSeats(seats).fetcher }) };
  const window = { ARENA_OPR_IN_PLAY: () => false, ARENA_CURVE: pageCurve, ARENA_TRACK: () => {}, ARENA_BROWSER_STORE: () => storage, ARENA_INVITE_OF: (f) => (known && f === toHex(FED_B) ? INVITE_B : null) };
  const scan = pageFunction(PAGE, ['window', 'ARENACLIENT', 'collectSeed', 'vault', 'OWED_LOOKBACK_MS', 'lookThePayout'],
    [html.slice(a, b + SCAN_END.length)], 'return findTheRoundsOwed;')(window, ARENACLIENT, () => seed, () => storage, 24 * 3600 * 1000, () => {});
  const kept = () => PL.savedCollects(storage, { seed }).filter((r) => r.roundIdHex === RID);
  const A = () => kept().map((r) => (r.invite === INVITE_A ? 'A' : r.invite === INVITE_B ? 'B' : String(r.invite)));
  await scan({ federation: INVITE_A, nodes: NODES });
  assert.deepEqual(A(), [], 'the invite of B is not known yet: nothing is kept, the next scan looks again');
  known = true; await scan({ federation: INVITE_A, nodes: NODES });
  assert.deepEqual(A(), ['B'], 'the round of federation B is kept with its own federation\'s invite');
  // a record an older page kept with the lobby's invite is written anew
  PL.saveCollect(storage, { roundIdHex: RID, round, invite: INVITE_A, nodes: NODES, seed });
  assert.deepEqual(A(), ['A']);
  await scan({ federation: INVITE_A, nodes: NODES });
  assert.deepEqual(A(), ['B']);
  // the lobby of the round's own federation, as before
  known = false; await scan({ federation: INVITE_B, nodes: NODES });
  assert.deepEqual(A(), ['B']);
});
