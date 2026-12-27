// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6050, from the TLC traces H2, H3 and K1 of spec/tla/protocol-activation, against the page as #6051 and #6052 left it: its own statements, run.
//   P2: of the open rounds of a game, only those of a version its census lists are offered for a stake
//   P3b: money is moved ahead, with no press, only for a round the page offers
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { versionTakesStake } from '../src/handoff.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from.slice(0, 50)); return PAGE.slice(a, b + to.length); };
const V12 = '12'.repeat(32), V15 = '15'.repeat(32), FED = 'aa'.repeat(32);
const row = (gid, inMs) => ({ id: gid, joinable: true, free: false, entryCloseMs: Date.now() + inMs, contract: { gameId: fromHex(gid), federationId: fromHex(FED), stakeMsat: 100000n } });
const listing = (listed) => ({ toHex, versionTakesStake: (id) => versionTakesStake(id, { listed: listed.includes(id) }), seatedCensusFor: () => null, roundTakesStake: (c) => versionTakesStake(toHex(c.gameId), { listed: listed.includes(toHex(c.gameId)) }) });

test('#6050 P2: an unlisted newer version is not offered, the listed one with open rounds is; listed, both are', () => {
  const src = cut('const openRows = () =>', '// kanban #6051: an unlisted version is never offered for a stake').replace(/\/\/[^\n]*$/, '');
  const open = (C) => new Function('window', 'ARENACLIENT', 'ids', 'id', 'rowHosted', 'tileFrames', 'framesOf', 'freeOffered', 'left', 'market', `${src}\nreturn openRows();`)(
    { ARENA_LOBBY_ROWS: [row(V15, 60000), row(V12, 60000)] }, C, new Set([V12, V15]), V15, () => true, false, () => true, false, new Set(), false).map((r) => r.id);
  assert.deepEqual(open(listing([V12])), [V12]);
  assert.deepEqual(open(listing([V12, V15])), [V15, V12]);
});

test('#6050 P3b: with only an unlisted version\'s rounds open, no money is moved ahead', async () => {
  const from = PAGE.indexOf('    window.ARENA_PREPARE_FUNDS = async () => {'), src = PAGE.slice(from, PAGE.indexOf('    window.ARENA_PAINT_CONFIRMED', from));
  const run = async (C) => {
    const moved = [];
    const w = { sessionStorage: { getItem: () => 'x' }, ARENA_LOBBY_ROWS: [row(V15, 60000)], ARENA_WALLET_BALANCE: { parts: [{ federation: 'bb'.repeat(32), sats: 3000 }] }, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
      ARENA_INVITE_OF: () => 'inv', ARENA_ROW_NODES: () => [], ARENA_COMMITTEE_SEATS: async () => [], ARENA_EXCHANGE_INTO: async (o) => { moved.push(o.to); return { ok: true, msat: 1n, from: 'b', ms: 1 }; } };
    new Function('window', 'ARENACLIENT', 'console', src)(w, { ...C, tabSeed: () => new Uint8Array(32), federationIsKnown: () => true }, { log() {}, warn() {} });
    await w.ARENA_PREPARE_FUNDS(); return moved;
  };
  assert.deepEqual(await run(listing([])), [], 'nothing moves for a round the page refuses');
  assert.deepEqual(await run(listing([V15])), [FED], 'control: it moves for one it offers');
});
