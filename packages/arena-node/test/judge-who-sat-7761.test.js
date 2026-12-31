// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A JUDGE COUNTS THE FINALs AND ACKS OF THE NODES THAT SAT (kanban #7761): nine are drawn for a round, seven of them sit, and the seating
// certificate says which. A served seat of its own store judges the proof, with a census, a draw and a certificate read off its own chain and doors.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { entryId, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { computePayoutTable, netStakeMsat } from '../../arena-protocol/src/payout.js';
import { payoutRuleForRound, gameIdOf, RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { encodePlayerResult, joinSignedResult } from '../../arena-protocol/src/result.js';
import { runOf } from '../../arena-protocol/src/rerun.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { lockSettlement } from '../../arena-protocol/src/lock-settlement.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { signSettlementAck, settlementAckId, encodeSettlementTable, settlementTableId, planTableBuild } from '../../arena-protocol/src/settlement-ack.js';
import { encodeFraudProof, encodeSlashProof, joinTableSlashEvidence, TABLE_IS_NOT_F } from '../../arena-protocol/src/slash.js';
import { encodeSeatingCertificate, seatingId, signSeatingBound, signSeen } from '../../arena-protocol/src/seating.js';
import { createSlashStarter } from '../src/slash-start-run.js';
import { byWhoSat } from '../src/arbiter.js';
import { createProofJudge } from '../src/proof-judge.js';
import { seatingAgent } from '../src/seating-agent.js';
import { pruneUnusedRounds, unusedRoundGoesAt } from '../src/transcript-prune.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testGame, testDevKey } from './plugins/sign.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { holdManifest } from '../../arena-protocol/src/game-registry.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor } from './window-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const point = (n) => schnorr.Point.BASE.multiply(BigInt(`0x${toHex(b32(n))}`)).toBytes(true);
const SECRETS = Array.from({ length: 24 }, (_, i) => b32(i + 1)), KEYS = SECRETS.map((k) => schnorr.getPublicKey(k));
const secretOf = new Map(KEYS.map((k, i) => [toHex(k), SECRETS[i]]));
const by = (key) => (m) => schnorr.sign(m, secretOf.get(toHex(key)));
const oneKey = (recipientPk, label) => [{ recipientPk, shareBps: 10000, label }];
const VERSIONS = Array.from({ length: 42 }, (_, i) => i + 1);
const GAME = testGame({ name: 'who-sat', version: 1, runTicksMax: 65535, minScore: 1, cores: NEXTBLOCK.cores });
// a game of two at a table: its rounds are seated by the table's first (known-game.js tableAnchorOf)
const TABLE_GAME = signManifest({ ...GAME.manifest, gameName: 'who-sat-table', resultType: RESULT_TYPE.HEAD_TO_HEAD, cores: GAME.manifest.cores.slice(0, 1), runTicksMax: 0, minScore: 2, players: 2, moveCount: 3, revealWindowMs: 60000n, requiredProtocolVersion: 40,
  roundFacts: { sharedWorld: [], seatsPerTable: 2 } }, testDevKey('who-sat'));

/** One round of protocol 42 whose 24 bonded seats' census draws nine; `seat()` serves a judge that holds the round. */
async function world(seats) {
  const slot = bondedChainSlot();
  const shift = BigInt(Date.now() + 3600000) - 60500n, base = contractFor(KEYS);
  const draft = { ...base, gameId: GAME.gameId, protocolVersion: 42, nodes: [], gameVerifySlots: 7, settlementSlots: 7,
    committeeTimeMs: base.committeeTimeMs + shift, startTimeMs: base.startTimeMs + shift, entryCloseMs: base.entryCloseMs + shift };
  const bonded = bondedChainFor(KEYS, draft, slot, { hostedGames: [GAME.gameId], protocolVersions: VERSIONS, signers: SECRETS, endpoints: KEYS.map(() => 'ws://127.0.0.1:1') });
  const c = { ...draft, censusRoot: bonded.censusRoot };
  const seat = async (path = ':memory:') => {
    const d = await serve(openStore(path), { plugins: [GAME], port: 0, funded: () => true, seatingOn: true, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
    seats.push(d);
    return { d, rid: d.round.open(c) };
  };
  const { d, rid } = await seat(), chosen = d.roster.committeeFor(rid, 'settlement'), census = d.roster.censusFor(rid);
  assert.equal(chosen.ok, true, chosen.why); assert.equal(census.ok, true, census.why);
  const drawn = chosen.drawn.map((e) => e.pubkey);
  assert.equal(drawn.length, 9);
  return { c, rid, seat, drawn, sat: drawn.slice(0, 7), spares: drawn.slice(7), bondOf: (k) => census.entries.find((e) => toHex(e.pubkey) === toHex(k)), entries: census.entries, port: slot.port, fees: await slot.port.fees() };
}

/** The certificate the seated make of themselves, and its POST to a seat's door. */
function certificate(w, seated, role = 'settlement') {
  const s = { roundId: w.rid, role, seated }, present = [...seated].sort((a, b) => Buffer.compare(a, b));
  const seen = { seating: seatingId(s), roundId: w.rid, role, present, leftOut: [] };
  return encodeSeatingCertificate({ ...s, signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeatingBound(s, by(k)) })),
    seen: [{ present, leftOut: [], signatures: seated.map((k) => ({ nodePubkey: k, signature: signSeen(seen, by(k)) })) }] });
}
const hand = async (d, cert) => { const r = await fetch(`http://127.0.0.1:${d.port}/seating`, { method: 'POST', body: cert }); return [r.status, await r.text()]; };

