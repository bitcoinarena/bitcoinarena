// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4025 (follow-up of #4015): the exchange keeper keeps every federation a round can be in filled, not only the home one; a keeper
// wallet step that does not answer ends with a reason instead of hanging until the run is killed; a seat runs the same keeper in itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepPass, seatTargets, servedFederations, createSeatExchangeKeeper, fundWhy, seatExchangeKeeperFromEnv, parseLevels } from '../src/exchange-liquidity.js';
import { exchangeFederations } from '../src/exchange-federations.js';
import { passTargets } from '../tools/exchange-liquidity-keeper.mjs';

const H = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';
const A = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';
const B = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73';
const C = 'cc'.repeat(32);
const TOOL = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet-ecash.mjs');

function fakeIo({ holds, wallet = {}, gwHolds = null }) {
  const did = { funded: [], minted: [], received: [], signals: [], used: [] };
  const io = {
    offer: async (seat, fed) => { if (holds[`${seat}|${fed}`] === undefined) throw new Error('seat silent'); return BigInt(holds[`${seat}|${fed}`]) * 1000n; },
    fund: async (fed, gw, sat) => { did.funded.push([fed, gw, sat]); return gwHolds && sat > (gwHolds[gw] ?? 0) ? { ok: false, why: 'not paid: FAILURE_REASON_INCORRECT_PAYMENT_DETAILS' } : (gwHolds && (gwHolds[gw] -= sat), { ok: true }); },
    mint: async (fed, msat) => { did.minted.push([fed, msat]); return { file: `n${did.minted.length}`, ecash: `fedimint${did.minted.length}`, msat }; },
    leftovers: async () => [],
    receive: async (dataDir, ecash) => { did.received.push([dataDir, ecash]); return { state: 'Success' }; },
    markUsed: async (file) => { did.used.push(file); },
    signal: async (text) => { did.signals.push(text); },
    walletMsat: async (fed) => BigInt(wallet[fed] || 0) * 1000n,
  };
  return { io, did };
}

const SEATS = [1, 2, 3].map((n) => ({ url: `http://s${n}`, homeFederation: H, homeDir: '/c/home', clientsDir: `/c/federations-seat-${n}` }));

test('#4025 every served federation is a target: the shared home client once, the own client of the first seats elsewhere, a federation nobody holds reported', () => {
  const have = new Set([`/c/federations-seat-1/${A}/client.db`, `/c/federations-seat-2/${A}/client.db`, `/c/federations-seat-3/${A}/client.db`, `/c/federations-seat-2/${B}/client.db`]);
  const { targets, missing } = seatTargets({ seats: SEATS, federations: [H, A, B, C], exists: (p) => have.has(p), perFederation: 2 });
  const of = (f) => targets.filter((t) => t.federation === f);
  assert.equal(of(H).length, 1); assert.deepEqual(of(H)[0].seats, ['http://s1', 'http://s2', 'http://s3']); assert.equal(of(H)[0].dataDir, '/c/home');
  assert.deepEqual(of(A).map((t) => t.dataDir), [`/c/federations-seat-1/${A}`, `/c/federations-seat-2/${A}`], 'two seats per federation, not every seat');
  assert.deepEqual(of(B).map((t) => t.dataDir), [`/c/federations-seat-2/${B}`]);
  assert.deepEqual(missing, [C]);
});

test('#4025 the served federations: OPEN, DRAINING and CRITICAL (number or word), never CLOSED or HALTED', () => {
  assert.deepEqual(servedFederations([{ federation: H, status: 'OPEN' }, { federation: A, status: 2 }, { federation: B, status: 'CLOSED' }, { federation: C, status: 'HALTED' }, { federation: H, status: 1 }]), [H, A]);
});

test('#4025 the measured case: 4dc88be7 and b18947f0 run low at the seats -> each is filled, and a federation with no client is an alert', async () => {
  const targets = [{ federation: A, dataDir: '/c/s2/a', seats: ['http://s2'] }, { federation: B, dataDir: '/c/s2/b', seats: ['http://s2'] }];
  const { io, did } = fakeIo({ holds: { [`http://s2|${A}`]: 3970, [`http://s2|${B}`]: 204 } });
  const state = {};
  const rows = await keepPass({ targets, missing: [C], io, gateways: ['G'], lowSat: 10000, fillSat: 40000, state, nowMs: 1e12 });
  assert.deepEqual(did.received.map((r) => r[0]), ['/c/s2/a', '/c/s2/b']);
  assert.deepEqual(did.minted, [[A, (40000n - 3970n) * 1000n], [B, (40000n - 204n) * 1000n]]);
  assert.equal(rows.find((r) => r.federation === C).did, 'cannot top up');
  assert.equal(did.signals.length, 1); assert.match(did.signals[0], /cccccccc.*no seat holds a client/);
});

