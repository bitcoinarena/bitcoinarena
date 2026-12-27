// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN E-CASH EXCHANGE BETWEEN FEDERATIONS (kanban #614): the player's notes of one federation in, the seat's notes of the other out, the
// same amount; a retry with the same notes answered the same, never paid twice; nothing taken when the seat cannot pay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createEcashExchange } from '../src/ecash-exchange.js';
import { exchangeFederations } from '../src/exchange-federations.js';
import { federationRecords } from '../src/federation-records.js';
import { federationPorts } from '../src/stake-lock-port.js';
import { inviteForGuardians, readInvite } from '../src/invite.js';
import { inviteFederationId } from '../../arena-client/src/federations.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
// kanban #2384, #2436: notes that decode (a string the federation's base32 cannot read is refused 400 before anything is written)
const NOTES = 'fedimintq'.padEnd(40, 'a');

function seat({ holdsB = 500_000n, payFails = 0 } = {}) {
  const calls = [];
  const received = new Set();
  let fails = payFails, n = 0;
  const ports = {
    [A]: { ecashBalance: async () => 0n, ecashSend: async () => { throw new Error('no'); },
      ecashReceive: async (e) => { calls.push(['receive', e]); if (received.has(e)) return { state: 'AlreadyReceived', msat: 0n }; received.add(e); return { state: 'Success', msat: 100_000n, carriedMsat: 100_000n }; } },
    [B]: { ecashReceive: async () => ({ state: 'Rejected', msat: 0n }), ecashBalance: async () => holdsB,
      ecashSend: async (m) => { calls.push(['send', m]); if (fails > 0) { fails--; throw new Error('the federation did not answer'); } holdsB -= m; return { ecash: `fedimintB-${++n}-${m}`, msat: m }; },
      // the keyed send read back (kanban #1160): a send that failed before it spent left nothing in the operation log
      ecashSent: async () => ({ found: false }) },
  };
  const ex = createEcashExchange({ trusted: () => true, db: new DatabaseSync(':memory:'), portOf: async (f) => ports[f] || null });
  return { ex, calls };
}

test('notes of one federation in, the same amount of the seat\'s notes of the other out', async () => {
  const { ex, calls } = seat();
  const r = await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '100000' });
  assert.equal(r.ok, true, r.why);
  assert.equal(r.msat, '100000');
  assert.equal(r.federation, B);
  assert.deepEqual(calls.map((c) => c[0]), ['receive', 'send']);
});

test('asked again with the same notes: the same answer, nothing paid twice', async () => {
  const { ex, calls } = seat();
  const r1 = await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '100000' });
  const r2 = await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '100000' });
  assert.equal(r2.ok, true); assert.equal(r2.again, true); assert.equal(r2.ecash, r1.ecash);
  assert.equal(calls.filter((c) => c[0] === 'send').length, 1);
});

test('a seat that holds too little in the other federation takes nothing', async () => {
  const { ex, calls } = seat({ holdsB: 50_000n });
  const r = await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '100000' });
  assert.equal(r.ok, false); assert.equal(r.status, 409); assert.match(r.why, /too little/);
  assert.equal(calls.length, 0, 'no notes taken');
});

test('a payout that failed is paid when asked again with the same notes', async () => {
  const { ex, calls } = seat({ payFails: 1 });
  const r1 = await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '100000' });
  assert.equal(r1.ok, false); assert.equal(r1.status, 503);
  const r2 = await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '100000' });
  assert.equal(r2.ok, true, r2.why); assert.equal(r2.msat, '100000');
  assert.equal(calls.filter((c) => c[0] === 'receive').length, 1, 'the notes were taken once');
});

test('limits: per exchange, and wrong input refused before anything moves', async () => {
  const { ex, calls } = seat();
  assert.equal((await ex.exchange({ from: A, to: B, ecash: NOTES, amountMsat: '2000000' })).status, 409);
  assert.equal((await ex.exchange({ from: A, to: A, ecash: NOTES, amountMsat: '1000' })).status, 400);
  assert.equal((await ex.exchange({ from: 'xx', to: B, ecash: NOTES, amountMsat: '1000' })).status, 400);
  assert.equal(calls.length, 0);
});

// ---- ONLY THE FEDERATIONS ON THE SEAT'S LIST (kanban #6747) ----
const TN4_A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e', TN4_B = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73';
const onTestnet4 = exchangeFederations({ network: 'testnet4' });
const note = (i) => `fedimint${'0123456789abcdefghijklmnopqrstuv'[i]}`.padEnd(41, 'a');

