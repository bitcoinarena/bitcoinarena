// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6047: a seat added to /audit-run an entry nobody made, naming a real player's key, and hung that player's real committee signatures
// on it. A PlayerResult names no entry id, so the head-to-head auditor counted them and posted a wrong H2H_AUDIT or found a false "differs".
// A head-to-head result signs the hash of its entry's reveal record (entry id || move || salt, or entry id || 0xff), which does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { encodeEntryContract, decodeEntryContract, decodeRoundContract, entryId } from '../../arena-protocol/src/contracts.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { h2hResultsHash, h2hCheck, decodeH2hAudit } from '../../arena-protocol/src/h2h-audit.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, resultId, joinSignedResult, RESULT_BYTES } from '../../arena-protocol/src/result.js';
import { TYPE_RESULT_FRONT } from '../../arena-protocol/src/constants.js';
import { lockSetOf, lockSetId, lockSetSignatureId, encodeLockSetCertificate, lockSetCertificateStands } from '../../arena-protocol/src/lock-set.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';
import { DELIVERED, FAILED, FORFEIT, VOID } from '../../arena-protocol/src/payout.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';

const node = (i) => { const secret = taggedHash('test/6047-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/6047-round', Uint8Array.of(1));
const CLOSE = 1_000_000n;
const fill = (n) => new Uint8Array(32).fill(n);
const decide = (moves) => {
  if (moves.length === 2) {
    const [a, b] = moves, w = (a.move - b.move + 3) % 3;
    return w === 0 ? { [a.key]: VERDICT.DRAW, [b.key]: VERDICT.DRAW } : w === 1 ? { [a.key]: VERDICT.WIN, [b.key]: VERDICT.LOSS } : { [a.key]: VERDICT.LOSS, [b.key]: VERDICT.WIN };
  }
  return Object.fromEntries(moves.map((m) => [m.key, VERDICT.LOSS]));
};

const keyOf = (n) => taggedHash('test/6047-key', Uint8Array.of(n));
/** `player` is the key its results name: the session key, `sessionOf` another player's when the two share one. */
function entryOf(n, move, { commit = true, world = n, sessionOf = n } = {}) {
  const player = keyOf(sessionOf), salt = taggedHash('test/6047-salt', Uint8Array.of(n));
  const contract = { roundId: RID, playerPubkey: keyOf(n), sessionPubkey: player, stakeCommitment: fill(3), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: fill(world), vssSharesRef: fill(3), stakePoint: fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'),
    feePreimage: fill(3), stakeLockOutpoint: { txid: fill(1), outIdx: 1n }, feeLockOutpoint: { txid: fill(2), outIdx: 2n }, claimKeyAttestationRef: fill(3),
    ...(commit ? { commit: headToHeadCommit({ roundId: RID, entryKey: player, move, salt }) } : {}) };
  return { n, player, move, salt, contract, id: entryId(contract) };
}
const reveal = (e) => ({ entry: toHex(e.id), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) });
/** One committee signature over `e`'s result, its transcript the reveal record a seat signs (verify.js #revealRecord). */
function sign(seat, e, outcome, score, revealed) {
  const record = Uint8Array.of(...e.id, ...(revealed ? [e.move, ...e.salt] : [0xff]));
  const r = { roundId: RID, playerPubkey: e.player, outcome, score, transcriptHash: transcriptBytesHash(record), simCoreHash: fill(7), nodePubkey: seat.pubkey };
  return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), seat.secret)));
}
/** `e` as a seat lists it, with five committee signatures. */
const played = (e, outcome, score, revealed) => ({ e, outcome, score, revealed,
  row: { id: toHex(e.id), entry: toHex(encodeEntryContract(e.contract)), results: SEATS.slice(0, 5).map((s) => sign(s, e, outcome, score, revealed)) } });
const answer = (entries, reveals = entries.filter((x) => x.revealed)) => ({ run: { entries: entries.map((x) => x.row) }, rev: { reveals: reveals.map((x) => reveal(x.e)) } });
const truthOf = (entries) => toHex(h2hResultsHash(entries.map((x) => ({ entryId: x.e.id, outcome: x.outcome, score: x.score }))));

