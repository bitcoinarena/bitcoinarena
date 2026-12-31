// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6928 (measured 2026-12-23 on the live seats): the committee was drawn, and the page asked its hosting seat only 2.0 s later, once the federation's record had waited for its
// guardians' keys. Who hosts needs the draw alone; every stake waits for the draw AND the record, as before. The page's own code, run as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (a, b, from = 0) => { const i = PAGE.indexOf(a, from); assert.ok(i >= 0, 'in the page: ' + a); const j = PAGE.indexOf(b, i); assert.ok(j > i, 'in the page: ' + b); return PAGE.slice(i, j); };
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const FED = 'fe'.repeat(32), bytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16))), hex = (b) => Buffer.from(b).toString('hex');

function page({ known = null, pays = true } = {}) {
  let record; const recordP = new Promise((ok) => { record = (allows) => ok(new Map([[FED, { status: allows ? 'OPEN' : 'HALTED', allows: { join: allows } }]])); });
  const events = [], hoster = { ok: true };
  const window = { ARENA_LINE_HELD: false, ARENA_JOIN: null, ARENA_ROW_NODES: null, ARENA_NODES: ['n'], ARENA_FED_KEYS_OF: () => null, ARENA_VERIFY_KEPT: () => true,
    ...(known ? { ARENA_FED_LOADS: new Map([[FED, known]]) } : {}), ARENA_HOSTED_SESSION_KEY: async () => ({ pub: new Uint8Array(32), pkcs8Hex: '00' }),
    ARENA_GAMES_FULL: [{ id: 'aa', manifest: { clients: ['cc'] } }], ARENA_HANDOFF: async () => { events.push('hosting seat asked'); return hoster; } };
  const client = { roundKnown: async () => ({ ok: true }),   // kanban #8013: an honest round
    roundPays: () => pays, checkedCensusFor: () => [{ pubkey: 'k' }], namedClaims: () => true, fromHex: (x) => x, toHex: (x) => (typeof x === 'string' ? x : hex(x)), fetchDonationSet: async () => ({ ok: true }),
    federationStatuses: () => recordP, FEDERATION_ALLOWS: {}, federationSays: (s) => 'the federation is ' + s, seatEndpointsOf: () => ['https://seat'], localHostName: () => false,
    clientSettlementSignerNodes: async () => { events.push('drawn'); return { signerNodes: ['k'], agreed: 1, refused: [], derived: { committees: { game: ['k'] }, ms: { total: 1 }, headers: {}, census: { entries: [] }, beacon: {}, seats: [] } }; } };
  const ctx = vm.createContext({ window, ARENACLIENT: client, ROUND_PREP: new Map(), Map, Set, Array, Object, Number, String, Promise, Math, Error, JSON, Uint8Array, console: { log() {}, warn() {}, error() {} },
    document: { hidden: false }, pageEd25519Verify: () => true, Date, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, location: { hostname: 'x', origin: 'https://page.example' } });
  const prep = vm.runInContext(between('    // THE TAPPED ROUND HAS THE LINE', '\n      return p;\n    }\n') + '\n      return p;\n    }\n;prepRound;', ctx);
  vm.runInContext(between('    window.ARENA_HOSTED_COMMITTEE = async', '\n    };\n') + '\n    };', ctx);
  vm.runInContext(between('    window.ARENA_HOSTED_LOOK = async', '\n    };\n') + '\n    };', ctx);
  const round = { federationId: bytes(FED), gameId: 'aa', startTimeMs: 1, entryCloseMs: 2 };
  return { window, events, record, look: () => window.ARENA_HOSTED_LOOK('r1', round), signer: () => prep('r1', round, ['n']).signer };
}

test('the hosting seat is asked once the committee is drawn, while the federation\'s record is still read', async () => {
  const p = page(); const got = p.look(); await flush();
  assert.deepEqual(p.events, ['drawn', 'hosting seat asked']); assert.equal((await got).ok, true);
  assert.equal(p.window.ARENA_ROUND_DRAWN.has('r1'), true, 'its scripts can be loaded ahead from now on');
});
test('what a stake waits for is not there before the record, and a record that takes no join refuses it', async () => {
  const p = page(); let staked = false; await p.look(); const s = p.signer(); s.then(() => { staked = true; }, () => {}); await flush();
  assert.equal(staked, false); p.record(false); await assert.rejects(s, /the federation is HALTED/);
  const q = page(); await q.look(); const t = q.signer(); q.record(true); assert.ok((await t).signerNodes.length);
});
test('a federation already known to take no join: its record is waited for and refuses before the game opens; when it has opened again the game opens', async () => {
  const p = page({ known: { status: 'HALTED', allows: { join: false } } }); const got = p.look(); got.catch(() => {}); await flush(); assert.deepEqual(p.events, ['drawn']);
  p.record(false); await assert.rejects(got, /the federation is HALTED/); assert.deepEqual(p.events, ['drawn']);
  const q = page({ known: { status: 'HALTED', allows: { join: false } } }), again = q.look(); await flush(); q.record(true); assert.equal((await again).ok, true);
});