// two federations' ports: every note carries 100,000 msat, a payout is counted
function pair(from, to, { trusted, db = new DatabaseSync(':memory:'), holds = 500_000n, sendFails = false } = {}) {
  const s = { asked: [], received: 0, paid: 0n, db };
  const ports = {
    [from]: { ecashBalance: async () => 0n, ecashSend: async () => { throw new Error('no'); }, ecashReceive: async () => { s.received++; return { state: 'Success', msat: 100_000n, carriedMsat: 100_000n }; } },
    [to]: { ecashBalance: async () => holds - s.paid, ecashReceive: async () => ({ state: 'Rejected' }), ecashSent: async () => ({ found: false }),
      ecashSend: async (m) => { if (sendFails) throw new Error('no answer'); s.paid += m; return { ecash: `fedimintout${s.paid}`, msat: m }; } },
  };
  s.ex = createEcashExchange({ db, ...(trusted ? { trusted } : {}), portOf: async (f) => { s.asked.push(f); return ports[f] || null; } });
  s.ask = (i = 1) => s.ex.exchange({ from, to, ecash: note(i), amountMsat: '100000' });
  return s;
}

test('#6747 the list: the reviewed federations of this network, and what the operator names; a seat with no network has only the named ones', () => {
  assert.deepEqual([TN4_A, TN4_A.toUpperCase(), TN4_B, A, '', 'constructor', undefined].map(onTestnet4), [true, true, true, false, false, false, false]);
  assert.equal(exchangeFederations({ network: 'mainnet' })(TN4_A), false, 'another network\'s e-cash is not this one\'s');
  assert.equal(exchangeFederations()(TN4_A), false);
  const named = exchangeFederations({ network: 'devnet', named: ` ${A.toUpperCase()} , nonsense` });
  assert.deepEqual([A, B, TN4_A].map(named), [true, false, false]);
});

test('#6747 a federation one node founded alone, its record mirrored and its invite held, gets none of the seat\'s notes and no join', async () => {
  const fed = new Uint8Array(32).fill(0x5a), NET = new Uint8Array(32).fill(0x10), invite = inviteForGuardians(fed, [{ peer: 0, url: 'wss://one.example' }]);
  const key = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
  const one = { ...key(0x91), guardianKey: Uint8Array.from([2, ...new Uint8Array(32).fill(0xc1)]) }, seatKey = key(0x58);
  const census = { ok: true, entries: [{ pubkey: one.pubkey, txid: new Uint8Array(32).fill(0x20), vout: 0, bondSats: 50000n,
    advert: { operatorId: 'one', endpoint: 'wss://one-seat.example', guardianEndpoint: 'wss://one.example', guardianOf: [{ federationId: fed, guardianKey: one.guardianKey }] } }] };
  const common = { newest: () => ({ rid: new Uint8Array(32).fill(9), contract: { censusHeight: 156036, networkId: NET } }), roster: { censusFor: () => census }, networkId: NET, guardianKeysOf: async () => [one.guardianKey] };
  const theirs = federationRecords({ ...common, round: { pubkey: one.pubkey, identity: { secret: one.secret } }, inviteFor: () => invite, fetcher: async () => new Response('no', { status: 404 }) });
  assert.equal((await theirs.gather(fed, inviteFederationId)).ok, true);
  const mine = federationRecords({ ...common, round: { pubkey: seatKey.pubkey, identity: { secret: seatKey.secret } }, inviteFor: () => null,
    fetcher: async (u) => (String(u).startsWith('https://one-seat.example/federations') ? new Response(JSON.stringify({ federations: theirs.list().map((x) => ({ federation: toHex(fed), record: x.record })) }), { status: 200 }) : new Response('no', { status: 404 })) });
  await mine.gatherAll(inviteFederationId);
  assert.equal(mine.inviteOf(toHex(fed)), invite, 'the seat could join it');
  let holds = 50_000_000n, joins = 0;
  const home = { guardians: async () => ({ federationId: fromHex(TN4_A), keys: [], threshold: 5 }), close() {}, ecashReceive: async () => ({ state: 'Rejected' }), ecashBalance: async () => holds,
    ecashSent: async () => ({ found: false }), ecashSend: async (m) => { holds -= m; return { ecash: 'fedimintreal', msat: m }; } };
  const dirs = new Set();
  const router = federationPorts({ home, bin: 'lock', baseDir: '/x/federations', inviteOf: (f) => mine.inviteOf(f), exists: (p) => dirs.has(p), copyDir: () => {},
    runJoin: async (args) => { joins++; dirs.add(`${args[3]}/client.db`); return { mode: 'join', federation_id: readInvite(args[5]).federationId }; },
    makePort: () => ({ close() {}, ecashBalance: async () => 0n, ecashReceive: async () => ({ state: 'Success', msat: 1_000_000n, carriedMsat: 1_000_000n }) }) });
  const db = new DatabaseSync(':memory:');
  const ex = createEcashExchange({ db, trusted: onTestnet4, portOf: (f) => router.forFederation(f) });
  for (let i = 0; i < 3; i++) {
    const r = await ex.exchange({ from: toHex(fed), to: TN4_A, ecash: note(i), amountMsat: '1000000' });
    assert.equal(r.status, 409, 'the page reads 409 as: nothing taken'); assert.match(r.why, /not on its list/);
  }
  const o = await ex.offer([toHex(fed), TN4_A]);
  assert.deepEqual(o.holds, { [TN4_A]: '50000000' }, 'the offer names the listed one only');
  assert.deepEqual([holds, joins, db.prepare('SELECT count(*) n FROM ecash_exchanges').get().n], [50_000_000n, 0, 0], 'nothing paid, joined or written');
});