const FREE = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const PAID = { ...FREE, protocolVersion: 40, stakeMsat: 1000n };
const netOver = (answers, { contract = FREE, game = decide } = {}) => h2hAuditorNet({
  seatsFor: () => answers.map((_, i) => `http://seat-${i}`), committeeFor: () => SEATS.map((s) => s.pubkey),
  contractOf: () => contract, decodeEntry: decodeEntryContract, entryIdOf: entryId,
  decideFor: () => ({ decide: game, config: null, moveCount: 3, players: 2 }), revealWindowOf: () => 10_000n,
  verify: (signature, digest, key) => schnorr.verify(signature, digest, key),
  fetcher: async (url) => {
    const a = answers[Number(url.match(/seat-(\d+)/)[1])];
    if (url.includes('/lock-set')) return a.certificate ? Response.json({ certificate: a.certificate }) : new Response('', { status: 404 });
    return Response.json(url.includes('/reveals') ? a.rev : a.run);
  },
});

/** What one drawn auditor does with these seats' answers: the posted hash (or none), and how the round ended for it. */
async function auditOf(answers, truth, round, passes = 1) {
  const posted = [];
  const auditor = new H2hAuditor({
    selfKey: node(99).pubkey, prove: () => new Uint8Array(81), outputOf: () => fill(0), sign: () => new Uint8Array(64),
    due: () => [{ roundId: RID, closeMs: Date.now() + 60_000 }], eligibleFor: () => ({ eligible: new Map([[toHex(node(99).pubkey), 1n]]), total: 1n }),
    dataFor: netOver(answers, round).dataFor, post: async (bytes) => { posted.push(toHex(decodeH2hAudit(bytes).resultsHash)); return 1; },
  });
  for (let i = 0; i < passes; i++) await auditor.pass();
  const done = auditor.done.get(toHex(RID)) || 'no answer yet';
  return `${done}, ${posted.length ? (posted.length === 1 && posted[0] === truth ? 'the honest hash' : 'A WRONG HASH') : 'nothing posted'}`;
}

test('#6047 a made-up entry carrying a real player\'s signatures: the honest seats are read instead; with none, nothing is posted', async () => {
  const A = entryOf(1, 1), B = entryOf(2, 0), C = entryOf(3, 2);
  const round = [played(A, DELIVERED, 2, true), played(B, FAILED, 0, true), played(C, VOID, 0, false)];
  const truth = truthOf(round), honest = answer(round);
  const got = {}, want = {};
  for (const source of round) {
    for (const commit of [true, false]) {
      // the same player and move commitment (or none) over another world secret: another entry id
      const e = entryOf(source.e.n, source.e.move, { commit, world: 99 });
      const fake = { e, revealed: commit && source.revealed,
        row: { id: toHex(e.id), entry: toHex(encodeEntryContract(e.contract)), results: [...source.row.results, sign(SEATS[6], e, source.outcome, source.score, false)] } };
      for (const [place, entries] of [['beside it', [...round, fake]], ['in its place', round.map((x) => (x === source ? fake : x))]]) {
        const name = `a made-up ${source.outcome} entry ${commit ? 'with its commitment' : 'without a commitment'} ${place}`;
        const bad = answer(entries);
        got[name] = [await auditOf([bad, honest, honest], truth), await auditOf([bad, bad, bad], truth)];
        want[name] = ['audited, the honest hash', 'no answer yet, nothing posted'];
      }
    }
  }
  assert.deepEqual(got, want);
});

/** `onto` as one seat lists it, `results` in place of its own. */
const listing = (onto, results) => ({ ...onto, row: { ...onto.row, results } });
/** `from`'s signatures moved onto `onto`'s row, ahead of its own: each signer's first record is the one counted. */
const moved = (from, onto) => listing(onto, [...from.row.results, ...onto.row.results]);
function certificateOf(entries) {
  const set = lockSetOf({ roundId: RID, entries: entries.map((x) => x.e.id) });
  const atMs = CLOSE + 100n, digest = lockSetSignatureId({ setId: lockSetId(set), atMs });
  return toHex(encodeLockSetCertificate({ set, sigs: SEATS.slice(0, 5).map((s) => ({ key: s.pubkey, atMs, sig: schnorr.sign(digest, s.secret) }))
    .sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1)) }));
}