test('#4025 what the keeper wallet holds already (a claim that came after its run was stopped) is minted before anything is bought', async () => {
  const targets = [{ federation: A, dataDir: '/c/a', seats: ['http://s1'] }];
  let x = fakeIo({ holds: { [`http://s1|${A}`]: 0 }, wallet: { [A]: 30000 } });
  let rows = await keepPass({ targets, io: x.io, gateways: ['G'], lowSat: 8000, fillSat: 25000, state: {}, nowMs: 1e12 });
  assert.equal(x.did.funded.length, 0, 'nothing bought: 30,000 sat in the wallet cover 25,000 + the fee');
  assert.deepEqual(x.did.minted, [[A, 25000000n]]); assert.equal(rows[0].did, 'topped up');
  x = fakeIo({ holds: { [`http://s1|${A}`]: 0 }, wallet: { [A]: 10000 } });
  rows = await keepPass({ targets, io: x.io, gateways: ['G'], lowSat: 8000, fillSat: 25000, state: {}, nowMs: 1e12 });
  assert.deepEqual(x.did.funded, [[A, 'G', 25000 + 100 - 10000]], 'only the rest is bought');
});

test('#4025 passTargets learns the federations from the seats and asks every seat its offer in all of them first (the seat joins there on that ask)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exl-4025-'));
  writeFileSync(join(dir, 'seats.json'), JSON.stringify(SEATS.slice(0, 2)));
  const asked = [];
  const joined = new Set();
  const r = await passTargets({ KEEPER_SEATS: join(dir, 'seats.json') }, {
    learn: async () => ({ federations: [H, A], invites: new Map([[A, 'fed1a']]) }),
    offerAll: async (url, feds) => { asked.push([url, feds]); joined.add(`/c/federations-seat-${url.slice(-1)}/${A}/client.db`); },
    exists: (p) => joined.has(p),
  });
  assert.deepEqual(asked, [['http://s1', [H, A]], ['http://s2', [H, A]]]);
  assert.deepEqual(r.targets.map((t) => `${t.federation.slice(0, 8)} ${t.dataDir}`), [`337ae01a /c/home`, `4dc88be7 /c/federations-seat-1/${A}`, `4dc88be7 /c/federations-seat-2/${A}`]);
  assert.equal(r.invites.get(A), 'fed1a');
});

