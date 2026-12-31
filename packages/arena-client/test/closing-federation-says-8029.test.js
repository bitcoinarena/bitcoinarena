// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PLAYER IS TOLD TO MOVE SATS OUT OF A CLOSING FEDERATION THE PAGE DOES NOT EMPTY BY ITSELF (kanban #8029): one line in the wallet with a
// button that opens the move by hand, or the withdraw where no other federation takes the money.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from '../src/federations.js';
import { movePlayerWallet, rememberedInvite } from '../src/page-lock.js';
import { forgetCensusConfirmed } from '../src/census-known.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { federationIsKnown } from '../../arena-protocol/src/known-federations.js';
import { buildFederationRecord, encodeFederationRecord, joinSignedRecord } from '../../arena-protocol/src/federation-record.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';

const A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';    // known, its guardians' nodes listed
const UNKNOWN = 'ee'.repeat(32), UNKNOWN2 = 'dd'.repeat(32);
const TARGET = Array.from(TEST_FEDERATION_ID, (b) => b.toString(16).padStart(2, '0')).join('');   // known, takes deposits
const ROOT = new Uint8Array(32).fill(7), ID = 'ab'.repeat(32);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const round = { censusRoot: ROOT, networkId: new Uint8Array(32).fill(3), stakeMsat: 1000n };
const st = (federation, status, load) => ({ federation, status, load, invite: 'inv-' + federation.slice(0, 4) });

// the built-in nodes name this round's census root
let confirmed = true;
function net() {
  globalThis.fetch = async (u) => (!confirmed ? { status: 404, headers: { get: () => 'application/json' }, text: async () => 'no such round' } : String(u).includes('/network?') ? { status: 404, headers: { get: () => 'application/json' }, text: async () => '' }
    : { status: 200, text: async () => JSON.stringify({ root: hex(ROOT) }) });
  forgetCensusConfirmed();
}

// the REAL text of the page: ARENA_EVACUATE and the painter
const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => {
  const from = page.indexOf(a), to = page.indexOf(b, from);
  assert.ok(from > 0 && to > from, 'the page has the text from ' + a);
  return page.slice(from, to);
};

function dom() {
  const byId = new Map();
  const el = () => ({ id: '', children: [], textContent: '', append(...c) { this.children.push(...c); }, after(x) { byId.set(x.id, x); }, remove() { byId.delete(this.id); } });
  const line = el(); byId.set('arena-balance-line', line);
  return { byId, document: { getElementById: (id) => byId.get(id) || null, createElement: el } };
}

function wallet({ parts, pocket = false }) {
  const { byId, document } = dom(), moved = [], opened = [], handed = [];
  const window = { ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: null }), ARENA_BROWSER_STORE: () => null,
    ARENA_WALLET_BALANCE: { parts }, ARENA_POCKET: pocket ? {} : null, ArenaText: { say: (e, s) => { e.textContent = s; } },
    ARENA_OPEN_MOVE: (from) => { handed.push(from); opened.push('move'); } };
  const ARENACLIENT = { ...F, ledgerFederations: () => parts.map((p) => p.federation), federationConfirmed: () => false, MIGRATE_DUST_MSAT: 10000n,
    evacuatePlayerWallet: async (o) => { moved.push(o.from.federation); return { state: 'moved', moved: 1n, chunks: 1 }; } };
  const quiet = { log: () => {}, warn: () => {} };
  new Function('window', 'document', 'ARENACLIENT', 'openMoney', cut('window.ARENA_PAINT_STAYS = ', '// THE WHOLE READ AFTER A POCKET'))(
    window, document, ARENACLIENT, (which, say, opts) => { handed.push(opts && opts.from); opened.push(which); });
  new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'location', 'console', cut('const evacuating = new Set();', '// THE OTHER WALLETS KEPT HERE'))(
    window, ARENACLIENT, () => new Uint8Array(32), () => ({}), { origin: 'https://own.example' }, quiet);
  const read = async (statuses) => { net(); await window.ARENA_EVACUATE(new Map(statuses.map((s) => [s.federation, s])), { roundIdHex: ID, round }); };
  const shown = () => { const box = byId.get('arena-stays'); return box ? { words: box.children[0].textContent, button: box.children[1] } : null; };
  return { window, moved, opened, handed, read, shown };
}
const open = st(TARGET, 'OPEN', 0.1);

test('a DRAINING federation the page has no list for, 500 sat: one line and a Move button that opens the move', async () => {
  const w = wallet({ parts: [{ federation: UNKNOWN, sats: 500 }] });
  await w.read([st(UNKNOWN, 'DRAINING', 0.5), open]);
  assert.deepEqual(w.moved, []);
  assert.deepEqual(w.window.ARENA_STAYS.get(UNKNOWN), { status: 'DRAINING', why: 'unknown' });
  assert.equal(w.shown().words, '500 sat are in federation eeeeeeee, which is closing. Move them to another federation.');
  assert.equal(w.shown().button.textContent, 'Move');
  w.shown().button.onclick({ stopPropagation: () => {} });
  assert.deepEqual(w.opened, ['move']);
});

test('a listed federation the page moves: nothing shown', async () => {
  const w = wallet({ parts: [{ federation: A, sats: 500 }] });
  await w.read([st(A, 'DRAINING', 0.5), open]);
  assert.deepEqual(w.moved, [A]);
  assert.equal(w.shown(), null);
});

test('no other federation takes the money: other words and a Withdraw button; once one does, the page moves it and the line goes', async () => {
  const w = wallet({ parts: [{ federation: A, sats: 500 }] });
  await w.read([st(A, 'CLOSED', 0.5)]);
  assert.deepEqual(w.window.ARENA_STAYS.get(A), { status: 'CLOSED', why: 'no-target' });
  assert.equal(w.shown().words, '500 sat are in federation 337ae01a, which is closing. No other federation takes them now; withdraw them or look again later.');
  assert.equal(w.shown().button.textContent, 'Withdraw');
  w.shown().button.onclick({ stopPropagation: () => {} });
  assert.deepEqual(w.opened, ['withdraw']);
  await w.read([st(A, 'CLOSED', 0.5), open]);
  assert.deepEqual(w.moved, [A]);
  assert.equal(w.shown(), null);
});

