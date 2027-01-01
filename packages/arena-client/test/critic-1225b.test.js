// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pocketForNode, pocketNodeElsewhere, mainFederation, keptFederation, handoverWallet } from '../src/verify-pocket.js';
import { takesDeposits } from '../../arena-protocol/src/known-federations.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';
const SEATS = ['11', '22', '33', '44', '55'].map((b) => new Uint8Array(32).fill(parseInt(b, 16)));
const contractAt = (v, n, inMs) => { const c = { ...contractFor(SEATS, 600000n + BigInt(n), ['http://x']), protocolVersion: v, stakeMsat: 100_000n }, by = BigInt(Date.now() + inMs + n) - BigInt(c.startTimeMs); for (const k of ['committeeTimeMs', 'startTimeMs']) c[k] = BigInt(c[k]) + by; c.entryCloseMs = c.startTimeMs + 45000n; return c; };
const row = (c, name) => ({ id: toHex(roundId(c)), bytes: encodeRoundContract(c), name });
const node = (rows) => ({ readJson: async () => ({ rounds: rows.map((r) => ({ id: r.id, game: { name: r.name } })) }), readBytes: async (u) => (rows.find((r) => r.id === new URL(u).searchParams.get('id')) || {}).bytes || null });
const A = 'aa'.repeat(32), B = 'bb'.repeat(32), idOf = (i) => new Uint8Array(32).fill(parseInt(String(i).slice(4, 6), 16)), f = (id) => ({ federation: id, invite: `fed1${id.slice(0, 2)}`, status: 'OPEN' });
test('RED? one paid game whose next round is over an hour away, three games ready at 42: those three can be played', async () => {
  const rows = [row(contractAt(42, 1, 600000), 'nb'), row(contractAt(42, 2, 700000), 'rps'), row(contractAt(42, 3, 800000), 'updown'), row(contractAt(42, 4, 5 * 3600000), 'opr')];
  const one = await pocketForNode({ base: 'https://s.example', ...node(rows) }), other = await pocketNodeElsewhere({ nodes: [1, 2, 3].map((n) => ({ node: String(n), endpoint: `https://s${n}.example` })), check: async (n) => ({ ok: true, base: n.endpoint }), fits: (b) => pocketForNode({ base: b, ...node(rows) }) });
  console.log('SAID: ' + JSON.stringify(one) + ' other ' + JSON.stringify(other)); assert.ok(one.on || other, 'no game for sats at any node, the hand-over says norounds: ' + JSON.stringify(handoverWallet({ on: true, seedHex: '', free: 'norounds' })));
});
test('RED? one reading that misses the kept federation does not make the login page forget where the sats are', () => {
  const o = { idOf, takes: () => true }; let kept = mainFederation({ pick: 'fed1aa', open: [f(A)], ...o }).keep; assert.equal(kept, 'fed1aa');
  kept = mainFederation({ kept, pick: 'fed1bb', open: [f(B)], ...o }).keep;                 // A's record did not come in this once
  const later = mainFederation({ kept, pick: 'fed1bb', open: [f(A), f(B)], ...o }); assert.ok([later.federation, later.before].includes('fed1aa'), JSON.stringify(later));
});
test('RED? "My wallet" opens where the sats are, also when that federation takes no deposits any more', async () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8'), a = src.indexOf('  const showMyWallet = (r) => {'), code = src.slice(a, src.indexOf('  rememberedP.then(showMyWallet', a)); assert.ok(a > 0);
  const sent = [], el = {}, r = { seed: new Uint8Array(32), nwc: null }, kv = new Map();
  const names = { $: (id) => (el[id] = el[id] || {}), pocket: { on: true }, window: { open: () => ({ postMessage: (m) => sent.push(m), close() {} }) }, location: { href: 'https://l.example/', origin: 'https://l.example' }, say: () => {}, federationForHandover: async () => 'fed1bb', verifiedAt: new Map(), walletNodes: () => [], pairedMessage: (x) => x, hex: () => '00', fedsRead: [f(A), f(B)], mainFederation, keptFederation, takesDeposits: (x) => x === B, inviteFederationId: idOf, MAIN_FEDERATION_KEY: 'k.', fedHeld: null, sha256: async () => 'ff'.repeat(32), store: { get: () => 'fed1aa', set: (k, v) => kv.set(k, v) } };
  new Function(...Object.keys(names), `let ownWallet; ${code}; showMyWallet(R());`.replace('R()', 'globalThis.__r'))(...(globalThis.__r = r, Object.values(names))); await el['my-wallet'].onclick(); console.log('HANDED: ' + JSON.stringify(sent));
  assert.ok(sent.length === 1 && [sent[0].federation, sent[0].before].includes('fed1aa'), 'the kept federation is not named');
});