/** What the round settled on, F of A's win and B's loss, acked by all who sat; and the proof against `accused` with `finals` on B's run. */
function settled(w, manifest = GAME.manifest) {
  const E = [1, 2].map((n) => ({ roundId: w.rid, playerPubkey: point(0x60 + n).slice(1), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: w.c.stakeMsat, feeMsat: w.c.stakeMsat / 10n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: b32(0), stakePoint: point(0x10 + n), feePreimage: b32(0x20 + n), stakeLockOutpoint: { txid: b32(0x30 + n), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x30 + n), outIdx: 1n },
    claimKeyAttestationRef: b32(0) }));
  const said = [['DELIVERED', 900], ['FAILED', 0]], rule = payoutRuleForRound(w.c, manifest);
  assert.equal(rule.ok, true, rule.why);
  const rows = E.map((e, i) => ({ entryId: entryId(e), pubkey: e.playerPubkey, outcome: said[i][0], score: said[i][1], stakeMsat: e.stakeMsat, feeMsat: e.feeMsat, donationMsat: 0n }));
  const how = { roundId: w.rid, entries: rows, minScore: w.c.minScore, payoutShares: rule.payoutShares };
  const f = computePayoutTable({ ...how, protocolVersion: w.c.protocolVersion });
  const plan = lockSettlement({ ...how, fees: w.fees, contract: w.c, gifts: { recipients: { network: oneKey(point(0x51), 'protocol devs'), game: oneKey(point(0x52), 'the game\'s author') }, reserveKey: point(0x72) }, signerNodes: { gameVerify: w.sat, settlement: w.sat },
    locks: new Map(E.map((e) => [toHex(e.playerPubkey), { outpoint: e.stakeLockOutpoint, amountMsat: netStakeMsat(e), refundPk: refundKeyOf(e.playerPubkey) }])),
    feeLocks: new Map(E.map((e) => [toHex(e.playerPubkey), { outpoint: e.feeLockOutpoint, amountMsat: e.feeMsat, preimage: e.feePreimage }])) });
  assert.equal(plan.ok, true, plan.why);
  const idOf = new Map(E.map((e) => [toHex(e.playerPubkey), entryId(e)]));
  const honest = { roundId: w.rid, rows: f.activated.map((e, i) => ({ entryId: e.entryId, pubkey: e.pubkey, amountMsat: f.table[i].amountMsat, outcome: e.outcome, score: e.score })),
    claimPk: point(0x71), ...planTableBuild(plan, (x) => idOf.get(toHex(x.pubkey))) };
  const ackOf = (table) => ({ roundId: w.rid, payoutTableId: settlementTableId(table), settlementBodyId: b32(0x77) });
  const at = BigInt(windowsOf(w.c).finalAfterMs) + 1n;
  /** `finals` signers of the run `outcome`/`score` of entry `n`, whoever they are: a FINAL is checked by its own signature. */
  const finalOf = (n, [outcome, score], signers) => {
    const r = { roundId: w.rid, playerPubkey: E[n].playerPubkey, outcome, score, transcriptHash: b32(0x44 + n), simCoreHash: w.c.simCoreHash, nodePubkey: w.sat[0] };
    return { entry: E[n], signedResult: joinSignedResult(encodePlayerResult(r), new Uint8Array(64).fill(7)),
      finalSigs: signers.map((k) => signFinalSig({ roundId: w.rid, entryId: entryId(E[n]), runId: runOf(r), signerPubkey: k, signedAtMs: at }, by(k))) };
  };
  const proof = (accused, finals, { table = honest, ackers = w.sat } = {}) => {
    const ack = ackOf(table), bond = w.bondOf(accused), signed = (k) => signSettlementAck(ack, k, by(k));
    const body = encodeSlashProof({ roundId: w.rid, playerPubkey: b32(0), nodePubkey: accused, transcriptHash: ack.payoutTableId, signedResultId: settlementAckId(ack), bondTxid: bond.txid, bondVout: bond.vout });
    return encodeFraudProof({ contract: encodeRoundContract(w.c), evidence: joinTableSlashEvidence(body, { signedAck: signed(accused), acks: ackers.map(signed), table: encodeSettlementTable(table), entries: E, finals }) });
  };
  return { E, honest, finalOf, proof };
}