test('nothing there, or 5 sat: nothing shown', async () => {
  for (const sats of [0, 5]) {
    const w = wallet({ parts: [{ federation: UNKNOWN, sats }] });
    await w.read([st(UNKNOWN, 'DRAINING', 0.5), open]);
    assert.equal(w.shown(), null, sats + ' sat');
  }
});

test('moved by hand, the balance read again: the line goes away; the painted balance calls the painter', async () => {
  const parts = [{ federation: UNKNOWN, sats: 500 }];
  const w = wallet({ parts });
  await w.read([st(UNKNOWN, 'CRITICAL', 0.5), open]);
  assert.ok(w.shown());
  parts[0].sats = 0; w.window.ARENA_PAINT_STAYS();
  assert.equal(w.shown(), null);
  assert.match(cut('function paintMoney() {', '// ONE DEPOSIT AND ONE WITHDRAW FOR EVERY GAME'), /window\.ARENA_PAINT_STAYS\(\)/);
});

test('the federation is OPEN again: taken off', async () => {
  const w = wallet({ parts: [{ federation: UNKNOWN, sats: 500 }] });
  await w.read([st(UNKNOWN, 'DRAINING', 0.5), open]);
  assert.ok(w.shown());
  await w.read([st(UNKNOWN, 'OPEN', 0.5), open]);
  assert.equal(w.window.ARENA_STAYS.size, 0);
  assert.equal(w.shown(), null);
});

test('two such federations: the one with the most sats, and 1 more', async () => {
  const w = wallet({ parts: [{ federation: UNKNOWN, sats: 20 }, { federation: UNKNOWN2, sats: 1500 }] });
  await w.read([st(UNKNOWN, 'DRAINING', 0.5), st(UNKNOWN2, 'DRAINING', 0.5), open]);
  assert.match(w.shown().words, /^1,500 sat are in federation dddddddd, .* \(and 1 more\)$/);
});

test('in pocket mode nothing is shown', async () => {
  const w = wallet({ parts: [{ federation: UNKNOWN, sats: 500 }], pocket: true });
  await w.read([st(UNKNOWN, 'DRAINING', 0.5), open]);
  assert.equal(w.shown(), null);
});

test('the census is not confirmed: nobody is told to move sats on one node\'s word, neither out of an unlisted federation nor out of a listed one', async () => {
  confirmed = false;
  try {
    const w = wallet({ parts: [{ federation: UNKNOWN, sats: 500 }, { federation: A, sats: 700 }] });
    await w.read([st(UNKNOWN, 'DRAINING', 0.5), st(A, 'DRAINING', 0.5), open]);
    assert.equal(w.shown(), null);
    assert.deepEqual(w.moved, []);
  } finally { confirmed = true; }
});

// MOVE OPENS WITH A TARGET THE PLAYER'S MONEY MAY GO INTO (kanban #8045)
const B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';   // listed, takes no deposits and no new rounds
const bytes = (n, l = 32) => new Uint8Array(l).fill(n), X = hex(bytes(0xee)), EVIL = hex(bytes(0x66));
const jsx = readFileSync(new URL('../../arena-web/src/arena/MovePanel.jsx', import.meta.url), 'utf8');
const Panel = new Function('React', jsx.slice(jsx.indexOf('export class MovePanel'), jsx.indexOf('  async read(from)')).replace('export ', '') + '}; return MovePanel;')({ Component: class { constructor(p) { this.props = p; } } });
// what the Move window has chosen when it opens: the page's own openMove, the window's own constructor
function preset(loads, parts, from) {
  let props; const el = { classList: { add() {} }, querySelector: () => ({}) };
  const window = { ARENA_TRACK() {}, ArenaText: { say() {} }, ARENA_WALLET_BALANCE: { parts }, ARENA_FED_LOADS: loads, ARENA_BROWSER_STORE: () => null, ArenaMove: { open: (_, o) => { props = o; } } };
  new Function('window', 'document', 'walletSeed', 'ARENACLIENT', cut('function openMove(', 'window.ARENA_OPEN_MOVE = openMove;') + '\nopenMove(' + JSON.stringify(from) + ');')(window, { getElementById: () => el }, () => bytes(1), F);
  return new Panel(props).state;
}
const statusMap = (...all) => new Map(all.map((s) => [s.federation, s]));
const fed = (federation, status, more = {}) => ({ federation, status, invite: 'inv-' + federation.slice(0, 4), ...more });

test('the preset target is not the federation one bonded stranger signed for itself and a seat lists first', async () => {
  const census = [0x66].map((n) => ({ pubkey: bytes(n), advert: { guardianOf: [{ federationId: bytes(0x66), guardianKey: bytes(n, 33) }] } }));
  const invite = inviteForGuardians(bytes(0x66), [{ url: 'wss://g0.example/', peer: 0 }]);
  const record = buildFederationRecord({ federationId: bytes(0x66), networkId: NETWORK_ID_TESTNET4, invite, nominal: 1, height: 100,
    guardians: [{ peerKey: bytes(0x66, 33), nodePubkey: bytes(0x66), operatorId: 'op', bondTxid: bytes(0x66), bondVout: 0, endpoint: 'https://n.example', bondSats: 100000n }] });
  const signed = hex(joinSignedRecord(encodeFederationRecord(record), [{ nodePubkey: bytes(0x66), signature: bytes(0x66, 64) }]));
  const all = await F.federationStatuses({ nodes: ['https://s.example'], census, verify: () => true, censusHeight: 100,
    fetcher: async () => new Response(JSON.stringify({ federations: [{ federation: EVIL, record: signed }] }), { status: 200 }) });
  assert.equal(all.get(EVIL).status, 'OPEN', 'setup: the record stands');
  all.set(X, fed(X, 'DRAINING'));
  all.set(A, fed(A, 'OPEN', { load: 0.1, allows: F.FEDERATION_ALLOWS.OPEN }));
  const s = preset(all, [{ federation: X, sats: 500 }]);
  assert.equal(s.from, X);
  assert.equal(s.to, A);
});

