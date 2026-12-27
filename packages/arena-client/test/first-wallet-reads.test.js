// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A new browser's wallet opens on the federation the games screen's check names. The check read up to eight rounds one after another, and
// its list of rounds from the first seat with no limit: one hanging seat kept it from ever asking the next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('const checkFederationsEarly = async (nodes) => {');
const CHECK = PAGE.slice(from, PAGE.indexOf('\n      };\n', from) + 9);

/** The page's check over scripted seats: `list(node, signal)` answers GET /rounds, `round(id)` gives a contract or throws. */
function games({ list, round = async (id) => ({ contract: { id, protocolVersion: 41, federationId: new Uint8Array(32), censusHeight: 1 } }) }) {
  const seen = { read: [], most: 0, open: 0, drawn: [], opened: null };
  const window = { ARENA_BROWSER_STORE: () => ({ setItem() {} }), ARENA_LEDGER_LOBBY: { nodes: [] }, ARENA_FED_KEYS_OF: () => null, ARENA_OPEN_WALLET_EARLY: (lob) => { seen.opened = lob.federation; } };
  const fed = { status: 'OPEN', invite: 'fed1invite', federation: '00'.repeat(32) };
  const ARENACLIENT = {
    fetchRound: async (id) => { seen.read.push(id); seen.most = Math.max(seen.most, ++seen.open); try { return await round(id); } finally { seen.open--; } },
    roundLocks: () => true, clientSettlementSignerNodes: async (id) => { seen.drawn.push(id); }, checkedCensusFor: () => Array(14).fill({}),
    federationStatuses: async () => new Map([[fed.federation, fed]]), pickFederation: () => fed, FEDERATION_ALLOWS: {},
    depositFederation: ({ statuses, known }) => statuses.find((f) => known(f.federation)), federationIsKnown: (id) => id === fed.federation, federationConfirmed: () => false,
  };
  const fetch = async (url, { signal } = {}) => ({ json: () => list(new URL(url).host, signal) });
  const check = vm.runInNewContext(`${CHECK}; checkFederationsEarly`, { window, ARENACLIENT, fetch, console: { log() {} }, setTimeout: (f, ms) => setTimeout(f, ms).unref(), AbortSignal, Date, Promise, Array, Number, String });
  return { check, seen, window };
}
const rows = (n, start = (i) => 1000 * i) => ({ rounds: Array.from({ length: n }, (_, i) => ({ id: `round-${i}`, phase: 'open', free: false, signerNodes: 7, startTimeMs: Date.now() + start(i) })) });
const nodes = ['http://a.test', 'http://b.test', 'http://c.test'];

test('the rounds are read side by side, four at a time, and the soonest is still drawn first', async () => {
  const { check, seen } = games({ list: async () => rows(8), round: async (id) => { await new Promise((r) => setTimeout(r, id === 'round-0' ? 40 : 5)); return { contract: { id, protocolVersion: 41, federationId: new Uint8Array(32) } }; } });
  await check(nodes);
  assert.deepEqual([seen.most, seen.read.length], [4, 8]);
  assert.deepEqual(seen.drawn, ['round-0']);
  assert.equal(seen.opened, 'fed1invite');
});

test('of two rounds that start together the one listed first is drawn first, whichever is read first', async () => {
  const { check, seen } = games({ list: async () => rows(2, () => 1000), round: async (id) => { await new Promise((r) => setTimeout(r, id === 'round-0' ? 40 : 5)); return { contract: { id, protocolVersion: 41, federationId: new Uint8Array(32) } }; } });
  await check(nodes);
  assert.deepEqual(seen.drawn, ['round-0']);
});

test('a round that cannot be read leaves the others', async () => {
  const { check, seen } = games({ list: async () => rows(3), round: async (id) => { if (id === 'round-0') throw new Error('no node holds it'); return { contract: { id, federationId: new Uint8Array(32) } }; } });
  await check(nodes);
  assert.deepEqual(seen.drawn, ['round-1']);
});

test('a seat that never lists its rounds is left for the next one', async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => { limits.push(ms); const c = new AbortController(); setTimeout(() => c.abort(new Error('timed out')), 5); return c.signal; });
  const { check, seen } = games({ list: (host, signal) => (host === 'a.test' ? new Promise((_, no) => { signal?.addEventListener('abort', () => no(signal.reason)); }) : Promise.resolve(rows(1))) });
  const done = await Promise.race([check(nodes).then(() => 'done'), new Promise((r) => setTimeout(r, 500, 'still waiting for the first seat'))]);
  assert.equal(done, 'done');
  assert.equal(seen.opened, 'fed1invite');
  assert.equal(limits[0], 10000);
});

test('the last seat asked has no limit, so a slow link still gets a list', async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => { limits.push(ms); const c = new AbortController(); setTimeout(() => c.abort(new Error('timed out')), 5); return c.signal; });
  const { check, seen } = games({ list: (host, signal) => new Promise((yes, no) => { signal?.addEventListener('abort', () => no(signal.reason)); setTimeout(yes, 40, rows(1)); }) });
  await check(nodes);
  assert.equal(seen.opened, 'fed1invite');
  assert.deepEqual(limits, [10000, 10000]);
});
