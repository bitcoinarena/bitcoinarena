// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4801 (wf20 c2-collusion-attest-1): THE BACKUP SET'S GATE (#1328) REFUSES A CONTRADICTION INSTEAD OF HOLDING IT AS EVIDENCE: SEATS SPLIT FINAL / VOID
// (gap in #4114 / #3738 / #4528 - one standing for every seat of a market - at the backup-set door).
// server.js backupOpenFor() opens the backup set only while the seat holds NO attestation. A backup attestation that reaches a seat after a
// primary one is refused at the door (409, never held - not even as evidence), while a primary attestation that reaches a seat after a backup
// one is held and the round goes VOID (dispute). Chain: the primary set is silent past resolve + deadline/2 (a near tie inside it, or two
// colluding primary attestors withholding the signatures that complete it); the backup set signs one side; the colluders then release the
// completed primary attestation of the other side to seat a at the moment the backup attestation goes to seat b, and each seat's hand-on
// carries the other one over. Seat a: primary held, the backup refused -> FINAL. Seat b: backup held, the primary taken -> VOID (dispute).
// Both terminal: neither the settlement nor the return door reaches its threshold.
// SAFE: whatever order the two standing attestations arrive in, every seat of the market ends on the same state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { testAttestedGame, attestorSign, testDevKey } from './plugins/sign.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const TERMS = { nodeFeeBps: 50, donationBps: 50, question: 'Is BTC/USD up?', resolveAfterCloseMs: 60000n, deadlineAfterResolveMs: 600000n, sourceRule: 'median of test feeds' };
const NAME = 'btc-updown-wf20-c2-1';
const BASE_GAME = testAttestedGame({ name: NAME, outcomes: ['Up', 'Down'], marketTerms: TERMS });
const BACKUP = ['backup x', 'backup y', 'backup z'].map((w) => testDevKey(`attestor: ${w}`)).sort((x, y) => Buffer.compare(Buffer.from(x.pubkey), Buffer.from(y.pubkey)));
const { signature: _unused, ...BODY } = BASE_GAME.registration.manifest;
const MANIFEST = signManifest({ ...BODY, backupAttestors: { attestors: BACKUP.map((k) => k.pubkey), threshold: 2 } }, testDevKey(NAME));
const REG = Object.freeze({ ...BASE_GAME.registration, manifest: MANIFEST, gameId: gameIdOf(MANIFEST) });
const [A0, A1] = BASE_GAME.attestors;

const S = 1788200000000n;
const VERSION = Number(process.env.WF20_VERSION || 40);
const C = {
  networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: REG.gameId, simCoreHash: new Uint8Array(32),
  startTimeMs: S - 900000n, entryCloseMs: S - 60000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1_000_000n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: VERSION, ...(VERSION >= 40 ? { marketKind: 'pool' } : {}),
};
const RID = roundId(C);
const RESOLVE = C.entryCloseMs + TERMS.resolveAfterCloseMs;
const BACKUP_OPENS = Number(RESOLVE + TERMS.deadlineAfterResolveMs / 2n);

async function seat(clock) {
  const d = await serve(openStore(':memory:'), { plugins: [REG], port: 0, roundClock: () => { const t = clock.ms; if (clock.tick) { clock.tick = false; clock.ms += 1; clock.ticked = true; } return t; }, funded: () => true });
  d.round.db.prepare('INSERT OR IGNORE INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(RID, encodeRoundContract(C), 1);
  return d;
}

test('wf20 c2-1: a primary attestation and a backup attestation of the other outcome, arriving in opposite orders, leave one seat FINAL and the other VOID', { timeout: 60000 }, async () => {
  const clock = { ms: BACKUP_OPENS + 1000 };
  const a = await seat(clock), b = await seat(clock);
  try {
    const up = { roundId: RID, outcome: 0, observedAtMs: RESOLVE }, down = { roundId: RID, outcome: 1, observedAtMs: RESOLVE };
    // the primary set's attestation (2 of 3: the silent set completed late) and the backup set's (2 of 3), each standing on its own
    const primaryUp = encodeAttestation({ ...up, signatures: [A0, A1].map((k) => attestorSign(k, up)) });
    const backupDown = encodeAttestation({ ...down, signatures: [BACKUP[0], BACKUP[1]].map((k) => attestorSign(k, down)) });
    const post = async (d, bytes) => { const r = await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(RID)}`, { method: 'POST', body: bytes }); return `${r.status} ${(await r.text()).slice(0, 220)}`; };
    // the same instant at two seats: the primary to seat a, the backup to seat b
    const aFirst = await post(a, primaryUp), bFirst = await post(b, backupDown);
    // the other one reaches each seat a moment later (its peer's hand-on, or anybody's post)
    clock.ms += 200;
    const aSecond = await post(a, backupDown), bSecond = await post(b, primaryUp);
    // long past the deadline, the window and the grace
    clock.ms = Number(RESOLVE + TERMS.deadlineAfterResolveMs) + 3600000;
    const stateOf = async (d) => { const t = await (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(RID)}`)).text(); let o; try { o = JSON.parse(t); } catch { return `TEXT ${t.slice(0, 200)}`; } return `${o.market || o.state}${o.reason ? `/${o.reason}` : ''}`; };
    const states = [await stateOf(a), await stateOf(b)];
    console.log('  wf20 c2-1:', JSON.stringify({ version: VERSION, aFirst, bFirst, aSecond, bSecond, states }));
    assert.ok(!states[0].startsWith('TEXT'), `setup: ${states[0]}`);
    assert.match(aFirst, /^20[01]/, 'setup: seat a took the primary attestation');
    assert.match(bFirst, /^20[01]/, 'setup: seat b took the backup attestation');
    assert.equal(states[0], states[1], `the backup gate split the market: seat a ${states[0]} (refused the backup: ${aSecond}), seat b ${states[1]} (took the primary: ${bSecond})`);
  } finally { await a.close(); await b.close(); }
});