test('nor a listed one that takes no deposits', () => {
  const s = preset(statusMap(fed(B2, 'OPEN'), fed(A, 'OPEN'), fed(X, 'DRAINING')), [{ federation: X, sats: 500 }]);
  assert.equal(s.to, A);
});

test('nor a listed one whose record says it covers nothing (cap 0)', () => {
  const s = preset(statusMap(fed(A, 'OPEN', { exposureCapSats: '0' }), fed(X, 'DRAINING')), [{ federation: X, sats: 500 }]);
  assert.equal(s.to, '');
});

test('two that may take it: the lower load first, whatever the order of the statuses; equal loads by id', () => {
  const low = fed(TARGET, 'OPEN', { load: 0.1 }), high = fed(A, 'OPEN', { load: 0.5 }), x = fed(X, 'DRAINING');
  for (const all of [statusMap(low, high, x), statusMap(high, low, x)]) assert.equal(preset(all, [{ federation: X, sats: 500 }]).to, TARGET);
  const ids = [A, TARGET].sort(), same = [fed(A, 'OPEN'), fed(TARGET, 'OPEN')];
  for (const list of [same, [...same].reverse()]) assert.deepEqual(F.moveTargets(X, list, { known: federationIsKnown }).map((f) => f.federation), ids);
  assert.deepEqual(F.moveTargets(A, [low, high], { known: federationIsKnown }).map((f) => f.federation), [TARGET]);
});

test('nothing may take it: To is empty', () => {
  const s = preset(statusMap(fed(B2, 'OPEN'), fed(EVIL, 'OPEN'), fed(A, 'CLOSED')), [{ federation: A, sats: 500 }]);
  assert.equal(s.from, A);
  assert.equal(s.to, '');
});

test('the line\'s button hands its federation on, to Move and to Withdraw', async () => {
  const move = wallet({ parts: [{ federation: UNKNOWN, sats: 500 }, { federation: TARGET, sats: 9000 }] });
  await move.read([st(UNKNOWN, 'DRAINING', 0.5), open]);
  move.shown().button.onclick({ stopPropagation: () => {} });
  assert.deepEqual(move.handed, [UNKNOWN]);
  const out = wallet({ parts: [{ federation: A, sats: 500 }] });
  await out.read([st(A, 'CLOSED', 0.5)]);
  out.shown().button.onclick({ stopPropagation: () => {} });
  assert.deepEqual(out.handed, [A]);
});

test('the line and the window mean the same federation when another one holds more; the wallet\'s own Move keeps the fullest', () => {
  const all = statusMap(fed(A, 'OPEN'), fed(X, 'DRAINING')), parts = [{ federation: A, sats: 9000 }, { federation: X, sats: 500 }];
  const s = preset(all, parts, X);
  assert.deepEqual([s.from, s.to], [X, A]);
  assert.equal(preset(all, parts).from, A);
  assert.equal(preset(statusMap(fed(A, 'OPEN'), fed(X, 'HALTED')), parts, X).from, A, 'one that cannot be moved out of: as today');
});

test('Withdraw of the line: the closing federation, not the one that holds most; one that cannot pay out: as today', () => {
  const statuses = [fed(B2, 'OPEN'), fed(A, 'CLOSED')], parts = [{ federation: B2, sats: 9000 }, { federation: A, sats: 500 }];
  const pick = (from, st = statuses, p = parts) => F.withdrawFederation({ lobbyInvite: 'l', parts: p, statuses: st, from }).federation;
  assert.equal(F.safeFederation(statuses[1], statuses, { known: federationIsKnown }), null, 'setup: no target');
  assert.equal(pick(A), A);
  assert.equal(pick(A.toUpperCase()), A);
  assert.equal(pick(), B2);
  assert.equal(pick(A, [fed(B2, 'OPEN'), fed(A, 'HALTED')]), B2, 'no withdraw allowed');
  assert.equal(pick(A, statuses, [{ federation: B2, sats: 9000 }, { federation: A, sats: 0 }]), B2, 'no sats');
  assert.equal(pick(A, [fed(B2, 'OPEN'), fed(A, 'CLOSED', { invite: null })]), B2, 'no invite');
});

test('the page hands the line\'s federation from openMoney to the withdraw\'s own pick', () => {
  let asked;
  const window = { ARENA_TRACK: () => {}, ARENA_WALLET_BALANCE: { parts: [] } };
  const openMoney = new Function('window', 'document', 'moneyContext', 'sessionStorage', cut('function openMoney(which,', '      // A WITHDRAW FROM THE GAMES SCREEN') + 'return ctx; }\nreturn openMoney;')(
    window, {}, (which, seatRound, from) => { asked = from; return { ok: true }; }, { getItem: () => null }); // no pocket mark: a plain wallet tab
  openMoney('withdraw', () => {}, { overlay: true, from: A });
  assert.equal(asked, A);
  const line = cut('const out = which === \'withdraw\'', 'const held = ');
  let got;
  new Function('window', 'ARENACLIENT', 'which', 'lob', 'statuses', 'from', line)(window, { withdrawFederation: (o) => { got = o.from; } }, 'withdraw', {}, [], A);
  assert.equal(got, A);
});

