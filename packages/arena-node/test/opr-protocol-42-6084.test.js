// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6084: Orange Pill Run at protocol 42. Version 3 stays at 40 (its frozen library reads no further): a node writes and takes its days at 40 whatever the network has in
// force. Version 4 reads 42, is pinned at 42, and its day round is a day round at 42: entered, played, receipted and replayed by a seat's own code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buildPackage, registrationOf, scriptsOf, clientHash } from '../../../tools/hosted-games/client.mjs';
import { bodyOf } from '../../../tools/manifest-v40.mjs';
import { oprRegistration, OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';
import { clientRangeOf, clientReadsRound, gameMostOf } from '../src/client-reads.js';
import { protocolMostOf, mostOfGame } from '../src/game-protocol-most.js';
import * as duty from '../src/duty-poster.js';
import { writtenVersionRefusal } from '../../arena-protocol/src/version-in-force.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { readTranscript } from '../src/transcript-read.js';
import { replay } from '../src/replay.js';
import { pluginForRound, setDayLevelSource } from '../src/plugins.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { batchMessages, batchEnd, marksAt, FIRST_PREVIOUS_MARK } from '../../orange-pill-run/client/src/hosted-plan.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { encodeRoundContract, decodeRoundContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { COPIED_RUN_RULE_HASH_40, copiedRunRuleHashFor } from '../../arena-protocol/src/copied-run.js';
import { dayRoundOf, ticksGone } from '../../arena-protocol/src/day-round.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { certifiesPrices } from '../../arena-protocol/src/constants.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { dayGameOf, dayEntryOf } from '../../arena-client/src/day-entry.js';
import { pocketPaysRound } from '../../arena-client/src/pocket-lobby.js';
import { GAME as V3 } from '../../orange-pill-run/plugin/orange-pill-run-v3.js';
import { OPR_TEST_MANIFEST, dayContract } from '../../arena-protocol/test/day-round-3990.test.js';

const b32 = (n) => new Uint8Array(32).fill(n), DAY0 = 1796083200000n, ROOT = new URL('../../../', import.meta.url).pathname;
const packed = () => { const out = mkdtempSync(join(tmpdir(), 'opr6084-')); buildPackage('orange-pill-run', out); return registrationOf(out); };
const body = await bodyOf('orange-pill-run'), V4 = { ...oprRegistration({ ...body, signatures: [] }), ...packed() };

test('#6084 version 4\'s body: on version 3, the same developer, core, config and day shape - only its client is new', () => {
  assert.equal(body.version, 4); assert.equal(toHex(body.parentManifestId), toHex(gameIdOf(V3.manifest))); assert.equal(toHex(body.gameDevPubkey), toHex(V3.manifest.gameDevPubkey));
  assert.deepEqual(body.cores, V3.manifest.cores, 'the core of the live version'); assert.deepEqual(body.duty, V3.manifest.duty); assert.deepEqual(body.roundFacts, V3.manifest.roundFacts); assert.equal(body.requiredProtocolVersion, 40);
  assert.deepEqual(body.clients.map(toHex), [clientHash('orange-pill-run')]); assert.notEqual(clientHash('orange-pill-run'), toHex(V3.manifest.clients[0]));
});
test('#6084 the pinned client\'s range is what a seat goes by: version 3 reads to 40, version 4 to 42, and the pin says the same', () => {
  assert.equal(clientRangeOf(V3).most, 40); assert.equal(gameMostOf(V3), 40); assert.match(clientReadsRound(V3, { protocolVersion: 42 }).why, /cannot read protocol 42/);
  const r = clientRangeOf(V4); assert.equal(r.known, true, r.why); assert.equal(r.most, 42); assert.equal(protocolMostOf(body), 42); assert.equal(gameMostOf(V4), 42); assert.equal(clientReadsRound(V4, { protocolVersion: 42 }).ok, true);
});
test('#6084 with 42 in force the duty writes version 4\'s day at 42 and a seat takes it; version 3\'s day stays at 40', async () => {
  const most = (g) => mostOfGame(protocolMostOf(g.manifest), clientRangeOf(g).most), fits = { drawableAt: async () => ({ ok: true }), capitalAt: async () => ({ ok: true }) };
  for (const [g, want] of [[V3, 40], [V4, 42]]) {
    const p = await duty.gridProtocolOf({ templateVersion: 40, required: 40, floor: null, inForce: 42, most: most(g), ...fits }); assert.equal(p.version, want, p.why);
    assert.equal(duty.raiseToInForce({ written: 40, inForce: 42, most: most(g), required: 40 }).version, want); if (duty.belowInForce) assert.equal(duty.belowInForce({ version: want, inForce: 42, most: most(g) }), false);   // on the seats' line (#6066)
    assert.equal(writtenVersionRefusal({ written: want, inForce: 42, series: true, gameMost: gameMostOf(g) }) || null, null);
  }
  assert.ok(writtenVersionRefusal({ written: 40, inForce: 42, gameMost: gameMostOf(V4) }), 'a day of version 4 at 40 is below the version in force');
  assert.equal((await duty.gridProtocolOf({ templateVersion: 40, required: 40, floor: null, inForce: 40, most: 42, ...fits })).version, 42, '42 not in force yet but listed by enough of the capital: written at 42');
});
test('#6084 the client library: it reads a day round and its entry at 42, and has what this client calls', () => {
  const lib = createRequire(import.meta.url)(ROOT + scriptsOf('orange-pill-run').find((s) => s.key === 'client').path), c = dayContract({ protocolVersion: 42 });
  assert.equal(toHex(lib.roundId(decodeRoundContract(encodeRoundContract(c)))), toHex(roundId(c)));
  for (const f of ['handoffDecode', 'handoffCheck', 'handoffReturnUrl', 'handoffFailover', 'fetchGames', 'joinFromQuery', 'handoffSignedResult', 'roundId', 'toHex', 'fromHex']) assert.equal(typeof lib[f], 'function', f);
  assert.ok(lib.GENESIS instanceof Uint8Array);
});
const lib = scriptsOf('orange-pill-run').find((s) => s.key === 'client'), stale = ['74049eb0', '182b1d4e', 'da745bfc', '89b93f40', '03464721', '2bc16982'].some((s) => lib.hash.startsWith(s));
test('#6084 the build takes the library Next Block v16 is proven with', { todo: stale && `not taken yet: ${lib.hash.slice(0, 8)}` }, () => {
  assert.equal(stale, false, `the library is the older ${lib.hash.slice(0, 8)}`); const src = lib.bytes.toString('utf8');
  for (const [what, card] of [['updateOfNativeBond', '#5538'], ['HEADER_READ_CAP_MS', '#5373'], ['get.delta = true', '#5378'], ['agreedChainOnce', '#6023'], // (#6074's marker is in the player's own publishing client; a game's small build (#6928) leaves that out, as the game never calls it)
    ...(/\nclass Client\b/.test(src) ? [['its address answered', '#6074']] : [])]) assert.ok(src.includes(what), `${card}: the library has no ${what}`);
});
test('#6084 the lobby: a day at 42 is entered as before, and a wallet that stays at the login page takes the round only from 42 on', () => {
  assert.equal(dayGameOf(body), true);
  const d = { attempts: 5, runTicks: 10800, entryOpen: new Date(Number(DAY0) + 600000).toISOString(), entryClose: new Date(Number(DAY0) + 86000000).toISOString() };
  assert.equal(dayEntryOf({ boards: [1, 2, 3, 4, 5].map(() => ({ day: d, level: {}, runs: [] })), seats: 7, playerHex: 'aa', startMs: Number(DAY0), nowMs: Number(DAY0) + 700000 }).ok, true);
  const hex = (v) => toHex(encodeRoundContract(dayContract({ protocolVersion: v }))); assert.equal(pocketPaysRound(hex(42)).ok, true); assert.equal(pocketPaysRound(hex(40)).ok, false);
});
test('#6084 a day round at 42 at a seat: entered with the round key\'s consent, played by the client\'s own batches, receipted, replayed to the core\'s result', () => {
  return (async () => {
    const clock = { now: Number(DAY0 + 700000n) }, r = new Round(openStore(), () => clock.now, { plugins: [oprRegistration(OPR_TEST_MANIFEST)] }), c = dayContract({ protocolVersion: 42 }), rid = r.open(c);
    assert.equal(dayRoundOf(c, OPR_TEST_MANIFEST).ok, true); assert.ok(r.dayOf(c)); assert.equal(toHex(copiedRunRuleHashFor(c)), toHex(COPIED_RUN_RULE_HASH_40)); r.dayGate = () => ({ ok: true });
    const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session), sk = schnorr.utils.randomSecretKey(), joinTick = ticksGone(DAY0, BigInt(clock.now)) + 60;
    const e = { roundId: rid, playerPubkey: schnorr.getPublicKey(sk), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33),
      feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
    const eid = entryId(e), own = ed25519.sign(entryProofDigest(eid), session); assert.throws(() => r.enter(e, { proof: own }), /round key's consent/);
    const proof = new Uint8Array(128); proof.set(own, 0); proof.set(schnorr.sign(dayEntryPlayerDigest(eid), sk), 64); r.enter(e, { proof });
    const candles = JSON.parse(readFileSync(ROOT + 'packages/orange-pill-run/test/fixtures/prototype-day.json', 'utf8')).candles, seed = CORE.levelSeed(candles, toHex(rid)).seed;
    setDayLevelSource(() => ({ candles, seed }));
    try {
      const st = CORE.start(0, { version: 'opr-6' }, { runTicks: 10800, level: { candles, seed } }); let prev = GENESIS, prevMark = FIRST_PREVIOUS_MARK, from = 0, steps = 0, over = false, receipts = 0, marks = 0; const tape = [];
      while (!over) {
        const j = steps % 40 < 20 ? 1 : 0; tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); steps++; over = st.W.done || st.ticks >= st.length;
        if (steps !== batchEnd(from) && !over) continue;
        const mark = marksAt(steps, steps, over), got = await batchMessages({ roundId: rid, entryId: eid, joinTick, from, to: steps, ticks: tape.slice(from, steps), prev, prevMark, stateHash: mark ? CORE.stateHash(st) : null, sessionPubkey: pub, sign: async (m) => ed25519.sign(m, session) });
        clock.now = Number(DAY0 + msForTicks(BigInt(joinTick + steps - 1)).ms) + 400; r.signedBatch(got.msgs[0]); if (mark) { marks++; if (r.checkpoint(got.msgs[1])) receipts++; }
        prev = got.prev; prevMark = got.prevMark; from = steps;
      }
      assert.ok(marks >= 1); assert.equal(receipts, marks); const local = CORE.result(st), found = pluginForRound(c, r.plugins); assert.equal(found.ok, true, found.why);
      const again = replay(readTranscript(r.db, rid, eid), e, { core: { ...found.core, config: found.config, runTicks: found.runTicks, ownClock: true, level: { candles, seed } }, seedWord: 0 });
      assert.equal(again.ok, true, again.why); assert.deepEqual([again.outcome, again.score], [local.outcome, local.score]);
    } finally { setDayLevelSource(null); }
  })();
});
test('#6084 what 42 adds is the price rounds\' and the pocket\'s: a day round shows no price to its core', () => {
  assert.equal(certifiesPrices({ protocolVersion: 42 }), true);
  const src = readFileSync(ROOT + 'packages/orange-pill-run/client/src/hosted-run.js', 'utf8'); assert.doesNotMatch(src, /price-samples|samples:/);
  assert.deepEqual([OPR_CORE_HASH, OPR_CONFIG_HASH], [toHex(V3.manifest.cores[0].hash), toHex(V3.manifest.cores[0].configs[0])]);
});