// kanban #4801: the rule the fix keeps - a first set that spoke BEFORE the backup opened was not silent, so the backup stays shut at that seat
test('audit-4801: a first-set attestation taken before resolve + deadline/2 still keeps the backup set out', { timeout: 60000 }, async () => {
  const clock = { ms: BACKUP_OPENS - 1000 };
  const a = await seat(clock);
  try {
    const up = { roundId: RID, outcome: 0, observedAtMs: RESOLVE }, down = { roundId: RID, outcome: 1, observedAtMs: RESOLVE };
    const primaryUp = encodeAttestation({ ...up, signatures: [A0, A1].map((k) => attestorSign(k, up)) });
    const backupDown = encodeAttestation({ ...down, signatures: [BACKUP[0], BACKUP[1]].map((k) => attestorSign(k, down)) });
    const post = async (bytes) => { const r = await fetch(`http://127.0.0.1:${a.port}/outcome?round=${toHex(RID)}`, { method: 'POST', body: bytes }); return `${r.status} ${(await r.text()).slice(0, 220)}`; };
    assert.match(await post(primaryUp), /^20[01]/, 'the first set spoke in time');
    clock.ms = BACKUP_OPENS + 1000;
    assert.match(await post(backupDown), /^409 .*backup attestors/, 'the backup set is not consulted: its first set was not silent');
  } finally { await a.close(); }
});

const LATE_7977 = Number(RESOLVE + TERMS.deadlineAfterResolveMs) + 3600000;
const post7977 = async (d, bytes) => { const r = await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(RID)}`, { method: 'POST', body: bytes }); return `${r.status} ${(await r.text()).slice(0, 160)}`; };
const said7977 = (outcome, ks) => { const body = { roundId: RID, outcome, observedAtMs: RESOLVE }; return encodeAttestation({ ...body, signatures: [...ks].sort((x, y) => Buffer.compare(Buffer.from(x.pubkey), Buffer.from(y.pubkey))).map((k) => attestorSign(k, body)) }); };
const state7977 = async (d) => { const o = await (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(RID)}`)).json(); return o.market || o.state; };
test('#7977: the backup set opens while a seat takes its outcome - judged and filed at one moment, both seats end alike', { timeout: 60000 }, async () => {
  const ca = { ms: BACKUP_OPENS - 1 }, cb = { ms: BACKUP_OPENS + 5 };
  const a = await seat(ca), b = await seat(cb);
  try {
    const get = a.round.get.bind(a.round); let armed = false;
    a.round.get = (r) => { if (!armed && ca.sent) { armed = true; ca.tick = true; } return get(r); };
    ca.sent = true;
    await post7977(a, said7977(0, [BACKUP[0], BACKUP[1]])); await post7977(b, said7977(0, [BACKUP[0], BACKUP[1]]));
    ca.ms = cb.ms = BACKUP_OPENS + 1000;
    await post7977(a, said7977(0, [BACKUP[0], BACKUP[1]]));   // seat b's hand-on, posted again after a 409
    await post7977(a, said7977(1, [BACKUP[0], BACKUP[2]])); await post7977(b, said7977(1, [BACKUP[0], BACKUP[2]]));
    ca.ms = cb.ms = LATE_7977;
    const states = [await state7977(a), await state7977(b)];
    assert.ok(ca.ticked); assert.equal(states[0], states[1]);
  } finally { await a.close(); await b.close(); }
});