const SERVED = [];
let w, s;
before(async () => { w = await world(SERVED); s = settled(w); });
after(async () => { for (const d of SERVED) await d.close(); });
const INVENTED = ['DELIVERED', 800];
const judged = (d, proof) => d.judge.proofBytes(proof);

test('#7761 the honest table of a round, by the FINALs it settled on, is no offence', async () => {
  const { d } = await w.seat(), v = await judged(d, s.proof(w.sat[0], [s.finalOf(0, ['DELIVERED', 900], w.sat), s.finalOf(1, ['FAILED', 0], w.sat)]));
  assert.equal(v.verdict, false, v.why);
  assert.match(v.why, /exactly F/);
});

test('#7761 an invented result that three who sat and two spares signed: the honest seat is not guilty, with its certificate or without one', async () => {
  const { d } = await w.seat(), proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, [...w.sat.slice(4), ...w.spares])]);
  const blind = await judged(d, proof);
  assert.equal(blind.verdict, undefined, blind.why);
  const [status, why] = await hand(d, certificate(w, w.sat));
  assert.equal(status, 201, why);
  const seen = await judged(d, proof);
  assert.equal(seen.verdict, undefined, seen.why);
});

test('#7761 the control: signed by five who sat it convicts by the certificate', async () => {
  const { d } = await w.seat(), proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, w.sat.slice(2))]);
  const [status, why] = await hand(d, certificate(w, w.sat));
  assert.equal(status, 201, why);
  const v = await judged(d, proof);
  assert.equal(v.verdict, true, v.why);
  assert.equal(v.held.offence, TABLE_IS_NOT_F);
});

test('#7761 the control: two who sat and two spares are too few, whoever counts', async () => {
  const { d } = await w.seat(), proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, [...w.sat.slice(5), ...w.spares])]);
  assert.equal((await judged(d, proof)).verdict, false);
});

test('#7761 acks are counted by who sat too: three of them and two spares over a false table convict nobody by the certificate', async () => {
  const { d } = await w.seat(), table = { ...s.honest, rows: s.honest.rows.map((r, i) => (i ? r : { ...r, amountMsat: r.amountMsat + 1000n })) };
  const three = s.proof(w.sat[0], [], { table, ackers: [...w.sat.slice(0, 3), ...w.spares] }), five = s.proof(w.sat[0], [], { table, ackers: w.sat.slice(0, 5) });
  for (const proof of [three, five]) assert.equal((await judged(d, proof)).verdict, undefined);
  const [status, why] = await hand(d, certificate(w, w.sat));
  assert.equal(status, 201, why);
  assert.equal((await judged(d, three)).verdict, undefined);
  const held = await judged(d, five);
  assert.equal(held.verdict, true, held.why);
});

