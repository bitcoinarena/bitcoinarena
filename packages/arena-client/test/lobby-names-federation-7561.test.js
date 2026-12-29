// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The test network, 2026-12-25: a new wallet came to the lobby without a federation (the login page had checked a census 1,310 blocks old and took none of the seats' newer records).
// The lobby's one read ended the same way, and nothing on the page read again: "- sat" and a deposit box without an amount for 343 s. The page's own code runs here over read results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickFederation, depositFederation, federationIsKnown, knownFederation, inviteFederationId, FEDERATION_ALLOWS } from '../src/federations.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
/** A reviewed one, one that takes no new deposits, and two on no list. */
const A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98', SHUT = { ...FEDERATION_ALLOWS.OPEN, deposit: false };
const FED = 'ab'.repeat(32), OTHER = 'cd'.repeat(32), NODES = ['https://a', 'https://b', 'https://c', 'https://d', 'https://e'];
const row = (o = {}) => ({ federation: A, status: 'OPEN', invite: 'fed1aaa', allows: FEDERATION_ALLOWS.OPEN, load: 0.2, height: 9, seats: 5, ...o });
const none = () => new Map([[A, { federation: A, status: 'unverified', allows: FEDERATION_ALLOWS.unverified }]]);
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

/** The lobby's check with the reads it gets in turn; `reads` counts them. Timers run by hand. */
function lobby(answers, { nodes = NODES, federation = null, device = false } = {}) {
  const w = { reads: 0, opened: [], timers: [], kept: {}, now: 1e12 }, lob = { nodes, federation };
  const window = { ARENA_LEDGER_LOBBY: lob, ARENA_VERIFY_KEPT: () => true, ARENA_FED_KEYS_OF: () => null, ARENA_OPEN_WALLET_EARLY: (l) => w.opened.push(l.federation), ARENA_BROWSER_STORE: () => ({ setItem: (k, v) => { w.kept[k] = v; } }) };
  const C = { pickFederation, depositFederation, federationIsKnown, federationConfirmed: () => false, localHostName: (h) => h === 'localhost', FEDERATION_ALLOWS, fetchRound: async () => ({ contract: { federationId: new Uint8Array(32).fill(0xab), censusHeight: 5, protocolVersion: 42 } }), roundLocks: () => true, clientSettlementSignerNodes: async () => ({}),
    checkedCensusFor: () => Array(14).fill({}), federationStatuses: async () => answers[Math.min(w.reads++, answers.length - 1)] };
  const env = { window, ARENACLIENT: C, location: { hostname: device ? 'localhost' : 'a.example' }, document: { hidden: false }, testnet: null, named: lob, console: { log() {}, warn() {} }, Date: { now: () => w.now }, setTimeout: (f, ms) => { if (ms === 60000 && String(f).includes('no committee')) return 0; w.timers.push({ f, ms }); return w.timers.length; },
    fetch: async () => ({ json: async () => ({ rounds: [{ id: 'r1', free: false, phase: 'open', signerNodes: 7, startTimeMs: w.now + 1000 }] }) }) };
  const from = PAGE.includes('      // THE LOBBY NAMES THE WALLET') ? '      // THE LOBBY NAMES THE WALLET' : '      const checkFederationsEarly = async (nodes) => {';
  const src = (PAGE.includes('      window.ARENA_FED_REVIEWED = ') ? cut('      window.ARENA_FED_REVIEWED = ', '      // THE WALLET\'S FEDERATION FROM THIS BROWSER') : '') + cut(from, '      // EVERY FEDERATION\'S FUNDS, SUMMED') + cut('      window.ARENA_CHECK_FEDERATIONS = () => {', '      window.ARENA_OPEN_WALLET_EARLY = ') + ';return checkFederationsEarly;';
  const check = new Function(...Object.keys(env), src)(...Object.values(env));
  return Object.assign(w, { lob, window, document: env.document, check: () => check(nodes), later: async () => { const t = w.timers.shift(); t.f(); await flush(); return t.ms; } });
}

