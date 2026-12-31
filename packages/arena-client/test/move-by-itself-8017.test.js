// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE MOVES MONEY BY ITSELF ONLY ON A RECORD NOBODY CAN FORGE (kanban #8017): out of a federation only when its guardians' nodes are
// known and a built-in node confirms the census its records were checked against; never into one that takes no deposits or rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from '../src/federations.js';
import { forgetCensusConfirmed } from '../src/census-known.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';    // known, its guardians' nodes listed
const B = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73';   // known, no new deposits
const B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';  // known, no new deposits, no new rounds
const UNKNOWN = 'ee'.repeat(32);
const TARGET = Array.from(TEST_FEDERATION_ID, (b) => b.toString(16).padStart(2, '0')).join('');   // known, takes deposits
const ROOT = new Uint8Array(32).fill(7), ID = 'ab'.repeat(32);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const round = (more = {}) => ({ censusRoot: ROOT, networkId: new Uint8Array(32).fill(3), stakeMsat: 1000n, ...more });
const st = (federation, status, load, more = {}) => ({ federation, status, load, invite: 'inv-' + federation.slice(0, 4), ...more });

// the built-in nodes: 'yes' names this root, 'silent' says nothing about it; a node of its own answers /network only where it runs regtest
function net(word, { ownRegtest = false } = {}) {
  globalThis.fetch = async (u) => {
    if (String(u).includes('/network?')) return { status: ownRegtest ? 409 : 404, headers: { get: () => 'application/json' }, text: async () => '' };
    return word === 'yes' ? { status: 200, text: async () => JSON.stringify({ root: hex(ROOT) }) } : { status: 404, text: async () => 'no such round' };
  };
  forgetCensusConfirmed();
}
const may = (federation, r = round()) => F.mayMoveByItself({ federation, roundId: ID, round: r, own: 'https://own.example' });

// the REAL text of the page's ARENA_EVACUATE
const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = page.indexOf('const evacuating = new Set();'), to = page.indexOf('// THE OTHER WALLETS KEPT HERE', from);
assert.ok(from > 0 && to > from, 'the text of ARENA_EVACUATE is found');
async function evacuate({ fids = [A], of = { roundIdHex: ID, round: round() }, calls = 1 }) {
  const moved = [], lines = [];
  const window = { ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: null }), ARENA_BROWSER_STORE: () => null };
  const ARENACLIENT = { ...F, ledgerFederations: () => fids, federationConfirmed: () => false,
    evacuatePlayerWallet: async (o) => { moved.push([o.from.federation, o.target.federation]); return { state: 'moved', moved: 1n, chunks: 1 }; } };
  const console_ = { log: (m) => lines.push(m), warn: (m) => lines.push(m) };
  new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'location', 'console', page.slice(from, to))(
    window, ARENACLIENT, () => new Uint8Array(32), () => ({}), { origin: 'https://own.example' }, console_);
  const all = new Map([...fids.map((f) => [f, st(f, 'DRAINING', 0.5)]), [TARGET, st(TARGET, 'OPEN', 0.1)]]);
  await Promise.all(Array.from({ length: calls }, () => window.ARENA_EVACUATE(all, of || undefined)));
  return { moved, lines };
}

test('a known federation, the census not confirmed (a forged record): no move', async () => {
  net('silent');
  assert.equal((await may(A)).ok, false);
});

test('a known federation, the census confirmed by the built-in nodes: it may move', async () => {
  net('yes');
  assert.equal((await may(A)).ok, true);
});

test('a federation whose guardians\' nodes are not known, the census confirmed: no move', async () => {
  net('yes');
  const out = await may(UNKNOWN);
  assert.equal(out.ok, false); assert.match(out.why, /guardians/);
});

test('a free round is asked too: unconfirmed, no move', async () => {
  net('silent');
  assert.equal((await may(A, round({ stakeMsat: 0n }))).ok, false);
});

test('regtest on a node that runs regtest goes as before, also without a list; a free regtest round elsewhere does not', async () => {
  const reg = (stakeMsat) => round({ networkId: NETWORK_ID_REGTEST, stakeMsat });
  net('silent', { ownRegtest: true });
  assert.equal((await may(UNKNOWN, reg(1000n))).ok, true);
  net('silent', { ownRegtest: true });
  assert.equal((await may(UNKNOWN, reg(0n))).ok, true);
  net('silent', { ownRegtest: false });
  assert.equal((await may(A, reg(0n))).ok, false);
});

test('no round named: no move', async () => {
  net('yes');
  assert.equal((await F.mayMoveByItself({ federation: A, own: 'https://own.example' })).ok, false);
});

test('B DRAINING naming B2, which takes no deposits: into A, never into B2', () => {
  const b = st(B, 'DRAINING', 0.1, { successorId: B2 });
  const target = F.safeFederation(b, [b, st(B2, 'OPEN', 0.0), st(A, 'OPEN', 0.6)]);
  assert.equal(target.federation, A);
  assert.equal(F.safeFederation(b, [b, st(B2, 'OPEN', 0.0)]), null, 'only B2 there: the notes stay');
});