test('#7761 a certificate that leaves the accused out is not its word: the judge cannot say, whoever signed the result', async () => {
  const { d } = await w.seat(), without = [...w.sat.slice(1), w.spares[0]], proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, without)]);
  const [status, why] = await hand(d, certificate(w, without));
  assert.equal(status, 201, why);
  const v = await judged(d, proof);
  assert.equal(v.verdict, undefined, v.why);
  assert.match(v.why, /by no seating certificate held here that the accused signed/);
});

test('#7761 guilty by a certificate the accused signed, no other one takes that back, whichever came first', async () => {
  const [spare] = w.spares, both = w.sat.slice(0, 6), older = [...both, spare];   // the draw's order puts `older` before w.sat
  for (const [name, accused, signers, [one, by], [other, after]] of [
    ['the five guilty make one of themselves', w.sat[0], w.sat.slice(2), [w.sat, true], [w.sat.slice(0, 5), true]],
    ['the other leaves the accused out', spare, both.slice(1), [older, true], [w.sat, true]],
    ['four of the five signers sit by the other', w.sat[0], [...both.slice(2), spare], [older, true], [w.sat, true]],
    ['only by the other the five sat', w.sat[0], w.sat.slice(2), [older, undefined], [w.sat, true]],
    ['three who sat and two spares make one of themselves against an honest seat', w.sat[0], [...w.sat.slice(4), ...w.spares], [w.sat, undefined], [[...w.sat.slice(4), ...w.spares], undefined]],
  ]) {
    const [first, last] = [(await w.seat()).d, (await w.seat()).d], proof = s.proof(accused, [s.finalOf(1, INVENTED, signers)]);
    assert.equal((await hand(first, certificate(w, one)))[0], 201);
    assert.equal((await judged(first, proof)).verdict, by, `${name}: by one`);
    await hand(first, certificate(w, other));
    for (const c of [other, one]) await hand(last, certificate(w, c));
    for (const d of [first, last]) assert.equal((await judged(d, proof)).verdict, after, `${name}: by both`);
  }
});

test('#7761 a slash that has started: asked at its release, the judge says guilty whatever certificates came since, over a restart too', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'who-sat-')), 'arena.db'), accused = w.sat[0], proof = s.proof(accused, [s.finalOf(1, INVENTED, w.sat.slice(2))]);
  const atRelease = async (d) => (await d.judge.proofBytes(proof, { startHeight: 400 })).verdict, { d } = await w.seat(path);
  assert.equal((await hand(d, certificate(w, w.sat)))[0], 201);
  assert.equal((await judged(d, proof)).verdict, true, 'the start');
  // six guilty of the seven, the accused among them: every seating they can make of themselves
  const own = [w.sat.slice(0, 6), ...w.sat.slice(0, 6).map((k) => w.sat.slice(0, 6).filter((x) => x !== k))];
  for (const seats of own) { await hand(d, certificate(w, seats)); assert.equal(await atRelease(d), true); }
  await d.close();
  const again = (await w.seat(path)).d;
  assert.equal(await atRelease(again), true, 'judged anew by what the store holds');
  for (const seats of own) await hand(again, certificate(w, seats));
  assert.equal(await atRelease(again), true);
});

test('#7761 a slash that is still open: a seat that did not sit deletes its unused rounds, and after a restart it says guilty as before', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'who-sat-')), 'arena.db'), proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, w.sat.slice(2))]);
  const atRelease = async (d) => (await d.judge.proofBytes(proof, { startHeight: 400 })).verdict, { d, rid } = await w.seat(path), { db } = d.round;
  assert.equal((await hand(d, certificate(w, w.sat)))[0], 201);
  assert.equal((await judged(d, proof)).verdict, true, 'the start');
  db.exec('CREATE TABLE IF NOT EXISTS slash_holds (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL, bond TEXT NOT NULL, seen_ms INTEGER NOT NULL, over INTEGER)');
  db.prepare("INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms) VALUES ('s', 400, ?, 'p', ?, 'b', 0)").run(toHex(rid), toHex(w.sat[0]));
  pruneUnusedRounds({ db, nowMs: Number(w.c.entryCloseMs) + 30 * 86400000 });
  await d.close();
  const again = (await w.seat(path)).d;
  assert.equal(await atRelease(again), true);
});