test('#6047 signatures moved from one of a player\'s entries to another are not counted: no wrong hash and no false "differs"', async () => {
  const A = played(entryOf(1, 1), DELIVERED, 2, true), B = played(entryOf(2, 0), FAILED, 0, true), C = played(entryOf(3, 2), FAILED, 0, true);
  const A2 = played(entryOf(1, 0, { world: 50 }), VOID, 0, false), B2 = played(entryOf(2, 1, { world: 51 }), VOID, 0, false);
  const second = played(entryOf(1, 0, { world: 52 }), FAILED, 0, true);
  // two other players whose entries share the session keys of A and B
  const E = played(entryOf(4, 0, { sessionOf: 1 }), VOID, 0, false), F = played(entryOf(5, 1, { sessionOf: 2 }), VOID, 0, false);
  const oneWins = (moves) => Object.fromEntries(moves.map((m) => [m.key, m.move === 1 ? VERDICT.WIN : VERDICT.LOSS]));
  const mine = [A, second, A2], mineBad = (mix) => [listing(A, mix(A2, A)), listing(second, mix(A2, second)), A2];
  const ahead = mineBad((from, onto) => moved(from, onto).row.results);
  const BOTH = 'audited, the honest hash', NONE = 'no answer yet, nothing posted';
  // name: [the honest round, what one dishonest seat lists and reveals, what a pass ends with when only such seats answer]
  const rows = {
    '1A all VOID, three entries of one player': [mine, answer(ahead, []), NONE],
    '1A paid, the certificate at the honest seats only': [mine, answer(ahead, []), NONE, { contract: PAID }, certificateOf([A, second])],
    '1B all VOID, two players with an unseated entry each': [[A, B, A2, B2], answer([moved(A2, A), moved(B2, B), A2, B2], []), NONE],
    '1C one of three seated entries VOID': [[A, B, C, A2], answer([moved(A2, A), B, C, A2], [B, C]), NONE, { game: oneWins }],
    '1D two entries of one player, swapped': [[A, second], answer([moved(second, A), moved(A, second)]), BOTH],
    '1E players sharing a session key': [[A, B, E, F], answer([moved(E, A), moved(F, B), E, F], []), NONE],
    'between the real ones': [mine, answer(mineBad((from, onto) => from.row.results.flatMap((r, i) => [r, onto.row.results[i]])), []), NONE],
    'behind the real ones': [mine, answer(mineBad((from, onto) => [...onto.row.results, ...from.row.results]), []), NONE],
    'from fewer than a quorum of signers': [mine, answer(mineBad((from, onto) => [...from.row.results.slice(0, 2), ...onto.row.results]), []), NONE],
    'a DELIVERED ahead of a real VOID': [[A, B, A2], answer([A, B, moved(A, A2)]), BOTH],
  };
  const got = {}, want = {};
  for (const [name, [entries, bad, alone, round = {}, certificate]] of Object.entries(rows)) {
    if (certificate) assert.ok(lockSetCertificateStands(fromHex(certificate), { roundId: RID, committee: SEATS.map((s) => s.pubkey), threshold: 5,
      entryCloseMs: CLOSE, verify: (signature, digest, key) => schnorr.verify(signature, digest, key) }).ok);
    const honest = { ...answer(entries), certificate }, truth = truthOf(entries);
    got[name] = [];
    for (const dishonest of [1, 2, 7]) got[name].push(await auditOf([...Array(dishonest).fill(bad), ...Array(7 - dishonest).fill(honest)], truth, round));
    want[name] = [BOTH, BOTH, alone];
  }
  assert.deepEqual(got, want);
});

/** A seat that answers `first` to the first read and `later` to every read after it. */
function inTurn(first, later) {
  let runs = 0, revs = 0;
  return { get run() { return (runs++ ? later : first).run; }, get rev() { return (revs++ ? later : first).rev; } };
}
/** `signed` as a price round's result with no front mode: it decodes, and encodePlayerResult refuses it. */
function unencodable(signed) {
  const b = fromHex(signed);
  return toHex(Uint8Array.of(TYPE_RESULT_FRONT, ...b.subarray(1, RESULT_BYTES), ...new Uint8Array(10), ...b.subarray(RESULT_BYTES)));
}

test('#6047 an error while one seat\'s answer is handled puts out that seat only', async () => {
  const A = played(entryOf(1, 1), DELIVERED, 2, true), B = played(entryOf(2, 0), FAILED, 0, true);
  const round = [A, B], honest = answer(round), truth = truthOf(round);
  // the early count meets the sixth signer's result for another entry first and skips its second one; the binding drops the first, so the
  // count over bound results meets the one no encoder takes
  const another = sign(SEATS[5], entryOf(1, 1, { world: 99 }), DELIVERED, 2, false);
  const poisoned = answer([listing(A, [another, unencodable(sign(SEATS[5], A.e, DELIVERED, 2, true)), ...A.row.results]), B]);
  const withheld = answer(round, [B]);
  let asked = 0;
  const failsOnce = (moves) => { if (!asked++) throw new Error('the core gave no answer'); return decide(moves); };
  // another seat serves A's reveal and calls it late: its own answer is counted, and does not give the committee's results
  const late = { run: honest.run, rev: { reveals: honest.rev.reveals.map((r, i) => (i ? r : { ...r, receivedMs: Number(CLOSE + 999_000n) })) } };
  const silent = { run: { entries: [] }, rev: { reveals: [] } };
  const got = {
    'a seat before the one that differs answers only on the next pass': await auditOf([inTurn(silent, honest), late], truth, {}, 2),
    'on the first read': await auditOf([poisoned, honest, honest], truth),
    'when the next seats are read': await auditOf([inTurn(withheld, poisoned), honest, honest], truth),
    'a decide that fails over the next seat': await auditOf([withheld, honest, honest], truth, { game: failsOnce }),
  };
  assert.deepEqual(got, Object.fromEntries(Object.keys(got).map((name) => [name, 'audited, the honest hash'])));
  assert.equal(asked, 2);
});