// THE TARGET IS ASKED AGAIN AT THE PRESS (kanban #8045): the Move window keeps the list from its opening, and a federation may close under it
const closing = (status, more = {}) => ({ federation: UNKNOWN, status, load: 0.1, invite: 'inv-from', allows: F.FEDERATION_ALLOWS[status], exposureCapSats: '1000', ...more });
const targetAs = (status, more = {}) => ({ federation: TARGET, status, load: 0.1, invite: 'inv-target', allows: F.FEDERATION_ALLOWS[status], exposureCapSats: '1000', ...more });
function pressMove({ atPress, check, waitMs, ageMs = 0 } = {}) {
  const moved = [], waits = []; let props = null;
  const box = { classList: { add() {}, remove() {} }, querySelector: () => ({}) };
  const window = { ARENA_TRACK() {}, ArenaText: { say() {} }, ARENA_WALLET_BALANCE: { parts: [{ federation: UNKNOWN, sats: 500 }] },
    ARENA_FED_LOADS: statusMap(closing('DRAINING'), targetAs('OPEN')), ARENA_FED_STATUS_AT: Date.now() - ageMs, ARENA_BROWSER_STORE: () => null,
    ArenaMove: { open: (b, p) => { props = p; } }, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: null }), ARENA_MONEY_OUT: (f) => f() };
  const C = { ...F, federationConfirmed: () => false, movePlayerWallet: async (o) => { moved.push({ to: o.to, from: o.from }); return { ok: true, movedMsat: 1n }; } };
  const timer = (fn, ms) => { waits.push(ms); return setTimeout(fn, waitMs === undefined ? ms : waitMs); };
  new Function('window', 'document', 'ARENACLIENT', 'walletSeed', 'vault', 'paintHistory', 'setTimeout', 'sessionStorage',
    cut('function openMove(asked) {', 'window.ARENA_OPEN_MOVE = openMove;') + '\nreturn openMove;')(
    window, { getElementById: () => box }, C, () => new Uint8Array(32), () => ({}), () => {}, timer, { getItem: () => null })(UNKNOWN); // no pocket mark: a plain wallet tab
  assert.equal(props.feds.find((f) => f.to).id, TARGET, 'at the opening the target is good');
  if (atPress) window.ARENA_FED_LOADS = statusMap(...atPress);
  if (check) window.ARENA_CHECK_FEDERATIONS = () => check(window);
  const press = () => props.move({ from: UNKNOWN, to: TARGET, amountMsat: null, onStep() {} });
  return { moved, waits, press, window };
}
const NO_TARGET = 'that federation takes no money now. Choose another.';   // the panel says "Nothing was moved: " before it

for (const [name, now] of [['turns DRAINING', targetAs('DRAINING')], ['takes no deposits', targetAs('OPEN', { allows: { ...F.FEDERATION_ALLOWS.OPEN, deposit: false } })], ['has no record any more', null]]) {
  test(`#8045 the target ${name} while the Move window is open: no money goes there`, async () => {
    const w = pressMove({ atPress: [closing('DRAINING'), now].filter(Boolean) });
    assert.deepEqual(await w.press(), { ok: false, why: NO_TARGET });
    assert.deepEqual(w.moved, []);
  });
}

test('#8045 the press reads the federations again first: what it brings decides, and its invites are used', async () => {
  const bad = pressMove({ check: async (win) => { win.ARENA_FED_LOADS = statusMap(closing('DRAINING'), targetAs('CLOSED')); } });
  assert.deepEqual(await bad.press(), { ok: false, why: NO_TARGET });
  assert.deepEqual(bad.moved, []);
  const good = pressMove({ check: async (win) => { win.ARENA_FED_LOADS = statusMap(closing('DRAINING', { invite: 'inv-from-2' }), targetAs('OPEN', { invite: 'inv-target-2' })); } });
  assert.equal((await good.press()).ok, true);
  assert.deepEqual(good.moved, [{ to: { federation: TARGET, invite: 'inv-target-2' }, from: { federation: UNKNOWN, invite: 'inv-from-2' } }]);
  assert.ok(good.waits.includes(15000), 'the read is waited for 15 s at most');
});

test('#8045 the federation to move from is HALTED at the press: nothing is sent', async () => {
  const w = pressMove({ atPress: [closing('HALTED'), targetAs('OPEN')] });
  assert.deepEqual(await w.press(), { ok: false, why: 'this federation cannot send now.' });
  assert.deepEqual(w.moved, []);
});

test('#8045 a read that throws or does not come in time is not fatal: the last list decides', async () => {
  const thrown = pressMove({ check: async () => { throw new Error('no node answered'); } });
  assert.equal((await thrown.press()).ok, true);
  assert.equal(thrown.moved.length, 1);
  const slow = pressMove({ check: () => new Promise(() => {}), waitMs: 5 });
  assert.equal((await slow.press()).ok, true);
  assert.equal(slow.moved.length, 1);
  const thrownBad = pressMove({ atPress: [closing('DRAINING'), targetAs('DRAINING')], check: async () => { throw new Error('no node answered'); } });
  assert.deepEqual(await thrownBad.press(), { ok: false, why: NO_TARGET });
});

// THE PRESS ASKS THE SEATS ITSELF (kanban #8045): the page's own read and its own question, not a stub for them
const realRead = () => cut('const checkFederationsEarly = async (nodes) => {', "// EVERY FEDERATION'S FUNDS, SUMMED") + '\n' + cut('window.ARENA_CHECK_FEDERATIONS = ', 'window.ARENA_OPEN_WALLET_EARLY = function');
// the seats answer once `answer()` is called, and by then the target is HALTED; `open()` is the question the wallet window's opening asks
function realPress({ ageMs }) {
  const w = pressMove({ ageMs }), asked = [];
  let answer; const seats = new Promise((r) => { answer = r; });
  const C = { ...F, fetchRound: async () => ({ contract: { federationId: TEST_FEDERATION_ID, censusHeight: 1 } }), roundLocks: () => true, clientSettlementSignerNodes: async () => {},
    checkedCensusFor: () => [{}], federationStatuses: async () => statusMap(closing('DRAINING'), targetAs('HALTED')) };
  const fetchStub = async (u) => { asked.push(String(u)); await seats; return { json: async () => ({ rounds: [{ id: ID, phase: 'open', free: false, signerNodes: 7, startTimeMs: Date.now() + 1000 }] }) }; };
  Object.assign(w.window, { ARENA_LEDGER_LOBBY: { federation: TARGET }, ARENA_FED_TRIED: true, ARENA_FED_KEYS_OF: () => null });
  new Function('window', 'fetch', 'testnet', 'named', 'ARENACLIENT', 'setTimeout', 'console', realRead())(
    w.window, fetchStub, null, { nodes: ['http://n1'] }, C, (f, ms) => setTimeout(f, ms).unref(), { log() {} });
  return { ...w, asked, answer, open: () => w.window.ARENA_CHECK_FEDERATIONS() };
}
for (const [name, ageMs] of [['10 min', 600000], ['100 s', 100000]])
  test(`#8045 the list is ${name} old, no read running: the press asks the seats, and what they say decides`, async () => {
    const w = realPress({ ageMs }); w.answer();
    assert.deepEqual(await w.press(), { ok: false, why: NO_TARGET });
    assert.equal(w.asked.length, 1);
    assert.deepEqual(w.moved, []);
  });