test('#7761 a slash of a table\'s later round that starts when that round has gone, and then its first one with the certificate: guilty at the start, guilty at the release', async () => {
  holdManifest(TABLE_GAME);
  const base = { ...w.c, gameId: gameIdOf(TABLE_GAME), seriesId: b32(0x5e), roundIndex: 0 };
  const later = { ...base, roundIndex: 3, startTimeMs: base.startTimeMs + 24000n, entryCloseMs: base.entryCloseMs + 24000n }, [first, third] = [base, later].map((c) => ({ ...w, c, rid: roundId(c) }));
  const db = openStore(':memory:');
  for (const x of [first, third]) db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(x.rid, encodeRoundContract(x.c));
  const held = () => Number(db.prepare('SELECT COUNT(*) AS n FROM rounds').get().n);
  // a seat as it comes up on that store
  const judge = () => {
    const get = (rid) => db.prepare('SELECT * FROM rounds WHERE round_id = ?').get(Buffer.from(rid)) || null;
    const { seatingsOf } = seatingAgent({ round: { db, pubkey: w.spares[0], get }, roster: [], sign: () => new Uint8Array(64), verify: (sig, m, k) => schnorr.verify(sig, m, k) });
    return createProofJudge({ contractIs: async () => ({ ok: true }), committeeOf: () => ({ ok: true, committee: w.drawn }), censusOf: () => ({ ok: true, entries: w.entries }), seatingsOf, manifestOf: () => TABLE_GAME,
      clientOf: async () => ({ fees: () => w.port.fees(), txid: async (build) => Buffer.from((await w.port.settle(build)).txid, 'hex'), bodyId: async (build) => Buffer.from((await w.port.arenaSettle(build)).bodyId, 'hex') }) });
  };
  judge();   // the seating's tables are made by it
  db.prepare('INSERT INTO seat_certs (round_id, role, cert) VALUES (?, ?, ?)').run(first.rid, 'settlement', certificate(first, w.sat));
  const table = settled(third, TABLE_GAME), proof = table.proof(w.sat[0], [table.finalOf(1, INVENTED, w.sat.slice(2))]), day = 86400000, gone = unusedRoundGoesAt(later, Number(roundEndMs(later)));
  pruneUnusedRounds({ db, nowMs: gone + 1000 });
  assert.equal(held(), 1, 'the later round has gone, its first one has not');
  const start = await judge()(proof);
  assert.equal(start.verdict, true, start.why);
  db.exec('CREATE TABLE slash_holds (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL, bond TEXT NOT NULL, seen_ms INTEGER NOT NULL, over INTEGER)');
  db.prepare("INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms) VALUES ('s', 400, ?, 'p', ?, 'b', 0)").run(toHex(third.rid), toHex(w.sat[0]));
  pruneUnusedRounds({ db, nowMs: gone + 3 * day });
  assert.equal(held(), 0);
  const release = await judge()(proof, { startHeight: 400 });
  assert.equal(release.verdict, true, release.why);
  assert.equal((await judge()(proof)).verdict, undefined, 'a holder asked for a start only now cannot say');
});

test('#7761 who sat is asked before a slash starts and not after: without a certificate a seat cannot say at the start, and holds a slash that has started to the drawn', async () => {
  const { d } = await w.seat(), started = { startHeight: 400 }, proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, w.sat.slice(2))]);
  const after = await d.judge.proofBytes(proof, started);
  assert.deepEqual([after.verdict, after.held?.offence], [true, TABLE_IS_NOT_F], after.why);
  assert.equal((await judged(d, proof)).verdict, undefined, 'its answer for a started slash is none for a start');
  const few = s.proof(w.sat[0], [s.finalOf(1, INVENTED, [...w.sat.slice(5), ...w.spares])]);
  assert.equal((await d.judge.proofBytes(few, started)).verdict, false, 'and nobody is guilty there whom the drawn do not convict');
});