// ---- the keeper wallet tool against a stand-in lock client (as wf1489-sm10-faucet-2) ----
const FAKE_CLIENT = `
export default async function init() {}
export class LockClient {
  static federationIdOf() { return '${A}'; }
  static async join(invite, fed, seed, store) {
    if (process.env.FAKE_WS) { const ws = new globalThis.WebSocket(process.env.FAKE_WS); console.log(JSON.stringify({ step: 'ws', url: ws.url })); ws.onerror = () => {}; }
    await new Promise((ok) => setTimeout(ok, Number(process.env.FAKE_JOIN_MS || 0))); return new LockClient(); }
  async balanceMsat() { return '0'; }
  async receive() { await new Promise((ok) => setTimeout(ok, Number(process.env.FAKE_INVOICE_MS || 0))); return JSON.stringify({ invoice: 'lnfake', operation: 'op' }); }
}
`;
function tool(args, env) {
  const dir = mkdtempSync(join(tmpdir(), 'exl-4025-tool-'));
  const pkg = join(dir, 'pkg'); mkdirSync(pkg);
  writeFileSync(join(pkg, 'blwp_lock_client.js'), FAKE_CLIENT); writeFileSync(join(pkg, 'blwp_lock_client_bg.wasm'), Buffer.from([0, 97, 115, 109]));
  writeFileSync(join(dir, 'invite'), 'fed1fakeinvite');
  return new Promise((ok) => { let out = ''; const t0 = Date.now();
    const c = spawn(process.execPath, [TOOL, ...args], { env: { ...process.env, ECASH_DIR: join(dir, 'w'), INVITE_FILE: join(dir, 'invite'), WASM_PKG: pkg, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = setTimeout(() => c.kill('SIGKILL'), 20000);
    c.stdout.on('data', (x) => { out += x; }); c.stderr.on('data', (x) => { out += x; });
    c.on('exit', (code, sig) => { clearTimeout(kill); ok({ code, sig, ms: Date.now() - t0, lines: out.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean), out }); }); });
}

test('#4025 the measured hang: a wallet open that does not answer ends with its reason and exit 3, not when the caller kills it', { timeout: 60000 }, async () => {
  const r = await tool(['fund', '1000'], { FAKE_JOIN_MS: '60000', FAUCET_OPEN_MS: '1500', GATEWAY: 'g', FAUCET_LNCLI: '/bin/false', PAYER: 'x|y' });
  assert.equal(r.sig, null, `the run ended by itself (${r.out.slice(-200)})`);
  assert.equal(r.code, 3);
  const to = r.lines.find((l) => l.step === 'timeout');
  assert.ok(to, r.out); assert.match(to.why, /wallet open did not answer/);
  assert.match(fundWhy({ lines: r.lines, err: '', code: 3 }), /wallet open did not answer/);
});

test('#4025 an invoice the gateway does not make ends the fund with its reason; nothing is paid', { timeout: 60000 }, async () => {
  const r = await tool(['fund', '1000'], { FAKE_INVOICE_MS: '60000', FAUCET_INVOICE_MS: '1500', GATEWAY: 'g', FAUCET_LNCLI: '/bin/false', PAYER: 'x|y' });
  assert.equal(r.code, 3, r.out);
  assert.ok(r.lines.some((l) => l.step === 'wallet open'));
  assert.ok(!r.lines.some((l) => l.step === 'paid'));
  assert.match(r.lines.find((l) => l.step === 'timeout').why, /invoice did not answer/);
});

test('#4025 beside the guardians the keeper wallet reaches them at their local doors (the seats\' overrides), not through the Funnel', { timeout: 60000 }, async () => {
  const pub = 'wss://seat-host.example/fed2-4/guardian-next';
  const r = await tool(['balance'], { FAKE_WS: pub, FM_WS_API_CONNECT_OVERRIDES: `${pub}=ws://127.0.0.1:9/guardian-next,${pub}/=ws://127.0.0.1:9/guardian-next/` });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.lines.find((l) => l.step === 'ws').url, 'ws://127.0.0.1:9/guardian-next');
  const plain = await tool(['balance'], { FAKE_WS: pub, FM_WS_API_CONNECT_OVERRIDES: '' });
  assert.equal(plain.lines.find((l) => l.step === 'ws').url, pub, 'unset, nothing changes');
});

// ---- the keeper in the seat ----
test('#4025 the seat keeper fills its own clients of every federation it serves, through its own ports, and alerts when one has no client', async () => {
  const held = { [H]: 50000n * 1000n, [A]: 100n * 1000n };
  const got = [];
  const port = (f) => ({ ecashBalance: async () => held[f], ecashReceive: async (e) => { got.push([f, e]); return { state: 'Success', msat: 0n }; } });
  const minted = [], signals = [];
  const wallet = { fund: async () => ({ ok: true }), mint: async (f, msat) => { minted.push([f, msat]); return { file: 'n', ecash: `fedimint-${f.slice(0, 4)}`, msat }; },
    leftovers: async () => [], markUsed: async () => {}, walletMsat: async () => 0n };
  const k = createSeatExchangeKeeper({ trusted: () => true, federations: async () => [{ federation: H, status: 'OPEN' }, { federation: A, status: 'OPEN' }, { federation: B, status: 'DRAINING' }, { federation: C, status: 'CLOSED' }],
    portOf: async (f) => (held[f] !== undefined ? port(f) : null), wallet, signal: async (t) => { signals.push(t); }, gateways: ['G'], lowSat: 8000, fillSat: 25000, daySat: 200000 });
  const rows = await k.pass();
  assert.deepEqual(got, [[A, 'fedimint-4dc8']]);
  assert.deepEqual(minted, [[A, (25000n - 100n) * 1000n]]);
  assert.equal(rows.find((r) => r.federation === H).did, 'enough');
  assert.equal(rows.find((r) => r.federation === B).did, 'cannot top up', 'served, no client: told');
  assert.ok(!rows.some((r) => r.federation === C), 'a CLOSED federation is not kept');
  assert.equal(signals.length, 1); assert.match(signals[0], /b18947f0/);
});

test('#4025 the seat keeper is off unless its operator turns it on, and says what is missing', () => {
  const logs = [];
  assert.equal(seatExchangeKeeperFromEnv({ env: {}, defaultDir: '/x', federations: () => [], portOf: async () => null, inviteOf: () => null, log: (m) => logs.push(m) }), null);
  assert.equal(logs.length, 0);
  assert.equal(seatExchangeKeeperFromEnv({ env: { ARENA_EXCHANGE_KEEPER: '1' }, defaultDir: '/x', federations: () => [], portOf: async () => null, inviteOf: () => null, log: (m) => logs.push(m) }), null);
  assert.match(logs[0], /ARENA_EXCHANGE_KEEPER_WASM.*not set/);
  const k = seatExchangeKeeperFromEnv({ env: { ARENA_EXCHANGE_KEEPER: '1', ARENA_EXCHANGE_KEEPER_WASM: '/w', ARENA_EXCHANGE_KEEPER_LNCLI: '/l', ARENA_EXCHANGE_KEEPER_PAYER: 'a|b' },
    defaultDir: mkdtempSync(join(tmpdir(), 'exl-4025-seat-')), federations: () => [], portOf: async () => null, inviteOf: () => null, log: () => {} });
  assert.equal(typeof k.pass, 'function');
});

test('#4025 the measured 13:07Z case: the gateways hold 3,324 / 32,653 / 0 sat of b18947f0 - a 39,896 sat buy is refused, halves pass, and what was bought goes in', async () => {
  const targets = [{ federation: B, dataDir: '/c/s1/b', seats: ['http://s1'] }];
  const gw = { a: 3324, b: 32653, c: 0 };
  const { io, did } = fakeIo({ holds: { [`http://s1|${B}`]: 204 }, gwHolds: gw });
  const state = {};
  const rows = await keepPass({ targets, io, gateways: ['b', 'a', 'c'], lowSat: 10000, fillSat: 40000, state, nowMs: 1e12 });
  const bought = state.bought.reduce((a, x) => a + x.sat, 0);
  assert.equal(did.funded[0][2], 39896, 'the whole buy first');
  assert.ok(bought >= 30000, `bought ${bought} of 39,896`);
  assert.equal(did.received.length, 1);
  assert.equal(did.minted[0][1], (40000n - 204n) * 1000n - BigInt(39896 - bought) * 1000n);
  assert.equal(rows[0].did, 'topped up in part');
  assert.equal(did.signals.length, 0, 'above LOW after the part: no alert');
});

test('#4025 a gateway that is down is no reason to halve: each gateway is asked once for the piece', async () => {
  const targets = [{ federation: B, dataDir: '/c/b', seats: ['http://s1'] }];
  const { io, did } = fakeIo({ holds: { [`http://s1|${B}`]: 0 } });
  io.fund = async (fed, g, s) => { did.funded.push([fed, g, s]); return { ok: false, why: 'the keeper wallet did not open' }; };
  const r = await keepPass({ targets, io, gateways: ['a', 'b'], lowSat: 8000, fillSat: 25000, state: {}, nowMs: 1e12 });
  assert.equal(did.funded.length, 2); assert.equal(r[0].did, 'cannot top up');
});

test('#4025 one alert per federation and pass, however many of its targets fail, not again for alertEveryMs; an old #4015 per-target alert counts', async () => {
  const targets = [{ federation: B, dataDir: '/c/s1/b', seats: ['http://s1'] }, { federation: B, dataDir: '/c/s2/b', seats: ['http://s2'] }];
  const fail = () => { const x = fakeIo({ holds: { [`http://s1|${B}`]: 0, [`http://s2|${B}`]: 0 } }); x.io.fund = async () => ({ ok: false, why: 'not paid: FAILURE_REASON_INCORRECT_PAYMENT_DETAILS' }); return x; };
  const state = { alerts: {} };
  let x = fail();
  await keepPass({ targets, io: x.io, gateways: ['a'], lowSat: 8000, fillSat: 25000, state, nowMs: 1e12 });
  assert.equal(x.did.signals.length, 1); assert.match(x.did.signals[0], /b18947f0.*s1\/b.*s2\/b/);
  x = fail();
  await keepPass({ targets, io: x.io, gateways: ['a'], lowSat: 8000, fillSat: 25000, state, nowMs: 1e12 + 2 * 3600000, alertEveryMs: 3 * 3600000 });
  assert.equal(x.did.signals.length, 0, 'not every pass, not every hour');
  x = fail();
  await keepPass({ targets, io: x.io, gateways: ['a'], lowSat: 8000, fillSat: 25000, state: { alerts: { 'b18947f0@/c/s1/b': { ms: 1e12 } } }, nowMs: 1e12 + 600000 });
  assert.equal(x.did.signals.length, 0, 'the alert the #4015 keeper sent is not sent again at the switch');
});

test('#4025 levels per federation: "<prefix>:<low>:<fill>"', async () => {
  const lv = parseLevels(`b18947f0:3000:10000, 4dc8:5000:15000, bad, ff:9:1`);
  assert.deepEqual(lv(B), { lowSat: 3000, fillSat: 10000 }); assert.deepEqual(lv(A), { lowSat: 5000, fillSat: 15000 }); assert.equal(lv(H), null); assert.equal(lv('ff'.repeat(32)), null);
  const { io, did } = fakeIo({ holds: { [`http://s1|${B}`]: 2000, [`http://s1|${H}`]: 2000 } });
  await keepPass({ targets: [{ federation: B, dataDir: '/b', seats: ['http://s1'] }, { federation: H, dataDir: '/h', seats: ['http://s1'] }], io, gateways: ['a'], lowSat: 8000, fillSat: 40000, levelsOf: lv, state: {}, nowMs: 1e12 });
  assert.deepEqual(did.minted, [[B, 8000000n], [H, 38000000n]]);
});

test('#4025 a payment LND calls FAILED ends the fund at once with its reason (no 240 s claim wait)', { timeout: 60000 }, async () => {
  const d = mkdtempSync(join(tmpdir(), 'exl-4025-ln-'));
  const ln = join(d, 'lncli'); writeFileSync(ln, '#!/bin/sh\necho "Payment status: FAILED, reason: FAILURE_REASON_INCORRECT_PAYMENT_DETAILS"\necho "[lncli] FAILED" >&2\nexit 1\n', { mode: 0o755 });
  const r = await tool(['fund', '39896'], { GATEWAY: 'g', FAUCET_LNCLI: ln, PAYER: 'x|y', FAUCET_CLAIM_MS: '15000' });
  assert.equal(r.code, 4, r.out);
  assert.ok(r.ms < 10000, `${r.ms} ms`);
  assert.equal(fundWhy({ lines: r.lines, err: '', code: 4 }), 'not paid: FAILURE_REASON_INCORRECT_PAYMENT_DETAILS');
});

test('#6747 the keeper buys e-cash only of federations the exchange deals in: in the seat and in the tool, a served one not on the list is neither filled, joined nor an alert', async () => {
  const bought = [], signals = [], asked = [];
  const wallet = { fund: async (f) => { bought.push(f); return { ok: true }; }, mint: async (f, msat) => ({ file: 'n', ecash: 'fedimint1', msat }), leftovers: async () => [], markUsed: async () => {}, walletMsat: async () => 0n };
  const keeper = (extra) => createSeatExchangeKeeper({ federations: async () => [H, A, C].map((federation) => ({ federation, status: 'OPEN' })), wallet, signal: async (t) => { signals.push(t); }, gateways: ['G'],
    portOf: async (f) => { asked.push(f); return { ecashBalance: async () => 0n, ecashReceive: async () => ({ state: 'Success' }) }; }, lowSat: 8000, fillSat: 25000, daySat: 200000, ...extra });
  await keeper({ trusted: exchangeFederations({ network: 'testnet4' }) }).pass();
  assert.deepEqual(bought, [H, A]); assert.ok(!asked.includes(C)); assert.deepEqual(signals, []);
  bought.length = 0;
  assert.deepEqual(await keeper({}).pass(), [], 'no list: none'); assert.deepEqual(bought, []);
  const dir = mkdtempSync(join(tmpdir(), 'exl-6747-'));
  writeFileSync(join(dir, 'seats.json'), JSON.stringify(SEATS.slice(0, 1)));
  const offers = [];
  const pass = (env) => passTargets({ KEEPER_SEATS: join(dir, 'seats.json'), ...env }, { learn: async () => ({ federations: [H, C], invites: new Map() }), offerAll: async (_u, f) => { offers.push(f); }, exists: () => true });
  assert.deepEqual((await pass({})).targets.map((t) => t.federation), [H]);
  assert.deepEqual((await pass({ ARENA_EXCHANGE_FEDERATIONS: C })).targets.map((t) => t.federation), [H, C]);
  assert.deepEqual(offers, [[H], [H, C]]);
});
