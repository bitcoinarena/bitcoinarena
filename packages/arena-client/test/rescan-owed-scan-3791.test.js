// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3791 (feedback #554, #555, #570): the explorer read rounds "Refunded" and Settings' Rescan named none of them - it looked only at
// the collect records this browser keeps, and the seed's scan of the seats' /settled (the one way to find a round with no record here)
// ran once at the page's load, over the last 24 h. Now the Rescan first scans the lobbies this page scanned again, as far back as a seat
// lists (7 days), and the round found is looked at with the others.
// index.html's own findTheRoundsOwed and ARENA_RESCAN, lifted, with the real findOwedRounds / saveCollect / recordsToCollect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import * as PL from '../src/page-lock.js';
import { playerFor, roundLocks } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { decodeRoundContract, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { signedSeats } from './settled-signed.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const SCAN = HTML.slice(HTML.indexOf('    const OWED_LOOKBACK_MS = 24 * 3600 * 1000;'), HTML.indexOf('    // THE SAME SCAN, ASKED BY THE LIVE HARNESS'));
const RESCAN = HTML.slice(HTML.indexOf('    window.ARENA_RESCAN = async (onStep = () => {}) => {'), HTML.indexOf('    // 6d\'S DESTINATION (24A.2)'));
// the page's own answer for a round of the wallet frame, asked for each row (kanban #5845): null here, where no pocket stands
const FRAMED_AT = HTML.indexOf('    window.ARENA_FRAMED_LOOK = async');
const FRAMED = HTML.slice(FRAMED_AT, HTML.indexOf('\n    };\n', FRAMED_AT) + '\n    };\n'.length);
// stakes whose answer never came are settled first (kanban #7781)
const UNANSWERED_AT = HTML.indexOf('    const unansweredPause = new Map();');
const UNANSWERED = HTML.slice(UNANSWERED_AT, HTML.indexOf('\n    }\n', HTML.indexOf('    async function settleTheUnanswered(')) + '\n    }\n'.length);
const CONTRACT_HEX = readFileSync(new URL('./page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];

const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  key: (i) => [...m.keys()][i], get length() { return m.size; } }; };

test('#3791 Rescan asks the seats again: a refunded round this browser keeps no record of is found, looked at and named', async () => {
  const seed = new Uint8Array(32).fill(7);
  const L = store();
  const contract = decodeRoundContract(fromHex(CONTRACT_HEX)); const id = toHex(roundId(contract));
  const mine = toHex(refundKeyOf(playerFor({ id: fromHex(id) }, { seed, curve: pageCurve }).pubkey));
  const nodes = [1, 2].map((k) => `https://n${k}`);
  // the seats list the round only after the page's load scan (it was refunded later): a round with no settlement, its lock's refund key
  let refunded = false;
  const asked = [];
  globalThis.fetch = signedSeats(async (url) => {
    asked.push(url);
    if (url.includes('/settled?')) return { ok: true, json: async () => ({ since: new URL(url).searchParams.get('since'),
      rounds: refunded ? [{ id, state: 'NONE', madeMs: String(Date.now() - 3 * 24 * 3600 * 1000), payouts: [], refunds: [mine] }] : [] }) };
    if (url.includes('/round?id=')) return { ok: true, arrayBuffer: async () => encodeRoundContract(contract).buffer.slice(0) };
    return { ok: false };
  }).fetcher;
  const window = { ARENA_CURVE: pageCurve, sessionStorage: null };
  const looked = [];
  const look = { payout: { state: 'none' }, stake: { state: 'waiting', msat: 94000n, why: 'its forfeit is not signed yet' }, owedMsat: 0n, inTabMsat: 0n, final: false };
  const BL = { ...PL, roundLocks, toHex, fromHex };
  const params = ['ARENACLIENT', 'vault', 'collectSeed', 'window', 'lookThePayout', 'crypto', 'rescanWanted', 'payoutAsking', 'payoutAskingSince',
    'keptRecords', 'withRecordPhrase', 'lookRound', 'collectNote', 'lookSaid', 'noteStakeBack', 'backKey', 'stakeBack', 'roundAsk', 'paintHistory'];
  const { scan, rescan } = pageFunction(PAGE, params, [SCAN, FRAMED, UNANSWERED, RESCAN], 'return { scan: findTheRoundsOwed, rescan: window.ARENA_RESCAN };')(
    BL, () => L, () => seed, window, () => {}, { getRandomValues: (a) => a }, false, false, 0,
    () => PL.recordsToCollect(L, { tabSeed: seed }), (r, fn) => fn(), async (r) => { looked.push(r.roundIdHex); return { look, LockClient: null }; },
    () => {}, () => 'looked', () => {}, (r) => r.roundIdHex + ':' + (Number(r.order) || 0), new Map(), () => ({}), () => {});
  // the page's load: its scan of the lobby finds nothing yet
  assert.deepEqual(await scan({ nodes, federation: 'fed1invite' }), []);
  refunded = true;
  asked.length = 0;
  const out = await rescan(() => {});
  console.log('  FACTS #3791:', JSON.stringify({ line: out.line, rows: out.rows, settledAsks: asked.filter((u) => u.includes('/settled?')).length }));
  const since = asked.filter((u) => u.includes('/settled?')).map((u) => Number(new URL(u).searchParams.get('since')));
  assert.equal(since.length, 2, 'the Rescan asks each seat of the lobby for its list again');
  assert.ok(since.every((s) => s <= Date.now() - 7 * 24 * 3600 * 1000 + 60000), 'as far back as a seat lists: 7 days');
  assert.equal(PL.savedCollects(L, { seed }).length, 1, 'the round found is kept as a record');
  assert.deepEqual(looked, [id], 'and looked at by the same Rescan');
  assert.deepEqual(out.rows.map((r) => r.text), [`Round ${id.slice(0, 8)}: 94 sat waiting - its forfeit is not signed yet`]);
  assert.equal(out.waitingMsat, '94000');
});