test('the page\'s ARENA_EVACUATE: census not confirmed, or no round named, nothing is moved and a line says why', async () => {
  net('silent');
  let out = await evacuate({});
  assert.deepEqual(out.moved, []);
  assert.equal(out.lines.filter((l) => /not moved by itself/.test(l)).length, 1);
  net('yes');
  out = await evacuate({ of: null });
  assert.deepEqual(out.moved, []);
});

test('the page\'s ARENA_EVACUATE: a federation without a list of its guardians\' nodes is not moved out of', async () => {
  net('yes');
  const out = await evacuate({ fids: [UNKNOWN] });
  assert.deepEqual(out.moved, []);
});

test('the page\'s ARENA_EVACUATE: census confirmed, the notes are moved; two reads at once move them once', async () => {
  net('yes');
  let out = await evacuate({});
  assert.equal(out.moved.length, 1); assert.equal(out.moved[0][0], A);
  net('yes');
  out = await evacuate({ calls: 2 });
  assert.equal(out.moved.length, 1, 'the second read finds the move running');
});

test('the page\'s ARENA_EVACUATE: the nodes are asked once per call, not once per federation', async () => {
  net('silent');
  const asked = [], under = globalThis.fetch;
  globalThis.fetch = async (u, o) => { asked.push(String(u)); return under(u, o); };
  await evacuate({ fids: [A, B] });
  assert.equal(asked.filter((u) => u.includes('/census?')).length, new Set(asked).size);
});

// THE MOVE AT A JOIN (successionMove, the page's own text): the same question as ARENA_EVACUATE puts, before anything is moved.
async function succession(answer) {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const from = page.indexOf('const successionMove = async () => {'), to = page.indexOf('let coversHere = false;', from);
  assert.ok(from > 0 && to > from, 'successionMove is in the page');
  const moved = [], asked = [], lines = [], steps = [];
  const here = hex(TEST_FEDERATION_ID), olds = [A, UNKNOWN];
  const ARENACLIENT = {
    checkedCensusFor: () => ({ ok: true }), ledgerFederations: () => olds, fromHex: (h) => h,
    federationStatus: async ({ federationIdHex }) => federationIdHex === here ? { status: 'OPEN', federation: here }
      : { status: 'DRAINING', successorId: here, invite: 'inv', federation: federationIdHex },
    mayMoveByItself: async (q) => { asked.push(q); return answer(q.federation); },
    migratePlayerWallet: async (q) => { moved.push(q.round.federationId); return { moved: 1n, chunks: 1, state: 'done' }; },
  };
  const window = { ARENA_VERIFY_KEPT: () => true, ARENA_FED_KEYS_OF: () => null };
  const named = { round: { federationId: TEST_FEDERATION_ID, censusRoot: ROOT, censusHeight: 1 }, roundIdHex: ID, nodes: [], federation: 'inv-here' };
  const said = { warn: (l) => lines.push(l), log: () => {} };
  const run = new Function('ARENACLIENT', 'window', 'named', 'vault', 'wasm', 'seed', 'entryBuilt', 'onStep', 'console', 'location',
    `${page.slice(from, to)}\n return successionMove;`)(ARENACLIENT, window, named, () => ({}), {}, 's', Promise.resolve(),
    (s) => steps.push(s), said, { origin: 'https://own.example' });
  await run();
  return { moved, asked, lines };
}

test('the page\'s successionMove: refused, nothing is moved, a line each, the next federation is still asked, the join goes on', async () => {
  const out = await succession(() => ({ ok: false, why: 'the census was not confirmed' }));
  assert.deepEqual(out.moved, []);
  assert.deepEqual(out.asked.map((q) => q.federation), [A, UNKNOWN]);
  assert.equal(out.lines.filter((l) => /not moved by itself: the census was not confirmed/.test(l)).length, 2);
});

test('the page\'s successionMove: allowed for one of two, only that one is moved; asked with this round and one answer kept per run', async () => {
  const out = await succession((f) => (f === A ? { ok: true } : { ok: false, why: 'unknown' }));
  assert.deepEqual(out.moved, [A]);
  assert.equal(out.asked[0].roundId, ID); assert.equal(out.asked[0].round.censusRoot, ROOT); assert.equal(out.asked[0].own, 'https://own.example');
  assert.ok(out.asked[0].asked && out.asked[0].asked === out.asked[1].asked, 'one asked object per run');
});

test('a federation held by its guardians\' newer word is said in words where join and deposit stop; an OPEN one says nothing', () => {
  const held = { status: 'OPEN', heldBy: 'HALTED', allows: { deposit: false, join: false, withdraw: true } };
  assert.match(F.heldSays(held), /says HALTED: no deposit and no join/);
  assert.equal(F.heldSays({ status: 'OPEN' }), ''); assert.equal(F.heldSays(null), '');
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.equal(page.split('ARENACLIENT.heldSays(').length - 1, 3, 'the join, the deposit and the note in Settings');
});