test('#6747 the honest exchange between two listed federations is paid; into or out of one not listed nothing is taken; a seat given no list takes none', async () => {
  const s = pair(TN4_A, TN4_B, { trusted: onTestnet4 });
  const r = await s.ask();
  assert.deepEqual([r.ok, r.msat, r.federation, s.paid], [true, '100000', TN4_B, 100_000n], r.why);
  for (const x of [pair(A, TN4_B, { trusted: onTestnet4 }), pair(TN4_A, B, { trusted: onTestnet4 }), pair(TN4_A, TN4_B)]) {
    assert.equal((await x.ask()).status, 409);
    assert.deepEqual([x.asked, x.received, x.paid], [[], 0, 0n]);
  }
});

test('#6747 an exchange begun before the list: held and kept while its federation is not on it, not counted as owed, paid once it is named; one already paid is answered again', async () => {
  const db = new DatabaseSync(':memory:');
  const before = pair(A, TN4_B, { trusted: () => true, db, sendFails: true });
  assert.equal((await before.ask(1)).status, 503, 'the notes are in, the payout did not leave');
  assert.equal((await pair(A, TN4_B, { trusted: () => true, db }).ask(2)).ok, true, 'a second one paid');
  const s = pair(A, TN4_B, { trusted: onTestnet4, db });
  const held = await s.ask(1);
  assert.equal(held.status, 503, 'never 4xx: the seat holds the notes'); assert.match(held.why, /held, nothing paid/);
  assert.equal(s.paid, 0n);
  assert.equal((await s.ask(2)).again, true, 'the paid one: the same answer');
  assert.equal((await pair(TN4_A, TN4_B, { trusted: onTestnet4, db, holds: 100_000n }).ask(3)).ok, true, 'the held one takes nothing from an honest exchange');
  const named = pair(A, TN4_B, { trusted: exchangeFederations({ network: 'testnet4', named: A }), db });
  const r = await named.ask(1);
  assert.deepEqual([r.ok, r.msat, named.paid], [true, '100000', 100_000n], r.why);
  // notes of a listed federation taken before are paid out although the other is not listed
  const db2 = new DatabaseSync(':memory:');
  await pair(TN4_A, B, { trusted: () => true, db: db2, sendFails: true }).ask(4);
  assert.equal((await pair(TN4_A, B, { trusted: onTestnet4, db: db2 }).ask(4)).ok, true);
});

test('#6747 the seat hands its list to the exchange and to its keeper', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /exchangeFederations\(\{ network: localNetwork, named: process\.env\.ARENA_EXCHANGE_FEDERATIONS \}\)/);
  assert.match(src, /createEcashExchange\(\{[^}]*trusted: exchangeTrusts/);
  assert.match(src, /seatExchangeKeeperFromEnv\(\{[\s\S]{0,200}trusted: exchangeTrusts/);
});