test('#7761 every number of signers: guilty only where five who sat signed, not guilty only where the drawn are too few', async () => {
  const blind = (await w.seat()).d, holder = (await w.seat()).d, [status, why] = await hand(holder, certificate(w, w.sat));
  assert.equal(status, 201, why);
  for (let sat = 0; sat <= 7; sat++) for (let spare = 0; spare <= 2; spare++) {
    if (!sat && !spare) continue;
    const proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, [...w.sat.slice(7 - sat), ...w.spares.slice(0, spare)])]), byDrawn = sat + spare >= 5;
    assert.equal((await judged(blind, proof)).verdict, byDrawn ? undefined : false, `${sat} who sat and ${spare} spares, no certificate`);
    assert.equal((await judged(holder, proof)).verdict, sat >= 5 || (byDrawn ? undefined : false), `${sat} who sat and ${spare} spares, by the certificate`);
  }
});

test('#7761 a certificate counts only against a seat that signed it, and one is enough', () => {
  const [accused, other] = w.sat, drawn = w.drawn, over = (seats) => ({ slashed: seats.length !== 3, why: `over ${seats.length}` });
  const guilty = w.sat, clear = w.sat.slice(0, 3), others = [other];
  for (const [name, seatings, verdict] of [
    ['none', [], undefined], ['guilty by the only one', [guilty], true], ['a later one clears it', [guilty, clear], true], ['an older one clears it', [clear, guilty], true],
    ['it did not sign the other', [guilty, others], true], ['it signed none', [others], undefined], ['clear by the only one', [clear], undefined],
  ]) assert.equal(byWhoSat({ over, drawn, accused, seatings: () => seatings }).slashed, verdict, name);
  assert.equal(byWhoSat({ over: () => ({ slashed: false, why: 'not over the drawn' }), drawn, accused, seatings: () => assert.fail('asked for nothing') }).slashed, false);
});

test('#7761 a proof this seat cannot say about stays open: it is judged again, and once the certificate is here it goes on to a start', async () => {
  const { d } = await w.seat(), proof = s.proof(w.sat[0], [s.finalOf(1, INVENTED, w.sat.slice(2))]), clock = { ms: 1000 }, asked = [], bond = w.bondOf(w.sat[0]);
  const judge = Object.assign(async (bytes, at) => { const v = await d.judge.proofBytes(bytes, at); asked.push(v.verdict); return v; }, { read: () => ({ ok: true, bond }) });
  const sent = [], starter = createSlashStarter({ key: b32(0x11), network: 'regtest', db: new DatabaseSync(':memory:'), store: { held: () => null }, thresholdOf: () => null, tipHeight: async () => 500,
    entriesAtTip: async () => [{ txid: bond.txid, vout: bond.vout, pubkey: w.sat[0], hold: null, advert: { bondScriptTemplateVersion: BOND_TEMPLATE_V3 } }], heldProofs: async () => [{ proofId: b32(1), bytes: proof, seenMs: 0 }],
    bytesOf: () => null, judge, holdsFor: () => ({ holds: [] }), feeCoin: async () => ({ ok: false, why: 'no fee coin' }), urlsOf: () => [], stepMs: 0, judgeAgainMs: 60000, now: () => clock.ms, send: async (hex) => { sent.push(hex); return 'x'; } });
  assert.deepEqual(await starter.pass(), [], 'nothing is filed');
  clock.ms += 60000;
  assert.deepEqual(await starter.pass(), []);
  assert.deepEqual([asked, sent], [[undefined, undefined], []], 'asked again after a minute, nothing sent or paid');
  const [status, why] = await hand(d, certificate(w, w.sat));
  assert.equal(status, 201, why);
  clock.ms += 60000;
  assert.equal((await starter.pass()).length, 1, 'the same proof goes on to a start');
  assert.deepEqual(asked, [undefined, undefined, true]);
});