test('#6047 what honest seats send is still audited', async () => {
  const A = entryOf(1, 1), B = entryOf(2, 0), C = entryOf(3, 2), bare = entryOf(4, 0, { commit: false }), again = entryOf(1, 2, { world: 50 });
  const pair = [played(A, DELIVERED, 2, true), played(B, FAILED, 0, true)];
  const rounds = {
    'an unseated entry that never revealed': [...pair, played(C, VOID, 0, false)],
    'an unseated entry without a commitment': [...pair, played(bare, VOID, 0, false)],
    'a second entry of one player': [...pair, played(again, VOID, 0, false)],
    'a lone entry that revealed, VOID': [played(A, VOID, 0, true)],
    'a walk-away': [played(A, DELIVERED, 2, true), played(B, FORFEIT, 0, false)],
  };
  // one committee seat closed without A's reveal and signed FORFEIT over the 0xff record; the other five signed the reveal
  const split = played(A, DELIVERED, 2, true);
  split.row.results.unshift(sign(SEATS[5], A, FORFEIT, 0, false));
  rounds['one seat signed without the reveal'] = [split, pair[1]];
  const got = {};
  for (const [name, round] of Object.entries(rounds)) got[name] = await auditOf([answer(round)], truthOf(round));
  assert.deepEqual(got, Object.fromEntries(Object.keys(rounds).map((n) => [n, 'audited, the honest hash'])));
});

test('#6047 a seat that lacks a reveal another seat serves is still read', async () => {
  // C revealed but took no seat (VOID): the five that signed over C's reveal are believed although this seat cannot rebuild the record
  const round = [played(entryOf(1, 1), DELIVERED, 2, true), played(entryOf(2, 0), FAILED, 0, true), played(entryOf(3, 2), VOID, 0, true)];
  const net = netOver([answer(round, round.slice(0, 2)), answer(round)]);
  const data = await net.dataFor(RID);
  assert.equal(data && data.seat, 0);
});

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
test('#6047 on two real seats: the results they sign for a reveal and for a walk-away name their entries, and each seat is read', async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, minScore: 2, endMs: testNow() + SPAN_MS + 4000,
    round: { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const salts = [new Uint8Array(randomBytes(32)), new Uint8Array(randomBytes(32))];
    const entries = [];
    for (const [i, move] of [0, 2].entries())
      entries.push(await lockAndPlay(w, { name: `p${i}`, key: b32(0x71 + i), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] },
        { hidden: { move, salt: salts[i] }, noMarks: true, address: true }));
    skipTo(Number(w.c.entryCloseMs) + 500);
    for (const d of w.nodes) await fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(entries[0].eid)}`, { method: 'POST', body: JSON.stringify({ move: 0, salt: toHex(salts[0]) }) });
    await closeRound(w);
    await untilSettled(w);
    const seat = w.nodes[0].round;
    const net = h2hAuditorNet({
      seatsFor: () => w.nodes.map((d) => `http://127.0.0.1:${d.port}`), committeeFor: () => seat.signerNodes(w.rid),
      contractOf: () => decodeRoundContract(new Uint8Array(seat.get(w.rid).contract)), decodeEntry: decodeEntryContract, entryIdOf: entryId,
      decideFor: () => ({ decide, config: null, moveCount: 3, players: 2 }), revealWindowOf: () => BigInt(SPAN_MS) * 10n,
    });
    const got = [];
    for (const from of [0, 1]) {
      const data = await net.dataFor(w.rid, from);
      got.push(data && { seat: data.seat, entries: data.check.entries.length, agrees: toHex(h2hCheck(data.check).resultsHash) === toHex(data.agreedHash) });
    }
    assert.deepEqual(got, [{ seat: 0, entries: 2, agrees: true }, { seat: 1, entries: 2, agrees: true }]);
  } finally { await w.close(); }
});