test('#8045 a read is running at the press: the press waits for it, and no money goes where it says HALTED', async () => {
  const w = realPress({ ageMs: 600000 });
  const running = w.open();
  const pressed = w.press(); w.answer();
  assert.deepEqual(await pressed, { ok: false, why: NO_TARGET });
  assert.deepEqual(w.moved, []);
  assert.equal(w.asked.length, 1, 'one read: the running one is waited for');
  await running;
});

const NOT_CHECKED = 'the federations could not be checked just now. Try again in a moment.';
test('#8045 no read ends at the press and the list is 10 min old: nothing is moved', async () => {
  for (const o of [{ check: () => new Promise(() => {}), waitMs: 5 }, { check: async () => { throw new Error('no node answered'); } }, { check: async () => {} }]) {
    const w = pressMove({ ageMs: 600000, ...o });
    assert.deepEqual(await w.press(), { ok: false, why: NOT_CHECKED });
    assert.deepEqual(w.moved, []);
  }
});

test('#8045 no read ends at the press and the list is 30 s old: judged by that list', async () => {
  const w = pressMove({ ageMs: 30000, check: () => new Promise(() => {}), waitMs: 5 });
  assert.equal((await w.press()).ok, true);
  assert.equal(w.moved.length, 1);
});

// WITHDRAW OPENS ALTHOUGH NO FEDERATION TAKES DEPOSITS (kanban #8045): the lobby then names none
function contextWith(which, { lobby, loads, parts, from, kept = null }) {
  const window = { ARENA_LOBBY: [{ free: false, id: 'r', raw: { contract: { federationId: new Uint8Array(32) } } }], ARENA_LEDGER_LOBBY: { federation: lobby }, ARENA_FED_LOADS: loads, ARENA_FED_NONE: !lobby, ARENA_WALLET_BALANCE: { parts } };
  const C = { ...F, rememberedInvite, marketForRound: () => null, lobbyStakeSats: () => 100, toHex: hex, fromHex: (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16))) };
  // depositPick as the page has it: it takes a lobby that names no federation
  return new Function('window', 'document', 'ARENACLIENT', 'walletSeed', 'moneyRound', 'depositPick', 'vault', cut('function moneyContext(', '// THE WITHDRAW PANEL (kanban #564') + '\nreturn moneyContext;')(
    window, { body: { classList: { contains: () => false } } }, C, () => 'seed', () => null, (l) => ({ invite: l }), () => kept)(which, null, from);
}
const allClosed = () => statusMap(closing('CLOSED', { invite: 'inv-closed' }));
const held500 = [{ federation: UNKNOWN, sats: 500 }];

test('#8045 the lobby names no federation: Withdraw out of the closing one still opens', () => {
  for (const lobby of [null, undefined]) {
    const c = contextWith('withdraw', { lobby, loads: allClosed(), parts: held500, from: UNKNOWN });
    assert.equal(c.ok, true, c.why);
    assert.equal(hex(c.round.federationId), UNKNOWN);
    assert.equal(c.invite, 'inv-closed');
    assert.equal(c.withdrawFrom.federation, UNKNOWN);
  }
});

test('#8045 a deposit, or a Withdraw that finds no holder, keeps the words for no federation', () => {
  const none = 'No federation takes new deposits right now. This page goes on looking for one.';
  assert.deepEqual(contextWith('deposit', { lobby: null, loads: allClosed(), parts: held500 }), { ok: false, why: none });
  assert.deepEqual(contextWith('withdraw', { lobby: null, loads: allClosed(), parts: [] }), { ok: false, why: none });
  assert.deepEqual(contextWith('withdraw', { lobby: null, loads: statusMap(closing('HALTED')), parts: [{ federation: UNKNOWN, sats: 0 }] }), { ok: false, why: none }, 'nothing held anywhere');
});

// kanban #8045: the sats lie in a federation that cannot pay out, and the lobby names none
test('#8045 Withdraw with sats only in a federation that cannot pay out names it and why', () => {
  const stuck = (why) => ({ ok: false, why: `Federation eeeeeeee holds your 500 sats and ${why}.` });
  assert.deepEqual(contextWith('withdraw', { lobby: null, loads: statusMap(closing('HALTED')), parts: held500 }), stuck('is halted: nothing can leave it now'));
  assert.deepEqual(contextWith('withdraw', { lobby: null, loads: statusMap(), parts: held500 }), stuck('its record could not be read. Try again later'));
  assert.deepEqual(contextWith('withdraw', { lobby: null, loads: statusMap(closing('unverified', { invite: null })), parts: held500 }), stuck('its record could not be read. Try again later'));
});