test('a read that names none is not the last: the page asks again when it is told to, and by itself, until one stands', async () => {
  const p = lobby([none(), none(), new Map([[A, row()]])]); await p.check(); assert.equal(p.lob.federation, null); assert.equal(p.reads, 1);
  await p.window.ARENA_CHECK_FEDERATIONS(); assert.equal(p.reads, 2, 'the deposit box asks: read again, though the last read is a moment old');
  await p.window.ARENA_CHECK_FEDERATIONS(); assert.equal(p.lob.federation, 'fed1aaa'); assert.deepEqual(p.opened, ['fed1aaa']); assert.equal(p.kept['arena.wallet.invite'], 'fed1aaa', 'the next load opens on it at once');
  await p.window.ARENA_CHECK_FEDERATIONS(); assert.equal(p.reads, 3, 'named: a read of the last two minutes stands, as before');
  const q = lobby([none(), none(), none(), new Map([[A, row()]])]); await q.check(); const waits = [];
  q.document.hidden = true; waits.push(await q.later()); assert.equal(q.reads, 1, 'nobody looks: nobody is asked'); q.document.hidden = false;
  while (!q.lob.federation) waits.push(await q.later()); assert.deepEqual(waits, [5000, 10000, 20000, 40000]); assert.equal(q.timers.length, 0, 'and it ends');
});
const named = async (rows, o) => { const p = lobby([new Map(rows.map((x) => [x.federation, x]))], o); await p.check(); return p.lob.federation; };
test('named: a reviewed federation, on one record its guardians signed; the lowest load of several; never one on no list', async () => {
  assert.equal(await named([row({ seats: 1 })]), 'fed1aaa'); assert.equal(await named([row({ seats: 1 })], { nodes: NODES.slice(0, 2) }), 'fed1aaa', 'one of two seats is down for good');
  assert.equal(await named([row({ load: 0.9 }), row({ federation: OTHER, invite: 'fed1bbb', load: 0 })]), 'fed1aaa', 'five seats serve the other, it holds less'); assert.equal(await named([row({ federation: OTHER, invite: 'fed1bbb' })]), null);
  assert.equal(await named([row({ invite: null })]), null);
});
test('never named: one that takes no new money, alone on the list as well; that is said', async () => {
  for (const [name, x] of [['held by a record that says HALTED', row({ allows: SHUT, heldBy: 'HALTED' })], ['an alarm', row({ allows: SHUT, alarm: { kind: 'inflation' } })], ['no new deposits', row({ federation: B2 })], ['HALTED', row({ status: 'HALTED', allows: FEDERATION_ALLOWS.HALTED })]]) {
    const p = lobby([new Map([[x.federation, x]]), new Map([[A, row()]])]); await p.check(); assert.equal(p.lob.federation, null, name); assert.equal(p.window.ARENA_FED_NONE, true, name); assert.equal(p.kept['arena.wallet.invite'], undefined);
    await p.later(); assert.equal(p.lob.federation, 'fed1aaa', 'looked for on'); assert.equal(p.window.ARENA_FED_NONE, false); }
});
test('#6048 a first deposit goes to the federation that takes new deposits, not to testnet4 B with the lower load, whose guardians no protocol-42 round could draw', () => {
  const B = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73', st = (federation, load) => ({ federation, status: 'OPEN', load, invite: `invite-${federation.slice(0, 8)}`, height: 100 });
  assert.equal(depositFederation({ lobbyInvite: 'lobby', statuses: [st(B, 0.1), st(A, 0.9)], sameFederation: () => false }).federation, A);
});
test('a page of this device has no list for its federation: three seats, or both of two', async () => {
  const at = (seats, nodes = NODES) => named([row({ federation: OTHER, invite: 'fed1bbb', seats })], { device: true, nodes });
  assert.deepEqual([await at(1), await at(2), await at(3)], [null, null, 'fed1bbb']); assert.deepEqual([await at(1, NODES.slice(0, 2)), await at(2, NODES.slice(0, 2))], [null, 'fed1bbb']); assert.equal(await named([row({ federation: OTHER, allows: SHUT })], { device: true }), null);
});
test('the nodes are not known yet at the first look: it looks again', async () => {
  const nodes = [], p = lobby([new Map([[A, row()]])], { nodes }); await p.check(); assert.equal(p.timers.length, 1); assert.equal(p.reads, 0); nodes.push(...NODES); await p.later(); assert.equal(p.lob.federation, 'fed1aaa');
});
test('the invite this browser kept, or was handed, is used only for a federation that takes the wallet\'s money', () => {
  const src = cut('      window.ARENA_FED_REVIEWED = ', '      // THE WALLET\'S FEDERATION FROM THIS BROWSER') + cut('      { const lob = window.ARENA_LEDGER_LOBBY; let kept = null;', '      // THE PLAYER WALLET OPENS BEFORE ANY ROUND');
  const at = (fid, device = false) => { const invite = inviteForGuardians(Uint8Array.from(Buffer.from(fid, 'hex')), [{ url: 'wss://g.example/', peer: 0 }]), lob = {};
    const C = { federationIsKnown, knownFederation, inviteFederationId, federationConfirmed: () => false, toHex: (b) => Buffer.from(b).toString('hex'), localHostName: (h) => h === 'localhost' };
    new Function('window', 'ARENACLIENT', 'location', 'console', src)({ ARENA_LEDGER_LOBBY: lob, ARENA_BROWSER_STORE: () => ({ getItem: () => invite }) }, C, { hostname: device ? 'localhost' : 'a.example' }, { log() {} }); return lob.federation === invite; };
  assert.deepEqual([at(A), at(B2), at(OTHER), at(OTHER, true)], [true, false, false, true]);
});
test('a round\'s own read of the records names it as well, and one that is named stays', async () => {
  const p = lobby([none()]); await p.check(); assert.equal(p.window.ARENA_NAME_FEDERATION(new Map([[A, row()]])), true); assert.equal(p.lob.federation, 'fed1aaa');
  assert.equal(p.window.ARENA_NAME_FEDERATION(new Map([[OTHER, row({ federation: OTHER, invite: 'fed1bbb' })]])), false); assert.equal(p.lob.federation, 'fed1aaa');
  assert.match(cut('            const readFed = async () => {', '            else if (fresh) readFed()'), /ARENA_NAME_FEDERATION\(all\)/);
});
test('while it is looked for the balance and the deposit box say so', () => {
  const words = (lob, seed, pocket) => { const window = { ARENA_LEDGER_LOBBY: lob, ...(pocket ? { ARENA_POCKET: {} } : {}) }; new Function('window', 'sessionStorage', cut('    window.ARENA_FINDING_FEDERATION = ', '    function paintHeaderBalance() {'))(window, { getItem: () => seed }); return window.ARENA_FINDING_FEDERATION(); };
  assert.equal(words({ federation: null }, 'aa'), 'Finding federation …'); assert.equal(words({ federation: null }, null, true), 'Finding federation …'); assert.equal(words({ federation: null }, null), '', 'no wallet: nothing is looked for'); assert.equal(words({ federation: 'fed1' }, 'aa'), '');
  assert.match(cut('    function paintHeaderBalance() {', '\n    }\n'), /ARENA_FINDING_FEDERATION\(\)/);
  const money = new Function('window', 'moneyRound', 'walletSeed', 'document', cut('    function moneyContext(', '      // A MARKET ROUND\'S LOCK SPAN') + '} return moneyContext;')({ ARENA_LEDGER_LOBBY: { federation: null } }, () => null, () => 'seed', { body: { classList: { contains: () => true } } });
  assert.deepEqual(money('deposit'), { ok: false, why: 'Still looking for the federation that keeps your sats. Open this again in a moment.' });
});