const prefixHelp = (page.match(/    function fedByPrefix\(.*\n/) || [''])[0] + (page.match(/    function notArrivedWhy\(.*\n/) || [''])[0];

// the Move window's opening with federations this browser confirmed once, and what its own constructor then chooses
function openedWith({ loads, parts, asked = null, confirmed = [], more = {}, kept = null }) {
  let props; const el = { classList: { add() {} }, querySelector: () => ({}) };
  const window = { ARENA_TRACK() {}, ArenaText: { say() {} }, ARENA_WALLET_BALANCE: { parts }, ARENA_FED_LOADS: loads, ARENA_FED_STATUS_AT: Date.now(), ARENA_BROWSER_STORE: () => null, ArenaMove: { open: (_, o) => { props = o; } } };
  const C = { ...F, rememberedInvite, federationConfirmed: (s, f) => confirmed.includes(f), ...more };
  new Function('window', 'document', 'walletSeed', 'ARENACLIENT', 'vault', 'sessionStorage', prefixHelp + page.match(/function stuckWhy\(.*\n/)[0] + cut('function openMove(', 'window.ARENA_OPEN_MOVE = openMove;') + '\nreturn openMove;')(
    window, { getElementById: () => el }, () => bytes(1), C, () => kept, { getItem: () => null })(asked); // no pocket mark: a plain wallet tab
  return { props, state: new Panel(props).state, window };
}

test('#8045 a confirmed federation whose record says load 0 comes after the listed one, and says it is not listed', () => {
  const { props, state } = openedWith({ loads: statusMap(fed(X, 'DRAINING'), fed(A, 'OPEN', { load: 0.9 }), fed(UNKNOWN2, 'OPEN', { load: 0 })), parts: [{ federation: X, sats: 500 }], confirmed: [UNKNOWN2] });
  assert.equal(state.to, A);
  assert.deepEqual(props.feds.filter((f) => f.to).map((f) => f.id), [A, UNKNOWN2]);
  assert.equal(props.feds.find((f) => f.id === UNKNOWN2).label, 'Federation dddddddd (confirmed by you, not listed)');
  assert.equal(props.feds.find((f) => f.id === A).label, 'Federation 337ae01a');
});

test('#8045 only confirmed, unlisted federations may take it: offered by id whatever their load, none filled in', () => {
  const { props, state } = openedWith({ loads: statusMap(fed(X, 'DRAINING'), fed(UNKNOWN, 'OPEN', { load: 0 }), fed(UNKNOWN2, 'OPEN', { load: 0.9 })),
    parts: [{ federation: X, sats: 500 }], confirmed: [UNKNOWN, UNKNOWN2] });
  assert.equal(state.to, '');
  assert.deepEqual(props.feds.filter((f) => f.to).map((f) => f.id), [UNKNOWN2, UNKNOWN]);
});

test('#8045 the listed ones raise an alarm: none of them, and an unlisted one is still not filled in', () => {
  const all = [fed(A, 'OPEN', { alarm: true }), fed(UNKNOWN2, 'OPEN', { load: 0 })];
  assert.deepEqual(F.moveTargets(X, all, { known: () => true }).map((f) => [f.federation, f.listed]), [[UNKNOWN2, false]]);
  assert.deepEqual(F.moveTargets(X, [fed(UNKNOWN2, 'OPEN', { alarm: true })], { known: () => true }), []);
});

// kanban #8045: a federation that holds sats is a source, or named with why it is not
const keptFor = (id) => ({ getItem: (k) => (k === 'arena.federation.invite.' + id ? 'inv-kept' : null) });
const heldOf = (o) => { const f = openedWith({ parts: [{ federation: X, sats: 500 }], asked: X, ...o }).props.feds.find((x) => x.id === X); return [f.from, f.why, f.invite]; };

test('#8045 a halted federation that holds sats is no source and is named with why', () => {
  assert.deepEqual(heldOf({ loads: statusMap(fed(X, 'HALTED'), fed(A, 'OPEN')), kept: keptFor(X) }).slice(0, 2), [false, 'is halted: nothing can leave it now']);
});

test('#8045 a record that was not read, no invite kept: no source, named with why', () => {
  assert.deepEqual(heldOf({ loads: statusMap(fed(A, 'OPEN')) }), [false, 'its record could not be read. Try again later', null]);
});

test('#8045 a record that was not read, its invite kept: a source, and the press sends out of it with that invite', async () => {
  const sent = [], loads = statusMap(fed(A, 'OPEN'));
  const { props, window } = openedWith({ loads, parts: [{ federation: X, sats: 500 }], asked: X, kept: keptFor(X),
    more: { movePlayerWallet: async (o) => { sent.push([o.from.federation, o.from.invite, o.to.federation]); return { ok: true }; } } });
  assert.equal(props.feds.find((f) => f.id === X).from, true);
  Object.assign(window, { ARENA_MONEY_OUT: (f) => f(), ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: null }) });
  await props.move({ from: X, to: A, amountMsat: null, onStep() {} });
  assert.deepEqual(sent, [[X, 'inv-kept', A]]);
});

test('#8045 a federation without sats is neither a source nor named', () => {
  const { props } = openedWith({ loads: statusMap(fed(X, 'HALTED'), fed(A, 'OPEN')), parts: [], kept: keptFor(X) });
  assert.deepEqual(props.feds.filter((f) => f.from || f.why), []);
});

test('#8045 Withdraw asked for a federation that cannot pay out says so; asked for one that can, or none, does not', () => {
  const statuses = [fed(A, 'OPEN'), fed(X, 'HALTED')], both = [{ federation: A, sats: 9000 }, { federation: X, sats: 500 }];
  const ask = (parts, from) => F.withdrawFederation({ lobbyInvite: 'inv-lobby', parts, statuses, from });
  assert.deepEqual([ask(both, X).federation, ask(both, X).askedNot], [A, true]);
  assert.deepEqual([ask([both[1]], X).federation, ask([both[1]], X).askedNot], [null, true]);
  for (const from of [A, null, 'ff'.repeat(32)]) assert.equal('askedNot' in ask(both, from), false);
  const context = (from) => contextWith('withdraw', { lobby: 'inv-lobby', loads: statusMap(...statuses), parts: both, from }).askedNot;
  assert.deepEqual([context(X), context(A)], [X.slice(0, 8), null]);
});

// kanban #8045: a federation whose record this page could not read is opened by the invite this browser opened its wallet with
const remembers = () => 'inv-kept';
const askKept = (statuses) => F.withdrawFederation({ lobbyInvite: 'inv-lobby', parts: held500, statuses, remembered: remembers });
const openedByKept = (c) => [c.ok, c.why, c.invite, c.ok && hex(c.round.federationId), c.withdrawFrom?.federation];

test('#8045 sats in a federation with no status: the remembered invite opens it', () => {
  assert.deepEqual([askKept([]).invite, askKept([]).federation], ['inv-kept', UNKNOWN]);
  assert.deepEqual(openedByKept(contextWith('withdraw', { lobby: null, loads: statusMap(), parts: held500, kept: keptFor(UNKNOWN) })), [true, undefined, 'inv-kept', UNKNOWN, UNKNOWN]);
});

test('#8045 an unverified status without an invite: the remembered invite opens it', () => {
  const st = closing('unverified', { invite: null });
  assert.deepEqual([askKept([st]).invite, askKept([st]).federation], ['inv-kept', UNKNOWN]);
  assert.deepEqual(openedByKept(contextWith('withdraw', { lobby: null, loads: statusMap(st), parts: held500, kept: keptFor(UNKNOWN) })), [true, undefined, 'inv-kept', UNKNOWN, UNKNOWN]);
});

test('#8045 a halted federation is not opened by a remembered invite either', () => {
  for (const st of [closing('HALTED'), closing('HALTED', { invite: null })]) {
    const got = askKept([st]);
    assert.deepEqual([got.invite, got.federation, got.cannot], ['inv-lobby', null, [{ federation: UNKNOWN, sats: 500, status: 'HALTED' }]]);
    assert.equal(contextWith('withdraw', { lobby: null, loads: statusMap(st), parts: held500, kept: keptFor(UNKNOWN) }).why, 'Federation eeeeeeee holds your 500 sats and is halted: nothing can leave it now.');
  }
});

test('#8045 the lobby names another federation without sats: Withdraw opens the unread one that holds them', () => {
  const c = contextWith('withdraw', { lobby: 'inv-lobby', loads: statusMap(fed(A, 'OPEN')), parts: held500, from: UNKNOWN, kept: keptFor(UNKNOWN) });
  assert.deepEqual(openedByKept(c), [true, undefined, 'inv-kept', UNKNOWN, UNKNOWN]);
  assert.equal(c.askedNot, null);
});

test('#8045 an invite that a status names wins over the remembered one', () => {
  const got = askKept([closing('OPEN', { invite: 'inv-named' })]);
  assert.deepEqual([got.invite, got.federation], ['inv-named', UNKNOWN]);
});

// kanban #8045: what the Withdraw panel is told of the federation it sends from
function panelOf(st, id = TARGET) {
  let props;
  const window = { ARENA_FED_LOADS: statusMap(st), ARENA_WALLET_BALANCE: { parts: [] }, ARENA_BROWSER_STORE: () => null, ArenaText: { say() {} }, ArenaWithdraw: { open: (_, p) => { props = p; } } };
  new Function('window', 'document', 'ARENACLIENT', 'vault', prefixHelp + page.match(/function stuckWhy\(.*\n/)[0] + cut('function openWithdraw(ctx) {', 'window.ARENA_STILL_LOADING') + '\nreturn openWithdraw;')(
    window, { getElementById: () => ({ style: {} }) }, { ...F, toHex: hex, federationConfirmed: () => false }, () => null)({ round: { federationId: Uint8Array.from(id.match(/../g), (x) => parseInt(x, 16)) } });
  return [props.closing, props.target];
}

test('#8045 the panel says "closing" only of a federation that is DRAINING, CRITICAL or CLOSED', () => {
  for (const s of ['DRAINING', 'CRITICAL', 'CLOSED']) assert.deepEqual(panelOf(targetAs(s)), [true, false], s);
  assert.deepEqual(panelOf(targetAs('unverified', { invite: null })), [false, false], 'unverified');
  assert.deepEqual(panelOf(targetAs('OPEN', { allows: { ...F.FEDERATION_ALLOWS.OPEN, deposit: false } })), [false, false], 'OPEN with deposits off');
  assert.deepEqual(panelOf(targetAs('HALTED')), [false, false], 'HALTED');
});

test('#8045 money is advised into the federation shown only where the Move window offers it', () => {
  assert.deepEqual(panelOf(targetAs('OPEN')), [false, true]);
  assert.deepEqual(panelOf(fed(B2, 'OPEN'), B2), [false, false], 'OPEN, takes no new deposits');
  assert.deepEqual(panelOf(targetAs('OPEN', { exposureCapSats: '0' })), [false, false], 'covers nothing');
});

test('#8045 the Move window: sats kept under a 16-hex key are no source, their record still names them', () => {
  const at = (loads) => { const f = openedWith({ loads, parts: [{ federation: X.slice(0, 16), sats: 500 }] }).props.feds.find((x) => x.id === X.slice(0, 16)); return [f.from, f.why, f.invite, f.to]; };
  assert.deepEqual(at(statusMap(fed(X, 'OPEN'), fed(A, 'OPEN'))), [false, NOT_ARRIVED, 'inv-' + X.slice(0, 4), false]);
  assert.deepEqual(at(statusMap(fed(X, 'HALTED'))), [false, 'is halted: nothing can leave it now', 'inv-' + X.slice(0, 4), false]);
  const twin = X.slice(0, 16) + '0'.repeat(48);
  assert.deepEqual(at(statusMap(fed(X, 'OPEN'), fed(twin, 'OPEN'))), [false, NOT_ARRIVED, null, false], 'two records with the prefix: none');
});

// A PART UNDER A 16-HEX KEY HAS NOT ARRIVED IN THIS WALLET (kanban #8045): no wallet is opened for such an id, so nothing moves out of it
const NOT_ARRIVED = 'holds sats that have not arrived in this wallet yet';
const SHORT = X.slice(0, 16);
const bothOpen = () => statusMap(fed(X, 'OPEN'), fed(A, 'OPEN'));
const shortEntry = (o) => { const f = o.props.feds.find((x) => x.id === SHORT); return [f.from, f.why]; };

test('#8045 a part under a 16-hex key is never a Move source and says why', async () => {
  const joins = [], LockClient = { join: async (invite) => { joins.push(invite); throw new Error('no wallet is opened here'); } };
  const o = openedWith({ loads: bothOpen(), parts: [{ federation: SHORT, sats: 500 }], more: { movePlayerWallet } });
  assert.deepEqual(shortEntry(o), [false, NOT_ARRIVED]);
  assert.deepEqual(shortEntry(openedWith({ loads: statusMap(), parts: [{ federation: SHORT, sats: 500 }], kept: keptFor(SHORT) })), [false, NOT_ARRIVED], 'no record, an invite kept');
  o.window.ARENA_LOCK_WASM = async () => ({ default: async () => {}, LockClient });
  o.window.ARENA_MONEY_OUT = (f) => f();
  assert.deepEqual(await o.props.move({ from: SHORT, to: A, amountMsat: 100000n, onStep() {} }), { ok: false, why: 'this federation cannot send now.' });
  assert.deepEqual(joins, []);
});

test('#8045 a part under a 16-hex key of a halted federation says halted', () => {
  assert.deepEqual(shortEntry(openedWith({ loads: statusMap(fed(X, 'HALTED'), fed(A, 'OPEN')), parts: [{ federation: SHORT, sats: 500 }] })), [false, 'is halted: nothing can leave it now']);
});

test('#8045 the window does not open on it when it is the fullest', () => {
  const o = openedWith({ loads: bothOpen(), parts: [{ federation: SHORT, sats: 900 }, { federation: A, sats: 500 }] });
  assert.equal(o.state.from, A);
});

// A WITHDRAW ON A PLAY POCKET SAYS WHERE THE SATS ARE (kanban #8231): the tab's own wallet holds nothing there, so it is never asked
const POCKET_SATS = 'Your sats are in your wallet at your login page, not in this tab. To withdraw them, stay signed in, open ';
const POCKET_PRESS = ' and press “My wallet”.';
const LOGIN = 'https://arena-verify.github.io/verify.html';
function pocketPress({ kept, which = 'withdraw', pocket = true }) {
  const said = [], asked = [];
  const window = { ARENA_TRACK: () => {}, ARENA_POCKET: pocket ? {} : null, ARENA_WALLET_BALANCE: { parts: [] }, ARENA_MONEY_ALERT: { room: () => true },
    ARENA_BROWSER_STORE: () => ({ getItem: (k) => { if (kept instanceof Error) throw kept; return k === 'arena.login.back' ? kept : null; } }) };
  new Function('window', 'location', cut('window.ARENA_OUR_LOGIN = function', '} catch (e) { return false; }') + '} catch (e) { return false; }\n    };')(window, { hostname: 'arena.example' });
  const openMoney = new Function('window', 'document', 'moneyContext', 'sessionStorage', cut('function openMoney(which,', '      // A WITHDRAW FROM THE GAMES SCREEN') + 'return ctx; }\nreturn openMoney;')(
    window, {}, (w) => { asked.push(w); return { ok: true }; }, { getItem: () => null }); // no pocket mark: a plain wallet tab
  const stays = [];
  return { out: openMoney(which, (t, ms) => { said.push(t); stays.push(ms); }, { overlay: true }), said, asked, stays };
}

test('a pocket\'s withdraw names the kept login page with ?choose=1 and reads no wallet', async () => {
  for (const kept of [LOGIN, LOGIN + '?returned=abc&logout=1#x']) {
    const p = pocketPress({ kept });
    assert.deepEqual(p.said, [POCKET_SATS + LOGIN + '?choose=1' + POCKET_PRESS]);
    assert.deepEqual(p.stays, [60000], 'the line stays a minute, not the 8 s of the bar and the header');
    assert.deepEqual(await p.out, { ok: false, why: 'pocket' });
    assert.deepEqual(p.asked, [], 'no wallet read');
  }
});

test('a pocket with no login address of ours kept says how to open it, never another address', async () => {
  for (const kept of [null, '', 'not an address', 'https://other.example/verify.html', new Error('storage blocked')]) {
    const p = pocketPress({ kept });
    assert.deepEqual(p.said, [POCKET_SATS + 'your login page with ?choose=1 at the end of its address' + POCKET_PRESS], String(kept));
    assert.deepEqual(await p.out, { ok: false, why: 'pocket' });
    assert.deepEqual(p.asked, [], 'no wallet read');
  }
});

test('a pocket\'s deposit and move, and a withdraw without a pocket, go on as before', () => {
  for (const [which, pocket] of [['deposit', true], ['move', true], ['withdraw', false]]) {
    const p = pocketPress({ kept: LOGIN, which, pocket });
    assert.deepEqual(p.asked, [which]);
    assert.deepEqual(p.said, []);
  }
});

test('the bar\'s and the header\'s line keep a sentence for the time it is given, 8 s when none is', () => {
  for (const [name, id] of [['barSay', 'arena-wb-why'], ['hdrSay', 'arena-hdr-why']]) {
    const line = page.split('\n').findIndex((l) => l.includes(`const ${name} = (t, ms = 8000) =>`));
    assert.ok(line > 0, name);
    const timers = [], el = {}, said = [];
    const fn = new Function('document', 'window', 'setTimeout', 'clearTimeout', 'sayTimer', 'hdrTimer', page.split('\n').slice(line, line + 2).join('\n') + `\nreturn ${name};`)(
      { getElementById: (i) => (i === id ? el : null) }, { ArenaText: { say: (e, t) => said.push(t) } }, (f, ms) => { timers.push(ms); return timers.length; }, () => {}, null, null);
    fn('short'); fn('long', 60000); fn('waiting\u2026'); fn('');
    assert.deepEqual(timers, [8000, 60000], name);
    assert.deepEqual(said, ['short', 'long', 'waiting\u2026', ''], name);
  }
});
